"""AgentGateway standalone Docker setup, YAML generation, and runtime inspection helpers."""

from __future__ import annotations

import os
import re
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional

import yaml
from fastapi import HTTPException

from docker_manager import get_docker_env, resolve_docker_socket_path


def _m():
    import main

    return main


AGENTGATEWAY_SAFE_IMAGE_RE = re.compile(
    r"^(?:cr\.agentgateway\.dev/agentgateway|ghcr\.io/agentgateway/agentgateway|cgr\.dev/[A-Za-z0-9._-]+/agentgateway)(?::[A-Za-z0-9._-]+)?$"
)
AGENTGATEWAY_SAFE_CONTAINER_NAME_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,63}$")
AGENTGATEWAY_MAX_YAML_BYTES = 256 * 1024

AGENTGATEWAY_DEFAULT_SETTINGS: Dict[str, Any] = {
    "image": "cr.agentgateway.dev/agentgateway:latest",
    "containerName": "agentgateway",
    "configMode": "gateways",
    "gatewayPort": 4000,
    "adminPort": 15000,
    "exposeAdminPort": True,
    "sqliteEnabled": True,
    "useCurrentUser": True,
    "readOnlyConfig": False,
    "joinClawNetwork": True,
    "hostConfigPath": "./data/agentgateway/config.yaml",
    "hostDataDir": "./data/agentgateway/data",
}


def _agentgateway_paths() -> Dict[str, Path]:
    main = _m()
    cwd_root = Path.cwd().resolve()
    compose_env = (os.environ.get("CLAWDOCK_COMPOSE_DIR") or os.environ.get("CLAWDOCK_HOST_DIR") or "").strip()
    compose_root = Path(compose_env).resolve() if compose_env else cwd_root
    if (cwd_root / "docker-compose.yml").is_file() and main._is_dir_writable_or_creatable_py(str(cwd_root / "data")):
        project_root = cwd_root
    elif (compose_root / "docker-compose.yml").is_file():
        project_root = compose_root
    else:
        project_root = cwd_root
    candidate_data_dir = project_root / "data" / "agentgateway"
    base_dir = (
        candidate_data_dir
        if main._is_dir_writable_or_creatable_py(str(candidate_data_dir))
        else Path("/data/clawdock/agentgateway")
    )
    return {
        "base": base_dir,
        "config": base_dir / "config.yaml",
        "data": base_dir / "data",
        "compose": project_root / "docker-compose.yml",
    }


def _normalize_agentgateway_settings(raw: Optional[Dict[str, Any]]) -> Dict[str, Any]:
    s = dict(AGENTGATEWAY_DEFAULT_SETTINGS)
    if not isinstance(raw, dict):
        return s
    img = str(raw.get("image") or "").strip()
    if img and AGENTGATEWAY_SAFE_IMAGE_RE.match(img):
        s["image"] = img
    cname = str(raw.get("containerName") or "").strip()
    if cname and AGENTGATEWAY_SAFE_CONTAINER_NAME_RE.match(cname):
        s["containerName"] = cname
    mode = raw.get("configMode")
    if mode in ("gateways", "binds", "clawdock-mcp"):
        s["configMode"] = mode
    for key in ("gatewayPort", "adminPort"):
        try:
            port_val = int(raw[key]) if raw.get(key) is not None else s[key]
            if 1024 <= port_val <= 65535:
                s[key] = port_val
        except (TypeError, ValueError):
            pass
    for bkey in ("exposeAdminPort", "sqliteEnabled", "useCurrentUser", "readOnlyConfig", "joinClawNetwork"):
        if isinstance(raw.get(bkey), bool):
            s[bkey] = raw[bkey]
    return s


def _default_agentgateway_yaml(settings: Dict[str, Any]) -> str:
    gw_port = int(settings.get("gatewayPort") or 4000)
    admin_port = int(settings.get("adminPort") or 15000)
    mode = settings.get("configMode")
    sqlite_on = bool(settings.get("sqliteEnabled", True))
    if mode == "binds":
        lines = ["config:"]
        if sqlite_on:
            lines.extend(["  database:", "    url: sqlite:///data/data.db"])
        lines.extend([
            f"  adminAddr: 0.0.0.0:{admin_port}",
            "binds:",
            f"  - port: {gw_port}",
            "    listeners:",
            "      - name: default-listener",
            "        routes:",
            "          - policies:",
            "              cors:",
            "                allowOrigins:",
            '                  - "*"',
            "                allowHeaders:",
            '                  - "*"',
            "                exposeHeaders:",
            '                  - "Mcp-Session-Id"',
        ])
        return "\n".join(lines) + "\n"
    if mode == "clawdock-mcp":
        lines = ["config:"]
        if sqlite_on:
            lines.extend(["  database:", "    url: sqlite:///data/data.db"])
        if settings.get("exposeAdminPort"):
            lines.append(f"  adminAddr: 0.0.0.0:{admin_port}")
        lines.extend([
            "gateways:",
            "  default:",
            f"    port: {gw_port}",
            "ui:",
            "  gateways:",
            "    - default",
            "binds:",
            "  - port: 3000",
            "    listeners:",
            "      - name: clawdock-agents",
            "        routes:",
            "          - name: hermes-agent",
            "            matches:",
            "              - path:",
            "                  pathPrefix: /hermes",
            "            backends:",
            "              - host: hermes-agent:8642",
            "          - name: openclaw-gateway",
            "            matches:",
            "              - path:",
            "                  pathPrefix: /openclaw",
            "            backends:",
            "              - host: openclaw-gateway:8082",
        ])
        return "\n".join(lines) + "\n"

    lines = []
    if sqlite_on:
        lines.extend(["config:", "  database:", "    url: sqlite:///data/data.db"])
    lines.extend(["gateways:", "  default:", f"    port: {gw_port}", "ui:", "  gateways:", "    - default"])
    return "\n".join(lines) + "\n"


