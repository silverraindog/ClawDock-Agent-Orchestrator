"""EverOS authentication/token verification and container stdio pipe/stream diagnostics."""

from __future__ import annotations

import datetime
import difflib
import os
import re
import secrets
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

try:
    import env_files
    from docker_manager import get_docker_env, resolve_docker_socket_path
    from everos_client import (
        call_everos_http,
        get_everos_gateway_stream_subscriber_count,
        probe_everos_daemon_health,
        resolve_everos_api_targets,
    )
    from everos_helpers import (
        _EVEROS_AGENT_IDS,
        _resolve_default_everos_url_py,
        _resolve_everos_user_id_py,
    )
    from routes_mcp import _STDIO_CANDIDATES, probe_mcp_stdio_in_container
except ImportError:
    from . import env_files
    from .docker_manager import get_docker_env, resolve_docker_socket_path
    from .everos_client import (
        call_everos_http,
        get_everos_gateway_stream_subscriber_count,
        probe_everos_daemon_health,
        resolve_everos_api_targets,
    )
    from .everos_helpers import (
        _EVEROS_AGENT_IDS,
        _resolve_default_everos_url_py,
        _resolve_everos_user_id_py,
    )
    from .routes_mcp import _STDIO_CANDIDATES, probe_mcp_stdio_in_container

_SAFE_USER_ID_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")
_SAFE_CONTAINER_REF_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$")
_TOKEN_ENV_KEYS = (
    "EVEROS_API_KEY",
    "EVEROS_TOKEN",
    "EVEROS_AUTH_TOKEN",
    "EVEROS_BEARER_TOKEN",
    "MCP_AUTH_TOKEN",
)

_AGENT_ENV_FILE_IDS: Dict[str, Tuple[str, ...]] = {
    "hermes-agent": ("hermes-home", "hermes-dot-env", "hermes-compose"),
    "openclaw": ("openclaw-home", "openclaw-compose", "openclaw-mcp"),
    "zeroclaw": ("zeroclaw-home", "zeroclaw-compose", "zeroclaw-mcp"),
    "picoclaw": ("picoclaw-home", "picoclaw-compose"),
}

_last_probe_by_agent: Dict[str, Dict[str, Any]] = {}


def mask_secret_token(raw: Any) -> Optional[str]:
    if not isinstance(raw, str):
        return None
    trimmed = raw.strip().strip("\"'")
    if not trimmed:
        return None
    if len(trimmed) <= 8:
        return f"{trimmed[:2]}*** (len {len(trimmed)})"
    return f"{trimmed[:4]}***{trimmed[-4:]}"


def _read_agent_env_vars_map(agent_id: str) -> Tuple[Dict[str, str], List[str]]:
    catalog = env_files.catalog()
    file_ids = _AGENT_ENV_FILE_IDS.get(agent_id, ())
    vars_map: Dict[str, str] = {}
    files_found: List[str] = []

    for fid in file_ids:
        entry = catalog.get(fid)
        if not entry:
            continue
        try:
            raw_bytes = env_files._read(entry["path"])
        except Exception:
            continue
        if raw_bytes is None:
            continue
        files_found.append(fid)
        try:
            text = env_files._decode(raw_bytes)
        except Exception:
            continue
        for line in env_files._split(text):
            parsed = env_files._parse(line)
            if not parsed or not parsed.get("enabled"):
                continue
            val = str(parsed.get("value") or "").strip().strip("\"'")
            if val:
                vars_map[str(parsed["key"])] = val
    return vars_map, files_found


def _resolve_server_token_info() -> Tuple[Optional[str], Optional[str], str]:
    for key in _TOKEN_ENV_KEYS:
        val = (os.environ.get(key) or "").strip()
        if val:
            return val, mask_secret_token(val), f"env:{key}"
    return None, None, "none"


def _resolve_agent_token_info(vars_map: Dict[str, str]) -> Tuple[Optional[str], Optional[str], Optional[str]]:
    for key in _TOKEN_ENV_KEYS:
        val = (vars_map.get(key) or "").strip()
        if val:
            return val, mask_secret_token(val), key
    return None, None, None


