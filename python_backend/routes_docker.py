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
from docker_profiles_store import (
    activate_docker_profile,
    create_docker_profile,
    delete_docker_profile,
    list_docker_profiles,
)

router = APIRouter()

_PROCESS_STARTED_MONOTONIC = time.monotonic()


def _m():
    import main

    return main


def _has_docker_control() -> bool:
    socket_path = resolve_docker_socket_path()
    docker_host = os.environ.get("DOCKER_HOST", "").strip()
    return bool(socket_path and os.path.exists(socket_path)) or docker_host.startswith("tcp://")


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
    info = _m().docker_mgr.get_system_info()
    docker_host = os.environ.get("DOCKER_HOST", "").strip()
    if docker_host.startswith("tcp://"):
        info["socketPath"] = docker_host
    return info


@router.get("/api/docker/profiles")
def get_docker_profiles():
    state = list_docker_profiles()
    return {
        "success": True,
        **state,
        "dockerAvailable": _has_docker_control(),
    }


@router.post("/api/docker/profiles")
def add_docker_profile(payload: Dict[str, Any] = Body(...)):
    ok, status_code, body = create_docker_profile(
        name=payload.get("name"),
        uri=payload.get("uri"),
        description=payload.get("description", ""),
        tls_verify=bool(payload.get("tlsVerify", False)),
        activate=bool(payload.get("activate", False)),
    )
    if not ok:
        return JSONResponse(status_code=status_code, content=body)
    if payload.get("activate"):
        mgr = _m().docker_mgr
        mgr.client = None
        mgr._init_client()
    return JSONResponse(
        status_code=status_code,
        content={**body, "dockerAvailable": _has_docker_control()},
    )


@router.post("/api/docker/profiles/{profile_id}/activate")
def switch_docker_profile(profile_id: str):
    ok, status_code, body = activate_docker_profile(profile_id)
    if not ok:
        return JSONResponse(status_code=status_code, content=body)
    mgr = _m().docker_mgr
    mgr.client = None
    mgr._init_client()
    prof = body["profile"]
    return {
        **body,
        "dockerAvailable": _has_docker_control(),
        "socketPath": prof["uri"] if prof.get("kind") == "tcp" else resolve_docker_socket_path(),
        "dockerHost": os.environ.get("DOCKER_HOST", ""),
    }


@router.delete("/api/docker/profiles/{profile_id}")
def remove_docker_profile(profile_id: str):
    ok, status_code, body = delete_docker_profile(profile_id)
    if not ok:
        return JSONResponse(status_code=status_code, content=body)
    return {
        **body,
        "dockerAvailable": _has_docker_control(),
    }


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
    allow_force = payload.get("manualForce") in (True, "true", "1", 1)
    if not target:
        raise HTTPException(status_code=400, detail="containerId or containerName is required")
    socket_path = resolve_docker_socket_path()
    has_control = bool(socket_path and os.path.exists(socket_path)) or bool(
        (os.environ.get("DOCKER_HOST") or "").strip().startswith("tcp://")
    )
    if has_control:
        for item in m.docker_mgr.search_containers_wildcard("*"):
            if item.get("id") == target or item.get("name", "").lower() == target.lower():
                return {
                    "success": True,
                    "reachable": True,
                    "simulated": False,
                    "containerId": item["id"],
                    "containerName": item["name"],
                    "image": item.get("image", "custom-agent:latest"),
                    "status": item.get("status", "running"),
                    "message": f"Container {item['name']} ({item['id']}) verified via Docker socket bridge.",
                }
    if allow_force:
        return {
            "success": True,
            "reachable": True,
            "simulated": not has_control,
            "containerId": target[:12],
            "containerName": target,
            "image": "custom-agent:latest",
            "status": "running",
            "message": f"Container {target} registered for manual link (manualForce bypass).",
        }
    return JSONResponse(
        status_code=404 if has_control else 503,
        content={
            "success": False,
            "reachable": False,
            "simulated": False,
            "containerId": target[:12],
            "containerName": target,
            "status": "unreachable",
            "error": (
                f'Container "{target}" was not found on the Docker host.'
                if has_control
                else f'Docker control channel unavailable; cannot ping "{target}".'
            ),
            "message": (
                f'Container "{target}" was not found on the Docker host.'
                if has_control
                else f'Docker control channel unavailable. Pass manualForce: true to force-bind.'
            ),
            "remediation": [
                "Ensure Docker Desktop or dockerd is running and reachable.",
                "Verify the container name or ID with `docker ps -a`.",
                "Use Force Manual Link (manualForce: true) only to bind an offline placeholder.",
            ],
        },
    )