def _agentgateway_admin_url(settings: Dict[str, Any]) -> str:
    port = settings["gatewayPort"] if settings.get("configMode") == "gateways" else (
        settings["adminPort"] if settings.get("exposeAdminPort") else settings["gatewayPort"]
    )
    return f"http://localhost:{port}/ui"


def _agentgateway_docker_run_cmd(settings: Dict[str, Any]) -> str:
    ro = ":ro" if settings.get("readOnlyConfig") else ""
    parts = [
        f"mkdir -p {settings['hostDataDir']}",
        "docker run -d \\",
        f"  --name {settings['containerName']} \\",
    ]
    if settings.get("useCurrentUser"):
        parts.append('  --user "$(id -u):$(id -g)" \\')
    cfg_rel = str(settings["hostConfigPath"]).lstrip("./")
    data_rel = str(settings["hostDataDir"]).lstrip("./")
    parts.append(f'  -v "$PWD/{cfg_rel}:/config.yaml{ro}" \\')
    if settings.get("sqliteEnabled"):
        parts.append(f'  -v "$PWD/{data_rel}:/data" \\')
    parts.append(f"  -p {settings['gatewayPort']}:{settings['gatewayPort']} \\")
    if settings.get("exposeAdminPort") and settings["adminPort"] != settings["gatewayPort"]:
        parts.append(f"  -p 127.0.0.1:{settings['adminPort']}:{settings['adminPort']} \\")
        parts.append(f"  -e ADMIN_ADDR=0.0.0.0:{settings['adminPort']} \\")
    if settings.get("configMode") == "clawdock-mcp" and settings["gatewayPort"] != 3000:
        parts.append("  -p 3000:3000 \\")
    if settings.get("joinClawNetwork"):
        parts.append("  --network claw-network \\")
    parts.append(f"  {settings['image']} \\")
    parts.append("  -f /config.yaml")
    return "\n".join(parts)


def _agentgateway_compose_service(settings: Dict[str, Any]) -> Dict[str, Any]:
    ro = ":ro" if settings.get("readOnlyConfig") else ""
    volumes = [f"{settings['hostConfigPath']}:/config.yaml{ro}"]
    if settings.get("sqliteEnabled"):
        volumes.append(f"{settings['hostDataDir']}:/data")
    ports = [f"{settings['gatewayPort']}:{settings['gatewayPort']}"]
    if settings.get("exposeAdminPort") and settings["adminPort"] != settings["gatewayPort"]:
        ports.append(f"127.0.0.1:{settings['adminPort']}:{settings['adminPort']}")
    if settings.get("configMode") == "clawdock-mcp" and settings["gatewayPort"] != 3000:
        ports.append("3000:3000")
    svc: Dict[str, Any] = {
        "image": settings["image"],
        "container_name": settings["containerName"],
        "restart": "unless-stopped",
        "command": ["-f", "/config.yaml"],
        "ports": ports,
        "volumes": volumes,
    }
    if settings.get("useCurrentUser"):
        svc["user"] = "${UID:-1000}:${GID:-1000}"
    if settings.get("exposeAdminPort"):
        svc["environment"] = [f"ADMIN_ADDR=0.0.0.0:{settings['adminPort']}"]
    if settings.get("joinClawNetwork"):
        svc["networks"] = ["claw-network"]
    return svc