async def verify_everos_auth_and_tokens(
    config_server_url: str,
    override_server_url: Optional[str] = None,
    override_user_id: Optional[str] = None,
    timeout_ms: int = 2500,
) -> Dict[str, Any]:
    checked_at = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    raw_override_url = override_server_url.strip() if isinstance(override_server_url, str) else ""
    env_url = (
        os.environ.get("EVEROS_BASE_URL")
        or os.environ.get("EVEROS_URL")
        or os.environ.get("EVEROS_ENDPOINT")
        or ""
    ).strip()
    base_url_value = raw_override_url or env_url or config_server_url or _resolve_default_everos_url_py()
    base_url_source = (
        "request"
        if raw_override_url
        else "env:EVEROS_BASE_URL"
        if os.environ.get("EVEROS_BASE_URL")
        else "env:EVEROS_URL"
        if env_url
        else "configStore.serverUrl"
    )

    targets = resolve_everos_api_targets(base_url_value)
    base_url_valid = bool(targets.get("valid"))
    api_base = str(targets.get("apiBase") or "")
    base_url_error = targets.get("error") if not base_url_valid else None

    raw_override_user = override_user_id.strip() if isinstance(override_user_id, str) else ""
    env_user = (os.environ.get("EVEROS_USER_ID") or "").strip()
    user_id_value = raw_override_user or env_user or "clawdock"
    user_id_source = "request" if raw_override_user else ("env:EVEROS_USER_ID" if env_user else "default:clawdock")
    user_id_valid = bool(_SAFE_USER_ID_RE.match(user_id_value))

    srv_raw, srv_masked, srv_source = _resolve_server_token_info()
    timeout_sec = max(0.4, min(8.0, float(timeout_ms) / 1000.0))

    daemon_reachable = False
    daemon_http_status: Optional[int] = None
    daemon_latency_ms: Optional[int] = None
    daemon_probed_url = api_base or base_url_value
    daemon_error = base_url_error
    auth_accepted = False
    auth_http_status: Optional[int] = None
    auth_error: Optional[str] = None
    auth_mode = "daemon-offline"

    first_agent_tok_raw: Optional[str] = None
    agents: List[Dict[str, Any]] = []

    for agent_id in _EVEROS_AGENT_IDS:
        vars_map, files_found = _read_agent_env_vars_map(agent_id)
        agent_base_url = (
            vars_map.get("EVEROS_BASE_URL")
            or vars_map.get("EVEROS_URL")
            or vars_map.get("EVEROS_ENDPOINT")
            or ""
        ).strip() or None
        agent_url_res = resolve_everos_api_targets(agent_base_url) if agent_base_url else None
        agent_base_valid = bool(agent_url_res and agent_url_res.get("valid"))
        base_matches = bool(
            agent_url_res
            and agent_url_res.get("valid")
            and base_url_valid
            and str(agent_url_res.get("origin") or "").lower() == str(targets.get("origin") or "").lower()
        )

        expected_user_id = _resolve_everos_user_id_py(agent_id)
        configured_user_id = (vars_map.get("EVEROS_USER_ID") or "").strip() or None
        agent_user_valid = bool(configured_user_id and _SAFE_USER_ID_RE.match(configured_user_id))
        user_aligned = configured_user_id == expected_user_id

        ag_tok_raw, ag_tok_masked, _ = _resolve_agent_token_info(vars_map)
        if not first_agent_tok_raw and ag_tok_raw:
            first_agent_tok_raw = ag_tok_raw
        has_ag_tok = bool(ag_tok_raw)
        has_srv_tok = bool(srv_raw)
        tok_configured = has_ag_tok or has_srv_tok
        tok_masked = ag_tok_masked if has_ag_tok else srv_masked
        tok_source = "agent-env" if has_ag_tok else ("server-env" if has_srv_tok else "missing")
        transport = (vars_map.get("EVEROS_MCP_TRANSPORT") or "stdio").strip() or "stdio"

        issues: List[str] = []
        if not agent_base_url:
            issues.append("EVEROS_BASE_URL is not explicitly set in agent .env / .env-mcp.")
        elif not agent_base_valid:
            issues.append(f'EVEROS_BASE_URL "{agent_base_url}" failed URL validation.')
        elif base_url_valid and not base_matches:
            issues.append(f"EVEROS_BASE_URL ({agent_base_url}) differs from hub target ({targets.get('baseUrl')}).")

        if not configured_user_id:
            issues.append(f'EVEROS_USER_ID is missing (expected "{expected_user_id}").')
        elif not agent_user_valid:
            issues.append(f'EVEROS_USER_ID "{configured_user_id}" contains invalid characters.')
        elif not user_aligned:
            issues.append(f'EVEROS_USER_ID is "{configured_user_id}" (recommended namespace: "{expected_user_id}").')

        if not tok_configured:
            issues.append("No API token (EVEROS_API_KEY / EVEROS_TOKEN) configured in agent .env or server env.")

        status = "verified"
        if (agent_base_url and not agent_base_valid) or (configured_user_id and not agent_user_valid):
            status = "error"
        elif issues:
            status = "warning"

        agents.append({
            "agentId": agent_id,
            "expectedUserId": expected_user_id,
            "configuredUserId": configured_user_id,
            "userIdValid": agent_user_valid,
            "userIdAligned": user_aligned,
            "configuredBaseUrl": agent_base_url,
            "baseUrlValid": agent_base_valid,
            "baseUrlMatchesTarget": base_matches,
            "transport": transport,
            "tokenConfigured": tok_configured,
            "tokenMasked": tok_masked,
            "tokenSource": tok_source,
            "envFilesFound": files_found,
            "status": status,
            "issues": issues,
        })

    effective_tok = srv_raw or first_agent_tok_raw
    effective_tok_configured = bool(effective_tok)
    effective_tok_masked = srv_masked or mask_secret_token(first_agent_tok_raw)
    effective_tok_source = srv_source if srv_raw else ("agent-env" if first_agent_tok_raw else "none")

    if base_url_valid:
        health_probe = await probe_everos_daemon_health(str(targets["baseUrl"]), timeout_sec=timeout_sec)
        daemon_reachable = bool(health_probe.get("reachable"))
        daemon_http_status = health_probe.get("httpStatus")
        daemon_latency_ms = health_probe.get("latencyMs")
        daemon_probed_url = str(health_probe.get("probedUrl") or daemon_probed_url)
        daemon_error = health_probe.get("error")

        extra_headers: Dict[str, str] = {}
        if effective_tok:
            extra_headers["Authorization"] = f"Bearer {effective_tok}"
        if user_id_valid:
            extra_headers["X-Everos-User-Id"] = user_id_value

        auth_res = await call_everos_http(
            f"{api_base}/memory/get",
            method="POST",
            body={
                "memory_type": "episode",
                "user_id": user_id_value if user_id_valid else "default",
                "app_id": "clawdock",
                "project_id": "default",
                "page": 1,
                "page_size": 1,
            },
            timeout_sec=timeout_sec,
            operation="verify_everos_auth",
            extra_headers=extra_headers,
        )
        auth_http_status = auth_res.get("status")
        if auth_res.get("ok"):
            daemon_reachable = True
            auth_accepted = True
            auth_mode = "bearer-token" if effective_tok else "open-local-daemon"
            auth_error = None
            if daemon_latency_ms is None:
                daemon_latency_ms = auth_res.get("latencyMs")
        elif auth_http_status in (401, 403):
            daemon_reachable = True
            auth_accepted = False
            auth_mode = "token-rejected"
            auth_error = (
                f"EverOS rejected the configured API token (HTTP {auth_http_status})."
                if effective_tok
                else f"EverOS requires an API token (HTTP {auth_http_status}); configure EVEROS_API_KEY."
            )
        elif daemon_reachable:
            auth_accepted = True
            auth_mode = "bearer-token" if effective_tok else "open-local-daemon"
            auth_error = auth_res.get("error")
        else:
            auth_accepted = False
            auth_mode = "daemon-offline"
            auth_error = auth_res.get("error") or daemon_error

    aligned_count = sum(1 for a in agents if a["userIdAligned"])
    has_errors = (not base_url_valid) or (not user_id_valid) or auth_mode == "token-rejected" or any(a["status"] == "error" for a in agents)
    has_warnings = (not daemon_reachable) or (not effective_tok_configured) or any(a["status"] == "warning" for a in agents) or aligned_count < len(agents)
    overall_status = "failed" if has_errors else ("warning" if has_warnings else "verified")

    if has_errors:
        summary = (
            "EverOS daemon rejected authentication credentials (HTTP 401/403)."
            if auth_mode == "token-rejected"
            else "EverOS authentication configuration contains validation errors."
        )
    elif daemon_reachable:
        target_display = targets.get("baseUrl") if base_url_valid else base_url_value
        summary = f'Verified EVEROS_BASE_URL ({target_display}) and EVEROS_USER_ID "{user_id_value}" ({aligned_count}/{len(agents)} agents aligned).'
    else:
        summary = f'Validated EVEROS_BASE_URL & EVEROS_USER_ID locally ({aligned_count}/{len(agents)} agents aligned); EverOS daemon is currently offline.'

    return {
        "success": True,
        "checkedAt": checked_at,
        "overallStatus": overall_status,
        "baseUrl": {
            "value": base_url_value,
            "valid": base_url_valid,
            "source": base_url_source,
            "apiBase": api_base,
            "error": base_url_error,
        },
        "userId": {
            "value": user_id_value,
            "valid": user_id_valid,
            "source": user_id_source,
            "alignedCount": aligned_count,
            "totalAgents": len(agents),
        },
        "token": {
            "configured": effective_tok_configured,
            "masked": effective_tok_masked,
            "source": effective_tok_source,
            "authMode": auth_mode,
            "authAccepted": auth_accepted,
            "httpStatus": auth_http_status,
            "error": auth_error,
        },
        "daemon": {
            "reachable": daemon_reachable,
            "probedUrl": daemon_probed_url,
            "apiBase": api_base,
            "httpStatus": daemon_http_status,
            "latencyMs": daemon_latency_ms,
            "error": daemon_error,
        },
        "agents": agents,
        "summary": summary,
    }


