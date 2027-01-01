"""Agent lifecycle, configuration, command execution, and log routes."""

import datetime
import json
import os
import subprocess
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
import yaml

from fastapi import APIRouter, Body, HTTPException, Request
from starlette.responses import JSONResponse, StreamingResponse

from config_schema import AgentFullConfigSchema
from config_diff import compute_unified_line_diff, extract_persistence_facts_from_native
from docker_manager import ALLOWED_AGENT_IDS, SAFE_CONTAINER_REF_RE, get_docker_env, resolve_docker_socket_path
from sqlite_migration import (
    convert_legacy_version_to_int,
    sanitize_picoclaw_native_object,
    sanitize_pre_save_payload,
    sanitize_raw_config_pre_save,
)
import zeroclaw_v4

router = APIRouter()


def _m():
    import main

    return main


_EVEROS_USER_ID_BY_AGENT: Dict[str, str] = {
    "hermes-agent": "hermes",
    "hermes": "hermes",
    "zeroclaw": "zeroclaw",
    "openclaw": "openclaw",
    "picoclaw": "picoclaw",
}


def _resolve_everos_user_id_py(agent_id: str) -> str:
    """Resolve the canonical EVEROS_USER_ID for a managed agent identifier."""
    normalized = str(agent_id or "").strip().lower()
    if normalized in _EVEROS_USER_ID_BY_AGENT:
        return _EVEROS_USER_ID_BY_AGENT[normalized]
    return normalized.removesuffix("-agent") or "hermes"


@router.get("/api/agents")
def list_agents():
    m = _m()
    agents = [
        {
            "id": "hermes-agent",
            "name": "Hermes Agent",
            "framework": "Nous Research / Python",
            "language": "Python 3.11",
            "defaultPort": 8080,
            "dockerImage": "ghcr.io/nousresearch/hermes-agent:latest",
            "version": "v0.9.4",
        },
        {
            "id": "zeroclaw",
            "name": "ZeroClaw",
            "framework": "ZeroClaw Engine",
            "language": "Rust",
            "defaultPort": 8081,
            "dockerImage": "zeroclaw/zeroclaw:latest",
            "version": "v0.4.1",
        },
        {
            "id": "openclaw",
            "name": "OpenClaw",
            "framework": "OpenClaw Foundation",
            "language": "TypeScript / Node.js",
            "defaultPort": 8082,
            "dockerImage": "openclaw/openclaw:latest",
            "version": "v1.2.0",
        },
        {
            "id": "picoclaw",
            "name": "PicoClaw",
            "framework": "Sipeed Edge Go",
            "language": "Go 1.22",
            "defaultPort": 8083,
            "dockerImage": "sipeed/picoclaw:latest",
            "version": "v0.8.2",
        },
    ]
    for a in agents:
        status_info = m.docker_mgr.detect_agent(a["id"])
        a.update(status_info)
    return agents


@router.get("/api/agents/{agent_id}/version")
def agent_version(agent_id: str):
    info = _m().docker_mgr.detect_agent(agent_id)
    payload: Dict[str, Any] = {"success": True, "agentId": agent_id}
    if info.get("status"):
        payload["status"] = info["status"]
    if info.get("image") and info["image"] != "unknown":
        payload["dockerImage"] = info["image"]
    return payload


@router.get("/api/agents/{agent_id}/detect")
def detect_agent(agent_id: str):
    return _m().docker_mgr.detect_agent(agent_id)


@router.post("/api/agents/{agent_id}/install")
async def install_agent(agent_id: str, request: Request):
    dry_run = request.query_params.get("dryRun") in ("true", "1")
    try:
        body = await request.json()
        if isinstance(body, dict) and body.get("dryRun") in (True, "true", "1", 1):
            dry_run = True
    except Exception:
        pass
    result = _m().docker_mgr.install_or_pull(agent_id, dry_run=dry_run)
    if not result.get("success"):
        return JSONResponse(status_code=result.get("statusCode", 503), content=result)
    return result


@router.post("/api/agents/{agent_id}/start")
async def start_agent(agent_id: str, request: Request):
    m = _m()
    dry_run = request.query_params.get("dryRun") in ("true", "1")
    try:
        body = await request.json()
        if isinstance(body, dict) and body.get("dryRun") in (True, "true", "1", 1):
            dry_run = True
    except Exception:
        pass
    if agent_id == "openclaw":
        gw = m._get_persisted_gateway_settings()
        m.sync_openclaw_gateway_config(
            mode=gw["mode"], port=gw["port"], bind=gw["bind"], auth=gw["auth"], restart_if_needed=False
        )
    elif agent_id == "picoclaw":
        m._sanitize_picoclaw_runtime_configs_before_start()
    result = m.docker_mgr.start_container(agent_id, dry_run=dry_run)
    if not result.get("success"):
        return JSONResponse(status_code=result.get("statusCode", 503), content=result)
    return result


@router.post("/api/agents/{agent_id}/restart")
async def restart_agent(agent_id: str, request: Request):
    m = _m()
    dry_run = request.query_params.get("dryRun") in ("true", "1")
    try:
        body = await request.json()
        if isinstance(body, dict) and body.get("dryRun") in (True, "true", "1", 1):
            dry_run = True
    except Exception:
        pass
    if agent_id == "openclaw":
        gw = m._get_persisted_gateway_settings()
        m.sync_openclaw_gateway_config(
            mode=gw["mode"], port=gw["port"], bind=gw["bind"], auth=gw["auth"], restart_if_needed=False
        )
    elif agent_id == "picoclaw":
        m._sanitize_picoclaw_runtime_configs_before_start()
    result = m.docker_mgr.restart_container(agent_id, dry_run=dry_run)
    if not result.get("success"):
        return JSONResponse(status_code=result.get("statusCode", 503), content=result)
    return result


@router.api_route("/api/agents/{agent_id}/doctor-fix", methods=["GET", "POST", "PUT", "OPTIONS"])
def doctor_fix_agent(agent_id: str):
    if agent_id != "openclaw":
        raise HTTPException(status_code=400, detail="Doctor fix is only supported for OpenClaw.")
    raise HTTPException(
        status_code=409,
        detail="Use OpenClaw Native configuration > OpenClaw doctor to review and approve the repair.",
    )


@router.post("/api/containers/restart-all")
async def restart_all_containers(request: Request):
    m = _m()
    dry_run = request.query_params.get("dryRun") in ("true", "1")
    try:
        body = await request.json()
        if isinstance(body, dict) and body.get("dryRun") in (True, "true", "1", 1):
            dry_run = True
    except Exception:
        pass
    gw = m._get_persisted_gateway_settings()
    m.sync_openclaw_gateway_config(
        mode=gw["mode"], port=gw["port"], bind=gw["bind"], auth=gw["auth"], restart_if_needed=False
    )
    agent_ids = ["hermes-agent", "zeroclaw", "openclaw", "picoclaw"]
    results = []
    for aid in agent_ids:
        res = m.docker_mgr.restart_container(aid, dry_run=True) if dry_run else m.docker_mgr.restart_container(aid)
        if not dry_run and (res.get("emulated") or not res.get("containerRestarted", res.get("success", False))):
            res = {**res, "success": False, "error": res.get("error") or "Container was not restarted."}
        results.append({"agentId": aid, **res})
    success = all(result.get("success") for result in results)
    payload = {
        "success": success,
        "simulated": dry_run and any(r.get("simulated") for r in results),
        "dryRun": dry_run,
        "count": len(results),
        "results": results,
        "message": (
            "All containers restart previewed in dry-run mode."
            if (success and dry_run)
            else ("All containers restarted" if success else "One or more containers could not be restarted.")
        ),
        **({} if success else {
            "error": "One or more containers could not be restarted.",
            "remediation": m.docker_mgr._docker_remediation_steps(),
        }),
    }
    if not success and not dry_run:
        return JSONResponse(status_code=503, content=payload)
    return payload


@router.post("/api/agents/{agent_id}/stop")
async def stop_agent(agent_id: str, request: Request):
    dry_run = request.query_params.get("dryRun") in ("true", "1")
    try:
        body = await request.json()
        if isinstance(body, dict) and body.get("dryRun") in (True, "true", "1", 1):
            dry_run = True
    except Exception:
        pass
    result = _m().docker_mgr.stop_container(agent_id, dry_run=dry_run)
    if not result.get("success"):
        return JSONResponse(status_code=result.get("statusCode", 503), content=result)
    return result


@router.get("/api/agents/all/configs")
@router.get("/api/agents/all/config")
def get_all_configs():
    m = _m()
    valid_agents = ["hermes-agent", "zeroclaw", "openclaw", "picoclaw"]
    configs = {}
    for aid in valid_agents:
        config_file = os.path.join(m.CONFIG_STORE_DIR, f"{aid}_config.json")
        if os.path.exists(config_file):
            with open(config_file, "r") as f:
                saved = json.load(f)
                configs[aid] = m._config_schema_to_ui(saved) if isinstance(saved, dict) else saved
        else:
            configs[aid] = m._config_schema_to_ui(AgentFullConfigSchema(agent_id=aid).model_dump())
    return {"success": True, "configs": configs}


@router.get("/api/agents/{agent_id}/config")
def get_config(agent_id: str):
    m = _m()
    valid_agents = ["hermes-agent", "zeroclaw", "openclaw", "picoclaw"]
    if agent_id == "all":
        return get_all_configs()

    if agent_id not in valid_agents:
        raise HTTPException(status_code=404, detail=f"Agent '{agent_id}' not found. Valid agents: {valid_agents}")

    config_file = os.path.join(m.CONFIG_STORE_DIR, f"{agent_id}_config.json")
    if os.path.exists(config_file):
        try:
            with open(config_file, "r") as f:
                saved = json.load(f)
                if saved and isinstance(saved, dict) and "model" in saved:
                    saved = m._config_schema_to_ui(saved)
                    live = docker_exec_config(agent_id)
                    if isinstance(live, dict):
                        return {
                            **live,
                            "success": True,
                            "agentId": agent_id,
                            "config": saved,
                            "configSchema": saved,
                        }
                    return {
                        "success": True,
                        "agentId": agent_id,
                        "config": saved,
                        "configSchema": saved,
                    }
        except Exception:
            pass

    return docker_exec_config(agent_id)