def _inspect_agentgateway_runtime(container_name: str) -> Dict[str, Any]:
    main = _m()
    safe_name = container_name if AGENTGATEWAY_SAFE_CONTAINER_NAME_RE.match(container_name) else "agentgateway"
    if not resolve_docker_socket_path():
        sim = main.AGENT_STATES.get("agentgateway") or {}
        return {
            "dockerAvailable": False,
            "status": sim.get("status", "stopped"),
            "containerId": sim.get("containerId", ""),
            "containerName": safe_name,
            "detail": "Docker socket unavailable in preview; managing configuration & simulated state.",
            "logs": (sim.get("logs") or [])[-30:],
        }
    try:
        ps_res = subprocess.run(
            ["docker", "ps", "-a", "--filter", f"name=^/{safe_name}$", "--format", "{{.ID}}|{{.State}}|{{.Status}}"],
            capture_output=True, text=True, env=get_docker_env(), timeout=5
        )
        line = (ps_res.stdout or "").strip().splitlines()[0] if (ps_res.stdout or "").strip() else ""
        if not line:
            return {
                "dockerAvailable": True, "status": "not_installed", "containerId": "",
                "containerName": safe_name, "detail": f'Container "{safe_name}" not created yet.', "logs": [],
            }
        parts = line.split("|", 2)
        cid = parts[0].strip() if len(parts) > 0 else ""
        state_str = parts[1].strip().lower() if len(parts) > 1 else ""
        detail_str = parts[2].strip() if len(parts) > 2 else state_str
        mapped = "running" if state_str == "running" else "restarting" if state_str == "restarting" else "stopped"
        logs: List[str] = []
        if cid:
            lres = subprocess.run(
                ["docker", "logs", "--tail", "30", "-t", safe_name],
                capture_output=True, text=True, env=get_docker_env(), timeout=4
            )
            combined = f"{lres.stdout or ''}\n{lres.stderr or ''}".strip()
            if combined:
                logs = [ln for ln in combined.splitlines() if ln][-30:]
        return {"dockerAvailable": True, "status": mapped, "containerId": cid, "containerName": safe_name, "detail": detail_str, "logs": logs}
    except Exception:
        return {"dockerAvailable": False, "status": "stopped", "containerId": "", "containerName": safe_name, "detail": "Unable to inspect Docker container.", "logs": []}


def _agentgateway_status_payload() -> Dict[str, Any]:
    main = _m()
    paths = _agentgateway_paths()
    persisted = main.read_persistence_all()
    saved = persisted.get("agentgateway") if isinstance(persisted.get("agentgateway"), dict) else None
    settings = _normalize_agentgateway_settings(saved)
    config_exists = paths["config"].is_file()
    data_exists = paths["data"].is_dir()
    config_yaml = _default_agentgateway_yaml(settings)
    if config_exists:
        try:
            txt = paths["config"].read_text(encoding="utf-8")
            if txt.strip():
                config_yaml = txt
        except Exception:
            pass
    compose_synced = False
    if paths["compose"].is_file():
        try:
            comp = yaml.safe_load(paths["compose"].read_text(encoding="utf-8")) or {}
            compose_synced = bool(isinstance(comp, dict) and isinstance(comp.get("services"), dict) and "agentgateway" in comp["services"])
        except Exception:
            compose_synced = False
    svc = _agentgateway_compose_service(settings)
    snippet = yaml.safe_dump({"services": {"agentgateway": svc}}, sort_keys=False).rstrip()
    return {
        "success": True,
        "settings": settings,
        "configYaml": config_yaml,
        "configPath": str(paths["config"]),
        "dataDir": str(paths["data"]),
        "configExists": config_exists,
        "dataDirExists": data_exists,
        "composeSynced": compose_synced,
        "composeSnippet": snippet,
        "dockerRunCommand": _agentgateway_docker_run_cmd(settings),
        "adminUiUrl": _agentgateway_admin_url(settings),
        "runtime": _inspect_agentgateway_runtime(settings["containerName"]),
    }


def _validate_agentgateway_payload(payload: Dict[str, Any]) -> Dict[str, Any]:
    raw_settings = payload.get("settings") if isinstance(payload.get("settings"), dict) else payload
    if isinstance(raw_settings, dict):
        img = str(raw_settings.get("image") or "").strip()
        if img and not AGENTGATEWAY_SAFE_IMAGE_RE.match(img):
            raise HTTPException(400, "Image must reference an official AgentGateway registry.")
        cname = str(raw_settings.get("containerName") or "").strip()
        if cname and not AGENTGATEWAY_SAFE_CONTAINER_NAME_RE.match(cname):
            raise HTTPException(400, "Container name may only contain letters, numbers, dots, underscores, and hyphens (max 64 chars).")
        for pkey in ("gatewayPort", "adminPort"):
            if pkey in raw_settings and raw_settings[pkey] is not None:
                try:
                    pval = int(raw_settings[pkey])
                except (TypeError, ValueError) as exc:
                    raise HTTPException(400, f"{pkey} must be an integer TCP port between 1024 and 65535.") from exc
                if not (1024 <= pval <= 65535):
                    raise HTTPException(400, f"{pkey} must be an integer TCP port between 1024 and 65535.")
    settings = _normalize_agentgateway_settings(raw_settings if isinstance(raw_settings, dict) else None)
    config_yaml = None
    if isinstance(payload.get("configYaml"), str):
        raw_yaml = payload["configYaml"]
        if len(raw_yaml.encode("utf-8")) > AGENTGATEWAY_MAX_YAML_BYTES:
            raise HTTPException(400, "config.yaml exceeds the 256 KiB size limit.")
        try:
            parsed = yaml.safe_load(raw_yaml)
        except Exception as exc:
            raise HTTPException(400, f"Invalid YAML in config.yaml: {exc}") from exc
        if not isinstance(parsed, dict):
            raise HTTPException(400, "config.yaml must define a YAML mapping object.")
        config_yaml = raw_yaml if raw_yaml.endswith("\n") else raw_yaml + "\n"
    return {"settings": settings, "config_yaml": config_yaml}
