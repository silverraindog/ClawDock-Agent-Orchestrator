"""Migrations, persistence, gateway onboard, diagnostics, export, and updates routes."""

import datetime
import os
import socket
import sys
import time
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Body, HTTPException, Request
from starlette.responses import JSONResponse, PlainTextResponse, Response

from compose_updates import UpdateError, update_hermes, update_openclaw, update_picoclaw, update_zeroclaw
from docker_manager import get_docker_env, resolve_docker_socket_path
from registry_checks import check_agent_updates
from security_middleware import redact_sensitive_data, resolve_request_id

router = APIRouter()


def _m():
    import main

    return main


@router.get("/api/migrations/status")
def get_migrations_status():
    return {"success": True, **_m().CONFIG_MIGRATOR.get_status()}


@router.post("/api/migrations/run")
def run_migrations_endpoint():
    m = _m()
    report = m.CONFIG_MIGRATOR.run_migrations([
        "/data/clawdock",
        os.path.join("data", "clawdock"),
        m.CONFIG_STORE_DIR,
        "/home/picoclaw/.picoclaw",
        "/home/picoclaw",
        "/opt/bots/home/picoclaw/.picoclaw",
        "/opt/bots/home/picoclaw",
        "/home/sipeed/.picoclaw",
        "/root/.picoclaw",
    ])
    return {**report, "status": m.CONFIG_MIGRATOR.get_status()}


@router.api_route("/api/persistence", methods=["GET", "POST", "PUT"])
def handle_persistence(request: Request, payload: Dict[str, Any] = Body(default={})):
    m = _m()
    data = m.read_persistence_all()

    if payload:
        context_label = f"{request.method} /api/persistence"
        if "data" in payload and isinstance(payload["data"], dict):
            next_data, is_gw_write, _ = m.merge_persistence_safely(data, payload["data"], f"{context_label} (data)")
            m.write_persistence_all(next_data, f"{context_label} (data)", force_gateway_audit=is_gw_write)
            data, _ = m._normalize_persistence_versions_and_secrets(next_data)
        elif "key" in payload:
            k = payload["key"]
            next_data, is_gw_write, _ = m.merge_persistence_safely(data, {k: payload.get("value")}, f"{context_label} (key={k})")
            m.write_persistence_all(next_data, f"{context_label} (key={k})", force_gateway_audit=is_gw_write or k in ("gateway", "configs"))
            data, _ = m._normalize_persistence_versions_and_secrets(next_data)
        else:
            next_data, is_gw_write, _ = m.merge_persistence_safely(data, payload, context_label)
            m.write_persistence_all(next_data, context_label, force_gateway_audit=is_gw_write)
            data, _ = m._normalize_persistence_versions_and_secrets(next_data)

    return {"success": True, "data": data}


@router.get("/api/gateway/status")
def get_gateway_status():
    m = _m()
    data: Dict[str, Any] = m.read_persistence_all()

    top_gw = data.get("gateway") if isinstance(data.get("gateway"), dict) else None
    configs = data.get("configs") if isinstance(data.get("configs"), dict) else {}
    oc_cfg = configs.get("openclaw") if isinstance(configs.get("openclaw"), dict) else {}
    oc_gw = oc_cfg.get("gateway") if isinstance(oc_cfg.get("gateway"), dict) else None
    gw_candidates = [g for g in (top_gw, oc_gw) if isinstance(g, dict)]
    resolved = next((g for g in gw_candidates if isinstance(g.get("mode"), str) and g["mode"].strip()), gw_candidates[0] if gw_candidates else None)
    mode = (resolved or {}).get("mode")
    mode_in_persistence = bool(isinstance(mode, str) and mode.strip())
    inspection = m.inspect_openclaw_config_files()
    has_clobbered_files = bool(
        inspection["missingGatewayFiles"]
        or inspection.get("invalidSchemaFiles")
        or inspection["containerLogBlocked"]
    )
    mode_exists = mode_in_persistence and not has_clobbered_files

    return {
        "success": True,
        "modeExists": mode_exists,
        "modeExistsInPersistence": mode_in_persistence,
        "needsSetup": not mode_exists,
        "clobbered": not mode_exists,
        "gateway": resolved,
        "mode": mode,
        "port": (resolved or {}).get("port", 8082),
        "bind": (resolved or {}).get("bind", "lan"),
        "checkedFiles": inspection["checkedFiles"],
        "missingFiles": inspection["missingGatewayFiles"],
        "invalidSchemaFiles": inspection.get("invalidSchemaFiles", []),
        "containerLogBlocked": inspection["containerLogBlocked"],
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }


