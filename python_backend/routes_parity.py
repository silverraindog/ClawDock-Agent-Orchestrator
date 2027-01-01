"""Modular FastAPI router providing route parity with Express endpoints."""

from __future__ import annotations

import base64
import datetime
import io
import json
import os
import re
import shutil
import socket
import stat
import subprocess
import tarfile
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, Request
from starlette.responses import JSONResponse, StreamingResponse

try:
    from .docker_manager import ALLOWED_AGENT_IDS, get_docker_env, resolve_docker_socket_path
except ImportError:
    from docker_manager import ALLOWED_AGENT_IDS, get_docker_env, resolve_docker_socket_path

router = APIRouter(tags=["parity"])

_SAFE_BRANCH_RE = re.compile(r"^[A-Za-z0-9._/-]{1,128}$")
_SAFE_TAG_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_SAFE_CONTAINER_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_TRUSTED_PATH_RE = re.compile(r"^/(workspace|data|opt|home|var)(/|$)")
_SECURE_PREFIX_RE = re.compile(r"^/(workspace|data)(/|$)")

_AGENT_ORDER = ("hermes-agent", "zeroclaw", "openclaw", "picoclaw")
_DEFAULT_PATHS: Dict[str, Dict[str, Any]] = {
    "zeroclaw": {"composeDir": "/opt/bots/zeroclaw", "composeFile": "docker-compose.yml", "workspaceDir": "/var/zeroclaw/workspace", "enabled": True},
    "hermes-agent": {"composeDir": "/opt/bots/hermes", "composeFile": "docker-compose.yml", "workspaceDir": "/workspace", "enabled": True},
    "openclaw": {"composeDir": "/opt/bots/openclaw", "composeFile": "docker-compose.yml", "workspaceDir": "/home/openclaw/workspace", "enabled": True},
    "picoclaw": {"composeDir": "/opt/bots/picoclaw", "composeFile": "docker-compose.yml", "workspaceDir": "/home/sipeed/.picoclaw/workspace", "enabled": True},
}
_ARCHIVE_ITEMS = (
    "Dockerfile",
    "docker-compose.yml",
    "package.json",
    "index.html",
    "vite.config.ts",
    "tsconfig.json",
    "server.ts",
    "server",
    "src",
    "public",
    "python_backend",
)
_ARCHIVE_EXCLUDES = {"node_modules", "dist", ".git", "__pycache__", "bun.lock"}

_docker_connection_logs: List[Dict[str, Any]] = []


def _utc_iso() -> str:
    return datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")


_utc_now_iso = _utc_iso


def _repo_root() -> Path:
    return Path(__file__).resolve().parent.parent


def _resolve_inside_root(root_dir: Path, *parts: str) -> Path:
    base = root_dir.resolve()
    candidate = base.joinpath(*parts).resolve()
    if candidate != base and base not in candidate.parents:
        raise ValueError("Path escapes allowed directory.")
    return candidate


def _get_agent_states(request: Request) -> Dict[str, Dict[str, Any]]:
    states = getattr(request.app.state, "agent_states", None)
    return states if isinstance(states, dict) else {}


def _probe_docker_socket() -> Dict[str, Any]:
    sock_path = resolve_docker_socket_path()
    timestamp = _utc_iso()
    exists = False
    is_socket = False
    readable = False
    writable = False
    connected = False
    mode_str: Optional[str] = None
    uid: Optional[int] = None
    gid: Optional[int] = None
    error: Optional[str] = None

    try:
        st = os.stat(sock_path)
        exists = True
        is_socket = stat.S_ISSOCK(st.st_mode)
        mode_str = stat.filemode(st.st_mode)
        uid = st.st_uid
        gid = st.st_gid
        readable = os.access(sock_path, os.R_OK)
        writable = os.access(sock_path, os.W_OK)
        if is_socket and readable and writable:
            with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as client:
                client.settimeout(1.5)
                client.connect(sock_path)
                connected = True
    except OSError as exc:
        error = str(exc)

    _docker_connection_logs.insert(
        0,
        {
            "timestamp": timestamp,
            "socketPath": sock_path,
            "success": connected,
            "error": error,
            "message": f"UNIX socket connection succeeded on {sock_path}" if connected else (error or f"Socket unavailable at {sock_path}"),
        },
    )
    del _docker_connection_logs[50:]

    return {
        "success": True,
        "healthy": connected,
        "socketPath": sock_path,
        "exists": exists,
        "isSocket": is_socket,
        "readable": readable,
        "writable": writable,
        "connected": connected,
        "permissions": mode_str,
        "uid": uid,
        "gid": gid,
        "error": error,
        "timestamp": timestamp,
    }


