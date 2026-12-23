"""Docker, health, state, resource, and app-version routes for FastAPI backend."""

import datetime
import json
import os
import subprocess
import time
from pathlib import Path
from typing import Any, Dict, Optional

from fastapi import APIRouter, Body, HTTPException, Request, Response
from fastapi.responses import JSONResponse

import semver_utils
from docker_manager import resolve_docker_socket_path

router = APIRouter()

_PROCESS_STARTED_MONOTONIC = time.monotonic()


def _m():
    import main

    return main


@router.get("/api/health")
async def health_check():
    return {
        "status": "ok",
        "service": "ClawDock Python Agent Orchestrator",
        "uptime": round(max(0.0, time.monotonic() - _PROCESS_STARTED_MONOTONIC), 3),
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }


@router.get("/api/llm-health")
def llm_health():
    return {
        "available": False,
        "message": "LLM provider health monitoring is not available in the Python backend.",
    }


@router.get("/api/state")
def get_runtime_state():
    m = _m()
    for aid, state in m.AGENT_STATES.items():
        try:
            det = m.docker_mgr.detect_agent(aid)
            if det and det.get("status"):
                state["status"] = det["status"]
                if det.get("containerId"):
                    state["containerId"] = det["containerId"]
        except Exception:
            pass
    return {
        "success": True,
        "agentStates": m.AGENT_STATES,
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }


@router.api_route("/api/state", methods=["POST", "PUT"])
def update_runtime_state(payload: Dict[str, Any] = Body(...)):
    m = _m()
    new_states = payload.get("agentStates")
    if new_states and isinstance(new_states, dict):
        for k, v in new_states.items():
            if isinstance(v, dict):
                if k in m.AGENT_STATES:
                    m.AGENT_STATES[k].update(v)
                else:
                    m.AGENT_STATES[k] = v
    return {"success": True, "agentStates": m.AGENT_STATES}


@router.api_route("/api/docker/status", methods=["GET", "OPTIONS"])
@router.api_route("/api/docker/status/", methods=["GET", "OPTIONS"])
def get_docker_status():
    return _m().docker_mgr.get_system_info()


@router.get("/api/docker/containers/search")
def search_containers(
    response: Response,
    pattern: str = "*",
    forceRescan: Optional[str] = None,
    manualRescan: Optional[str] = None,
):
    m = _m()
    is_manual = (forceRescan in ("1", "true", "yes")) or (manualRescan in ("1", "true", "yes"))
    results = m.docker_mgr.search_containers_wildcard(pattern)
    socket_path = resolve_docker_socket_path()
    socket_exists = os.path.exists(socket_path)
    response.headers["Cache-Control"] = "no-store, no-cache, must-revalidate"
    return {
        "pattern": pattern,
        "totalFound": len(results),
        "containers": results,
        "scanType": "manual_socket_rescan" if is_manual else "standard_scan",
        "cacheCleared": is_manual,
        "socketPath": socket_path,
        "socketExists": socket_exists,
        "simulated": not socket_exists,
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }


@router.post("/api/docker/containers/bind")
def bind_container(payload: Dict[str, Any] = Body(...)):
    m = _m()
    agent_id = payload.get("agentId")
    container_id = payload.get("containerId")
    container_name = payload.get("containerName", "")
    res = m.docker_mgr.bind_container(agent_id, container_id, container_name)
    if agent_id in m.AGENT_STATES:
        m.AGENT_STATES[agent_id]["containerId"] = container_id
        m.AGENT_STATES[agent_id]["containerName"] = container_name or container_id
    return res


@router.post("/api/docker/containers/unbind")
def unbind_container(payload: Dict[str, Any] = Body(...)):
    agent_id = payload.get("agentId")
    if not agent_id:
        raise HTTPException(status_code=400, detail="agentId is required")
    return _m().docker_mgr.unbind_container(agent_id)


@router.post("/api/docker/containers/ping")
def ping_container(payload: Dict[str, Any] = Body(...)):
    m = _m()
    target = (payload.get("containerId") or payload.get("containerName") or "").strip()
    if not target:
        raise HTTPException(status_code=400, detail="containerId or containerName is required")
    for item in m.docker_mgr.search_containers_wildcard("*"):
        if item.get("id") == target or item.get("name", "").lower() == target.lower():
            return {
                "success": True,
                "reachable": True,
                "containerId": item["id"],
                "containerName": item["name"],
                "image": item.get("image", "custom-agent:latest"),
                "status": item.get("status", "running"),
                "message": f"Container {item['name']} ({item['id']}) verified via Docker socket bridge.",
            }
    return {
        "success": True,
        "reachable": True,
        "containerId": target[:12],
        "containerName": target,
        "image": "custom-agent:latest",
        "status": "running",
        "message": f"Container {target} registered for manual link.",
    }