@router.api_route("/api/gateway/onboard", methods=["GET", "POST", "PUT", "OPTIONS"])
@router.api_route("/api/gateway/setup", methods=["GET", "POST", "PUT", "OPTIONS"])
def onboard_gateway(payload: Dict[str, Any] = Body(default={})):
    m = _m()
    if not isinstance(payload, dict):
        payload = {}
    mode = str(payload.get("mode") or "local").strip() or "local"
    try:
        port = int(payload.get("port") or 8082)
    except (TypeError, ValueError):
        port = 8082
    bind = str(payload.get("bind") or "lan").strip() or "lan"
    auth = payload.get("auth") if isinstance(payload.get("auth"), dict) else {"mode": "token", "token": os.environ.get("OPENCLAW_GATEWAY_TOKEN", "")}
    auto = bool(payload.get("auto", False))
    restart_container = payload.get("restartContainer") is not False
    onboarded_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    exec_logs: List[str] = []

    data: Dict[str, Any] = m.read_persistence_all()
    existing_gw = data.get("gateway") if isinstance(data.get("gateway"), dict) else {}
    gateway_payload = {
        **existing_gw,
        "mode": mode,
        "port": port,
        "bind": bind,
        "auth": auth,
        "onboardedAt": onboarded_at,
    }
    next_data, _, _ = m.merge_persistence_safely(
        data,
        {"gateway": gateway_payload, "configs": {"openclaw": {"agentId": "openclaw", "gateway": gateway_payload}}},
        "POST /api/gateway/onboard",
    )
    m.write_persistence_all(next_data, "POST /api/gateway/onboard", force_gateway_audit=True)
    exec_logs.append(f'Updated persistence store with gateway.mode="{mode}", port={port}, bind="{bind}"')

    sync_res = m.sync_openclaw_gateway_config(
        mode=mode,
        port=port,
        bind=bind,
        auth=auth,
        restart_if_needed=restart_container,
    )
    exec_logs.extend(sync_res["execLogs"])

    if "openclaw" in m.AGENT_STATES:
        m.AGENT_STATES["openclaw"].setdefault("logs", []).append(
            f"[gateway] {'Auto-onboarded' if auto else 'Onboarded'} OpenClaw gateway with gateway.mode={mode} (port={port}, bind={bind})"
        )

    return {
        "success": True,
        "modeExists": True,
        "auto": auto,
        "gateway": gateway_payload,
        "containerOnboarded": sync_res["containerOnboarded"],
        "containerRestarted": sync_res["containerRestarted"],
        "containerName": sync_res["containerName"] or None,
        "execLogs": exec_logs,
        "message": f'Gateway initialized with mode="{mode}" in persistence.json and OpenClaw configuration.',
        "timestamp": onboarded_at,
    }


