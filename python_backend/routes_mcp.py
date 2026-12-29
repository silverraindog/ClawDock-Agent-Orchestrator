"""Modular FastAPI router exposing MCP catalog, remote discovery, and validated container runner."""

from __future__ import annotations

import datetime
import json
import os
import re
import subprocess
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple

import httpx
from fastapi import APIRouter, Request
from starlette.responses import JSONResponse

try:
    from .config_preflight import is_supported_agent_id
    from .docker_manager import get_docker_env
except ImportError:
    from config_preflight import is_supported_agent_id
    from docker_manager import get_docker_env

router = APIRouter(tags=["mcp"])

_OPENCLAW_VPS_SKILLS_URL = "https://openclawvps.io/skills"
_OPENCLAW_VPS_MCP_URL = "https://openclawvps.io/skills/mcp"

_SAFE_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")
_SAFE_IMAGE_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{1,255}$")
_SAFE_ENV_KEY_RE = re.compile(r"^[A-Za-z_][A-Za-z0-9_]{0,127}$")
_SHELL_META_RE = re.compile(r"[;&|`$><\r\n\0]")
_UNSAFE_KEYS = {"__proto__", "constructor", "prototype"}
_MAX_ENV_ENTRIES = 64
_MAX_ENV_VALUE_LEN = 4096
_MAX_ARGS = 64
_MAX_ARG_LEN = 1024

_ALLOWLISTED_REMOTE_SOURCES = (
    ("mcpservers.org", "https://mcpservers.org/remote-mcp-servers"),
    ("pulsemcp.com", "https://www.pulsemcp.com/servers?other%5B%5D=remote"),
)

_OPENCLAW_MCP_SERVERS: List[Dict[str, Any]] = [
    {
        "id": "mcp-openclaw-vps-hub",
        "name": "OpenClaw VPS Remote MCP Hub",
        "description": "Remote MCP registry server connected to https://openclawvps.io/skills/mcp.",
        "transport": "sse",
        "command": "openclaw-mcp-client",
        "args": ["--registry", _OPENCLAW_VPS_MCP_URL, "--agent", "openclaw"],
        "env": {
            "OPENCLAW_VPS_SKILLS_URL": _OPENCLAW_VPS_SKILLS_URL,
            "OPENCLAW_VPS_MCP_URL": _OPENCLAW_VPS_MCP_URL,
        },
        "url": f"{_OPENCLAW_VPS_MCP_URL}/sse",
        "enabled": True,
        "category": "OpenClaw VPS",
        "status": "connected",
        "toolsProvided": [
            "openclaw_vps_fetch_skills",
            "openclaw_vps_deploy_webhook",
            "openclaw_vps_gateway_route",
            "openclaw_vps_sync_mcp",
        ],
    }
]