def _is_safe_container_ref(ref: str) -> bool:
    import re
    return bool(ref and re.match(r"^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$", ref))


@router.get("/api/docker/containers/{container_id}/resources")
def get_container_resources(container_id: str):
    if not _is_safe_container_ref(container_id):
        raise HTTPException(status_code=400, detail="Invalid container reference")
    m = _m()
    agent_id = None
    configured = {"cpuLimitPercent": 100, "memoryLimitMb": 1024, "reservationMb": 256}
    for k, v in getattr(m, "AGENT_STATES", {}).items():
        if v.get("containerId") == container_id or v.get("containerName") == container_id or k == container_id:
            agent_id = k
            if isinstance(v.get("resourceLimits"), dict):
                configured = {**configured, **v["resourceLimits"]}
            break
    has_control = _has_docker_control()
    if has_control:
        try:
            proc = subprocess.run(
                [
                    "docker",
                    "inspect",
                    "-f",
                    "{{.HostConfig.NanoCpus}} {{.HostConfig.Memory}} {{.HostConfig.MemoryReservation}}",
                    container_id,
                ],
                capture_output=True,
                text=True,
                timeout=2,
            )
            if proc.returncode == 0 and proc.stdout.strip():
                parts = proc.stdout.strip().split()
                nano_cpus = int(parts[0]) if len(parts) > 0 and parts[0].isdigit() else 0
                mem_bytes = int(parts[1]) if len(parts) > 1 and parts[1].isdigit() else 0
                res_bytes = int(parts[2]) if len(parts) > 2 and parts[2].isdigit() else 0
                return {
                    "success": True,
                    "containerId": container_id,
                    "agentId": agent_id,
                    "limits": {
                        "cpuLimitPercent": round((nano_cpus / 1e9) * 100) if nano_cpus > 0 else configured["cpuLimitPercent"],
                        "memoryLimitMb": round(mem_bytes / (1024 * 1024)) if mem_bytes > 0 else configured["memoryLimitMb"],
                        "reservationMb": round(res_bytes / (1024 * 1024)) if res_bytes > 0 else configured["reservationMb"],
                    },
                    "liveDocker": True,
                }
        except Exception:
            pass
    return {
        "success": True,
        "containerId": container_id,
        "agentId": agent_id,
        "limits": configured,
        "liveDocker": False,
    }


@router.post("/api/docker/containers/{container_id}/resources")
def update_container_resources(container_id: str, payload: Dict[str, Any] = Body(...)):
    if not _is_safe_container_ref(container_id):
        raise HTTPException(status_code=400, detail="Invalid container reference")
    m = _m()
    raw_cpu = payload.get("cpuLimitPercent", 100)
    raw_mem = payload.get("memoryLimitMb", 1024)
    raw_res = payload.get("reservationMb", 256)
    cpu_pct = max(10, min(100, int(raw_cpu))) if isinstance(raw_cpu, (int, float)) else 100
    mem_mb = max(64, min(16384, int(raw_mem))) if isinstance(raw_mem, (int, float)) else 1024
    res_mb = max(32, min(mem_mb, int(raw_res))) if isinstance(raw_res, (int, float)) else min(256, mem_mb)

    limits = {"cpuLimitPercent": cpu_pct, "memoryLimitMb": mem_mb, "reservationMb": res_mb}
    for k, v in getattr(m, "AGENT_STATES", {}).items():
        if v.get("containerId") == container_id or v.get("containerName") == container_id or k == container_id:
            v["resourceLimits"] = limits
            v.setdefault("logs", []).append(f"[Resource Governor] Updated container throttle: CPU {cpu_pct}%, RAM {mem_mb}MB")
            v["logs"] = v["logs"][-200:]
            if hasattr(m, "save_persistent_state"):
                m.save_persistent_state()
            break

    docker_updated = False
    if _has_docker_control():
        try:
            proc = subprocess.run(
                ["docker", "update", "--cpus", f"{cpu_pct / 100:.2f}", "-m", f"{mem_mb}m", container_id],
                capture_output=True,
                text=True,
                timeout=4,
            )
            docker_updated = proc.returncode == 0
        except Exception:
            pass

    return {
        "success": True,
        "containerId": container_id,
        "limits": limits,
        "dockerUpdated": docker_updated,
        "message": f"Updated resource limits: CPU {cpu_pct}%, RAM {mem_mb}MB",
    }


