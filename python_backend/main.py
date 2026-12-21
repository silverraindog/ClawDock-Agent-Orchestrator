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
    check_mutating_token_guard,
    redact_sensitive_data,
    resolve_request_id,
)
from audit_log import append_audit_log, classify_api_mutation_audit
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
import routes_audit
import routes_docker
import routes_repairs
import routes_agents
import routes_proxy
import routes_skills
import routes_discord
import routes_memory_gateway
import routes_state_export
import routes_security_ops
import routes_automation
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
app.include_router(routes_audit.router)
app.include_router(routes_docker.router)
app.include_router(routes_repairs.router)
app.include_router(routes_agents.router)
app.include_router(routes_proxy.router)
app.include_router(routes_skills.router)
app.include_router(routes_discord.router)
app.include_router(routes_memory_gateway.router)
app.include_router(routes_state_export.router)
app.include_router(routes_security_ops.router)
app.include_router(routes_automation.router)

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

    token_ok, _token_reason = check_mutating_token_guard(
        request.method,
        request.url.path,
        request.headers,
    )
    if not token_ok:
        meta = classify_api_mutation_audit(request.method, request.url.path, 401)
        append_audit_log(
            action=meta["action"],
            category=meta["category"],
            target=meta["target"],
            outcome="rejected",
            status=401,
            request_id=request_id,
            actor=client_ip,
            summary=meta["summary"],
        )
        deny_headers = {"Cache-Control": "no-store", **(rate_headers or {})}
        apply_security_headers(deny_headers, request_id, is_https=is_https)
        return JSONResponse(
            status_code=401,
            content={
                "error": "Valid CLAWDOCK_API_TOKEN required for mutating requests.",
                "code": "API_TOKEN_REQUIRED",
                "requestId": request_id,
            },
            headers=deny_headers,
        )
    rbac_denial = routes_security_ops.enforce_api_mutation_rbac(request)
    if rbac_denial is not None:
        rbac_status, rbac_msg, rbac_perm = rbac_denial
        meta = classify_api_mutation_audit(request.method, request.url.path, rbac_status)
        append_audit_log(
            action=meta["action"],
            category=meta["category"],
            target=meta["target"],
            outcome="rejected",
            status=rbac_status,
            request_id=request_id,
            actor=routes_security_ops.get_operator_actor_label(request, client_ip),
            summary=f"{meta['summary']} [RBAC:{rbac_perm}]",
        )
        deny_headers = {"Cache-Control": "no-store", **(rate_headers or {})}
        apply_security_headers(deny_headers, request_id, is_https=is_https)
        return JSONResponse(
            status_code=rbac_status,
            content={
                "error": rbac_msg,
                "code": "AUTH_REQUIRED" if rbac_status == 401 else "FORBIDDEN",
                "permission": rbac_perm,
                "requestId": request_id,
            },
            headers=deny_headers,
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
        audit_meta = classify_api_mutation_audit(request.method, request.url.path, response.status_code)
        if audit_meta["record"]:
            append_audit_log(
                action=audit_meta["action"],
                category=audit_meta["category"],
                target=audit_meta["target"],
                outcome="success" if response.status_code < 400 else "error",
                status=response.status_code,
                request_id=request_id,
                actor=routes_security_ops.get_operator_actor_label(request, client_ip),
                summary=audit_meta["summary"],
            )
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


def _has_invalid_openclaw_default_tools(value: Any) -> bool:
    agents = value.get("agents") if isinstance(value, dict) else None
    defaults = agents.get("defaults") if isinstance(agents, dict) else None
    return isinstance(defaults, dict) and "tools" in defaults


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


# =============================================================================
# AgentGateway Standalone Docker Setup & Runtime Helpers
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


# Re-export router functions accessed directly in Python unit tests
get_config = routes_agents.get_config
post_agent_discord_webhook_health = routes_discord.post_agent_discord_webhook_health
test_agent_discord_bot = routes_discord.test_agent_discord_bot
test_memory_backend = routes_memory_gateway.test_memory_backend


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
