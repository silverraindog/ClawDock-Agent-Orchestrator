"""Memory backend configuration and standalone AgentGateway Docker routes."""

import datetime
import os
import socket
import subprocess
import time
from pathlib import Path
from typing import Any, Dict
from urllib.parse import urlsplit

import yaml
from fastapi import APIRouter, Body, HTTPException, Request
from starlette.responses import JSONResponse

from docker_manager import get_docker_env, resolve_docker_socket_path
from sqlite_migration import sanitize_raw_config_pre_save
import zeroclaw_v4

router = APIRouter()


def _m():
    import main

    return main


@router.get("/api/memory-backend")
def get_memory_backends():
    m = _m()
    persisted = m.read_persistence_all()
    defs = m._get_memory_backend_definitions_py()
    everos_url = defs["everos"]["defaultUrl"]
    agents_storage: Dict[str, Any] = {}
    for aid in m._EVEROS_AGENT_IDS:
        cfg_st = ((persisted.get("configs") or {}).get(aid) or {}).get("storage")
        agents_storage[aid] = m._normalize_storage_for_read_py(aid, cfg_st)
    return JSONResponse(
        content={
            "success": True,
            "agents": agents_storage,
            "backends": defs,
            "everos": {
                "serverUrl": everos_url,
                "storagePath": m._DEFAULT_EVEROS_STORAGE_ROOT,
                "storageEngine": "markdown_sqlite_lancedb",
                "autoConfigured": True,
            },
        },
        headers={"Cache-Control": "no-store"},
    )