def _resolve_hermes_config_paths() -> Tuple[str, Optional[str], List[str], List[str]]:
    raw_override = (os.environ.get("HERMES_CONFIG_PATH") or "").strip()
    explicit_override: Optional[str] = None
    if (
        raw_override
        and raw_override.startswith("/")
        and "\x00" not in raw_override
        and ".." not in raw_override.split("/")
        and raw_override.lower().endswith((".yaml", ".yml"))
    ):
        explicit_override = os.path.normpath(raw_override)

    raw_home = (os.environ.get("HERMES_HOME") or "").strip()
    if raw_home and raw_home.startswith("/") and "\x00" not in raw_home and ".." not in raw_home.split("/"):
        hermes_home = os.path.normpath(raw_home).rstrip("/") or "/"
    else:
        hermes_home = "/home/hermes-agent"

    default_primary = f"{hermes_home}/config.yaml"
    primary = explicit_override or default_primary
    legacy = [
        "/home/hermes-agent/.hermes/config.yaml",
        "/opt/bots/home/hermes-agent/.hermes/config.yaml",
    ]

    def _dedupe(items: List[str]) -> List[str]:
        return list(dict.fromkeys(items))

    read_candidates = _dedupe([
        *([explicit_override] if explicit_override else []),
        default_primary,
        "/opt/bots/home/hermes-agent/config.yaml",
        *legacy,
    ])
    write_targets = _dedupe([
        primary,
        *([] if explicit_override else ["/opt/bots/home/hermes-agent/config.yaml"]),
        *legacy,
    ])
    return primary, explicit_override, read_candidates, write_targets


@router.api_route("/api/agents/{agent_id}/docker-exec-config", methods=["GET", "POST"])
def docker_exec_config(agent_id: str):
    m = _m()
    valid_agents = ["hermes-agent", "zeroclaw", "openclaw", "picoclaw"]
    if agent_id not in valid_agents:
        raise HTTPException(status_code=404, detail=f"Agent '{agent_id}' not found. Valid agents: {valid_agents}")

    file_map = {
        "hermes-agent": ("config.yaml", "yaml"),
        "zeroclaw": ("zeroclaw.toml", "toml"),
        "openclaw": ("openclaw.json", "json"),
        "picoclaw": ("picoclaw.json", "json"),
    }
    fname, ffmt = file_map.get(agent_id, (f"{agent_id}.json", "json"))
    _hermes_primary, hermes_explicit_override, hermes_read_candidates, hermes_write_targets = (
        _resolve_hermes_config_paths() if agent_id == "hermes-agent" else ("", None, [], [])
    )
    candidate_paths = (
        [
            "/home/zeroclaw/config.toml",
            "/opt/bots/home/zeroclaw/config.toml",
            f"/data/clawdock/{fname}",
            os.path.join("data", "clawdock", fname),
            os.path.join(m.CONFIG_STORE_DIR, f"{agent_id}_config.json"),
        ]
        if agent_id == "zeroclaw"
        else (
            [
                "/home/openclaw/.openclaw/openclaw.json",
                "/opt/bots/home/openclaw/.openclaw/openclaw.json",
                "/home/openclaw/openclaw.json",
                "/opt/bots/home/openclaw/openclaw.json",
                f"/data/clawdock/{fname}",
                os.path.join("data", "clawdock", fname),
                os.path.join(m.CONFIG_STORE_DIR, "openclaw.json"),
            ]
            if agent_id == "openclaw"
            else (
                [
                    *hermes_read_candidates,
                    f"/data/clawdock/{fname}",
                    os.path.join("data", "clawdock", fname),
                    os.path.join(m.CONFIG_STORE_DIR, f"{agent_id}_config.json"),
                ]
                if agent_id == "hermes-agent"
                else [
                    f"/data/clawdock/{fname}",
                    os.path.join("data", "clawdock", fname),
                    os.path.join(m.CONFIG_STORE_DIR, f"{agent_id}_config.json"),
                ]
            )
        )
    )

    native_content = ""
    source = "clawdock_mount_file"
    file_path = f"data/clawdock/{fname}"

    for p in candidate_paths:
        if os.path.exists(p):
            try:
                with open(p, "r", encoding="utf-8") as f:
                    content = f.read()
                    if len(content.strip()) > 10:
                        native_content = content
                        file_path = p
                        is_runtime = (
                            (hermes_explicit_override is not None and p == hermes_explicit_override)
                            or p.startswith((
                                "/home/zeroclaw",
                                "/opt/bots/home/zeroclaw",
                                "/home/openclaw",
                                "/opt/bots/home/openclaw",
                                "/home/hermes-agent",
                                "/opt/bots/home/hermes-agent",
                            ))
                            or (agent_id == "hermes-agent" and p in hermes_read_candidates)
                        )
                        source = f"runtime_home_file:{p}" if is_runtime else f"file_mount:{p}"
                        break
            except Exception:
                pass

    if not native_content and (os.path.exists(resolve_docker_socket_path()) or os.environ.get("DOCKER_HOST", "").startswith("tcp://")):
        container_candidates = {
            "hermes-agent": ["hermes-agent-core", "hermes-agent"],
            "zeroclaw": ["zeroclaw-daemon", "zeroclaw"],
            "openclaw": ["openclaw-gateway", "openclaw-hub", "openclaw"],
            "picoclaw": ["picoclaw-edge", "picoclaw"],
        }.get(agent_id, [agent_id])

        for c_name in container_candidates:
            try:
                bin_name = agent_id.replace("-agent", "")
                res = subprocess.run(
                    ["docker", "exec", c_name, bin_name, "config", "show"],
                    capture_output=True,
                    text=True,
                    timeout=1,
                    env=get_docker_env(),
                )
                if res.returncode == 0 and len(res.stdout.strip()) > 10:
                    native_content = res.stdout.strip()
                    source = f"docker_exec_{c_name}_config_show"
                    file_path = f"container:{c_name}:/{fname}"
                    break
            except Exception:
                pass

    config_file = os.path.join(m.CONFIG_STORE_DIR, f"{agent_id}_config.json")
    schema = None
    if os.path.exists(config_file):
        try:
            with open(config_file, "r") as f:
                saved = json.load(f)
                if saved and isinstance(saved, dict) and "model" in saved:
                    schema = m._config_schema_to_ui(saved)
        except Exception:
            pass

    sanitized_for_read = native_content
    if agent_id in ("openclaw", "picoclaw", "zeroclaw") and isinstance(native_content, str) and native_content.strip():
        sanitized_for_read, _, _ = sanitize_raw_config_pre_save(native_content, ffmt, agent_id)

    if sanitized_for_read and len(sanitized_for_read.strip()) > 10:
        parsed_from_file = m.parse_native_content_to_schema(agent_id, sanitized_for_read, ffmt)
        if not schema:
            schema = parsed_from_file
        else:
            schema["model"] = {**schema.get("model", {}), **parsed_from_file.get("model", {})}
            schema["system"] = {**schema.get("system", {}), **parsed_from_file.get("system", {})}
            schema["channels"] = {**schema.get("channels", {}), **parsed_from_file.get("channels", {})}
            if parsed_from_file.get("storage"):
                schema["storage"] = {**schema.get("storage", {}), **parsed_from_file["storage"]}
            if parsed_from_file.get("security"):
                schema["security"] = {**schema.get("security", {}), **parsed_from_file["security"]}
            if parsed_from_file.get("fallback"):
                schema["fallback"] = {**schema.get("fallback", {}), **parsed_from_file["fallback"]}

    if not schema:
        schema = m.parse_native_content_to_schema(agent_id, "", ffmt)
        source = "default_factory_schema"

    if not native_content:
        if ffmt == "yaml":
            sto = schema.get("storage") if isinstance(schema.get("storage"), dict) else {}
            cenv = schema.get("customEnv") if isinstance(schema.get("customEnv"), dict) else {}
            everos_url = str(sto.get("vectorDbUrl") or cenv.get("EVEROS_BASE_URL") or m._resolve_default_everos_url_py()).strip().rstrip("/") or "http://everos:8888"
            everos_user_id = str(cenv.get("EVEROS_USER_ID") or getattr(m, "_resolve_everos_user_id_py", _resolve_everos_user_id_py)(agent_id)).strip() or "hermes"
            everos_transport = str(cenv.get("EVEROS_MCP_TRANSPORT") or "stdio").strip() or "stdio"
            fallback_yaml_doc: Dict[str, Any] = {
                "version": "1.0.0",
                "agent_id": agent_id,
                "agent_name": schema.get("system", {}).get("agentName", agent_id),
                "system_prompt": schema.get("system", {}).get("systemPrompt", "You are an autonomous AI."),
                "model": {
                    "provider": schema.get("model", {}).get("provider", "anthropic"),
                    "model": schema.get("model", {}).get("model", "claude-3-7-sonnet"),
                    "temperature": schema.get("model", {}).get("temperature", 0.3),
                },
                "storage": {
                    "memory_backend": sto.get("memoryBackend", "everos"),
                    "db_path": sto.get("dbPath", "/data/everos/memories"),
                    "vector_db_url": everos_url,
                },
                "mcp_servers": {
                    "everos": {
                        "enabled": True,
                        "transport": "stdio",
                        "command": "everos-mcp",
                        "args": [],
                        "env": {
                            "EVEROS_BASE_URL": everos_url,
                            "EVEROS_USER_ID": everos_user_id,
                            "EVEROS_MCP_TRANSPORT": everos_transport,
                        },
                    }
                },
                "env": {
                    "HERMES_LOG_LEVEL": "INFO",
                    "PYTHONUNBUFFERED": "1",
                    "WORKSPACE_ROOT": "/workspace",
                    **cenv,
                    "EVEROS_BASE_URL": everos_url,
                    "EVEROS_USER_ID": everos_user_id,
                    "EVEROS_MCP_TRANSPORT": everos_transport,
                },
            }
            native_content = yaml.safe_dump(fallback_yaml_doc, sort_keys=False)
        elif ffmt == "toml":
            native_content = zeroclaw_v4.build_default_zeroclaw_v4_toml(schema)
        else:
            if agent_id == "openclaw":
                native_content = json.dumps(m.sanitize_openclaw_native_obj(schema), indent=2)
            elif agent_id == "picoclaw":
                cleaned_pico, _ = sanitize_picoclaw_native_object(schema)
                native_content = json.dumps(cleaned_pico, indent=2)
            else:
                native_content = json.dumps(schema, indent=2)

    response_native_content = native_content
    if agent_id in ("openclaw", "picoclaw", "zeroclaw") and isinstance(native_content, str) and native_content.strip():
        response_native_content, _, _ = sanitize_raw_config_pre_save(native_content, ffmt, agent_id)

    return {
        "success": True,
        "agentId": agent_id,
        "nativeFileName": fname,
        "nativeFormat": ffmt,
        "nativeContent": response_native_content,
        "filePath": file_path,
        "source": source,
        "configSchema": schema,
        "config": schema,
    }