def _inspect_docker_container_pipes(candidates: Tuple[str, ...], docker_env: Dict[str, str]) -> Dict[str, Any]:
    default_flags = {
        "openStdin": False,
        "stdinOnce": False,
        "tty": False,
        "attachStdin": False,
        "attachStdout": False,
        "attachStderr": False,
    }

    for cand in candidates:
        if not _SAFE_CONTAINER_REF_RE.match(cand):
            continue
        try:
            insp = subprocess.run(
                [
                    "docker",
                    "inspect",
                    "-f",
                    "{{.State.Running}}|{{.State.Status}}|{{.State.Pid}}|{{.Config.OpenStdin}}|{{.Config.StdinOnce}}|{{.Config.Tty}}|{{.Config.AttachStdin}}|{{.Config.AttachStdout}}|{{.Config.AttachStderr}}|{{.Name}}",
                    cand,
                ],
                shell=False,
                capture_output=True,
                text=True,
                timeout=1.5,
                env=docker_env,
                check=False,
            )
        except Exception:
            continue
        if insp.returncode != 0 or not insp.stdout.strip():
            continue
        parts = insp.stdout.strip().split("|")
        if len(parts) < 10:
            continue
        running = parts[0].strip().lower() == "true"
        state = parts[1].strip() or ("running" if running else "stopped")
        pid_raw = parts[2].strip()
        pid = int(pid_raw) if pid_raw.isdigit() and int(pid_raw) > 0 else None
        container_name = parts[9].strip().lstrip("/") or cand
        pipe_flags = {
            "openStdin": parts[3].strip().lower() == "true",
            "stdinOnce": parts[4].strip().lower() == "true",
            "tty": parts[5].strip().lower() == "true",
            "attachStdin": parts[6].strip().lower() == "true",
            "attachStdout": parts[7].strip().lower() == "true",
            "attachStderr": parts[8].strip().lower() == "true",
        }

        active_procs: List[Dict[str, str]] = []
        if running and _SAFE_CONTAINER_REF_RE.match(container_name):
            try:
                top = subprocess.run(
                    ["docker", "top", container_name, "-eo", "pid,comm,args"],
                    shell=False,
                    capture_output=True,
                    text=True,
                    timeout=1.5,
                    env=docker_env,
                    check=False,
                )
                if top.returncode == 0 and top.stdout:
                    for line in top.stdout.splitlines()[1:]:
                        stripped = line.strip()
                        if not stripped:
                            continue
                        m = re.match(r"^(\S+)\s+(.+)$", stripped)
                        if m:
                            active_procs.append({"pid": m.group(1), "command": m.group(2)[:140]})
                            if len(active_procs) >= 12:
                                break
            except Exception:
                pass

        return {
            "found": True,
            "containerName": container_name,
            "running": running,
            "state": state,
            "pid": pid,
            "pipeFlags": pipe_flags,
            "activeProcesses": active_procs,
        }

    return {
        "found": False,
        "containerName": candidates[0] if candidates else None,
        "running": False,
        "state": "offline",
        "pid": None,
        "pipeFlags": default_flags,
        "activeProcesses": [],
    }


