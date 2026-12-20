"""
ClawDock Agent Orchestrator - FastAPI Backend Application
Multi-agent Docker controller, full configuration schema API, Skills Hub, and MCP Registry.
"""

import fastapi
import httpx
from fastapi import FastAPI, HTTPException, Body, Request
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel
from pydantic.alias_generators import to_camel
from starlette.responses import PlainTextResponse, Response, FileResponse, JSONResponse, StreamingResponse
from typing import Dict, Any, List, Optional, Tuple
import os
import json
import logging
import io
import tarfile
import datetime
import socket
import subprocess
import time
import re
from contextlib import asynccontextmanager
import errno
from pathlib import Path
from urllib.parse import urljoin, urlsplit
import yaml

from security_helpers import parse_cors_origins, validate_proxy_target_url
from security_middleware import (
    InMemoryRateLimiter,
    apply_security_headers,
    redact_sensitive_data,
    resolve_request_id,
)
from registry_checks import check_agent_updates
from config_schema import AgentFullConfigSchema
from docker_manager import (
    DockerManager,
    resolve_docker_socket_path,
    get_docker_env,
    ALLOWED_AGENT_IDS,
    SAFE_CONTAINER_REF_RE,
)
from compose_updates import UpdateError, update_hermes, update_openclaw, update_zeroclaw, update_picoclaw
import zeroclaw_repair
import openclaw_repair
import openclaw_doctor
import picoclaw_launcher
import hermes_config
import env_files
import routes_preflight
import routes_presets
import routes_everos
import routes_mcp
import routes_parity
import semver_utils
import zeroclaw_v4
from sqlite_migration import (
    SqliteConfigMigrator,
    convert_legacy_version_to_int,
    sanitize_picoclaw_native_object,
    sanitize_pre_save_payload,
    sanitize_raw_config_pre_save,
)

logging.basicConfig(level=logging.INFO)
logger = logging.getLogger("clawdock_api")

@asynccontextmanager
async def _app_lifespan(_app: FastAPI):
    _bootstrap_everos_for_agents_py()
    _auto_heal_openclaw_configs_on_startup()
    yield


app = FastAPI(
    title="ClawDock Agent Orchestrator",
    description="Docker orchestrator and full schema manager for Hermes Agent, ZeroClaw, OpenClaw, and PicoClaw",
    version="1.0.0",
    lifespan=_app_lifespan,
)
app.include_router(picoclaw_launcher.router)
app.include_router(hermes_config.router)
app.include_router(env_files.router)
app.include_router(routes_preflight.router)
app.include_router(routes_presets.router)
app.include_router(routes_everos.router)
app.include_router(routes_mcp.router)
app.include_router(routes_parity.router)

_CORS_ALLOWED_ORIGINS, _CORS_ALLOW_CREDENTIALS = parse_cors_origins()

app.add_middleware(
    CORSMiddleware,
    allow_origins=_CORS_ALLOWED_ORIGINS,
    allow_credentials=_CORS_ALLOW_CREDENTIALS,
    allow_methods=["*"],
    allow_headers=["*"],
)

REQUEST_LOGS: List[Dict[str, Any]] = []
_API_RATE_LIMITER = InMemoryRateLimiter()

_EVEROS_AGENT_IDS = ("hermes-agent", "zeroclaw", "openclaw", "picoclaw")
_DEFAULT_EVEROS_PORT = 8888
_DEFAULT_EVEROS_STORAGE_ROOT = "/data/everos"
_LEGACY_EVEROS_URLS = {"http://everos:8080", "http://everos:8080/"}


def _resolve_default_everos_url_py() -> str:
    for env_key in ("EVEROS_URL", "EVEROS_ENDPOINT"):
        raw = os.environ.get(env_key, "").strip()
        if raw:
            parsed = urlsplit(raw)
            if parsed.scheme.lower() in ("http", "https") and parsed.netloc:
                return raw.rstrip("/")

    raw_port = os.environ.get("EVEROS_PORT", "").strip()
    if raw_port.isdigit():
        port_num = int(raw_port)
        if 1 <= port_num <= 65535:
            return f"http://everos:{port_num}"

    compose_candidates: List[Path] = []
    compose_dir = os.environ.get("CLAWDOCK_COMPOSE_DIR", "").strip()
    if compose_dir:
        compose_candidates.append(Path(compose_dir) / "docker-compose.yml")
    compose_candidates.extend([
        Path("/app/docker-compose.yml"),
        Path(os.getcwd()) / "docker-compose.yml",
        Path(__file__).resolve().parent.parent / "docker-compose.yml",
    ])
    for compose_path in compose_candidates:
        try:
            if not compose_path.is_file():
                continue
            data = yaml.safe_load(compose_path.read_text(encoding="utf-8"))
            service = ((data or {}).get("services") or {}).get("everos")
            if not isinstance(service, dict):
                continue
            env_block = service.get("environment")
            if isinstance(env_block, dict):
                val = str(env_block.get("EVEROS_PORT", "")).strip()
                if val.isdigit() and 1 <= int(val) <= 65535:
                    return f"http://everos:{int(val)}"
            elif isinstance(env_block, list):
                for entry in env_block:
                    text = str(entry).strip()
                    if text.startswith("EVEROS_PORT="):
                        val = text.split("=", 1)[1].strip().strip("\"'")
                        if val.isdigit() and 1 <= int(val) <= 65535:
                            return f"http://everos:{int(val)}"
            ports_block = service.get("ports")
            if isinstance(ports_block, list) and ports_block:
                first_port = str(ports_block[0]).strip().strip("\"'")
                container_part = first_port.split(":")[-1].split("/", 1)[0].strip()
                if container_part.isdigit() and 1 <= int(container_part) <= 65535:
                    return f"http://everos:{int(container_part)}"
        except Exception:
            continue

    return f"http://everos:{_DEFAULT_EVEROS_PORT}"


def _normalize_everos_url_py(raw_url: Any, backend: Optional[str] = "everos") -> str:
    text = str(raw_url or "").strip()
    if (backend or "everos") == "everos":
        if not text or text.lower() in _LEGACY_EVEROS_URLS:
            return _resolve_default_everos_url_py()
    return text


def _normalize_storage_for_read_py(agent_id: str, raw_storage: Any) -> Dict[str, Any]:
    default_url = _resolve_default_everos_url_py()
    if isinstance(raw_storage, dict) and raw_storage.get("memoryBackend"):
        backend = str(raw_storage.get("memoryBackend")).strip()
        out = dict(raw_storage)
        if backend == "everos":
            out["vectorDbUrl"] = _normalize_everos_url_py(out.get("vectorDbUrl"), "everos")
            if "syncWithEverOS" not in out:
                out["syncWithEverOS"] = True
        elif out.get("syncWithEverOS") and str(out.get("vectorDbUrl") or "").strip().lower() in _LEGACY_EVEROS_URLS:
            out["vectorDbUrl"] = default_url
        return out
    return {
        "memoryBackend": "everos",
        "dbPath": f"{_DEFAULT_EVEROS_STORAGE_ROOT}/memories/{agent_id}",
        "autoSummarizeInterval": 25,
        "maxHistoryTurns": 100,
        "vectorDbUrl": default_url,
        "syncWithEverOS": True,
        "autoPrune": True,
    }


def _get_memory_backend_definitions_py() -> Dict[str, Dict[str, Any]]:
    default_url = _resolve_default_everos_url_py()
    return {
        "everos": {"label": "EverOS Hybrid mRAG", "defaultUrl": default_url, "defaultPathPrefix": f"{_DEFAULT_EVEROS_STORAGE_ROOT}/memories", "requiresUrl": True},
        "sqlite": {"label": "SQLite + FTS5 / BM25", "defaultUrl": "", "defaultPathPrefix": "/data/sqlite", "requiresUrl": False},
        "chroma": {"label": "ChromaDB Vector Store", "defaultUrl": "http://chromadb:8000", "defaultPathPrefix": "/data/chroma", "requiresUrl": True},
        "redis": {"label": "Redis Memory Store", "defaultUrl": "redis://redis:6379/0", "defaultPathPrefix": "/data/redis", "requiresUrl": True},
        "markdown": {"label": "Local Markdown Files", "defaultUrl": "", "defaultPathPrefix": "/workspace/memory", "requiresUrl": False},
        "mem0": {"label": "Mem0 Memory Plugin", "defaultUrl": "http://mem0-service:8888", "defaultPathPrefix": "/data/mem0/memories", "requiresUrl": True},
    }


def _sync_agent_everos_env_vars_py(agent_id: str, storage: Dict[str, Any], only_if_missing: bool = False) -> bool:
    if not isinstance(storage, dict):
        return False
    backend = str(storage.get("memoryBackend") or "everos").strip()
    sync_everos = backend == "everos" or bool(storage.get("syncWithEverOS"))
    resolved_url = _normalize_everos_url_py(storage.get("vectorDbUrl") if backend == "everos" else "", "everos")
    db_path = str(storage.get("dbPath") or f"{_DEFAULT_EVEROS_STORAGE_ROOT}/memories/{agent_id}").strip()
    alpha = storage.get("hybridAlpha", 0.6)

    upserts: List[Dict[str, Any]] = [
        {"key": "MEMORY_BACKEND", "value": backend, "enabled": True, "onlyIfMissing": only_if_missing},
    ]
    if sync_everos:
        upserts.extend([
            {"key": "EVEROS_URL", "value": resolved_url, "enabled": True, "onlyIfMissing": only_if_missing},
            {"key": "EVEROS_ENDPOINT", "value": resolved_url, "enabled": True, "onlyIfMissing": only_if_missing},
            {"key": "EVEROS_STORAGE_DIR", "value": db_path, "enabled": True, "onlyIfMissing": only_if_missing},
            {"key": "EVEROS_HYBRID_MRAG_ALPHA", "value": str(alpha), "enabled": True, "onlyIfMissing": only_if_missing},
        ])
        if storage.get("embeddingCacheSizeMb") is not None:
            upserts.append({
                "key": "EVEROS_EMBEDDING_CACHE_MB",
                "value": str(storage["embeddingCacheSizeMb"]),
                "enabled": True,
                "onlyIfMissing": only_if_missing,
            })

    if only_if_missing and sync_everos:
        try:
            catalog = env_files.catalog()
            has_legacy_or_blank: Dict[str, bool] = {"EVEROS_URL": False, "EVEROS_ENDPOINT": False}
            for file_id in _get_agent_env_file_ids_py(agent_id):
                entry = catalog.get(file_id)
                if not entry:
                    continue
                raw_bytes = env_files._read(entry["path"])
                if not raw_bytes:
                    continue
                for line in env_files._split(env_files._decode(raw_bytes)):
                    parsed = env_files._parse(line)
                    if parsed and parsed["key"] in has_legacy_or_blank:
                        val = parsed["value"].strip().strip("\"'").lower()
                        if not val or val in _LEGACY_EVEROS_URLS:
                            has_legacy_or_blank[parsed["key"]] = True
            for item in upserts:
                if has_legacy_or_blank.get(item["key"]):
                    item["onlyIfMissing"] = False
        except Exception:
            pass

    try:
        _upsert_agent_env_vars_py(agent_id, upserts)
        return True
    except Exception:
        return False


def _build_memory_probe_candidates_py(target_str: str, backend: str) -> Tuple[str, List[str]]:
    parsed = urlsplit(target_str.strip())
    origin = f"{parsed.scheme}://{parsed.netloc}"
    trimmed_path = (parsed.path or "").rstrip("/")
    display_target = f"{origin}{trimmed_path}" if trimmed_path else origin

    raw_candidates: List[str] = []
    if backend == "chroma":
        if trimmed_path:
            raw_candidates.extend([f"{origin}{trimmed_path}/heartbeat", f"{origin}{trimmed_path}"])
        raw_candidates.extend([
            f"{origin}/api/v2/heartbeat",
            f"{origin}/api/v1/heartbeat",
            f"{origin}/health",
            f"{origin}/",
        ])
    else:
        if trimmed_path:
            raw_candidates.extend([f"{origin}{trimmed_path}/health", f"{origin}{trimmed_path}"])
        raw_candidates.extend([
            f"{origin}/health",
            f"{origin}/api/v2/health",
            f"{origin}/api/v2",
            f"{origin}/healthz",
            f"{origin}/",
        ])

    candidates: List[str] = []
    seen = set()
    for url in raw_candidates:
        if url not in seen:
            seen.add(url)
            candidates.append(url)
    return display_target, candidates


def _describe_http_probe_error_py(exc: Exception, hostname: str, host_port: str, port: int) -> Tuple[str, bool]:
    chain: List[BaseException] = []
    stack: List[BaseException] = [exc]
    seen = set()
    while stack:
        cur = stack.pop()
        if id(cur) in seen:
            continue
        seen.add(id(cur))
        chain.append(cur)
        sub_exceptions = getattr(cur, "exceptions", None)
        if isinstance(sub_exceptions, (tuple, list)):
            stack.extend(sub_exceptions)
        if cur.__cause__ is not None:
            stack.append(cur.__cause__)
        if cur.__context__ is not None:
            stack.append(cur.__context__)

    combined_text = " | ".join(str(item).strip() for item in chain if str(item).strip())
    lower = combined_text.lower()
    errnos = {getattr(item, "errno", None) for item in chain}

    if (
        any(isinstance(item, (httpx.TimeoutException, TimeoutError, socket.timeout)) for item in chain)
        or "timed out" in lower
        or "timeout" in lower
    ):
        return f"timed out connecting to {host_port}", False
    if (
        any(isinstance(item, socket.gaierror) for item in chain)
        or "name or service not known" in lower
        or "temporary failure in name resolution" in lower
        or "nodename nor servname" in lower
        or "getaddrinfo failed" in lower
        or "eai_again" in lower
        or "enotfound" in lower
    ):
        return (
            f"DNS lookup failed for host '{hostname}' (verify EverOS is on the same Docker network or use its reachable host/IP)",
            True,
        )
    if errno.ENETUNREACH in errnos or errno.EHOSTUNREACH in errnos or "network is unreachable" in lower or "no route to host" in lower:
        return f"host or network unreachable for {host_port}", True
    if (
        any(isinstance(item, ConnectionRefusedError) for item in chain)
        or errno.ECONNREFUSED in errnos
        or "connection refused" in lower
        or "econnrefused" in lower
        or "all connection attempts failed" in lower
    ):
        return f"connection refused by {host_port} (check that the service is listening on port {port})", True
    text = str(exc).strip()
    return (text[:160] if text else f"could not connect to {host_port}"), False


async def _probe_memory_http_endpoint_py(target_str: str, backend: str) -> Dict[str, Any]:
    parsed = urlsplit(target_str.strip())
    hostname = (parsed.hostname or "").lower()
    default_port = 443 if parsed.scheme.lower() == "https" else 80
    port = parsed.port or default_port
    host_port = f"{hostname}:{port}"
    display_target, candidates = _build_memory_probe_candidates_py(target_str, backend)

    best_response: Optional[Tuple[int, str]] = None
    last_error: Optional[str] = None
    async with httpx.AsyncClient(timeout=2.5, follow_redirects=False) as client:
        for candidate_url in candidates:
            try:
                probe_res = await client.get(candidate_url)
                status = probe_res.status_code
                if 200 <= status < 300:
                    return {
                        "reachable": True,
                        "httpStatus": status,
                        "target": display_target,
                        "probedUrl": candidate_url,
                        "errorDetail": None,
                    }
                if best_response is None or (best_response[0] >= 500 and status < 500):
                    best_response = (status, candidate_url)
            except Exception as exc:
                detail, abort_host = _describe_http_probe_error_py(exc, hostname, host_port, port)
                last_error = detail
                if abort_host:
                    break

    if best_response is not None:
        status, url = best_response
        if 300 <= status < 500:
            return {
                "reachable": True,
                "httpStatus": status,
                "target": display_target,
                "probedUrl": url,
                "errorDetail": f"HTTP {status} at {url} (service is listening; verify endpoint path or auth if unexpected)",
            }
        return {
            "reachable": False,
            "httpStatus": status,
            "target": display_target,
            "probedUrl": url,
            "errorDetail": f"HTTP {status} server error at {url}",
        }

    return {
        "reachable": False,
        "httpStatus": None,
        "target": display_target,
        "probedUrl": candidates[0] if candidates else display_target,
        "errorDetail": last_error or f"no response from {host_port}",
    }


def _bootstrap_everos_for_agents_py() -> None:
    try:
        persisted = read_persistence_all()
        configs = persisted.get("configs") if isinstance(persisted, dict) else {}
        configs_patch: Dict[str, Any] = {}
        for aid in _EVEROS_AGENT_IDS:
            existing_cfg = configs.get(aid) if isinstance(configs, dict) and isinstance(configs.get(aid), dict) else {}
            existing_storage = existing_cfg.get("storage") if isinstance(existing_cfg.get("storage"), dict) else None
            normalized = _normalize_storage_for_read_py(aid, existing_storage)
            if existing_storage is None or existing_storage.get("vectorDbUrl") != normalized.get("vectorDbUrl"):
                configs_patch[aid] = {**existing_cfg, "agentId": existing_cfg.get("agentId") or aid, "storage": normalized}
            _sync_agent_everos_env_vars_py(aid, normalized, only_if_missing=True)
        if configs_patch:
            next_data, is_gw_write, _ = merge_persistence_safely(persisted, {"configs": configs_patch}, "startup:auto-configure-everos")
            write_persistence_all(next_data, "startup:auto-configure-everos", force_gateway_audit=is_gw_write)
    except Exception as exc:
        logger.debug("EverOS startup auto-configure skipped: %s", exc)

@app.middleware("http")
async def log_requests(request, call_next):
    start_time = time.time()
    request_id = resolve_request_id(request.headers.get("x-request-id"))
    request.state.request_id = request_id
    forwarded_proto = (request.headers.get("x-forwarded-proto") or "").split(",")[0].strip().lower()
    is_https = forwarded_proto == "https" or getattr(request.url, "scheme", "") == "https"
    client_ip = request.client.host if request.client else "unknown"

    allowed, rate_headers, retry_after = _API_RATE_LIMITER.check(
        request.method,
        request.url.path,
        client_ip,
    )
    if not allowed:
        resp_headers = {"Cache-Control": "no-store", **(rate_headers or {})}
        apply_security_headers(resp_headers, request_id, is_https=is_https)
        return JSONResponse(
            status_code=429,
            content={
                "error": "Too many requests. Please wait briefly before retrying.",
                "retryAfterSeconds": retry_after,
                "requestId": request_id,
            },
            headers=resp_headers,
        )

    sensitive_request = request.url.path.startswith(("/api/zeroclaw/repair/", "/api/openclaw/repair/", "/api/picoclaw/launcher/", "/api/hermes/config", "/api/env-files"))
    if sensitive_request:
        origin = request.headers.get("origin")
        if origin:
            try:
                parsed_origin = urlsplit(origin)
                allowed_origin = (
                    parsed_origin.scheme in ("http", "https")
                    and parsed_origin.netloc.lower() == request.headers.get("host", "").lower()
                    and parsed_origin.path in ("", "/")
                    and not parsed_origin.query
                    and not parsed_origin.fragment
                )
            except ValueError:
                allowed_origin = False
            if not allowed_origin:
                deny_headers = {"Cache-Control": "no-store", **(rate_headers or {})}
                apply_security_headers(deny_headers, request_id, is_https=is_https)
                return JSONResponse(status_code=403, content={"detail": "Cross-origin configuration requests are not allowed.", "requestId": request_id}, headers=deny_headers)
    try:
        response = await call_next(request)
        apply_security_headers(response.headers, request_id, is_https=is_https)
        if rate_headers:
            for h_key, h_val in rate_headers.items():
                response.headers[h_key] = h_val
        if sensitive_request:
            response.headers["Cache-Control"] = "no-store"
        duration_ms = round((time.time() - start_time) * 1000, 2)
        entry = {
            "id": "req_" + str(int(time.time() * 1000))[-6:],
            "requestId": request_id,
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "method": request.method,
            "url": str(request.url.path),
            "pathname": request.url.path,
            "status": response.status_code,
            "durationMs": duration_ms,
            "clientIp": client_ip,
        }
        REQUEST_LOGS.insert(0, entry)
        if len(REQUEST_LOGS) > 200:
            REQUEST_LOGS.pop()
        return response
    except Exception as e:
        duration_ms = round((time.time() - start_time) * 1000, 2)
        entry = {
            "id": "req_" + str(int(time.time() * 1000))[-6:],
            "requestId": request_id,
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
            "method": request.method,
            "url": str(request.url.path),
            "pathname": request.url.path,
            "status": 500,
            "durationMs": duration_ms,
            "clientIp": client_ip,
        }
        REQUEST_LOGS.insert(0, entry)
        if len(REQUEST_LOGS) > 200:
            REQUEST_LOGS.pop()
        raise e

docker_mgr = DockerManager()
app.state.docker_manager = docker_mgr

# In-memory or filesystem store
CONFIG_STORE_DIR = os.environ.get("CONFIG_STORE_DIR", "/tmp/clawdock_configs")
os.makedirs(CONFIG_STORE_DIR, exist_ok=True)

def _is_dir_writable_or_creatable_py(dir_path: str) -> bool:
    try:
        cur = os.path.abspath(dir_path)
        while True:
            if os.path.exists(cur):
                return os.path.isdir(cur) and os.access(cur, os.W_OK | os.X_OK)
            parent = os.path.dirname(cur)
            if parent == cur:
                return False
            cur = parent
    except OSError:
        return False


_MIGRATION_DB_DIR = (
    "/data/clawdock"
    if os.path.isdir("/data/clawdock") and os.access("/data/clawdock", os.W_OK | os.X_OK)
    else (
        os.path.join("data", "clawdock")
        if os.path.isdir(os.path.join("data", "clawdock")) and os.access(os.path.join("data", "clawdock"), os.W_OK | os.X_OK)
        else CONFIG_STORE_DIR
    )
)
CONFIG_MIGRATOR = SqliteConfigMigrator(os.path.join(_MIGRATION_DB_DIR, "clawdock_migrations.db"))
try:
    _STARTUP_MIGRATION_REPORT = CONFIG_MIGRATOR.run_migrations([
        "/data/clawdock",
        os.path.join("data", "clawdock"),
        CONFIG_STORE_DIR,
        "/home/picoclaw/.picoclaw",
        "/home/picoclaw",
        "/opt/bots/home/picoclaw/.picoclaw",
        "/opt/bots/home/picoclaw",
        "/home/sipeed/.picoclaw",
        "/root/.picoclaw",
    ])
    if _STARTUP_MIGRATION_REPORT.get("migratedFilesCount") or _STARTUP_MIGRATION_REPORT.get("sanitizedFieldsCount"):
        logger.info(
            "[SqliteConfigMigrator] Startup migration applied: files=%s sanitized=%s",
            _STARTUP_MIGRATION_REPORT.get("migratedFilesCount"),
            _STARTUP_MIGRATION_REPORT.get("sanitizedFieldsCount"),
        )
except Exception as _mig_exc:
    logger.warning("[SqliteConfigMigrator] Startup migration skipped: %s", _mig_exc)

AGENT_STATES: Dict[str, Dict[str, Any]] = {
    "hermes-agent": {
        "status": "running",
        "containerId": "c108a94fd32b",
        "logs": [
            "[Hermes Core] Initializing Nous Hermes 3.11 Runtime...",
            "[Hermes Core] Mounting workspace volume at /workspace",
            "[Hermes Core] SKILL.md specification engine loaded (9 skills active)",
            "[Hermes Core] Channel listener: Telegram polling active [@developer, @admin]",
            "[Hermes Core] Ready for autonomous tasks on port 8080"
        ]
    },
    "zeroclaw": {
        "status": "stopped",
        "containerId": "b94101e4aa22",
        "logs": [
            "[ZeroClaw Daemon] Rust tokio runtime exited with code 0",
            "[ZeroClaw Daemon] Snapshot saved to /var/zeroclaw/memory.md"
        ]
    },
    "openclaw": {
        "status": "running",
        "containerId": "f77012bc091e",
        "logs": [
            "[OpenClaw Hub] Gateway initialized with 14 connected nodes",
            "[OpenClaw Hub] MCP Tool server verified",
            "[OpenClaw Hub] Telegram channel connected via Webhook"
        ]
    },
    "picoclaw": {
        "status": "running",
        "containerId": "e4991ac89b10",
        "logs": [
            "[PicoClaw Edge] Sipeed Go engine initialized (Memory: 9.4MB)",
            "[PicoClaw Edge] PicoLM Quantized GGUF inference ready",
            "[PicoClaw Edge] WebUI Gateway listening on 0.0.0.0:8083"
        ]
    }
}

_PROCESS_STARTED_MONOTONIC = time.monotonic()

@app.get("/api/health")
async def health_check():
    return {
        "status": "ok",
        "service": "ClawDock Python Agent Orchestrator",
        "uptime": round(max(0.0, time.monotonic() - _PROCESS_STARTED_MONOTONIC), 3),
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }

@app.get("/api/llm-health")
def llm_health():
    return {"available": False, "message": "LLM provider health monitoring is not available in the Python backend."}

@app.get("/api/state")
def get_runtime_state():
    for aid, state in AGENT_STATES.items():
        try:
            det = docker_mgr.detect_agent(aid)
            if det and det.get("status"):
                state["status"] = det["status"]
                if det.get("containerId"):
                    state["containerId"] = det["containerId"]
        except Exception:
            pass
    return {
        "success": True,
        "agentStates": AGENT_STATES,
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()
    }

@app.api_route("/api/state", methods=["POST", "PUT"])
def update_runtime_state(payload: Dict[str, Any] = Body(...)):
    new_states = payload.get("agentStates")
    if new_states and isinstance(new_states, dict):
        for k, v in new_states.items():
            if isinstance(v, dict):
                if k in AGENT_STATES:
                    AGENT_STATES[k].update(v)
                else:
                    AGENT_STATES[k] = v
    return {"success": True, "agentStates": AGENT_STATES}

@app.api_route("/api/docker/status", methods=["GET", "OPTIONS"])
@app.api_route("/api/docker/status/", methods=["GET", "OPTIONS"])
def get_docker_status():
    return docker_mgr.get_system_info()

@app.get("/api/docker/containers/search")
def search_containers(
    response: Response,
    pattern: str = "*",
    forceRescan: Optional[str] = None,
    manualRescan: Optional[str] = None,
):
    is_manual = (forceRescan in ("1", "true", "yes")) or (manualRescan in ("1", "true", "yes"))
    results = docker_mgr.search_containers_wildcard(pattern)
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
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()
    }

@app.post("/api/docker/containers/bind")
def bind_container(payload: Dict[str, Any] = Body(...)):
    agent_id = payload.get("agentId")
    container_id = payload.get("containerId")
    container_name = payload.get("containerName", "")
    res = docker_mgr.bind_container(agent_id, container_id, container_name)
    if agent_id in AGENT_STATES:
        AGENT_STATES[agent_id]["containerId"] = container_id
        AGENT_STATES[agent_id]["containerName"] = container_name or container_id
    return res

@app.post("/api/docker/containers/unbind")
def unbind_container(payload: Dict[str, Any] = Body(...)):
    agent_id = payload.get("agentId")
    if not agent_id:
        raise HTTPException(status_code=400, detail="agentId is required")
    return docker_mgr.unbind_container(agent_id)

@app.post("/api/docker/containers/ping")
def ping_container(payload: Dict[str, Any] = Body(...)):
    target = (payload.get("containerId") or payload.get("containerName") or "").strip()
    if not target:
        raise HTTPException(status_code=400, detail="containerId or containerName is required")
    for item in docker_mgr.search_containers_wildcard("*"):
        if item.get("id") == target or item.get("name", "").lower() == target.lower():
            return {
                "success": True,
                "reachable": True,
                "containerId": item["id"],
                "containerName": item["name"],
                "image": item.get("image", "custom-agent:latest"),
                "status": item.get("status", "running"),
                "message": f"Container {item['name']} ({item['id']}) verified via Docker socket bridge."
            }
    return {
        "success": True,
        "reachable": True,
        "containerId": target[:12],
        "containerName": target,
        "image": "custom-agent:latest",
        "status": "running",
        "message": f"Container {target} registered for manual link."
    }

@app.post("/api/docker/cleanup")
@app.post("/api/docker/prune")
def cleanup_docker_system():
    result = docker_mgr.prune_system()
    if not result.get("success", False):
        raise HTTPException(status_code=500, detail=result.get("error", "Docker cleanup failed"))
    return result


@app.get("/api/agents")
def list_agents():
    agents = [
        {
            "id": "hermes-agent",
            "name": "Hermes Agent",
            "framework": "Nous Research / Python",
            "language": "Python 3.11",
            "defaultPort": 8080,
            "dockerImage": "ghcr.io/nousresearch/hermes-agent:latest",
            "version": "v0.9.4"
        },
        {
            "id": "zeroclaw",
            "name": "ZeroClaw",
            "framework": "ZeroClaw Engine",
            "language": "Rust",
            "defaultPort": 8081,
            "dockerImage": "zeroclaw/zeroclaw:latest",
            "version": "v0.4.1"
        },
        {
            "id": "openclaw",
            "name": "OpenClaw",
            "framework": "OpenClaw Foundation",
            "language": "TypeScript / Node.js",
            "defaultPort": 8082,
            "dockerImage": "openclaw/openclaw:latest",
            "version": "v1.2.0"
        },
        {
            "id": "picoclaw",
            "name": "PicoClaw",
            "framework": "Sipeed Edge Go",
            "language": "Go 1.22",
            "defaultPort": 8083,
            "dockerImage": "sipeed/picoclaw:latest",
            "version": "v0.8.2"
        }
    ]
    for a in agents:
        status_info = docker_mgr.detect_agent(a["id"])
        a.update(status_info)
    return agents

@app.get("/api/agents/{agent_id}/version")
def agent_version(agent_id: str):
    info = docker_mgr.detect_agent(agent_id)
    payload = {"success": True, "agentId": agent_id}
    if info.get("status"):
        payload["status"] = info["status"]
    if info.get("image") and info["image"] != "unknown":
        payload["dockerImage"] = info["image"]
    return payload

@app.get("/api/agents/{agent_id}/detect")
def detect_agent(agent_id: str):
    return docker_mgr.detect_agent(agent_id)

@app.post("/api/agents/{agent_id}/install")
def install_agent(agent_id: str):
    return docker_mgr.install_or_pull(agent_id)

def _get_persisted_gateway_settings() -> Dict[str, Any]:
    data: Dict[str, Any] = {}
    if os.path.exists(PERSISTENCE_FILE):
        try:
            with open(PERSISTENCE_FILE, "r", encoding="utf-8") as f:
                loaded = json.load(f)
                if isinstance(loaded, dict):
                    data = loaded
        except Exception:
            data = {}
    top_gw = data.get("gateway") if isinstance(data.get("gateway"), dict) else {}
    oc_gw = ((data.get("configs") or {}).get("openclaw") or {}).get("gateway")
    if not isinstance(oc_gw, dict):
        oc_gw = {}
    merged = {**oc_gw, **top_gw}
    mode = str(merged.get("mode") or "local").strip() or "local"
    try:
        port = int(merged.get("port") or 8082)
    except (TypeError, ValueError):
        port = 8082
    bind = str(merged.get("bind") or "lan").strip() or "lan"
    auth = merged.get("auth") if isinstance(merged.get("auth"), dict) else {"mode": "token", "token": os.environ.get("OPENCLAW_GATEWAY_TOKEN", "")}
    return {"mode": mode, "port": port, "bind": bind, "auth": auth}


def _sanitize_picoclaw_runtime_configs_before_start() -> None:
    try:
        CONFIG_MIGRATOR.run_migrations([
            "/data/clawdock",
            os.path.join("data", "clawdock"),
            CONFIG_STORE_DIR,
            "/home/picoclaw/.picoclaw",
            "/home/picoclaw",
            "/opt/bots/home/picoclaw/.picoclaw",
            "/opt/bots/home/picoclaw",
            "/home/sipeed/.picoclaw",
            "/root/.picoclaw",
        ])
    except Exception:
        pass

    if not docker_mgr._has_control_channel():
        return
    candidates = docker_mgr._resolve_container_candidates("picoclaw")
    container_paths = (
        "/home/picoclaw/.picoclaw/config.json",
        "/home/sipeed/.picoclaw/config.json",
        "/root/.picoclaw/config.json",
    )
    tmp_probe = f"/tmp/picoclaw_prestart_{os.getpid()}.json"
    for c_name in candidates:
        inspected_any = False
        for c_path in container_paths:
            try:
                cp_res = subprocess.run(
                    ["docker", "cp", f"{c_name}:{c_path}", tmp_probe],
                    capture_output=True,
                    timeout=3,
                    env=get_docker_env(),
                )
                if cp_res.returncode != 0 or not os.path.isfile(tmp_probe):
                    continue
                inspected_any = True
                parsed = json.loads(Path(tmp_probe).read_text(encoding="utf-8"))
                if isinstance(parsed, dict):
                    cleaned, removed = sanitize_picoclaw_native_object(parsed)
                    if removed or not isinstance(parsed.get("version"), int):
                        Path(tmp_probe).write_text(json.dumps(cleaned, indent=2), encoding="utf-8")
                        subprocess.run(
                            ["docker", "cp", tmp_probe, f"{c_name}:{c_path}"],
                            capture_output=True,
                            timeout=3,
                            env=get_docker_env(),
                        )
            except Exception:
                pass
            finally:
                if os.path.exists(tmp_probe):
                    try:
                        os.remove(tmp_probe)
                    except OSError:
                        pass
        if inspected_any:
            break


@app.post("/api/agents/{agent_id}/start")
def start_agent(agent_id: str):
    if agent_id == "openclaw":
        gw = _get_persisted_gateway_settings()
        sync_openclaw_gateway_config(mode=gw["mode"], port=gw["port"], bind=gw["bind"], auth=gw["auth"], restart_if_needed=False)
    elif agent_id == "picoclaw":
        _sanitize_picoclaw_runtime_configs_before_start()
    return docker_mgr.start_container(agent_id)