_OFFICIAL_MCP_SERVERS: List[Dict[str, Any]] = [
    {"id": "filesystem", "name": "Filesystem", "description": "Secure file operations with configurable access controls.", "category": "Developer Tools", "transport": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-filesystem", "/workspace"], "official": True},
    {"id": "git", "name": "Git", "description": "Tools to read, search, and manipulate Git repositories.", "category": "Developer Tools", "transport": "stdio", "command": "uvx", "args": ["mcp-server-git"], "official": True},
    {"id": "github", "name": "GitHub", "description": "Repository management, file operations, and GitHub API integration.", "category": "Developer Tools", "transport": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-github"], "official": True},
    {"id": "fetch", "name": "Fetch", "description": "Web content fetching and conversion optimized for LLM usage.", "category": "Web & Search", "transport": "stdio", "command": "uvx", "args": ["mcp-server-fetch"], "official": True},
    {"id": "memory", "name": "Memory", "description": "Knowledge graph-based persistent memory system.", "category": "Knowledge & Memory", "transport": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-memory"], "official": True},
    {"id": "postgres", "name": "PostgreSQL", "description": "Read-only database access with schema inspection.", "category": "Databases", "transport": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-postgres"], "official": True},
    {"id": "sqlite", "name": "SQLite", "description": "Database interaction and business intelligence capabilities.", "category": "Databases", "transport": "stdio", "command": "uvx", "args": ["mcp-server-sqlite"], "official": True},
    {"id": "brave-search", "name": "Brave Search", "description": "Web and local search using Brave Search API.", "category": "Web & Search", "transport": "stdio", "command": "npx", "args": ["-y", "@modelcontextprotocol/server-brave-search"], "official": True},
]

_OFFICIAL_MCP_CATEGORIES = sorted({str(s["category"]) for s in _OFFICIAL_MCP_SERVERS})


def _strip_unsafe_keys(value: Any) -> Any:
    if isinstance(value, list):
        return [_strip_unsafe_keys(item) for item in value]
    if isinstance(value, dict):
        return {
            str(k): _strip_unsafe_keys(v)
            for k, v in value.items()
            if str(k) not in _UNSAFE_KEYS
        }
    return value


def validate_mcp_run_payload(
    body: Any,
    now_ms: Optional[int] = None,
) -> Tuple[bool, Optional[str], Optional[List[str]], Optional[str]]:
    """Validate /api/mcp/run payload and build argv list for shell-free Docker execution."""
    if not isinstance(body, dict):
        return False, None, None, "Request body must be a JSON object."

    raw_name = body.get("name").strip() if isinstance(body.get("name"), str) else ""
    raw_image = body.get("image").strip() if isinstance(body.get("image"), str) else ""

    if not raw_name or not _SAFE_NAME_RE.match(raw_name):
        return False, None, None, "Invalid server name. Use 1-64 alphanumeric characters, dots, dashes, or underscores."
    if not raw_image or not _SAFE_IMAGE_RE.match(raw_image) or ".." in raw_image or raw_image.startswith("-"):
        return False, None, None, "Invalid Docker image reference."

    env_flags: List[str] = []
    raw_env = body.get("env")
    if raw_env is not None:
        if not isinstance(raw_env, dict):
            return False, None, None, "Environment variables must be a key-value object."
        if len(raw_env) > _MAX_ENV_ENTRIES:
            return False, None, None, f"At most {_MAX_ENV_ENTRIES} environment variables are allowed."
        for key, val in raw_env.items():
            key_str = str(key)
            if key_str in _UNSAFE_KEYS or not _SAFE_ENV_KEY_RE.match(key_str):
                return False, None, None, f"Invalid environment variable name: {key_str}"
            if not isinstance(val, (str, int, float, bool)):
                return False, None, None, f"Environment variable {key_str} must be a primitive value."
            val_str = str(val)
            if len(val_str) > _MAX_ENV_VALUE_LEN or any(ch in val_str for ch in ("\r", "\n", "\0")):
                return False, None, None, f"Invalid value for environment variable {key_str}."
            env_flags.extend(["-e", f"{key_str}={val_str}"])

    parsed_args: List[str] = []
    raw_args = body.get("args")
    if raw_args is not None and raw_args != "":
        if isinstance(raw_args, list):
            if len(raw_args) > _MAX_ARGS:
                return False, None, None, f"At most {_MAX_ARGS} command arguments are allowed."
            for item in raw_args:
                if not isinstance(item, str) or len(item) > _MAX_ARG_LEN or any(ch in item for ch in ("\r", "\n", "\0")):
                    return False, None, None, "Invalid command argument entry."
                parsed_args.append(item)
        elif isinstance(raw_args, str):
            if _SHELL_META_RE.search(raw_args):
                return False, None, None, "Command arguments contain unsupported control characters."
            tokens = [t for t in raw_args.strip().split() if t]
            if len(tokens) > _MAX_ARGS or any(len(t) > _MAX_ARG_LEN for t in tokens):
                return False, None, None, "Command arguments exceed allowed count or length."
            parsed_args.extend(tokens)
        else:
            return False, None, None, "Command arguments must be a string or array of strings."

    slug = re.sub(r"-+", "-", re.sub(r"[^a-z0-9]", "-", raw_name.lower())).strip("-")[:40] or "server"
    stamp = int(time.time() * 1000) if now_ms is None else int(now_ms)
    container_name = f"mcp-{slug}-{stamp}"
    docker_args = [
        "run",
        "-d",
        "--name",
        container_name,
        "--network",
        "clawdock_default",
        *env_flags,
        raw_image,
        *parsed_args,
    ]
    return True, container_name, docker_args, None


def _load_persistence(request: Request) -> Dict[str, Any]:
    reader = getattr(request.app.state, "read_persistence", None)
    if callable(reader):
        data = reader()
        return data if isinstance(data, dict) else {}
    target = Path(os.environ.get("CONFIG_STORE_DIR", "/tmp/clawdock_configs")).resolve() / "clawdock_persistence.json"
    if target.is_file():
        try:
            loaded = json.loads(target.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                return loaded
        except Exception:
            pass
    return {}


def _save_persistence(request: Request, data: Dict[str, Any], context_label: str) -> None:
    writer = getattr(request.app.state, "write_persistence", None)
    if callable(writer):
        writer(data, context_label)
        return
    base = Path(os.environ.get("CONFIG_STORE_DIR", "/tmp/clawdock_configs")).resolve()
    base.mkdir(parents=True, exist_ok=True)
    (base / "clawdock_persistence.json").write_text(json.dumps(data, indent=2), encoding="utf-8")


@router.api_route("/api/openclaw/mcp", methods=["GET", "POST"])
@router.api_route("/api/agents/openclaw/mcp", methods=["GET", "POST"])
def get_openclaw_mcp() -> Dict[str, Any]:
    return {
        "success": True,
        "agentId": "openclaw",
        "mcpSourceUrl": _OPENCLAW_VPS_MCP_URL,
        "mcpServers": _OPENCLAW_MCP_SERVERS,
    }


@router.api_route("/api/mcp/official-catalog", methods=["GET", "POST"])
@router.api_route("/api/mcp/catalog", methods=["GET", "POST"])
@router.api_route("/api/mcp/servers", methods=["GET", "POST"])
@router.api_route("/api/mcp/official", methods=["GET", "POST"])
def get_official_mcp_catalog() -> Dict[str, Any]:
    return {
        "success": True,
        "source": "https://mcpservers.org/official",
        "officialRegistryUrl": "https://mcpservers.org/official",
        "totalServers": len(_OFFICIAL_MCP_SERVERS),
        "categories": _OFFICIAL_MCP_CATEGORIES,
        "servers": _OFFICIAL_MCP_SERVERS,
        "fetchedAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }


@router.get("/api/mcp/remote-sources")
async def get_remote_mcp_sources() -> Dict[str, Any]:
    results: List[Dict[str, Any]] = []
    async with httpx.AsyncClient(timeout=8.0) as client:
        for name, url in _ALLOWLISTED_REMOTE_SOURCES:
            try:
                resp = await client.get(url)
                if resp.status_code >= 400:
                    raise RuntimeError(f"Failed to fetch {name} (HTTP {resp.status_code})")
                data = resp.json()
                servers = data.get("servers") if isinstance(data, dict) and isinstance(data.get("servers"), list) else []
                results.append({"source": name, "servers": servers})
            except Exception as exc:
                results.append({"source": name, "error": str(exc), "servers": []})
    return {"success": True, "sources": results}


@router.post("/api/mcp/run")
async def run_mcp_container(request: Request) -> Any:
    try:
        body = await request.json()
    except Exception:
        body = {}

    ok, container_name, docker_args, error = validate_mcp_run_payload(body)
    if not ok or not container_name or not docker_args:
        return JSONResponse(status_code=400, content={"success": False, "error": error or "Invalid request"})

    try:
        proc = subprocess.run(
            ["docker", *docker_args],
            shell=False,
            capture_output=True,
            text=True,
            timeout=15,
            env=get_docker_env(),
            check=False,
        )
        if proc.returncode != 0:
            err_msg = (proc.stderr or proc.stdout or f"docker exited with code {proc.returncode}").strip()
            return JSONResponse(status_code=500, content={"success": False, "error": err_msg})
        return {"success": True, "containerName": container_name, "status": "running"}
    except Exception as exc:
        return JSONResponse(status_code=500, content={"success": False, "error": str(exc)})


_BLOCKED_METADATA_HOSTS = {
    "169.254.169.254",
    "metadata.google.internal",
    "metadata.goog",
}


def _is_blocked_mcp_probe_host(hostname: str) -> bool:
    lower = (hostname or "").lower().strip("[]")
    return (
        not lower
        or lower in _BLOCKED_METADATA_HOSTS
        or lower.startswith("169.254.")
        or lower.startswith("fe80:")
        or lower.startswith("::ffff:169.254.")
    )


def _build_mcp_probe_candidates(raw_url: str) -> List[str]:
    from urllib.parse import urlsplit

    parsed = urlsplit(raw_url.strip())
    origin = f"{parsed.scheme}://{parsed.netloc}"
    trimmed_path = (parsed.path or "").rstrip("/")
    raw_candidates: List[str] = [f"{origin}{trimmed_path}"]
    if trimmed_path.endswith("/mcp"):
        raw_candidates.append(f"{origin}{trimmed_path[:-4]}/sse")
    elif trimmed_path.endswith("/sse"):
        raw_candidates.append(f"{origin}{trimmed_path[:-4]}/mcp")
    else:
        raw_candidates.append(f"{origin}{trimmed_path}/mcp")
        raw_candidates.append(f"{origin}{trimmed_path}/sse")
    seen = set()
    out: List[str] = []
    for candidate in raw_candidates:
        if candidate not in seen:
            seen.add(candidate)
            out.append(candidate)
    return out


_DEFAULT_EVEROS_MCP_URL = "http://everos-mcp:8765/mcp"
_SUPPORTED_EVEROS_AGENTS = ("hermes-agent", "zeroclaw", "openclaw", "picoclaw")


def _validate_mcp_probe_url(raw_url: str) -> Tuple[bool, Optional[str]]:
    from urllib.parse import urlsplit

    trimmed = (raw_url or "").strip()
    if not trimmed:
        return False, "Missing MCP endpoint url."
    parsed = urlsplit(trimmed)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        return False, "Invalid MCP endpoint URL."
    if parsed.username or parsed.password or _is_blocked_mcp_probe_host(parsed.hostname or ""):
        return False, "Blocked host or embedded credentials in MCP endpoint URL."
    return True, None


def _parse_json_rpc_payload(text: str) -> Optional[Dict[str, Any]]:
    trimmed = (text or "").strip()
    if not trimmed:
        return None
    if trimmed.startswith("{") or trimmed.startswith("["):
        try:
            parsed = json.loads(trimmed)
            if isinstance(parsed, dict):
                return parsed
        except Exception:
            pass
    last_valid: Optional[Dict[str, Any]] = None
    for line in trimmed.splitlines():
        if not line.startswith("data:"):
            continue
        data_str = line[5:].strip()
        if not data_str or data_str == "[DONE]":
            continue
        try:
            parsed = json.loads(data_str)
            if isinstance(parsed, dict):
                if "result" in parsed or "error" in parsed:
                    return parsed
                last_valid = parsed
        except Exception:
            continue
    return last_valid


def _extract_tools_list(payload: Optional[Dict[str, Any]]) -> List[Dict[str, Any]]:
    if not isinstance(payload, dict):
        return []
    result = payload.get("result")
    raw_tools = result.get("tools") if isinstance(result, dict) else None
    if not isinstance(raw_tools, list):
        return []
    out: List[Dict[str, Any]] = []
    for entry in raw_tools:
        if not isinstance(entry, dict):
            continue
        name = entry.get("name").strip() if isinstance(entry.get("name"), str) else ""
        if not name:
            continue
        desc = entry.get("description").strip() if isinstance(entry.get("description"), str) else ""
        item: Dict[str, Any] = {"name": name[:128], "description": desc[:280]}
        raw_schema = entry.get("inputSchema")
        if isinstance(raw_schema, dict):
            cleaned_schema = _strip_unsafe_keys(raw_schema)
            try:
                if len(json.dumps(cleaned_schema)) <= 32768:
                    item["inputSchema"] = cleaned_schema
            except Exception:
                pass
        out.append(item)
        if len(out) >= 100:
            break
    return out


async def _fetch_mcp_tools_list(
    client: httpx.AsyncClient,
    endpoint_url: str,
    session_id: Optional[str],
) -> Tuple[List[Dict[str, str]], Optional[str]]:
    headers = {"Accept": "application/json, text/event-stream"}
    if session_id:
        headers["Mcp-Session-Id"] = session_id
    try:
        try:
            await client.post(
                endpoint_url,
                json={"jsonrpc": "2.0", "method": "notifications/initialized"},
                headers=headers,
            )
        except Exception:
            pass
        resp = await client.post(
            endpoint_url,
            json={"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}},
            headers=headers,
        )
        if not (200 <= resp.status_code < 300):
            return [], f"tools/list returned HTTP {resp.status_code}"
        parsed = _parse_json_rpc_payload(resp.text[:131072])
        if not parsed:
            return [], "tools/list returned an unreadable payload."
        if isinstance(parsed.get("error"), dict):
            return [], str(parsed["error"].get("message") or "tools/list returned an RPC error.")
        return _extract_tools_list(parsed), None
    except Exception as exc:
        msg = str(exc).strip() or exc.__class__.__name__
        return [], msg[:160]


async def _probe_mcp_http_endpoint(raw_url: str) -> Dict[str, Any]:
    started_at = time.monotonic()
    candidates = _build_mcp_probe_candidates(raw_url)
    last_status: Optional[int] = None
    last_url = candidates[0] if candidates else raw_url
    last_error = ""

    init_payload = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": {"name": "clawdock-probe", "version": "1.0.0"},
        },
    }

    async with httpx.AsyncClient(timeout=3.0, follow_redirects=False) as client:
        for candidate in candidates:
            last_url = candidate
            is_sse = candidate.endswith("/sse")
            try:
                if is_sse:
                    async with client.stream("GET", candidate, headers={"Accept": "text/event-stream"}) as resp:
                        status = resp.status_code
                        body_text = ""
                        session_id = None
                else:
                    resp = await client.post(
                        candidate,
                        json=init_payload,
                        headers={"Accept": "application/json, text/event-stream"},
                    )
                    status = resp.status_code
                    body_text = resp.text[:131072] if 200 <= status < 300 else ""
                    session_id = resp.headers.get("mcp-session-id")
                latency_ms = max(1, int((time.monotonic() - started_at) * 1000))
                last_status = status
                if 200 <= status < 300:
                    protocol_version: Optional[str] = None
                    server_info: Optional[Dict[str, Optional[str]]] = None
                    tools: List[Dict[str, str]] = []
                    tools_error: Optional[str] = None
                    if is_sse:
                        tools_error = "SSE endpoint reachable; switch to /mcp (Streamable HTTP) to list tools inline."
                    else:
                        parsed = _parse_json_rpc_payload(body_text)
                        result = parsed.get("result") if isinstance(parsed, dict) and isinstance(parsed.get("result"), dict) else None
                        if result and isinstance(result.get("protocolVersion"), str):
                            protocol_version = result["protocolVersion"]
                        raw_info = result.get("serverInfo") if result else None
                        if isinstance(raw_info, dict) and isinstance(raw_info.get("name"), str):
                            server_info = {
                                "name": raw_info["name"][:128],
                                "version": raw_info["version"][:64] if isinstance(raw_info.get("version"), str) else None,
                            }
                        tools, tools_error = await _fetch_mcp_tools_list(client, candidate, session_id)
                    tools_suffix = f", {len(tools)} tools" if tools else ""
                    return {
                        "reachable": True,
                        "httpStatus": status,
                        "latencyMs": latency_ms,
                        "probedUrl": candidate,
                        "transportDetected": "sse" if is_sse else "http",
                        "message": f"MCP endpoint responded HTTP {status} ({latency_ms}ms{tools_suffix}) at {candidate}.",
                        "protocolVersion": protocol_version,
                        "serverInfo": server_info,
                        "tools": tools,
                        "toolsError": tools_error,
                    }
                if status in (400, 405, 406):
                    return {
                        "reachable": True,
                        "httpStatus": status,
                        "latencyMs": latency_ms,
                        "probedUrl": candidate,
                        "transportDetected": "sse" if is_sse else "http",
                        "message": f"MCP endpoint listening (HTTP {status}, {latency_ms}ms) at {candidate}.",
                        "protocolVersion": None,
                        "serverInfo": None,
                        "tools": [],
                        "toolsError": f"Endpoint returned HTTP {status} to initialize; tools/list skipped.",
                    }
                if status in (401, 403):
                    return {
                        "reachable": True,
                        "httpStatus": status,
                        "latencyMs": latency_ms,
                        "probedUrl": candidate,
                        "transportDetected": "sse" if is_sse else "http",
                        "message": f"MCP endpoint requires auth (HTTP {status}) at {candidate}.",
                        "protocolVersion": None,
                        "serverInfo": None,
                        "tools": [],
                        "toolsError": "Authentication required to inspect tools/list.",
                    }
                if status != 404:
                    last_error = f"HTTP {status} at {candidate}"
            except Exception as exc:
                msg = str(exc).strip() or exc.__class__.__name__
                last_error = msg[:160]
                lower = msg.lower()
                if any(tok in lower for tok in ("name or service not known", "connection refused", "getaddrinfo failed", "enotfound")):
                    break

    latency_ms = max(1, int((time.monotonic() - started_at) * 1000))
    return {
        "reachable": False,
        "httpStatus": last_status,
        "latencyMs": latency_ms,
        "probedUrl": last_url,
        "transportDetected": None,
        "message": (
            f"MCP endpoint unreachable at {last_url}: {last_error}. Start everos-mcp on port 8765 pointing EVEROS_BASE_URL=http://everos:8888."
            if last_error
            else f"No MCP endpoint found (HTTP {last_status if last_status is not None else 'none'}) at {last_url}."
        ),
        "protocolVersion": None,
        "serverInfo": None,
        "tools": [],
        "toolsError": None,
    }


def _build_everos_mcp_entry(url: str) -> Dict[str, Any]:
    is_sse = url.rstrip("/").endswith("/sse")
    return {
        "id": "mcp-everos",
        "name": "everos",
        "description": "Shared EverOS persistent memory & hybrid mRAG tools over HTTP/SSE.",
        "transport": "sse" if is_sse else "http",
        "url": url,
        "enabled": True,
        "category": "Memory & Knowledge",
    }


_EVEROS_USER_ID_BY_AGENT: Dict[str, str] = {
    "hermes-agent": "hermes",
    "hermes": "hermes",
    "zeroclaw": "zeroclaw",
    "openclaw": "openclaw",
    "picoclaw": "picoclaw",
}


def _build_everos_stdio_mcp_entry(
    command: str = "everos-mcp",
    args: Optional[List[str]] = None,
    agent_id: Optional[str] = None,
) -> Dict[str, Any]:
    base_url = (
        os.environ.get("EVEROS_BASE_URL")
        or os.environ.get("EVEROS_URL")
        or os.environ.get("EVEROS_ENDPOINT")
        or "http://everos:8888"
    ).strip() or "http://everos:8888"
    user_id = _EVEROS_USER_ID_BY_AGENT.get(str(agent_id or "").strip().lower(), "")
    env_map: Dict[str, str] = {
        "EVEROS_BASE_URL": base_url,
        "EVEROS_MCP_TRANSPORT": "stdio",
    }
    if user_id:
        env_map["EVEROS_USER_ID"] = user_id
    return {
        "id": "mcp-everos",
        "name": "everos",
        "description": "Shared EverOS persistent memory & hybrid mRAG tools via in-container stdio everos-mcp.",
        "transport": "stdio",
        "command": command,
        "args": list(args or []),
        "env": env_map,
        "enabled": True,
        "category": "Memory & Knowledge",
    }


def _upsert_everos_mcp_server(items: List[Any], entry: Dict[str, Any]) -> List[Any]:
    filtered = [
        item
        for item in items
        if not (
            isinstance(item, dict)
            and (
                item.get("id") == "mcp-everos"
                or item.get("name") in ("everos", "everos-mcp")
            )
        )
    ]
    filtered.append(entry)
    return filtered


def validate_mcp_stdio_probe_payload(
    body: Any,
) -> Tuple[bool, Optional[str], str, List[str], int, Optional[str]]:
    if not isinstance(body, dict):
        return False, None, "everos-mcp", [], 4000, "Request body must be a JSON object."

    raw_agent = body.get("agentId")
    agent_id = raw_agent.strip() if isinstance(raw_agent, str) and raw_agent.strip() else "all"
    if agent_id != "all" and not is_supported_agent_id(agent_id):
        return False, None, "everos-mcp", [], 4000, "Unsupported agentId. Use one of the 4 agents or 'all'."

    raw_cmd = body.get("command")
    command = raw_cmd.strip() if isinstance(raw_cmd, str) and raw_cmd.strip() else "everos-mcp"
    if not re.match(r"^[a-zA-Z0-9._:/-]+$", command) or ".." in command or command.startswith("-"):
        return False, None, command, [], 4000, "Invalid stdio command."

    raw_args = body.get("args")
    args: List[str] = []
    if raw_args is not None:
        if not isinstance(raw_args, list) or len(raw_args) > _MAX_ARGS:
            return False, None, command, [], 4000, "args must be an array of strings."
        for item in raw_args:
            if (
                not isinstance(item, str)
                or len(item) > _MAX_ARG_LEN
                or _SHELL_META_RE.search(item)
            ):
                return False, None, command, [], 4000, "Invalid stdio argument."
            args.append(item)

    raw_timeout = body.get("timeoutMs", 4000)
    try:
        timeout_ms = int(raw_timeout)
    except Exception:
        timeout_ms = 4000
    timeout_ms = max(1000, min(10000, timeout_ms))
    return True, agent_id, command, args, timeout_ms, None


_STDIO_CANDIDATES: Dict[str, Tuple[str, ...]] = {
    "hermes-agent": ("hermes-agent-core", "hermes-agent"),
    "zeroclaw": ("zeroclaw-daemon", "zeroclaw"),
    "openclaw": ("openclaw-gateway", "openclaw-hub", "openclaw"),
    "picoclaw": ("picoclaw-launcher", "picoclaw-edge", "picoclaw"),
}


def probe_mcp_stdio_in_container(
    agent_id: str,
    command: str = "everos-mcp",
    args: Optional[List[str]] = None,
    timeout_ms: int = 4000,
) -> Dict[str, Any]:
    try:
        from .config_diff import build_stdio_mcp_probe_stdin, parse_stdio_mcp_probe_output
        from .docker_manager import resolve_docker_socket_path
    except ImportError:
        from config_diff import build_stdio_mcp_probe_stdin, parse_stdio_mcp_probe_output
        from docker_manager import resolve_docker_socket_path

    started_at = time.monotonic()
    socket_path = resolve_docker_socket_path()
    has_socket = os.path.exists(socket_path) or os.environ.get("DOCKER_HOST", "").startswith("tcp://")
    if not has_socket:
        return {
            "agentId": agent_id,
            "containerName": None,
            "containerRunning": False,
            "reachable": False,
            "latencyMs": 1,
            "protocolVersion": None,
            "serverInfo": None,
            "tools": [],
            "toolsError": None,
            "message": f"Docker control channel unavailable at {socket_path}; cannot exec '{command}' inside {agent_id}.",
            "error": "Docker daemon unreachable",
        }

    env = get_docker_env()
    target_container: Optional[str] = None
    container_running = False
    for c_name in _STDIO_CANDIDATES.get(agent_id, (agent_id,)):
        if not re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$", c_name):
            continue
        try:
            insp = subprocess.run(
                ["docker", "inspect", "-f", "{{.State.Running}},{{.Name}}", c_name],
                shell=False,
                capture_output=True,
                text=True,
                timeout=1.5,
                env=env,
                check=False,
            )
            if insp.returncode == 0 and insp.stdout.strip():
                running_flag, raw_name = insp.stdout.strip().split(",", 1)
                resolved_name = raw_name.strip().lstrip("/") or c_name
                target_container = resolved_name
                container_running = running_flag.strip().lower() == "true"
                if container_running:
                    break
        except Exception:
            continue

    if not target_container or not container_running:
        return {
            "agentId": agent_id,
            "containerName": target_container,
            "containerRunning": False,
            "reachable": False,
            "latencyMs": max(1, int((time.monotonic() - started_at) * 1000)),
            "protocolVersion": None,
            "serverInfo": None,
            "tools": [],
            "toolsError": None,
            "message": f"Container for '{agent_id}' is not running; start it before probing '{command}' over stdio.",
            "error": "Container offline",
        }

    stdin_payload = build_stdio_mcp_probe_stdin()
    timeout_sec = max(1.0, min(10.0, timeout_ms / 1000.0))
    try:
        proc = subprocess.run(
            ["docker", "exec", "-i", target_container, command, *(args or [])],
            shell=False,
            input=stdin_payload,
            capture_output=True,
            text=True,
            timeout=timeout_sec,
            env=env,
            check=False,
        )
        latency_ms = max(1, int((time.monotonic() - started_at) * 1000))
        parsed = parse_stdio_mcp_probe_output(proc.stdout or "")
        if parsed["reachable"]:
            tools_count = len(parsed["tools"])
            suffix = f", {tools_count} tools" if tools_count else ""
            return {
                "agentId": agent_id,
                "containerName": target_container,
                "containerRunning": True,
                "reachable": True,
                "latencyMs": latency_ms,
                "protocolVersion": parsed["protocolVersion"],
                "serverInfo": parsed["serverInfo"],
                "tools": parsed["tools"],
                "toolsError": parsed["toolsError"],
                "message": f"Stdio handshake succeeded inside {target_container} ({latency_ms}ms{suffix}).",
                "error": None,
            }
        err_text = (proc.stderr or proc.stdout or f"Process exited with code {proc.returncode}").strip()[:240]
        return {
            "agentId": agent_id,
            "containerName": target_container,
            "containerRunning": True,
            "reachable": False,
            "latencyMs": latency_ms,
            "protocolVersion": parsed["protocolVersion"],
            "serverInfo": parsed["serverInfo"],
            "tools": parsed["tools"],
            "toolsError": parsed["toolsError"],
            "message": f"Command '{command}' inside {target_container} did not complete MCP initialize handshake.",
            "error": err_text,
        }
    except subprocess.TimeoutExpired:
        latency_ms = max(1, int((time.monotonic() - started_at) * 1000))
        return {
            "agentId": agent_id,
            "containerName": target_container,
            "containerRunning": True,
            "reachable": False,
            "latencyMs": latency_ms,
            "protocolVersion": None,
            "serverInfo": None,
            "tools": [],
            "toolsError": "Stdio probe timed out awaiting JSON-RPC response.",
            "message": f"Timed out running '{command}' inside {target_container} after {timeout_ms}ms.",
            "error": "Timed out",
        }
    except Exception as exc:
        latency_ms = max(1, int((time.monotonic() - started_at) * 1000))
        return {
            "agentId": agent_id,
            "containerName": target_container,
            "containerRunning": True,
            "reachable": False,
            "latencyMs": latency_ms,
            "protocolVersion": None,
            "serverInfo": None,
            "tools": [],
            "toolsError": None,
            "message": f"Failed to probe '{command}' inside {target_container}.",
            "error": str(exc)[:200],
        }


@router.post("/api/mcp/probe")
async def probe_mcp_endpoint(request: Request) -> Any:
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    raw_url = body.get("url").strip() if isinstance(body.get("url"), str) else ""
    ok, error = _validate_mcp_probe_url(raw_url)
    if not ok:
        return JSONResponse(status_code=400, content={"success": False, "reachable": False, "error": error})

    probe = await _probe_mcp_http_endpoint(raw_url)
    return {
        "success": True,
        **probe,
        "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }


@router.post("/api/mcp/probe-stdio")
async def probe_mcp_stdio(request: Request) -> Any:
    try:
        body = await request.json()
    except Exception:
        body = {}
    ok, agent_id, command, args, timeout_ms, error = validate_mcp_stdio_probe_payload(body)
    if not ok or not agent_id:
        return JSONResponse(status_code=400, content={"success": False, "error": error or "Invalid request"})

    targets = list(_SUPPORTED_EVEROS_AGENTS) if agent_id == "all" else [agent_id]
    results = [probe_mcp_stdio_in_container(aid, command, args, timeout_ms) for aid in targets]
    return {
        "success": True,
        "command": command,
        "args": args,
        "anyReachable": any(r.get("reachable") for r in results),
        "results": results,
        "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }


_SAFE_TOOL_NAME_RE = re.compile(r"^[A-Za-z0-9._:/-]{1,128}$")


def validate_mcp_tool_call_payload(body: Any) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    if not isinstance(body, dict):
        return None, "Request body must be a JSON object."

    raw_agent = body.get("agentId")
    agent_id = raw_agent.strip() if isinstance(raw_agent, str) and raw_agent.strip() else "hermes-agent"
    if agent_id != "all" and not is_supported_agent_id(agent_id):
        return None, "Unsupported agentId. Use hermes-agent, zeroclaw, openclaw, picoclaw, or 'all'."

    raw_transport = body.get("transport").strip().lower() if isinstance(body.get("transport"), str) else "stdio"
    transport = "http" if raw_transport in ("http", "sse") else "stdio"

    tool_name = body.get("toolName").strip() if isinstance(body.get("toolName"), str) else ""
    if not _SAFE_TOOL_NAME_RE.match(tool_name) or ".." in tool_name:
        return None, "Invalid or missing toolName."

    raw_args_obj = body.get("arguments") if "arguments" in body and body.get("arguments") is not None else {}
    if not isinstance(raw_args_obj, dict):
        return None, "arguments must be a JSON object."
    tool_args = _strip_unsafe_keys(raw_args_obj)
    try:
        if len(json.dumps(tool_args)) > 64000:
            return None, "Tool arguments payload exceeds 64 KB limit."
    except Exception:
        return None, "Tool arguments must be JSON-serializable."

    command = "everos-mcp"
    args: List[str] = []
    url = ""
    if transport == "stdio":
        raw_cmd = body.get("command")
        command = raw_cmd.strip() if isinstance(raw_cmd, str) and raw_cmd.strip() else "everos-mcp"
        if not re.match(r"^[a-zA-Z0-9._:/-]+$", command) or ".." in command or command.startswith("-"):
            return None, "Invalid stdio command."
        raw_args = body.get("args")
        if raw_args is not None:
            if not isinstance(raw_args, list) or len(raw_args) > _MAX_ARGS:
                return None, "args must be an array of strings."
            for item in raw_args:
                if not isinstance(item, str) or len(item) > _MAX_ARG_LEN or _SHELL_META_RE.search(item):
                    return None, "Invalid stdio argument."
                args.append(item)
    else:
        url = body.get("url").strip() if isinstance(body.get("url"), str) else ""
        ok, err = _validate_mcp_probe_url(url)
        if not ok:
            return None, err

    try:
        timeout_ms = int(body.get("timeoutMs", 6000))
    except Exception:
        timeout_ms = 6000
    timeout_ms = max(1000, min(15000, timeout_ms))

    try:
        request_id = int(body.get("requestId", 2))
    except Exception:
        request_id = 2
    if request_id < 2 or request_id > 999999:
        request_id = 2

    return {
        "agentId": agent_id,
        "transport": transport,
        "command": command,
        "args": args,
        "url": url,
        "toolName": tool_name,
        "arguments": tool_args,
        "timeoutMs": timeout_ms,
        "requestId": request_id,
    }, None


def call_mcp_tool_stdio_in_container(payload: Dict[str, Any]) -> Dict[str, Any]:
    try:
        from .config_diff import build_stdio_mcp_tool_call_stdin, parse_stdio_mcp_tool_call_output
        from .docker_manager import resolve_docker_socket_path
    except ImportError:
        from config_diff import build_stdio_mcp_tool_call_stdin, parse_stdio_mcp_tool_call_output
        from docker_manager import resolve_docker_socket_path

    started_at = time.monotonic()
    agent_id = payload["agentId"]
    command = payload["command"]
    args = payload["args"]
    tool_name = payload["toolName"]
    request_id = payload["requestId"]
    timeout_ms = payload["timeoutMs"]
    stdin_payload, rpc_request = build_stdio_mcp_tool_call_stdin(tool_name, payload["arguments"], request_id)
    socket_path = resolve_docker_socket_path()
    has_socket = os.path.exists(socket_path) or os.environ.get("DOCKER_HOST", "").startswith("tcp://")

    if not has_socket:
        return {
            "success": False,
            "reachable": False,
            "isError": True,
            "transport": "stdio",
            "agentId": agent_id,
            "containerName": None,
            "containerRunning": False,
            "httpStatus": None,
            "latencyMs": 1,
            "protocolVersion": None,
            "serverInfo": None,
            "rpcRequest": rpc_request,
            "rpcResponse": None,
            "rawStdout": "",
            "rawStderr": "",
            "message": f"Docker control channel unavailable at {socket_path}; cannot execute '{tool_name}' inside {agent_id}.",
            "error": "Docker daemon unreachable",
        }

    env = get_docker_env()
    target_container: Optional[str] = None
    container_running = False
    for c_name in _STDIO_CANDIDATES.get(agent_id, (agent_id,)):
        if not re.match(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$", c_name):
            continue
        try:
            insp = subprocess.run(
                ["docker", "inspect", "-f", "{{.State.Running}},{{.Name}}", c_name],
                shell=False,
                capture_output=True,
                text=True,
                timeout=1.5,
                env=env,
                check=False,
            )
            if insp.returncode == 0 and insp.stdout.strip():
                running_flag, raw_name = insp.stdout.strip().split(",", 1)
                target_container = raw_name.strip().lstrip("/") or c_name
                container_running = running_flag.strip().lower() == "true"
                if container_running:
                    break
        except Exception:
            continue

    if not target_container or not container_running:
        return {
            "success": False,
            "reachable": False,
            "isError": True,
            "transport": "stdio",
            "agentId": agent_id,
            "containerName": target_container,
            "containerRunning": False,
            "httpStatus": None,
            "latencyMs": max(1, int((time.monotonic() - started_at) * 1000)),
            "protocolVersion": None,
            "serverInfo": None,
            "rpcRequest": rpc_request,
            "rpcResponse": None,
            "rawStdout": "",
            "rawStderr": "",
            "message": f"Container for '{agent_id}' is not running; start it before calling '{tool_name}' over stdio.",
            "error": "Container offline",
        }

    try:
        proc = subprocess.run(
            ["docker", "exec", "-i", target_container, command, *args],
            shell=False,
            input=stdin_payload,
            capture_output=True,
            text=True,
            timeout=timeout_ms / 1000.0,
            env=env,
            check=False,
        )
        latency_ms = max(1, int((time.monotonic() - started_at) * 1000))
        raw_stdout = (proc.stdout or "")[:65536]
        raw_stderr = (proc.stderr or "")[:4096]
        parsed = parse_stdio_mcp_tool_call_output(raw_stdout, request_id)
        rpc_response = parsed["rpcResponse"]
        has_rpc_error = isinstance(rpc_response, dict) and isinstance(rpc_response.get("error"), dict)
        has_result_error = (
            isinstance(rpc_response, dict)
            and isinstance(rpc_response.get("result"), dict)
            and bool(rpc_response["result"].get("isError"))
        )
        ok_resp = bool(parsed["reachable"] and rpc_response is not None)
        return {
            "success": ok_resp,
            "reachable": parsed["reachable"],
            "isError": (not ok_resp) or has_rpc_error or has_result_error,
            "transport": "stdio",
            "agentId": agent_id,
            "containerName": target_container,
            "containerRunning": True,
            "httpStatus": None,
            "latencyMs": latency_ms,
            "protocolVersion": parsed["protocolVersion"],
            "serverInfo": parsed["serverInfo"],
            "rpcRequest": rpc_request,
            "rpcResponse": rpc_response,
            "rawStdout": raw_stdout,
            "rawStderr": raw_stderr,
            "message": (
                f"MCP tool '{tool_name}' returned JSON-RPC error ({latency_ms}ms)."
                if ok_resp and has_rpc_error
                else f"MCP tool '{tool_name}' executed with isError=true ({latency_ms}ms)."
                if ok_resp and has_result_error
                else f"MCP tool '{tool_name}' succeeded inside {target_container} ({latency_ms}ms)."
                if ok_resp
                else f"Handshake succeeded inside {target_container}, but no JSON-RPC response was emitted for '{tool_name}'."
                if parsed["reachable"]
                else f"Command '{command}' inside {target_container} did not complete MCP initialize handshake."
            ),
            "error": (
                str(rpc_response["error"].get("message") or "JSON-RPC error")[:240]
                if ok_resp and has_rpc_error
                else None
                if ok_resp
                else (raw_stderr.strip() or raw_stdout.strip() or f"Process exited with code {proc.returncode}")[:240]
            ),
        }
    except subprocess.TimeoutExpired:
        latency_ms = max(1, int((time.monotonic() - started_at) * 1000))
        return {
            "success": False,
            "reachable": False,
            "isError": True,
            "transport": "stdio",
            "agentId": agent_id,
            "containerName": target_container,
            "containerRunning": True,
            "httpStatus": None,
            "latencyMs": latency_ms,
            "protocolVersion": None,
            "serverInfo": None,
            "rpcRequest": rpc_request,
            "rpcResponse": None,
            "rawStdout": "",
            "rawStderr": "",
            "message": f"Timed out executing '{tool_name}' via '{command}' inside {target_container} after {timeout_ms}ms.",
            "error": "Timed out",
        }
    except Exception as exc:
        latency_ms = max(1, int((time.monotonic() - started_at) * 1000))
        return {
            "success": False,
            "reachable": False,
            "isError": True,
            "transport": "stdio",
            "agentId": agent_id,
            "containerName": target_container,
            "containerRunning": True,
            "httpStatus": None,
            "latencyMs": latency_ms,
            "protocolVersion": None,
            "serverInfo": None,
            "rpcRequest": rpc_request,
            "rpcResponse": None,
            "rawStdout": "",
            "rawStderr": "",
            "message": f"Failed to execute '{tool_name}' inside {target_container}.",
            "error": str(exc)[:200],
        }


async def _call_mcp_tool_http(payload: Dict[str, Any]) -> Dict[str, Any]:
    import httpx

    started_at = time.monotonic()
    url = payload["url"]
    tool_name = payload["toolName"]
    timeout_sec = payload["timeoutMs"] / 1000.0
    rpc_request = {
        "jsonrpc": "2.0",
        "id": payload["requestId"],
        "method": "tools/call",
        "params": {"name": tool_name, "arguments": payload["arguments"]},
    }
    headers = {
        "Content-Type": "application/json",
        "Accept": "application/json, text/event-stream",
    }
    try:
        async with httpx.AsyncClient(timeout=timeout_sec, follow_redirects=False) as client:
            init_resp = await client.post(
                url,
                headers=headers,
                json={
                    "jsonrpc": "2.0",
                    "id": 1,
                    "method": "initialize",
                    "params": {
                        "protocolVersion": "2024-11-05",
                        "capabilities": {},
                        "clientInfo": {"name": "clawdock-tool-inspector", "version": "1.0.0"},
                    },
                },
            )
            init_text = init_resp.text[:16384]
            init_parsed = _parse_json_rpc_payload(init_text)
            if init_resp.status_code >= 400 or not isinstance(init_parsed, dict) or isinstance(init_parsed.get("error"), dict):
                return {
                    "success": False,
                    "reachable": False,
                    "isError": True,
                    "transport": "http",
                    "agentId": payload["agentId"],
                    "containerName": None,
                    "containerRunning": False,
                    "httpStatus": init_resp.status_code,
                    "latencyMs": max(1, int((time.monotonic() - started_at) * 1000)),
                    "protocolVersion": None,
                    "serverInfo": None,
                    "rpcRequest": rpc_request,
                    "rpcResponse": init_parsed,
                    "rawStdout": init_text,
                    "rawStderr": "",
                    "message": f"MCP initialize failed at {url} (HTTP {init_resp.status_code}).",
                    "error": (
                        str(init_parsed["error"].get("message") or "Initialize RPC error")[:240]
                        if isinstance(init_parsed, dict) and isinstance(init_parsed.get("error"), dict)
                        else f"HTTP {init_resp.status_code}"
                    ),
                }

            session_id = init_resp.headers.get("mcp-session-id")
            if session_id:
                headers["mcp-session-id"] = session_id
            result_obj = init_parsed.get("result") if isinstance(init_parsed.get("result"), dict) else {}
            protocol_version = result_obj.get("protocolVersion")[:64] if isinstance(result_obj.get("protocolVersion"), str) else None
            raw_info = result_obj.get("serverInfo")
            server_info = (
                {
                    "name": raw_info["name"][:128],
                    "version": raw_info["version"][:64] if isinstance(raw_info.get("version"), str) else None,
                }
                if isinstance(raw_info, dict) and isinstance(raw_info.get("name"), str)
                else None
            )

            try:
                await client.post(url, headers=headers, json={"jsonrpc": "2.0", "method": "notifications/initialized"})
            except Exception:
                pass

            call_resp = await client.post(url, headers=headers, json=rpc_request)
            call_text = call_resp.text[:65536]
            rpc_response = _parse_json_rpc_payload(call_text)
            latency_ms = max(1, int((time.monotonic() - started_at) * 1000))
            has_rpc_error = isinstance(rpc_response, dict) and isinstance(rpc_response.get("error"), dict)
            has_result_error = (
                isinstance(rpc_response, dict)
                and isinstance(rpc_response.get("result"), dict)
                and bool(rpc_response["result"].get("isError"))
            )
            ok_resp = call_resp.status_code < 400 and rpc_response is not None
            return {
                "success": ok_resp,
                "reachable": True,
                "isError": (not ok_resp) or has_rpc_error or has_result_error,
                "transport": "http",
                "agentId": payload["agentId"],
                "containerName": None,
                "containerRunning": False,
                "httpStatus": call_resp.status_code,
                "latencyMs": latency_ms,
                "protocolVersion": protocol_version,
                "serverInfo": server_info,
                "rpcRequest": rpc_request,
                "rpcResponse": rpc_response,
                "rawStdout": call_text,
                "rawStderr": "",
                "message": (
                    f"MCP tool '{tool_name}' returned JSON-RPC error ({latency_ms}ms)."
                    if ok_resp and has_rpc_error
                    else f"MCP tool '{tool_name}' executed via {url} ({latency_ms}ms)."
                    if ok_resp
                    else f"HTTP {call_resp.status_code} calling '{tool_name}' at {url}."
                ),
                "error": (
                    str(rpc_response["error"].get("message") or "JSON-RPC error")[:240]
                    if has_rpc_error and isinstance(rpc_response, dict)
                    else f"HTTP {call_resp.status_code}"
                    if call_resp.status_code >= 400
                    else None
                ),
            }
    except Exception as exc:
        return {
            "success": False,
            "reachable": False,
            "isError": True,
            "transport": "http",
            "agentId": payload["agentId"],
            "containerName": None,
            "containerRunning": False,
            "httpStatus": None,
            "latencyMs": max(1, int((time.monotonic() - started_at) * 1000)),
            "protocolVersion": None,
            "serverInfo": None,
            "rpcRequest": rpc_request,
            "rpcResponse": None,
            "rawStdout": "",
            "rawStderr": "",
            "message": f"Failed to call '{tool_name}' at {url}.",
            "error": str(exc)[:200],
        }


_VALID_ASSERTION_KINDS = {"not_error", "contains_text", "max_latency_ms", "json_key_exists"}
_SAFE_PRESET_ID_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$")


def validate_inspector_preset_payload(body: Any) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
    if not isinstance(body, dict):
        return None, "Request body must be a JSON object."
    name = body.get("name").strip() if isinstance(body.get("name"), str) else ""
    if not name or len(name) > 80:
        return None, "Preset name must be 1-80 characters."
    tool_name = body.get("toolName").strip() if isinstance(body.get("toolName"), str) else ""
    if not _SAFE_TOOL_NAME_RE.match(tool_name) or ".." in tool_name:
        return None, "Invalid or missing toolName."
    raw_agent = body.get("agentId")
    agent_id = raw_agent.strip() if isinstance(raw_agent, str) and raw_agent.strip() else "hermes-agent"
    if agent_id != "all" and not is_supported_agent_id(agent_id):
        return None, "Unsupported agentId."
    raw_transport = body.get("transport").strip().lower() if isinstance(body.get("transport"), str) else "stdio"
    transport = "http" if raw_transport in ("http", "sse") else "stdio"

    command = "everos-mcp"
    args: List[str] = []
    url = ""
    if transport == "stdio":
        raw_cmd = body.get("command")
        command = raw_cmd.strip() if isinstance(raw_cmd, str) and raw_cmd.strip() else "everos-mcp"
        if not re.match(r"^[a-zA-Z0-9._:/-]+$", command) or ".." in command or command.startswith("-"):
            return None, "Invalid stdio command."
        raw_args = body.get("args")
        if isinstance(raw_args, list):
            for item in raw_args[:_MAX_ARGS]:
                if not isinstance(item, str) or len(item) > _MAX_ARG_LEN or _SHELL_META_RE.search(item):
                    return None, "Invalid stdio argument."
                args.append(item)
    else:
        url = body.get("url").strip() if isinstance(body.get("url"), str) else ""
        ok, err = _validate_mcp_probe_url(url)
        if not ok:
            return None, err

    raw_payload_text = body.get("payloadText") if isinstance(body.get("payloadText"), str) else "{}"
    if len(raw_payload_text) > 64000:
        return None, "Payload text exceeds 64 KB limit."
    try:
        parsed_payload = json.loads(raw_payload_text)
        if not isinstance(parsed_payload, dict):
            return None, "payloadText must be a JSON object string."
    except Exception:
        return None, "payloadText must be valid JSON."

    assertions: List[Dict[str, str]] = []
    if isinstance(body.get("assertions"), list):
        for idx, raw_item in enumerate(body["assertions"][:12]):
            if not isinstance(raw_item, dict):
                continue
            kind = raw_item.get("kind").strip() if isinstance(raw_item.get("kind"), str) else ""
            if kind not in _VALID_ASSERTION_KINDS:
                continue
            val = str(raw_item.get("value") if raw_item.get("value") is not None else "")[:200]
            raw_aid = raw_item.get("id")
            aid = raw_aid if isinstance(raw_aid, str) and _SAFE_PRESET_ID_RE.match(raw_aid) else f"a-{idx + 1}"
            assertions.append({"id": aid, "kind": kind, "value": val})

    raw_id = body.get("id").strip() if isinstance(body.get("id"), str) else ""
    preset_id = raw_id if raw_id and _SAFE_PRESET_ID_RE.match(raw_id) else f"preset-{int(time.time() * 1000)}"

    return {
        "id": preset_id,
        "name": name,
        "toolName": tool_name,
        "agentId": agent_id,
        "transport": transport,
        "command": command,
        "args": args,
        "url": url,
        "payloadText": raw_payload_text,
        "assertions": assertions,
        "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }, None


@router.post("/api/mcp/call-tool")
async def call_mcp_tool(request: Request) -> Any:
    try:
        body = await request.json()
    except Exception:
        body = {}
    payload, error = validate_mcp_tool_call_payload(body)
    if error or payload is None:
        return JSONResponse(status_code=400, content={"success": False, "isError": True, "error": error or "Invalid request"})

    called_at = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    if payload["agentId"] == "all":
        started_at = time.monotonic()
        results: List[Dict[str, Any]] = []
        for aid in _SUPPORTED_EVEROS_AGENTS:
            per_agent = {**payload, "agentId": aid}
            res_item = (
                await _call_mcp_tool_http(per_agent)
                if payload["transport"] == "http"
                else call_mcp_tool_stdio_in_container(per_agent)
            )
            results.append(res_item)
        return {
            "success": any(r.get("success") for r in results),
            "fleetMode": True,
            "anyReachable": any(r.get("reachable") for r in results),
            "isError": any(r.get("isError") for r in results),
            "transport": payload["transport"],
            "toolName": payload["toolName"],
            "latencyMs": max(1, int((time.monotonic() - started_at) * 1000)),
            "results": results,
            "calledAt": called_at,
        }

    result = (
        await _call_mcp_tool_http(payload)
        if payload["transport"] == "http"
        else call_mcp_tool_stdio_in_container(payload)
    )
    return {
        **result,
        "calledAt": called_at,
    }


@router.get("/api/mcp/inspector-presets")
async def list_mcp_inspector_presets(request: Request) -> Any:
    try:
        persistence = _load_persistence(request)
        presets = persistence.get("mcpInspectorPresets")
        return {"success": True, "presets": presets if isinstance(presets, list) else []}
    except Exception as exc:
        return JSONResponse(status_code=500, content={"success": False, "error": str(exc)})


@router.post("/api/mcp/inspector-presets")
async def save_mcp_inspector_preset(request: Request) -> Any:
    try:
        body = await request.json()
    except Exception:
        body = {}
    preset, error = validate_inspector_preset_payload(body)
    if error or preset is None:
        return JSONResponse(status_code=400, content={"success": False, "error": error or "Invalid preset"})
    try:
        persistence = _load_persistence(request)
        existing = persistence.get("mcpInspectorPresets")
        existing_list = existing if isinstance(existing, list) else []
        updated = [preset] + [p for p in existing_list if isinstance(p, dict) and p.get("id") != preset["id"]]
        updated = updated[:50]
        persistence["mcpInspectorPresets"] = updated
        _save_persistence(request, persistence, "mcp_inspector_preset_save")
        return {"success": True, "preset": preset, "presets": updated}
    except Exception as exc:
        return JSONResponse(status_code=500, content={"success": False, "error": str(exc)})


@router.delete("/api/mcp/inspector-presets/{preset_id}")
async def delete_mcp_inspector_preset(preset_id: str, request: Request) -> Any:
    raw_id = preset_id.strip()
    if not _SAFE_PRESET_ID_RE.match(raw_id):
        return JSONResponse(status_code=400, content={"success": False, "error": "Invalid preset id."})
    try:
        persistence = _load_persistence(request)
        existing = persistence.get("mcpInspectorPresets")
        existing_list = existing if isinstance(existing, list) else []
        updated = [p for p in existing_list if isinstance(p, dict) and p.get("id") != raw_id]
        persistence["mcpInspectorPresets"] = updated
        _save_persistence(request, persistence, "mcp_inspector_preset_delete")
        return {"success": True, "presets": updated}
    except Exception as exc:
        return JSONResponse(status_code=500, content={"success": False, "error": str(exc)})


@router.post("/api/mcp/sync-everos")
async def sync_everos_mcp_to_all_agents(request: Request) -> Any:
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    explicit_url = body.get("url").strip() if isinstance(body.get("url"), str) else ""
    raw_transport = body.get("transport").strip().lower() if isinstance(body.get("transport"), str) and body.get("transport").strip() else (
        "http" if explicit_url else os.environ.get("EVEROS_MCP_TRANSPORT", "stdio").strip().lower()
    )

    if raw_transport == "stdio":
        command = body.get("command").strip() if isinstance(body.get("command"), str) and body.get("command").strip() else "everos-mcp"
        if not re.match(r"^[a-zA-Z0-9._:/-]+$", command):
            return JSONResponse(status_code=400, content={"success": False, "error": "Invalid stdio command."})
        raw_args = body.get("args")
        args = [item.strip() for item in raw_args if isinstance(item, str) and item.strip()] if isinstance(raw_args, list) else []
        try:
            persistence = _load_persistence(request)
            if not isinstance(persistence.get("configs"), dict):
                persistence["configs"] = {}
            updated_agents: List[str] = []
            for agent_id in _SUPPORTED_EVEROS_AGENTS:
                if not isinstance(persistence["configs"].get(agent_id), dict):
                    persistence["configs"][agent_id] = {"mcpServers": []}
                existing = persistence["configs"][agent_id].get("mcpServers")
                existing_list = existing if isinstance(existing, list) else []
                entry = _build_everos_stdio_mcp_entry(command, args, agent_id=agent_id)
                entry_copy = {**entry, "args": list(entry["args"]), "env": dict(entry["env"])}
                persistence["configs"][agent_id]["mcpServers"] = _upsert_everos_mcp_server(existing_list, entry_copy)
                updated_agents.append(agent_id)
            _save_persistence(request, persistence, "mcp_sync_everos_all")
            return {
                "success": True,
                "transport": "stdio",
                "command": command,
                "args": args,
                "updatedAgents": updated_agents,
                "message": f"Synced everos-mcp (stdio: {command}) to {', '.join(updated_agents)}.",
            }
        except Exception as exc:
            return JSONResponse(status_code=500, content={"success": False, "error": str(exc)})

    raw_url = explicit_url or os.environ.get("EVEROS_MCP_URL", _DEFAULT_EVEROS_MCP_URL).strip()
    ok, error = _validate_mcp_probe_url(raw_url)
    if not ok:
        return JSONResponse(status_code=400, content={"success": False, "error": error})

    try:
        persistence = _load_persistence(request)
        if not isinstance(persistence.get("configs"), dict):
            persistence["configs"] = {}
        entry = _build_everos_mcp_entry(raw_url)
        updated_agents: List[str] = []
        for agent_id in _SUPPORTED_EVEROS_AGENTS:
            if not isinstance(persistence["configs"].get(agent_id), dict):
                persistence["configs"][agent_id] = {"mcpServers": []}
            existing = persistence["configs"][agent_id].get("mcpServers")
            existing_list = existing if isinstance(existing, list) else []
            persistence["configs"][agent_id]["mcpServers"] = _upsert_everos_mcp_server(existing_list, dict(entry))
            updated_agents.append(agent_id)
        _save_persistence(request, persistence, "mcp_sync_everos_all")
        return {
            "success": True,
            "url": raw_url,
            "transport": entry["transport"],
            "updatedAgents": updated_agents,
            "message": f"Synced everos-mcp ({raw_url}) to {', '.join(updated_agents)}.",
        }
    except Exception as exc:
        return JSONResponse(status_code=500, content={"success": False, "error": str(exc)})


@router.post("/api/mcp/install-to-agent")
async def install_mcp_to_agent(request: Request) -> Any:
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    agent_id = body.get("agentId").strip() if isinstance(body.get("agentId"), str) else ""
    server_config = body.get("mcpServerConfig") if "mcpServerConfig" in body else body.get("server")

    if not is_supported_agent_id(agent_id):
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported or missing agentId."})
    if not isinstance(server_config, dict):
        return JSONResponse(status_code=400, content={"success": False, "error": "mcpServerConfig must be an object."})

    try:
        persistence = _load_persistence(request)
        if not isinstance(persistence.get("configs"), dict):
            persistence["configs"] = {}
        if not isinstance(persistence["configs"].get(agent_id), dict):
            persistence["configs"][agent_id] = {"mcpServers": []}
        if not isinstance(persistence["configs"][agent_id].get("mcpServers"), list):
            persistence["configs"][agent_id]["mcpServers"] = []

        sanitized = _strip_unsafe_keys(server_config)
        items = persistence["configs"][agent_id]["mcpServers"]
        existing_idx = next(
            (
                idx
                for idx, entry in enumerate(items)
                if isinstance(entry, dict)
                and (
                    (sanitized.get("id") and entry.get("id") == sanitized.get("id"))
                    or (sanitized.get("name") and entry.get("name") == sanitized.get("name"))
                )
            ),
            -1,
        )
        if existing_idx >= 0:
            items[existing_idx] = sanitized
        else:
            items.append(sanitized)
        _save_persistence(request, persistence, "mcp_install_to_agent")
        return {
            "success": True,
            "agentId": agent_id,
            "mcpServers": items,
        }
    except Exception as exc:
        return JSONResponse(status_code=500, content={"success": False, "error": str(exc)})