def inspect_everos_stdio_and_streams(
    config_server_url: str,
    agent_states: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    checked_at = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    socket_path = resolve_docker_socket_path()
    docker_available = bool(
        (socket_path and os.path.exists(socket_path))
        or os.environ.get("DOCKER_HOST", "").strip().startswith("tcp://")
    )
    docker_env = get_docker_env()
    sse_subscribers = get_everos_gateway_stream_subscriber_count()

    everos_daemon = {"containerName": "everos", "running": False, "state": "offline"}
    if docker_available:
        everos_insp = _inspect_docker_container_pipes(("everos", "everos-daemon"), docker_env)
        everos_daemon = {
            "containerName": everos_insp["containerName"] or "everos",
            "running": bool(everos_insp["running"]),
            "state": str(everos_insp["state"]),
        }

    containers: List[Dict[str, Any]] = []
    for agent_id in _EVEROS_AGENT_IDS:
        vars_map, _ = _read_agent_env_vars_map(agent_id)
        transport_cfg = (vars_map.get("EVEROS_MCP_TRANSPORT") or "stdio").strip() or "stdio"
        base_url = (
            vars_map.get("EVEROS_BASE_URL")
            or vars_map.get("EVEROS_URL")
            or vars_map.get("EVEROS_ENDPOINT")
            or config_server_url
            or _resolve_default_everos_url_py()
        ).strip()
        user_id = (vars_map.get("EVEROS_USER_ID") or _resolve_everos_user_id_py(agent_id)).strip()
        cached_probe = _last_probe_by_agent.get(agent_id)

        if docker_available:
            candidates = _STDIO_CANDIDATES.get(agent_id, (agent_id,))
            insp = _inspect_docker_container_pipes(candidates, docker_env)
            has_mcp_proc = any(
                re.search(r"(everos-mcp|mcp|node|python|zeroclaw|picoclaw)", p["command"], re.I)
                for p in insp["activeProcesses"]
            )
            pipe_healthy = bool(
                insp["running"]
                and (
                    (cached_probe and cached_probe.get("reachable"))
                    or has_mcp_proc
                    or (insp["pipeFlags"]["attachStdout"] and insp["pipeFlags"]["attachStderr"])
                )
            )
            pipe_health = "offline" if not insp["running"] else ("healthy" if pipe_healthy else "degraded")

            active_streams: List[Dict[str, Any]] = []
            if insp["running"]:
                active_streams.append({
                    "id": f"{agent_id}-mcp-stdio",
                    "kind": "mcp-stdio",
                    "direction": "bidirectional",
                    "status": (
                        "active"
                        if (cached_probe and cached_probe.get("reachable"))
                        else ("idle" if cached_probe else ("active" if has_mcp_proc else "idle"))
                    ),
                    "detail": (
                        f"JSON-RPC 2.0 stdin/stdout verified ({cached_probe['latencyMs']}ms, {cached_probe['toolsCount']} tools)"
                        if (cached_probe and cached_probe.get("reachable"))
                        else f"Transport {transport_cfg} targeting {base_url}"
                    ),
                })
                if insp["pipeFlags"]["attachStdout"] or insp["pipeFlags"]["attachStderr"]:
                    active_streams.append({
                        "id": f"{agent_id}-container-stdout",
                        "kind": "container-stdout",
                        "direction": "outbound",
                        "status": "active",
                        "detail": f"Docker log multiplexed pipe attached (PID {insp['pid'] or '—'})",
                    })
                if sse_subscribers > 0:
                    active_streams.append({
                        "id": f"{agent_id}-gateway-sse",
                        "kind": "sse-gateway",
                        "direction": "outbound",
                        "status": "active",
                        "detail": f"{sse_subscribers} active EverOS gateway SSE subscriber(s)",
                    })

            containers.append({
                "agentId": agent_id,
                "containerName": insp["containerName"],
                "running": insp["running"],
                "containerState": insp["state"],
                "pid": insp["pid"],
                "pipeHealth": pipe_health,
                "transportConfigured": transport_cfg,
                "everosBaseUrl": base_url,
                "everosUserId": user_id,
                "pipeFlags": insp["pipeFlags"],
                "activeProcesses": insp["activeProcesses"],
                "activeStreams": active_streams,
                "lastProbe": cached_probe,
            })
        else:
            tracked = (agent_states or {}).get(agent_id) if isinstance(agent_states, dict) else None
            tracked_running = isinstance(tracked, dict) and tracked.get("status") == "running"
            active_streams = []
            if sse_subscribers > 0:
                active_streams.append({
                    "id": f"{agent_id}-gateway-sse",
                    "kind": "sse-gateway",
                    "direction": "outbound",
                    "status": "active",
                    "detail": f"{sse_subscribers} active EverOS gateway SSE subscriber(s)",
                })
            if tracked_running:
                active_streams.append({
                    "id": f"{agent_id}-mcp-stdio",
                    "kind": "mcp-stdio",
                    "direction": "bidirectional",
                    "status": "active" if (cached_probe and cached_probe.get("reachable")) else "idle",
                    "detail": f"Configured stdio ({transport_cfg}) -> {base_url} (Docker socket unavailable)",
                })

            containers.append({
                "agentId": agent_id,
                "containerName": (tracked.get("containerName") if isinstance(tracked, dict) else None) or _STDIO_CANDIDATES.get(agent_id, (agent_id,))[0],
                "running": bool(tracked_running),
                "containerState": "running (unattached)" if tracked_running else "offline",
                "pid": None,
                "pipeHealth": "degraded" if tracked_running else "offline",
                "transportConfigured": transport_cfg,
                "everosBaseUrl": base_url,
                "everosUserId": user_id,
                "pipeFlags": {
                    "openStdin": False,
                    "stdinOnce": False,
                    "tty": False,
                    "attachStdin": False,
                    "attachStdout": False,
                    "attachStderr": False,
                },
                "activeProcesses": [],
                "activeStreams": active_streams,
                "lastProbe": cached_probe,
            })

    return {
        "success": True,
        "checkedAt": checked_at,
        "dockerChannelAvailable": docker_available,
        "dockerSocketPath": socket_path,
        "runningContainersCount": sum(1 for c in containers if c["running"]),
        "healthyPipesCount": sum(1 for c in containers if c["pipeHealth"] == "healthy"),
        "activeStreamsCount": sum(len([s for s in c["activeStreams"] if s["status"] == "active"]) for c in containers),
        "gatewaySseSubscribers": sse_subscribers,
        "everosDaemon": everos_daemon,
        "containers": containers,
    }


def probe_everos_stdio_streams(
    agent_id: str,
    command: str,
    args: List[str],
    timeout_ms: int,
    config_server_url: str,
    agent_states: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    targets = list(_EVEROS_AGENT_IDS) if agent_id == "all" else [agent_id]
    checked_at = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    results = []
    for aid in targets:
        res = probe_mcp_stdio_in_container(aid, command, args, timeout_ms)
        _last_probe_by_agent[aid] = {
            "checkedAt": checked_at,
            "reachable": bool(res.get("reachable")),
            "latencyMs": int(res.get("latencyMs") or 0),
            "protocolVersion": res.get("protocolVersion"),
            "serverInfo": res.get("serverInfo"),
            "toolsCount": len(res.get("tools") or []),
            "message": str(res.get("message") or ""),
            "error": res.get("error"),
        }
        results.append(res)

    snapshot = inspect_everos_stdio_and_streams(config_server_url, agent_states=agent_states)
    return {
        "results": results,
        "snapshot": snapshot,
    }


_CONTAINER_CANDIDATE_MAP: Dict[str, Tuple[str, ...]] = {
    "hermes-agent": ("hermes-agent", "hermes"),
    "zeroclaw": ("zeroclaw",),
    "openclaw": ("openclaw", "openclaw-gateway"),
    "picoclaw": ("picoclaw", "picoclaw-launcher"),
}

_REDACT_ENV_SECRET_RE = re.compile(
    r"^(\s*(?:export\s+)?[A-Za-z0-9_]*(?:API_?KEY|TOKEN|SECRET|PASSWORD|PASSWD|AUTH)[A-Za-z0-9_]*\s*=\s*)(.+)$",
    re.I,
)


def _redact_env_text_for_diff(text: str) -> str:
    if not text:
        return ""
    out_lines: List[str] = []
    for raw in text.replace("\r\n", "\n").split("\n"):
        m = _REDACT_ENV_SECRET_RE.match(raw)
        if m and m.group(2).strip():
            out_lines.append(f'{m.group(1)}"[REDACTED]"')
        else:
            out_lines.append(raw)
    return "\n".join(out_lines)


def _compute_masked_env_diff(current_text: str, proposed_text: str, max_lines: int = 120) -> Dict[str, Any]:
    old_lines = [ln for ln in _redact_env_text_for_diff(current_text).split("\n")[:max_lines]]
    new_lines = [ln for ln in _redact_env_text_for_diff(proposed_text).split("\n")[:max_lines]]
    if old_lines and old_lines[-1] == "":
        old_lines.pop()
    if new_lines and new_lines[-1] == "":
        new_lines.pop()

    matcher = difflib.SequenceMatcher(None, old_lines, new_lines)
    lines: List[Dict[str, Any]] = []
    added = 0
    removed = 0
    old_no = 1
    new_no = 1
    for tag, i1, i2, j1, j2 in matcher.get_opcodes():
        if tag == "equal":
            for idx in range(i2 - i1):
                lines.append({"type": "context", "line": old_lines[i1 + idx], "oldLineNo": old_no, "newLineNo": new_no})
                old_no += 1
                new_no += 1
        elif tag in ("replace", "delete"):
            for idx in range(i1, i2):
                lines.append({"type": "remove", "line": old_lines[idx], "oldLineNo": old_no, "newLineNo": None})
                old_no += 1
                removed += 1
            if tag == "replace":
                for idx in range(j1, j2):
                    lines.append({"type": "add", "line": new_lines[idx], "oldLineNo": None, "newLineNo": new_no})
                    new_no += 1
                    added += 1
        elif tag == "insert":
            for idx in range(j1, j2):
                lines.append({"type": "add", "line": new_lines[idx], "oldLineNo": None, "newLineNo": new_no})
                new_no += 1
                added += 1
    return {
        "hasChanges": added > 0 or removed > 0,
        "addedCount": added,
        "removedCount": removed,
        "lines": lines,
    }


def _build_proposed_env_text(current_text: str, updates: Dict[str, str]) -> str:
    lines = env_files._split(current_text) if current_text else []
    seen = set()
    next_lines: List[str] = []
    for raw in lines:
        parsed = env_files._parse(raw)
        if parsed and parsed.get("enabled") and parsed.get("key") in updates:
            k = str(parsed["key"])
            seen.add(k)
            next_lines.append(f"{k}={updates[k]}")
        else:
            next_lines.append(raw)
    for k, v in updates.items():
        if k not in seen:
            next_lines.append(f"{k}={v}")
    return ("\n".join(next_lines).rstrip("\n") + "\n") if next_lines else ""


def _upsert_primary_agent_env_py(agent_id: str, updates: Dict[str, str]) -> Optional[Tuple[str, Path]]:
    catalog = env_files.catalog()
    file_ids = _AGENT_ENV_FILE_IDS.get(agent_id, ())
    if not file_ids:
        return None
    fid = file_ids[0]
    entry = catalog.get(fid)
    if not entry:
        return None
    fpath = Path(entry["path"])
    raw_bytes = env_files._read(entry["path"])
    current_text = env_files._decode(raw_bytes) if raw_bytes else ""
    next_text = _build_proposed_env_text(current_text, updates)
    fpath.parent.mkdir(parents=True, exist_ok=True)
    tmp = fpath.with_suffix(f".{os.getpid()}.tmp")
    tmp.write_text(next_text, encoding="utf-8")
    os.replace(tmp, fpath)
    return fid, fpath


async def rotate_everos_auth_and_align(
    config_server_url: str,
    server_url: Optional[str] = None,
    user_id: Optional[str] = None,
    api_token: Optional[str] = None,
    generate_new_token: bool = True,
    align_namespaces: bool = True,
    agents: Optional[List[str]] = None,
    dry_run: bool = False,
    restart_containers: bool = False,
    timeout_ms: int = 2500,
) -> Tuple[bool, int, Dict[str, Any]]:
    raw_base_url = (server_url or "").strip() or config_server_url or _resolve_default_everos_url_py()
    targets = resolve_everos_api_targets(raw_base_url)
    if not targets.get("valid"):
        return False, 400, {"success": False, "error": targets.get("error") or "Invalid target EverOS URL."}

    override_user = user_id.strip() if isinstance(user_id, str) and user_id.strip() else ""
    if override_user and not _SAFE_USER_ID_RE.match(override_user):
        return False, 400, {"success": False, "error": "Invalid EVEROS_USER_ID format."}

    supplied_token = api_token.strip() if isinstance(api_token, str) else ""
    should_rotate = bool(supplied_token) or bool(generate_new_token)
    next_raw_token = supplied_token or (f"evk_{secrets.token_hex(18)}" if should_rotate else "")
    next_token_masked = mask_secret_token(next_raw_token) if next_raw_token else None

    valid_agents = set(_EVEROS_AGENT_IDS)
    selected_agents = [a for a in agents if a in valid_agents] if agents else list(_EVEROS_AGENT_IDS)
    if not selected_agents:
        return False, 400, {"success": False, "error": "Select at least one valid agent."}

    catalog = env_files.catalog()
    updated_agents: List[str] = []
    diffs: List[Dict[str, Any]] = []
    restarted_containers: List[Dict[str, Any]] = []

    for agent_id in selected_agents:
        file_ids = _AGENT_ENV_FILE_IDS.get(agent_id, ())
        primary_fid = file_ids[0] if file_ids else ""
        entry = catalog.get(primary_fid) if primary_fid else None
        if not entry:
            continue
        raw_bytes = env_files._read(entry["path"])
        current_text = env_files._decode(raw_bytes) if raw_bytes else ""
        vars_map, _ = _read_agent_env_vars_map(agent_id)
        target_user_id = (
            _resolve_everos_user_id_py(agent_id)
            if align_namespaces
            else (override_user or vars_map.get("EVEROS_USER_ID") or _resolve_everos_user_id_py(agent_id))
        )
        updates: Dict[str, str] = {
            "EVEROS_BASE_URL": str(targets["baseUrl"]),
            "EVEROS_USER_ID": target_user_id,
        }
        if not vars_map.get("EVEROS_MCP_TRANSPORT"):
            updates["EVEROS_MCP_TRANSPORT"] = "stdio"
        if should_rotate and next_raw_token:
            updates["EVEROS_API_KEY"] = next_raw_token

        proposed_text = _build_proposed_env_text(current_text, updates)
        diff = _compute_masked_env_diff(current_text, proposed_text, 120)
        diffs.append({
            "agentId": agent_id,
            "fileId": primary_fid,
            "filePath": str(entry["path"]),
            **diff,
        })
        if not dry_run:
            _upsert_primary_agent_env_py(agent_id, updates)
            updated_agents.append(agent_id)
        elif diff["hasChanges"]:
            updated_agents.append(agent_id)

    if not dry_run and should_rotate and next_raw_token:
        os.environ["EVEROS_API_KEY"] = next_raw_token

    if restart_containers:
        socket_path = resolve_docker_socket_path()
        docker_available = bool(
            (socket_path and os.path.exists(socket_path))
            or os.environ.get("DOCKER_HOST", "").strip().startswith("tcp://")
        )
        docker_env = get_docker_env()
        for agent_id in selected_agents:
            cand = _CONTAINER_CANDIDATE_MAP.get(agent_id, (agent_id,))[0]
            if dry_run:
                restarted_containers.append({
                    "agentId": agent_id,
                    "containerName": cand,
                    "status": "skipped",
                    "detail": f'Dry-run: would restart "{cand}" if running',
                })
                continue
            if not docker_available or not _SAFE_CONTAINER_REF_RE.match(cand):
                restarted_containers.append({
                    "agentId": agent_id,
                    "containerName": cand,
                    "status": "skipped",
                    "detail": "Docker socket unattached; container restart skipped",
                })
                continue
            proc = subprocess.run(["docker", "restart", cand], shell=False, capture_output=True, text=True, timeout=15, env=docker_env, check=False)
            if proc.returncode == 0:
                restarted_containers.append({"agentId": agent_id, "containerName": cand, "status": "restarted", "detail": f'Restarted container "{cand}"'})
            else:
                restarted_containers.append({"agentId": agent_id, "containerName": cand, "status": "error", "detail": (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip()[:180]})

    verification = await verify_everos_auth_and_tokens(
        str(targets["baseUrl"]),
        override_server_url=str(targets["baseUrl"]),
        override_user_id=override_user or None,
        timeout_ms=timeout_ms,
    )
    msg = (
        f"Dry-run complete: {len([d for d in diffs if d['hasChanges']])} agent environment file(s) would be updated for {targets['baseUrl']}."
        if dry_run
        else f"Rotated & aligned EverOS auth across {len(updated_agents)} agent(s)."
    )
    return True, 200, {
        "success": True,
        "dryRun": dry_run,
        "targetBaseUrl": targets["baseUrl"],
        "tokenRotated": bool(should_rotate and next_raw_token),
        "tokenMasked": next_token_masked,
        "updatedAgents": updated_agents,
        "diffs": diffs,
        "restartedContainers": restarted_containers,
        "verification": verification,
        "message": msg,
    }


def heal_everos_stdio_streams(
    agent_id: str,
    dry_run: bool,
    config_server_url: str,
    agent_states: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    socket_path = resolve_docker_socket_path()
    docker_available = bool(
        (socket_path and os.path.exists(socket_path))
        or os.environ.get("DOCKER_HOST", "").strip().startswith("tcp://")
    )
    docker_env = get_docker_env()
    target_ids = list(_EVEROS_AGENT_IDS) if (not agent_id or agent_id == "all") else [agent_id]
    pre_snap = inspect_everos_stdio_and_streams(config_server_url, agent_states=agent_states)
    actions: List[Dict[str, Any]] = []

    for aid in target_ids:
        entry = next((c for c in pre_snap["containers"] if c["agentId"] == aid), None)
        container_name = (entry.get("containerName") if entry else None) or _CONTAINER_CANDIDATE_MAP.get(aid, (aid,))[0]
        env_aligned = False
        if not dry_run:
            res = _upsert_primary_agent_env_py(aid, {
                "EVEROS_MCP_TRANSPORT": "stdio",
                "EVEROS_BASE_URL": str((entry or {}).get("everosBaseUrl") or config_server_url or _resolve_default_everos_url_py()),
                "EVEROS_USER_ID": str((entry or {}).get("everosUserId") or _resolve_everos_user_id_py(aid)),
            })
            env_aligned = res is not None
        if dry_run:
            actions.append({
                "agentId": aid,
                "containerName": container_name,
                "envAligned": False,
                "restartStatus": "simulated",
                "detail": (
                    f'Dry-run: would align EVEROS_MCP_TRANSPORT=stdio and restart "{container_name}"'
                    if docker_available
                    else "Dry-run: would align EVEROS_MCP_TRANSPORT=stdio (Docker socket unavailable)"
                ),
            })
            continue
        if not docker_available or not _SAFE_CONTAINER_REF_RE.match(container_name):
            actions.append({
                "agentId": aid,
                "containerName": container_name,
                "envAligned": env_aligned,
                "restartStatus": "skipped",
                "detail": "Aligned stdio env config; skipped container restart because Docker socket is unattached",
            })
            continue
        proc = subprocess.run(["docker", "restart", container_name], shell=False, capture_output=True, text=True, timeout=15, env=docker_env, check=False)
        if proc.returncode == 0:
            actions.append({"agentId": aid, "containerName": container_name, "envAligned": env_aligned, "restartStatus": "restarted", "detail": f'Aligned stdio env and restarted "{container_name}"'})
        else:
            actions.append({"agentId": aid, "containerName": container_name, "envAligned": env_aligned, "restartStatus": "error", "detail": (proc.stderr or proc.stdout or f"exit {proc.returncode}").strip()[:180]})

    snapshot = inspect_everos_stdio_and_streams(config_server_url, agent_states=agent_states)
    restarted_count = sum(1 for a in actions if a["restartStatus"] == "restarted")
    msg = (
        f"Dry-run evaluated {len(actions)} agent container(s) for stdio pipe repair."
        if dry_run
        else (f"Aligned stdio env across {len(actions)} agent(s) and restarted {restarted_count} container(s)." if restarted_count else f"Aligned stdio env across {len(actions)} agent(s); no live Docker restarts executed.")
    )
    return {
        "success": True,
        "dryRun": dry_run,
        "dockerChannelAvailable": docker_available,
        "actions": actions,
        "snapshot": snapshot,
        "message": msg,
    }