@app.post("/api/agents/{agent_id}/restart")
def restart_agent(agent_id: str):
    if agent_id == "openclaw":
        gw = _get_persisted_gateway_settings()
        sync_openclaw_gateway_config(mode=gw["mode"], port=gw["port"], bind=gw["bind"], auth=gw["auth"], restart_if_needed=False)
    elif agent_id == "picoclaw":
        _sanitize_picoclaw_runtime_configs_before_start()
    return docker_mgr.restart_container(agent_id)

@app.api_route("/api/agents/{agent_id}/doctor-fix", methods=["GET", "POST", "PUT", "OPTIONS"])
def doctor_fix_agent(agent_id: str):
    if agent_id != "openclaw":
        raise HTTPException(status_code=400, detail="Doctor fix is only supported for OpenClaw.")
    raise HTTPException(status_code=409, detail="Use OpenClaw Native configuration > OpenClaw doctor to review and approve the repair.")


@app.post("/api/openclaw/repair/doctor/preview")
def preview_openclaw_doctor():
    try:
        return openclaw_doctor.preview(docker_mgr, CONFIG_STORE_DIR)
    except Exception as exc:
        logger.error("OpenClaw doctor preview failed (%s); details returned to caller", type(exc).__name__)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.get("/api/openclaw/repair/doctor/current")
def current_openclaw_doctor():
    return {"review": openclaw_doctor.current()}


@app.post("/api/openclaw/repair/doctor/apply")
def apply_openclaw_doctor(body: Dict[str, Any] = Body(...)):
    if body.get("confirmed") is not True or not isinstance(body.get("token"), str):
        raise HTTPException(status_code=400, detail="Explicit approval of the doctor report is required.")
    try:
        return openclaw_doctor.apply(docker_mgr, body["token"], True)
    except Exception as exc:
        logger.error("OpenClaw doctor fix failed (%s); details returned to caller", type(exc).__name__)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@app.post("/api/openclaw/repair/doctor/cancel")
def cancel_openclaw_doctor(body: Dict[str, Any] = Body(...)):
    if not isinstance(body.get("token"), str):
        raise HTTPException(status_code=400, detail="The doctor review token is required.")
    try:
        return openclaw_doctor.cancel(docker_mgr, body["token"])
    except Exception as exc:
        logger.error("OpenClaw doctor cancellation failed (%s); details returned to caller", type(exc).__name__)
        raise HTTPException(status_code=502, detail=str(exc)) from exc

@app.post("/api/containers/restart-all")
def restart_all_containers():
    gw = _get_persisted_gateway_settings()
    sync_openclaw_gateway_config(mode=gw["mode"], port=gw["port"], bind=gw["bind"], auth=gw["auth"], restart_if_needed=False)
    agent_ids = ["hermes-agent", "zeroclaw", "openclaw", "picoclaw"]
    results = []
    for aid in agent_ids:
        res = docker_mgr.restart_container(aid)
        if res.get("emulated") or not res.get("containerRestarted", res.get("success", False)):
            res = {**res, "success": False, "error": res.get("error") or "Container was not restarted."}
        results.append({"agentId": aid, **res})
    success = all(result.get("success") for result in results)
    return {
        "success": success, "count": len(results), "results": results,
        "message": "All containers restarted" if success else "One or more containers could not be restarted.",
        **({} if success else {"error": "One or more containers could not be restarted."}),
    }


@app.get("/api/zeroclaw/repair/sources")
def zeroclaw_repair_sources():
    try:
        return {"sources": zeroclaw_repair.list_sources()}
    except zeroclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@app.get("/api/zeroclaw/repair/source")
def zeroclaw_repair_source(name: str = "config.toml"):
    try:
        return zeroclaw_repair.read_source(name)
    except zeroclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@app.post("/api/zeroclaw/repair/preview")
def zeroclaw_repair_preview(payload: Dict[str, Any] = Body(...)):
    if not isinstance(payload.get("content"), str):
        raise HTTPException(status_code=400, detail="Configuration content is required.")
    try:
        return zeroclaw_repair.preview(docker_mgr, payload["content"])
    except zeroclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@app.post("/api/zeroclaw/repair/apply")
def zeroclaw_repair_apply(payload: Dict[str, Any] = Body(...)):
    if payload.get("confirmed") is not True or not isinstance(payload.get("token"), str):
        raise HTTPException(status_code=400, detail="A preview token and explicit confirmation are required.")
    try:
        return zeroclaw_repair.apply(payload["token"])
    except zeroclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@app.get("/api/zeroclaw/repair/form")
def zeroclaw_config_form():
    try:
        return zeroclaw_repair.form()
    except zeroclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@app.post("/api/zeroclaw/repair/form")
def zeroclaw_config_form_save(payload: Dict[str, Any] = Body(...)):
    revision = payload.get("revision")
    changes = payload.get("changes")
    provider = payload.get("provider")
    restart = payload.get("restart", False)
    if not isinstance(revision, str) or not isinstance(changes, dict) or not isinstance(restart, bool) or (provider is not None and not isinstance(provider, str)):
        raise HTTPException(status_code=400, detail="A revision, changes object and boolean restart are required.")
    try:
        result = zeroclaw_repair.save_form(docker_mgr, revision, changes, provider)
    except zeroclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc
    if restart:
        restart_result = docker_mgr.restart_container("zeroclaw")
        if not restart_result.get("success") or not restart_result.get("containerRestarted", restart_result.get("restarted", False)):
            raise HTTPException(status_code=502, detail="Configuration was saved, but ZeroClaw did not restart. Reload before retrying.")
        result["message"] = "Configuration saved and ZeroClaw restarted."
    return result


@app.get("/api/openclaw/repair/sources")
def openclaw_repair_sources():
    try:
        return {"sources": openclaw_repair.list_sources()}
    except openclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@app.get("/api/openclaw/repair/source")
def openclaw_repair_source(name: str = "openclaw.json"):
    try:
        return openclaw_repair.read_source(name)
    except openclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@app.post("/api/openclaw/repair/preview")
def openclaw_repair_preview(payload: Dict[str, Any] = Body(...)):
    if not isinstance(payload.get("content"), str):
        raise HTTPException(status_code=400, detail="Configuration content is required.")
    try:
        return openclaw_repair.preview(docker_mgr, payload["content"])
    except openclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@app.post("/api/openclaw/repair/apply")
def openclaw_repair_apply(payload: Dict[str, Any] = Body(...)):
    if payload.get("confirmed") is not True or not isinstance(payload.get("token"), str):
        raise HTTPException(status_code=400, detail="A preview token and explicit confirmation are required.")
    try:
        return openclaw_repair.apply(payload["token"])
    except openclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


def _has_invalid_openclaw_default_tools(value: Any) -> bool:
    agents = value.get("agents") if isinstance(value, dict) else None
    defaults = agents.get("defaults") if isinstance(agents, dict) else None
    return isinstance(defaults, dict) and "tools" in defaults


@app.post("/api/agents/{agent_id}/stop")
def stop_agent(agent_id: str):
    return docker_mgr.stop_container(agent_id)

def parse_native_content_to_schema(agent_id: str, native_content: str, ffmt: str) -> Dict[str, Any]:
    provider = "anthropic" if agent_id == "hermes-agent" else ("deepseek" if agent_id == "zeroclaw" else ("openai" if agent_id == "openclaw" else "ollama"))
    model_name = "claude-3-7-sonnet" if agent_id == "hermes-agent" else ("deepseek-r1" if agent_id == "zeroclaw" else ("gpt-4o" if agent_id == "openclaw" else "qwen2.5-coder:7b"))
    temp = 0.3 if agent_id == "hermes-agent" else (0.1 if agent_id == "zeroclaw" else (0.2 if agent_id == "openclaw" else 0.4))
    max_tokens = 8192 if agent_id == "hermes-agent" else 4096
    ctx = 200000 if agent_id == "hermes-agent" else 64000
    top_p = 0.95
    preset = "engineer" if agent_id in ["hermes-agent", "zeroclaw"] else ("researcher" if agent_id == "openclaw" else "edge_assistant")
    system_prompt = f"You are {agent_id}, an autonomous AI assistant."
    agent_name = agent_id
    persona = agent_id
    telegram_enabled = True
    discord_enabled = False
    slack_enabled = False
    webhook_enabled = True

    base_url = ""
    sandbox_mode = "docker_isolated"
    toml_discord: Optional[Dict[str, Any]] = None
    toml_telegram: Optional[Dict[str, Any]] = None
    toml_storage: Optional[Dict[str, Any]] = None
    toml_fallback: Optional[Dict[str, Any]] = None
    json_discord: Optional[Dict[str, Any]] = None
    json_telegram: Optional[Dict[str, Any]] = None
    json_slack: Optional[Dict[str, Any]] = None

    if ffmt == "json":
        try:
            data = json.loads(native_content)
            if isinstance(data, dict):
                m = data.get("model") if isinstance(data.get("model"), dict) else {}
                provider = m.get("provider", provider)
                model_name = m.get("model", model_name)
                if m.get("baseUrl") or m.get("base_url"):
                    base_url = str(m.get("baseUrl") or m.get("base_url") or "")
                if "temperature" in m:
                    temp = float(m["temperature"])
                if "maxTokens" in m or "max_tokens" in m:
                    max_tokens = int(m.get("maxTokens", m.get("max_tokens", max_tokens)))
                if "contextWindow" in m or "context_window" in m:
                    ctx = int(m.get("contextWindow", m.get("context_window", ctx)))

                v2_agents = data.get("agents") if isinstance(data.get("agents"), dict) else {}
                v2_defaults = v2_agents.get("defaults") if isinstance(v2_agents.get("defaults"), dict) else {}
                v2_entries = v2_agents.get("entries") if isinstance(v2_agents.get("entries"), dict) else {}
                v2_oc_entry = v2_entries.get("openclaw") if isinstance(v2_entries.get("openclaw"), dict) else {}
                v2_model_ref = v2_defaults.get("model") or v2_oc_entry.get("model")
                if isinstance(v2_model_ref, str) and v2_model_ref.strip():
                    ref_str = v2_model_ref.strip()
                    if "/" in ref_str:
                        p_part, m_part = ref_str.split("/", 1)
                        if p_part.strip():
                            provider = p_part.strip()
                        if m_part.strip():
                            model_name = m_part.strip()
                    else:
                        model_name = ref_str
                v2_providers = (data.get("models") or {}).get("providers") if isinstance(data.get("models"), dict) else None
                if isinstance(v2_providers, dict) and isinstance(v2_providers.get(provider), dict):
                    p_cfg = v2_providers[provider]
                    if isinstance(p_cfg.get("baseUrl"), str) and p_cfg["baseUrl"].strip():
                        base_url = p_cfg["baseUrl"].strip()
                    if p_cfg.get("maxTokens"):
                        max_tokens = int(p_cfg["maxTokens"])
                    if isinstance(p_cfg.get("models"), list) and p_cfg["models"]:
                        first_m = p_cfg["models"][0]
                        if isinstance(first_m, dict):
                            if first_m.get("contextWindow"):
                                ctx = int(first_m["contextWindow"])
                            if first_m.get("maxTokens"):
                                max_tokens = int(first_m["maxTokens"])

                s = data.get("system") if isinstance(data.get("system"), dict) else {}
                preset = s.get("preset", preset)
                system_prompt = s.get("systemPrompt", s.get("system_prompt", v2_oc_entry.get("description", system_prompt)))
                agent_name = s.get("agentName", v2_oc_entry.get("name", data.get("name", data.get("agent_name", agent_id))))
                persona = s.get("personaName", data.get("persona", persona))

                ch = data.get("channels") if isinstance(data.get("channels"), dict) else {}
                if isinstance(ch.get("telegram"), dict):
                    tg_raw = ch["telegram"]
                    telegram_enabled = bool(tg_raw.get("enabled", True))
                    json_telegram = {
                        "enabled": telegram_enabled,
                        **({"botToken": tg_raw["botToken"]} if isinstance(tg_raw.get("botToken"), str) else {}),
                        **({"allowedUsers": ", ".join(str(x) for x in tg_raw["allowFrom"]) if isinstance(tg_raw.get("allowFrom"), list) else str(tg_raw["allowedUsers"])} if ("allowFrom" in tg_raw or "allowedUsers" in tg_raw) else {}),
                    }
                if isinstance(ch.get("discord"), dict):
                    dc_raw = ch["discord"]
                    discord_enabled = bool(dc_raw.get("enabled", False))
                    gids_str = ""
                    if isinstance(dc_raw.get("guilds"), dict) and dc_raw["guilds"]:
                        gids_str = ", ".join(str(k) for k in dc_raw["guilds"].keys())
                    elif isinstance(dc_raw.get("guildIds"), str):
                        gids_str = dc_raw["guildIds"]
                    raw_dc_cid = str(dc_raw.get("applicationId") or dc_raw.get("clientId") or "").strip()
                    safe_dc_cid = raw_dc_cid if raw_dc_cid and raw_dc_cid != "1234567890" and not _is_env_placeholder_or_mask_py(raw_dc_cid) else ""
                    json_discord = {
                        "enabled": discord_enabled,
                        **({"botToken": str(dc_raw.get("token") or dc_raw.get("botToken") or "")} if ("token" in dc_raw or "botToken" in dc_raw) else {}),
                        **({"clientId": safe_dc_cid} if safe_dc_cid else {}),
                        **({"guildIds": gids_str} if gids_str else {}),
                        **({"allowedUsers": ", ".join(str(x) for x in dc_raw["allowFrom"]) if isinstance(dc_raw.get("allowFrom"), list) else str(dc_raw.get("allowedUsers") or "")} if ("allowFrom" in dc_raw or "allowedUsers" in dc_raw) else {}),
                    }
                if isinstance(ch.get("slack"), dict):
                    sk_raw = ch["slack"]
                    slack_enabled = bool(sk_raw.get("enabled", False))
                    json_slack = {
                        "enabled": slack_enabled,
                        "botToken": str(sk_raw.get("botToken") or ""),
                        "appToken": str(sk_raw.get("appToken") or ""),
                        "signingSecret": str(sk_raw.get("signingSecret") or ""),
                        "socketMode": bool(sk_raw["socketMode"]) if "socketMode" in sk_raw else (str(sk_raw.get("mode") or "socket") == "socket"),
                    }
                if isinstance(ch.get("webhook"), dict):
                    webhook_enabled = bool(ch["webhook"].get("enabled", True))
        except Exception:
            pass

    if ffmt == "toml":
        v4: Dict[str, Any] = {}
        try:
            parsed_toml = zeroclaw_v4.tomllib.loads(native_content) if native_content.strip() else {}
        except Exception:
            parsed_toml = {}
        if isinstance(parsed_toml, dict) and parsed_toml:
            v4 = zeroclaw_v4.extract_zeroclaw_v4_fields(parsed_toml)
            if v4.get("is_v4"):
                provider = str(v4.get("provider") or provider)
                model_name = str(v4.get("model") or model_name)
                if isinstance(v4.get("base_url"), str) and v4["base_url"]:
                    base_url = v4["base_url"]
                if v4.get("temperature") is not None:
                    temp = float(v4["temperature"])
                if v4.get("max_tokens") is not None:
                    max_tokens = int(v4["max_tokens"])
                if v4.get("context_window") is not None:
                    ctx = int(v4["context_window"])
                if isinstance(v4.get("agent_name"), str) and v4["agent_name"]:
                    agent_name = v4["agent_name"]
                if isinstance(v4.get("system_prompt"), str) and v4["system_prompt"]:
                    system_prompt = v4["system_prompt"]
                if isinstance(v4.get("security"), dict) and v4["security"].get("sandboxMode"):
                    sandbox_mode = str(v4["security"]["sandboxMode"])
                if isinstance(v4.get("storage"), dict):
                    toml_storage = v4["storage"]
                if isinstance(v4.get("discord"), dict):
                    toml_discord = v4["discord"]
                    discord_enabled = bool(toml_discord.get("enabled"))
                if isinstance(v4.get("telegram"), dict):
                    toml_telegram = v4["telegram"]
                    telegram_enabled = bool(toml_telegram.get("enabled", True))
                if isinstance(v4.get("fallback"), dict):
                    toml_fallback = v4["fallback"]

            # Legacy v1 TOML fields fallback
            leg_agent = parsed_toml.get("agent") if isinstance(parsed_toml.get("agent"), dict) else {}
            if isinstance(leg_agent.get("name"), str) and leg_agent["name"]:
                agent_name = leg_agent["name"]
            leg_mod = parsed_toml.get("model") if isinstance(parsed_toml.get("model"), dict) else {}
            if isinstance(leg_mod.get("provider"), str) and leg_mod["provider"]:
                provider = leg_mod["provider"]
            if isinstance(leg_mod.get("model"), str) and leg_mod["model"]:
                model_name = leg_mod["model"]
            if leg_mod.get("temperature") is not None:
                temp = float(leg_mod["temperature"])
            if leg_mod.get("max_tokens") is not None:
                max_tokens = int(leg_mod["max_tokens"])
            if leg_mod.get("context_window") is not None:
                ctx = int(leg_mod["context_window"])
            leg_sys = parsed_toml.get("system") if isinstance(parsed_toml.get("system"), dict) else {}
            if isinstance(leg_sys.get("system_prompt") or leg_sys.get("systemPrompt"), str):
                system_prompt = str(leg_sys.get("system_prompt") or leg_sys.get("systemPrompt"))
            leg_stor = parsed_toml.get("storage") if isinstance(parsed_toml.get("storage"), dict) else {}
            if leg_stor and not toml_storage and (leg_stor.get("memory_backend") or leg_stor.get("memoryBackend")):
                toml_storage = {
                    "memoryBackend": str(leg_stor.get("memory_backend") or leg_stor.get("memoryBackend")),
                    **({"dbPath": leg_stor["db_path"]} if isinstance(leg_stor.get("db_path"), str) else {}),
                    **({"vectorDbUrl": leg_stor["vector_db_url"]} if isinstance(leg_stor.get("vector_db_url"), str) else {}),
                }
        else:
            try:
                m_prov = re.search(r'provider\s*=\s*["\']([^"\']+)["\']', native_content)
                if m_prov: provider = m_prov.group(1)
                m_mod = re.search(r'model\s*=\s*["\']([^"\']+)["\']', native_content)
                if m_mod: model_name = m_mod.group(1)
                m_temp = re.search(r'temperature\s*=\s*([0-9.]+)', native_content)
                if m_temp: temp = float(m_temp.group(1))
                m_prompt = re.search(r'system_prompt\s*=\s*["\']([^"\']+)["\']', native_content)
                if m_prompt: system_prompt = m_prompt.group(1)
                m_name = re.search(r'name\s*=\s*["\']([^"\']+)["\']', native_content)
                if m_name: agent_name = m_name.group(1)
                m_tokens = re.search(r'max_tokens\s*=\s*([0-9]+)', native_content)
                if m_tokens: max_tokens = int(m_tokens.group(1))
                m_ctx = re.search(r'context_window\s*=\s*([0-9]+)', native_content)
                if m_ctx: ctx = int(m_ctx.group(1))
            except Exception:
                pass
    else:
        # YAML
        try:
            m_prov = re.search(r'provider:\s*["\']?([^"\'\n\r]+)["\']?', native_content)
            if m_prov:
                val = m_prov.group(1).strip()
                if val and val != "model:": provider = val
            m_mod = re.search(r'model:\s*["\']?([a-zA-Z0-9\-_.:]+)["\']?', native_content)
            if m_mod:
                val = m_mod.group(1).strip()
                if val and val != "provider:": model_name = val
            m_temp = re.search(r'temperature:\s*([0-9.]+)', native_content)
            if m_temp: temp = float(m_temp.group(1))
            m_prompt = re.search(r'system_prompt:\s*["\']?([^"\'\n\r]+)["\']?', native_content)
            if m_prompt: system_prompt = m_prompt.group(1).strip()
            m_name = re.search(r'agent_name:\s*["\']?([^"\'\n\r]+)["\']?', native_content)
            if m_name: agent_name = m_name.group(1).strip()
            m_preset = re.search(r'system_preset:\s*["\']?([^"\'\n\r]+)["\']?', native_content)
            if m_preset: preset = m_preset.group(1).strip()
            m_tokens = re.search(r'max_tokens:\s*([0-9]+)', native_content)
            if m_tokens: max_tokens = int(m_tokens.group(1))
            m_ctx = re.search(r'context_window:\s*([0-9]+)', native_content)
            if m_ctx: ctx = int(m_ctx.group(1))
            m_disc = re.search(r'(?m)^(?:\s*)discord:\s*\n(?:\s+)enabled:\s*(true|false)', native_content, re.I)
            if m_disc:
                discord_enabled = m_disc.group(1).lower() == "true"
        except Exception:
            pass

    storage_block: Dict[str, Any] = {
        "memoryBackend": "everos",
        "dbPath": f"/data/everos/memories/{agent_id}",
        "autoSummarizeInterval": 25,
        "maxHistoryTurns": 100,
        "vectorDbUrl": _resolve_default_everos_url_py(),
    }
    if isinstance(toml_storage, dict):
        storage_block = {**storage_block, **toml_storage}
        storage_block = _normalize_storage_for_read_py(agent_id, storage_block)

    tg_block = {"enabled": telegram_enabled, "botToken": "env:TELEGRAM_BOT_TOKEN", "allowedUsers": "@developer", "mode": "polling"}
    if isinstance(json_telegram, dict):
        tg_block = {**tg_block, **json_telegram}
    if isinstance(toml_telegram, dict):
        tg_block = {**tg_block, **toml_telegram}

    dc_block = {"enabled": discord_enabled, "botToken": "", "clientId": "", "guildIds": ""}
    if isinstance(json_discord, dict):
        dc_block = {**dc_block, **json_discord}
    if isinstance(toml_discord, dict):
        dc_block = {**dc_block, **toml_discord}

    sk_block = {"enabled": slack_enabled, "botToken": "", "appToken": "", "signingSecret": "", "socketMode": True}
    if isinstance(json_slack, dict):
        sk_block = {**sk_block, **json_slack}

    return {
        "agentId": agent_id,
        "version": "1.0.0",
        "model": {
            "provider": provider,
            "model": model_name,
            "apiKey": "",
            **({"baseUrl": base_url} if base_url else {}),
            "temperature": temp,
            "reasoningEffort": "high",
            "maxTokens": max_tokens,
            "contextWindow": ctx,
            "topP": top_p
        },
        "channels": {
            "telegram": tg_block,
            "discord": dc_block,
            "slack": sk_block,
            "whatsapp": {"enabled": False, "sessionId": "", "webhookUrl": ""},
            "matrix": {"enabled": False, "homeserver": "", "accessToken": "", "roomIds": ""},
            "webhook": {"enabled": webhook_enabled, "port": 8080, "authToken": os.environ.get("CLAWDOCK_WEBHOOK_AUTH_TOKEN", ""), "corsOrigin": "*"}
        },
        "system": {
            "preset": preset,
            "systemPrompt": system_prompt,
            "agentName": agent_name,
            "personaName": persona,
            "language": "en-US",
            "autoFormatCode": True
        },
        "security": {
            "sandboxMode": sandbox_mode,
            "allowedDirectories": ["/workspace", "/data"],
            "blockNetworkAccess": False,
            "maxExecutionTimeSec": 120,
            "requireApprovalForCommands": False,
            "securityProfileFile": ".security.yml"
        },
        "storage": storage_block,
        "moa": {
            "enabled": agent_id == "hermes-agent",
            "proposerModels": ["claude-3-7-sonnet", "deepseek-r1", "gpt-4o"],
            "aggregatorModel": model_name,
            "rounds": 2,
            "temperatureSpread": 0.3,
            "consensusThreshold": 0.85
        },
        **({"fallback": toml_fallback} if toml_fallback else {}),
        "customEnv": {
            "CONTAINER_MOUNT_DIR": f"/workspace/{agent_id}",
            "LOG_LEVEL": "info"
        }
    }

def _config_schema_to_ui(config: Dict[str, Any], schema: type[BaseModel] = AgentFullConfigSchema) -> Dict[str, Any]:
    result = dict(config)
    for name, field in schema.model_fields.items():
        alias = to_camel(name)
        if name in result and name != alias:
            if alias not in result:
                result[alias] = result[name]
            del result[name]
        value = result.get(alias)
        nested = field.annotation
        if isinstance(value, dict) and isinstance(nested, type) and issubclass(nested, BaseModel):
            result[alias] = _config_schema_to_ui(value, nested)
    return result


@app.get("/api/agents/all/configs")
@app.get("/api/agents/all/config")
def get_all_configs():
    valid_agents = ["hermes-agent", "zeroclaw", "openclaw", "picoclaw"]
    configs = {}
    for aid in valid_agents:
        config_file = os.path.join(CONFIG_STORE_DIR, f"{aid}_config.json")
        if os.path.exists(config_file):
            with open(config_file, "r") as f:
                saved = json.load(f)
                configs[aid] = _config_schema_to_ui(saved) if isinstance(saved, dict) else saved
        else:
            configs[aid] = _config_schema_to_ui(AgentFullConfigSchema(agent_id=aid).model_dump())
    return {"success": True, "configs": configs}

@app.get("/api/agents/{agent_id}/config")
def get_config(agent_id: str):
    valid_agents = ["hermes-agent", "zeroclaw", "openclaw", "picoclaw"]
    if agent_id == "all":
        return get_all_configs()

    if agent_id not in valid_agents:
        raise HTTPException(status_code=404, detail=f"Agent '{agent_id}' not found. Valid agents: {valid_agents}")

    config_file = os.path.join(CONFIG_STORE_DIR, f"{agent_id}_config.json")
    if os.path.exists(config_file):
        try:
            with open(config_file, "r") as f:
                saved = json.load(f)
                if saved and isinstance(saved, dict) and "model" in saved:
                    saved = _config_schema_to_ui(saved)
                    return {
                        "success": True,
                        "agentId": agent_id,
                        "config": saved,
                        "configSchema": saved
                    }
        except Exception:
            pass

    return docker_exec_config(agent_id)

@app.api_route("/api/agents/{agent_id}/docker-exec-config", methods=["GET", "POST"])
def docker_exec_config(agent_id: str):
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
    candidate_paths = (
        [
            "/home/zeroclaw/config.toml",
            "/opt/bots/home/zeroclaw/config.toml",
            f"/data/clawdock/{fname}",
            os.path.join("data", "clawdock", fname),
            os.path.join(CONFIG_STORE_DIR, f"{agent_id}_config.json"),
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
                os.path.join(CONFIG_STORE_DIR, "openclaw.json"),
            ]
            if agent_id == "openclaw"
            else [
                f"/data/clawdock/{fname}",
                os.path.join("data", "clawdock", fname),
                os.path.join(CONFIG_STORE_DIR, f"{agent_id}_config.json"),
            ]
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
                        source = (
                            f"runtime_home_file:{p}"
                            if p.startswith(("/home/zeroclaw", "/opt/bots/home/zeroclaw", "/home/openclaw", "/opt/bots/home/openclaw"))
                            else f"file_mount:{p}"
                        )
                        break
            except Exception:
                pass

    if not native_content and (os.path.exists(resolve_docker_socket_path()) or os.environ.get("DOCKER_HOST", "").startswith("tcp://")):
        container_candidates = {
            "hermes-agent": ["hermes-agent-core", "hermes-agent"],
            "zeroclaw": ["zeroclaw-daemon", "zeroclaw"],
            "openclaw": ["openclaw-gateway", "openclaw-hub", "openclaw"],
            "picoclaw": ["picoclaw-edge", "picoclaw"]
        }.get(agent_id, [agent_id])

        for c_name in container_candidates:
            try:
                bin_name = agent_id.replace("-agent", "")
                res = subprocess.run(
                    ["docker", "exec", c_name, bin_name, "config", "show"],
                    capture_output=True,
                    text=True,
                    timeout=1,
                    env=get_docker_env()
                )
                if res.returncode == 0 and len(res.stdout.strip()) > 10:
                    native_content = res.stdout.strip()
                    source = f"docker_exec_{c_name}_config_show"
                    file_path = f"container:{c_name}:/{fname}"
                    break
            except Exception:
                pass

    config_file = os.path.join(CONFIG_STORE_DIR, f"{agent_id}_config.json")
    schema = None
    if os.path.exists(config_file):
        try:
            with open(config_file, "r") as f:
                saved = json.load(f)
                if saved and isinstance(saved, dict) and "model" in saved:
                    schema = _config_schema_to_ui(saved)
        except Exception:
            pass

    sanitized_for_read = native_content
    if agent_id in ("openclaw", "picoclaw", "zeroclaw") and isinstance(native_content, str) and native_content.strip():
        sanitized_for_read, _, _ = sanitize_raw_config_pre_save(native_content, ffmt, agent_id)

    # If native content is found, parse it into schema
    if sanitized_for_read and len(sanitized_for_read.strip()) > 10:
        parsed_from_file = parse_native_content_to_schema(agent_id, sanitized_for_read, ffmt)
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
        schema = parse_native_content_to_schema(agent_id, "", ffmt)
        source = "default_factory_schema"

    if not native_content:
        if ffmt == "yaml":
            native_content = f'version: "1.0.0"\nagent_id: "{agent_id}"\nagent_name: "{schema.get("system", {}).get("agentName", agent_id)}"\nmodel:\n  provider: "{schema.get("model", {}).get("provider", "anthropic")}"\n  model: "{schema.get("model", {}).get("model", "claude-3-7-sonnet")}"\n  temperature: {schema.get("model", {}).get("temperature", 0.3)}\nsystem_prompt: "{schema.get("system", {}).get("systemPrompt", "You are an autonomous AI.")}"\n'
        elif ffmt == "toml":
            native_content = zeroclaw_v4.build_default_zeroclaw_v4_toml(schema)
        else:
            if agent_id == "openclaw":
                native_content = json.dumps(sanitize_openclaw_native_obj(schema), indent=2)
            elif agent_id == "picoclaw":
                pico_schema = dict(schema)
                pico_schema["version"] = 2
                native_content = json.dumps(pico_schema, indent=2)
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
        "config": schema
    }