def _sync_native_memory_backend_py(m: Any, agent_id: str, storage: Dict[str, Any]) -> None:
    everos_active = storage.get("memoryBackend") == "everos" or bool(storage.get("syncWithEverOS"))
    everos_url = (
        m._normalize_everos_url_py(storage.get("vectorDbUrl"), storage.get("memoryBackend") or "everos")
        or m._resolve_default_everos_url_py()
    )
    everos_user_id = m._resolve_everos_user_id_py(agent_id)

    if agent_id == "zeroclaw":
        storage_cfg = {"storage": storage, "customEnv": {"EVEROS_BASE_URL": everos_url, "EVEROS_USER_ID": everos_user_id, "EVEROS_MCP_TRANSPORT": "stdio"}}
        base_store_toml = ""
        for store_cand in (
            "/home/zeroclaw/config.toml",
            "/opt/bots/home/zeroclaw/config.toml",
            "/data/clawdock/zeroclaw.toml",
            os.path.join("data", "clawdock", "zeroclaw.toml"),
        ):
            if os.path.isfile(store_cand):
                try:
                    base_store_toml = Path(store_cand).read_text(encoding="utf-8")
                    if base_store_toml.strip():
                        break
                except OSError:
                    continue
        merged_store_toml = zeroclaw_v4.merge_zeroclaw_toml_config(base_store_toml, storage_cfg, preserve_secrets=True)
        sanitized_store_toml, _, _ = sanitize_raw_config_pre_save(merged_store_toml, "toml", "zeroclaw")
        for out_dir in ("/data/clawdock", os.path.join("data", "clawdock")):
            try:
                os.makedirs(out_dir, exist_ok=True)
                Path(os.path.join(out_dir, "zeroclaw.toml")).write_text(sanitized_store_toml, encoding="utf-8")
                break
            except OSError:
                continue
        for rt_cand in ("/home/zeroclaw/config.toml", "/opt/bots/home/zeroclaw/config.toml"):
            if os.path.isfile(rt_cand):
                try:
                    cur_rt = Path(rt_cand).read_text(encoding="utf-8")
                    next_rt = zeroclaw_v4.merge_zeroclaw_toml_config(cur_rt, storage_cfg, preserve_secrets=True)
                    Path(rt_cand).write_text(next_rt, encoding="utf-8")
                    os.chmod(rt_cand, 0o600)
                except OSError:
                    pass
    elif agent_id == "hermes-agent":
        for hermes_cand in (
            "/data/clawdock/config.yaml",
            os.path.join("data", "clawdock", "config.yaml"),
            "/home/hermes-agent/config.yaml",
            "/opt/bots/home/hermes-agent/config.yaml",
        ):
            if not os.path.isfile(hermes_cand):
                continue
            try:
                doc = yaml.safe_load(Path(hermes_cand).read_text(encoding="utf-8"))
                if not isinstance(doc, dict):
                    continue
                sto_doc = doc.get("storage") if isinstance(doc.get("storage"), dict) else {}
                sto_doc["memory_backend"] = storage.get("memoryBackend") or "everos"
                sto_doc["db_path"] = storage.get("dbPath") or "/data/everos/memories/hermes-agent"
                if storage.get("vectorDbUrl") is not None:
                    sto_doc["vector_db_url"] = everos_url
                doc["storage"] = sto_doc
                if everos_active:
                    env_doc = doc.get("env") if isinstance(doc.get("env"), dict) else {}
                    env_doc["EVEROS_BASE_URL"] = everos_url
                    env_doc["EVEROS_USER_ID"] = everos_user_id
                    env_doc.setdefault("EVEROS_MCP_TRANSPORT", "stdio")
                    doc["env"] = env_doc
                    mcp_doc = doc.get("mcp_servers") if isinstance(doc.get("mcp_servers"), dict) else {}
                    prev_ev = mcp_doc.get("everos") if isinstance(mcp_doc.get("everos"), dict) else {}
                    is_http = prev_ev.get("transport") == "http" or (bool(prev_ev.get("url")) and not prev_ev.get("command"))
                    ev_env = dict(prev_ev.get("env")) if isinstance(prev_ev.get("env"), dict) else {}
                    ev_env["EVEROS_BASE_URL"] = everos_url
                    ev_env["EVEROS_USER_ID"] = everos_user_id
                    if is_http:
                        mcp_doc["everos"] = {**prev_ev, "enabled": prev_ev.get("enabled", True) is not False, "env": ev_env}
                    else:
                        ev_env.setdefault("EVEROS_MCP_TRANSPORT", "stdio")
                        mcp_doc["everos"] = {
                            **prev_ev,
                            "enabled": prev_ev.get("enabled", True) is not False,
                            "transport": "stdio",
                            "command": prev_ev.get("command") or "everos-mcp",
                            "args": prev_ev["args"] if isinstance(prev_ev.get("args"), list) else [],
                            "env": ev_env,
                        }
                    doc["mcp_servers"] = mcp_doc
                Path(hermes_cand).write_text(yaml.safe_dump(doc, sort_keys=False), encoding="utf-8")
            except Exception:
                continue
    elif agent_id == "openclaw":
        import json as _json

        for oc_cand in (
            "/data/clawdock/openclaw.json",
            os.path.join("data", "clawdock", "openclaw.json"),
            "/home/openclaw/.openclaw/openclaw.json",
            "/opt/bots/home/openclaw/.openclaw/openclaw.json",
        ):
            if not os.path.isfile(oc_cand):
                continue
            try:
                doc = _json.loads(Path(oc_cand).read_text(encoding="utf-8"))
                if not isinstance(doc, dict):
                    continue
                if everos_active:
                    env_doc = doc.get("env") if isinstance(doc.get("env"), dict) else {"shellEnv": {"enabled": True, "timeoutMs": 5000}, "vars": {}}
                    vars_doc = env_doc.get("vars") if isinstance(env_doc.get("vars"), dict) else {}
                    vars_doc["EVEROS_BASE_URL"] = everos_url
                    vars_doc["EVEROS_ENDPOINT"] = everos_url
                    vars_doc["EVEROS_USER_ID"] = everos_user_id
                    vars_doc.setdefault("EVEROS_MCP_TRANSPORT", "stdio")
                    env_doc["vars"] = vars_doc
                    doc["env"] = env_doc
                    mcp_doc = doc.get("mcp") if isinstance(doc.get("mcp"), dict) else {}
                    srv_doc = mcp_doc.get("servers") if isinstance(mcp_doc.get("servers"), dict) else {}
                    prev_ev = srv_doc.get("everos") if isinstance(srv_doc.get("everos"), dict) else {}
                    is_http = prev_ev.get("transport") == "http" or (bool(prev_ev.get("url")) and not prev_ev.get("command"))
                    ev_env = dict(prev_ev.get("env")) if isinstance(prev_ev.get("env"), dict) else {}
                    ev_env["EVEROS_BASE_URL"] = everos_url
                    ev_env["EVEROS_USER_ID"] = everos_user_id
                    if is_http:
                        srv_doc["everos"] = {**prev_ev, "enabled": prev_ev.get("enabled", True) is not False, "env": ev_env}
                    else:
                        ev_env.setdefault("EVEROS_MCP_TRANSPORT", "stdio")
                        srv_doc["everos"] = {
                            **prev_ev,
                            "enabled": prev_ev.get("enabled", True) is not False,
                            "transport": "stdio",
                            "command": prev_ev.get("command") or "everos-mcp",
                            "args": prev_ev["args"] if isinstance(prev_ev.get("args"), list) else [],
                            "env": ev_env,
                        }
                    mcp_doc["servers"] = srv_doc
                    doc["mcp"] = mcp_doc
                Path(oc_cand).write_text(_json.dumps(doc, indent=2) + "\n", encoding="utf-8")
            except Exception:
                continue