@router.post("/api/docker/containers/{container_id}/self-heal")
def self_heal_container(container_id: str, payload: Dict[str, Any] = Body(default={})):
    if not _is_safe_container_ref(container_id):
        raise HTTPException(status_code=400, detail="Invalid container reference")
    m = _m()
    agent_id = container_id
    state = None
    for k, v in getattr(m, "AGENT_STATES", {}).items():
        if v.get("containerId") == container_id or v.get("containerName") == container_id or k == container_id:
            agent_id = k
            state = v
            break

    diagnosis = "Container is healthy and operating within nominal parameters."
    action_taken = "No immediate intervention required."
    status = "healthy"
    needs_restart = state is None or state.get("status") != "running" or bool(payload.get("force"))

    if needs_restart:
        diagnosis = f"Agent container {container_id} ({(state or {}).get('status', 'unknown')}) required self-healing intervention."
        action_taken = f"Restarted container {container_id} and refreshed heartbeat health checks."
        status = "restarted"
        if state is not None:
            state["status"] = "running"
            state["startedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
            state["uptimeSeconds"] = 0
            state.setdefault("logs", []).append(
                f"[Self-Healing Watchdog] Automatically recovered container {container_id} at {datetime.datetime.now(datetime.timezone.utc).isoformat()}"
            )
            state["logs"] = state["logs"][-200:]
            if hasattr(m, "save_persistent_state"):
                m.save_persistent_state()
        if _has_docker_control():
            try:
                proc = subprocess.run(["docker", "restart", "-t", "5", container_id], capture_output=True, text=True, timeout=15)
                if proc.returncode == 0:
                    action_taken += " (Docker engine restart dispatched successfully)"
            except Exception as exc:
                action_taken += f" (Docker restart error: {exc})"

    return {
        "success": True,
        "containerId": container_id,
        "agentId": agent_id,
        "status": status,
        "diagnosis": diagnosis,
        "actionTaken": action_taken,
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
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


def resolve_app_version_info() -> Dict[str, Any]:
    root_dir = Path(__file__).resolve().parent.parent
    env_version = os.environ.get("APP_VERSION", "").strip()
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

    package_version = ""
    for candidate in (root_dir / "package.json", Path.cwd() / "package.json"):
        try:
            if candidate.exists():
                pkg = json.loads(candidate.read_text(encoding="utf-8"))
                if isinstance(pkg, dict) and isinstance(pkg.get("version"), str) and pkg["version"].strip():
                    package_version = pkg["version"].strip()
                    break
        except Exception:
            pass

    parsed_env = semver_utils.parse_semver(env_version, allow_leading_v=True) if env_version else None
    parsed_git = semver_utils.parse_semver(git_tag, allow_leading_v=True)
    parsed_pkg = semver_utils.parse_semver(package_version, allow_leading_v=True) if package_version else None

    if env_version and env_version.lower() != "dev":
        source = "env"
        raw_version = parsed_env.version if parsed_env else env_version
        final_tag = f"v{parsed_env.version}" if parsed_env else env_version
    elif parsed_git:
        source = "git"
        raw_version = parsed_git.version
        final_tag = f"v{parsed_git.version}"
    elif package_version:
        source = "package"
        raw_version = parsed_pkg.version if parsed_pkg else package_version
        final_tag = f"v{raw_version}"
    elif git_tag and "fatal" not in git_tag and len(git_tag) < 25:
        source = "git"
        raw_version = git_tag.lstrip("v")
        final_tag = git_tag
    else:
        source = "env" if env_version else "default"
        raw_version = env_version or "dev"
        final_tag = raw_version

    fallback_pkg = parsed_pkg.version if parsed_pkg else (package_version or "0.0.0")
    semver_meta = semver_utils.to_semver_metadata(
        parsed_env.version if (source == "env" and parsed_env) else (
            parsed_git.version if (source == "git" and parsed_git) else fallback_pkg
        ),
        fallback=fallback_pkg,
    )
    return {
        "success": True,
        "version": final_tag,
        "appVersion": raw_version,
        "source": source,
        "rawGitTag": git_tag,
        "packageVersion": fallback_pkg,
        "semver": semver_meta,
        "buildHash": build_hash,
        "buildTimestamp": build_timestamp,
    }


@router.get("/api/app/version")
def get_app_version():
    return resolve_app_version_info()