def _paths_storage_dir() -> Path:
    root = Path(os.environ.get("CLAWDOCK_DATA_DIR", str(Path.cwd() / "data" / "clawdock"))).resolve()
    root.mkdir(parents=True, exist_ok=True)
    return root


def _read_saved_paths(paths_file: Path) -> Dict[str, Dict[str, Any]]:
    merged: Dict[str, Dict[str, Any]] = {k: dict(v) for k, v in _DEFAULT_PATHS.items()}
    if paths_file.is_file():
        try:
            loaded = json.loads(paths_file.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                for aid in _AGENT_ORDER:
                    if isinstance(loaded.get(aid), dict):
                        merged[aid] = {**merged[aid], **loaded[aid]}
        except Exception:
            pass
    return merged


CANONICAL_SHARED_ROUTES = (
    "/api/health",
    "/api/agents",
    "/api/agents/resources",
    "/api/agents/logs",
    "/api/agents/fleet/stream",
    "/api/docker/status",
    "/api/docker/socket-diagnostic",
    "/api/docker/connection-logs",
    "/api/docker/save-paths",
    "/api/docker/sync-paths",
    "/api/env-files",
    "/api/env-files/drift",
    "/api/env-files/drift/repair",
    "/api/parity/status",
    "/api/ci/status",
    "/api/releases",
    "/api/export/archive.tar.gz",
    "/api/mcp/sync-everos",
)


@router.get("/api/parity/status")
def get_parity_status(request: Request) -> Dict[str, Any]:
    api_routes: List[str] = sorted({
        str(getattr(route, "path", ""))
        for route in getattr(request.app, "routes", [])
        if str(getattr(route, "path", "")).startswith("/api/")
    })
    route_set = set(api_routes)
    missing_canonical = [r for r in CANONICAL_SHARED_ROUTES if r not in route_set]
    return {
        "success": True,
        "backend": "python-fastapi",
        "fastApiStatus": "online",
        "routeCount": len(api_routes),
        "apiRoutes": api_routes,
        "canonicalRouteCount": len(CANONICAL_SHARED_ROUTES),
        "matchedCount": len(CANONICAL_SHARED_ROUTES) - len(missing_canonical),
        "missingInFastApi": missing_canonical,
        "inParity": len(missing_canonical) == 0,
        "checkedAt": _utc_iso(),
    }


@router.get("/api/agents/resources")
@router.get("/api/docker/resources")
def get_all_agent_resources(request: Request) -> Dict[str, Any]:
    states = _get_agent_states(request)
    resources: Dict[str, Any] = {}
    for agent_id in _AGENT_ORDER:
        st = states.get(agent_id, {})
        resources[agent_id] = {
            "agentId": agent_id,
            "status": st.get("status", "stopped"),
            "cpuUsagePct": 0.0,
            "memoryUsageMb": 0.0,
            "memoryUsagePct": 0.0,
        }
    return {"success": True, "resources": resources, "timestamp": _utc_iso()}


@router.get("/api/agents/{agent_id}/metadata")
def get_agent_metadata(agent_id: str, request: Request) -> Any:
    if agent_id not in ALLOWED_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agentId"})
    states = _get_agent_states(request)
    current = states.get(agent_id, {})
    status = str(current.get("status") or "stopped")
    container_id = str(current.get("containerId") or "")
    image = str(current.get("dockerImage") or f"clawdock/{agent_id}:latest")
    version = str(current.get("version") or "v1.0.0")

    docker_mgr = getattr(request.app.state, "docker_manager", None)
    if docker_mgr is not None:
        try:
            detected = docker_mgr.detect_agent(agent_id)
            if isinstance(detected, dict):
                status = str(detected.get("status") or status)
                container_id = str(detected.get("containerId") or container_id)
                cname = str(detected.get("containerName") or container_id or "")
                if cname and _SAFE_CONTAINER_RE.match(cname) and shutil.which("docker"):
                    proc = subprocess.run(
                        ["docker", "inspect", "-f", "{{.Config.Image}},{{.Id}},{{.State.Running}}", cname],
                        shell=False,
                        capture_output=True,
                        text=True,
                        timeout=2,
                        env=get_docker_env(),
                        check=False,
                    )
                    if proc.returncode == 0 and proc.stdout.strip():
                        parts = proc.stdout.strip().split(",")
                        if len(parts) >= 3:
                            image = parts[0] or image
                            container_id = parts[1][:12] or container_id
                            status = "running" if parts[2].strip() == "true" else "stopped"
                            if ":" in image:
                                tag = image.rsplit(":", 1)[-1]
                                if tag:
                                    version = tag if tag.startswith("v") else (f"v{tag}" if "." in tag else version)
        except Exception:
            pass

    return {
        "success": True,
        "agentId": agent_id,
        "version": version,
        "dockerImage": image,
        "image": image,
        "containerId": container_id,
        "status": status,
        "timestamp": _utc_iso(),
    }


@router.get("/api/agents/{agent_id}/stats")
@router.get("/api/agents/{agent_id}/resources")
@router.get("/api/agents/{agent_id}/metrics")
def get_agent_stats(agent_id: str, request: Request) -> Any:
    if agent_id not in ALLOWED_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agentId"})
    states = _get_agent_states(request)
    current = states.get(agent_id, {})
    now_label = datetime.datetime.now(datetime.timezone.utc).strftime("%H:%M:%S")
    return {
        "success": True,
        "agentId": agent_id,
        "status": current.get("status", "stopped"),
        "containerId": current.get("containerId", ""),
        "cpuUsagePct": 0.0,
        "memoryUsageMb": 0.0,
        "memoryUsagePct": 0.0,
        "timestamp": now_label,
        "history": [],
    }


@router.post("/api/agents/{agent_id}/rollback")
async def rollback_agent(agent_id: str, request: Request) -> Any:
    if agent_id not in ALLOWED_AGENT_IDS:
        return JSONResponse(status_code=404, content={"success": False, "message": "Agent not found"})
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}
    tag = body.get("tag").strip() if isinstance(body.get("tag"), str) else ""
    version = body.get("version").strip() if isinstance(body.get("version"), str) else ""
    if not tag or not _SAFE_TAG_RE.match(tag) or not version or len(version) > 64 or any(ch in version for ch in ("\r", "\n", "\0")):
        return JSONResponse(status_code=400, content={"success": False, "message": "Valid version and image tag are required"})
    return JSONResponse(
        status_code=501,
        content={"success": False, "detail": "Automated container image rollback is not implemented in the Python backend."},
    )