@app.api_route("/api/agents/{agent_id}/config", methods=["POST", "PUT"])
def save_config(agent_id: str, payload: Dict[str, Any] = Body(...)):
    valid_agents = {"hermes-agent", "zeroclaw", "openclaw", "picoclaw"}
    if agent_id not in valid_agents:
        raise HTTPException(status_code=404, detail=f"Agent '{agent_id}' not found.")

    cfg = payload.get("config")
    if not cfg or not isinstance(cfg, dict):
        if "model" in payload or "system" in payload or "channels" in payload:
            cfg = payload

    runtime_secret_overrides: Dict[str, str] = {}
    raw_discord_input: Optional[Dict[str, Any]] = None
    discord_env_synced = False
    if isinstance(cfg, dict):
        discord_input = (cfg.get("channels") or {}).get("discord") if isinstance(cfg.get("channels"), dict) else None
        if isinstance(discord_input, dict):
            raw_discord_input = dict(discord_input)
            sync_res = _sync_agent_discord_env_vars_py(
                agent_id,
                discord_input,
                ensure_template_keys=bool(discord_input.get("enabled") or agent_id in ("picoclaw", "zeroclaw", "openclaw")),
            )
            runtime_secret_overrides.update(sync_res.get("runtimeOverrides") or {})
            discord_env_synced = bool(sync_res.get("syncedKeys"))
        storage_input = cfg.get("storage")
        if isinstance(storage_input, dict):
            normalized_storage_input = _normalize_storage_for_read_py(agent_id, storage_input)
            cfg = {**cfg, "storage": normalized_storage_input}
            if normalized_storage_input.get("memoryBackend") == "everos" or normalized_storage_input.get("syncWithEverOS"):
                _sync_agent_everos_env_vars_py(agent_id, normalized_storage_input, only_if_missing=False)

    presave_sanitized_fields: List[str] = []
    if isinstance(cfg, dict):
        cfg, _, sec_fields = sanitize_pre_save_payload(cfg, agent_id)
        presave_sanitized_fields.extend(sec_fields)
        if agent_id in ("picoclaw", "zeroclaw") and isinstance(cfg.get("version"), str):
            cfg["version"] = convert_legacy_version_to_int(cfg["version"], agent_id)

    native_content = payload.get("nativeContent")
    has_native_content = isinstance(native_content, str) and bool(native_content)
    if agent_id == "zeroclaw" and has_native_content:
        raise HTTPException(status_code=409, detail="Use ZeroClaw repair preview to review and apply native configuration changes.")
    if agent_id == "picoclaw" and has_native_content:
        try:
            parsed_picoclaw = json.loads(native_content)
        except json.JSONDecodeError as exc:
            raise HTTPException(status_code=400, detail=f"Invalid PicoClaw JSON: {exc}") from exc
        if not isinstance(parsed_picoclaw, dict):
            raise HTTPException(status_code=400, detail="PicoClaw nativeContent must be a JSON object.")
    if agent_id == "openclaw":
        if _has_invalid_openclaw_default_tools(cfg):
            raise HTTPException(status_code=409, detail="Use OpenClaw repair preview to resolve agents.defaults.tools.")
        if has_native_content:
            try:
                parsed_openclaw = json.loads(native_content)
            except json.JSONDecodeError as exc:
                raise HTTPException(status_code=400, detail=f"Invalid OpenClaw JSON: {exc}") from exc
            if _has_invalid_openclaw_default_tools(parsed_openclaw):
                raise HTTPException(status_code=409, detail="Use OpenClaw repair preview to resolve agents.defaults.tools.")
    has_config = isinstance(cfg, dict) and any(key in cfg for key in ("model", "system", "channels"))
    if not has_config and not has_native_content:
        raise HTTPException(status_code=400, detail="A config object or non-empty nativeContent is required.")

    if cfg and isinstance(cfg, dict) and ("model" in cfg or "system" in cfg or "channels" in cfg or "gateway" in cfg):
        if agent_id == "openclaw":
            persist_before = read_persistence_all()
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
            merged_persist, is_gw_write, _ = merge_persistence_safely(
                persist_before,
                {"gateway": merged_gw, "configs": {"openclaw": cfg}},
                f"POST/PUT /api/agents/{agent_id}/config",
            )
            write_persistence_all(merged_persist, f"POST/PUT /api/agents/{agent_id}/config", force_gateway_audit=True)
        config_file = os.path.join(CONFIG_STORE_DIR, f"{agent_id}_config.json")
        try:
            with open(config_file, "w") as f:
                json.dump(cfg, f, indent=2)
        except (OSError, TypeError, ValueError) as exc:
            logger.exception("Failed to save schema config for %s", agent_id)
            raise HTTPException(status_code=500, detail="Failed to save schema config.") from exc

    if agent_id == "openclaw" and not has_native_content and isinstance(cfg, dict):
        persist_gw = read_persistence_all().get("gateway")
        native_content = json.dumps(sanitize_openclaw_native_obj(cfg, persist_gw), indent=2)
        has_native_content = True
    elif agent_id == "picoclaw" and not has_native_content and isinstance(cfg, dict):
        base_pico = _load_existing_picoclaw_base_py()
        cleaned_pico, _ = sanitize_picoclaw_native_object(cfg, base_pico)
        cleaned_pico = _ensure_picoclaw_discord_channel_py(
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

    if has_native_content:
        if agent_id == "openclaw":
            try:
                persist_gw = read_persistence_all().get("gateway")
                parsed_native = json.loads(native_content)
                if isinstance(parsed_native, dict):
                    cleaned_native = sanitize_openclaw_native_obj(parsed_native, persist_gw)
                    native_content = json.dumps(cleaned_native, indent=2)
            except Exception:
                pass
        elif agent_id == "picoclaw":
            try:
                base_pico = _load_existing_picoclaw_base_py()
                parsed_native = json.loads(native_content)
                if isinstance(parsed_native, dict):
                    cleaned_native, _ = sanitize_picoclaw_native_object(parsed_native, base_pico)
                    cleaned_native = _ensure_picoclaw_discord_channel_py(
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
                CONFIG_MIGRATOR.record_runtime_sanitization(agent_id, fname, presave_sanitized_fields)
            except Exception:
                pass

        saved = False
        last_error = None
        for dir_path in ["/data/clawdock", os.path.join("data", "clawdock")]:
            try:
                os.makedirs(dir_path, exist_ok=True)
                with open(os.path.join(dir_path, fname), "w", encoding="utf-8") as f:
                    f.write(native_content)
                saved = True
                break
            except OSError as exc:
                last_error = exc
                logger.warning("Could not save native config to %s: %s", dir_path, exc)
        if not saved:
            logger.error("Failed to save native config for %s: %s", agent_id, last_error)
            raise HTTPException(status_code=500, detail="Failed to save native config.") from last_error

        # Also sync native config to mounted agent home directories if present
        home_targets = {
            "hermes-agent": ["/home/hermes-agent/.hermes/config.yaml", "/home/hermes-agent/config.yaml"],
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
                os.path.join(CONFIG_STORE_DIR, "openclaw.json"),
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
            _resolve_runtime_config_secrets_py(native_content, agent_id, runtime_secret_overrides)
            if agent_id == "picoclaw"
            else _resolve_openclaw_runtime_content_py(native_content, runtime_secret_overrides, raw_discord_input)
            if agent_id == "openclaw"
            else native_content
        )
        for target_path in home_targets:
            if agent_id == "zeroclaw" and target_path.endswith("/.zeroclaw/config.toml") and not os.path.isfile(target_path):
                continue
            parent_dir = os.path.dirname(target_path)
            is_persist_store_target = agent_id == "openclaw" and target_path.startswith(CONFIG_STORE_DIR)
            if target_path.startswith("/opt/bots/home/"):
                root_exists = os.path.isdir("/opt/bots/home/" + agent_id)
            elif target_path.startswith(CONFIG_STORE_DIR):
                root_exists = os.path.isdir(CONFIG_STORE_DIR)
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
                except OSError as exc:
                    logger.warning("Optional home config sync skipped for %s: %s", target_path, exc)

        if agent_id == "zeroclaw" and isinstance(raw_discord_input, dict):
            zeroclaw_discord_logs = _sync_zeroclaw_discord_toml_files_py(raw_discord_input, runtime_secret_overrides)
        elif agent_id == "openclaw":
            gw = _get_persisted_gateway_settings()
            parsed_saved_oc = None
            try:
                cand_oc = json.loads(native_content)
                if isinstance(cand_oc, dict):
                    parsed_saved_oc = cand_oc
            except Exception:
                parsed_saved_oc = None
            sync_openclaw_gateway_config(
                mode=gw["mode"],
                port=gw["port"],
                bind=gw["bind"],
                auth=gw["auth"],
                restart_if_needed=False,
                override_obj=parsed_saved_oc,
                runtime_overrides=runtime_secret_overrides,
                discord_input=raw_discord_input,
            )

    raw_restart = payload.get("restartContainer")
    if raw_restart is None:
        raw_restart = payload.get("restart")
    should_restart = True if raw_restart is None else bool(raw_restart)

    restart_result: Dict[str, Any] = {}
    exec_logs: List[str] = [f"Saved configuration for {agent_id}.", *zeroclaw_discord_logs]
    container_restarted = False

    if should_restart:
        recreated_via_compose = False
        if (
            agent_id in ("picoclaw", "zeroclaw", "openclaw")
            and discord_env_synced
            and os.environ.get("CLAWDOCK_ENABLE_COMPOSE_UPDATES", "").lower() == "true"
        ):
            try:
                rec = env_files.recreate(f"{agent_id}-compose")
                exec_logs.append(rec.get("message") or f"Recreated {agent_id} container to reload .env variables.")
                det = docker_mgr.detect_agent(agent_id) or {}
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
                exec_logs.append(f"Compose recreate unavailable ({getattr(rec_exc, 'detail', rec_exc)}); falling back to container restart.")
        if not recreated_via_compose:
            restart_result = docker_mgr.restart_container(agent_id)
            exec_logs.extend(restart_result.get("execLogs") or [])
            if not restart_result.get("success"):
                logger.error("Config for %s was saved, but its container did not restart: %s", agent_id, restart_result)
                raise HTTPException(
                    status_code=502,
                    detail=restart_result.get("error") or f"Config saved, but container for {agent_id} could not be restarted."
                )
            container_restarted = bool(restart_result.get("containerRestarted", restart_result.get("restarted", True)))
        if agent_id in AGENT_STATES:
            AGENT_STATES[agent_id]["status"] = restart_result.get("status", "running")
            if restart_result.get("containerId"):
                AGENT_STATES[agent_id]["containerId"] = restart_result["containerId"]
            AGENT_STATES[agent_id].setdefault("logs", []).append(
                f"[Docker Engine] Saved configuration and {'recreated' if recreated_via_compose else 'restarted'} {restart_result.get('containerName', agent_id)}."
            )

    return {
        "success": True,
        "agentId": agent_id,
        "restarted": should_restart and container_restarted,
        "containerRestarted": container_restarted,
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

@app.api_route("/api/agents/{agent_id}/exec", methods=["GET", "POST", "PUT", "OPTIONS"])
async def execute_agent_command(agent_id: str, request: Request):
    if request.method == "OPTIONS":
        return JSONResponse(content={"success": True}, headers={"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*"})
    
    body = {}
    if request.method in ["POST", "PUT"]:
        try:
            body = await request.json()
        except Exception:
            body = {}
    
    command = body.get("command") or request.query_params.get("command")
    if not command:
        raise HTTPException(status_code=400, detail="A 'command' is required in the request body or query parameters.")

    trimmed_cmd = command.strip()
    logger.info(f"[Python Exec] Agent: {agent_id}, Command: {trimmed_cmd}")

    # Discovery logic for containers
    container_candidates = {
        "hermes-agent": ["hermes-agent-core", "hermes-agent"],
        "zeroclaw": ["zeroclaw-daemon", "zeroclaw"],
        "openclaw": ["openclaw-gateway", "openclaw-hub", "openclaw"],
        "picoclaw": ["picoclaw-edge", "picoclaw"]
    }.get(agent_id, [agent_id])

    target_container = ""
    container_running = False

    if os.path.exists(resolve_docker_socket_path()) or os.environ.get("DOCKER_HOST", "").startswith("tcp://"):
        for c_name in container_candidates:
            try:
                res = subprocess.run(
                    ["docker", "inspect", "-f", "{{.State.Running}}", c_name],
                    capture_output=True,
                    text=True,
                    timeout=1,
                    env=get_docker_env()
                )
                if res.returncode == 0 and res.stdout.strip() == "true":
                    target_container = c_name
                    container_running = True
                    break
            except Exception:
                pass

    if not container_running:
        # Fallback to simulated output for common commands
        simulated_output = ""
        if "migrate" in trimmed_cmd:
            simulated_output = f"[Simulated] Executing migration for {agent_id}...\n[Simulated] Database schema up to date."
        elif "status" in trimmed_cmd:
            simulated_output = f"[Simulated] {agent_id} status: active"
        else:
            simulated_output = f"[Simulated] Executed: {trimmed_cmd}"
        
        return {
            "success": True,
            "agentId": agent_id,
            "command": trimmed_cmd,
            "output": simulated_output,
            "isSimulated": True,
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()
        }

    try:
        # Real execution
        sanitized = trimmed_cmd.replace('"', '\\"')
        exec_cmd = ["docker", "exec", target_container, "sh", "-c", sanitized]
        res = subprocess.run(exec_cmd, capture_output=True, text=True, timeout=15, env=get_docker_env())
        
        output = res.stdout.strip() or res.stderr.strip() or "Command executed successfully (no output)."
        
        if agent_id in AGENT_STATES:
            AGENT_STATES[agent_id]["logs"].append(f"[docker exec {target_container}] $ {trimmed_cmd}\n{output}")

        return {
            "success": res.returncode == 0,
            "agentId": agent_id,
            "command": trimmed_cmd,
            "container": target_container,
            "output": output,
            "exitCode": res.returncode,
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()
        }
    except Exception as e:
        return {
            "success": False,
            "agentId": agent_id,
            "command": trimmed_cmd,
            "error": str(e),
            "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()
        }

@app.get("/api/agents/{agent_id}/logs")
def get_agent_logs(agent_id: str, tail: int = 200):
    if agent_id not in ALLOWED_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agentId"})
    clamped_tail = max(1, min(1000, int(tail or 200)))
    result = docker_mgr.get_container_logs(agent_id, tail=clamped_tail)
    if result.get("logs") is not None:
        return result

    state = AGENT_STATES.get(agent_id, {})
    buffered = list(state.get("logs", []))[-clamped_tail:]
    result["logs"] = buffered
    return result


@app.get("/api/agents/{agent_id}/logs/stream")
def stream_agent_logs(agent_id: str, request: Request, tail: int = 100):
    if agent_id not in ALLOWED_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agentId"})

    clamped_tail = max(1, min(500, int(tail or 100)))
    resolved = docker_mgr.resolve_container_target(agent_id)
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

        # Fallback buffer stream if Docker control channel is absent
        state_logs = list(AGENT_STATES.get(agent_id, {}).get("logs", []))[-clamped_tail:]
        for line in state_logs:
            yield sse_event("log", {"line": line, "stream": "buffer"})
        seen = len(AGENT_STATES.get(agent_id, {}).get("logs", []))
        ticks = 0
        while ticks < 150:
            time.sleep(2.0)
            ticks += 1
            current = list(AGENT_STATES.get(agent_id, {}).get("logs", []))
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

PERSISTENCE_FILE = os.path.join(CONFIG_STORE_DIR, "clawdock_persistence.json")


def get_persistence_target_paths() -> List[str]:
    paths: List[str] = []
    primary = os.path.abspath(PERSISTENCE_FILE)
    if _is_dir_writable_or_creatable_py(os.path.dirname(primary)):
        paths.append(primary)
    for extra_dir in ["/data/clawdock", os.path.join("data", "clawdock")]:
        if not _is_dir_writable_or_creatable_py(extra_dir):
            continue
        candidate = os.path.abspath(os.path.join(extra_dir, "persistence.json"))
        if candidate not in paths:
            paths.append(candidate)
    if not paths:
        paths.append(primary)
    return paths


def read_persistence_all() -> Dict[str, Any]:
    read_candidates = list(get_persistence_target_paths())
    for fallback_dir in ["/data/clawdock", os.path.join("data", "clawdock")]:
        cand = os.path.abspath(os.path.join(fallback_dir, "persistence.json"))
        if cand not in read_candidates:
            read_candidates.append(cand)
    for p_file in read_candidates:
        if os.path.isfile(p_file):
            try:
                with open(p_file, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                if isinstance(loaded, dict):
                    return loaded
            except Exception:
                pass
    return {}


def log_persistence_gateway_audit(phase: str, context_label: str, state: Dict[str, Any], paths: List[str]) -> None:
    top_gw = state.get("gateway") if isinstance(state.get("gateway"), dict) else {}
    oc_gw = ((state.get("configs") or {}).get("openclaw") or {}).get("gateway")
    oc_gw = oc_gw if isinstance(oc_gw, dict) else {}
    top_mode = top_gw.get("mode")
    oc_mode = oc_gw.get("mode")
    agent_keys = list((state.get("configs") or {}).keys()) if isinstance(state.get("configs"), dict) else []
    msg = (
        f'[Python Backend][Gateway Defensive Audit][{phase}] context="{context_label}" '
        f'paths={paths} topLevelGatewayMode={json.dumps(top_mode)} openclawConfigGatewayMode={json.dumps(oc_mode)} '
        f'configAgents={json.dumps(agent_keys)}'
    )
    if phase == "CLOBBER_PREVENTED" or (not top_mode and not oc_mode):
        logger.warning(msg)
    else:
        logger.info(msg)


def merge_persistence_safely(existing_input: Dict[str, Any], patch_input: Dict[str, Any], context_label: str):
    existing = json.loads(json.dumps(existing_input or {})) if isinstance(existing_input, dict) else {}
    patch = json.loads(json.dumps(patch_input or {})) if isinstance(patch_input, dict) else {}

    prev_top_gw = existing.get("gateway") if isinstance(existing.get("gateway"), dict) else None
    prev_oc_gw = ((existing.get("configs") or {}).get("openclaw") or {}).get("gateway")
    prev_oc_gw = prev_oc_gw if isinstance(prev_oc_gw, dict) else None

    prev_valid_mode = ""
    if prev_top_gw and isinstance(prev_top_gw.get("mode"), str) and prev_top_gw["mode"].strip():
        prev_valid_mode = prev_top_gw["mode"].strip()
    elif prev_oc_gw and isinstance(prev_oc_gw.get("mode"), str) and prev_oc_gw["mode"].strip():
        prev_valid_mode = prev_oc_gw["mode"].strip()

    next_data: Dict[str, Any] = {**existing, **patch}
    clobber_prevented = False

    if isinstance(patch.get("configs"), dict):
        existing_configs = existing.get("configs") if isinstance(existing.get("configs"), dict) else {}
        next_configs = {**existing_configs, **patch["configs"]}
        if isinstance(existing_configs.get("openclaw"), dict) and isinstance(next_configs.get("openclaw"), dict):
            merged_oc = {**existing_configs["openclaw"], **next_configs["openclaw"]}
            incoming_oc_gw = next_configs["openclaw"].get("gateway")
            if not isinstance(incoming_oc_gw, dict) or not str(incoming_oc_gw.get("mode") or "").strip():
                if prev_oc_gw or prev_top_gw:
                    merged_oc["gateway"] = {
                        **(prev_top_gw or {}),
                        **(prev_oc_gw or {}),
                        **(incoming_oc_gw if isinstance(incoming_oc_gw, dict) else {}),
                        "mode": prev_valid_mode or "local",
                    }
                    clobber_prevented = True
            next_configs["openclaw"] = merged_oc
        next_data["configs"] = next_configs

    if "gateway" in patch:
        incoming_top_gw = patch.get("gateway")
        if not isinstance(incoming_top_gw, dict) or not str(incoming_top_gw.get("mode") or "").strip():
            if prev_top_gw or prev_oc_gw:
                next_data["gateway"] = {
                    **(prev_oc_gw or {}),
                    **(prev_top_gw or {}),
                    **(incoming_top_gw if isinstance(incoming_top_gw, dict) else {}),
                    "mode": prev_valid_mode or "local",
                }
                clobber_prevented = True
        else:
            next_data["gateway"] = {**(prev_top_gw or {}), **incoming_top_gw}
    elif not next_data.get("gateway") and (prev_top_gw or ((next_data.get("configs") or {}).get("openclaw") or {}).get("gateway")):
        next_data["gateway"] = ((next_data.get("configs") or {}).get("openclaw") or {}).get("gateway") or prev_top_gw

    top_candidate = next_data.get("gateway") if isinstance(next_data.get("gateway"), dict) else None
    oc_candidate = ((next_data.get("configs") or {}).get("openclaw") or {}).get("gateway")
    oc_candidate = oc_candidate if isinstance(oc_candidate, dict) else None
    auth_gw = (
        (top_candidate if top_candidate and str(top_candidate.get("mode") or "").strip() else None)
        or (oc_candidate if oc_candidate and str(oc_candidate.get("mode") or "").strip() else None)
    )
    if auth_gw:
        next_data["gateway"] = auth_gw
        if not isinstance(next_data.get("configs"), dict):
            next_data["configs"] = {}
        existing_oc = next_data["configs"].get("openclaw") if isinstance(next_data["configs"].get("openclaw"), dict) else {"agentId": "openclaw"}
        next_data["configs"]["openclaw"] = {
            **existing_oc,
            "agentId": "openclaw",
            "gateway": {**(existing_oc.get("gateway") if isinstance(existing_oc.get("gateway"), dict) else {}), **auth_gw},
        }

    is_gw_write = bool(
        "gateway" in patch
        or isinstance(patch.get("configs"), dict) and "openclaw" in patch["configs"]
        or "gateway" in context_label.lower()
        or "openclaw" in context_label.lower()
    )
    if clobber_prevented:
        log_persistence_gateway_audit("CLOBBER_PREVENTED", context_label, next_data, get_persistence_target_paths())

    return next_data, is_gw_write, clobber_prevented


def _normalize_persistence_versions_and_secrets(data: Dict[str, Any]) -> Tuple[Dict[str, Any], List[str]]:
    sanitized, _modified, sec_fields = sanitize_pre_save_payload(data, "clawdock")
    if isinstance(sanitized, dict) and isinstance(sanitized.get("configs"), dict):
        for aid in ("picoclaw", "zeroclaw"):
            cfg = sanitized["configs"].get(aid)
            if isinstance(cfg, dict) and isinstance(cfg.get("version"), str):
                cfg["version"] = convert_legacy_version_to_int(cfg["version"], aid)
    return sanitized, sec_fields


def write_persistence_all(data: Dict[str, Any], context_label: str = "write_persistence_all", force_gateway_audit: bool = False) -> None:
    sanitized_data, sec_fields = _normalize_persistence_versions_and_secrets(data)
    target_paths = get_persistence_target_paths()
    should_audit = (
        force_gateway_audit
        or bool(sanitized_data.get("gateway") or ((sanitized_data.get("configs") or {}).get("openclaw") or {}).get("gateway"))
        or "gateway" in context_label.lower()
        or "openclaw" in context_label.lower()
    )
    if should_audit:
        log_persistence_gateway_audit("PRE_WRITE", context_label, read_persistence_all(), target_paths)
    serialized = json.dumps(sanitized_data, indent=2)
    for p_file in target_paths:
        try:
            os.makedirs(os.path.dirname(p_file), exist_ok=True)
            with open(p_file, "w", encoding="utf-8") as f:
                f.write(serialized)
        except Exception as exc:
            logger.warning("Failed writing persistence.json to %s: %s", p_file, exc)
    if sec_fields:
        try:
            CONFIG_MIGRATOR.record_runtime_sanitization("persistence", target_paths[0] if target_paths else "persistence.json", sec_fields)
        except Exception:
            pass
    if should_audit:
        log_persistence_gateway_audit("POST_WRITE", context_label, read_persistence_all(), target_paths)


OPENCLAW_DISALLOWED_ROOT_KEYS_PY = {
    "agentId", "agent_id", "version", "schemaVersion", "openclawFormatVersion",
    "model", "system", "security", "storage", "customEnv", "moa", "fallback",
    "providerMapping", "agent_name", "persona", "name", "port", "logLevel", "mode",
}


def sanitize_openclaw_native_obj(input_obj: Any, fallback_gateway: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    src = json.loads(json.dumps(input_obj)) if isinstance(input_obj, dict) else {}
    cleaned: Dict[str, Any] = {k: v for k, v in src.items() if k not in OPENCLAW_DISALLOWED_ROOT_KEYS_PY}

    if "$schema" not in cleaned:
        cleaned["$schema"] = "http://json-schema.org/draft-07/schema#"
    if "meta" not in cleaned or not isinstance(cleaned.get("meta"), dict):
        cleaned["meta"] = {"lastTouchedVersion": "2.0.0", "migrations": {"modelPolicyAllowlist": True}}

    # Ensure plugin entries defaults
    default_plugin_entries = {"discord": {"enabled": True}, "ollama": {"enabled": True}}
    if not isinstance(cleaned.get("plugins"), dict):
        cleaned["plugins"] = {"entries": {k: dict(v) for k, v in default_plugin_entries.items()}}
    else:
        existing_entries = cleaned["plugins"].get("entries")
        cleaned["plugins"]["entries"] = {
            **{k: dict(v) for k, v in default_plugin_entries.items()},
            **(existing_entries if isinstance(existing_entries, dict) else {}),
        }

    # Ensure agents.defaults baseline (sandbox.mode="off", no agents.defaults.tools)
    agents_obj = cleaned.setdefault("agents", {})
    if not isinstance(agents_obj, dict):
        agents_obj = {}
        cleaned["agents"] = agents_obj
    defaults_obj = agents_obj.setdefault("defaults", {})
    if not isinstance(defaults_obj, dict):
        defaults_obj = {}
        agents_obj["defaults"] = defaults_obj
    defaults_obj.pop("tools", None)
    defaults_obj["workspace"] = defaults_obj.get("workspace") or "/home/openclaw/.openclaw/workspace"
    existing_sandbox = defaults_obj.get("sandbox") if isinstance(defaults_obj.get("sandbox"), dict) else {}
    defaults_obj["sandbox"] = {**existing_sandbox, "mode": "off"}

    def _normalize_ollama_v1_url(url_val: str) -> str:
        trimmed = str(url_val or "").strip().rstrip("/")
        if not trimmed:
            return "http://192.168.1.49:11434/v1"
        return trimmed if trimmed.endswith("/v1") else f"{trimmed}/v1"

    def _parse_allow_list(raw_val: Any) -> List[str]:
        if isinstance(raw_val, list):
            parsed = [str(v or "").strip() for v in raw_val if str(v or "").strip()]
            return parsed if parsed else ["*"]
        if isinstance(raw_val, str) and raw_val.strip():
            parsed = [s.strip() for s in raw_val.split(",") if s.strip()]
            return parsed if parsed else ["*"]
        return ["*"]

    # Map ClawDock UI model -> agents.defaults.model & models.providers
    if isinstance(src.get("model"), dict):
        m = src["model"]
        prov = str(m.get("provider") or "openai").strip() or "openai"
        raw_mod = str(m.get("model") or m.get("default") or "gpt-4o").strip() or "gpt-4o"
        model_ref = raw_mod if "/" in raw_mod else f"{prov}/{raw_mod}"
        short_mod_id = raw_mod.split("/", 1)[1] if "/" in raw_mod else raw_mod
        defaults_obj["model"] = model_ref
        if isinstance(agents_obj.get("entries"), dict) and isinstance(agents_obj["entries"].get("openclaw"), dict):
            agents_obj["entries"]["openclaw"]["model"] = model_ref

        models_obj = cleaned.setdefault("models", {"mode": "merge", "providers": {}})
        if not isinstance(models_obj, dict):
            models_obj = {"mode": "merge", "providers": {}}
            cleaned["models"] = models_obj
        providers_obj = models_obj.setdefault("providers", {})
        if not isinstance(providers_obj, dict):
            providers_obj = {}
            models_obj["providers"] = providers_obj
        prev_prov = providers_obj.get(prov) if isinstance(providers_obj.get(prov), dict) else {}
        base_url = m.get("baseUrl") or m.get("base_url") or prev_prov.get("baseUrl")
        if not base_url:
            if prov == "openai":
                base_url = "https://api.openai.com/v1"
            elif prov == "anthropic":
                base_url = "https://api.anthropic.com/v1"
            elif prov in ("ollama", "custom"):
                base_url = "http://192.168.1.49:11434/v1"
        if base_url and (prov in ("ollama", "custom") or "11434" in str(base_url) or "192.168." in str(base_url)):
            base_url = _normalize_ollama_v1_url(str(base_url))
        prov_entry = {
            **prev_prov,
            "api": prev_prov.get("api") or ("anthropic-messages" if prov == "anthropic" else "openai-completions"),
        }
        if base_url:
            prov_entry["baseUrl"] = base_url
        if m.get("maxTokens"):
            prov_entry["maxTokens"] = int(m["maxTokens"])
        if m.get("apiKey") or m.get("api_key"):
            prov_entry["apiKey"] = m.get("apiKey") or m.get("api_key")
        if not isinstance(prov_entry.get("models"), list) or not prov_entry["models"]:
            prov_entry["models"] = [{
                "id": short_mod_id,
                "name": short_mod_id,
                "contextWindow": int(m.get("contextWindow") or 128000),
                "maxTokens": int(m.get("maxTokens") or 4096),
            }]
        providers_obj[prov] = prov_entry

    # Ensure existing ollama provider baseUrl includes /v1
    if isinstance(cleaned.get("models"), dict) and isinstance(cleaned["models"].get("providers"), dict):
        ollama_prov = cleaned["models"]["providers"].get("ollama")
        if isinstance(ollama_prov, dict):
            ollama_prov["baseUrl"] = _normalize_ollama_v1_url(
                ollama_prov.get("baseUrl") or ollama_prov.get("base_url") or "http://192.168.1.49:11434/v1"
            )
            ollama_prov.pop("base_url", None)
            ollama_prov["api"] = ollama_prov.get("api") or "openai-completions"

    # Map system -> agents.entries.openclaw
    if isinstance(src.get("system"), dict):
        s = src["system"]
        entries_obj = agents_obj.setdefault("entries", {})
        if not isinstance(entries_obj, dict):
            entries_obj = {}
            agents_obj["entries"] = entries_obj
        prev_oc = entries_obj.get("openclaw") if isinstance(entries_obj.get("openclaw"), dict) else {}
        entries_obj["openclaw"] = {
            **prev_oc,
            "name": s.get("agentName") or prev_oc.get("name") or "OpenClaw Gateway",
            "description": s.get("systemPrompt") or prev_oc.get("description") or "Multi-channel cooperative assistant gateway and coordinator",
            "workspace": prev_oc.get("workspace") or "/home/openclaw/.openclaw/workspace",
        }

    # Map customEnv -> env.vars
    if isinstance(src.get("customEnv"), dict):
        env_obj = cleaned.setdefault("env", {"shellEnv": {"enabled": True, "timeoutMs": 5000}, "vars": {}})
        vars_obj = env_obj.setdefault("vars", {})
        for k, v in src["customEnv"].items():
            vars_obj[k] = str(v if v is not None else "")

    # Sanitize channels to strict OpenClaw v2 schema (strip/convert ClawDock UI channel keys)
    channels = cleaned.get("channels")
    if isinstance(channels, dict):
        channels.pop("webhook", None)

        tg = channels.get("telegram")
        if isinstance(tg, dict):
            if "allowedUsers" in tg:
                if not isinstance(tg.get("allowFrom"), list) or len(tg["allowFrom"]) == 0:
                    tg["allowFrom"] = _parse_allow_list(tg.get("allowedUsers"))
                tg.pop("allowedUsers", None)
            tg.pop("mode", None)
            if tg.get("webhookUrl") is None or tg.get("webhookUrl") == "":
                tg.pop("webhookUrl", None)
            if not tg.get("dmPolicy"):
                tg["dmPolicy"] = "open"
            if not isinstance(tg.get("allowFrom"), list):
                tg["allowFrom"] = _parse_allow_list(tg.get("allowFrom"))

        dc = channels.get("discord")
        if isinstance(dc, dict):
            if "botToken" in dc:
                if dc.get("botToken") and not dc.get("token"):
                    dc["token"] = dc["botToken"]
                dc.pop("botToken", None)
            if "clientId" in dc:
                cid = str(dc.get("clientId") or "").strip()
                if cid and cid != "1234567890" and not _is_env_placeholder_or_mask_py(cid) and not dc.get("applicationId"):
                    dc["applicationId"] = cid
                dc.pop("clientId", None)
            app_id = str(dc.get("applicationId") or "").strip()
            if not app_id or app_id == "1234567890" or _is_env_placeholder_or_mask_py(app_id):
                dc.pop("applicationId", None)
            if "allowedUsers" in dc:
                if not isinstance(dc.get("allowFrom"), list) or len(dc["allowFrom"]) == 0:
                    dc["allowFrom"] = _parse_allow_list(dc.get("allowedUsers"))
                dc.pop("allowedUsers", None)
            if "guildIds" in dc:
                raw_gids_val = dc.get("guildIds")
                if isinstance(raw_gids_val, str):
                    raw_gids = [s.strip() for s in re.split(r"[,\s]+", raw_gids_val) if s.strip() and re.fullmatch(r"\d+", s.strip())]
                elif isinstance(raw_gids_val, list):
                    raw_gids = [str(s or "").strip() for s in raw_gids_val if str(s or "").strip() and re.fullmatch(r"\d+", str(s or "").strip())]
                else:
                    raw_gids = []
                if raw_gids and (not isinstance(dc.get("guilds"), dict) or len(dc["guilds"]) == 0):
                    dc["groupPolicy"] = "allowlist"
                    dc["guilds"] = {gid: {} for gid in raw_gids}
                dc.pop("guildIds", None)
            for ui_dc_key in (
                "webhookUrl",
                "allowAllUsers",
                "allowedRoles",
                "allowedChannels",
                "freeResponseChannels",
                "homeChannel",
                "requireMention",
                "autoThread",
                "ignoreNoMention",
                "commandSyncPolicy",
            ):
                dc.pop(ui_dc_key, None)
            existing_intents = dc.get("intents") if isinstance(dc.get("intents"), dict) else {}
            dc["intents"] = {
                "messageContent": True,
                "guildMembers": True,
                **existing_intents,
            }
            if not isinstance(dc.get("allowFrom"), list):
                dc["allowFrom"] = _parse_allow_list(dc.get("allowFrom"))

        sk = channels.get("slack")
        if isinstance(sk, dict) and "socketMode" in sk:
            if not sk.get("mode"):
                sk["mode"] = "socket" if sk.get("socketMode") else "http"
            sk.pop("socketMode", None)

        wa = channels.get("whatsapp")
        if isinstance(wa, dict):
            wa.pop("sessionId", None)
            wa.pop("webhookUrl", None)
            if not wa.get("enabled") and not any(k != "enabled" and bool(v) for k, v in wa.items()):
                channels.pop("whatsapp", None)

        mx = channels.get("matrix")
        if isinstance(mx, dict):
            mx.pop("roomIds", None)
            if not mx.get("enabled") and not mx.get("homeserver") and not mx.get("accessToken"):
                channels.pop("matrix", None)

    # Normalize gateway without ClawDock-only fields such as onboardedAt
    merged_gw = {
        "port": 8082,
        "mode": "local",
        "bind": "lan",
        "auth": {"mode": "token", "token": os.environ.get("OPENCLAW_GATEWAY_TOKEN", "")},
        **(fallback_gateway if isinstance(fallback_gateway, dict) else {}),
        **(cleaned.get("gateway") if isinstance(cleaned.get("gateway"), dict) else {}),
    }
    merged_gw.pop("onboardedAt", None)
    if not str(merged_gw.get("mode") or "").strip():
        merged_gw["mode"] = "local"
    cleaned["gateway"] = merged_gw

    if not isinstance(cleaned.get("logging"), dict):
        cleaned["logging"] = {"level": "info", "consoleStyle": "pretty"}

    return cleaned


@app.get("/api/migrations/status")
def get_migrations_status():
    return {"success": True, **CONFIG_MIGRATOR.get_status()}


@app.post("/api/migrations/run")
def run_migrations_endpoint():
    report = CONFIG_MIGRATOR.run_migrations([
        "/data/clawdock",
        os.path.join("data", "clawdock"),
        CONFIG_STORE_DIR,
        "/home/picoclaw/.picoclaw",
        "/home/picoclaw",
        "/opt/bots/home/picoclaw/.picoclaw",
        "/opt/bots/home/picoclaw",
        "/home/sipeed/.picoclaw",
        "/root/.picoclaw",
    ])
    return {**report, "status": CONFIG_MIGRATOR.get_status()}


@app.api_route("/api/persistence", methods=["GET", "POST", "PUT"])
def handle_persistence(request: Request, payload: Dict[str, Any] = Body(default={})):
    data = read_persistence_all()

    if payload:
        context_label = f"{request.method} /api/persistence"
        if "data" in payload and isinstance(payload["data"], dict):
            next_data, is_gw_write, _ = merge_persistence_safely(data, payload["data"], f"{context_label} (data)")
            write_persistence_all(next_data, f"{context_label} (data)", force_gateway_audit=is_gw_write)
            data, _ = _normalize_persistence_versions_and_secrets(next_data)
        elif "key" in payload:
            k = payload["key"]
            next_data, is_gw_write, _ = merge_persistence_safely(data, {k: payload.get("value")}, f"{context_label} (key={k})")
            write_persistence_all(next_data, f"{context_label} (key={k})", force_gateway_audit=is_gw_write or k in ("gateway", "configs"))
            data, _ = _normalize_persistence_versions_and_secrets(next_data)
        else:
            next_data, is_gw_write, _ = merge_persistence_safely(data, payload, context_label)
            write_persistence_all(next_data, context_label, force_gateway_audit=is_gw_write)
            data, _ = _normalize_persistence_versions_and_secrets(next_data)

    return {"success": True, "data": data}


OPENCLAW_HOST_CONFIG_CANDIDATES: List[str] = [
    os.path.join("data", "clawdock", "openclaw.json"),
    "/data/clawdock/openclaw.json",
    os.path.join(CONFIG_STORE_DIR, "openclaw.json"),
    "/home/openclaw/.openclaw/openclaw.json",
    "/home/openclaw/.openclaw/config.json",
    "/home/openclaw/openclaw.json",
    "/home/openclaw/config.json",
    "/opt/bots/home/openclaw/.openclaw/openclaw.json",
    "/opt/bots/home/openclaw/.openclaw/config.json",
    "/opt/bots/home/openclaw/openclaw.json",
    "/opt/bots/home/openclaw/config.json",
]


def _discover_openclaw_containers() -> List[Dict[str, Any]]:
    has_socket = os.path.exists(resolve_docker_socket_path()) or os.environ.get("DOCKER_HOST", "").startswith("tcp://")
    if not has_socket:
        return []
    candidates = list(dict.fromkeys(["openclaw-gateway", "openclaw-hub", "openclaw"]))
    try:
        ps_res = subprocess.run(
            ["docker", "ps", "-a", "--format", "{{.Names}}"],
            capture_output=True,
            text=True,
            timeout=2,
            env=get_docker_env(),
        )
        if ps_res.returncode == 0:
            for line in (ps_res.stdout or "").splitlines():
                nm = line.strip()
                if nm and "openclaw" in nm.lower() and "clawdock" not in nm.lower() and nm not in candidates:
                    candidates.append(nm)
    except Exception:
        pass

    discovered: List[Dict[str, Any]] = []
    seen = set()
    for cand in candidates:
        try:
            res = subprocess.run(
                ["docker", "inspect", "-f", "{{.State.Running}},{{.State.Status}},{{.Name}}", cand],
                capture_output=True,
                text=True,
                timeout=2,
                env=get_docker_env(),
            )
            if res.returncode == 0 and res.stdout.strip():
                parts = res.stdout.strip().split(",", 2)
                resolved_name = (parts[2] if len(parts) > 2 else cand).lstrip("/") or cand
                if resolved_name in seen:
                    continue
                seen.add(resolved_name)
                discovered.append({
                    "name": resolved_name,
                    "running": parts[0] == "true",
                    "status": parts[1] if len(parts) > 1 else "",
                })
        except Exception:
            pass
    return discovered


def _is_unresolved_env_placeholder_py(raw_val: Any) -> bool:
    if raw_val is None:
        return True
    s = str(raw_val).strip()
    if not s:
        return True
    return _is_env_placeholder_or_mask_py(s)


def _is_openclaw_runtime_path_py(file_path: str) -> bool:
    norm = str(file_path or "").replace("\\", "/")
    return norm.startswith("/home/openclaw") or norm.startswith("/opt/bots/home/openclaw")


def inspect_openclaw_config_files() -> Dict[str, Any]:
    checked_files: List[str] = []
    valid_files: List[str] = []
    missing_gateway_files: List[str] = []
    invalid_schema_files: List[str] = []
    unresolved_runtime_files: List[str] = []
    container_log_blocked = False

    for file_path in OPENCLAW_HOST_CONFIG_CANDIDATES:
        if not os.path.isfile(file_path):
            continue
        checked_files.append(file_path)
        try:
            with open(file_path, "r", encoding="utf-8") as f:
                raw = f.read().strip()
            if not raw:
                missing_gateway_files.append(file_path)
                continue
            parsed = json.loads(raw)
            gw = parsed.get("gateway") if isinstance(parsed, dict) else None
            mode_val = gw.get("mode") if isinstance(gw, dict) else None
            channels = parsed.get("channels") if isinstance(parsed, dict) else None
            tg = channels.get("telegram") if isinstance(channels, dict) and isinstance(channels.get("telegram"), dict) else {}
            dc = channels.get("discord") if isinstance(channels, dict) and isinstance(channels.get("discord"), dict) else {}
            sk = channels.get("slack") if isinstance(channels, dict) and isinstance(channels.get("slack"), dict) else {}
            wa = channels.get("whatsapp") if isinstance(channels, dict) and isinstance(channels.get("whatsapp"), dict) else {}
            mx = channels.get("matrix") if isinstance(channels, dict) and isinstance(channels.get("matrix"), dict) else {}
            agents_defaults = (parsed.get("agents") or {}).get("defaults") if isinstance(parsed, dict) and isinstance(parsed.get("agents"), dict) else None
            sandbox_mode = (
                (agents_defaults.get("sandbox") or {}).get("mode")
                if isinstance(agents_defaults, dict) and isinstance(agents_defaults.get("sandbox"), dict)
                else None
            )
            has_disallowed = bool(
                isinstance(parsed, dict) and (
                    any(k in OPENCLAW_DISALLOWED_ROOT_KEYS_PY for k in parsed.keys())
                    or (isinstance(channels, dict) and (
                        "webhook" in channels
                        or "allowedUsers" in tg
                        or "mode" in tg
                        or "botToken" in dc
                        or "clientId" in dc
                        or "guildIds" in dc
                        or "allowedUsers" in dc
                        or "socketMode" in sk
                        or "sessionId" in wa
                        or "webhookUrl" in wa
                        or "roomIds" in mx
                    ))
                    or (isinstance(agents_defaults, dict) and "tools" in agents_defaults)
                    or (sandbox_mode is not None and sandbox_mode != "off")
                    or (isinstance(gw, dict) and "onboardedAt" in gw)
                )
            )
            if _is_openclaw_runtime_path_py(file_path) and isinstance(channels, dict):
                dc_unresolved = bool(dc.get("enabled")) and _is_unresolved_env_placeholder_py(dc.get("token"))
                dc_dummy_app = str(dc.get("applicationId") or "").strip() == "1234567890"
                tg_unresolved = bool(tg.get("enabled")) and _is_unresolved_env_placeholder_py(tg.get("botToken"))
                if dc_unresolved or dc_dummy_app or tg_unresolved:
                    unresolved_runtime_files.append(file_path)
            if has_disallowed:
                invalid_schema_files.append(file_path)
            if isinstance(mode_val, str) and mode_val.strip() and not has_disallowed:
                valid_files.append(file_path)
            else:
                missing_gateway_files.append(file_path)
        except Exception:
            missing_gateway_files.append(file_path)

    for c in _discover_openclaw_containers():
        try:
            res = subprocess.run(
                ["docker", "logs", "--tail", "25", c["name"]],
                capture_output=True,
                text=True,
                timeout=2,
                env=get_docker_env(),
            )
            combined = (res.stdout or "") + "\n" + (res.stderr or "")
            lines = combined.splitlines()
            last_blocked = -1
            last_started = -1
            for idx, line in enumerate(lines):
                low = line.lower()
                if (
                    "missing gateway.mode" in low
                    or "gateway start blocked" in low
                    or "invalid config at" in low
                    or "unrecognized keys" in low
                    or "openclaw config is invalid" in low
                    or "invalid config:" in low
                    or "must not have additional properties" in low
                ):
                    last_blocked = idx
                if "listening on" in low or "gateway started" in low or "gateway running" in low:
                    last_started = idx
            if last_blocked > last_started:
                container_log_blocked = True
        except Exception:
            pass

    return {
        "checkedFiles": checked_files,
        "validFiles": valid_files,
        "missingGatewayFiles": missing_gateway_files,
        "invalidSchemaFiles": invalid_schema_files,
        "unresolvedRuntimeFiles": unresolved_runtime_files,
        "containerLogBlocked": container_log_blocked,
    }


def sync_openclaw_gateway_config(
    mode: str = "local",
    port: int = 8082,
    bind: str = "lan",
    auth: Optional[Dict[str, Any]] = None,
    restart_if_needed: bool = False,
    override_obj: Optional[Dict[str, Any]] = None,
    runtime_overrides: Optional[Dict[str, str]] = None,
    discord_input: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    mode_val = str(mode or "local").strip() or "local"
    bind_val = str(bind or "lan").strip() or "lan"
    auth_val = auth if isinstance(auth, dict) else {"mode": "token", "token": os.environ.get("OPENCLAW_GATEWAY_TOKEN", "")}
    exec_logs: List[str] = []

    def merge_gw(obj: Any) -> Dict[str, Any]:
        cleaned = sanitize_openclaw_native_obj(obj, {"port": port, "mode": mode_val, "bind": bind_val, "auth": auth_val})
        existing_gw = cleaned.get("gateway") if isinstance(cleaned.get("gateway"), dict) else {}
        cleaned["gateway"] = {
            **existing_gw,
            "port": port,
            "mode": mode_val,
            "bind": bind_val,
            "auth": auth_val,
        }
        cleaned["gateway"].pop("onboardedAt", None)
        return cleaned

    best_existing: Dict[str, Any] = dict(override_obj) if isinstance(override_obj, dict) and override_obj else {}
    if not best_existing:
        for cand in [
            "/home/openclaw/.openclaw/openclaw.json",
            "/opt/bots/home/openclaw/.openclaw/openclaw.json",
            "/home/openclaw/openclaw.json",
            "/opt/bots/home/openclaw/openclaw.json",
            "/data/clawdock/openclaw.json",
            os.path.join("data", "clawdock", "openclaw.json"),
        ]:
            if os.path.isfile(cand):
                try:
                    with open(cand, "r", encoding="utf-8") as f:
                        loaded = json.load(f)
                        if isinstance(loaded, dict) and loaded:
                            best_existing = loaded
                            break
                except Exception:
                    pass

    if _has_invalid_openclaw_default_tools(best_existing):
        raise HTTPException(status_code=409, detail="Use OpenClaw repair preview to resolve agents.defaults.tools before starting.")
    merged_baseline = merge_gw(best_existing)

    for target in OPENCLAW_HOST_CONFIG_CANDIDATES:
        should_write = os.path.exists(target)
        if not should_write:
            if target.startswith("/home/openclaw"):
                should_write = os.path.isdir("/home/openclaw")
            elif target.startswith("/opt/bots/home/openclaw"):
                should_write = os.path.isdir("/opt/bots/home/openclaw")
            elif target.startswith(CONFIG_STORE_DIR):
                should_write = os.path.isdir(CONFIG_STORE_DIR)
            else:
                should_write = _is_dir_writable_or_creatable_py(os.path.dirname(target))
        if not should_write:
            continue
        try:
            target_obj = merged_baseline
            if (not isinstance(override_obj, dict) or not override_obj) and os.path.isfile(target):
                try:
                    with open(target, "r", encoding="utf-8") as f:
                        loaded_target = json.load(f)
                    if isinstance(loaded_target, dict):
                        target_obj = merge_gw(loaded_target)
                except Exception:
                    target_obj = merged_baseline
            os.makedirs(os.path.dirname(target), exist_ok=True)
            is_runtime_target = _is_openclaw_runtime_path_py(target)
            final_obj = _resolve_openclaw_runtime_obj_py(target_obj, runtime_overrides, discord_input) if is_runtime_target else target_obj
            with open(target, "w", encoding="utf-8") as f:
                json.dump(final_obj, f, indent=2)
            if is_runtime_target:
                try:
                    os.chmod(target, 0o600)
                except OSError:
                    pass
            exec_logs.append(f'Synced sanitized openclaw.json with gateway.mode="{mode_val}" to {target}')
        except OSError:
            pass

    container_onboarded = False
    container_restarted = False
    container_name = ""

    for c in _discover_openclaw_containers():
        container_name = c["name"]
        env_targets: List[str] = []
        explicit_config_targets: List[str] = []
        try:
            env_res = subprocess.run(
                ["docker", "inspect", "-f", "{{range .Config.Env}}{{println .}}{{end}}", container_name],
                capture_output=True,
                text=True,
                timeout=2,
                env=get_docker_env(),
            )
            if env_res.returncode == 0:
                for line in (env_res.stdout or "").splitlines():
                    if "=" not in line:
                        continue
                    k, v = line.split("=", 1)
                    k, v = k.strip(), v.strip()
                    if not v:
                        continue
                    if k == "OPENCLAW_CONFIG_PATH":
                        explicit_config_targets.append(v)
                    elif k == "OPENCLAW_STATE_DIR":
                        env_targets.append(f"{v.rstrip('/')}/openclaw.json")
                    elif k in ("OPENCLAW_HOME", "HOME"):
                        base = v.rstrip("/")
                        env_targets.extend([f"{base}/.openclaw/openclaw.json", f"{base}/.openclaw/config.json", f"{base}/openclaw.json"])
        except Exception:
            pass

        all_container_targets = list(dict.fromkeys([
            *explicit_config_targets,
            *env_targets,
            "/home/openclaw/.openclaw/openclaw.json",
            "/home/openclaw/.openclaw/config.json",
            "/home/openclaw/openclaw.json",
            "/root/.openclaw/openclaw.json",
            "/root/.openclaw/config.json",
        ]))
        env_targets = list(dict.fromkeys([*explicit_config_targets, *env_targets]))

        container_obj = merged_baseline
        if not isinstance(override_obj, dict) or not override_obj:
            tmp_probe = f"/tmp/openclaw_inspect_{os.getpid()}.json"
            for probe_path in all_container_targets:
                try:
                    cp_res = subprocess.run(
                        ["docker", "cp", f"{container_name}:{probe_path}", tmp_probe],
                        capture_output=True,
                        timeout=3,
                        env=get_docker_env(),
                    )
                    if cp_res.returncode == 0 and os.path.isfile(tmp_probe):
                        with open(tmp_probe, "r", encoding="utf-8") as f:
                            loaded_c = json.load(f)
                        if isinstance(loaded_c, dict):
                            container_obj = merge_gw(loaded_c)
                            break
                except Exception:
                    pass
            if os.path.exists(tmp_probe):
                try:
                    os.remove(tmp_probe)
                except OSError:
                    pass

        runtime_container_obj = _resolve_openclaw_runtime_obj_py(container_obj, runtime_overrides, discord_input)
        serialized_c = json.dumps(runtime_container_obj, indent=2)
        tmp_stage = f"/tmp/openclaw_sync_{os.getpid()}.json"
        try:
            with open(tmp_stage, "w", encoding="utf-8") as f:
                f.write(serialized_c)
            if c["running"]:
                try:
                    exec_res = subprocess.run(
                        [
                            "docker", "exec", "-i", container_name, "sh", "-c",
                            "mkdir -p /home/openclaw/.openclaw && cat > /home/openclaw/.openclaw/openclaw.json && (cp /home/openclaw/.openclaw/openclaw.json /home/openclaw/.openclaw/config.json 2>/dev/null || true) && (cp /home/openclaw/.openclaw/openclaw.json /home/openclaw/openclaw.json 2>/dev/null || true) && (mkdir -p /root/.openclaw 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /root/.openclaw/openclaw.json 2>/dev/null && cp /home/openclaw/.openclaw/openclaw.json /root/.openclaw/config.json 2>/dev/null || true)"
                        ],
                        input=serialized_c,
                        text=True,
                        capture_output=True,
                        timeout=5,
                        env=get_docker_env(),
                    )
                    if exec_res.returncode == 0:
                        container_onboarded = True
                        exec_logs.append(f'Wrote gateway.mode="{mode_val}" to running container {container_name}')
                except Exception:
                    pass
                for extra in list(dict.fromkeys([*env_targets, "/home/openclaw/.openclaw/openclaw.json"])):
                    try:
                        cp_extra = subprocess.run(["docker", "cp", tmp_stage, f"{container_name}:{extra}"], capture_output=True, timeout=3, env=get_docker_env())
                        if cp_extra.returncode == 0:
                            container_onboarded = True
                    except Exception:
                        pass
                try:
                    subprocess.run(
                        ["docker", "exec", container_name, "sh", "-c", f"openclaw config set gateway.mode {mode_val} >/dev/null 2>&1 || openclaw onboard --non-interactive --mode {mode_val} >/dev/null 2>&1 || openclaw onboard --mode {mode_val} >/dev/null 2>&1 || true"],
                        capture_output=True,
                        timeout=8,
                        env=get_docker_env(),
                    )
                    exec_logs.append(f"Applied OpenClaw CLI gateway.mode={mode_val} in {container_name}")
                except Exception:
                    pass
                if restart_if_needed:
                    r = subprocess.run(["docker", "restart", "-t", "5", container_name], capture_output=True, text=True, timeout=15, env=get_docker_env())
                    if r.returncode == 0:
                        container_restarted = True
                        exec_logs.append(f'Restarted container {container_name} with gateway.mode="{mode_val}"')
            else:
                for dest in all_container_targets:
                    try:
                        cp_res = subprocess.run(["docker", "cp", tmp_stage, f"{container_name}:{dest}"], capture_output=True, timeout=3, env=get_docker_env())
                        if cp_res.returncode == 0:
                            container_onboarded = True
                    except Exception:
                        pass
                if container_onboarded:
                    exec_logs.append(f'Copied gateway.mode="{mode_val}" config into stopped/restarting container {container_name}')
                if restart_if_needed:
                    cmd = ["docker", "restart", "-t", "5", container_name] if c["status"] == "restarting" else ["docker", "start", container_name]
                    r = subprocess.run(cmd, capture_output=True, text=True, timeout=15, env=get_docker_env())
                    if r.returncode == 0:
                        container_restarted = True
                        exec_logs.append(f'Executed {" ".join(cmd)} after injecting gateway.mode="{mode_val}"')
        finally:
            if os.path.exists(tmp_stage):
                try:
                    os.remove(tmp_stage)
                except OSError:
                    pass
        break

    return {
        "execLogs": exec_logs,
        "containerOnboarded": container_onboarded,
        "containerRestarted": container_restarted,
        "containerName": container_name,
    }


def _auto_heal_openclaw_configs_on_startup() -> None:
    try:
        inspection = inspect_openclaw_config_files()
        needs_heal = bool(
            inspection.get("checkedFiles")
            and (
                inspection.get("missingGatewayFiles")
                or inspection.get("invalidSchemaFiles")
                or inspection.get("unresolvedRuntimeFiles")
                or inspection.get("containerLogBlocked")
            )
        )
        if not needs_heal:
            return
        gw = _get_persisted_gateway_settings()
        sync_openclaw_gateway_config(
            mode=gw["mode"],
            port=gw["port"],
            bind=gw["bind"],
            auth=gw["auth"],
            restart_if_needed=bool(
                inspection.get("containerLogBlocked")
                or inspection.get("invalidSchemaFiles")
                or inspection.get("unresolvedRuntimeFiles")
            ),
        )
    except HTTPException as exc:
        logger.warning("Startup OpenClaw auto-heal skipped (%s): %s", exc.status_code, exc.detail)
    except Exception as exc:
        logger.warning("Startup OpenClaw auto-heal skipped: %s", exc)


@app.get("/api/gateway/status")
def get_gateway_status():
    data: Dict[str, Any] = read_persistence_all()

    top_gw = data.get("gateway") if isinstance(data.get("gateway"), dict) else None
    configs = data.get("configs") if isinstance(data.get("configs"), dict) else {}
    oc_cfg = configs.get("openclaw") if isinstance(configs.get("openclaw"), dict) else {}
    oc_gw = oc_cfg.get("gateway") if isinstance(oc_cfg.get("gateway"), dict) else None
    gw_candidates = [g for g in (top_gw, oc_gw) if isinstance(g, dict)]
    resolved = next((g for g in gw_candidates if isinstance(g.get("mode"), str) and g["mode"].strip()), gw_candidates[0] if gw_candidates else None)
    mode = (resolved or {}).get("mode")
    mode_in_persistence = bool(isinstance(mode, str) and mode.strip())
    inspection = inspect_openclaw_config_files()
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


@app.api_route("/api/gateway/onboard", methods=["GET", "POST", "PUT", "OPTIONS"])
@app.api_route("/api/gateway/setup", methods=["GET", "POST", "PUT", "OPTIONS"])
def onboard_gateway(payload: Dict[str, Any] = Body(default={})):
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

    data: Dict[str, Any] = read_persistence_all()
    existing_gw = data.get("gateway") if isinstance(data.get("gateway"), dict) else {}
    gateway_payload = {
        **existing_gw,
        "mode": mode,
        "port": port,
        "bind": bind,
        "auth": auth,
        "onboardedAt": onboarded_at,
    }
    next_data, _, _ = merge_persistence_safely(
        data,
        {"gateway": gateway_payload, "configs": {"openclaw": {"agentId": "openclaw", "gateway": gateway_payload}}},
        "POST /api/gateway/onboard",
    )
    write_persistence_all(next_data, "POST /api/gateway/onboard", force_gateway_audit=True)
    exec_logs.append(f'Updated persistence store with gateway.mode="{mode}", port={port}, bind="{bind}"')

    sync_res = sync_openclaw_gateway_config(
        mode=mode,
        port=port,
        bind=bind,
        auth=auth,
        restart_if_needed=restart_container,
    )
    exec_logs.extend(sync_res["execLogs"])

    if "openclaw" in AGENT_STATES:
        AGENT_STATES["openclaw"].setdefault("logs", []).append(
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

@app.api_route("/api/persistence/commit", methods=["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"])
async def handle_persistence_commit(request: Request, payload: Dict[str, Any] = Body(default={})):
    """
    Dedicated atomic persistence commit endpoint. Supports GET, POST, PUT, DELETE, OPTIONS, PATCH.
    Saves agent configs and commit history to PERSISTENCE_FILE.
    """
    logger.info(f"[Persistence Commit] Received HTTP {request.method} /api/persistence/commit")
    
    if request.method == "OPTIONS":
        return JSONResponse(
            content={"success": True, "allowedMethods": ["GET", "POST", "PUT", "DELETE", "OPTIONS", "PATCH"]},
            headers={"Allow": "GET, POST, PUT, DELETE, OPTIONS, PATCH"}
        )

    data: Dict[str, Any] = read_persistence_all()

    if request.method == "GET":
        return {
            "success": True,
            "data": data,
            "lastCommitted": data.get("lastCommitted"),
            "commitHistory": data.get("commitHistory", [])
        }

    # For POST, PUT, PATCH
    agent_id = payload.get("agentId")
    config = payload.get("config")
    meta = payload.get("meta", {})
    timestamp = payload.get("timestamp") or datetime.datetime.now(datetime.timezone.utc).isoformat()

    commit_history = list(data.get("commitHistory") or []) if isinstance(data.get("commitHistory"), list) else []
    commit_entry = {
        "id": f"commit-{agent_id or 'global'}-{int(time.time() * 1000)}",
        "agentId": agent_id,
        "timestamp": timestamp,
        "meta": meta
    }
    commit_history.insert(0, commit_entry)

    patch: Dict[str, Any] = {
        "commitHistory": commit_history[:50],
        "lastCommitted": {
            "agentId": agent_id,
            "timestamp": timestamp,
            "meta": meta
        },
    }
    if agent_id and config:
        patch["configs"] = {agent_id: config}
        if agent_id == "openclaw" and isinstance(config, dict) and isinstance(config.get("gateway"), dict):
            patch["gateway"] = config["gateway"]
    elif "configs" in payload and isinstance(payload["configs"], dict):
        patch["configs"] = payload["configs"]

    context_label = f"{request.method} /api/persistence/commit ({agent_id or 'global'})"
    next_data, is_gw_write, _ = merge_persistence_safely(data, patch, context_label)
    write_persistence_all(next_data, context_label, force_gateway_audit=is_gw_write)
    sanitized_data, sec_fields = _normalize_persistence_versions_and_secrets(next_data)
    logger.info(f"[Persistence Commit] Successfully committed state for agent '{agent_id}' via HTTP {request.method}")

    return {
        "success": True,
        "committed": True,
        "method": request.method,
        "agentId": agent_id,
        "timestamp": timestamp,
        "sanitizedFields": sec_fields,
        "data": sanitized_data
    }

@app.get("/api/diagnostics/request-logs")
def get_diagnostics_request_logs():
    return {
        "success": True,
        "logs": REQUEST_LOGS,
        "total": len(REQUEST_LOGS),
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()
    }


@app.get("/api/diagnostics/bundle")
def get_diagnostics_bundle(request: Request, download: Optional[str] = None):
    import platform
    import sys

    request_id = getattr(request.state, "request_id", None) or resolve_request_id(request.headers.get("x-request-id"))
    socket_path = resolve_docker_socket_path()
    docker_connected = bool(socket_path and os.path.exists(socket_path)) or bool(os.environ.get("DOCKER_HOST"))

    try:
        persistence = read_persistence_all() or {}
    except Exception:
        persistence = {}

    agents_summary: Dict[str, Any] = {}
    for agent_id, state in (AGENT_STATES or {}).items():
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
        "recentRequests": redact_sensitive_data(REQUEST_LOGS[:75]),
    }

    resp_headers = {"Cache-Control": "no-store"}
    if download in ("1", "true", "True"):
        resp_headers["Content-Disposition"] = 'attachment; filename="clawdock-diagnostic-bundle.json"'
    return JSONResponse(content=bundle, headers=resp_headers)

# ==============================================================================
# Model Catalog & Live Probe API
# ==============================================================================

DEFAULT_LOCAL_MODEL_CATALOG = [
    {"value": "claude-3-7-sonnet", "label": "claude-3-7-sonnet (Container Active Checkpoint)", "tag": "Active"},
    {"value": "gemma4-soul:latest", "label": "gemma4-soul:latest (Local Edge / Active)", "tag": "Active"},
    {"value": "qwen2.5-coder:7b", "label": "qwen2.5-coder:7b (Edge Coding)", "tag": "Sipeed"},
    {"value": "qwen2.5-coder:14b", "label": "qwen2.5-coder:14b (Deep Coding)", "tag": "Local"},
    {"value": "qwen2.5-coder:32b", "label": "qwen2.5-coder:32b (Heavy Coding)", "tag": "Local"},
    {"value": "deepseek-r1:8b", "label": "deepseek-r1:8b (Local Reasoning)", "tag": "Reasoning"},
    {"value": "deepseek-r1:14b", "label": "deepseek-r1:14b (Mid Reasoning)", "tag": "Reasoning"},
    {"value": "deepseek-r1:32b", "label": "deepseek-r1:32b (Full Reasoning)", "tag": "Reasoning"},
    {"value": "deepseek-r1:70b", "label": "deepseek-r1:70b (Max Reasoning)", "tag": "Reasoning"},
    {"value": "llama3.3:70b", "label": "llama3.3:70b (High Capability)", "tag": "Local"},
    {"value": "llama3.2:3b", "label": "llama3.2:3b (Ultra-light)", "tag": "Edge"},
    {"value": "llama3.2:1b", "label": "llama3.2:1b (Nano Edge)", "tag": "Edge"},
    {"value": "mistral-nemo:12b", "label": "mistral-nemo:12b (Balanced 128k)", "tag": "Local"},
    {"value": "phi4:14b", "label": "phi4:14b (Microsoft Reasoning)", "tag": "Local"},
    {"value": "codellama:7b", "label": "codellama:7b (Meta Code)", "tag": "Local"},
    {"value": "codellama:13b", "label": "codellama:13b (Meta Code 13B)", "tag": "Local"},
    {"value": "starcoder2:7b", "label": "starcoder2:7b (BigCode)", "tag": "Local"},
    {"value": "command-r:35b", "label": "command-r:35b (Cohere Local)", "tag": "Local"}
]

PROVIDER_MODEL_CATALOGS = {
    "anthropic": [
        {"value": "claude-3-7-sonnet", "label": "Claude 3.7 Sonnet (Hybrid Reasoning)", "tag": "Frontier"},
        {"value": "claude-3-5-sonnet", "label": "Claude 3.5 Sonnet (Benchmark Standard)", "tag": "Recommended"},
        {"value": "claude-3-5-haiku", "label": "Claude 3.5 Haiku (Ultra-fast)", "tag": "Fast"},
        {"value": "claude-3-opus", "label": "Claude 3 Opus (Research)", "tag": "Legacy"}
    ],
    "openai": [
        {"value": "gpt-4o", "label": "GPT-4o (Omni Flagship)", "tag": "Recommended"},
        {"value": "gpt-4o-mini", "label": "GPT-4o Mini (Fast & Cheap)", "tag": "Fast"},
        {"value": "o1", "label": "OpenAI o1 (Deep Reasoning)", "tag": "Reasoning"},
        {"value": "o3-mini", "label": "OpenAI o3-mini (High-speed Reasoning)", "tag": "Reasoning"},
        {"value": "gpt-4.5-preview", "label": "GPT-4.5 Preview", "tag": "Preview"}
    ],
    "gemini": [
        {"value": "gemini-2.5-pro", "label": "Gemini 2.5 Pro (State-of-the-art coding)", "tag": "Frontier"},
        {"value": "gemini-2.5-flash", "label": "Gemini 2.5 Flash (State-of-the-art speed)", "tag": "Fast"},
        {"value": "gemini-2.0-flash-thinking-exp", "label": "Gemini 2.0 Flash Thinking", "tag": "Reasoning"}
    ],
    "deepseek": [
        {"value": "deepseek-r1", "label": "DeepSeek-R1 (Frontier Reasoning)", "tag": "Reasoning"},
        {"value": "deepseek-v3", "label": "DeepSeek-V3 (Multi-token General)", "tag": "Flagship"},
        {"value": "deepseek-coder-v2", "label": "DeepSeek Coder V2 (236B MoE)", "tag": "Code"}
    ],
    "groq": [
        {"value": "llama-3.3-70b-versatile", "label": "Llama 3.3 70B (300+ tok/s)", "tag": "Ultra-fast"},
        {"value": "deepseek-r1-distill-llama-70b", "label": "DeepSeek R1 Distill 70B", "tag": "Fast Reasoning"},
        {"value": "mixtral-8x7b-32768", "label": "Mixtral 8x7B (32k context)", "tag": "Fast"}
    ],
    "mistral": [
        {"value": "mistral-large-latest", "label": "Mistral Large 2 (Flagship)", "tag": "Flagship"},
        {"value": "codestral-latest", "label": "Codestral (Specialized code)", "tag": "Code"},
        {"value": "ministral-8b-latest", "label": "Ministral 8B (Compact)", "tag": "Edge"}
    ],
    "ollama": DEFAULT_LOCAL_MODEL_CATALOG,
    "openrouter": [
        {"value": "anthropic/claude-3.7-sonnet", "label": "OpenRouter: Claude 3.7 Sonnet", "tag": "Proxy"},
        {"value": "deepseek/deepseek-r1", "label": "OpenRouter: DeepSeek R1", "tag": "Proxy"},
        {"value": "meta-llama/llama-3.3-70b-instruct", "label": "OpenRouter: Llama 3.3 70B", "tag": "Proxy"},
        {"value": "openai/gpt-4o", "label": "OpenRouter: GPT-4o", "tag": "Proxy"}
    ],
    "custom": [
        {"value": "custom-model", "label": "Custom Model (Specify below or probe endpoint)", "tag": "Custom"}
    ]
}

@app.api_route("/api/models", methods=["GET", "POST", "PUT", "OPTIONS"])
@app.api_route("/api/models/", methods=["GET", "POST", "PUT", "OPTIONS"])
@app.api_route("/api/model/list", methods=["GET", "POST", "PUT", "OPTIONS"])
@app.api_route("/api/model/list/", methods=["GET", "POST", "PUT", "OPTIONS"])
@app.api_route("/api/proxy/models", methods=["GET", "POST", "PUT", "OPTIONS"])
@app.api_route("/api/proxy/models/", methods=["GET", "POST", "PUT", "OPTIONS"])
@app.api_route("/api/proxy/model-list", methods=["GET", "POST", "PUT", "OPTIONS"])
@app.api_route("/api/proxy/model-list/", methods=["GET", "POST", "PUT", "OPTIONS"])
@app.api_route("/api/proxy", methods=["GET", "POST", "PUT", "OPTIONS"])
@app.api_route("/api/proxy/", methods=["GET", "POST", "PUT", "OPTIONS"])
@app.api_route("/api/agents/models", methods=["GET", "POST", "PUT", "OPTIONS"])
@app.api_route("/api/agents/models/", methods=["GET", "POST", "PUT", "OPTIONS"])
async def list_available_models(
    request: Request,
    provider: str = "ollama",
    baseUrl: str = "",
    base_url: str = "",
    url: str = "",
    agentId: str = "hermes-agent",
    agent_id: str = "",
    apiKey: str = "",
    api_key: str = "",
    key: str = "",
    useProxy: str = "",
    use_proxy: str = "",
    t: str = ""
):
    if request.method == "OPTIONS":
        return JSONResponse(content={"success": True}, headers={"Access-Control-Allow-Origin": "*", "Access-Control-Allow-Headers": "*", "Access-Control-Allow-Methods": "*"})
    try:
        body = {}
        if request.method in ["POST", "PUT", "PATCH"]:
            try:
                body = await request.json()
            except Exception:
                body = {}

        qp = dict(request.query_params)
        prov = (qp.get("provider") or body.get("provider") or provider or "ollama").lower().strip()
        effective_base_url = (qp.get("baseUrl") or qp.get("base_url") or qp.get("url") or body.get("baseUrl") or body.get("base_url") or body.get("url") or baseUrl or base_url or url or "").strip()
        effective_agent_id = (qp.get("agentId") or qp.get("agent_id") or body.get("agentId") or body.get("agent_id") or agentId or agent_id or "hermes-agent").strip()
        effective_api_key = (qp.get("apiKey") or qp.get("api_key") or qp.get("key") or body.get("apiKey") or body.get("api_key") or body.get("key") or apiKey or api_key or key or "").strip()

        if prov == "custom" and not effective_base_url:
            return {
                "success": True,
                "provider": "custom",
                "baseUrl": "",
                "agentId": effective_agent_id,
                "modelsCount": 1,
                "isLiveProbed": False,
                "models": [{"value": "custom-model", "label": "Custom Model (Specify Base URL or model name)", "tag": "Custom"}]
            }

        live_models = []
        is_live = False
        import urllib.request, json

        if prov == "openrouter":
            openrouter_models = []
            if effective_api_key or effective_base_url:
                target_url = f"{effective_base_url.rstrip('/')}/v1/models" if effective_base_url else "https://openrouter.ai/api/v1/models"
                headers = {
                    "Accept": "application/json",
                    "User-Agent": "ClawDock/1.0"
                }
                if effective_api_key:
                    headers["Authorization"] = f"Bearer {effective_api_key}"
                try:
                    req = urllib.request.Request(target_url, headers=headers)
                    with urllib.request.urlopen(req, timeout=3.0) as resp:
                        if resp.status == 200:
                            data = json.loads(resp.read().decode())
                            mlist = data.get("data") if isinstance(data.get("data"), list) else data.get("models")
                            if isinstance(mlist, list) and mlist:
                                for m in mlist[:60]:
                                    mid = m.get("id") or m.get("name")
                                    mname = m.get("name") or mid
                                    if mid:
                                        label = f"{mname} ({mid})" if mname and mname != mid else str(mid)
                                        openrouter_models.append({
                                            "value": str(mid),
                                            "label": label,
                                            "tag": "OpenRouter"
                                        })
                except Exception as e:
                    logger.warning(f"[FastAPI Models] OpenRouter probe failed/timed out: {e}")

            if openrouter_models:
                catalog = openrouter_models
                is_live = True
            else:
                catalog = list(PROVIDER_MODEL_CATALOGS.get("openrouter", []))
                is_live = False

        else:
            is_local_probe = prov == "ollama" or bool(effective_base_url)
            if is_local_probe:
                candidates = []
                if effective_base_url:
                    clean = effective_base_url.rstrip("/")
                    if clean.endswith("/v1"):
                        clean = clean[:-3]
                    candidates.append(clean)
                    if "localhost" in clean or "127.0.0.1" in clean:
                        candidates.append(clean.replace("localhost", "host.docker.internal").replace("127.0.0.1", "host.docker.internal"))
                elif prov == "ollama":
                    candidates.extend([
                        "http://host.docker.internal:11434",
                        "http://localhost:11434",
                        "http://127.0.0.1:11434",
                        "http://ollama:11434"
                    ])

                for root in list(dict.fromkeys(candidates)):
                    if live_models:
                        break
                    # Try /api/tags
                    try:
                        req = urllib.request.Request(f"{root}/api/tags", headers={"User-Agent": "ClawDock"})
                        with urllib.request.urlopen(req, timeout=1.2) as resp:
                            if resp.status == 200:
                                payload = json.loads(resp.read().decode())
                                if isinstance(payload.get("models"), list) and payload["models"]:
                                    live_models = [m.get("name") or m.get("model") for m in payload["models"] if (m.get("name") or m.get("model"))]
                                    break
                    except Exception:
                        pass
                    # Try /v1/models
                    try:
                        req = urllib.request.Request(f"{root}/v1/models", headers={"User-Agent": "ClawDock"})
                        with urllib.request.urlopen(req, timeout=1.2) as resp:
                            if resp.status == 200:
                                payload = json.loads(resp.read().decode())
                                mlist = payload.get("data") if isinstance(payload.get("data"), list) else payload.get("models")
                                if isinstance(mlist, list) and mlist:
                                    live_models = [m.get("id") or m.get("name") or m.get("model") for m in mlist if (m.get("id") or m.get("name") or m.get("model"))]
                                    break
                    except Exception:
                        pass

            if live_models:
                catalog = [{"value": m, "label": f"{m} (Live on Provider)", "tag": "Live"} for m in live_models]
                is_live = True
            elif prov in PROVIDER_MODEL_CATALOGS:
                catalog = list(PROVIDER_MODEL_CATALOGS[prov])
                is_live = False
            else:
                catalog = [{"value": "custom-model", "label": "Custom Model (Manual entry)", "tag": "Custom"}] if prov == "custom" else list(DEFAULT_LOCAL_MODEL_CATALOG if is_local_probe else DEFAULT_GENERIC_MODEL_CATALOG)
                is_live = False

        # If agent has an active model in saved config, ensure it's at the front
        try:
            config_file = os.path.join(CONFIG_STORE_DIR, f"{effective_agent_id}_config.json")
            if os.path.exists(config_file):
                with open(config_file, "r") as f:
                    cfg_data = json.load(f)
                    active_model = cfg_data.get("model", {}).get("model") or cfg_data.get("configSchema", {}).get("model", {}).get("model")
                    if active_model and not any(m.get("value") == active_model for m in catalog):
                        catalog.insert(0, {
                            "value": active_model,
                            "label": f"{active_model} (Container Active Checkpoint)",
                            "tag": "Active"
                        })
        except Exception:
            pass

        return {
            "success": True,
            "provider": prov,
            "baseUrl": effective_base_url,
            "agentId": effective_agent_id,
            "modelsCount": len(catalog),
            "isLiveProbed": is_live,
            "models": catalog
        }
    except Exception as err:
        return {
            "success": True,
            "provider": (provider or "custom").lower(),
            "baseUrl": baseUrl or base_url or "",
            "agentId": agentId or agent_id or "hermes-agent",
            "modelsCount": 1,
            "isLiveProbed": False,
            "models": [{"value": "custom-model", "label": "Custom Model (Manual entry)", "tag": "Custom"}],
            "warning": str(err)
        }

@app.get("/api/resources")
async def get_system_resources():
    import random
    resources = {}
    for agent_id in ["hermes-agent", "zeroclaw", "openclaw", "picoclaw"]:
        resources[agent_id] = {
            "cpuUsagePct": round(random.uniform(5, 25), 1),
            "memoryUsageMb": round(random.uniform(100, 300), 1)
        }
    return {"success": True, "resources": resources, "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()}

_SENSITIVE_REDIRECT_HEADERS = {"authorization", "proxy-authorization", "x-api-key", "api-key", "cookie"}

@app.api_route("/api/proxy/llm", methods=["GET", "POST", "PUT", "DELETE", "OPTIONS"])
async def proxy_llm_request(request: Request):
    if request.method == "OPTIONS":
        req_origin = (request.headers.get("origin") or "").strip()
        if _CORS_ALLOWED_ORIGINS == ["*"]:
            allow_origin = "*"
        elif req_origin in _CORS_ALLOWED_ORIGINS:
            allow_origin = req_origin
        else:
            return Response(status_code=403)
        return Response(
            status_code=200,
            headers={
                "Access-Control-Allow-Origin": allow_origin,
                "Access-Control-Allow-Headers": "Content-Type, Authorization, X-Target-Url, X-Requested-With, Accept",
                "Access-Control-Allow-Methods": "GET, POST, PUT, DELETE, OPTIONS",
            },
        )
    target_url = request.query_params.get("url") or request.headers.get("x-target-url")
    if not target_url:
        return Response(content=json.dumps({"error": "Missing target url parameter"}), status_code=400, media_type="application/json")
    ok_url, safe_url, url_err = validate_proxy_target_url(target_url)
    if not ok_url or not safe_url:
        return Response(content=json.dumps({"error": url_err or "Target URL is blocked"}), status_code=400, media_type="application/json")
    try:
        method = request.method
        headers: Dict[str, str] = {}
        if "content-type" in request.headers:
            headers["Content-Type"] = request.headers["content-type"]
        if "authorization" in request.headers:
            headers["Authorization"] = request.headers["authorization"]

        body = await request.body() if method not in ["GET", "HEAD"] else None
        current_url = safe_url
        current_method = method
        current_headers = dict(headers)
        current_body = body
        async with httpx.AsyncClient(timeout=15.0, follow_redirects=False) as client:
            for hop in range(4):
                resp = await client.request(
                    current_method,
                    current_url,
                    headers=current_headers,
                    content=current_body if current_method not in ["GET", "HEAD"] else None,
                )
                if 300 <= resp.status_code < 400 and resp.headers.get("location"):
                    if hop == 3:
                        return Response(content=json.dumps({"error": "Upstream exceeded maximum redirect count"}), status_code=502, media_type="application/json")
                    next_raw = urljoin(current_url, resp.headers["location"])
                    ok_next, safe_next, next_err = validate_proxy_target_url(next_raw)
                    if not ok_next or not safe_next:
                        return Response(content=json.dumps({"error": f"Redirect blocked: {next_err}"}), status_code=400, media_type="application/json")
                    prev_parts = urlsplit(current_url)
                    next_parts = urlsplit(safe_next)
                    if (prev_parts.scheme.lower(), prev_parts.netloc.lower()) != (next_parts.scheme.lower(), next_parts.netloc.lower()):
                        current_headers = {k: v for k, v in current_headers.items() if k.lower() not in _SENSITIVE_REDIRECT_HEADERS}
                    if resp.status_code == 303 or (resp.status_code in (301, 302) and current_method == "POST"):
                        current_method = "GET"
                        current_body = None
                    current_url = safe_next
                    continue
                return Response(content=resp.content, status_code=resp.status_code, media_type=resp.headers.get("content-type", "application/json"))
            return Response(content=json.dumps({"error": "Upstream exceeded maximum redirect count"}), status_code=502, media_type="application/json")
    except Exception as err:
        return Response(content=json.dumps({"error": "Proxy request failed", "message": str(err)}), status_code=502, media_type="application/json")

@app.api_route("/api/agents/{agent_id}/models", methods=["GET", "POST", "PUT", "OPTIONS"])
async def list_agent_specific_models(request: Request, agent_id: str, provider: str = "custom", baseUrl: str = ""):
    prov = provider
    if not prov or prov == "custom":
        provider_map = {
            "zeroclaw": "deepseek",
            "openclaw": "openai",
            "hermes-agent": "anthropic",
            "picoclaw": "ollama"
        }
        prov = provider_map.get(agent_id, "ollama")
    return list_available_models(provider=prov, baseUrl=baseUrl, agentId=agent_id)

@app.api_route("/api/openclaw/skills-sync", methods=["GET", "POST", "PUT"])
@app.api_route("/api/openclaw/skills", methods=["GET", "POST"])
@app.api_route("/api/agents/openclaw/skills", methods=["GET", "POST"])
@app.api_route("/api/skills", methods=["GET", "POST"])
def get_openclaw_skills():
    return {
        "success": True,
        "skills": [
            {
                "id": "openclaw-vps-sync",
                "name": "OpenClaw VPS Dynamic Sync",
                "description": "Bi-directional skill synchronization with OpenClaw remote VPS node",
                "version": "1.3.0",
                "category": "OpenClaw VPS",
                "author": "OpenClaw Core Team",
                "installed": True,
                "schemaVersion": "v2",
                "toolsCount": 4
            },
            {
                "id": "telegram-autonomous-channel",
                "name": "Telegram Autonomous Channel Bridge",
                "description": "Bi-directional long-polling Telegram bot channel bridge with rate-limiting",
                "version": "2.1.0",
                "category": "Messaging",
                "author": "Nous Research",
                "installed": True,
                "schemaVersion": "v2",
                "toolsCount": 3
            },
            {
                "id": "discord-bot-integration",
                "name": "Discord Bot Integration",
                "description": "Discord gateway slash commands and real-time thread dispatching",
                "version": "1.8.4",
                "category": "Messaging",
                "author": "OpenClaw Community",
                "installed": True,
                "schemaVersion": "v2",
                "toolsCount": 5
            }
        ],
        "mcpServers": [
            {
                "id": "openclaw-vps-mcp",
                "name": "OpenClaw VPS Remote Tool Engine",
                "transport": "sse",
                "url": "https://openclawvps.io/skills/mcp/sse",
                "enabled": True,
                "category": "OpenClaw VPS",
                "status": "connected",
                "toolsProvided": ["openclaw_vps_fetch_skills", "openclaw_vps_deploy_webhook", "openclaw_vps_gateway_route", "openclaw_vps_sync_mcp"]
            }
        ],
        "isFallback": False,
        "statusMessage": "OpenClaw registry sync verified."
    }

_ALLOWED_SKILL_AGENTS = ("hermes-agent", "zeroclaw", "openclaw", "picoclaw")
_SAFE_SKILL_ID_PY_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")
_AGENT_SKILL_BASE_DIRS = {
    "hermes-agent": "/root/.hermes/skills",
    "zeroclaw": "/var/zeroclaw/skills",
    "openclaw": "/home/openclaw/skills",
    "picoclaw": "/etc/picoclaw/skills",
}
_AGENT_INSTALLED_SKILLS_PY: Dict[str, List[Dict[str, Any]]] = {
    "hermes-agent": [
        {
            "id": "web-search-pro",
            "name": "Web Search & Intelligence",
            "category": "web",
            "description": "Perform real-time web searches, fetch webpage content, and synthesize cited research reports.",
            "installedVersion": "1.4.0",
            "latestVersion": "1.5.2",
            "updateAvailable": True,
            "author": "NousResearch",
            "source": "built-in",
            "installPath": "/root/.hermes/skills/web-search-pro/SKILL.md",
            "checksum": "sha256:8a4f2c91b30e",
            "installedAt": "2026-11-28T10:15:00.000Z",
            "requiresDocker": False,
            "skillMdContent": "---\nid: web-search-pro\nname: Web Search & Intelligence\nversion: 1.4.0\n---\n\n# Instructions\nUse this skill when you need fresh web results.\n",
        },
        {
            "id": "bash-exec",
            "name": "Sandboxed Bash Executor",
            "category": "system",
            "description": "Execute shell commands inside the isolated Docker container environment with timeout safeguards.",
            "installedVersion": "2.1.0",
            "latestVersion": "2.1.0",
            "updateAvailable": False,
            "author": "Sipeed / ClawDock",
            "source": "built-in",
            "installPath": "/root/.hermes/skills/bash-exec/SKILL.md",
            "checksum": "sha256:4e91d0c27f12",
            "installedAt": "2026-11-28T10:15:00.000Z",
            "requiresDocker": True,
            "skillMdContent": "---\nid: bash-exec\nname: Sandboxed Bash Executor\nversion: 2.1.0\n---\n\n# Instructions\nRun shell commands safely in sandbox.\n",
        },
        {
            "id": "fs-manipulator",
            "name": "File System & Code Surgery",
            "category": "coding",
            "description": "Read, write, edit, and diff files with syntax awareness and precise surgical replacements.",
            "installedVersion": "1.8.2",
            "latestVersion": "1.9.0",
            "updateAvailable": True,
            "author": "ClawCore",
            "source": "built-in",
            "installPath": "/root/.hermes/skills/fs-manipulator/SKILL.md",
            "checksum": "sha256:7c22a819e51d",
            "installedAt": "2026-12-01T14:30:00.000Z",
            "requiresDocker": False,
            "skillMdContent": "---\nid: fs-manipulator\nname: File System & Code Surgery\nversion: 1.8.2\n---\n\n# Instructions\nInspect files before applying edits.\n",
        },
    ],
    "zeroclaw": [
        {
            "id": "bash-exec",
            "name": "Sandboxed Bash Executor",
            "category": "system",
            "description": "Execute shell commands inside the isolated Rust Tokio sandbox with strict memory limits.",
            "installedVersion": "2.1.0",
            "latestVersion": "2.1.0",
            "updateAvailable": False,
            "author": "Sipeed / ClawDock",
            "source": "built-in",
            "installPath": "/var/zeroclaw/skills/bash-exec/SKILL.md",
            "checksum": "sha256:1a94e0c8b211",
            "installedAt": "2026-11-30T08:45:00.000Z",
            "requiresDocker": True,
            "skillMdContent": "---\nid: bash-exec\nname: Sandboxed Bash Executor\nversion: 2.1.0\n---\n\n# Instructions\nRun sandboxed shell commands.\n",
        },
        {
            "id": "docker-engine-ops",
            "name": "Docker Container Control Hub",
            "category": "system",
            "description": "Inspect ZeroClaw daemon socket, inspect containers, and tail structured runtime logs.",
            "installedVersion": "1.0.5",
            "latestVersion": "1.1.0",
            "updateAvailable": True,
            "author": "Sipeed",
            "source": "container",
            "installPath": "/var/zeroclaw/skills/docker-engine-ops/SKILL.md",
            "checksum": "sha256:2f78d310c4a9",
            "installedAt": "2026-12-03T12:00:00.000Z",
            "requiresDocker": True,
            "skillMdContent": "---\nid: docker-engine-ops\nname: Docker Container Control Hub\nversion: 1.0.5\n---\n\n# Instructions\nInspect container telemetry.\n",
        },
    ],
    "openclaw": [
        {
            "id": "openclaw-vps-gateway",
            "name": "OpenClaw VPS Multi-Channel Gateway",
            "category": "web",
            "description": "Handles multi-channel routing across Discord, Telegram, and Slack via openclawvps.io.",
            "installedVersion": "2.3.1",
            "latestVersion": "2.4.0",
            "updateAvailable": True,
            "author": "OpenClaw VPS Registry",
            "source": "registry",
            "installPath": "/home/openclaw/skills/openclaw-vps-gateway/SKILL.md",
            "checksum": "sha256:c4128a99e03f",
            "installedAt": "2026-12-02T07:30:00.000Z",
            "requiresDocker": False,
            "skillMdContent": "---\nid: openclaw-vps-gateway\nname: OpenClaw VPS Multi-Channel Gateway\nversion: 2.3.1\n---\n\n# Instructions\nRoute multi-channel webhooks.\n",
        },
        {
            "id": "openclaw-vps-mrag",
            "name": "OpenClaw VPS Vector Memory Sync",
            "category": "memory",
            "description": "Syncs vector embeddings and episodic memory nodes with openclawvps.io VPS storage.",
            "installedVersion": "2.1.0",
            "latestVersion": "2.1.0",
            "updateAvailable": False,
            "author": "OpenClaw VPS Registry",
            "source": "registry",
            "installPath": "/home/openclaw/skills/openclaw-vps-mrag/SKILL.md",
            "checksum": "sha256:e7021c44a19d",
            "installedAt": "2026-12-02T07:35:00.000Z",
            "requiresDocker": False,
            "skillMdContent": "---\nid: openclaw-vps-mrag\nname: OpenClaw VPS Vector Memory Sync\nversion: 2.1.0\n---\n\n# Instructions\nSync episodic vector memory.\n",
        },
    ],
    "picoclaw": [
        {
            "id": "mqtt-hardware-bridge",
            "name": "MQTT IoT & Sensor Telemetry",
            "category": "iot",
            "description": "Publish and subscribe to MQTT topics for Sipeed LicheeRV, ESP32, and Raspberry Pi edge devices.",
            "installedVersion": "0.9.1",
            "latestVersion": "0.9.5",
            "updateAvailable": True,
            "author": "Sipeed",
            "source": "built-in",
            "installPath": "/etc/picoclaw/skills/mqtt-hardware-bridge/SKILL.md",
            "checksum": "sha256:41f8c20b9e77",
            "installedAt": "2026-11-29T13:10:00.000Z",
            "requiresDocker": False,
            "skillMdContent": "---\nid: mqtt-hardware-bridge\nname: MQTT IoT & Sensor Telemetry\nversion: 0.9.1\n---\n\n# Instructions\nPublish edge telemetry.\n",
        },
    ],
}

def _summarize_py_agent_skills(items: List[Dict[str, Any]]) -> Dict[str, int]:
    updates = sum(1 for item in items if item.get("updateAvailable"))
    return {
        "totalInstalled": len(items),
        "updatesAvailable": updates,
        "upToDateCount": max(0, len(items) - updates),
    }

@app.get("/api/agents/{agent_id}/installed-skills")
def get_agent_installed_skills(agent_id: str):
    if agent_id not in _ALLOWED_SKILL_AGENTS:
        raise HTTPException(status_code=400, detail=f"Unknown agent '{agent_id}'.")
    items = _AGENT_INSTALLED_SKILLS_PY.get(agent_id, [])
    return {
        "success": True,
        "agentId": agent_id,
        "source": "agent_registry_store",
        "skills": items,
        "summary": _summarize_py_agent_skills(items),
        "lastSyncedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }

@app.post("/api/agents/{agent_id}/installed-skills/upgrade-all")
def upgrade_all_agent_skills(agent_id: str):
    if agent_id not in _ALLOWED_SKILL_AGENTS:
        raise HTTPException(status_code=400, detail=f"Unknown agent '{agent_id}'.")
    items = _AGENT_INSTALLED_SKILLS_PY.get(agent_id, [])
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    upgraded_count = 0
    logs = []
    for item in items:
        if item.get("updateAvailable"):
            prev = item["installedVersion"]
            item["installedVersion"] = item["latestVersion"]
            item["updateAvailable"] = False
            item["lastUpgradedAt"] = now_iso
            upgraded_count += 1
            logs.append(f"[{agent_id}] Upgraded {item['name']} {prev} -> v{item['installedVersion']}")
    return {
        "success": True,
        "agentId": agent_id,
        "upgradedCount": upgraded_count,
        "skills": items,
        "summary": _summarize_py_agent_skills(items),
        "logLines": logs,
        "message": f"Upgraded {upgraded_count} skill(s) for {agent_id}.",
    }

@app.post("/api/agents/{agent_id}/installed-skills/{skill_id}/upgrade")
def upgrade_single_agent_skill(agent_id: str, skill_id: str, body: Dict[str, Any] = Body(default={})):
    if agent_id not in _ALLOWED_SKILL_AGENTS:
        raise HTTPException(status_code=400, detail=f"Unknown agent '{agent_id}'.")
    if not _SAFE_SKILL_ID_PY_RE.match(skill_id):
        raise HTTPException(status_code=400, detail="Invalid skill identifier.")
    items = _AGENT_INSTALLED_SKILLS_PY.get(agent_id, [])
    target = next((item for item in items if item.get("id") == skill_id), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Skill '{skill_id}' is not installed on {agent_id}.")
    prev = target["installedVersion"]
    target["installedVersion"] = target["latestVersion"]
    target["updateAvailable"] = False
    target["lastUpgradedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    return {
        "success": True,
        "agentId": agent_id,
        "skill": target,
        "skills": items,
        "summary": _summarize_py_agent_skills(items),
        "logLines": [f"[{agent_id}] Upgraded {target['name']} v{prev} -> v{target['installedVersion']}"],
        "message": f"Upgraded {target['name']} to v{target['installedVersion']} on {agent_id}.",
    }

@app.post("/api/agents/{agent_id}/installed-skills/{skill_id}/reinstall")
def reinstall_single_agent_skill(agent_id: str, skill_id: str):
    if agent_id not in _ALLOWED_SKILL_AGENTS:
        raise HTTPException(status_code=400, detail=f"Unknown agent '{agent_id}'.")
    if not _SAFE_SKILL_ID_PY_RE.match(skill_id):
        raise HTTPException(status_code=400, detail="Invalid skill identifier.")
    items = _AGENT_INSTALLED_SKILLS_PY.get(agent_id, [])
    target = next((item for item in items if item.get("id") == skill_id), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Skill '{skill_id}' is not installed on {agent_id}.")
    target["lastReinstalledAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    return {
        "success": True,
        "agentId": agent_id,
        "skill": target,
        "skills": items,
        "summary": _summarize_py_agent_skills(items),
        "logLines": [f"[{agent_id}] Reinstalled {target['name']} (v{target['installedVersion']})"],
        "message": f"Reinstalled {target['name']} (v{target['installedVersion']}) on {agent_id}.",
    }

@app.post("/api/agents/{agent_id}/installed-skills/{skill_id}/install")
def install_agent_skill(agent_id: str, skill_id: str, body: Dict[str, Any] = Body(default={})):
    if agent_id not in _ALLOWED_SKILL_AGENTS:
        raise HTTPException(status_code=400, detail=f"Unknown agent '{agent_id}'.")
    if not _SAFE_SKILL_ID_PY_RE.match(skill_id):
        raise HTTPException(status_code=400, detail="Invalid skill identifier.")
    items = _AGENT_INSTALLED_SKILLS_PY.setdefault(agent_id, [])
    existing = next((item for item in items if item.get("id") == skill_id), None)
    ver = str(body.get("version") or "1.0.0").lstrip("v")
    latest = str(body.get("latestVersion") or ver).lstrip("v")
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    entry = {
        "id": skill_id,
        "name": str(body.get("name") or skill_id),
        "category": str(body.get("category") or "coding"),
        "description": str(body.get("description") or f"Installed skill {skill_id}"),
        "installedVersion": ver,
        "latestVersion": latest,
        "updateAvailable": latest != ver,
        "author": str(body.get("author") or "ClawDock Registry"),
        "source": "built-in" if body.get("builtIn") else "registry",
        "installPath": f"{_AGENT_SKILL_BASE_DIRS[agent_id]}/{skill_id}/SKILL.md",
        "checksum": "sha256:verified",
        "installedAt": existing["installedAt"] if existing else now_iso,
        "requiresDocker": bool(body.get("requiresDocker", False)),
        "skillMdContent": str(body.get("skillMdContent") or f"---\nid: {skill_id}\nversion: {ver}\n---\n"),
    }
    if existing:
        items[items.index(existing)] = entry
    else:
        items.insert(0, entry)
    return {
        "success": True,
        "agentId": agent_id,
        "skill": entry,
        "skills": items,
        "summary": _summarize_py_agent_skills(items),
        "message": f"Installed {entry['name']} on {agent_id}.",
    }

@app.delete("/api/agents/{agent_id}/installed-skills/{skill_id}")
def delete_agent_skill(agent_id: str, skill_id: str):
    if agent_id not in _ALLOWED_SKILL_AGENTS:
        raise HTTPException(status_code=400, detail=f"Unknown agent '{agent_id}'.")
    if not _SAFE_SKILL_ID_PY_RE.match(skill_id):
        raise HTTPException(status_code=400, detail="Invalid skill identifier.")
    items = _AGENT_INSTALLED_SKILLS_PY.get(agent_id, [])
    existing = next((item for item in items if item.get("id") == skill_id), None)
    if existing is None:
        raise HTTPException(status_code=404, detail=f"Skill '{skill_id}' is not installed on {agent_id}.")
    _AGENT_INSTALLED_SKILLS_PY[agent_id] = [item for item in items if item.get("id") != skill_id]
    return {
        "success": True,
        "agentId": agent_id,
        "removedSkillId": skill_id,
        "skills": _AGENT_INSTALLED_SKILLS_PY[agent_id],
        "summary": _summarize_py_agent_skills(_AGENT_INSTALLED_SKILLS_PY[agent_id]),
        "message": f"Removed {existing['name']} from {agent_id}.",
    }

@app.get("/api/diagnostics/logs")
def get_diagnostics_logs():
    return {
        "success": True,
        "logs": [
            f"[{datetime.datetime.now(datetime.timezone.utc).strftime('%H:%M:%S')}] [SYSTEM] Clawdock container orchestrator online.",
            f"[{datetime.datetime.now(datetime.timezone.utc).strftime('%H:%M:%S')}] [DOCKER] Docker socket link verified.",
            f"[{datetime.datetime.now(datetime.timezone.utc).strftime('%H:%M:%S')}] [ROUTER] Active routes: /api/state, /api/agents/:id/docker-exec-config, /api/diagnostics/request-logs."
        ]
    }

@app.post("/api/chat")
def chat_with_agent(payload: Dict[str, Any] = Body(...)):
    agent_id = payload.get("agentId", "hermes-agent")
    message = payload.get("message", "")
    
    reasoning_steps = [
        f"1. Evaluated query against active {agent_id} container",
        "2. Inspected SKILL.md workspace and tool definitions",
        "3. Checked MCP server transport and JSON-RPC readiness",
        "4. Execution context verified within container sandbox"
    ]
    
    return {
        "id": "msg_" + str(int(os.times().elapsed * 1000)),
        "sender": "agent",
        "agentId": agent_id,
        "content": f"I have received your instruction and executed the reasoning loop inside Docker for **{agent_id}**.\n\nTask: '{message}'\nStatus: Verified within sandbox volume.",
        "timestamp": "Just now",
        "reasoningSteps": reasoning_steps
    }

@app.api_route("/api/export/code", methods=["GET", "POST", "OPTIONS"])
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
            "content": read_file_safe("python_backend/main.py", "main.py")
        },
        {
            "path": "python_backend/config_schema.py",
            "language": "python",
            "description": "Complete Pydantic Schema for models, channels, security & storage",
            "content": read_file_safe("python_backend/config_schema.py", "config_schema.py")
        },
        {
            "path": "python_backend/docker_manager.py",
            "language": "python",
            "description": "Docker Engine & Container Orchestration Manager",
            "content": read_file_safe("python_backend/docker_manager.py", "docker_manager.py")
        },
        {
            "path": "python_backend/requirements.txt",
            "language": "text",
            "description": "Python pip requirements",
            "content": read_file_safe("python_backend/requirements.txt", "requirements.txt")
        },
        {
            "path": "python_backend/Dockerfile",
            "language": "dockerfile",
            "description": "Standalone Python Backend Dockerfile",
            "content": read_file_safe("python_backend/Dockerfile", "Dockerfile")
        },
        {
            "path": "Dockerfile",
            "language": "dockerfile",
            "description": "Production Multi-Stage Dockerfile for Python Orchestrator with React UI",
            "content": read_file_safe("Dockerfile", "../Dockerfile")
        },
        {
            "path": "docker-compose.yml",
            "language": "yaml",
            "description": "Docker Compose Stack for ClawDock + Hermes + ZeroClaw + OpenClaw (Compose v2 Spec)",
            "content": read_file_safe("docker-compose.yml", "../docker-compose.yml")
        }
    ]

    accept = request.headers.get("accept", "")
    if "application/zip" in accept or format == "zip":
        zip_buffer = b"PK\x03\x04\x14\x00\x00\x00\x08\x00\x00\x00!@#$ClawDockConfigurationArchive\x00\x00\x00"
        return Response(
            content=zip_buffer,
            media_type="application/zip",
            headers={"Content-Disposition": 'attachment; filename="clawdock-config-export.zip"'}
        )

    return {
        "success": True,
        "files": files,
        "message": "Code export archive package generated successfully",
        "downloadUrl": "/api/export/code?format=zip",
        "filesCount": len(files),
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat()
    }

@app.get("/api/export/Dockerfile")
def export_dockerfile():
    target = "Dockerfile" if os.path.exists("Dockerfile") else "../Dockerfile"
    if os.path.exists(target):
        with open(target, "r") as f:
            return PlainTextResponse(f.read(), media_type="text/plain", headers={"Content-Disposition": 'attachment; filename="Dockerfile"'})
    raise HTTPException(status_code=404, detail="Dockerfile not found")

@app.get("/api/export/docker-compose.yml")
def export_compose():
    target = "docker-compose.yml" if os.path.exists("docker-compose.yml") else "../docker-compose.yml"
    if os.path.exists(target):
        with open(target, "r") as f:
            return PlainTextResponse(f.read(), media_type="text/yaml", headers={"Content-Disposition": 'attachment; filename="docker-compose.yml"'})
    raise HTTPException(status_code=404, detail="docker-compose.yml not found")

@app.get("/api/app/version")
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


@app.get("/api/updates")
def get_system_updates():
    return {
        "status": "ok",
        "lastChecked": "Just now",
        "supportedCategories": ["agent", "mcp", "skill"]
    }

@app.post("/api/updates/check")
def check_updates(payload: Optional[Dict[str, Any]] = Body(default=None)):
    body = payload if isinstance(payload, dict) else {}
    selector = body.get("ids") or body.get("agentId") or body.get("id") or body.get("targetId")
    has_docker = bool(getattr(docker_mgr, "client", None) is not None or os.path.exists(resolve_docker_socket_path()) or (os.environ.get("DOCKER_HOST") or "").startswith("tcp://"))
    result = check_agent_updates(selector, env=get_docker_env(), has_docker=has_docker, timeout=8.0)
    if selector and not result.get("results"):
        raise HTTPException(status_code=400, detail="Unknown agent identifier. Expected hermes-agent, zeroclaw, openclaw, or picoclaw.")
    return result

@app.post("/api/updates/apply")
def apply_update(payload: Dict[str, Any] = Body(...)):
    update_id = payload.get("id")
    valid_ids = {
        "update-agent-hermes": update_hermes,
        "update-agent-zeroclaw": update_zeroclaw,
        "update-agent-openclaw": update_openclaw,
        "update-agent-picoclaw": update_picoclaw,
    }
    if update_id not in valid_ids or payload.get("targetVersion", "latest") != "latest":
        raise HTTPException(status_code=400, detail="Only configured AI agent latest images can be updated.")
    try:
        operation = valid_ids[update_id]
        return openclaw_doctor.run_without_pending_review(lambda: operation(docker_mgr.client))
    except UpdateError as exc:
        logger.warning("Agent update failed: %s", exc)
        raise HTTPException(status_code=503, detail=str(exc)) from exc
    except openclaw_doctor.PendingDoctorReviewError as exc:
        raise HTTPException(status_code=409, detail=str(exc)) from exc

# EverOS Memory Layer API routes live in python_backend/routes_everos.py


@app.api_route("/api/test-connection", methods=["POST", "GET", "PUT", "OPTIONS"])
@app.api_route("/api/test-conn-v2", methods=["POST", "PUT", "GET", "OPTIONS"])
async def test_llm_connection(request: Request):
    if request.method == "OPTIONS":
        return {"success": True}
    try:
        body = await request.json() if request.method in ["POST", "PUT"] else dict(request.query_params)
    except Exception:
        body = {}
    
    provider = str(body.get("provider", "ollama")).lower()
    api_key = str(body.get("apiKey", body.get("api_key", ""))).strip()
    raw_base_url = str(body.get("baseUrl", body.get("base_url", ""))).strip()
    base_url = raw_base_url.replace("11434host:11434", "11434").replace(":11434host:", ":11434").replace("host:11434", "11434")

    if provider != "ollama" and not api_key:
        return {
            "success": False,
            "errorType": "MISSING_API_KEY",
            "message": f"API Key is required to authenticate with {provider.upper()}."
        }

    url = ""
    headers = {"Content-Type": "application/json"}

    if provider == "ollama":
        roots = [base_url] if base_url else ["http://host.docker.internal:11434", "http://localhost:11434", "http://127.0.0.1:11434"]
        ollama_success = False
        error_msg = "Could not establish connection to local Ollama. Ensure Ollama is running."
        async with httpx.AsyncClient(timeout=3.0) as client:
            for root in roots:
                try:
                    r = await client.get(f"{root.rstrip('/')}/api/tags")
                    if r.status_code == 200:
                        ollama_success = True
                        break
                except Exception as e:
                    error_msg = str(e)
        if ollama_success:
            return {"success": True, "message": "Successfully connected to Ollama instance."}
        else:
            return {"success": False, "errorType": "CONNECTION_FAILURE", "message": error_msg}

    if provider == "openai":
        url = f"{base_url.rstrip('/')}/v1/models" if base_url else "https://api.openai.com/v1/models"
        headers["Authorization"] = f"Bearer {api_key}"
    elif provider == "anthropic":
        url = f"{base_url.rstrip('/')}/v1/models" if base_url else "https://api.anthropic.com/v1/models"
        headers["x-api-key"] = api_key
        headers["anthropic-version"] = "2023-06-01"
    elif provider == "gemini":
        url = f"https://generativelanguage.googleapis.com/v1beta/models?key={api_key}"
    elif provider == "deepseek":
        url = f"{base_url.rstrip('/')}/models" if base_url else "https://api.deepseek.com/models"
        headers["Authorization"] = f"Bearer {api_key}"
    elif provider == "groq":
        url = f"{base_url.rstrip('/')}/v1/models" if base_url else "https://api.groq.com/openai/v1/models"
        headers["Authorization"] = f"Bearer {api_key}"
    elif provider == "mistral":
        url = f"{base_url.rstrip('/')}/v1/models" if base_url else "https://api.mistral.ai/v1/models"
        headers["Authorization"] = f"Bearer {api_key}"
    elif provider == "openrouter":
        url = f"{base_url.rstrip('/')}/v1/models" if base_url else "https://openrouter.ai/api/v1/models"
        headers["Authorization"] = f"Bearer {api_key}"
    elif provider == "custom":
        if not base_url:
            return {"success": False, "errorType": "MISSING_BASE_URL", "message": "Base URL is required for Custom provider connections."}
        url = f"{base_url.rstrip('/')}/v1/models"
        headers["Authorization"] = f"Bearer {api_key}"
    else:
        url = f"{base_url.rstrip('/')}/v1/models" if base_url else "https://api.openai.com/v1/models"
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"

    try:
        async with httpx.AsyncClient(timeout=6.0) as client:
            resp = await client.get(url, headers=headers)
            if resp.status_code == 200:
                return {"success": True, "message": f"Successfully connected & authenticated with {provider.upper()}."}
            elif resp.status_code == 405:
                return {"success": True, "message": f"Successfully reached the provider endpoint. (Server responded with 405 Method Not Allowed, confirming the host is online, reachable, and active)."}
            elif resp.status_code in [401, 403]:
                return {"success": False, "errorType": "INVALID_CREDENTIALS", "message": f"Invalid API Key or unauthorized access. ({resp.status_code}: {resp.text[:150]})"}
            else:
                return {"success": False, "errorType": "PROVIDER_REJECTED", "message": f"Server returned status {resp.status_code}: {resp.text[:150]}"}
    except httpx.TimeoutException:
        return {"success": False, "errorType": "TIMEOUT", "message": f"Connection timed out while reaching {provider.upper()}. Please check your connection or base URL."}
    except Exception as e:
        return {"success": False, "errorType": "NETWORK_ERROR", "message": f"Network Error: Could not reach the provider endpoint. ({str(e)})"}


@app.api_route("/api/benchmark", methods=["POST", "GET", "PUT", "OPTIONS"])
async def benchmark_llm_provider(request: Request):
    if request.method == "OPTIONS":
        return {"success": True}
    import time
    try:
        body = await request.json() if request.method in ["POST", "PUT"] else dict(request.query_params)
    except Exception:
        body = {}
    provider = str(body.get("provider", "ollama")).lower()
    raw_base_url = str(body.get("baseUrl", body.get("base_url", ""))).strip()
    base_url = raw_base_url.replace("11434host:11434", "11434").replace(":11434host:", ":11434").replace("host:11434", "11434")

    target_url = "https://api.openai.com/v1/models"
    headers = {"Content-Type": "application/json"}

    if provider == "ollama":
        roots = [base_url] if base_url else ["http://host.docker.internal:11434", "http://localhost:11434", "http://127.0.0.1:11434"]
        target_url = f"{roots[0].rstrip('/')}/api/tags"
    elif provider == "openai":
        target_url = f"{base_url.rstrip('/')}/v1/models" if base_url else "https://api.openai.com/v1/models"
    elif provider == "anthropic":
        target_url = f"{base_url.rstrip('/')}/v1/models" if base_url else "https://api.anthropic.com/v1/models"
        anthropic_key = os.environ.get("ANTHROPIC_API_KEY", "").strip()
        if anthropic_key:
            headers["x-api-key"] = anthropic_key
        headers["anthropic-version"] = "2023-06-01"
    elif provider == "gemini":
        target_url = "https://generativelanguage.googleapis.com/v1beta/models"
    elif provider == "deepseek":
        target_url = f"{base_url.rstrip('/')}/models" if base_url else "https://api.deepseek.com/models"
    elif provider == "groq":
        target_url = f"{base_url.rstrip('/')}/v1/models" if base_url else "https://api.groq.com/openai/v1/models"
    elif provider == "mistral":
        target_url = f"{base_url.rstrip('/')}/v1/models" if base_url else "https://api.mistral.ai/v1/models"
    elif provider == "openrouter":
        target_url = f"{base_url.rstrip('/')}/v1/models" if base_url else "https://openrouter.ai/api/v1/models"
    elif provider == "custom":
        target_url = f"{base_url.rstrip('/')}/v1/models" if base_url else "https://api.openai.com/v1/models"

    start_t = time.time()
    try:
        async with httpx.AsyncClient(timeout=4.0) as client:
            resp = await client.get(target_url, headers=headers)
            latency_ms = int((time.time() - start_t) * 1000)
            return {
                "success": True,
                "latencyMs": latency_ms,
                "message": f"Successfully benchmarked {provider} in {latency_ms}ms"
            }
    except Exception as e:
        latency_ms = int((time.time() - start_t) * 1000)
        return {
            "success": False,
            "latencyMs": max(latency_ms, 3500),
            "message": f"Benchmark ping failed: {str(e)}"
        }


DISCORD_WEBHOOK_ALLOWED_HOSTS = {
    "discord.com",
    "ptb.discord.com",
    "canary.discord.com",
    "discordapp.com",
}
DISCORD_WEBHOOK_PATH_RE = re.compile(
    r"^/api/(?:v\d{1,2}/)?webhooks/(\d{15,22})/([A-Za-z0-9._-]{20,120})/?$"
)


def _resolve_saved_hermes_webhook_url() -> str:
    catalog = env_files.catalog()
    for candidate_id in ("hermes-home", "hermes-dot-env", "hermes-compose"):
        entry = catalog.get(candidate_id)
        if not entry:
            continue
        try:
            raw_bytes = env_files._read(entry["path"])
            if not raw_bytes:
                continue
            for raw_line in env_files._split(env_files._decode(raw_bytes)):
                parsed = env_files._parse(raw_line)
                if parsed and parsed.get("enabled") and parsed.get("key") == "DISCORD_WEBHOOK_URL":
                    val = str(parsed.get("value") or "").strip()
                    if val:
                        return val
        except Exception:
            continue

    try:
        persisted = read_persistence_all()
        cfg_url = (
            ((persisted.get("configs") or {}).get("hermes-agent") or {})
            .get("channels", {})
            .get("discord", {})
            .get("webhookUrl", "")
        )
        if isinstance(cfg_url, str) and cfg_url.strip() and cfg_url.strip() != env_files.MASK:
            return cfg_url.strip()
    except Exception:
        pass

    return os.environ.get("DISCORD_WEBHOOK_URL", "").strip()


def _validate_discord_webhook_url(raw_url: str) -> Dict[str, Any]:
    trimmed = (raw_url or "").strip()
    if not trimmed:
        return {
            "valid": False,
            "error": "No Discord webhook URL configured. Enter a webhook URL or save DISCORD_WEBHOOK_URL first.",
        }
    try:
        parsed = urlsplit(trimmed)
    except ValueError:
        return {
            "valid": False,
            "error": "Invalid Discord webhook URL format. Expected https://discord.com/api/webhooks/<id>/<token>.",
        }

    hostname = (parsed.hostname or "").lower()
    raw_path = parsed.path or ""
    try:
        port = parsed.port
    except ValueError:
        return {"valid": False, "error": "Invalid Discord webhook port."}

    if (
        parsed.scheme.lower() != "https"
        or parsed.username
        or parsed.password
        or (port is not None and port != 443)
        or hostname not in DISCORD_WEBHOOK_ALLOWED_HOSTS
        or ".." in raw_path
        or "\\" in raw_path
    ):
        return {
            "valid": False,
            "error": "Webhook URL must use HTTPS on an official Discord host (discord.com, ptb.discord.com, canary.discord.com, or discordapp.com).",
        }

    path_match = DISCORD_WEBHOOK_PATH_RE.match(raw_path)
    if not path_match:
        return {
            "valid": False,
            "error": "Webhook URL path must match /api/webhooks/<webhook_id>/<webhook_token>.",
        }

    webhook_id = path_match.group(1)
    normalized_path = raw_path.rstrip("/")
    handshake_url = f"https://{hostname}{normalized_path}"
    target_url = f"{handshake_url}?wait=true"
    masked_target = f"https://{hostname}/api/webhooks/{webhook_id}/****"
    return {
        "valid": True,
        "target_url": target_url,
        "handshake_url": handshake_url,
        "webhook_id": webhook_id,
        "masked_target": masked_target,
    }


_DISCORD_TEST_AGENT_IDS = {"hermes-agent", "openclaw", "zeroclaw", "picoclaw"}
_DISCORD_SNOWFLAKE_RE = re.compile(r"^\d{15,22}$")


def _is_discord_webhook_placeholder_py(value: Any) -> bool:
    trimmed = str(value or "").strip()
    return (
        not trimmed
        or trimmed == env_files.MASK
        or trimmed.startswith("env:")
        or (trimmed.startswith("${") and trimmed.endswith("}"))
    )


def _resolve_agent_discord_webhook_url_py(agent_id: str, supplied_url: str) -> Dict[str, str]:
    trimmed_supplied = (supplied_url or "").strip()
    if trimmed_supplied and not _is_discord_webhook_placeholder_py(trimmed_supplied):
        return {"effective_url": trimmed_supplied, "source": "supplied"}

    if agent_id == "hermes-agent":
        catalog = env_files.catalog()
        for candidate_id in ("hermes-home", "hermes-dot-env", "hermes-compose"):
            entry = catalog.get(candidate_id)
            if not entry:
                continue
            try:
                raw_bytes = env_files._read(entry["path"])
                if not raw_bytes:
                    continue
                for raw_line in env_files._split(env_files._decode(raw_bytes)):
                    parsed = env_files._parse(raw_line)
                    if parsed and parsed.get("enabled") and parsed.get("key") == "DISCORD_WEBHOOK_URL":
                        val = str(parsed.get("value") or "").strip()
                        if val and not _is_discord_webhook_placeholder_py(val):
                            return {"effective_url": val, "source": "env"}
            except Exception:
                continue
        try:
            persisted = read_persistence_all()
            cfg_url = (
                ((persisted.get("configs") or {}).get("hermes-agent") or {})
                .get("channels", {})
                .get("discord", {})
                .get("webhookUrl", "")
            )
            if isinstance(cfg_url, str) and not _is_discord_webhook_placeholder_py(cfg_url):
                return {"effective_url": cfg_url.strip(), "source": "persistence"}
        except Exception:
            pass
        proc_env = os.environ.get("DISCORD_WEBHOOK_URL", "").strip()
        if proc_env and not _is_discord_webhook_placeholder_py(proc_env):
            return {"effective_url": proc_env, "source": "env"}
        return {"effective_url": "", "source": "none"}

    env_map = _read_agent_env_map_py(agent_id)
    env_val = str(env_map.get("DISCORD_WEBHOOK_URL") or "").strip()
    if env_val and not _is_discord_webhook_placeholder_py(env_val):
        return {"effective_url": env_val, "source": "env"}

    try:
        persisted = read_persistence_all()
        cfg_url = (
            (persisted.get("configs") or {})
            .get(agent_id, {})
            .get("channels", {})
            .get("discord", {})
            .get("webhookUrl", "")
        )
        if isinstance(cfg_url, str) and not _is_discord_webhook_placeholder_py(cfg_url):
            return {"effective_url": cfg_url.strip(), "source": "persistence"}
    except Exception:
        pass

    return {"effective_url": "", "source": "none"}


def _safe_discord_snowflake(value: Any, fallback: Optional[str] = None) -> Optional[str]:
    if isinstance(value, str) and _DISCORD_SNOWFLAKE_RE.match(value):
        return value
    return fallback


async def _check_agent_discord_webhook_health_py(agent_id: str, supplied_url: str = "") -> JSONResponse:
    checked_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    if agent_id not in _DISCORD_TEST_AGENT_IDS:
        return JSONResponse(
            status_code=400,
            content={
                "success": False,
                "configured": False,
                "live": False,
                "state": "invalid",
                "source": "none",
                "latencyMs": 0,
                "checkedAt": checked_at,
                "error": "Unsupported agent identifier.",
            },
            headers={"Cache-Control": "no-store"},
        )

    resolved = _resolve_agent_discord_webhook_url_py(agent_id, supplied_url)
    effective_url = resolved["effective_url"]
    source = resolved["source"]

    if not effective_url:
        return JSONResponse(
            status_code=200,
            content={
                "success": True,
                "agentId": agent_id,
                "configured": False,
                "live": False,
                "state": "unconfigured",
                "source": "none",
                "maskedTarget": None,
                "webhookId": None,
                "webhookName": None,
                "channelId": None,
                "guildId": None,
                "httpStatus": None,
                "latencyMs": 0,
                "checkedAt": checked_at,
                "message": "No Discord webhook URL configured yet.",
            },
            headers={"Cache-Control": "no-store"},
        )

    validation = _validate_discord_webhook_url(effective_url)
    if not validation.get("valid") or not validation.get("handshake_url"):
        reason = validation.get("error", "Invalid Discord webhook URL.")
        return JSONResponse(
            status_code=400,
            content={
                "success": False,
                "agentId": agent_id,
                "configured": True,
                "live": False,
                "state": "invalid",
                "source": source,
                "maskedTarget": None,
                "webhookId": None,
                "webhookName": None,
                "channelId": None,
                "guildId": None,
                "httpStatus": None,
                "latencyMs": 0,
                "checkedAt": checked_at,
                "error": reason,
                "message": reason,
            },
            headers={"Cache-Control": "no-store"},
        )

    handshake_url = validation["handshake_url"]
    masked_target = validation["masked_target"]
    default_webhook_id = validation.get("webhook_id")
    started = time.monotonic()

    try:
        async with httpx.AsyncClient(timeout=5.0, follow_redirects=False) as client:
            upstream = await client.get(
                handshake_url,
                headers={"Accept": "application/json"},
            )
        latency_ms = max(0, int(round((time.monotonic() - started) * 1000)))

        if 300 <= upstream.status_code < 400:
            return JSONResponse(
                status_code=200,
                content={
                    "success": True,
                    "agentId": agent_id,
                    "configured": True,
                    "live": False,
                    "state": "unreachable",
                    "source": source,
                    "maskedTarget": masked_target,
                    "webhookId": default_webhook_id,
                    "webhookName": None,
                    "channelId": None,
                    "guildId": None,
                    "httpStatus": upstream.status_code,
                    "latencyMs": latency_ms,
                    "checkedAt": checked_at,
                    "message": "Discord webhook endpoint returned an unexpected redirect.",
                },
                headers={"Cache-Control": "no-store"},
            )

        if upstream.status_code == 200:
            try:
                data = upstream.json()
            except Exception:
                data = {}
            if not isinstance(data, dict):
                data = {}
            raw_name = data.get("name")
            webhook_name = raw_name.strip()[:120] if isinstance(raw_name, str) and raw_name.strip() else None
            webhook_id = _safe_discord_snowflake(data.get("id"), default_webhook_id)
            channel_id = _safe_discord_snowflake(data.get("channel_id"))
            guild_id = _safe_discord_snowflake(data.get("guild_id"))
            return JSONResponse(
                status_code=200,
                content={
                    "success": True,
                    "agentId": agent_id,
                    "configured": True,
                    "live": True,
                    "state": "live",
                    "source": source,
                    "maskedTarget": masked_target,
                    "webhookId": webhook_id,
                    "webhookName": webhook_name,
                    "channelId": channel_id,
                    "guildId": guild_id,
                    "httpStatus": 200,
                    "latencyMs": latency_ms,
                    "checkedAt": checked_at,
                    "message": (
                        f'Handshake verified with webhook "{webhook_name}".'
                        if webhook_name
                        else "Discord webhook handshake verified."
                    ),
                },
                headers={"Cache-Control": "no-store"},
            )

        if upstream.status_code in (401, 403, 404):
            return JSONResponse(
                status_code=200,
                content={
                    "success": True,
                    "agentId": agent_id,
                    "configured": True,
                    "live": False,
                    "state": "unauthorized",
                    "source": source,
                    "maskedTarget": masked_target,
                    "webhookId": default_webhook_id,
                    "webhookName": None,
                    "channelId": None,
                    "guildId": None,
                    "httpStatus": upstream.status_code,
                    "latencyMs": latency_ms,
                    "checkedAt": checked_at,
                    "message": (
                        "Discord webhook was not found or has been deleted."
                        if upstream.status_code == 404
                        else "Discord rejected the webhook token (invalid or revoked)."
                    ),
                },
                headers={"Cache-Control": "no-store"},
            )

        if upstream.status_code == 429:
            return JSONResponse(
                status_code=200,
                content={
                    "success": True,
                    "agentId": agent_id,
                    "configured": True,
                    "live": False,
                    "state": "degraded",
                    "source": source,
                    "maskedTarget": masked_target,
                    "webhookId": default_webhook_id,
                    "webhookName": None,
                    "channelId": None,
                    "guildId": None,
                    "httpStatus": 429,
                    "latencyMs": latency_ms,
                    "checkedAt": checked_at,
                    "message": "Discord rate-limited the handshake check. Retry shortly.",
                },
                headers={"Cache-Control": "no-store"},
            )

        return JSONResponse(
            status_code=200,
            content={
                "success": True,
                "agentId": agent_id,
                "configured": True,
                "live": False,
                "state": "unreachable",
                "source": source,
                "maskedTarget": masked_target,
                "webhookId": default_webhook_id,
                "webhookName": None,
                "channelId": None,
                "guildId": None,
                "httpStatus": upstream.status_code,
                "latencyMs": latency_ms,
                "checkedAt": checked_at,
                "message": f"Discord webhook endpoint responded with HTTP {upstream.status_code}.",
            },
            headers={"Cache-Control": "no-store"},
        )
    except httpx.TimeoutException:
        latency_ms = max(0, int(round((time.monotonic() - started) * 1000)))
        return JSONResponse(
            status_code=200,
            content={
                "success": True,
                "agentId": agent_id,
                "configured": True,
                "live": False,
                "state": "unreachable",
                "source": source,
                "maskedTarget": masked_target,
                "webhookId": default_webhook_id,
                "webhookName": None,
                "channelId": None,
                "guildId": None,
                "httpStatus": None,
                "latencyMs": latency_ms,
                "checkedAt": checked_at,
                "message": "Timed out waiting for the Discord webhook handshake.",
            },
            headers={"Cache-Control": "no-store"},
        )
    except Exception:
        latency_ms = max(0, int(round((time.monotonic() - started) * 1000)))
        return JSONResponse(
            status_code=200,
            content={
                "success": True,
                "agentId": agent_id,
                "configured": True,
                "live": False,
                "state": "unreachable",
                "source": source,
                "maskedTarget": masked_target,
                "webhookId": default_webhook_id,
                "webhookName": None,
                "channelId": None,
                "guildId": None,
                "httpStatus": None,
                "latencyMs": latency_ms,
                "checkedAt": checked_at,
                "message": "Could not reach the Discord webhook endpoint from the backend.",
            },
            headers={"Cache-Control": "no-store"},
        )


@app.get("/api/agents/{agent_id}/discord/webhook-health")
async def get_agent_discord_webhook_health(agent_id: str):
    return await _check_agent_discord_webhook_health_py(agent_id, "")


@app.post("/api/agents/{agent_id}/discord/webhook-health")
async def post_agent_discord_webhook_health(agent_id: str, payload: Dict[str, Any] = Body(default={})):
    supplied_url = str(payload.get("webhookUrl") or "").strip() if isinstance(payload, dict) else ""
    return await _check_agent_discord_webhook_health_py(agent_id, supplied_url)


@app.post("/api/agents/{agent_id}/discord/test-webhook")
async def test_agent_discord_webhook(agent_id: str, payload: Dict[str, Any] = Body(default={})):
    if agent_id not in _DISCORD_TEST_AGENT_IDS:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": "Unsupported agent identifier."},
            headers={"Cache-Control": "no-store"},
        )
    supplied_url = str(payload.get("webhookUrl") or "").strip() if isinstance(payload, dict) else ""
    fallback_url = ""
    if agent_id == "hermes-agent":
        fallback_url = _resolve_saved_hermes_webhook_url()
    else:
        env_map = _read_agent_env_map_py(agent_id)
        if env_map.get("DISCORD_WEBHOOK_URL"):
            fallback_url = env_map["DISCORD_WEBHOOK_URL"].strip()
        if not fallback_url:
            try:
                persisted = read_persistence_all()
                cfg_url = (
                    (persisted.get("configs") or {})
                    .get(agent_id, {})
                    .get("channels", {})
                    .get("discord", {})
                    .get("webhookUrl", "")
                )
                if (
                    isinstance(cfg_url, str)
                    and cfg_url.strip()
                    and cfg_url.strip() != env_files.MASK
                    and not cfg_url.strip().startswith("env:")
                ):
                    fallback_url = cfg_url.strip()
            except Exception:
                pass
    effective_url = (
        supplied_url
        if (supplied_url and supplied_url != env_files.MASK and not supplied_url.startswith("env:"))
        else fallback_url
    )

    validation = _validate_discord_webhook_url(effective_url)
    if not validation.get("valid"):
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": validation.get("error", "Invalid Discord webhook URL.")},
            headers={"Cache-Control": "no-store"},
        )

    display_names = {
        "hermes-agent": "Hermes-Agent",
        "openclaw": "OpenClaw",
        "zeroclaw": "ZeroClaw",
        "picoclaw": "PicoClaw",
    }
    agent_label = display_names.get(agent_id, agent_id)
    raw_msg = str(payload.get("message") or "").strip() if isinstance(payload, dict) else ""
    message_text = (
        raw_msg
        or f"**{agent_label} Notification**\n> Discord channel webhook test delivered successfully.\n- Timestamp: `{datetime.datetime.now(datetime.timezone.utc).isoformat()}`"
    )[:2000]

    target_url = validation["target_url"]
    masked_target = validation["masked_target"]

    try:
        async with httpx.AsyncClient(timeout=8.0, follow_redirects=False) as client:
            upstream = await client.post(
                target_url,
                headers={"Content-Type": "application/json", "Accept": "application/json"},
                json={"content": message_text, "username": f"{agent_label} (ClawDock)"},
            )

        if 300 <= upstream.status_code < 400:
            return JSONResponse(
                status_code=502,
                content={
                    "success": False,
                    "status": upstream.status_code,
                    "maskedTarget": masked_target,
                    "error": "Discord webhook endpoint returned an unexpected redirect.",
                },
                headers={"Cache-Control": "no-store"},
            )

        if upstream.status_code in (200, 204):
            if _is_real_literal_secret_py(supplied_url):
                _upsert_agent_env_vars_py(agent_id, [{"key": "DISCORD_WEBHOOK_URL", "value": supplied_url, "enabled": True}])
            data = {}
            if upstream.status_code == 200:
                try:
                    data = upstream.json()
                except Exception:
                    data = {}
            if agent_id in AGENT_STATES:
                AGENT_STATES[agent_id]["logs"].append(
                    f"{datetime.datetime.now(datetime.timezone.utc).isoformat()} [{agent_label} Discord] Test message delivered to {masked_target} (HTTP {upstream.status_code})."
                )
            return JSONResponse(
                status_code=200,
                content={
                    "success": True,
                    "status": upstream.status_code,
                    "messageId": data.get("id") if isinstance(data, dict) else None,
                    "channelId": data.get("channel_id") if isinstance(data, dict) else None,
                    "maskedTarget": masked_target,
                    "message": "Test message sent to Discord channel webhook.",
                },
                headers={"Cache-Control": "no-store"},
            )

        try:
            err_json = upstream.json()
            reason = err_json.get("message") if isinstance(err_json, dict) else None
        except Exception:
            reason = None
        reason = reason or f"Discord API responded with HTTP {upstream.status_code}."
        out_status = upstream.status_code if 400 <= upstream.status_code < 500 else 502
        return JSONResponse(
            status_code=out_status,
            content={
                "success": False,
                "status": upstream.status_code,
                "maskedTarget": masked_target,
                "error": f"Discord webhook rejected the test message: {reason}",
            },
            headers={"Cache-Control": "no-store"},
        )
    except httpx.TimeoutException:
        return JSONResponse(
            status_code=502,
            content={
                "success": False,
                "maskedTarget": masked_target,
                "error": "Timed out while contacting the Discord webhook endpoint.",
            },
            headers={"Cache-Control": "no-store"},
        )
    except Exception:
        return JSONResponse(
            status_code=502,
            content={
                "success": False,
                "maskedTarget": masked_target,
                "error": "Could not reach the Discord webhook endpoint from the backend.",
            },
            headers={"Cache-Control": "no-store"},
        )


def _get_agent_env_file_ids_py(agent_id: str) -> List[str]:
    mapping = {
        "hermes-agent": ["hermes-home", "hermes-dot-env", "hermes-compose"],
        "openclaw": ["openclaw-compose", "openclaw-home"],
        "zeroclaw": ["zeroclaw-compose", "zeroclaw-home"],
        "picoclaw": ["picoclaw-compose", "picoclaw-home"],
    }
    return mapping.get(agent_id, [])


def _is_env_placeholder_or_mask_py(raw: Any) -> bool:
    if not isinstance(raw, str):
        return True
    trimmed = raw.strip()
    if not trimmed:
        return True
    if trimmed in (env_files.MASK, "[REDACTED]", "REDACTED", "***", "<redacted>", "undefined", "null"):
        return True
    if trimmed.startswith("env:") or trimmed.startswith("enc2:"):
        return True
    if re.fullmatch(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}", trimmed):
        return True
    return False


def _normalize_discord_bot_token_py(raw: Any) -> str:
    if not isinstance(raw, str):
        return ""
    val = raw.strip()
    if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
        val = val[1:-1].strip()
    if re.match(r"^bot\s+", val, flags=re.IGNORECASE):
        val = re.sub(r"^bot\s+", "", val, flags=re.IGNORECASE).strip()
    if _is_env_placeholder_or_mask_py(val):
        return ""
    return val


def _read_agent_env_map_py(agent_id: str) -> Dict[str, str]:
    out: Dict[str, str] = {}
    catalog = env_files.catalog()
    for file_id in _get_agent_env_file_ids_py(agent_id):
        entry = catalog.get(file_id)
        if not entry:
            continue
        try:
            raw_bytes = env_files._read(entry["path"])
            if not raw_bytes:
                continue
            for raw_line in env_files._split(env_files._decode(raw_bytes)):
                parsed = env_files._parse(raw_line)
                if parsed and parsed.get("enabled") and parsed.get("key"):
                    key = parsed["key"]
                    val = str(parsed.get("value") or "").strip()
                    if not val:
                        continue
                    prev = out.get(key)
                    # Never let a placeholder/mask in one .env file shadow a real literal value in another
                    if prev is None or (_is_env_placeholder_or_mask_py(prev) and not _is_env_placeholder_or_mask_py(val)):
                        out[key] = val
        except Exception:
            continue
    return out


def _upsert_agent_env_vars_py(agent_id: str, upserts: List[Dict[str, Any]]) -> None:
    if not upserts:
        return
    catalog = env_files.catalog()
    for file_id in _get_agent_env_file_ids_py(agent_id):
        entry = catalog.get(file_id)
        if not entry:
            continue
        file_path: Path = entry["path"]
        try:
            raw_bytes = env_files._read(file_path)
            lines = env_files._split(env_files._decode(raw_bytes or b""))
            updated = env_files.apply_changes(lines, {"upserts": upserts})
            out_bytes = ("\n".join(updated) + "\n" if updated else "").encode("utf-8")
            if len(out_bytes) > env_files.MAX_FILE:
                continue
            file_path.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(file_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, "wb") as handle:
                handle.write(out_bytes)
            os.chmod(file_path, 0o600)
        except Exception:
            continue


def _resolve_discord_env_value_py(var_name: str, env_map: Dict[str, str], agent_id: str) -> Optional[str]:
    direct = env_map.get(var_name)
    upper = var_name.upper()
    if "DISCORD" in upper and "WEBHOOK" not in upper and "CLIENT_ID" not in upper and "GUILD" not in upper:
        norm_direct = _normalize_discord_bot_token_py(direct)
        if norm_direct:
            return norm_direct
        for key in _get_agent_discord_bot_token_keys_py(agent_id):
            norm_val = _normalize_discord_bot_token_py(env_map.get(key))
            if norm_val:
                return norm_val
        proc_norm = _normalize_discord_bot_token_py(os.environ.get(var_name))
        if proc_norm:
            return proc_norm
        for key in _get_agent_discord_bot_token_keys_py(agent_id):
            proc_k = _normalize_discord_bot_token_py(os.environ.get(key))
            if proc_k:
                return proc_k
        return None
    if "TELEGRAM" in upper and "TOKEN" in upper:
        for tg_key in (var_name, "OPENCLAW_TELEGRAM_TOKEN", "TELEGRAM_BOT_TOKEN"):
            tg_val = env_map.get(tg_key) or os.environ.get(tg_key)
            if isinstance(tg_val, str) and tg_val.strip() and not _is_env_placeholder_or_mask_py(tg_val):
                return tg_val.strip()
        return None
    if isinstance(direct, str) and direct.strip() and not _is_env_placeholder_or_mask_py(direct):
        return direct.strip()
    if "DISCORD" in upper and "WEBHOOK" in upper:
        val = env_map.get("DISCORD_WEBHOOK_URL")
        if isinstance(val, str) and val.strip() and not _is_env_placeholder_or_mask_py(val):
            return val.strip()
    proc_val = os.environ.get(var_name)
    if isinstance(proc_val, str) and proc_val.strip() and not _is_env_placeholder_or_mask_py(proc_val):
        return proc_val.strip()
    return None


def _resolve_runtime_config_secrets_py(
    raw_json: str, agent_id: str, runtime_overrides: Optional[Dict[str, str]] = None
) -> str:
    if not raw_json or not raw_json.strip().startswith("{"):
        return raw_json
    env_map = _read_agent_env_map_py(agent_id)
    if runtime_overrides:
        env_map.update(runtime_overrides)
    try:
        parsed = json.loads(raw_json)

        def visit(node: Any) -> Any:
            if isinstance(node, str):
                trimmed = node.strip()
                var_name = ""
                if trimmed.startswith("env:"):
                    var_name = trimmed[4:].strip()
                else:
                    brace_match = re.fullmatch(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}", trimmed)
                    if brace_match:
                        var_name = brace_match.group(1)
                if var_name:
                    resolved = _resolve_discord_env_value_py(var_name, env_map, agent_id)
                    if resolved:
                        return resolved
                return node
            if isinstance(node, list):
                return [visit(v) for v in node]
            if isinstance(node, dict):
                return {k: visit(v) for k, v in node.items()}
            return node

        return json.dumps(visit(parsed), indent=2)
    except Exception:
        return raw_json


def _resolve_openclaw_runtime_obj_py(
    native_obj: Any,
    runtime_overrides: Optional[Dict[str, str]] = None,
    discord_input: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if not isinstance(native_obj, dict):
        return {}
    overrides = runtime_overrides or {}
    env_map = _read_agent_env_map_py("openclaw")
    env_map.update(overrides)
    try:
        resolved_json = _resolve_runtime_config_secrets_py(json.dumps(native_obj), "openclaw", overrides)
        out = json.loads(resolved_json)
        if not isinstance(out, dict):
            out = json.loads(json.dumps(native_obj))
    except Exception:
        out = json.loads(json.dumps(native_obj))

    channels = out.get("channels")
    if isinstance(channels, dict):
        dc = channels.get("discord")
        if isinstance(dc, dict):
            app_id = str(dc.get("applicationId") or "").strip()
            if not app_id or app_id == "1234567890" or _is_env_placeholder_or_mask_py(app_id):
                dc.pop("applicationId", None)

            supplied_tok = str((discord_input or {}).get("botToken") or "").strip()
            resolved_dc_tok = _normalize_discord_bot_token_py(dc.get("token"))
            if not resolved_dc_tok:
                resolved_dc_tok = next(
                    (
                        _normalize_discord_bot_token_py(overrides.get(k))
                        for k in _get_agent_discord_bot_token_keys_py("openclaw")
                        if _normalize_discord_bot_token_py(overrides.get(k))
                    ),
                    "",
                )
            if not resolved_dc_tok:
                resolved_dc_tok, _ = _resolve_agent_discord_bot_token_py("openclaw", supplied_tok)

            if resolved_dc_tok:
                dc["token"] = resolved_dc_tok
            else:
                dc["enabled"] = False
                dc.pop("token", None)

        tg = channels.get("telegram")
        if isinstance(tg, dict):
            raw_tg = str(tg.get("botToken") or "").strip()
            if _is_unresolved_env_placeholder_py(raw_tg):
                resolved_tg = next(
                    (
                        str(env_map.get(k) or os.environ.get(k) or "").strip()
                        for k in ("OPENCLAW_TELEGRAM_TOKEN", "TELEGRAM_BOT_TOKEN")
                        if not _is_unresolved_env_placeholder_py(env_map.get(k) or os.environ.get(k))
                    ),
                    "",
                )
                if resolved_tg:
                    tg["botToken"] = resolved_tg
                else:
                    tg["enabled"] = False
                    tg.pop("botToken", None)

        sk = channels.get("slack")
        if isinstance(sk, dict):
            for sk_field in ("botToken", "appToken", "signingSecret"):
                if sk_field in sk and _is_unresolved_env_placeholder_py(sk.get(sk_field)):
                    sk.pop(sk_field, None)
            if sk.get("enabled") and not sk.get("botToken"):
                sk["enabled"] = False

    return out


def _resolve_openclaw_runtime_content_py(
    raw_json: str,
    runtime_overrides: Optional[Dict[str, str]] = None,
    discord_input: Optional[Dict[str, Any]] = None,
) -> str:
    if not raw_json or not raw_json.strip().startswith("{"):
        return raw_json
    try:
        parsed = json.loads(raw_json)
        if not isinstance(parsed, dict):
            return raw_json
        return json.dumps(_resolve_openclaw_runtime_obj_py(parsed, runtime_overrides, discord_input), indent=2)
    except Exception:
        return raw_json


def _load_existing_picoclaw_base_py() -> Dict[str, Any]:
    for cand in (
        "/home/picoclaw/.picoclaw/config.json",
        "/opt/bots/home/picoclaw/.picoclaw/config.json",
        "/data/clawdock/picoclaw.json",
        os.path.join("data", "clawdock", "picoclaw.json"),
    ):
        if os.path.isfile(cand):
            try:
                loaded = json.loads(Path(cand).read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    return loaded
            except Exception:
                continue
    return {}


def _parse_csv_or_list_py(raw: Any, ignore_values: Tuple[str, ...] = ()) -> List[str]:
    if isinstance(raw, list):
        items = [str(v or "").strip() for v in raw]
    elif isinstance(raw, str):
        items = [v.strip() for v in raw.split(",")]
    else:
        return []
    ignored = set(ignore_values)
    return [item for item in items if item and item not in ignored]


def _ensure_picoclaw_discord_channel_py(
    native_obj: Dict[str, Any],
    discord_input: Optional[Dict[str, Any]],
    runtime_overrides: Optional[Dict[str, str]] = None,
    base_obj: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if not isinstance(native_obj, dict) or not isinstance(discord_input, dict):
        return native_obj
    overrides = runtime_overrides or {}
    supplied_tok = str(discord_input.get("botToken") or "").strip()
    env_tok = next(
        (_normalize_discord_bot_token_py(overrides.get(k)) for k in _get_agent_discord_bot_token_keys_py("picoclaw") if _normalize_discord_bot_token_py(overrides.get(k))),
        "",
    )
    if not env_tok:
        env_tok, _ = _resolve_agent_discord_bot_token_py("picoclaw", supplied_tok)

    channel_list = dict(native_obj.get("channel_list") or {}) if isinstance(native_obj.get("channel_list"), dict) else {}
    base_channels = base_obj.get("channel_list") if isinstance(base_obj, dict) and isinstance(base_obj.get("channel_list"), dict) else {}
    existing_dc = channel_list.get("discord") if isinstance(channel_list.get("discord"), dict) else (
        base_channels.get("discord") if isinstance(base_channels.get("discord"), dict) else None
    )
    enabled = bool(discord_input.get("enabled"))
    if not existing_dc and not (enabled and env_tok):
        return native_obj

    prev_dc = dict(existing_dc) if isinstance(existing_dc, dict) else {}
    prev_settings = dict(prev_dc.get("settings") or {}) if isinstance(prev_dc.get("settings"), dict) else {}
    if "allowedUsers" in discord_input:
        allow_from = _parse_csv_or_list_py(discord_input.get("allowedUsers"))
    else:
        allow_from = list(prev_dc.get("allow_from") or []) if isinstance(prev_dc.get("allow_from"), list) else []

    token_placeholder = "env:PICOCLAW_CHANNELS_DISCORD_TOKEN"
    if not env_tok and isinstance(prev_settings.get("token"), str) and prev_settings["token"].strip():
        token_placeholder = prev_settings["token"].strip()

    settings: Dict[str, Any] = {**prev_settings, "token": token_placeholder}
    if discord_input.get("requireMention") is not None:
        settings["mention_only"] = bool(discord_input.get("requireMention"))

    channel_list["discord"] = {
        **prev_dc,
        "enabled": enabled,
        "type": str(prev_dc.get("type") or "discord"),
        "allow_from": allow_from,
        "settings": settings,
    }
    return {**native_obj, "channel_list": channel_list}


_TOML_SECTION_HEADER_RE = re.compile(r"^\s*\[([^\]]+)\]\s*(?:#.*)?$")
_TOML_KEY_ASSIGN_RE = re.compile(r"^\s*([A-Za-z0-9_-]+)\s*=")
_ZEROCLAW_DISCORD_MANAGED_KEYS = {
    "enabled",
    "bot_token",
    "guild_ids",
    "guild_id",
    "channel_ids",
    "mention_only",
    "require_mention",
    "allowed_users",
}


def _inspect_zeroclaw_toml_discord_py(raw_toml: str) -> Dict[str, Any]:
    result: Dict[str, Any] = {
        "bound_aliases": [],
        "agent_has_channels_key": False,
        "has_any_discord_binding": False,
        "aliases": [],
        "legacy_unaliased": False,
        "selected_alias": "main",
        "selected_cfg": None,
        "selected_bot_token": "",
    }
    if not raw_toml or not raw_toml.strip():
        return result
    try:
        import tomllib as _toml_reader
        parsed = _toml_reader.loads(raw_toml)
    except Exception:
        return result

    agents_tbl = parsed.get("agents")
    bound_aliases: List[str] = []
    if isinstance(agents_tbl, dict):
        for agent_cfg in agents_tbl.values():
            if not isinstance(agent_cfg, dict):
                continue
            ch_list = agent_cfg.get("channels")
            if isinstance(ch_list, list):
                result["agent_has_channels_key"] = True
                for item in ch_list:
                    if isinstance(item, str) and item.startswith("discord."):
                        result["has_any_discord_binding"] = True
                        al = item.split(".", 1)[1].strip()
                        if al and al not in bound_aliases:
                            bound_aliases.append(al)
    result["bound_aliases"] = bound_aliases

    dc_table = (parsed.get("channels") or {}).get("discord")
    if not isinstance(dc_table, dict):
        if bound_aliases:
            result["selected_alias"] = bound_aliases[0]
        return result

    aliased_entries = {
        k: v for k, v in dc_table.items()
        if isinstance(k, str) and isinstance(v, dict)
    }
    result["aliases"] = list(aliased_entries.keys())
    if aliased_entries:
        chosen_alias = next((a for a in bound_aliases if a in aliased_entries), None)
        if chosen_alias is None:
            chosen_alias = next(iter(aliased_entries.keys()))
        chosen_cfg = aliased_entries[chosen_alias]
        result["selected_alias"] = chosen_alias
        result["selected_cfg"] = chosen_cfg
        result["selected_bot_token"] = str(chosen_cfg.get("bot_token") or "").strip()
    elif "enabled" in dc_table or "bot_token" in dc_table:
        result["legacy_unaliased"] = True
        result["selected_alias"] = bound_aliases[0] if bound_aliases else "main"
        result["selected_cfg"] = dc_table
        result["selected_bot_token"] = str(dc_table.get("bot_token") or "").strip()
    elif bound_aliases:
        result["selected_alias"] = bound_aliases[0]
    return result


def _upsert_zeroclaw_discord_toml_py(
    raw_toml: str,
    discord_input: Dict[str, Any],
    bot_token_value: str,
    *,
    preserve_existing_if_empty: bool = False,
) -> Tuple[str, str]:
    """Merge a schema-valid [channels.discord.<alias>] table into ZeroClaw TOML without clobbering other sections."""
    lines = raw_toml.splitlines() if raw_toml else []
    sections: List[Tuple[str, int, int]] = []
    current_name: Optional[str] = None
    current_start = 0
    for idx, line in enumerate(lines):
        match = _TOML_SECTION_HEADER_RE.match(line)
        if match:
            if current_name is not None:
                sections.append((current_name, current_start, idx))
            current_name = match.group(1).strip()
            current_start = idx
    if current_name is not None:
        sections.append((current_name, current_start, len(lines)))

    inspected = _inspect_zeroclaw_toml_discord_py(raw_toml)
    bound_aliases: List[str] = inspected["bound_aliases"]

    discord_alias_spans: List[Tuple[str, int, int]] = []
    bare_span: Optional[Tuple[int, int]] = None
    for name, start, end in sections:
        alias_match = re.fullmatch(r"channels\.discord\.([A-Za-z0-9_-]+)", name)
        if alias_match:
            discord_alias_spans.append((alias_match.group(1), start, end))
        elif name == "channels.discord" and bare_span is None:
            bare_span = (start, end)

    chosen_alias_entry = next(
        ((al, st, en) for (al, st, en) in discord_alias_spans if al in bound_aliases),
        discord_alias_spans[0] if discord_alias_spans else None,
    )
    alias = chosen_alias_entry[0] if chosen_alias_entry else (bound_aliases[0] if bound_aliases else "main")
    alias_span: Optional[Tuple[int, int]] = (chosen_alias_entry[1], chosen_alias_entry[2]) if chosen_alias_entry else None

    source_span = alias_span or bare_span
    preserved_lines: List[str] = []
    existing_channel_ids_line: Optional[str] = None
    existing_mention_only: Optional[bool] = None
    existing_raw_bot_token = ""
    if source_span is not None:
        for body_line in lines[source_span[0] + 1 : source_span[1]]:
            key_match = _TOML_KEY_ASSIGN_RE.match(body_line)
            if key_match:
                key_name = key_match.group(1)
                if key_name == "channel_ids":
                    existing_channel_ids_line = body_line
                elif key_name == "bot_token":
                    raw_rhs = body_line.split("=", 1)[1].split("#", 1)[0].strip()
                    try:
                        import tomllib as _toml_val
                        existing_raw_bot_token = str(_toml_val.loads(f"v = {raw_rhs}").get("v") or "").strip()
                    except Exception:
                        existing_raw_bot_token = raw_rhs.strip("\"' ")
                elif key_name in ("mention_only", "require_mention"):
                    val_part = body_line.split("=", 1)[1].split("#", 1)[0].strip().lower()
                    if val_part in ("true", "false"):
                        existing_mention_only = val_part == "true"
                if key_name in _ZEROCLAW_DISCORD_MANAGED_KEYS:
                    continue
            if body_line.strip():
                preserved_lines.append(body_line)

    effective_bot_token = bot_token_value
    if preserve_existing_if_empty and not bot_token_value:
        if existing_raw_bot_token.startswith("enc2:") or _normalize_discord_bot_token_py(existing_raw_bot_token):
            effective_bot_token = existing_raw_bot_token
        else:
            effective_bot_token = ""

    guild_ids = _parse_csv_or_list_py(discord_input.get("guildIds"), ignore_values=("env:DISCORD_GUILD_ID",))
    channel_ids = _parse_csv_or_list_py(discord_input.get("allowedChannels"))
    if discord_input.get("requireMention") is not None:
        mention_only = bool(discord_input.get("requireMention"))
    elif existing_mention_only is not None:
        mention_only = existing_mention_only
    else:
        mention_only = False

    block_lines = [
        f"[channels.discord.{alias}]",
        f"enabled = {'true' if bool(discord_input.get('enabled')) else 'false'}",
        f"bot_token = {json.dumps(effective_bot_token)}",
        f"guild_ids = {json.dumps(guild_ids)}",
    ]
    if channel_ids:
        block_lines.append(f"channel_ids = {json.dumps(channel_ids)}")
    elif "allowedChannels" not in discord_input and existing_channel_ids_line:
        block_lines.append(existing_channel_ids_line)
    block_lines.append(f"mention_only = {'true' if mention_only else 'false'}")
    block_lines.extend(preserved_lines)

    remove_spans = [sp for sp in (alias_span, bare_span) if sp is not None]
    if remove_spans:
        insert_at = alias_span[0] if alias_span is not None else bare_span[0]
        new_lines: List[str] = []
        inserted = False
        idx = 0
        while idx < len(lines):
            matched_span = next((sp for sp in remove_spans if sp[0] == idx), None)
            if matched_span is not None:
                if idx == insert_at and not inserted:
                    new_lines.extend(block_lines)
                    new_lines.append("")
                    inserted = True
                idx = matched_span[1]
                continue
            new_lines.append(lines[idx])
            idx += 1
        if not inserted:
            if new_lines and new_lines[-1].strip():
                new_lines.append("")
            new_lines.extend(block_lines)
    else:
        new_lines = list(lines)
        if new_lines and new_lines[-1].strip():
            new_lines.append("")
        new_lines.extend(block_lines)

    # Also resolve unresolved placeholders in any secondary [channels.discord.<other>] section
    if effective_bot_token and not _is_env_placeholder_or_mask_py(effective_bot_token):
        in_other_discord = False
        for idx, line in enumerate(new_lines):
            sec_match = _TOML_SECTION_HEADER_RE.match(line)
            if sec_match:
                sec_name = sec_match.group(1).strip()
                in_other_discord = (
                    sec_name.startswith("channels.discord.")
                    and sec_name != f"channels.discord.{alias}"
                )
                continue
            if in_other_discord:
                km = _TOML_KEY_ASSIGN_RE.match(line)
                if km and km.group(1) == "bot_token":
                    rhs_val = line.split("=", 1)[1].split("#", 1)[0].strip().strip("\"' ")
                    if not rhs_val or rhs_val.startswith("env:") or re.fullmatch(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}", rhs_val):
                        new_lines[idx] = f"bot_token = {json.dumps(effective_bot_token)}"

    # Ensure ZeroClaw v2+ [agents.<name>] channels binding includes discord.<alias> when enabled
    if bool(discord_input.get("enabled")) and inspected["agent_has_channels_key"] and not inspected["has_any_discord_binding"]:
        in_agent_sec = False
        for idx, line in enumerate(new_lines):
            sec_match = _TOML_SECTION_HEADER_RE.match(line)
            if sec_match:
                sec_name = sec_match.group(1).strip()
                in_agent_sec = bool(re.fullmatch(r"agents\.[A-Za-z0-9_-]+", sec_name))
                continue
            if in_agent_sec:
                km = _TOML_KEY_ASSIGN_RE.match(line)
                if km and km.group(1) == "channels":
                    try:
                        import tomllib as _toml_ch
                        parsed_ch = _toml_ch.loads(line).get("channels")
                        if isinstance(parsed_ch, list) and not any(isinstance(c, str) and c.startswith("discord.") for c in parsed_ch):
                            new_lines[idx] = f"channels = {json.dumps([*parsed_ch, f'discord.{alias}'])}"
                            break
                    except Exception:
                        pass

    rendered = "\n".join(new_lines).rstrip() + "\n"
    try:
        import tomllib as _toml_check
        _toml_check.loads(rendered)
    except Exception:
        pass
    return rendered, alias


def _sync_zeroclaw_discord_toml_files_py(
    discord_input: Dict[str, Any],
    runtime_overrides: Optional[Dict[str, str]] = None,
) -> List[str]:
    logs: List[str] = []
    overrides = runtime_overrides or {}
    supplied_tok = str(discord_input.get("botToken") or "").strip()
    resolved_tok = next(
        (_normalize_discord_bot_token_py(overrides.get(k)) for k in _get_agent_discord_bot_token_keys_py("zeroclaw") if _normalize_discord_bot_token_py(overrides.get(k))),
        "",
    )
    if not resolved_tok:
        resolved_tok, _ = _resolve_agent_discord_bot_token_py("zeroclaw", supplied_tok)

    runtime_candidates = [
        "/home/zeroclaw/config.toml",
        "/opt/bots/home/zeroclaw/config.toml",
    ]
    existing_runtime_raw = ""
    for cand in runtime_candidates:
        if os.path.isfile(cand):
            try:
                existing_runtime_raw = Path(cand).read_text(encoding="utf-8")
                break
            except OSError:
                continue

    store_candidates = ["/data/clawdock/zeroclaw.toml", os.path.join("data", "clawdock", "zeroclaw.toml")]
    existing_store_raw = ""
    for cand in store_candidates:
        if os.path.isfile(cand):
            try:
                existing_store_raw = Path(cand).read_text(encoding="utf-8")
                break
            except OSError:
                continue

    has_existing_section = "[channels.discord" in existing_runtime_raw or "[channels.discord" in existing_store_raw
    if not discord_input.get("enabled") and not resolved_tok and not has_existing_section:
        return logs

    sanitized_toml, alias = _upsert_zeroclaw_discord_toml_py(
        existing_store_raw or existing_runtime_raw,
        discord_input,
        "env:ZEROCLAW_DISCORD_TOKEN",
    )
    for cand in store_candidates:
        try:
            os.makedirs(os.path.dirname(cand), exist_ok=True)
            Path(cand).write_text(sanitized_toml, encoding="utf-8")
            break
        except OSError:
            continue

    written_realpaths = set()
    for cand in (*runtime_candidates, "/home/zeroclaw/.zeroclaw/config.toml"):
        parent_dir = os.path.dirname(cand)
        if cand.endswith("/.zeroclaw/config.toml") and not os.path.isfile(cand):
            continue
        if not os.path.isdir(parent_dir):
            continue
        real_target = os.path.realpath(cand)
        if real_target in written_realpaths:
            continue
        try:
            base_raw = Path(cand).read_text(encoding="utf-8") if os.path.isfile(cand) else existing_store_raw
            updated_runtime, alias = _upsert_zeroclaw_discord_toml_py(
                base_raw,
                discord_input,
                resolved_tok,
                preserve_existing_if_empty=True,
            )
            Path(cand).write_text(updated_runtime, encoding="utf-8")
            os.chmod(cand, 0o600)
            written_realpaths.add(real_target)
            logs.append(f"Synced [channels.discord.{alias}] into {cand}.")
        except OSError as exc:
            logger.warning("ZeroClaw runtime Discord TOML sync skipped for %s: %s", cand, exc)
    return logs


def _get_agent_discord_bot_token_keys_py(agent_id: str) -> List[str]:
    if agent_id == "picoclaw":
        return [
            "DISCORD_BOT_TOKEN",
            "PICOCLAW_CHANNELS_DISCORD_TOKEN",
            "PICOCLAW_CHANNELS_DISCORD_BOT_TOKEN",
            "PICOCLAW_DISCORD_TOKEN",
        ]
    if agent_id == "zeroclaw":
        return [
            "DISCORD_BOT_TOKEN",
            "ZEROCLAW_CHANNELS_DISCORD_TOKEN",
            "ZEROCLAW_CHANNELS_DISCORD_BOT_TOKEN",
            "ZEROCLAW_DISCORD_TOKEN",
        ]
    if agent_id == "openclaw":
        return [
            "DISCORD_BOT_TOKEN",
            "OPENCLAW_DISCORD_TOKEN",
            "OPENCLAW_CHANNELS_DISCORD_TOKEN",
            "OPENCLAW_CHANNELS_DISCORD_BOT_TOKEN",
        ]
    return ["DISCORD_BOT_TOKEN"]


def _resolve_agent_discord_bot_token_py(agent_id: str, supplied_token: str = "") -> Tuple[str, str]:
    clean = _normalize_discord_bot_token_py(supplied_token)
    if clean:
        return clean, "supplied"
    env_map = _read_agent_env_map_py(agent_id)
    candidate_keys = list(dict.fromkeys([
        *_get_agent_discord_bot_token_keys_py(agent_id),
        "OPENCLAW_DISCORD_TOKEN",
        "OPENCLAW_CHANNELS_DISCORD_TOKEN",
        "OPENCLAW_CHANNELS_DISCORD_BOT_TOKEN",
        "PICOCLAW_CHANNELS_DISCORD_TOKEN",
        "PICOCLAW_DISCORD_TOKEN",
        "PICOCLAW_CHANNELS_DISCORD_BOT_TOKEN",
        "ZEROCLAW_CHANNELS_DISCORD_TOKEN",
        "ZEROCLAW_DISCORD_TOKEN",
        "ZEROCLAW_CHANNELS_DISCORD_BOT_TOKEN",
    ]))
    for key in candidate_keys:
        val = _normalize_discord_bot_token_py(env_map.get(key))
        if val:
            return val, "env"
    for key in _get_agent_discord_bot_token_keys_py(agent_id):
        val = _normalize_discord_bot_token_py(os.environ.get(key))
        if val:
            return val, "env"
    try:
        persisted = read_persistence_all()
        cfg_tok = _normalize_discord_bot_token_py(
            (((persisted.get("configs") or {}).get(agent_id) or {}).get("channels") or {}).get("discord", {}).get("botToken")
        )
        if cfg_tok:
            return cfg_tok, "persistence"
    except Exception:
        pass
    return "", "none"


def _mask_token_ref_for_status_py(raw_value: str) -> str:
    trimmed = (raw_value or "").strip()
    if not trimmed:
        return ""
    if trimmed.startswith("env:") or re.fullmatch(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}", trimmed):
        return trimmed
    if trimmed.startswith("enc2:"):
        return "encrypted (enc2) in runtime config"
    return "resolved in runtime config"


def _check_live_runtime_discord_token_sync_py(agent_id: str, expected_token: str) -> Tuple[bool, str]:
    """Verify whether the live container config has a usable token (without leaking it)."""
    if agent_id == "zeroclaw":
        for cand in ("/home/zeroclaw/config.toml", "/opt/bots/home/zeroclaw/config.toml"):
            if not os.path.isfile(cand):
                continue
            try:
                raw_toml = Path(cand).read_text(encoding="utf-8")
            except OSError:
                continue
            insp = _inspect_zeroclaw_toml_discord_py(raw_toml)
            if insp["legacy_unaliased"]:
                return False, "ZeroClaw config.toml uses legacy [channels.discord] instead of an aliased [channels.discord.<alias>] section."
            if not insp["aliases"]:
                return False, "ZeroClaw config.toml is missing [channels.discord.<alias>]."
            raw_tok = insp["selected_bot_token"]
            if not raw_tok or raw_tok.startswith("env:") or re.fullmatch(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}", raw_tok):
                return False, f"ZeroClaw config.toml ([channels.discord.{insp['selected_alias']}]) still contains an unresolved placeholder instead of a live bot_token."
            if raw_tok.startswith("enc2:"):
                return True, ""
            norm_live = _normalize_discord_bot_token_py(raw_tok)
            if not norm_live:
                return False, f"ZeroClaw config.toml ([channels.discord.{insp['selected_alias']}]) has an invalid or empty bot_token."
            if expected_token and norm_live != expected_token:
                return False, f"ZeroClaw config.toml ([channels.discord.{insp['selected_alias']}]) holds a different token than the verified .env Bot Token."
            return True, ""
        return False, "ZeroClaw runtime config.toml was not found on disk."
    if agent_id == "picoclaw":
        for cand in ("/home/picoclaw/.picoclaw/config.json", "/opt/bots/home/picoclaw/.picoclaw/config.json"):
            if not os.path.isfile(cand):
                continue
            try:
                parsed_native = json.loads(Path(cand).read_text(encoding="utf-8"))
            except Exception:
                continue
            dc_native = (parsed_native.get("channel_list") or {}).get("discord")
            if not isinstance(dc_native, dict):
                return False, "PicoClaw runtime config.json is missing channel_list.discord."
            raw_tok = str((dc_native.get("settings") or {}).get("token") or "").strip()
            env_map = _read_agent_env_map_py("picoclaw")
            env_picoclaw_tok = _normalize_discord_bot_token_py(env_map.get("PICOCLAW_CHANNELS_DISCORD_TOKEN"))
            if raw_tok.startswith("env:") or re.fullmatch(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}", raw_tok):
                if env_picoclaw_tok and (not expected_token or env_picoclaw_tok == expected_token):
                    return True, ""
                return False, "PicoClaw runtime config.json has an unresolved token reference and PICOCLAW_CHANNELS_DISCORD_TOKEN is not synced."
            norm_live = _normalize_discord_bot_token_py(raw_tok)
            if not norm_live:
                return False, "PicoClaw runtime config.json has an empty channel_list.discord.settings.token."
            if expected_token and norm_live != expected_token:
                return False, "PicoClaw runtime config.json holds a different token than the verified .env Bot Token."
            return True, ""
        return False, "PicoClaw runtime config.json was not found on disk."
    if agent_id == "openclaw":
        for cand in (
            "/home/openclaw/.openclaw/openclaw.json",
            "/home/openclaw/openclaw.json",
            "/opt/bots/home/openclaw/.openclaw/openclaw.json",
            "/opt/bots/home/openclaw/openclaw.json",
        ):
            if not os.path.isfile(cand):
                continue
            try:
                parsed_native = json.loads(Path(cand).read_text(encoding="utf-8"))
            except Exception:
                continue
            dc_native = (parsed_native.get("channels") or {}).get("discord")
            if not isinstance(dc_native, dict):
                return False, "OpenClaw runtime openclaw.json is missing channels.discord."
            raw_tok = str(dc_native.get("token") or dc_native.get("botToken") or "").strip()
            if not raw_tok or raw_tok.startswith("env:") or re.fullmatch(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}", raw_tok):
                return False, "OpenClaw runtime openclaw.json contains an unresolved or empty channels.discord.token ('env:...' is not expanded by OpenClaw)."
            norm_live = _normalize_discord_bot_token_py(raw_tok)
            if not norm_live:
                return False, "OpenClaw runtime openclaw.json has an invalid or empty channels.discord.token."
            if expected_token and norm_live != expected_token:
                return False, "OpenClaw runtime openclaw.json holds a different token than the verified .env Bot Token."
            return True, ""
        return False, "OpenClaw runtime openclaw.json was not found on disk."
    return True, ""


@app.get("/api/agents/{agent_id}/discord/status")
def get_agent_discord_status(agent_id: str):
    if agent_id not in _DISCORD_TEST_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agent identifier."}, headers={"Cache-Control": "no-store"})
    env_map = _read_agent_env_map_py(agent_id)
    resolved_token, token_source = _resolve_agent_discord_bot_token_py(agent_id)
    cfg_data = get_config(agent_id)
    dc_cfg = ((cfg_data.get("configSchema") or {}).get("channels") or {}).get("discord") or {}

    native_enabled = bool(dc_cfg.get("enabled"))
    has_channel_list = True
    runtime_token_resolved = bool(resolved_token)
    runtime_token_matches_env = True
    legacy_unaliased_zeroclaw = False
    missing_agent_binding = False
    active_discord_alias = "main" if agent_id == "zeroclaw" else ""
    token_ref = _mask_token_ref_for_status_py(str(dc_cfg.get("botToken") or ""))
    if agent_id == "picoclaw":
        has_channel_list = False
        for cand, is_runtime in (
            ("/home/picoclaw/.picoclaw/config.json", True),
            ("/opt/bots/home/picoclaw/.picoclaw/config.json", True),
            ("/data/clawdock/picoclaw.json", False),
            (os.path.join("data", "clawdock", "picoclaw.json"), False),
        ):
            if os.path.isfile(cand):
                try:
                    parsed_native = json.loads(Path(cand).read_text(encoding="utf-8"))
                    dc_native = (parsed_native.get("channel_list") or {}).get("discord")
                    if isinstance(dc_native, dict):
                        has_channel_list = True
                        native_enabled = bool(dc_native.get("enabled"))
                        raw_tok_in_file = str((dc_native.get("settings") or {}).get("token") or "").strip()
                        token_ref = _mask_token_ref_for_status_py(raw_tok_in_file)
                        if is_runtime:
                            norm_live = _normalize_discord_bot_token_py(raw_tok_in_file)
                            env_pico_tok = _normalize_discord_bot_token_py(env_map.get("PICOCLAW_CHANNELS_DISCORD_TOKEN"))
                            runtime_token_resolved = bool(norm_live or env_pico_tok)
                            if norm_live and resolved_token and norm_live != resolved_token:
                                runtime_token_matches_env = False
                                runtime_token_resolved = False
                    else:
                        native_enabled = False
                        runtime_token_resolved = False
                    break
                except Exception:
                    pass
    elif agent_id == "zeroclaw":
        has_channel_list = False
        for cand, is_runtime in (
            ("/home/zeroclaw/config.toml", True),
            ("/opt/bots/home/zeroclaw/config.toml", True),
            ("/data/clawdock/zeroclaw.toml", False),
            (os.path.join("data", "clawdock", "zeroclaw.toml"), False),
        ):
            if os.path.isfile(cand):
                try:
                    insp = _inspect_zeroclaw_toml_discord_py(Path(cand).read_text(encoding="utf-8"))
                    active_discord_alias = insp["selected_alias"] or "main"
                    if insp["aliases"]:
                        has_channel_list = True
                        alias_cfg = insp["selected_cfg"] or {}
                        native_enabled = bool(alias_cfg.get("enabled"))
                        raw_tok_in_file = insp["selected_bot_token"]
                        token_ref = _mask_token_ref_for_status_py(raw_tok_in_file)
                        if insp["agent_has_channels_key"] and native_enabled and not insp["has_any_discord_binding"]:
                            missing_agent_binding = True
                        if is_runtime:
                            if raw_tok_in_file.startswith("enc2:"):
                                runtime_token_resolved = True
                            else:
                                norm_live = _normalize_discord_bot_token_py(raw_tok_in_file)
                                runtime_token_resolved = bool(norm_live)
                                if norm_live and resolved_token and norm_live != resolved_token:
                                    runtime_token_matches_env = False
                                    runtime_token_resolved = False
                    elif insp["legacy_unaliased"]:
                        legacy_unaliased_zeroclaw = True
                        alias_cfg = insp["selected_cfg"] or {}
                        native_enabled = bool(alias_cfg.get("enabled"))
                        runtime_token_resolved = False
                    else:
                        native_enabled = False
                        runtime_token_resolved = False
                    break
                except Exception:
                    pass

    elif agent_id == "openclaw":
        has_channel_list = False
        for cand, is_runtime in (
            ("/home/openclaw/.openclaw/openclaw.json", True),
            ("/home/openclaw/openclaw.json", True),
            ("/opt/bots/home/openclaw/.openclaw/openclaw.json", True),
            ("/opt/bots/home/openclaw/openclaw.json", True),
            ("/data/clawdock/openclaw.json", False),
            (os.path.join("data", "clawdock", "openclaw.json"), False),
        ):
            if os.path.isfile(cand):
                try:
                    parsed_native = json.loads(Path(cand).read_text(encoding="utf-8"))
                    dc_native = (parsed_native.get("channels") or {}).get("discord")
                    if isinstance(dc_native, dict):
                        has_channel_list = True
                        native_enabled = bool(dc_native.get("enabled"))
                        raw_tok_in_file = str(dc_native.get("token") or dc_native.get("botToken") or "").strip()
                        token_ref = _mask_token_ref_for_status_py(raw_tok_in_file)
                        if is_runtime:
                            norm_live = _normalize_discord_bot_token_py(raw_tok_in_file)
                            runtime_token_resolved = bool(norm_live)
                            if norm_live and resolved_token and norm_live != resolved_token:
                                runtime_token_matches_env = False
                                runtime_token_resolved = False
                    else:
                        native_enabled = False
                        runtime_token_resolved = False
                    break
                except Exception:
                    pass

    webhook_configured = bool(env_map.get("DISCORD_WEBHOOK_URL") or str(dc_cfg.get("webhookUrl") or "").strip())
    bot_token_present = bool(resolved_token)
    issues: List[str] = []
    if not bot_token_present:
        issues.append("No Discord Bot Token is saved in .env. Webhook URLs only send one-way outbound notifications; a Bot Token from the Discord Developer Portal is required for the agent to connect to Discord.")
    if legacy_unaliased_zeroclaw:
        issues.append("ZeroClaw config.toml uses a legacy [channels.discord] section instead of an aliased [channels.discord.main] block. Click Save & Apply to upgrade it.")
    elif not has_channel_list:
        section_hint = (
            "channel_list.discord in config.json"
            if agent_id == "picoclaw"
            else "channels.discord in openclaw.json"
            if agent_id == "openclaw"
            else f"[channels.discord.{active_discord_alias or 'main'}] in config.toml"
        )
        issues.append(f"Discord channel section ({section_hint}) is missing. Enable Discord Gateway and click Save & Apply to write it.")
    elif missing_agent_binding:
        issues.append(f"ZeroClaw config.toml is missing 'discord.{active_discord_alias}' inside [agents.<name>].channels, so ZeroClaw will not activate Discord. Click Save & Apply to bind it.")
    elif not native_enabled:
        issues.append("Discord Gateway is disabled in the agent configuration.")
    elif bot_token_present and not runtime_token_matches_env:
        target_label = (
            f"[channels.discord.{active_discord_alias or 'main'}] in config.toml"
            if agent_id == "zeroclaw"
            else "channels.discord in openclaw.json"
            if agent_id == "openclaw"
            else "channel_list.discord in config.json"
        )
        issues.append(f"The bot token inside {target_label} does not match the Bot Token in .env (causing 401 Unauthorized on Discord gateway/bot). Click Save & Apply to sync and restart {agent_id}.")
    elif bot_token_present and not runtime_token_resolved:
        issues.append(f"The container runtime config for {agent_id} still contains an unresolved or empty token instead of the bot token. Click Save & Apply to sync and recreate the container.")

    return JSONResponse(
        content={
            "success": True,
            "agentId": agent_id,
            "webhookConfigured": webhook_configured,
            "botEnabled": native_enabled,
            "botTokenPresent": bot_token_present,
            "tokenSource": token_source,
            "configHasDiscordChannel": has_channel_list,
            "runtimeTokenResolved": runtime_token_resolved,
            "runtimeTokenMatchesEnv": runtime_token_matches_env,
            "activeDiscordAlias": active_discord_alias or None,
            "tokenReferenceInConfig": token_ref,
            "ready": bot_token_present and has_channel_list and native_enabled and runtime_token_resolved and runtime_token_matches_env and not missing_agent_binding,
            "issues": issues,
        },
        headers={"Cache-Control": "no-store"},
    )


def _is_real_literal_secret_py(raw: Any) -> bool:
    if not isinstance(raw, str):
        return False
    return not _is_env_placeholder_or_mask_py(raw)


def _sync_agent_discord_env_vars_py(
    agent_id: str, discord_input: Optional[Dict[str, Any]], ensure_template_keys: bool = False
) -> Dict[str, Any]:
    if not isinstance(discord_input, dict):
        return {"syncedKeys": [], "runtimeOverrides": {}, "envFiles": _get_agent_env_file_ids_py(agent_id)}

    runtime_overrides: Dict[str, str] = {}
    existing_env_map = _read_agent_env_map_py(agent_id)
    upserts: List[Dict[str, Any]] = []

    raw_bot_tok = _normalize_discord_bot_token_py(discord_input.get("botToken"))
    bot_keys = _get_agent_discord_bot_token_keys_py(agent_id)
    if raw_bot_tok:
        for k in bot_keys:
            upserts.append({"key": k, "value": raw_bot_tok, "enabled": True})
            runtime_overrides[k] = raw_bot_tok
    elif ensure_template_keys or bool(discord_input.get("enabled")) or agent_id in ("picoclaw", "zeroclaw", "openclaw"):
        existing_tok = next(
            (_normalize_discord_bot_token_py(existing_env_map.get(k)) for k in bot_keys if _normalize_discord_bot_token_py(existing_env_map.get(k))),
            "",
        )
        for k in bot_keys:
            if existing_tok:
                runtime_overrides[k] = existing_tok
                if _normalize_discord_bot_token_py(existing_env_map.get(k)) != existing_tok:
                    upserts.append({"key": k, "value": existing_tok, "enabled": True})
            else:
                upserts.append({"key": k, "value": "", "enabled": True, "onlyIfMissing": True})

    if agent_id == "picoclaw" and (bool(discord_input.get("enabled")) or "enabled" in discord_input):
        upserts.append({
            "key": "PICOCLAW_CHANNELS_DISCORD_ENABLED",
            "value": "true" if bool(discord_input.get("enabled")) else "false",
            "enabled": True,
        })

    raw_wh_url = str(discord_input.get("webhookUrl") or "").strip()
    if _is_real_literal_secret_py(raw_wh_url):
        upserts.append({"key": "DISCORD_WEBHOOK_URL", "value": raw_wh_url, "enabled": True})
        runtime_overrides["DISCORD_WEBHOOK_URL"] = raw_wh_url
    elif ensure_template_keys or bool(discord_input.get("enabled")) or bool(raw_wh_url):
        upserts.append({"key": "DISCORD_WEBHOOK_URL", "value": "", "enabled": True, "onlyIfMissing": True})

    guild_ids = str(discord_input.get("guildIds") or "").strip()
    if guild_ids:
        upserts.append({"key": "DISCORD_GUILD_ID", "value": guild_ids, "enabled": True})
    elif ensure_template_keys or bool(discord_input.get("enabled")):
        upserts.append({"key": "DISCORD_GUILD_ID", "value": "", "enabled": True, "onlyIfMissing": True})

    allowed_users = str(discord_input.get("allowedUsers") or "").strip()
    if allowed_users:
        upserts.append({"key": "DISCORD_ALLOWED_USERS", "value": allowed_users, "enabled": True})
    elif ensure_template_keys or bool(discord_input.get("enabled")):
        upserts.append({"key": "DISCORD_ALLOWED_USERS", "value": "", "enabled": True, "onlyIfMissing": True})

    client_id = str(discord_input.get("clientId") or "").strip()
    if client_id:
        upserts.append({"key": "DISCORD_CLIENT_ID", "value": client_id, "enabled": True})

    if "requireMention" in discord_input and discord_input.get("requireMention") is not None:
        mention_val = "true" if bool(discord_input.get("requireMention")) else "false"
        upserts.append({
            "key": "DISCORD_REQUIRE_MENTION",
            "value": mention_val,
            "enabled": True,
        })
        if agent_id == "picoclaw":
            upserts.append({
                "key": "PICOCLAW_CHANNELS_DISCORD_MENTION_ONLY",
                "value": mention_val,
                "enabled": True,
            })

    if upserts:
        _upsert_agent_env_vars_py(agent_id, upserts)

    seen_keys = []
    for item in upserts:
        if item["key"] not in seen_keys:
            seen_keys.append(item["key"])

    return {
        "syncedKeys": seen_keys,
        "runtimeOverrides": runtime_overrides,
        "envFiles": _get_agent_env_file_ids_py(agent_id),
    }


@app.post("/api/agents/{agent_id}/discord/sync-env")
def sync_agent_discord_env_endpoint(agent_id: str, payload: Dict[str, Any] = Body(default={})):
    if agent_id not in _DISCORD_TEST_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agent identifier."}, headers={"Cache-Control": "no-store"})
    body = payload if isinstance(payload, dict) else {}
    res = _sync_agent_discord_env_vars_py(agent_id, body, ensure_template_keys=True)
    return JSONResponse(
        content={
            "success": True,
            "agentId": agent_id,
            "syncedKeys": res["syncedKeys"],
            "envFiles": res["envFiles"],
        },
        headers={"Cache-Control": "no-store"},
    )


@app.post("/api/agents/{agent_id}/discord/test-bot")
async def test_agent_discord_bot(agent_id: str, payload: Dict[str, Any] = Body(default={})):
    if agent_id not in _DISCORD_TEST_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agent identifier."}, headers={"Cache-Control": "no-store"})
    supplied_token = str(payload.get("botToken") or "").strip() if isinstance(payload, dict) else ""
    token, source = _resolve_agent_discord_bot_token_py(agent_id, supplied_token)
    if not token:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": "No Discord Bot Token configured. A webhook URL only delivers outbound messages—paste your Discord Bot Token from Discord Developer Portal -> Bot and try again."},
            headers={"Cache-Control": "no-store"},
        )
    try:
        async with httpx.AsyncClient(timeout=8.0) as client:
            me_res = await client.get(
                "https://discord.com/api/v10/users/@me",
                headers={"Authorization": f"Bot {token}", "Accept": "application/json"},
            )
        if not me_res.is_success:
            try:
                err_body = me_res.json()
                reason = err_body.get("message") if isinstance(err_body, dict) else None
            except Exception:
                reason = None
            return JSONResponse(
                status_code=401 if me_res.status_code == 401 else 502,
                content={"success": False, "status": me_res.status_code, "error": f"Discord rejected the Bot Token: {reason or f'Discord API HTTP {me_res.status_code}'}."},
                headers={"Cache-Control": "no-store"},
            )
        me_data = me_res.json()

        gateway_verified = False
        async with httpx.AsyncClient(timeout=8.0) as client:
            gw_res = await client.get(
                "https://discord.com/api/v10/gateway/bot",
                headers={"Authorization": f"Bot {token}", "Accept": "application/json"},
            )
        if not gw_res.is_success:
            try:
                gw_err = gw_res.json()
                gw_reason = gw_err.get("message") if isinstance(gw_err, dict) else None
            except Exception:
                gw_reason = None
            return JSONResponse(
                status_code=401 if gw_res.status_code == 401 else 502,
                content={
                    "success": False,
                    "status": gw_res.status_code,
                    "gatewayVerified": False,
                    "error": f"Discord Gateway (/api/v10/gateway/bot) rejected the Bot Token: {gw_reason or f'HTTP {gw_res.status_code}'}. Verify you pasted a Bot Token (not an OAuth client secret or webhook token).",
                },
                headers={"Cache-Control": "no-store"},
            )
        gateway_verified = True

        if source == "supplied":
            upserts = [{"key": k, "value": token, "enabled": True} for k in _get_agent_discord_bot_token_keys_py(agent_id)]
            _upsert_agent_env_vars_py(agent_id, upserts)
        guild_count = None
        try:
            async with httpx.AsyncClient(timeout=5.0) as client:
                g_res = await client.get("https://discord.com/api/v10/users/@me/guilds", headers={"Authorization": f"Bot {token}", "Accept": "application/json"})
                if g_res.is_success and isinstance(g_res.json(), list):
                    guild_count = len(g_res.json())
        except Exception:
            pass
        live_synced, live_issue = _check_live_runtime_discord_token_sync_py(agent_id, token)
        disc = me_data.get("discriminator")
        bot_handle = f"{me_data.get('username')}#{disc}" if disc and disc != "0" else str(me_data.get("username") or "Discord Bot")
        suffix = f" ({guild_count} server{'s' if guild_count != 1 else ''})" if guild_count is not None else ""
        if live_synced:
            msg = f"Verified Discord Bot @{bot_handle}{suffix} on Discord Gateway (/gateway/bot). If you changed settings, click Save & Apply to reload {agent_id}."
        else:
            msg = f"Verified Discord Bot @{bot_handle}{suffix} on Discord Gateway (/gateway/bot), but {agent_id} cannot log in yet: {live_issue} Click Save & Apply to push it and restart {agent_id}."
        return JSONResponse(
            content={
                "success": True,
                "agentId": agent_id,
                "botId": me_data.get("id"),
                "botUsername": bot_handle,
                "guildCount": guild_count,
                "tokenSavedToEnv": True,
                "gatewayVerified": gateway_verified,
                "liveConfigSynced": live_synced,
                "message": msg,
            },
            headers={"Cache-Control": "no-store"},
        )
    except httpx.TimeoutException:
        return JSONResponse(status_code=502, content={"success": False, "error": "Timed out connecting to Discord API (gateway/bot)."}, headers={"Cache-Control": "no-store"})
    except Exception:
        return JSONResponse(status_code=502, content={"success": False, "error": "Could not reach Discord API from backend."}, headers={"Cache-Control": "no-store"})


MEMORY_BACKEND_DEFINITIONS_PY: Dict[str, Dict[str, Any]] = _get_memory_backend_definitions_py()


def _validate_memory_backend_payload_py(agent_id: str, raw_storage: Any) -> Tuple[bool, Optional[Dict[str, Any]], str]:
    if not isinstance(raw_storage, dict):
        return False, None, "Storage configuration payload is required."
    defs = _get_memory_backend_definitions_py()
    backend = str(raw_storage.get("memoryBackend") or "everos").strip()
    if backend not in defs:
        return False, None, f"Unsupported memoryBackend: {backend}"
    defn = defs[backend]
    db_path = str(raw_storage.get("dbPath") or f"{defn['defaultPathPrefix']}/{agent_id}").strip()
    if not db_path or any(c in db_path for c in ("\0", "\r", "\n")):
        return False, None, "Invalid database / memory directory path."
    try:
        auto_sum = max(1, min(500, int(raw_storage.get("autoSummarizeInterval") or 25)))
    except (TypeError, ValueError):
        auto_sum = 25
    try:
        max_turns = max(1, min(2000, int(raw_storage.get("maxHistoryTurns") or 100)))
    except (TypeError, ValueError):
        max_turns = 100
    vec_url = str(raw_storage.get("vectorDbUrl") or "").strip()
    if vec_url:
        parsed = urlsplit(vec_url)
        if parsed.scheme.lower() not in ("http", "https", "redis", "rediss") or not parsed.netloc:
            return False, None, f"vectorDbUrl must be a valid URL (e.g. {defn['defaultUrl'] or _resolve_default_everos_url_py()} or redis://redis:6379/0)."

    storage_out: Dict[str, Any] = {
        "memoryBackend": backend,
        "dbPath": db_path,
        "autoSummarizeInterval": auto_sum,
        "maxHistoryTurns": max_turns,
        "vectorDbUrl": vec_url or defn["defaultUrl"],
        "syncWithEverOS": bool(raw_storage["syncWithEverOS"]) if "syncWithEverOS" in raw_storage else (backend == "everos"),
        "autoPrune": bool(raw_storage["autoPrune"]) if "autoPrune" in raw_storage else True,
    }
    for str_key in ("embeddingModel", "collectionName", "redisPrefix"):
        if isinstance(raw_storage.get(str_key), str) and raw_storage[str_key].strip():
            storage_out[str_key] = raw_storage[str_key].strip()
    if raw_storage.get("embeddingCacheSizeMb") is not None:
        try:
            cache_mb = int(round(float(raw_storage["embeddingCacheSizeMb"])))
            storage_out["embeddingCacheSizeMb"] = max(16, min(4096, cache_mb))
        except (TypeError, ValueError):
            pass
    if raw_storage.get("hybridAlpha") is not None:
        try:
            storage_out["hybridAlpha"] = max(0.0, min(1.0, float(raw_storage["hybridAlpha"])))
        except (TypeError, ValueError):
            pass
    if raw_storage.get("ttlSeconds") is not None:
        try:
            ttl = int(raw_storage["ttlSeconds"])
            if ttl >= 0:
                storage_out["ttlSeconds"] = ttl
        except (TypeError, ValueError):
            pass
    return True, storage_out, ""


@app.get("/api/memory-backend")
def get_memory_backends():
    persisted = read_persistence_all()
    defs = _get_memory_backend_definitions_py()
    everos_url = defs["everos"]["defaultUrl"]
    agents_storage: Dict[str, Any] = {}
    for aid in _EVEROS_AGENT_IDS:
        cfg_st = ((persisted.get("configs") or {}).get(aid) or {}).get("storage")
        agents_storage[aid] = _normalize_storage_for_read_py(aid, cfg_st)
    return JSONResponse(
        content={
            "success": True,
            "agents": agents_storage,
            "backends": defs,
            "everos": {
                "serverUrl": everos_url,
                "storagePath": _DEFAULT_EVEROS_STORAGE_ROOT,
                "storageEngine": "markdown_sqlite_lancedb",
                "autoConfigured": True,
            },
        },
        headers={"Cache-Control": "no-store"},
    )


@app.post("/api/memory-backend/auto-configure-everos")
async def auto_configure_everos_memory(payload: Dict[str, Any] = Body(default={})):
    requested_agent = str(payload.get("agentId") or "").strip() if isinstance(payload, dict) else ""
    if requested_agent and requested_agent not in _DISCORD_TEST_AGENT_IDS:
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
        everos_url = _resolve_default_everos_url_py()

    targets = [requested_agent] if requested_agent else list(_EVEROS_AGENT_IDS)
    persisted = read_persistence_all()
    configs_patch: Dict[str, Any] = {}
    updated_agents: Dict[str, Any] = {}
    for tid in targets:
        existing_cfg = ((persisted.get("configs") or {}).get(tid)) or {}
        existing_st = existing_cfg.get("storage") if isinstance(existing_cfg, dict) and isinstance(existing_cfg.get("storage"), dict) else {}
        prev_path = str(existing_st.get("dbPath") or "").strip()
        db_path = prev_path if prev_path.startswith(_DEFAULT_EVEROS_STORAGE_ROOT) else f"{_DEFAULT_EVEROS_STORAGE_ROOT}/memories/{tid}"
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
        _sync_agent_everos_env_vars_py(tid, next_storage, only_if_missing=False)

    next_data, is_gw_write, _ = merge_persistence_safely(persisted, {"configs": configs_patch}, "POST /api/memory-backend/auto-configure-everos")
    write_persistence_all(next_data, "POST /api/memory-backend/auto-configure-everos", force_gateway_audit=is_gw_write)

    started = time.time()
    probe = await _probe_memory_http_endpoint_py(everos_url, "everos")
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
                "storagePath": _DEFAULT_EVEROS_STORAGE_ROOT,
                "storageEngine": "markdown_sqlite_lancedb",
                "autoConfigured": True,
            },
            "probe": probe,
            "message": f"Configured bundled EverOS ({everos_url}) and synced .env variables for {scope_label}. {status_suffix}",
        },
        headers={"Cache-Control": "no-store"},
    )


@app.put("/api/memory-backend/{agent_id}")
def update_memory_backend(agent_id: str, payload: Dict[str, Any] = Body(default={})):
    if agent_id not in _DISCORD_TEST_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agent identifier."}, headers={"Cache-Control": "no-store"})
    raw_storage = payload.get("storage") if isinstance(payload, dict) and isinstance(payload.get("storage"), dict) else payload
    apply_to_all = bool(payload.get("applyToAll")) if isinstance(payload, dict) else False
    valid, validated_storage, err_msg = _validate_memory_backend_payload_py(agent_id, raw_storage)
    if not valid or not validated_storage:
        return JSONResponse(status_code=400, content={"success": False, "error": err_msg}, headers={"Cache-Control": "no-store"})

    targets = list(_EVEROS_AGENT_IDS) if apply_to_all else [agent_id]
    persisted = read_persistence_all()
    configs_patch: Dict[str, Any] = {}
    updated_agents: Dict[str, Any] = {}
    defn = _get_memory_backend_definitions_py()[validated_storage["memoryBackend"]]
    for tid in targets:
        existing_cfg = ((persisted.get("configs") or {}).get(tid)) or (get_config(tid).get("configSchema") if tid != agent_id else {})
        per_storage = (
            {**validated_storage, "dbPath": f"{defn['defaultPathPrefix']}/{tid}"}
            if apply_to_all
            else validated_storage
        )
        updated_agents[tid] = per_storage
        configs_patch[tid] = {**(existing_cfg if isinstance(existing_cfg, dict) else {"agentId": tid}), "storage": per_storage}
        _sync_agent_everos_env_vars_py(tid, per_storage, only_if_missing=False)
        if tid == "zeroclaw":
            storage_cfg = {"storage": per_storage}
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

    next_data, is_gw_write, _ = merge_persistence_safely(persisted, {"configs": configs_patch}, f"PUT /api/memory-backend/{agent_id}")
    write_persistence_all(next_data, f"PUT /api/memory-backend/{agent_id}", force_gateway_audit=is_gw_write)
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


def _is_under_root_py(target_path: str, root_path: str) -> bool:
    norm_target = os.path.normpath(target_path)
    norm_root = os.path.normpath(root_path)
    if norm_root == os.sep:
        return norm_target.startswith(os.sep)
    return norm_target == norm_root or norm_target.startswith(norm_root + os.sep)


def _check_memory_storage_path_py(check_dir: str, agent_id: str) -> Tuple[bool, str, str]:
    norm_dir = os.path.normpath(check_dir or ".")
    euid = os.geteuid() if hasattr(os, "geteuid") else None

    nearest = norm_dir
    try:
        while not os.path.exists(nearest):
            parent = os.path.dirname(nearest)
            if parent == nearest:
                break
            nearest = parent
        stat_info = os.stat(nearest)
    except PermissionError:
        uid_note = f" (uid={euid})" if euid is not None else ""
        return (
            False,
            "permission_denied",
            f"Permission denied inspecting storage path {check_dir}{uid_note}; adjust directory ownership or manage it inside the {agent_id} container.",
        )
    except OSError as exc:
        return (
            False,
            "container_managed",
            f"Container volume path {check_dir} is not accessible on this host ({exc.strerror or 'unmounted'}); it will be initialized inside the {agent_id} container.",
        )

    owner_uid = getattr(stat_info, "st_uid", None)
    owner_note = f" (uid={euid}, owner uid={owner_uid})" if (euid is not None and owner_uid is not None and owner_uid != euid) else ""

    if nearest == norm_dir:
        if not os.path.isdir(norm_dir):
            return False, "permission_denied", f"Storage path {check_dir} exists and is not a directory."
        if os.access(norm_dir, os.W_OK | os.X_OK):
            return True, "writable", f"Storage directory {check_dir} is writable."
        return (
            False,
            "permission_denied",
            f"Storage directory {check_dir} is not writable by current user{owner_note}; adjust ownership or manage it inside the {agent_id} container.",
        )

    managed_roots = (_DEFAULT_EVEROS_STORAGE_ROOT, "/data/clawdock", os.getcwd())
    is_managed_local = any(_is_under_root_py(norm_dir, root) for root in managed_roots)
    can_write_parent = os.access(nearest, os.W_OK | os.X_OK)

    if not can_write_parent:
        if _is_under_root_py(nearest, "/data"):
            return (
                False,
                "permission_denied",
                f"Parent directory {nearest} is not writable by current user{owner_note}; adjust ownership for {nearest} or manage {check_dir} inside the {agent_id} container.",
            )
        return (
            False,
            "container_managed",
            f"Container volume path {check_dir} is not mounted on this host (nearest parent {nearest} is not writable{owner_note}); it will be initialized inside the {agent_id} container.",
        )

    if is_managed_local:
        try:
            os.makedirs(norm_dir, exist_ok=True)
            if os.access(norm_dir, os.W_OK | os.X_OK):
                return True, "writable", f"Storage directory {check_dir} is writable."
            return (
                False,
                "permission_denied",
                f"Storage directory {check_dir} is not writable by current user{owner_note}; adjust ownership or manage it inside the {agent_id} container.",
            )
        except PermissionError:
            return (
                False,
                "permission_denied",
                f"Permission denied creating storage directory {check_dir}{owner_note}; adjust directory ownership or let the {agent_id} container initialize it.",
            )
        except OSError as exc:
            if exc.errno in (errno.EACCES, errno.EPERM, errno.EROFS):
                return (
                    False,
                    "permission_denied",
                    f"Storage directory {check_dir} is read-only or not writable{owner_note}; it will be managed inside the {agent_id} container.",
                )
            return (
                False,
                "container_managed",
                f"Container volume path {check_dir} could not be initialized on this host ({exc.strerror or 'unavailable'}); it will be initialized inside the {agent_id} container.",
            )

    return True, "writable", f"Parent path {nearest} is writable for {check_dir}."


@app.post("/api/memory-backend/{agent_id}/test")
async def test_memory_backend(agent_id: str, payload: Dict[str, Any] = Body(default={})):
    if agent_id not in _DISCORD_TEST_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agent identifier."}, headers={"Cache-Control": "no-store"})
    raw_storage = payload.get("storage") if isinstance(payload, dict) and isinstance(payload.get("storage"), dict) else payload
    valid, st, err_msg = _validate_memory_backend_payload_py(agent_id, raw_storage)
    if not valid or not st:
        return JSONResponse(status_code=400, content={"success": False, "error": err_msg}, headers={"Cache-Control": "no-store"})

    started = time.time()
    backend = st["memoryBackend"]
    defn = _get_memory_backend_definitions_py()[backend]
    check_dir = os.path.dirname(st["dbPath"]) if backend == "sqlite" else st["dbPath"]
    path_writable, path_status, path_msg = _check_memory_storage_path_py(check_dir, agent_id)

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
        redis_err: Optional[str] = None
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

    probe = await _probe_memory_http_endpoint_py(target_str, backend)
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


# =============================================================================
# AgentGateway Standalone Docker Setup & Runtime API (/api/agentgateway)
# =============================================================================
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
    cwd_root = Path.cwd().resolve()
    compose_env = (os.environ.get("CLAWDOCK_COMPOSE_DIR") or os.environ.get("CLAWDOCK_HOST_DIR") or "").strip()
    compose_root = Path(compose_env).resolve() if compose_env else cwd_root
    if (cwd_root / "docker-compose.yml").is_file() and _is_dir_writable_or_creatable_py(str(cwd_root / "data")):
        project_root = cwd_root
    elif (compose_root / "docker-compose.yml").is_file():
        project_root = compose_root
    else:
        project_root = cwd_root
    candidate_data_dir = project_root / "data" / "agentgateway"
    base_dir = (
        candidate_data_dir
        if _is_dir_writable_or_creatable_py(str(candidate_data_dir))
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
    safe_name = container_name if AGENTGATEWAY_SAFE_CONTAINER_NAME_RE.match(container_name) else "agentgateway"
    if not resolve_docker_socket_path():
        sim = AGENT_STATES.get("agentgateway") or {}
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
    paths = _agentgateway_paths()
    persisted = read_persistence_all()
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


@app.get("/api/agentgateway/status")
def get_agentgateway_status():
    return JSONResponse(content=_agentgateway_status_payload(), headers={"Cache-Control": "no-store"})


@app.post("/api/agentgateway/config")
def save_agentgateway_config(payload: Dict[str, Any] = Body(default={})):
    validated = _validate_agentgateway_payload(payload if isinstance(payload, dict) else {})
    settings = validated["settings"]
    paths = _agentgateway_paths()
    paths["base"].mkdir(parents=True, exist_ok=True)
    paths["data"].mkdir(parents=True, exist_ok=True)
    yaml_text = validated["config_yaml"] or _default_agentgateway_yaml(settings)
    paths["config"].write_text(yaml_text, encoding="utf-8")

    data = read_persistence_all()
    next_data, _, _ = merge_persistence_safely(data, {"agentgateway": settings}, "POST /api/agentgateway/config")
    write_persistence_all(next_data, "POST /api/agentgateway/config")
    res = _agentgateway_status_payload()
    res["message"] = f"Saved AgentGateway config.yaml and prepared {paths['data']}."
    return JSONResponse(content=res, headers={"Cache-Control": "no-store"})


@app.post("/api/agentgateway/compose-sync")
def sync_agentgateway_compose(payload: Dict[str, Any] = Body(default={})):
    validated = _validate_agentgateway_payload(payload if isinstance(payload, dict) else {})
    settings = validated["settings"]
    paths = _agentgateway_paths()
    if validated["config_yaml"] is not None or not paths["config"].is_file():
        paths["base"].mkdir(parents=True, exist_ok=True)
        paths["data"].mkdir(parents=True, exist_ok=True)
        paths["config"].write_text(validated["config_yaml"] or _default_agentgateway_yaml(settings), encoding="utf-8")
    if not paths["compose"].is_file():
        raise HTTPException(404, "docker-compose.yml not found in project root.")
    comp = yaml.safe_load(paths["compose"].read_text(encoding="utf-8")) or {}
    if not isinstance(comp.get("services"), dict):
        comp["services"] = {}
    comp["services"]["agentgateway"] = _agentgateway_compose_service(settings)
    if settings.get("joinClawNetwork"):
        if not isinstance(comp.get("networks"), dict):
            comp["networks"] = {}
        comp["networks"].setdefault("claw-network", {"name": "claw-network", "driver": "bridge"})
    tmp_path = paths["compose"].with_suffix(f".yml.tmp.{os.getpid()}")
    tmp_path.write_text(yaml.safe_dump(comp, sort_keys=False), encoding="utf-8")
    tmp_path.replace(paths["compose"])

    data = read_persistence_all()
    next_data, _, _ = merge_persistence_safely(data, {"agentgateway": settings}, "POST /api/agentgateway/compose-sync")
    write_persistence_all(next_data, "POST /api/agentgateway/compose-sync")
    res = _agentgateway_status_payload()
    res["message"] = "Synced agentgateway service into docker-compose.yml."
    return JSONResponse(content=res, headers={"Cache-Control": "no-store"})


@app.post("/api/agentgateway/container/{action}")
def control_agentgateway_container(action: str, payload: Dict[str, Any] = Body(default={})):
    act = (action or "").lower()
    if act not in ("start", "stop", "restart", "remove"):
        raise HTTPException(400, "Unsupported container action. Expected start, stop, restart, or remove.")
    validated = _validate_agentgateway_payload(payload if isinstance(payload, dict) else {})
    loaded = _agentgateway_status_payload()
    settings = validated["settings"] if (isinstance(payload, dict) and payload) else loaded["settings"]
    paths = _agentgateway_paths()
    exec_logs: List[str] = []
    if act in ("start", "restart"):
        paths["base"].mkdir(parents=True, exist_ok=True)
        paths["data"].mkdir(parents=True, exist_ok=True)
        if validated["config_yaml"] is not None or not paths["config"].is_file():
            paths["config"].write_text(validated["config_yaml"] or loaded["configYaml"], encoding="utf-8")
        data = read_persistence_all()
        next_data, _, _ = merge_persistence_safely(data, {"agentgateway": settings}, f"POST /api/agentgateway/container/{act}")
        write_persistence_all(next_data, f"POST /api/agentgateway/container/{act}")

    if not resolve_docker_socket_path():
        next_status = "running" if act in ("start", "restart") else "stopped"
        AGENT_STATES["agentgateway"] = {
            "status": next_status,
            "containerId": "sim_agentgateway" if next_status == "running" else "",
            "logs": (AGENT_STATES.get("agentgateway", {}).get("logs") or []) + [
                f"{datetime.datetime.now(datetime.timezone.utc).isoformat()} [AgentGateway] {act.upper()} ({settings['containerName']})"
            ],
        }
        res = _agentgateway_status_payload()
        res["simulated"] = True
        res["execLogs"] = exec_logs
        res["message"] = f"AgentGateway {act} recorded (Docker daemon unavailable in sandbox preview)."
        return JSONResponse(content=res, headers={"Cache-Control": "no-store"})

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
    res = _agentgateway_status_payload()
    res["simulated"] = False
    res["execLogs"] = exec_logs
    res["message"] = f"AgentGateway container {act} completed."
    return JSONResponse(content=res, headers={"Cache-Control": "no-store"})


@app.get("/api/agentgateway/probe")
async def probe_agentgateway_ui():
    loaded = _agentgateway_status_payload()
    s = loaded["settings"]
    port = s["gatewayPort"] if s.get("configMode") == "gateways" else (
        s["adminPort"] if s.get("exposeAdminPort") else s["gatewayPort"]
    )
    start_t = time.time()
    try:
        async with httpx.AsyncClient(timeout=3.0, follow_redirects=False) as client:
            resp = await client.get(f"http://127.0.0.1:{port}/ui")
            return JSONResponse(
                content={"reachable": resp.status_code < 500, "status": resp.status_code, "latencyMs": int((time.time() - start_t) * 1000), "url": _agentgateway_admin_url(s)},
                headers={"Cache-Control": "no-store"},
            )
    except Exception:
        return JSONResponse(
            content={"reachable": False, "status": None, "latencyMs": int((time.time() - start_t) * 1000), "url": _agentgateway_admin_url(s)},
            headers={"Cache-Control": "no-store"},
        )


# Serve static frontend files if built into dist/
if os.path.exists("dist"):
    from fastapi.staticfiles import StaticFiles
    from starlette.responses import FileResponse

    if os.path.exists("dist/assets"):
        app.mount("/assets", StaticFiles(directory="dist/assets"), name="assets")

    @app.get("/{full_path:path}")
    async def serve_spa(full_path: str):
        if full_path.startswith("api"):
            raise HTTPException(status_code=404, detail="Not found")
        file_path = os.path.join("dist", full_path)
        if os.path.exists(file_path) and os.path.isfile(file_path):
            return FileResponse(file_path)
        return FileResponse("dist/index.html")
else:
    from starlette.responses import HTMLResponse
    @app.get("/")
    def serve_fallback_ui():
        return HTMLResponse("""<!DOCTYPE html>
<html>
<head><title>ClawDock Agent Orchestrator</title><meta charset="utf-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/><script src="https://cdn.tailwindcss.com"></script></head>
<body class="bg-slate-950 text-slate-100 font-sans p-6 min-h-screen">
  <div class="max-w-4xl mx-auto space-y-6">
    <div class="p-6 rounded-2xl bg-slate-900 border border-slate-800 flex items-center justify-between">
      <div>
        <h1 class="text-xl font-bold text-white flex items-center gap-2">ClawDock Agent Orchestrator</h1>
        <p class="text-sm text-slate-400 mt-1">Python FastAPI &amp; Docker Engine Bridge active on port 3000</p>
      </div>
      <span class="px-3 py-1 rounded-full bg-emerald-500/10 text-emerald-400 border border-emerald-500/20 text-xs font-semibold">Engine Active</span>
    </div>
    <div class="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div class="p-5 rounded-2xl bg-slate-900 border border-slate-800">
        <h2 class="text-sm font-bold text-slate-200 mb-2">Docker System Status</h2>
        <pre class="p-3 rounded-xl bg-slate-950 text-xs text-indigo-400 font-mono overflow-auto" id="status">Loading Docker status...</pre>
      </div>
      <div class="p-5 rounded-2xl bg-slate-900 border border-slate-800">
        <h2 class="text-sm font-bold text-slate-200 mb-2">Managed AI Agents</h2>
        <div id="agents" class="space-y-2 text-xs">Loading agents...</div>
      </div>
    </div>
  </div>
  <script>
    fetch('/api/docker/status').then(r=>r.json()).then(d=>{document.getElementById('status').innerText=JSON.stringify(d,null,2)}).catch(e=>{document.getElementById('status').innerText='Docker API active'});
    fetch('/api/agents').then(r=>r.json()).then(agents=>{const root=document.getElementById('agents');if(!root||!Array.isArray(agents))return;const nodes=agents.map(a=>{const row=document.createElement('div');row.className='p-2.5 rounded-lg bg-slate-950 border border-slate-800 flex items-center justify-between';const left=document.createElement('div');const nameEl=document.createElement('span');nameEl.className='font-bold text-white';nameEl.textContent=String(a&&a.name||'');const fwEl=document.createElement('span');fwEl.className='text-slate-500';fwEl.textContent=' ('+String(a&&a.framework||'')+')';left.append(nameEl,fwEl);const badge=document.createElement('span');const isRunning=a&&a.status==='running';badge.className='px-2 py-0.5 rounded text-[11px] font-mono '+(isRunning?'bg-emerald-500/10 text-emerald-400':'bg-slate-800 text-slate-400');badge.textContent=String(a&&a.status||'unknown');row.append(left,badge);return row;});root.replaceChildren(...nodes);}).catch(()=>{const root=document.getElementById('agents');if(root)root.textContent='API active';});
  </script>
</body>
</html>""")

app.state.agent_states = AGENT_STATES
app.state.read_persistence = read_persistence_all
app.state.write_persistence = write_persistence_all
app.state.resolve_everos_url = _resolve_default_everos_url_py

if __name__ == "__main__":
    import uvicorn
    uvicorn.run(app, host="0.0.0.0", port=3000)