def _sync_native_config_into_container(
    m: Any,
    agent_id: str,
    content_to_write: str,
    hermes_primary: str = "/home/hermes-agent/config.yaml",
) -> Tuple[bool, str, List[str]]:
    logs: List[str] = []
    socket_path = resolve_docker_socket_path()
    has_socket = os.path.exists(socket_path) or os.environ.get("DOCKER_HOST", "").startswith("tcp://")
    if not has_socket:
        return False, "", logs

    resolved = m.docker_mgr.resolve_container_target(agent_id)
    if not resolved.get("isRealDocker"):
        return False, "", logs

    container_ref = (resolved.get("target") or resolved.get("containerName") or "").strip()
    container_name = (resolved.get("containerName") or container_ref).strip("/")
    if not container_ref or not SAFE_CONTAINER_REF_RE.match(container_ref):
        return False, container_name, logs

    try:
        inspect_res = subprocess.run(
            ["docker", "inspect", "-f", "{{.State.Running}}", container_ref],
            capture_output=True,
            text=True,
            timeout=2,
            env=get_docker_env(),
        )
        if inspect_res.returncode != 0 or inspect_res.stdout.strip().lower() != "true":
            return False, container_name, logs
    except Exception as exc:
        logs.append(f"Container inspect warning for {container_name}: {exc}")
        return False, container_name, logs

    script_by_agent = {
        "hermes-agent": (
            'target="$1"; mkdir -p "$(dirname "$target")" && cat > "$target" && '
            'for extra in /home/hermes-agent/config.yaml /home/hermes-agent/.hermes/config.yaml '
            '/root/.hermes/config.yaml /opt/hermes/config.yaml /etc/hermes/config.yaml; do '
            'if [ "$extra" != "$target" ] && [ -f "$extra" ]; then cp "$target" "$extra"; fi; done'
        ),
        "openclaw": (
            'target="$1"; mkdir -p "$(dirname "$target")" && cat > "$target" && '
            'for extra in /home/openclaw/.openclaw/config.json /home/openclaw/openclaw.json '
            '/root/.openclaw/openclaw.json /root/.openclaw/config.json /etc/openclaw/config.json; do '
            'if [ "$extra" != "$target" ] && ([ -f "$extra" ] || [ -d "$(dirname "$extra")" ]); then cp "$target" "$extra" 2>/dev/null || true; fi; done'
        ),
        "picoclaw": (
            'target="$1"; mkdir -p "$(dirname "$target")" && cat > "$target" && '
            'for extra in /home/picoclaw/config.json /home/sipeed/.picoclaw/config.json '
            '/root/.picoclaw/config.json /etc/picoclaw/config.json; do '
            'if [ "$extra" != "$target" ] && ([ -f "$extra" ] || [ -d "$(dirname "$extra")" ]); then cp "$target" "$extra" 2>/dev/null || true; fi; done'
        ),
        "zeroclaw": (
            'target="$1"; mkdir -p "$(dirname "$target")" && cat > "$target" && '
            'for extra in /home/zeroclaw/.zeroclaw/config.toml /root/.zeroclaw/config.toml /etc/zeroclaw/config.toml; do '
            'if [ "$extra" != "$target" ] && [ -f "$extra" ]; then cp "$target" "$extra" 2>/dev/null || true; fi; done'
        ),
    }
    target_by_agent = {
        "hermes-agent": hermes_primary if (hermes_primary and hermes_primary.startswith("/")) else "/home/hermes-agent/config.yaml",
        "openclaw": "/home/openclaw/.openclaw/openclaw.json",
        "picoclaw": "/home/picoclaw/.picoclaw/config.json",
        "zeroclaw": "/home/zeroclaw/config.toml",
    }
    script = script_by_agent.get(agent_id)
    primary_target = target_by_agent.get(agent_id)
    if not script or not primary_target:
        return False, container_name, logs

    def _run_exec(as_root: bool = False) -> subprocess.CompletedProcess:
        cmd = ["docker", "exec", "-i"]
        if as_root:
            cmd.extend(["-u", "0"])
        cmd.extend([container_ref, "sh", "-c", script, "_", primary_target])
        return subprocess.run(
            cmd,
            input=content_to_write,
            capture_output=True,
            text=True,
            timeout=5,
            env=get_docker_env(),
        )

    try:
        res = _run_exec(as_root=False)
        if res.returncode != 0 and "permission denied" in (res.stderr or "").lower():
            res = _run_exec(as_root=True)
        if res.returncode == 0:
            logs.append(f"Synced {primary_target} inside running container {container_name}.")
            return True, container_name, logs
        err_msg = (res.stderr or res.stdout or f"exit code {res.returncode}").strip()
        logs.append(f"Container config sync warning for {container_name} ({primary_target}): {err_msg}")
        return False, container_name, logs
    except Exception as exc:
        logs.append(f"Container config sync warning for {container_name} ({primary_target}): {exc}")
        return False, container_name, logs