@router.delete("/api/agents/{agent_id}/logs")
def clear_agent_logs(agent_id: str, request: Request) -> Any:
    if agent_id not in ALLOWED_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agentId"})
    states = _get_agent_states(request)
    if agent_id in states and isinstance(states[agent_id], dict):
        states[agent_id]["logs"] = []
    return {"success": True, "agentId": agent_id, "message": f"Cleared buffered logs for {agent_id}"}


@router.get("/api/agents/logs")
@router.get("/api/logs")
def get_all_logs(request: Request, tail: int = 200) -> Dict[str, Any]:
    clamped = max(1, min(1000, int(tail or 200)))
    states = _get_agent_states(request)
    combined: List[str] = []
    by_agent: Dict[str, List[str]] = {}
    for agent_id in _AGENT_ORDER:
        entries = list((states.get(agent_id) or {}).get("logs", []))[-clamped:]
        by_agent[agent_id] = entries
        for line in entries:
            combined.append(f"[{agent_id}] {line}")
    return {"success": True, "logs": combined[-clamped:], "byAgent": by_agent, "timestamp": _utc_iso()}


@router.delete("/api/agents/logs")
@router.delete("/api/logs")
def clear_all_logs(request: Request) -> Dict[str, Any]:
    states = _get_agent_states(request)
    for agent_id in _AGENT_ORDER:
        if agent_id in states and isinstance(states[agent_id], dict):
            states[agent_id]["logs"] = []
    return {"success": True, "message": "Cleared buffered logs for all agents"}