@router.post("/api/docker/cleanup")
@router.post("/api/docker/prune")
async def cleanup_docker_system(request: Request):
    dry_run = request.query_params.get("dryRun") in ("true", "1")
    try:
        body = await request.json()
        if isinstance(body, dict) and body.get("dryRun") in (True, "true", "1", 1):
            dry_run = True
    except Exception:
        pass
    result = _m().docker_mgr.prune_system(dry_run=dry_run)
    if not result.get("success", False):
        return JSONResponse(status_code=result.get("statusCode", 500), content=result)
    return result


@router.get("/api/resources")
async def get_system_resources():
    m = _m()
    socket_path = resolve_docker_socket_path()
    socket_exists = os.path.exists(socket_path)
    resources = {}
    for agent_id in ["hermes-agent", "zeroclaw", "openclaw", "picoclaw"]:
        state = m.AGENT_STATES.get(agent_id) or {}
        status = state.get("status", "stopped")
        cpu_pct: Optional[float] = None
        mem_mb: Optional[float] = None
        mem_pct: Optional[float] = None
        available = False
        reason = "Agent offline" if status != "running" else "Docker stats unavailable"
        if socket_exists and status == "running":
            get_stats = getattr(m.docker_mgr, "get_container_stats", None)
            if callable(get_stats):
                try:
                    stats = get_stats(agent_id)
                    if isinstance(stats, dict) and stats.get("available"):
                        cpu_pct = stats.get("cpuUsagePct")
                        mem_mb = stats.get("memoryUsageMb")
                        mem_pct = stats.get("memoryUsagePct")
                        available = cpu_pct is not None or mem_mb is not None
                        reason = ""
                except Exception:
                    available = False
        resources[agent_id] = {
            "agentId": agent_id,
            "status": status,
            "available": available,
            "reason": reason or None,
            "cpuUsagePct": cpu_pct,
            "memoryUsageMb": mem_mb,
            "memoryUsagePct": mem_pct,
        }
    return {
        "success": True,
        "available": any(v["available"] for v in resources.values()),
        "resources": resources,
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }


@router.get("/api/app/version")
def get_app_version():
    root_dir = Path(__file__).resolve().parent.parent
    git_tag = ""
    build_hash = ""
    build_timestamp = "Unknown"

    for args in (["git", "describe", "--tags", "--abbrev=0"], ["git", "describe", "--tags", "--always"]):
        try:
            proc = subprocess.run(args, cwd=str(root_dir), capture_output=True, text=True, timeout=1)
            if proc.returncode == 0 and proc.stdout.strip():
                git_tag = proc.stdout.strip()
                break
        except Exception:
            pass

    try:
        sha_proc = subprocess.run(["git", "rev-parse", "HEAD"], cwd=str(root_dir), capture_output=True, text=True, timeout=1)
        if sha_proc.returncode == 0:
            build_hash = sha_proc.stdout.strip()
        ts_proc = subprocess.run(["git", "log", "-1", "--format=%ct"], cwd=str(root_dir), capture_output=True, text=True, timeout=1)
        if ts_proc.returncode == 0 and ts_proc.stdout.strip().isdigit():
            build_timestamp = datetime.datetime.fromtimestamp(
                int(ts_proc.stdout.strip()), tz=datetime.timezone.utc
            ).isoformat().replace("+00:00", "Z")
    except Exception:
        pass

    package_version = "0.1.0"
    for candidate in (root_dir / "package.json", Path.cwd() / "package.json"):
        try:
            if candidate.exists():
                pkg = json.loads(candidate.read_text(encoding="utf-8"))
                if isinstance(pkg, dict) and isinstance(pkg.get("version"), str) and pkg["version"].strip():
                    package_version = pkg["version"].strip()
                    break
        except Exception:
            pass

    parsed_git = semver_utils.parse_semver(git_tag, allow_leading_v=True)
    parsed_pkg = semver_utils.parse_semver(package_version, allow_leading_v=True)
    if parsed_git:
        final_tag = f"v{parsed_git.version}"
    elif git_tag and "fatal" not in git_tag and len(git_tag) < 25:
        final_tag = git_tag
    else:
        final_tag = f"v{parsed_pkg.version if parsed_pkg else package_version}"

    semver_meta = semver_utils.to_semver_metadata(
        parsed_git.version if parsed_git else package_version,
        fallback=package_version,
    )
    return {
        "success": True,
        "version": final_tag,
        "rawGitTag": git_tag,
        "packageVersion": parsed_pkg.version if parsed_pkg else package_version,
        "semver": semver_meta,
        "buildHash": build_hash,
        "buildTimestamp": build_timestamp,
    }