@router.post("/api/memory-backend/auto-configure-everos")
async def auto_configure_everos_memory(payload: Dict[str, Any] = Body(default={})):
    m = _m()
    requested_agent = str(payload.get("agentId") or "").strip() if isinstance(payload, dict) else ""
    if requested_agent and requested_agent not in m._DISCORD_TEST_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agent identifier."}, headers={"Cache-Control": "no-store"})

    raw_url = str(payload.get("serverUrl") or "").strip() if isinstance(payload, dict) else ""
    if raw_url:
        parsed = urlsplit(raw_url)
        if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
            return JSONResponse(status_code=400, content={"success": False, "error": "serverUrl must be a valid http or https URL."}, headers={"Cache-Control": "no-store"})
        hostname = (parsed.hostname or "").lower()
        if hostname in ("169.254.169.254", "metadata.google.internal"):
            return JSONResponse(status_code=400, content={"success": False, "error": "Metadata host addresses are not allowed."}, headers={"Cache-Control": "no-store"})
        everos_url = raw_url.rstrip("/")
    else:
        everos_url = m._resolve_default_everos_url_py()

    targets = [requested_agent] if requested_agent else list(m._EVEROS_AGENT_IDS)
    persisted = m.read_persistence_all()
    configs_patch: Dict[str, Any] = {}
    updated_agents: Dict[str, Any] = {}
    for tid in targets:
        existing_cfg = ((persisted.get("configs") or {}).get(tid)) or {}
        existing_st = existing_cfg.get("storage") if isinstance(existing_cfg, dict) and isinstance(existing_cfg.get("storage"), dict) else {}
        prev_path = str(existing_st.get("dbPath") or "").strip()
        db_path = prev_path if prev_path.startswith(m._DEFAULT_EVEROS_STORAGE_ROOT) else f"{m._DEFAULT_EVEROS_STORAGE_ROOT}/memories/{tid}"
        next_storage: Dict[str, Any] = {
            **existing_st,
            "memoryBackend": "everos",
            "dbPath": db_path,
            "autoSummarizeInterval": existing_st.get("autoSummarizeInterval") or 25,
            "maxHistoryTurns": existing_st.get("maxHistoryTurns") or 100,
            "vectorDbUrl": everos_url,
            "hybridAlpha": existing_st.get("hybridAlpha") if existing_st.get("hybridAlpha") is not None else 0.6,
            "syncWithEverOS": True,
            "autoPrune": existing_st.get("autoPrune") if "autoPrune" in existing_st else True,
        }
        updated_agents[tid] = next_storage
        configs_patch[tid] = {**(existing_cfg if isinstance(existing_cfg, dict) else {"agentId": tid}), "agentId": tid, "storage": next_storage}
        m._sync_agent_everos_env_vars_py(tid, next_storage, only_if_missing=False)
        _sync_native_memory_backend_py(m, tid, next_storage)

    next_data, is_gw_write, _ = m.merge_persistence_safely(persisted, {"configs": configs_patch}, "POST /api/memory-backend/auto-configure-everos")
    m.write_persistence_all(next_data, "POST /api/memory-backend/auto-configure-everos", force_gateway_audit=is_gw_write)

    started = time.time()
    probe = await m._probe_memory_http_endpoint_py(everos_url, "everos")
    probe["latencyMs"] = max(1, int((time.time() - started) * 1000))
    probe["checkedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()

    scope_label = requested_agent if requested_agent else "all 4 agents"
    status_suffix = (
        f"Verified HTTP {probe['httpStatus']} at {probe['probedUrl']}."
        if probe["reachable"]
        else f"Endpoint not reachable yet ({probe['errorDetail']})."
    )
    return JSONResponse(
        content={
            "success": True,
            "serverUrl": everos_url,
            "envSynced": True,
            "agents": updated_agents,
            "everos": {
                "serverUrl": everos_url,
                "storagePath": m._DEFAULT_EVEROS_STORAGE_ROOT,
                "storageEngine": "markdown_sqlite_lancedb",
                "autoConfigured": True,
            },
            "probe": probe,
            "message": f"Configured bundled EverOS ({everos_url}) and synced .env variables for {scope_label}. {status_suffix}",
        },
        headers={"Cache-Control": "no-store"},
    )


@router.put("/api/memory-backend/{agent_id}")
def update_memory_backend(agent_id: str, payload: Dict[str, Any] = Body(default={})):
    m = _m()
    if agent_id not in m._DISCORD_TEST_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agent identifier."}, headers={"Cache-Control": "no-store"})
    raw_storage = payload.get("storage") if isinstance(payload, dict) and isinstance(payload.get("storage"), dict) else payload
    apply_to_all = bool(payload.get("applyToAll")) if isinstance(payload, dict) else False
    valid, validated_storage, err_msg = m._validate_memory_backend_payload_py(agent_id, raw_storage)
    if not valid or not validated_storage:
        return JSONResponse(status_code=400, content={"success": False, "error": err_msg}, headers={"Cache-Control": "no-store"})

    targets = list(m._EVEROS_AGENT_IDS) if apply_to_all else [agent_id]
    persisted = m.read_persistence_all()
    configs_patch: Dict[str, Any] = {}
    updated_agents: Dict[str, Any] = {}
    defn = m._get_memory_backend_definitions_py()[validated_storage["memoryBackend"]]
    for tid in targets:
        existing_cfg = ((persisted.get("configs") or {}).get(tid)) or (m.get_config(tid).get("configSchema") if tid != agent_id else {})
        per_storage = (
            {**validated_storage, "dbPath": f"{defn['defaultPathPrefix']}/{tid}"}
            if apply_to_all
            else validated_storage
        )
        updated_agents[tid] = per_storage
        configs_patch[tid] = {**(existing_cfg if isinstance(existing_cfg, dict) else {"agentId": tid}), "storage": per_storage}
        m._sync_agent_everos_env_vars_py(tid, per_storage, only_if_missing=False)
        _sync_native_memory_backend_py(m, tid, per_storage)

    next_data, is_gw_write, _ = m.merge_persistence_safely(persisted, {"configs": configs_patch}, f"PUT /api/memory-backend/{agent_id}")
    m.write_persistence_all(next_data, f"PUT /api/memory-backend/{agent_id}", force_gateway_audit=is_gw_write)
    env_note = " and synced .env variables" if (validated_storage["memoryBackend"] == "everos" or validated_storage.get("syncWithEverOS")) else ""
    return JSONResponse(
        content={
            "success": True,
            "agentId": agent_id,
            "applyToAll": apply_to_all,
            "envSynced": True,
            "storage": updated_agents[agent_id],
            "agents": updated_agents,
            "message": (
                f"Applied {defn['label']} across all 4 agents{env_note}."
                if apply_to_all
                else f"Saved {defn['label']} configuration for {agent_id}{env_note}."
            ),
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/memory-backend/{agent_id}/test")
async def test_memory_backend(agent_id: str, payload: Dict[str, Any] = Body(default={})):
    m = _m()
    if agent_id not in m._DISCORD_TEST_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agent identifier."}, headers={"Cache-Control": "no-store"})
    raw_storage = payload.get("storage") if isinstance(payload, dict) and isinstance(payload.get("storage"), dict) else payload
    valid, st, err_msg = m._validate_memory_backend_payload_py(agent_id, raw_storage)
    if not valid or not st:
        return JSONResponse(status_code=400, content={"success": False, "error": err_msg}, headers={"Cache-Control": "no-store"})

    started = time.time()
    backend = st["memoryBackend"]
    defn = m._get_memory_backend_definitions_py()[backend]
    check_dir = os.path.dirname(st["dbPath"]) if backend == "sqlite" else st["dbPath"]
    path_writable, path_status, path_msg = m._check_memory_storage_path_py(check_dir, agent_id)

    cache_extra = (
        {"embeddingCacheSizeMb": st["embeddingCacheSizeMb"]}
        if st.get("embeddingCacheSizeMb") is not None
        else {}
    )

    if backend in ("sqlite", "markdown"):
        return JSONResponse(
            content={
                "success": True,
                "reachable": True,
                "pathWritable": path_writable,
                "pathStatus": path_status,
                "latencyMs": max(1, int((time.time() - started) * 1000)),
                "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                **cache_extra,
                "backend": backend,
                "message": f"{defn['label']} validated. {path_msg}",
            },
            headers={"Cache-Control": "no-store"},
        )

    target_str = st.get("vectorDbUrl") or defn["defaultUrl"]
    parsed = urlsplit(target_str)
    hostname = (parsed.hostname or "").lower()
    if hostname in ("169.254.169.254", "metadata.google.internal"):
        return JSONResponse(status_code=400, content={"success": False, "error": "Metadata host addresses are not allowed."}, headers={"Cache-Control": "no-store"})

    if parsed.scheme.lower() in ("redis", "rediss"):
        port = parsed.port or 6379
        reachable = False
        redis_err = None
        try:
            with socket.create_connection((hostname, port), timeout=2.0):
                reachable = True
        except Exception as exc:
            reachable = False
            redis_err = str(exc).strip()[:160] or f"could not connect to {hostname}:{port}"
        return JSONResponse(
            content={
                "success": reachable,
                "reachable": reachable,
                "pathWritable": path_writable,
                "pathStatus": path_status,
                "latencyMs": max(1, int((time.time() - started) * 1000)),
                "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                **cache_extra,
                "backend": backend,
                "target": f"{hostname}:{port}",
                **({"errorDetail": redis_err} if redis_err else {}),
                "message": (
                    f"Connected to Redis memory store at {hostname}:{port}."
                    if reachable
                    else f"Redis server at {hostname}:{port} did not respond ({redis_err})."
                ),
            },
            headers={"Cache-Control": "no-store"},
        )

    probe = await m._probe_memory_http_endpoint_py(target_str, backend)
    elapsed_ms = max(1, int((time.time() - started) * 1000))
    reachable = bool(probe["reachable"])
    http_status = probe["httpStatus"]
    display_target = probe["target"]
    probed_url = probe["probedUrl"]
    error_detail = probe["errorDetail"]

    if reachable and http_status is not None and 200 <= http_status < 300:
        msg = f"{defn['label']} responded (HTTP {http_status}) at {probed_url} ({elapsed_ms}ms). {path_msg}"
    elif reachable:
        msg = f"{defn['label']} is listening at {probed_url} (HTTP {http_status}; verify endpoint path or auth if unexpected) ({elapsed_ms}ms). {path_msg}"
    else:
        reason = f" ({error_detail})" if error_detail else ""
        msg = f"Could not reach {defn['label']} at {display_target}{reason}. {path_msg}"

    return JSONResponse(
        content={
            "success": True,
            "reachable": reachable,
            "httpStatus": http_status,
            "pathWritable": path_writable,
            "pathStatus": path_status,
            "latencyMs": elapsed_ms,
            "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            **cache_extra,
            "backend": backend,
            "target": display_target,
            "probedUrl": probed_url,
            **({"errorDetail": error_detail} if error_detail else {}),
            "message": msg,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.get("/api/agentgateway/status")
def get_agentgateway_status():
    return JSONResponse(content=_m()._agentgateway_status_payload(), headers={"Cache-Control": "no-store"})


@router.post("/api/agentgateway/config")
def save_agentgateway_config(payload: Dict[str, Any] = Body(default={})):
    m = _m()
    validated = m._validate_agentgateway_payload(payload if isinstance(payload, dict) else {})
    settings = validated["settings"]
    paths = m._agentgateway_paths()
    paths["base"].mkdir(parents=True, exist_ok=True)
    paths["data"].mkdir(parents=True, exist_ok=True)
    yaml_text = validated["config_yaml"] or m._default_agentgateway_yaml(settings)
    paths["config"].write_text(yaml_text, encoding="utf-8")

    data = m.read_persistence_all()
    next_data, _, _ = m.merge_persistence_safely(data, {"agentgateway": settings}, "POST /api/agentgateway/config")
    m.write_persistence_all(next_data, "POST /api/agentgateway/config")
    res = m._agentgateway_status_payload()
    res["message"] = f"Saved AgentGateway config.yaml and prepared {paths['data']}."
    return JSONResponse(content=res, headers={"Cache-Control": "no-store"})


@router.post("/api/agentgateway/compose-sync")
def sync_agentgateway_compose(payload: Dict[str, Any] = Body(default={})):
    m = _m()
    validated = m._validate_agentgateway_payload(payload if isinstance(payload, dict) else {})
    settings = validated["settings"]
    paths = m._agentgateway_paths()
    if validated["config_yaml"] is not None or not paths["config"].is_file():
        paths["base"].mkdir(parents=True, exist_ok=True)
        paths["data"].mkdir(parents=True, exist_ok=True)
        paths["config"].write_text(validated["config_yaml"] or m._default_agentgateway_yaml(settings), encoding="utf-8")
    if not paths["compose"].is_file():
        raise HTTPException(404, "docker-compose.yml not found in project root.")
    comp = yaml.safe_load(paths["compose"].read_text(encoding="utf-8")) or {}
    if not isinstance(comp.get("services"), dict):
        comp["services"] = {}
    comp["services"]["agentgateway"] = m._agentgateway_compose_service(settings)
    if settings.get("joinClawNetwork"):
        if not isinstance(comp.get("networks"), dict):
            comp["networks"] = {}
        comp["networks"].setdefault("claw-network", {"name": "claw-network", "driver": "bridge"})
    tmp_path = paths["compose"].with_suffix(f".yml.tmp.{os.getpid()}")
    tmp_path.write_text(yaml.safe_dump(comp, sort_keys=False), encoding="utf-8")
    tmp_path.replace(paths["compose"])

    data = m.read_persistence_all()
    next_data, _, _ = m.merge_persistence_safely(data, {"agentgateway": settings}, "POST /api/agentgateway/compose-sync")
    m.write_persistence_all(next_data, "POST /api/agentgateway/compose-sync")
    res = m._agentgateway_status_payload()
    res["message"] = "Synced agentgateway service into docker-compose.yml."
    return JSONResponse(content=res, headers={"Cache-Control": "no-store"})


@router.post("/api/agentgateway/container/{action}")
def control_agentgateway_container(action: str, request: Request, payload: Dict[str, Any] = Body(default={})):
    m = _m()
    act = (action or "").lower()
    if act not in ("start", "stop", "restart", "remove"):
        raise HTTPException(400, "Unsupported container action. Expected start, stop, restart, or remove.")
    validated = m._validate_agentgateway_payload(payload if isinstance(payload, dict) else {})
    loaded = m._agentgateway_status_payload()
    settings = validated["settings"] if (isinstance(payload, dict) and payload) else loaded["settings"]
    paths = m._agentgateway_paths()
    exec_logs = []
    dry_run = (
        request.query_params.get("dryRun") in ("true", "1")
        or (isinstance(payload, dict) and payload.get("dryRun") in (True, "true", "1", 1))
    )
    if act in ("start", "restart"):
        paths["base"].mkdir(parents=True, exist_ok=True)
        paths["data"].mkdir(parents=True, exist_ok=True)
        if validated["config_yaml"] is not None or not paths["config"].is_file():
            paths["config"].write_text(validated["config_yaml"] or loaded["configYaml"], encoding="utf-8")
        data = m.read_persistence_all()
        next_data, _, _ = m.merge_persistence_safely(data, {"agentgateway": settings}, f"POST /api/agentgateway/container/{act}")
        m.write_persistence_all(next_data, f"POST /api/agentgateway/container/{act}")

    if not resolve_docker_socket_path():
        if dry_run:
            exec_logs.append(
                f"{datetime.datetime.now(datetime.timezone.utc).isoformat()} [AgentGateway dry-run] Would {act.upper()} ({settings['containerName']})"
            )
            res = m._agentgateway_status_payload()
            res["simulated"] = True
            res["dryRun"] = True
            res["execLogs"] = exec_logs
            res["message"] = f"AgentGateway {act} previewed in dry-run mode (Docker daemon unavailable)."
            return JSONResponse(content=res, headers={"Cache-Control": "no-store"})
        res = m._agentgateway_status_payload()
        res["success"] = False
        res["simulated"] = False
        res["dryRun"] = False
        res["execLogs"] = exec_logs
        res["error"] = f'Docker control channel unavailable; cannot {act} AgentGateway container "{settings["containerName"]}".'
        res["remediation"] = [
            "Start Docker Desktop or the dockerd daemon on the host.",
            "Mount the Docker socket or configure DOCKER_HOST.",
            'Pass {"dryRun": true} to preview this container action without Docker.',
        ]
        return JSONResponse(status_code=503, content=res, headers={"Cache-Control": "no-store"})

    cname = settings["containerName"]
    if act == "stop":
        subprocess.run(["docker", "stop", "-t", "5", cname], capture_output=True, text=True, env=get_docker_env(), timeout=15)
    elif act == "remove":
        subprocess.run(["docker", "rm", "-f", cname], capture_output=True, text=True, env=get_docker_env(), timeout=15)
    else:
        subprocess.run(["docker", "rm", "-f", cname], capture_output=True, text=True, env=get_docker_env(), timeout=10)
        ro = ":ro" if settings.get("readOnlyConfig") else ""
        args = ["docker", "run", "-d", "--name", cname, "--restart", "unless-stopped", "-v", f"{paths['config']}:/config.yaml{ro}"]
        if settings.get("sqliteEnabled"):
            args.extend(["-v", f"{paths['data']}:/data"])
        args.extend(["-p", f"{settings['gatewayPort']}:{settings['gatewayPort']}"])
        if settings.get("exposeAdminPort") and settings["adminPort"] != settings["gatewayPort"]:
            args.extend(["-p", f"127.0.0.1:{settings['adminPort']}:{settings['adminPort']}", "-e", f"ADMIN_ADDR=0.0.0.0:{settings['adminPort']}"])
        if settings.get("configMode") == "clawdock-mcp" and settings["gatewayPort"] != 3000:
            args.extend(["-p", "3000:3000"])
        if settings.get("joinClawNetwork"):
            args.extend(["--network", "claw-network"])
        args.extend([settings["image"], "-f", "/config.yaml"])
        run_res = subprocess.run(args, capture_output=True, text=True, env=get_docker_env(), timeout=60)
        if run_res.returncode != 0:
            raise HTTPException(502, (run_res.stderr or run_res.stdout or "Failed to launch AgentGateway container.").strip())
    res = m._agentgateway_status_payload()
    res["simulated"] = False
    res["dryRun"] = False
    res["execLogs"] = exec_logs
    res["message"] = f"AgentGateway container {act} completed."
    return JSONResponse(content=res, headers={"Cache-Control": "no-store"})


@router.get("/api/agentgateway/probe")
async def probe_agentgateway_ui():
    m = _m()
    loaded = m._agentgateway_status_payload()
    s = loaded["settings"]
    port = s["gatewayPort"] if s.get("configMode") == "gateways" else (
        s["adminPort"] if s.get("exposeAdminPort") else s["gatewayPort"]
    )
    start_t = time.time()
    try:
        async with m.httpx.AsyncClient(timeout=3.0, follow_redirects=False) as client:
            resp = await client.get(f"http://127.0.0.1:{port}/ui")
            return JSONResponse(
                content={"reachable": resp.status_code < 500, "status": resp.status_code, "latencyMs": int((time.time() - start_t) * 1000), "url": m._agentgateway_admin_url(s)},
                headers={"Cache-Control": "no-store"},
            )
    except Exception:
        return JSONResponse(
            content={"reachable": False, "status": None, "latencyMs": int((time.time() - start_t) * 1000), "url": m._agentgateway_admin_url(s)},
            headers={"Cache-Control": "no-store"},
        )