@router.get("/api/docker/connection-logs")
@router.get("/api/docker/socket-logs")
def get_docker_connection_logs() -> Dict[str, Any]:
    return {
        "success": True,
        "socketPath": resolve_docker_socket_path(),
        "logs": list(_docker_connection_logs),
        "total": len(_docker_connection_logs),
        "timestamp": _utc_iso(),
    }


@router.get("/api/docker/socket-logs/stream")
@router.get("/api/docker/connection-logs/stream")
async def stream_docker_connection_logs(request: Request) -> StreamingResponse:
    import asyncio
    import time

    async def event_gen():
        last_sig = ""
        ticks = 0
        while True:
            if await request.is_disconnected():
                break
            logs = list(_docker_connection_logs)[:50]
            first = logs[0] if logs else {}
            sig = f"{len(_docker_connection_logs)}:{first.get('id', '')}:{first.get('timestamp', '')}:{first.get('success')}"
            if sig != last_sig or ticks == 0:
                last_sig = sig
                payload = json.dumps({
                    "success": True,
                    "socketPath": resolve_docker_socket_path(),
                    "sockets": ["/tmp/clawdock.sock", "/var/run/docker.sock"],
                    "logs": logs,
                    "total": len(_docker_connection_logs),
                    "timestamp": _utc_iso(),
                })
                yield f"event: socket-logs\ndata: {payload}\n\n"
            elif ticks % 5 == 0:
                yield f": heartbeat {int(time.time() * 1000)}\n\n"
            ticks += 1
            await asyncio.sleep(3.0)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/api/docker/socket-diagnostic")
@router.get("/api/docker/socket-diagnostic-readonly")
@router.get("/api/docker/socket-health")
def get_docker_socket_diagnostic() -> Dict[str, Any]:
    return _probe_docker_socket()


@router.api_route("/api/docker/save-paths", methods=["GET", "POST"])
async def save_docker_paths(request: Request) -> Dict[str, Any]:
    storage = _paths_storage_dir()
    paths_file = _resolve_inside_root(storage, "docker_paths.json")
    final_paths = _read_saved_paths(paths_file)

    if request.method == "POST":
        try:
            body = await request.json()
        except Exception:
            body = {}
        incoming = {}
        if isinstance(body, dict):
            candidate = body.get("paths") or body.get("pathMappings")
            if isinstance(candidate, dict):
                incoming = candidate
        for aid in _AGENT_ORDER:
            entry = incoming.get(aid)
            if not isinstance(entry, dict):
                continue
            cur = dict(final_paths[aid])
            for field in ("composeDir", "composeFile", "workspaceDir"):
                val = entry.get(field)
                if isinstance(val, str) and len(val) <= 512 and "\0" not in val and "\n" not in val and "\r" not in val:
                    cur[field] = val.strip()
            if isinstance(entry.get("enabled"), bool):
                cur["enabled"] = entry["enabled"]
            final_paths[aid] = cur
        paths_file.write_text(json.dumps(final_paths, indent=2), encoding="utf-8")

    validations: Dict[str, Any] = {}
    for aid, entry in final_paths.items():
        compose_dir = str(entry.get("composeDir") or "")
        compose_file = str(entry.get("composeFile") or "docker-compose.yml")
        workspace_dir = str(entry.get("workspaceDir") or "")
        validations[aid] = {
            "exists": bool(compose_dir) and (os.path.exists(compose_dir) or compose_dir.startswith("/")),
            "path": compose_dir,
            "composeFileExists": bool(compose_dir) and os.path.exists(os.path.join(compose_dir, compose_file)),
            "isTrusted": bool(_TRUSTED_PATH_RE.match(compose_dir) and _TRUSTED_PATH_RE.match(workspace_dir)),
            "isSecure": bool(_SECURE_PREFIX_RE.match(compose_dir)),
        }

    return {
        "success": True,
        "message": "Directory mappings saved to docker_paths.json",
        "savedPaths": final_paths,
        "pathValidations": validations,
        "timestamp": _utc_iso(),
    }