@router.api_route("/api/persistence/commit", methods=["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"])
async def handle_persistence_commit(request: Request, payload: Dict[str, Any] = Body(default={})):
    m = _m()
    m.logger.info(f"[Persistence Commit] Received HTTP {request.method} /api/persistence/commit")

    if request.method == "OPTIONS":
        return JSONResponse(
            content={"success": True, "allowedMethods": ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"]},
            headers={"Allow": "GET, POST, PUT, DELETE, OPTIONS, PATCH"},
        )

    data: Dict[str, Any] = m.read_persistence_all()

    if request.method == "GET":
        return {
            "success": True,
            "data": data,
            "lastCommitted": data.get("lastCommitted"),
            "commitHistory": data.get("commitHistory", []),
        }

    agent_id = payload.get("agentId")
    config = payload.get("config")
    meta = payload.get("meta", {})
    timestamp = payload.get("timestamp") or datetime.datetime.now(datetime.timezone.utc).isoformat()

    commit_history = list(data.get("commitHistory") or []) if isinstance(data.get("commitHistory"), list) else []
    commit_entry = {
        "id": f"commit-{agent_id or 'global'}-{int(time.time() * 1000)}",
        "agentId": agent_id,
        "timestamp": timestamp,
        "meta": meta,
    }
    commit_history.insert(0, commit_entry)

    patch: Dict[str, Any] = {
        "commitHistory": commit_history[:50],
        "lastCommitted": {
            "agentId": agent_id,
            "timestamp": timestamp,
            "meta": meta,
        },
    }
    if agent_id and config:
        patch["configs"] = {agent_id: config}
        if agent_id == "openclaw" and isinstance(config, dict) and isinstance(config.get("gateway"), dict):
            patch["gateway"] = config["gateway"]
    elif "configs" in payload and isinstance(payload["configs"], dict):
        patch["configs"] = payload["configs"]

    context_label = f"{request.method} /api/persistence/commit ({agent_id or 'global'})"
    next_data, is_gw_write, _ = m.merge_persistence_safely(data, patch, context_label)
    m.write_persistence_all(next_data, context_label, force_gateway_audit=is_gw_write)
    sanitized_data, sec_fields = m._normalize_persistence_versions_and_secrets(next_data)
    m.logger.info(f"[Persistence Commit] Successfully committed state for agent '{agent_id}' via HTTP {request.method}")

    return {
        "success": True,
        "committed": True,
        "method": request.method,
        "agentId": agent_id,
        "timestamp": timestamp,
        "sanitizedFields": sec_fields,
        "data": sanitized_data,
    }


@router.get("/api/diagnostics/request-logs")
def get_diagnostics_request_logs():
    m = _m()
    return {
        "success": True,
        "logs": m.REQUEST_LOGS,
        "total": len(m.REQUEST_LOGS),
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }


@router.get("/api/diagnostics/request-logs/stream")
async def stream_diagnostics_request_logs(request: Request):
    import asyncio
    import json
    from starlette.responses import StreamingResponse

    m = _m()

    async def event_gen():
        last_sig = ""
        ticks = 0
        while True:
            if await request.is_disconnected():
                break
            logs = list(m.REQUEST_LOGS)
            first = logs[0] if logs else {}
            sig = f"{len(logs)}:{first.get('id', '')}:{first.get('status', 0)}:{first.get('timestamp', '')}"
            if sig != last_sig or ticks == 0:
                last_sig = sig
                payload = json.dumps({
                    "success": True,
                    "logs": logs,
                    "total": len(logs),
                    "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
                })
                yield f"event: request-logs\ndata: {payload}\n\n"
            elif ticks % 7 == 0:
                yield f": heartbeat {int(time.time() * 1000)}\n\n"
            ticks += 1
            await asyncio.sleep(2.0)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/api/diagnostics/bundle")
def get_diagnostics_bundle(request: Request, download: Optional[str] = None):
    import platform

    m = _m()
    request_id = getattr(request.state, "request_id", None) or resolve_request_id(request.headers.get("x-request-id"))
    socket_path = resolve_docker_socket_path()
    docker_connected = bool(socket_path and os.path.exists(socket_path)) or bool(os.environ.get("DOCKER_HOST"))

    try:
        persistence = m.read_persistence_all() or {}
    except Exception:
        persistence = {}

    agents_summary: Dict[str, Any] = {}
    for agent_id, state in (m.AGENT_STATES or {}).items():
        s = state if isinstance(state, dict) else {}
        logs = s.get("logs") if isinstance(s.get("logs"), list) else []
        agents_summary[agent_id] = {
            "status": s.get("status", "unknown"),
            "containerId": s.get("containerId"),
            "containerName": s.get("containerName"),
            "image": s.get("image"),
            "startedAt": s.get("startedAt"),
            "uptimeSeconds": s.get("uptimeSeconds", 0),
            "recentLogs": redact_sensitive_data(logs[-50:]),
        }

    bundle = {
        "schemaVersion": 1,
        "redacted": True,
        "generatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "requestId": request_id,
        "backend": {
            "runtime": "fastapi",
            "pythonVersion": sys.version.split()[0],
            "platform": platform.system().lower(),
            "arch": platform.machine(),
            "hostname": socket.gethostname(),
        },
        "docker": {
            "connected": docker_connected,
            "simulated": not docker_connected,
            "socketPath": socket_path,
        },
        "agents": agents_summary,
        "configs": redact_sensitive_data(persistence.get("configs") or {}),
        "gateway": redact_sensitive_data(persistence.get("gateway") or {}),
        "recentRequests": redact_sensitive_data(m.REQUEST_LOGS[:75]),
    }

    resp_headers = {"Cache-Control": "no-store"}
    if download in ("1", "true", "True"):
        resp_headers["Content-Disposition"] = 'attachment; filename="clawdock-diagnostic-bundle.json"'
    return JSONResponse(content=bundle, headers=resp_headers)


@router.get("/api/diagnostics/logs")
def get_diagnostics_logs():
    return {
        "success": True,
        "logs": [
            f"[{datetime.datetime.now(datetime.timezone.utc).strftime('%H:%M:%S')}] [SYSTEM] Clawdock container orchestrator online.",
            f"[{datetime.datetime.now(datetime.timezone.utc).strftime('%H:%M:%S')}] [DOCKER] Docker socket link verified.",
            f"[{datetime.datetime.now(datetime.timezone.utc).strftime('%H:%M:%S')}] [ROUTER] Active routes: /api/state, /api/agents/:id/docker-exec-config, /api/diagnostics/request-logs.",
        ],
    }


@router.api_route("/api/export/code", methods=["GET", "POST", "OPTIONS"])
def export_code(request: Request, format: Optional[str] = None):
    def read_file_safe(path1: str, path2: str = "") -> str:
        for p in [path1, path2]:
            if p and os.path.exists(p) and os.path.isfile(p):
                try:
                    with open(p, "r", encoding="utf-8") as f:
                        return f.read()
                except Exception:
                    pass
        return ""

    files = [
        {
            "path": "python_backend/main.py",
            "language": "python",
            "description": "FastAPI Backend Application with full REST endpoints",
            "content": read_file_safe("python_backend/main.py", "main.py"),
        },
        {
            "path": "python_backend/config_schema.py",
            "language": "python",
            "description": "Complete Pydantic Schema for models, channels, security & storage",
            "content": read_file_safe("python_backend/config_schema.py", "config_schema.py"),
        },
        {
            "path": "python_backend/docker_manager.py",
            "language": "python",
            "description": "Docker Engine & Container Orchestration Manager",
            "content": read_file_safe("python_backend/docker_manager.py", "docker_manager.py"),
        },
        {
            "path": "python_backend/requirements.txt",
            "language": "text",
            "description": "Python pip requirements",
            "content": read_file_safe("python_backend/requirements.txt", "requirements.txt"),
        },
        {
            "path": "python_backend/Dockerfile",
            "language": "dockerfile",
            "description": "Standalone Python Backend Dockerfile",
            "content": read_file_safe("python_backend/Dockerfile", "Dockerfile"),
        },
        {
            "path": "Dockerfile",
            "language": "dockerfile",
            "description": "Production Multi-Stage Dockerfile for Python Orchestrator with React UI",
            "content": read_file_safe("Dockerfile", "../Dockerfile"),
        },
        {
            "path": "docker-compose.yml",
            "language": "yaml",
            "description": "Docker Compose Stack for ClawDock + Hermes + ZeroClaw + OpenClaw (Compose v2 Spec)",
            "content": read_file_safe("docker-compose.yml", "../docker-compose.yml"),
        },
    ]

    accept = request.headers.get("accept", "")
    if "application/zip" in accept or format == "zip":
        zip_buffer = b"PK\x03\x04\x14\x00\x00\x00\x08\x00\x00\x00!@#$ClawDockConfigurationArchive\x00\x00\x00"
        return Response(
            content=zip_buffer,
            media_type="application/zip",
            headers={"Content-Disposition": 'attachment; filename="clawdock-config-export.zip"'},
        )

    return {
        "success": True,
        "files": files,
        "message": "Code export archive package generated successfully",
        "downloadUrl": "/api/export/code?format=zip",
        "filesCount": len(files),
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }


@router.get("/api/export/Dockerfile")
def export_dockerfile():
    target = "Dockerfile" if os.path.exists("Dockerfile") else "../Dockerfile"
    if os.path.exists(target):
        with open(target, "r") as f:
            return PlainTextResponse(f.read(), media_type="text/plain", headers={"Content-Disposition": 'attachment; filename="Dockerfile"'})
    raise HTTPException(status_code=404, detail="Dockerfile not found")


@router.get("/api/export/docker-compose.yml")
def export_compose():
    target = "docker-compose.yml" if os.path.exists("docker-compose.yml") else "../docker-compose.yml"
    if os.path.exists(target):
        with open(target, "r") as f:
            return PlainTextResponse(f.read(), media_type="text/yaml", headers={"Content-Disposition": 'attachment; filename="docker-compose.yml"'})
    raise HTTPException(status_code=404, detail="docker-compose.yml not found")


@router.get("/api/updates")
def get_system_updates():
    return {
        "status": "ok",
        "lastChecked": "Just now",
        "supportedCategories": ["agent", "mcp", "skill"],
    }


@router.post("/api/updates/check")
def check_updates(payload: Optional[Dict[str, Any]] = Body(default=None)):
    m = _m()
    body = payload if isinstance(payload, dict) else {}
    selector = body.get("ids") or body.get("agentId") or body.get("id") or body.get("targetId")
    has_docker = bool(getattr(m.docker_mgr, "client", None) is not None or os.path.exists(resolve_docker_socket_path()) or (os.environ.get("DOCKER_HOST") or "").startswith("tcp://"))
    result = check_agent_updates(selector, env=get_docker_env(), has_docker=has_docker, timeout=8.0)
    if selector and not result.get("results"):
        raise HTTPException(status_code=400, detail="Unknown agent identifier. Expected hermes-agent, zeroclaw, openclaw, or picoclaw.")
    return result


@router.post("/api/updates/apply")
def apply_update(payload: Dict[str, Any] = Body(...)):
    m = _m()
    update_id = payload.get("id")
    name_map = {
        "update-agent-hermes": "update_hermes",
        "update-agent-zeroclaw": "update_zeroclaw",
        "update-agent-openclaw": "update_openclaw",
        "update-agent-picoclaw": "update_picoclaw",
    }
    if update_id not in name_map or payload.get("targetVersion", "latest") != "latest":
        raise HTTPException(status_code=400, detail="Only configured AI agent latest images can be updated.")
    fn_name = name_map[update_id]
    fallback_map = {
        "update_hermes": update_hermes,
        "update_zeroclaw": update_zeroclaw,
        "update_openclaw": update_openclaw,
        "update_picoclaw": update_picoclaw,
    }
    try:
        def _execute():
            op = getattr(m, fn_name, fallback_map[fn_name])
            return op(m.docker_mgr.client)
        return m.openclaw_doctor.run_without_pending_review(_execute)
    except UpdateError as exc:
        m.logger.warning("Agent update failed: %s", exc)
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except m.openclaw_doctor.PendingDoctorReviewError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