@router.api_route("/api/agents/{agent_id}/config", methods=["POST", "PUT"])
def save_config(agent_id: str, payload: Dict[str, Any] = Body(...)):
    m = _m()
    valid_agents = {"hermes-agent", "zeroclaw", "openclaw", "picoclaw"}
    if agent_id not in valid_agents:
        raise HTTPException(status_code=404, detail=f"Agent '{agent_id}' not found.")

    cfg = payload.get("config")
    if not cfg or not isinstance(cfg, dict):
        if "model" in payload or "system" in payload or "channels" in payload:
            cfg = payload

    runtime_secret_overrides: Dict[str, str] = {}
    raw_discord_input: Optional_Dict = None
    discord_env_synced = False
    if isinstance(cfg, dict):
        discord_input = (cfg.get("channels") or {}).get("discord") if isinstance(cfg.get("channels"), dict) else None
        if isinstance(discord_input, dict):
            raw_discord_input = dict(discord_input)
            sync_res = m._sync_agent_discord_env_vars_py(
                agent_id,
                discord_input,
                ensure_template_keys=bool(discord_input.get("enabled") or agent_id in ("picoclaw", "zeroclaw", "openclaw")),
            )
            runtime_secret_overrides.update(sync_res.get("runtimeOverrides") or {})
            discord_env_synced = bool(sync_res.get("syncedKeys"))
        storage_input = cfg.get("storage")
        if isinstance(storage_input, dict):
            normalized_storage_input = m._normalize_storage_for_read_py(agent_id, storage_input)
            cfg = {**cfg, "storage": normalized_storage_input}
            if normalized_storage_input.get("memoryBackend") == "everos" or normalized_storage_input.get("syncWithEverOS"):
                m._sync_agent_everos_env_vars_py(agent_id, normalized_storage_input, only_if_missing=False)

    presave_sanitized_fields: List[str] = []
    if isinstance(cfg, dict):
        cfg, _, sec_fields = sanitize_pre_save_payload(cfg, agent_id)
        presave_sanitized_fields.extend(sec_fields)
        if agent_id in ("picoclaw", "zeroclaw") and isinstance(cfg.get("version"), str):
            cfg["version"] = convert_legacy_version_to_int(cfg["version"], agent_id)

    native_content = payload.get("nativeContent")
    has_native_content = isinstance(native_content, str) and bool(native_content)
    if agent_id == "zeroclaw" and has_native_content:
        raise HTTPException(
            status_code=409,
            detail="Use ZeroClaw repair preview to review and apply native configuration changes.",
        )
    if agent_id == "picoclaw" and has_native_content:
        try:
            parsed_picoclaw = json.loads(native_content)
        except json.JSONDecodeError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid PicoClaw JSON: {exc}") from exc
        if not isinstance(parsed_picoclaw, dict):
            raise HTTPException(status_code=400, detail="PicoClaw nativeContent must be a JSON object.")
    if agent_id == "openclaw":
        if m._has_invalid_openclaw_default_tools(cfg):
            raise HTTPException(status_code=409, detail="Use OpenClaw repair preview to resolve agents.defaults.tools.")
        if has_native_content:
            try:
                parsed_openclaw = json.loads(native_content)
            except json.JSONDecodeError as exc:
                raise HTTPException(status_code=400, detail=f"Invalid OpenClaw JSON: {exc}") from exc
            if m._has_invalid_openclaw_default_tools(parsed_openclaw):
                raise HTTPException(status_code=409, detail="Use OpenClaw repair preview to resolve agents.defaults.tools.")
    has_config = isinstance(cfg, dict) and any(key in cfg for key in ("model", "system", "channels"))
    if not has_config and not has_native_content:
        raise HTTPException(status_code=400, detail="A config object or non-empty nativeContent is required.")

    if cfg and isinstance(cfg, dict) and ("model" in cfg or "system" in cfg or "channels" in cfg or "gateway" in cfg):
        if agent_id == "openclaw":
            persist_before = m.read_persistence_all()
            prev_gw = (
                (persist_before.get("gateway") if isinstance(persist_before.get("gateway"), dict) else None)
                or ((persist_before.get("configs") or {}).get("openclaw") or {}).get("gateway")
                or {}
            )
            gw = cfg.get("gateway") if isinstance(cfg.get("gateway"), dict) else {}
            merged_gw = {
                "port": 8082,
                "mode": "local",
                "bind": "lan",
                "auth": {"mode": "token", "token": os.environ.get("OPENCLAW_GATEWAY_TOKEN", "")},
                **prev_gw,
                **gw,
            }
            if not str(merged_gw.get("mode") or "").strip():
                merged_gw["mode"] = str(prev_gw.get("mode") or "local").strip() or "local"
            cfg["gateway"] = merged_gw
            merged_persist, _is_gw_write, _ = m.merge_persistence_safely(
                persist_before,
                {"gateway": merged_gw, "configs": {"openclaw": cfg}},
                f"POST/PUT /api/agents/{agent_id}/config",
            )
            m.write_persistence_all(merged_persist, f"POST/PUT /api/agents/{agent_id}/config", force_gateway_audit=True)
        elif agent_id == "picoclaw":
            persist_before = m.read_persistence_all()
            merged_persist, is_gw_write, _ = m.merge_persistence_safely(
                persist_before,
                {"configs": {"picoclaw": cfg}},
                f"POST/PUT /api/agents/{agent_id}/config",
            )
            m.write_persistence_all(merged_persist, f"POST/PUT /api/agents/{agent_id}/config", force_gateway_audit=is_gw_write)
        config_file = os.path.join(m.CONFIG_STORE_DIR, f"{agent_id}_config.json")
        try:
            with open(config_file, "w") as f:
                json.dump(cfg, f, indent=2)
        except (OSError, TypeError, ValueError) as exc:
            m.logger.exception("Failed to save schema config for %s", agent_id)
            raise HTTPException(status_code=500, detail="Failed to save schema config.") from exc

    if agent_id == "openclaw" and not has_native_content and isinstance(cfg, dict):
        persist_gw = m.read_persistence_all().get("gateway")
        native_content = json.dumps(m.sanitize_openclaw_native_obj(cfg, persist_gw), indent=2)
        has_native_content = True
    elif agent_id == "picoclaw" and not has_native_content and isinstance(cfg, dict):
        base_pico = m._load_existing_picoclaw_base_py()
        cleaned_pico, _ = sanitize_picoclaw_native_object(cfg, base_pico)
        cleaned_pico = m._ensure_picoclaw_discord_channel_py(
            cleaned_pico, raw_discord_input, runtime_secret_overrides, base_pico
        )
        native_content = json.dumps(cleaned_pico, indent=2)
        has_native_content = True

    zeroclaw_discord_logs: List[str] = []
    if agent_id == "zeroclaw" and not has_native_content and isinstance(cfg, dict):
        base_zeroclaw = ""
        for cand in (
            "/home/zeroclaw/config.toml",
            "/opt/bots/home/zeroclaw/config.toml",
            "/data/clawdock/zeroclaw.toml",
            os.path.join("data", "clawdock", "zeroclaw.toml"),
        ):
            if os.path.isfile(cand):
                try:
                    raw_cand = Path(cand).read_text(encoding="utf-8")
                    if raw_cand.strip():
                        base_zeroclaw = raw_cand
                        break
                except OSError:
                    continue
        native_content = zeroclaw_v4.merge_zeroclaw_toml_config(base_zeroclaw, cfg, preserve_secrets=True)
        has_native_content = True
    elif agent_id == "hermes-agent" and not has_native_content and isinstance(cfg, dict):
        base_hermes_doc: Dict[str, Any] = {}
        for hcand in (
            "/home/hermes-agent/config.yaml",
            "/opt/bots/home/hermes-agent/config.yaml",
            "/data/clawdock/config.yaml",
            os.path.join("data", "clawdock", "config.yaml"),
        ):
            if os.path.isfile(hcand):
                try:
                    loaded_h = yaml.safe_load(Path(hcand).read_text(encoding="utf-8"))
                    if isinstance(loaded_h, dict):
                        base_hermes_doc = loaded_h
                        break
                except Exception:
                    continue
        h_doc = dict(base_hermes_doc)
        h_doc.setdefault("version", "1.0.0")
        h_doc["agent_id"] = cfg.get("agentId") or h_doc.get("agent_id") or "hermes-agent"
        sys_cfg = cfg.get("system") if isinstance(cfg.get("system"), dict) else {}
        if sys_cfg:
            h_doc["agent_name"] = sys_cfg.get("agentName") or h_doc.get("agent_name") or "Hermes Code Assistant"
            h_doc["persona"] = sys_cfg.get("personaName") or h_doc.get("persona") or "Hermes Prime"
            h_doc["system_preset"] = sys_cfg.get("preset") or h_doc.get("system_preset") or "engineer"
            if sys_cfg.get("systemPrompt") is not None:
                h_doc["system_prompt"] = sys_cfg["systemPrompt"]
        m_cfg = cfg.get("model") if isinstance(cfg.get("model"), dict) else {}
        if m_cfg:
            h_model = dict(h_doc.get("model")) if isinstance(h_doc.get("model"), dict) else {}
            mod_name = m_cfg.get("model") or m_cfg.get("default") or h_model.get("model") or "gemma4-soul:latest"
            h_model["provider"] = "custom" if m_cfg.get("provider") == "ollama" else (m_cfg.get("provider") or h_model.get("provider") or "custom")
            h_model["model"] = mod_name
            h_model["default"] = mod_name
            if m_cfg.get("temperature") is not None:
                h_model["temperature"] = m_cfg["temperature"]
            if m_cfg.get("maxTokens") is not None:
                h_model["maxTokens"] = m_cfg["maxTokens"]
            if m_cfg.get("contextWindow") is not None:
                h_model["contextWindow"] = m_cfg["contextWindow"]
            if m_cfg.get("baseUrl"):
                h_model["baseUrl"] = m_cfg["baseUrl"]
                burl = str(m_cfg["baseUrl"]).rstrip("/")
                h_model["base_url"] = burl if burl.endswith("/v1") else f"{burl}/v1"
            h_doc["model"] = h_model
        sto_cfg = cfg.get("storage") if isinstance(cfg.get("storage"), dict) else {}
        cenv_cfg = cfg.get("customEnv") if isinstance(cfg.get("customEnv"), dict) else {}
        existing_h_sto = h_doc.get("storage") if isinstance(h_doc.get("storage"), dict) else {}
        existing_h_env = h_doc.get("env") if isinstance(h_doc.get("env"), dict) else {}
        active_backend = str(sto_cfg.get("memoryBackend") or existing_h_sto.get("memory_backend") or "everos").strip() or "everos"
        everos_active = active_backend == "everos" or bool(sto_cfg.get("syncWithEverOS"))
        raw_stor_url = str(sto_cfg.get("vectorDbUrl") or "").strip().rstrip("/")
        raw_env_url = str(cenv_cfg.get("EVEROS_BASE_URL") or "").strip().rstrip("/")
        everos_url = (
            raw_stor_url
            if (raw_stor_url and raw_stor_url != "http://everos:8888")
            else (raw_env_url or raw_stor_url or str(existing_h_env.get("EVEROS_BASE_URL") or m._resolve_default_everos_url_py()).strip().rstrip("/"))
        ) or "http://everos:8888"
        everos_user_id = str(cenv_cfg.get("EVEROS_USER_ID") or existing_h_env.get("EVEROS_USER_ID") or getattr(m, "_resolve_everos_user_id_py", _resolve_everos_user_id_py)("hermes-agent")).strip() or "hermes"
        everos_transport = str(cenv_cfg.get("EVEROS_MCP_TRANSPORT") or existing_h_env.get("EVEROS_MCP_TRANSPORT") or "stdio").strip() or "stdio"
        h_doc["storage"] = {
            **existing_h_sto,
            "memory_backend": active_backend,
            "db_path": sto_cfg.get("dbPath") or existing_h_sto.get("db_path") or "/data/everos/memories",
            "vector_db_url": everos_url,
        }
        merged_h_env: Dict[str, str] = {
            **{str(k): str(v if v is not None else "") for k, v in existing_h_env.items()},
            **{str(k): str(v if v is not None else "") for k, v in cenv_cfg.items()},
        }
        if everos_active:
            merged_h_env["EVEROS_BASE_URL"] = everos_url
            merged_h_env["EVEROS_USER_ID"] = everos_user_id
            merged_h_env["EVEROS_MCP_TRANSPORT"] = everos_transport
            mcp_doc = dict(h_doc.get("mcp_servers")) if isinstance(h_doc.get("mcp_servers"), dict) else {}
            prev_ev = mcp_doc.get("everos") if isinstance(mcp_doc.get("everos"), dict) else {}
            is_http = prev_ev.get("transport") == "http" or (bool(prev_ev.get("url")) and not prev_ev.get("command"))
            ev_env = dict(prev_ev.get("env")) if isinstance(prev_ev.get("env"), dict) else {}
            ev_env["EVEROS_BASE_URL"] = everos_url
            ev_env["EVEROS_USER_ID"] = everos_user_id
            if is_http:
                mcp_doc["everos"] = {**prev_ev, "enabled": prev_ev.get("enabled", True) is not False, "env": ev_env}
            else:
                ev_env["EVEROS_MCP_TRANSPORT"] = everos_transport
                mcp_doc["everos"] = {
                    **prev_ev,
                    "enabled": prev_ev.get("enabled", True) is not False,
                    "transport": "stdio",
                    "command": prev_ev.get("command") or "everos-mcp",
                    "args": prev_ev["args"] if isinstance(prev_ev.get("args"), list) else [],
                    "env": ev_env,
                }
            h_doc["mcp_servers"] = mcp_doc
        h_doc["env"] = merged_h_env
        native_content = yaml.safe_dump(h_doc, sort_keys=False)
        has_native_content = True

    sync_logs: List[str] = []
    synced_paths: List[str] = []
    failed_targets: List[Tuple[str, str]] = []
    container_synced = False

    if has_native_content:
        if agent_id == "openclaw":
            try:
                persist_gw = m.read_persistence_all().get("gateway")
                parsed_native = json.loads(native_content)
                if isinstance(parsed_native, dict):
                    cleaned_native = m.sanitize_openclaw_native_obj(parsed_native, persist_gw)
                    native_content = json.dumps(cleaned_native, indent=2)
            except Exception:
                pass
        elif agent_id == "picoclaw":
            try:
                base_pico = m._load_existing_picoclaw_base_py()
                parsed_native = json.loads(native_content)
                if isinstance(parsed_native, dict):
                    cleaned_native, _ = sanitize_picoclaw_native_object(parsed_native, base_pico)
                    cleaned_native = m._ensure_picoclaw_discord_channel_py(
                        cleaned_native, raw_discord_input, runtime_secret_overrides, base_pico
                    )
                    native_content = json.dumps(cleaned_native, indent=2)
            except Exception:
                pass
        file_map = {
            "hermes-agent": "config.yaml",
            "zeroclaw": "zeroclaw.toml",
            "openclaw": "openclaw.json",
            "picoclaw": "picoclaw.json",
        }
        fmt_map = {
            "hermes-agent": "yaml",
            "zeroclaw": "toml",
            "openclaw": "json",
            "picoclaw": "json",
        }
        fname = file_map[agent_id]
        raw_content, raw_mod, raw_sec_fields = sanitize_raw_config_pre_save(
            native_content, fmt_map[agent_id], agent_id
        )
        if raw_mod:
            native_content = raw_content
            for f in raw_sec_fields:
                if f not in presave_sanitized_fields:
                    presave_sanitized_fields.append(f)

        if presave_sanitized_fields:
            try:
                m.CONFIG_MIGRATOR.record_runtime_sanitization(agent_id, fname, presave_sanitized_fields)
            except Exception:
                pass

        saved = False
        last_error = None
        seen_real_paths = set()
        for dir_path in ["/data/clawdock", os.path.join("data", "clawdock")]:
            target_store_path = os.path.join(dir_path, fname)
            real_store_path = os.path.realpath(target_store_path)
            if real_store_path in seen_real_paths:
                continue
            seen_real_paths.add(real_store_path)
            try:
                os.makedirs(dir_path, exist_ok=True)
                with open(target_store_path, "w", encoding="utf-8") as f:
                    f.write(native_content)
                saved = True
                synced_paths.append(target_store_path)
            except OSError as exc:
                last_error = exc
                m.logger.warning("Could not save native config to %s: %s", dir_path, exc)
        if not saved:
            m.logger.error("Failed to save native config for %s: %s", agent_id, last_error)
            raise HTTPException(status_code=500, detail="Failed to save native config.") from last_error

        hermes_primary, hermes_explicit_save, hermes_read_candidates, hermes_write_targets = (
            _resolve_hermes_config_paths() if agent_id == "hermes-agent" else ("", None, [], [])
        )
        home_targets = {
            "hermes-agent": hermes_write_targets,
            "zeroclaw": [
                "/home/zeroclaw/config.toml",
                "/opt/bots/home/zeroclaw/config.toml",
                "/home/zeroclaw/.zeroclaw/config.toml",
            ],
            "openclaw": [
                "/home/openclaw/.openclaw/openclaw.json",
                "/home/openclaw/openclaw.json",
                "/home/openclaw/.openclaw/config.json",
                "/home/openclaw/config.json",
                "/opt/bots/home/openclaw/.openclaw/openclaw.json",
                "/opt/bots/home/openclaw/openclaw.json",
                "/opt/bots/home/openclaw/.openclaw/config.json",
                "/opt/bots/home/openclaw/config.json",
                os.path.join(m.CONFIG_STORE_DIR, "openclaw.json"),
            ],
            "picoclaw": [
                "/home/picoclaw/.picoclaw/config.json",
                "/home/picoclaw/config.json",
                "/home/picoclaw/picoclaw.json",
                "/opt/bots/home/picoclaw/.picoclaw/config.json",
                "/home/sipeed/.picoclaw/config.json",
            ],
        }.get(agent_id, [])
        container_native_content = (
            m._resolve_runtime_config_secrets_py(native_content, agent_id, runtime_secret_overrides)
            if agent_id == "picoclaw"
            else m._resolve_openclaw_runtime_content_py(native_content, runtime_secret_overrides, raw_discord_input)
            if agent_id == "openclaw"
            else native_content
        )
        for target_path in home_targets:
            if agent_id == "zeroclaw" and target_path.endswith("/.zeroclaw/config.toml") and not os.path.isfile(target_path):
                continue
            if (
                agent_id == "hermes-agent"
                and target_path != hermes_explicit_save
                and "/.hermes/" in target_path
                and not os.path.isfile(target_path)
            ):
                continue
            parent_dir = os.path.dirname(target_path)
            is_explicit_hermes_target = agent_id == "hermes-agent" and hermes_explicit_save is not None and target_path == hermes_explicit_save
            is_persist_store_target = agent_id == "openclaw" and target_path.startswith(m.CONFIG_STORE_DIR)
            if is_explicit_hermes_target:
                root_exists = os.path.isdir(parent_dir)
            elif target_path.startswith("/opt/bots/home/"):
                root_exists = os.path.isdir("/opt/bots/home/" + agent_id)
            elif target_path.startswith(m.CONFIG_STORE_DIR):
                root_exists = os.path.isdir(m.CONFIG_STORE_DIR)
            elif target_path.startswith("/home/sipeed/"):
                root_exists = os.path.isdir("/home/sipeed")
            else:
                root_exists = os.path.isdir(f"/home/{agent_id}")
            if root_exists:
                try:
                    os.makedirs(parent_dir, exist_ok=True)
                    content_to_write = native_content if is_persist_store_target else container_native_content
                    if agent_id == "zeroclaw":
                        existing_rt = Path(target_path).read_text(encoding="utf-8") if os.path.isfile(target_path) else ""
                        content_to_write = (
                            zeroclaw_v4.merge_zeroclaw_toml_config(existing_rt, cfg, preserve_secrets=True)
                            if (existing_rt and isinstance(cfg, dict))
                            else (existing_rt or container_native_content)
                        )
                    with open(target_path, "w", encoding="utf-8") as f:
                        f.write(content_to_write)
                    if agent_id in ("picoclaw", "zeroclaw") or (agent_id == "openclaw" and not is_persist_store_target):
                        os.chmod(target_path, 0o600)
                    synced_paths.append(target_path)
                    sync_logs.append(f"Synced native config to {target_path}")
                except OSError as exc:
                    m.logger.warning("Home config sync failed for %s: %s", target_path, exc)
                    failed_targets.append((target_path, str(exc)))
                    sync_logs.append(f"Warning: could not write {target_path}: {exc}")

        container_synced, _synced_cname, container_exec_logs = _sync_native_config_into_container(
            m,
            agent_id,
            container_native_content,
            hermes_primary=hermes_primary or "/home/hermes-agent/config.yaml",
        )
        sync_logs.extend(container_exec_logs)

        active_read_candidates = (
            hermes_read_candidates
            if agent_id == "hermes-agent"
            else [
                "/home/openclaw/.openclaw/openclaw.json",
                "/opt/bots/home/openclaw/.openclaw/openclaw.json",
                "/home/openclaw/openclaw.json",
                "/opt/bots/home/openclaw/openclaw.json",
            ]
            if agent_id == "openclaw"
            else [
                "/home/zeroclaw/config.toml",
                "/opt/bots/home/zeroclaw/config.toml",
            ]
            if agent_id == "zeroclaw"
            else []
        )
        blocked_active_targets = [
            (p, err) for (p, err) in failed_targets if os.path.isfile(p) and p in active_read_candidates
        ]
        if blocked_active_targets and not container_synced:
            failed_list = ", ".join(f"{p} ({err})" for p, err in blocked_active_targets)
            raise HTTPException(
                status_code=500,
                detail=(
                    f"Saved backup copy to /data/clawdock/{fname}, but could not update active runtime config "
                    f"at {failed_list}. Fix file ownership/permissions or ensure the container is running."
                ),
            )

        if agent_id == "zeroclaw" and isinstance(raw_discord_input, dict):
            zeroclaw_discord_logs = m._sync_zeroclaw_discord_toml_files_py(raw_discord_input, runtime_secret_overrides)
        elif agent_id == "openclaw":
            gw = m._get_persisted_gateway_settings()
            parsed_saved_oc = None
            try:
                cand_oc = json.loads(native_content)
                if isinstance(cand_oc, dict):
                    parsed_saved_oc = cand_oc
            except Exception:
                parsed_saved_oc = None
            m.sync_openclaw_gateway_config(
                mode=gw["mode"],
                port=gw["port"],
                bind=gw["bind"],
                auth=gw["auth"],
                restart_if_needed=False,
                override_obj=parsed_saved_oc,
                runtime_overrides=runtime_secret_overrides,
                discord_input=raw_discord_input,
                skip_container_sync=container_synced,
                run_cli_onboard=False,
            )

    raw_restart = payload.get("restartContainer")
    if raw_restart is None:
        raw_restart = payload.get("restart")
    should_restart = True if raw_restart is None else bool(raw_restart)

    restart_result: Dict[str, Any] = {}
    exec_logs: List[str] = [f"Saved configuration for {agent_id}.", *sync_logs, *zeroclaw_discord_logs]
    container_restarted = False

    if should_restart:
        recreated_via_compose = False
        if (
            agent_id in ("picoclaw", "zeroclaw", "openclaw")
            and discord_env_synced
            and os.environ.get("CLAWDOCK_ENABLE_COMPOSE_UPDATES", "").lower() == "true"
        ):
            try:
                rec = m.env_files.recreate(f"{agent_id}-compose")
                exec_logs.append(rec.get("message") or f"Recreated {agent_id} container to reload .env variables.")
                det = m.docker_mgr.detect_agent(agent_id) or {}
                restart_result = {
                    "success": True,
                    "restarted": True,
                    "containerRestarted": True,
                    "recreated": True,
                    "containerId": det.get("containerId"),
                    "containerName": det.get("containerName") or agent_id,
                    "status": det.get("status") or "running",
                }
                container_restarted = True
                recreated_via_compose = True
            except Exception as rec_exc:
                exec_logs.append(
                    f"Compose recreate unavailable ({getattr(rec_exc, 'detail', rec_exc)}); falling back to container restart."
                )
        if not recreated_via_compose:
            restart_result = m.docker_mgr.restart_container(agent_id)
            exec_logs.extend(restart_result.get("execLogs") or [])
            if not restart_result.get("success"):
                m.logger.error("Config for %s was saved, but its container did not restart: %s", agent_id, restart_result)
                raise HTTPException(
                    status_code=502,
                    detail=restart_result.get("error") or f"Config saved, but container for {agent_id} could not be restarted.",
                )
            container_restarted = bool(restart_result.get("containerRestarted", restart_result.get("restarted", True)))
        if agent_id in m.AGENT_STATES:
            m.AGENT_STATES[agent_id]["status"] = restart_result.get("status", "running")
            if restart_result.get("containerId"):
                m.AGENT_STATES[agent_id]["containerId"] = restart_result["containerId"]
            m.AGENT_STATES[agent_id].setdefault("logs", []).append(
                f"[Docker Engine] Saved configuration and {'recreated' if recreated_via_compose else 'restarted'} {restart_result.get('containerName', agent_id)}."
            )

    return {
        "success": True,
        "agentId": agent_id,
        **({"nativeContent": native_content} if has_native_content and isinstance(native_content, str) else {}),
        "restarted": should_restart and container_restarted,
        "containerRestarted": container_restarted,
        "containerSynced": container_synced,
        "syncedPaths": synced_paths,
        "containerId": restart_result.get("containerId"),
        "containerName": restart_result.get("containerName"),
        "status": restart_result.get("status"),
        "sanitizedFields": presave_sanitized_fields,
        "execLogs": exec_logs,
        "message": (
            f"Saved config for {agent_id} and restarted container {restart_result.get('containerName', agent_id)}."
            if should_restart and container_restarted
            else f"Saved config for {agent_id}."
        ),
    }