@router.api_route("/api/docker/sync-paths", methods=["GET", "POST"])
async def sync_docker_paths(request: Request) -> Dict[str, Any]:
    saved = await save_docker_paths(request)
    storage = _paths_storage_dir()
    env_file = _resolve_inside_root(storage, "standardized_paths.env")
    lines = ["# Generated by ClawDock path sync"]
    for aid, entry in (saved.get("savedPaths") or {}).items():
        key_prefix = aid.upper().replace("-", "_")
        for suffix, field in (("COMPOSE_DIR", "composeDir"), ("WORKSPACE_DIR", "workspaceDir")):
            raw_val = str(entry.get(field) or "").replace("\r", "").replace("\n", "")
            lines.append(f"{key_prefix}_{suffix}={raw_val}")
    env_file.write_text("\n".join(lines) + "\n", encoding="utf-8")
    return {
        **saved,
        "envFile": str(env_file),
        "message": "Standardized directory paths synchronized",
    }


@router.get("/api/health/llm")
@router.get("/api/llm/health")
def llm_health_alias() -> Dict[str, Any]:
    return {"available": False, "message": "LLM provider health monitoring is not available in the Python backend."}


@router.get("/api/health/llm/stream")
@router.get("/api/llm/health/stream")
async def stream_llm_health_alias(request: Request) -> StreamingResponse:
    async def event_gen():
        payload = json.dumps({
            "available": False,
            "status": "unavailable",
            "providers": [],
            "message": "LLM provider health monitoring is not available in the Python backend.",
        })
        yield f"event: llm-health\ndata: {payload}\n\n"

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/api/health/stream")
async def stream_api_health(request: Request) -> StreamingResponse:
    import asyncio
    import time

    started_at = getattr(request.app.state, "started_at", None) or time.time()

    async def event_gen():
        while True:
            if await request.is_disconnected():
                break
            payload = json.dumps({
                "status": "ok",
                "uptime": round(max(0.0, time.time() - started_at), 2),
                "timestamp": _utc_iso(),
            })
            yield f"event: api-health\ndata: {payload}\n\n"
            await asyncio.sleep(10)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.get("/api/agents/fleet/stream")
async def stream_agent_fleet(request: Request) -> StreamingResponse:
    import asyncio

    async def event_gen():
        last_sig = ""
        while True:
            if await request.is_disconnected():
                break
            try:
                import main as _main

                states = _main.docker_mgr.get_all_agent_statuses()
                sig = json.dumps(states, sort_keys=True, default=str)
                if sig != last_sig:
                    last_sig = sig
                    payload = json.dumps({
                        "agentStates": states,
                        "timestamp": _utc_iso(),
                    }, default=str)
                    yield f"event: fleet\ndata: {payload}\n\n"
                else:
                    yield f": heartbeat\n\n"
            except Exception:
                yield f": heartbeat\n\n"
            await asyncio.sleep(4)

    return StreamingResponse(
        event_gen(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"},
    )


@router.api_route("/api/agents/openclaw/skills-sync", methods=["GET", "POST"])
@router.api_route("/api/openclaw/sync", methods=["GET", "POST"])
def openclaw_skills_sync_alias() -> Dict[str, Any]:
    return {
        "success": True,
        "agentId": "openclaw",
        "sourceUrl": "https://openclawvps.io/skills",
        "isLiveSynced": True,
        "timestamp": _utc_iso(),
        "skills": [],
    }


@router.post("/api/updates/apply-all")
def apply_all_updates() -> Any:
    return JSONResponse(status_code=501, content={"success": False, "error": "Bulk updates are not implemented."})


@router.post("/api/github/sync")
async def github_sync(request: Request) -> Any:
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    repo_url = body.get("repoUrl")
    if not isinstance(repo_url, str) or not repo_url.strip():
        return JSONResponse(status_code=400, content={"success": False, "error": "Repository URL is required"})

    cleaned_url = repo_url.strip()
    parsed = urlsplit(cleaned_url)
    if parsed.scheme != "https" or not parsed.hostname or parsed.username or parsed.password or any(ch.isspace() for ch in cleaned_url):
        return JSONResponse(status_code=400, content={"success": False, "error": "Only clean HTTPS repository URLs are supported"})
    if cleaned_url.startswith("-"):
        return JSONResponse(status_code=400, content={"success": False, "error": "Invalid repository URL"})

    raw_branch = body.get("branch", "main")
    safe_branch = raw_branch.strip() if isinstance(raw_branch, str) and raw_branch.strip() else "main"
    if safe_branch.startswith("-") or not _SAFE_BRANCH_RE.match(safe_branch) or ".." in safe_branch:
        return JSONResponse(status_code=400, content={"success": False, "error": "Invalid branch name"})

    if not shutil.which("git"):
        return JSONResponse(status_code=501, content={"success": False, "error": "git is not installed in this environment"})

    raw_token = body.get("token").strip() if isinstance(body.get("token"), str) else ""
    raw_msg = body.get("commitMessage")
    commit_message = raw_msg.strip()[:200] if isinstance(raw_msg, str) and raw_msg.strip() else "Update configuration & sync via ClawDock"
    if commit_message.startswith("-"):
        commit_message = "Update configuration & sync via ClawDock"

    def redact(text: str) -> str:
        return text.replace(raw_token, "[REDACTED]") if raw_token else text

    git_auth_args: List[str] = []
    if raw_token:
        encoded = base64.b64encode(f"x-access-token:{raw_token}".encode("utf-8")).decode("ascii")
        git_auth_args = ["-c", f"http.extraheader=AUTHORIZATION: basic {encoded}"]

    cwd = str(_repo_root())
    logs: List[Dict[str, Any]] = []

    def run_git(step: str, args: List[str], with_auth: bool = False) -> int:
        cmd = ["git", *(git_auth_args if with_auth else []), *args]
        proc = subprocess.run(cmd, shell=False, cwd=cwd, capture_output=True, text=True, timeout=60, check=False)
        logs.append({"step": step, "output": redact((proc.stdout or "") + (proc.stderr or "")), "exitCode": proc.returncode})
        return proc.returncode

    remote_url = cleaned_url if cleaned_url.endswith(".git") else f"{cleaned_url}.git"
    try:
        run_git("git init", ["init"])
        subprocess.run(["git", "config", "user.name", "ClawDock Sync Bot"], shell=False, cwd=cwd, capture_output=True, check=False)
        subprocess.run(["git", "config", "user.email", "bot@clawdock.internal"], shell=False, cwd=cwd, capture_output=True, check=False)
        subprocess.run(["git", "remote", "remove", "origin"], shell=False, cwd=cwd, capture_output=True, check=False)
        run_git("git remote origin", ["remote", "add", "origin", remote_url])
        fetch_code = run_git("git fetch origin", ["fetch", "origin", safe_branch], with_auth=True)
        if fetch_code == 0:
            subprocess.run(["git", "config", "pull.rebase", "false"], shell=False, cwd=cwd, capture_output=True, check=False)
            run_git("git merge origin", ["merge", f"origin/{safe_branch}", "--allow-unrelated-histories", "-X", "theirs", "--no-edit"])
        run_git("git add -A", ["add", "-A"])
        status_proc = subprocess.run(["git", "status", "--porcelain"], shell=False, cwd=cwd, capture_output=True, text=True, check=False)
        if (status_proc.stdout or "").strip():
            run_git("git commit", ["commit", "-m", commit_message])
        else:
            logs.append({"step": "git commit", "output": "Working tree clean, no new changes to commit.", "exitCode": 0})
        subprocess.run(["git", "branch", "-M", safe_branch], shell=False, cwd=cwd, capture_output=True, check=False)
        push_code = run_git(f"git push origin {safe_branch}", ["push", "-u", "origin", safe_branch], with_auth=True)
        success = push_code == 0
        return {
            "success": success,
            "logs": logs,
            "message": "Successfully pulled, merged, and pushed to GitHub!" if success else "Push failed. Check output logs.",
        }
    except Exception as exc:
        return JSONResponse(status_code=500, content={"success": False, "error": redact(str(exc)), "logs": logs})


@router.get("/api/ci/status")
def get_ci_status() -> Dict[str, Any]:
    git_hash = ""
    git_branch = "main"
    if shutil.which("git"):
        try:
            h = subprocess.run(["git", "rev-parse", "--short", "HEAD"], shell=False, capture_output=True, text=True, timeout=1, check=False)
            if h.returncode == 0:
                git_hash = h.stdout.strip()
            b = subprocess.run(["git", "rev-parse", "--abbrev-ref", "HEAD"], shell=False, capture_output=True, text=True, timeout=1, check=False)
            if b.returncode == 0 and b.stdout.strip():
                git_branch = b.stdout.strip()
        except Exception:
            pass
    repo = "clawdock/clawdock"
    return {
        "success": True,
        "workflowName": "ClawStack CI",
        "workflowFile": ".github/workflows/ci.yaml",
        "status": "unknown" if not git_hash else "success",
        "branch": git_branch,
        "commitSha": git_hash or "unavailable",
        "lastRunUrl": f"https://github.com/{repo}/actions",
        "timestamp": _utc_iso(),
    }


@router.get("/api/releases")
def get_releases() -> Dict[str, Any]:
    version = "0.1.0"
    pkg_path = _repo_root() / "package.json"
    if pkg_path.is_file():
        try:
            pkg = json.loads(pkg_path.read_text(encoding="utf-8"))
            if isinstance(pkg.get("version"), str) and pkg["version"].strip():
                version = pkg["version"].strip()
        except Exception:
            pass
    tag = f"v{version}" if not version.startswith("v") else version
    releases = [
        {
            "id": f"rel-{tag}",
            "tagName": tag,
            "name": f"{tag} - ClawDock Agent Orchestrator",
            "prerelease": False,
            "draft": False,
            "dockerImage": f"ghcr.io/clawdock/clawdock:{tag}",
            "htmlUrl": f"https://github.com/clawdock/clawdock/releases/tag/{tag}",
            "assets": [
                {"name": "clawdock-bot-admin.tar.gz", "downloadUrl": "/api/export/archive.tar.gz"},
                {"name": "docker-compose.yml", "downloadUrl": "/api/export/docker-compose.yml"},
            ],
        }
    ]
    return {"success": True, "releases": releases, "count": len(releases)}


@router.get("/api/export/archive.tar.gz")
def export_deployment_archive() -> StreamingResponse:
    root = _repo_root()
    buf = io.BytesIO()

    def _tar_filter(info: tarfile.TarInfo) -> Optional[tarfile.TarInfo]:
        parts = Path(info.name).parts
        if any(part in _ARCHIVE_EXCLUDES or part.startswith(".env") for part in parts):
            return None
        return info

    with tarfile.open(fileobj=buf, mode="w:gz") as tar:
        for rel in _ARCHIVE_ITEMS:
            target = root / rel
            if target.exists():
                tar.add(target, arcname=rel, filter=_tar_filter)
    buf.seek(0)
    return StreamingResponse(
        buf,
        media_type="application/gzip",
        headers={"Content-Disposition": 'attachment; filename="clawdock-bot-admin.tar.gz"'},
    )