Optional_Dict = Any


@router.api_route("/api/agents/{agent_id}/exec", methods=["GET", "POST", "PUT", "OPTIONS"])
async def execute_agent_command(agent_id: str, request: Request):
    m = _m()
    if request.method == "OPTIONS":
        return JSONResponse(
            content={"success": True},
            headers={"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*"},
        )

    body = {}
    if request.method in ["POST", "PUT"]:
        try:
            body = await request.json()
        except Exception:
            body = {}

    command = body.get("command") or request.query_params.get("command")
    dry_run = (
        (isinstance(body, dict) and body.get("dryRun") in (True, "true", "1", 1))
        or request.query_params.get("dryRun") in ("true", "1")
    )
    if not command:
        raise HTTPException(status_code=400, detail="A 'command' is required in the request body or query parameters.")

    trimmed_cmd = command.strip()
    m.logger.info(f"[Python Exec] Agent: {agent_id}, Command: {trimmed_cmd}")

    container_candidates = {
        "hermes-agent": ["hermes-agent-core", "hermes-agent"],
        "zeroclaw": ["zeroclaw-daemon", "zeroclaw"],
        "openclaw": ["openclaw-gateway", "openclaw-hub", "openclaw"],
        "picoclaw": ["picoclaw-launcher", "picoclaw-edge", "picoclaw"],
    }.get(agent_id, [agent_id])

    target_container = ""
    container_running = False
    socket_path = resolve_docker_socket_path()
    has_socket = os.path.exists(socket_path) or os.environ.get("DOCKER_HOST", "").startswith("tcp://")

    if has_socket:
        for c_name in container_candidates:
            try:
                res = subprocess.run(
                    ["docker", "inspect", "-f", "{{.State.Running}}", c_name],
                    capture_output=True,
                    text=True,
                    timeout=1,
                    env=get_docker_env(),
                )
                if res.returncode == 0 and res.stdout.strip() == "true":
                    target_container = c_name
                    container_running = True
                    break
            except Exception:
                pass

    if not container_running:
        if dry_run:
            if "migrate" in trimmed_cmd:
                simulated_output = f"[dry-run] Would execute migration for {agent_id}...\n[dry-run] Schema preview complete."
            elif "status" in trimmed_cmd:
                simulated_output = f"[dry-run] {agent_id} preview status: active"
            else:
                simulated_output = f"[dry-run] Simulated: {trimmed_cmd}"

            return {
                "success": True,
                "agentId": agent_id,
                "command": trimmed_cmd,
                "output": simulated_output,
                "isSimulated": True,
                "simulated": True,
                "dryRun": True,
                "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            }

        remediation = m.docker_mgr._docker_remediation_steps()
        if not has_socket:
            return JSONResponse(
                status_code=503,
                content={
                    "success": False,
                    "agentId": agent_id,
                    "command": trimmed_cmd,
                    "output": "",
                    "error": f"Docker control channel unavailable at {socket_path}; cannot execute '{trimmed_cmd}' without a live container or dryRun=true.",
                    "remediation": remediation,
                    "simulated": False,
                    "isSimulated": False,
                    "dryRun": False,
                    "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                },
            )
        return JSONResponse(
            status_code=409,
            content={
                "success": False,
                "agentId": agent_id,
                "command": trimmed_cmd,
                "output": f"[Docker Engine Error] Container {agent_id} is stopped. Cannot execute: {trimmed_cmd}",
                "error": f"Container for agent '{agent_id}' is not running. Start the container or pass dryRun=true.",
                "remediation": remediation,
                "simulated": False,
                "isSimulated": False,
                "dryRun": False,
                "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            },
        )

    try:
        sanitized = trimmed_cmd.replace('"', '\\"')
        exec_cmd = ["docker", "exec", target_container, "sh", "-c", sanitized]
        res = subprocess.run(exec_cmd, capture_output=True, text=True, timeout=15, env=get_docker_env())
        output = res.stdout.strip() or res.stderr.strip() or "Command executed successfully (no output)."
        if agent_id in m.AGENT_STATES:
            m.AGENT_STATES[agent_id]["logs"].append(f"[docker exec {target_container}] $ {trimmed_cmd}\n{output}")

        return {
            "success": res.returncode == 0,
            "agentId": agent_id,
            "command": trimmed_cmd,
            "container": target_container,
            "output": output,
            "exitCode": res.returncode,
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        }
    except Exception as e:
        return {
            "success": False,
            "agentId": agent_id,
            "command": trimmed_cmd,
            "error": str(e),
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        }


@router.get("/api/agents/{agent_id}/logs")
def get_agent_logs(agent_id: str, tail: int = 200):
    m = _m()
    if agent_id not in ALLOWED_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agentId"})
    clamped_tail = max(1, min(1000, int(tail or 200)))
    result = m.docker_mgr.get_container_logs(agent_id, tail=clamped_tail)
    if result.get("logs") is not None:
        return result

    state = m.AGENT_STATES.get(agent_id, {})
    buffered = list(state.get("logs", []))[-clamped_tail:]
    result["logs"] = buffered
    return result


@router.get("/api/agents/{agent_id}/logs/stream")
def stream_agent_logs(agent_id: str, request: Request, tail: int = 100):
    m = _m()
    if agent_id not in ALLOWED_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agentId"})

    clamped_tail = max(1, min(500, int(tail or 100)))
    resolved = m.docker_mgr.resolve_container_target(agent_id)
    target = resolved.get("target", "")
    command_display = f"docker logs -f -t {target or resolved.get('containerName') or agent_id}"

    def sse_event(event: str, data: Dict[str, Any]) -> str:
        return f"event: {event}\ndata: {json.dumps(data)}\n\n"

    def event_generator():
        yield sse_event(
            "meta",
            {
                "agentId": agent_id,
                "containerId": resolved.get("containerId", ""),
                "containerName": resolved.get("containerName", ""),
                "command": command_display,
                "source": "docker_logs" if resolved.get("isRealDocker") else "buffer",
            },
        )

        if resolved.get("isRealDocker") and target and SAFE_CONTAINER_REF_RE.match(target):
            proc = None
            try:
                proc = subprocess.Popen(
                    ["docker", "logs", "-f", "-t", "--tail", str(clamped_tail), target],
                    stdout=subprocess.PIPE,
                    stderr=subprocess.STDOUT,
                    text=True,
                    bufsize=1,
                    env=get_docker_env(),
                )
                assert proc.stdout is not None
                for raw_line in proc.stdout:
                    line = raw_line.rstrip("\r\n")
                    if line:
                        yield sse_event("log", {"line": line, "stream": "stdout"})
                yield sse_event("end", {"code": proc.poll() or 0})
            except Exception as exc:
                yield sse_event("stream_error", {"error": str(exc)})
            finally:
                if proc is not None and proc.poll() is None:
                    try:
                        proc.terminate()
                        proc.wait(timeout=1.5)
                    except Exception:
                        try:
                            proc.kill()
                        except Exception:
                            pass
            return

        state_logs = list(m.AGENT_STATES.get(agent_id, {}).get("logs", []))[-clamped_tail:]
        for line in state_logs:
            yield sse_event("log", {"line": line, "stream": "buffer"})
        seen = len(m.AGENT_STATES.get(agent_id, {}).get("logs", []))
        ticks = 0
        while ticks < 150:
            time.sleep(2.0)
            ticks += 1
            current = list(m.AGENT_STATES.get(agent_id, {}).get("logs", []))
            if len(current) < seen:
                seen = 0
            if len(current) > seen:
                for line in current[seen:]:
                    yield sse_event("log", {"line": line, "stream": "buffer"})
                seen = len(current)
            elif ticks % 7 == 0:
                yield ": keepalive\n\n"

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


def _container_config_read_targets(agent_id: str) -> List[str]:
    if agent_id == "hermes-agent":
        primary, _, _, _ = _resolve_hermes_config_paths()
        items = [primary, "/home/hermes-agent/config.yaml", "/home/hermes-agent/.hermes/config.yaml"]
        return list(dict.fromkeys([p for p in items if p]))
    if agent_id == "zeroclaw":
        return ["/home/zeroclaw/config.toml", "/root/.zeroclaw/config.toml", "/home/zeroclaw/.zeroclaw/config.toml"]
    if agent_id == "openclaw":
        return ["/home/openclaw/.openclaw/openclaw.json", "/home/openclaw/openclaw.json", "/root/.openclaw/openclaw.json"]
    return ["/home/picoclaw/.picoclaw/config.json", "/root/.picoclaw/config.json", "/home/sipeed/.picoclaw/config.json"]


def _model_matches_expected(persisted: Optional[str], expected: str) -> bool:
    if not persisted or not expected:
        return False
    p = persisted.strip().lower()
    e = expected.strip().lower()
    return p == e or p.endswith(f"/{e}") or e.endswith(f"/{p}")


@router.post("/api/agents/{agent_id}/native-diff")
async def compute_agent_native_diff(agent_id: str, request: Request) -> Any:
    if agent_id not in ALLOWED_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": f"Unsupported agentId '{agent_id}'."})
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    proposed = body.get("proposedNativeContent")
    if not isinstance(proposed, str) or not proposed.strip():
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": "proposedNativeContent must be a non-empty string."},
        )

    current = body.get("currentNativeContent") if isinstance(body.get("currentNativeContent"), str) else ""
    file_name = (
        "config.yaml"
        if agent_id == "hermes-agent"
        else ("config.toml" if agent_id == "zeroclaw" else ("openclaw.json" if agent_id == "openclaw" else "config.json"))
    )
    file_path = ""
    source = "request_snapshot"

    if not current:
        try:
            current_data = docker_exec_config(agent_id)
            if isinstance(current_data, dict):
                current = str(current_data.get("nativeContent") or "")
                file_name = str(current_data.get("nativeFileName") or file_name)
                file_path = str(current_data.get("filePath") or "")
                source = str(current_data.get("source") or source)
        except Exception:
            current = ""

    diff = compute_unified_line_diff(current, proposed)
    return {
        "success": True,
        "agentId": agent_id,
        "fileName": file_name,
        "filePath": file_path,
        "source": source,
        **diff,
        "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }


@router.post("/api/agents/{agent_id}/verify-persistence")
async def verify_agent_persistence(agent_id: str, request: Request) -> Any:
    if agent_id not in ALLOWED_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": f"Unsupported agentId '{agent_id}'."})
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    expected_model = body.get("expectedModel").strip() if isinstance(body.get("expectedModel"), str) else ""
    expected_provider = body.get("expectedProvider").strip() if isinstance(body.get("expectedProvider"), str) else ""
    expect_everos = body.get("expectEveros") is True
    raw_mcp_names = body.get("expectedMcpNames")
    expected_mcp_names = (
        [n.strip() for n in raw_mcp_names if isinstance(n, str) and n.strip()]
        if isinstance(raw_mcp_names, list)
        else []
    )

    host_facts: Dict[str, Any] = {
        "parsedOk": False,
        "persistedModel": None,
        "persistedProvider": None,
        "mcpServersFound": [],
        "everosConfigured": False,
        "everosTransport": None,
    }
    host_file_path = ""
    try:
        host_data = docker_exec_config(agent_id)
        if isinstance(host_data, dict):
            host_file_path = str(host_data.get("filePath") or "")
            host_facts = extract_persistence_facts_from_native(agent_id, str(host_data.get("nativeContent") or ""))
    except Exception as exc:
        host_facts["parseError"] = str(exc)

    container_running = False
    container_verified = False
    container_name: Optional[str] = None
    container_path: Optional[str] = None
    container_facts: Optional[Dict[str, Any]] = None

    socket_path = resolve_docker_socket_path()
    has_socket = os.path.exists(socket_path) or os.environ.get("DOCKER_HOST", "").startswith("tcp://")
    if has_socket:
        candidates = {
            "hermes-agent": ("hermes-agent-core", "hermes-agent"),
            "zeroclaw": ("zeroclaw-daemon", "zeroclaw"),
            "openclaw": ("openclaw-gateway", "openclaw-hub", "openclaw"),
            "picoclaw": ("picoclaw-launcher", "picoclaw-edge", "picoclaw"),
        }.get(agent_id, (agent_id,))
        docker_env = get_docker_env()
        for c_name in candidates:
            if not SAFE_CONTAINER_REF_RE.match(c_name):
                continue
            try:
                insp = subprocess.run(
                    ["docker", "inspect", "-f", "{{.State.Running}}", c_name],
                    shell=False,
                    capture_output=True,
                    text=True,
                    timeout=1.5,
                    env=docker_env,
                    check=False,
                )
                if insp.returncode == 0:
                    flag = insp.stdout.strip().lower()
                    if flag == "true":
                        container_running = True
                        container_name = c_name
                        break
                    elif flag == "false" and not container_name:
                        container_name = c_name
            except Exception:
                continue

        if container_running and container_name and SAFE_CONTAINER_REF_RE.match(container_name):
            for target_path in _container_config_read_targets(agent_id):
                try:
                    proc = subprocess.run(
                        ["docker", "exec", container_name, "cat", target_path],
                        shell=False,
                        capture_output=True,
                        text=True,
                        timeout=2.5,
                        env=docker_env,
                        check=False,
                    )
                    if proc.returncode == 0 and proc.stdout and len(proc.stdout.strip()) > 5:
                        container_path = target_path
                        container_facts = extract_persistence_facts_from_native(agent_id, proc.stdout)
                        container_verified = bool(container_facts.get("parsedOk"))
                        break
                except Exception:
                    continue

    active_facts = container_facts if (container_facts and container_facts.get("parsedOk")) else host_facts
    mismatches: List[str] = []

    if not active_facts.get("parsedOk"):
        mismatches.append(str(active_facts.get("parseError") or "Native configuration could not be parsed."))
    else:
        if expected_model and not _model_matches_expected(active_facts.get("persistedModel"), expected_model):
            mismatches.append(
                f"Expected model '{expected_model}', found '{active_facts.get('persistedModel') or 'none'}'."
            )
        if expected_provider and str(active_facts.get("persistedProvider") or "").lower() != expected_provider.lower():
            mismatches.append(
                f"Expected provider '{expected_provider}', found '{active_facts.get('persistedProvider') or 'none'}'."
            )
        if expect_everos and not active_facts.get("everosConfigured"):
            mismatches.append("Expected EverOS MCP configuration, but none found in persisted file.")
        found_lower = {str(s).lower() for s in (active_facts.get("mcpServersFound") or [])}
        for exp_mcp in expected_mcp_names:
            if exp_mcp.lower() not in found_lower:
                mismatches.append(f"Expected MCP server '{exp_mcp}' missing from persisted file.")

    if container_running and not container_verified:
        mismatches.append(
            f"Container {container_name} is running, but could not read back a valid persisted config file."
        )

    host_verified = bool(host_facts.get("parsedOk"))
    verified = (
        (container_verified and len(mismatches) == 0)
        if container_running
        else (host_verified and len(mismatches) == 0)
    )

    return {
        "success": True,
        "agentId": agent_id,
        "verified": verified,
        "hostVerified": host_verified,
        "hostFilePath": host_file_path,
        "containerRunning": container_running,
        "containerVerified": container_verified,
        "containerName": container_name,
        "containerPath": container_path,
        "persistedModel": active_facts.get("persistedModel"),
        "persistedProvider": active_facts.get("persistedProvider"),
        "mcpServersFound": active_facts.get("mcpServersFound") or [],
        "everosConfigured": bool(active_facts.get("everosConfigured")),
        "everosTransport": active_facts.get("everosTransport"),
        "mismatchDetails": mismatches,
        "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }



@router.get("/api/agents/{agent_id}/metrics/stream")
@router.get("/api/agents/{agent_id}/stats/stream")
@router.get("/api/agents/{agent_id}/resources/stream")
def stream_agent_metrics(agent_id: str):
    m = _m()
    if agent_id not in ALLOWED_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agentId"})

    def snapshot() -> Dict[str, Any]:
        state = m.AGENT_STATES.get(agent_id, {}) or {}
        status = state.get("status", "stopped")
        cpu = float(state.get("cpuUsagePct", 0.0) or 0.0)
        mem_mb = float(state.get("memoryUsageMb", 0.0) or 0.0)
        mem_pct = min(100.0, round((mem_mb / 2048.0) * 100.0, 1)) if mem_mb > 0 else 0.0
        now_label = time.strftime("%H:%M:%S")
        point = {"time": now_label, "cpu": round(cpu, 2), "memoryMb": round(mem_mb, 1), "memoryPct": mem_pct}
        hist = getattr(m, "AGENT_STATS_HISTORY", None)
        if isinstance(hist, dict):
            series = hist.setdefault(agent_id, [])
            series.append(point)
            if len(series) > 24:
                del series[:-24]
            history_copy = list(series)
        else:
            history_copy = [point]
        return {
            "success": True,
            "agentId": agent_id,
            "status": status,
            "containerId": state.get("containerId", ""),
            "cpuUsagePct": point["cpu"],
            "memoryUsageMb": point["memoryMb"],
            "memoryUsagePct": point["memoryPct"],
            "timestamp": now_label,
            "history": history_copy,
        }

    def event_generator():
        yield "retry: 2500\n\n"
        ticks = 0
        while ticks < 120:
            yield f"event: metrics\ndata: {json.dumps(snapshot())}\n\n"
            ticks += 1
            if ticks % 6 == 0:
                yield ": keepalive\n\n"
            time.sleep(2.5)

    return StreamingResponse(
        event_generator(),
        media_type="text/event-stream",
        headers={
            "Cache-Control": "no-cache, no-transform",
            "Connection": "keep-alive",
            "X-Accel-Buffering": "no",
        },
    )


_FLEET_AGENT_IDS = ("hermes-agent", "zeroclaw", "openclaw", "picoclaw")
_FLEET_SHARED_FIELDS = ("everosUrl", "provider", "sandboxMode", "webhookAlerts", "timeoutSeconds")


def _extract_fleet_shared_values(raw_cfg: Any) -> Dict[str, Any]:
    cfg = raw_cfg if isinstance(raw_cfg, dict) else {}
    if isinstance(cfg.get("config"), dict):
        cfg = cfg["config"]
    everos = cfg.get("everos") if isinstance(cfg.get("everos"), dict) else {}
    model = cfg.get("model") if isinstance(cfg.get("model"), dict) else {}
    security = cfg.get("security") if isinstance(cfg.get("security"), dict) else {}
    monitoring = cfg.get("monitoring") if isinstance(cfg.get("monitoring"), dict) else {}
    everos_url = str(everos.get("baseUrl") or everos.get("url") or cfg.get("everosBaseUrl") or "http://everos:8888").strip()
    provider = str(model.get("provider") or cfg.get("provider") or "openrouter").strip().lower() or "openrouter"
    raw_sandbox = security.get("sandboxMode", cfg.get("sandboxMode", security.get("restrictToWorkspace")))
    sandbox_mode = raw_sandbox if isinstance(raw_sandbox, bool) else True
    raw_alerts = monitoring.get("webhookAlerts", cfg.get("webhookAlerts"))
    webhook_alerts = raw_alerts if isinstance(raw_alerts, bool) else False
    try:
        raw_timeout = int(round(float(model.get("timeoutSeconds", cfg.get("timeoutSeconds", 60)))))
    except Exception:
        raw_timeout = 60
    timeout_seconds = max(5, min(600, raw_timeout))
    return {
        "everosUrl": everos_url,
        "provider": provider,
        "sandboxMode": sandbox_mode,
        "webhookAlerts": webhook_alerts,
        "timeoutSeconds": timeout_seconds,
    }


def _sanitize_fleet_patch(src: Any) -> Dict[str, Any]:
    if not isinstance(src, dict):
        return {}
    out: Dict[str, Any] = {}
    if isinstance(src.get("everosUrl"), str) and src["everosUrl"].strip():
        out["everosUrl"] = src["everosUrl"].strip()[:240]
    if isinstance(src.get("provider"), str) and src["provider"].strip():
        out["provider"] = src["provider"].strip().lower()[:64]
    if isinstance(src.get("sandboxMode"), bool):
        out["sandboxMode"] = src["sandboxMode"]
    if isinstance(src.get("webhookAlerts"), bool):
        out["webhookAlerts"] = src["webhookAlerts"]
    if isinstance(src.get("timeoutSeconds"), (int, float)) and not isinstance(src.get("timeoutSeconds"), bool):
        out["timeoutSeconds"] = max(5, min(600, int(round(float(src["timeoutSeconds"])))))
    return out


def _majority_value(values: List[Any], fallback: Any) -> Any:
    counts: Dict[str, Tuple[Any, int]] = {}
    for v in values:
        k = str(v)
        if k in counts:
            counts[k] = (counts[k][0], counts[k][1] + 1)
        else:
            counts[k] = (v, 1)
    best: Optional[Tuple[Any, int]] = None
    for entry in counts.values():
        if best is None or entry[1] > best[1]:
            best = entry
    return best[0] if best is not None else fallback


def _apply_fleet_patch(existing: Any, patch: Dict[str, Any]) -> Dict[str, Any]:
    nxt = json.loads(json.dumps(existing)) if isinstance(existing, dict) else {}
    if "everosUrl" in patch:
        everos = dict(nxt.get("everos") if isinstance(nxt.get("everos"), dict) else {})
        everos["baseUrl"] = patch["everosUrl"]
        nxt["everos"] = everos
        nxt["everosBaseUrl"] = patch["everosUrl"]
    if "provider" in patch:
        model = dict(nxt.get("model") if isinstance(nxt.get("model"), dict) else {})
        model["provider"] = patch["provider"]
        nxt["model"] = model
        nxt["provider"] = patch["provider"]
    if "sandboxMode" in patch:
        security = dict(nxt.get("security") if isinstance(nxt.get("security"), dict) else {})
        security["sandboxMode"] = patch["sandboxMode"]
        security["restrictToWorkspace"] = patch["sandboxMode"]
        nxt["security"] = security
        nxt["sandboxMode"] = patch["sandboxMode"]
    if "webhookAlerts" in patch:
        monitoring = dict(nxt.get("monitoring") if isinstance(nxt.get("monitoring"), dict) else {})
        monitoring["webhookAlerts"] = patch["webhookAlerts"]
        nxt["monitoring"] = monitoring
        nxt["webhookAlerts"] = patch["webhookAlerts"]
    if "timeoutSeconds" in patch:
        model = dict(nxt.get("model") if isinstance(nxt.get("model"), dict) else {})
        model["timeoutSeconds"] = patch["timeoutSeconds"]
        nxt["model"] = model
        nxt["timeoutSeconds"] = patch["timeoutSeconds"]
    return nxt


def _load_persistence_for_fleet() -> Tuple[Path, Dict[str, Any]]:
    from audit_log import resolve_audit_data_dir

    path = Path(resolve_audit_data_dir()).resolve() / "persistence.json"
    if path.exists():
        try:
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                return path, data
        except Exception:
            pass
    return path, {}


@router.post("/api/fleet/config-drift")
def post_fleet_config_drift(payload: Dict[str, Any] = Body(default={})):
    body = payload if isinstance(payload, dict) else {}
    supplied_configs = body.get("configs") if isinstance(body.get("configs"), dict) else None
    _, persisted = _load_persistence_for_fleet()
    persisted_configs = persisted.get("configs") if isinstance(persisted.get("configs"), dict) else {}

    extracted: Dict[str, Dict[str, Any]] = {}
    for agent_id in _FLEET_AGENT_IDS:
        if supplied_configs and supplied_configs.get(agent_id):
            raw_cfg = supplied_configs[agent_id]
        elif persisted_configs.get(agent_id):
            raw_cfg = persisted_configs[agent_id]
        else:
            raw_cfg = {}
        extracted[agent_id] = _extract_fleet_shared_values(raw_cfg)

    supplied_baseline = _sanitize_fleet_patch(body.get("baseline"))
    all_vals = list(extracted.values())
    baseline = {
        "everosUrl": supplied_baseline.get("everosUrl") or _majority_value([v["everosUrl"] for v in all_vals], "http://everos:8888"),
        "provider": supplied_baseline.get("provider") or _majority_value([v["provider"] for v in all_vals], "openrouter"),
        "sandboxMode": supplied_baseline["sandboxMode"] if "sandboxMode" in supplied_baseline else _majority_value([v["sandboxMode"] for v in all_vals], True),
        "webhookAlerts": supplied_baseline["webhookAlerts"] if "webhookAlerts" in supplied_baseline else _majority_value([v["webhookAlerts"] for v in all_vals], False),
        "timeoutSeconds": supplied_baseline.get("timeoutSeconds") if "timeoutSeconds" in supplied_baseline else _majority_value([v["timeoutSeconds"] for v in all_vals], 60),
    }

    drifted_agents_count = 0
    total_drift_fields = 0
    agents_out = []
    for agent_id in _FLEET_AGENT_IDS:
        vals = extracted[agent_id]
        diffs = []
        for field in _FLEET_SHARED_FIELDS:
            if vals[field] != baseline[field]:
                diffs.append({
                    "field": field,
                    "actual": vals[field],
                    "expected": baseline[field],
                    "severity": "critical" if field in ("sandboxMode", "everosUrl") else "warning",
                })
        if diffs:
            drifted_agents_count += 1
            total_drift_fields += len(diffs)
        agents_out.append({
            "agentId": agent_id,
            "inSync": len(diffs) == 0,
            "driftCount": len(diffs),
            "values": vals,
            "diffs": diffs,
        })

    return {
        "success": True,
        "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
        "baseline": baseline,
        "driftedAgentsCount": drifted_agents_count,
        "totalDriftFields": total_drift_fields,
        "agents": agents_out,
    }


@router.post("/api/fleet/batch-apply")
def post_fleet_batch_apply(payload: Dict[str, Any] = Body(default={})):
    body = payload if isinstance(payload, dict) else {}
    dry_run = body.get("dryRun") is not False
    raw_targets = body.get("targetAgents")
    if isinstance(raw_targets, list):
        target_agents = [a for a in dict.fromkeys(raw_targets) if a in _FLEET_AGENT_IDS]
    else:
        target_agents = list(_FLEET_AGENT_IDS)
    if not target_agents:
        return JSONResponse(status_code=400, content={"success": False, "error": "At least one valid target agent is required."})
    patch = _sanitize_fleet_patch(body.get("patch"))
    if not patch:
        return JSONResponse(status_code=400, content={"success": False, "error": "Provide at least one shared configuration field in patch."})

    p_path, persisted = _load_persistence_for_fleet()
    configs_map = dict(persisted.get("configs") if isinstance(persisted.get("configs"), dict) else {})
    applied_count = 0
    results = []
    for agent_id in target_agents:
        base_cfg = configs_map.get(agent_id) if isinstance(configs_map.get(agent_id), dict) else {}
        before = _extract_fleet_shared_values(base_cfg)
        changes = []
        for field, next_val in patch.items():
            if before.get(field) != next_val:
                changes.append({"field": field, "before": before.get(field), "after": next_val})
        changed = len(changes) > 0
        if changed:
            applied_count += 1
            if not dry_run:
                configs_map[agent_id] = _apply_fleet_patch(base_cfg, patch)
        results.append({
            "agentId": agent_id,
            "changed": changed,
            "applied": changed and not dry_run,
            "changes": changes,
        })

    if not dry_run and applied_count > 0:
        persisted["configs"] = configs_map
        p_path.parent.mkdir(parents=True, exist_ok=True)
        tmp = p_path.with_suffix(f".{os.getpid()}.tmp")
        tmp.write_text(json.dumps(persisted, indent=2), encoding="utf-8")
        os.replace(tmp, p_path)

    return {
        "success": True,
        "dryRun": dry_run,
        "appliedCount": applied_count,
        "patch": patch,
        "results": results,
        "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }


