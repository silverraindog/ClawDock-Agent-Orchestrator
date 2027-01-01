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

_STARTUP_APP_VERSION = routes_docker.resolve_app_version_info()["appVersion"]


from init_bot_env import ensure_bot_env_files


@asynccontextmanager
async def _app_lifespan(_app: FastAPI):
    logger.info("Running version: %s", _STARTUP_APP_VERSION)
    try:
        ensure_bot_env_files(best_effort=True)
    except Exception as exc:
        logger.warning("Could not initialize default bot .env files: %s", exc)
    _restore_agent_runtime_state()
    _bootstrap_everos_for_agents_py()
    _auto_heal_openclaw_configs_on_startup()
    yield


app = FastAPI(
    title="ClawDock Agent Orchestrator",
    description="Docker orchestrator and full schema manager for Hermes Agent, ZeroClaw, OpenClaw, and PicoClaw",
    version=_STARTUP_APP_VERSION,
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

from everos_helpers import (
    _DEFAULT_EVEROS_PORT,
    _DEFAULT_EVEROS_STORAGE_ROOT,
    _EVEROS_AGENT_IDS,
    _LEGACY_EVEROS_URLS,
    _bootstrap_everos_for_agents_py,
    _build_memory_probe_candidates_py,
    _describe_http_probe_error_py,
    _get_memory_backend_definitions_py,
    _normalize_everos_url_py,
    _normalize_storage_for_read_py,
    _probe_memory_http_endpoint_py,
    _resolve_default_everos_url_py,
    _resolve_everos_user_id_py,
    _sync_agent_everos_env_vars_py,
)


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

from persistence_helpers import (
    _normalize_persistence_versions_and_secrets,
    get_persistence_target_paths,
    log_persistence_gateway_audit,
    merge_persistence_safely,
    read_persistence_all,
    write_persistence_all,
)


def _restore_agent_runtime_state() -> None:
    """Restore persisted container resourceLimits and recent self-heal logs."""
    try:
        persisted = read_persistence_all()
        runtime_map = persisted.get("agentRuntimeState") if isinstance(persisted, dict) else None
        if not isinstance(runtime_map, dict):
            return
        for agent_id, saved in runtime_map.items():
            if agent_id not in AGENT_STATES or not isinstance(saved, dict):
                continue
            if isinstance(saved.get("resourceLimits"), dict):
                AGENT_STATES[agent_id]["resourceLimits"] = dict(saved["resourceLimits"])
            if isinstance(saved.get("logs"), list) and saved["logs"]:
                AGENT_STATES[agent_id]["logs"] = [str(line) for line in saved["logs"][-200:]]
    except Exception as exc:
        logger.debug("Could not restore agent runtime state: %s", exc)


def save_persistent_state(context_label: str = "save_persistent_state") -> None:
    """Persist AGENT_STATES resourceLimits and recent logs into clawdock_persistence.json."""
    try:
        existing = read_persistence_all()
        next_data = dict(existing) if isinstance(existing, dict) else {}
        runtime_state = dict(next_data.get("agentRuntimeState")) if isinstance(next_data.get("agentRuntimeState"), dict) else {}
        for agent_id, state in AGENT_STATES.items():
            if not isinstance(state, dict):
                continue
            entry: Dict[str, Any] = dict(runtime_state.get(agent_id)) if isinstance(runtime_state.get(agent_id), dict) else {}
            if isinstance(state.get("resourceLimits"), dict):
                entry["resourceLimits"] = dict(state["resourceLimits"])
            if isinstance(state.get("logs"), list):
                entry["logs"] = [str(line) for line in state["logs"][-200:]]
            if entry:
                runtime_state[agent_id] = entry
        next_data["agentRuntimeState"] = runtime_state
        write_persistence_all(next_data, context_label)
    except Exception as exc:
        logger.warning("Could not persist agent runtime state (%s): %s", context_label, exc)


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

    # Map customEnv & EverOS env/MCP defaults -> env.vars & mcp.servers.everos
    env_obj = cleaned.get("env")
    if not isinstance(env_obj, dict):
        env_obj = {"shellEnv": {"enabled": True, "timeoutMs": 5000}, "vars": {}}
        cleaned["env"] = env_obj
    vars_obj = env_obj.get("vars")
    if not isinstance(vars_obj, dict):
        vars_obj = {}
        env_obj["vars"] = vars_obj
    incoming_env = (
        {str(k): str(v if v is not None else "") for k, v in src["customEnv"].items()}
        if isinstance(src.get("customEnv"), dict)
        else {}
    )
    sto_oc = src.get("storage") if isinstance(src.get("storage"), dict) else None
    everos_active_oc = (sto_oc.get("memoryBackend") == "everos" or bool(sto_oc.get("syncWithEverOS"))) if sto_oc else True
    raw_stor_url_oc = str(sto_oc.get("vectorDbUrl") or "").strip().rstrip("/") if sto_oc else ""
    raw_in_url_oc = str(incoming_env.get("EVEROS_BASE_URL") or "").strip().rstrip("/")
    everos_url_oc = (
        raw_stor_url_oc
        if (raw_stor_url_oc and raw_stor_url_oc != "http://everos:8888")
        else (
            raw_in_url_oc
            or raw_stor_url_oc
            or str(vars_obj.get("EVEROS_BASE_URL") or vars_obj.get("EVEROS_ENDPOINT") or "http://everos:8888").strip().rstrip("/")
        )
    ) or "http://everos:8888"
    everos_user_id_oc = str(incoming_env.get("EVEROS_USER_ID") or vars_obj.get("EVEROS_USER_ID") or "openclaw").strip() or "openclaw"
    everos_transport_oc = str(incoming_env.get("EVEROS_MCP_TRANSPORT") or vars_obj.get("EVEROS_MCP_TRANSPORT") or "stdio").strip() or "stdio"

    vars_obj.update(incoming_env)
    if everos_active_oc:
        vars_obj["EVEROS_BASE_URL"] = everos_url_oc
        vars_obj["EVEROS_ENDPOINT"] = everos_url_oc
        vars_obj["EVEROS_USER_ID"] = everos_user_id_oc
        vars_obj["EVEROS_MCP_TRANSPORT"] = everos_transport_oc

        mcp_obj = cleaned.get("mcp")
        if not isinstance(mcp_obj, dict):
            mcp_obj = {}
            cleaned["mcp"] = mcp_obj
        servers_obj = mcp_obj.get("servers")
        if not isinstance(servers_obj, dict):
            servers_obj = {}
            mcp_obj["servers"] = servers_obj
        prev_everos = servers_obj.get("everos") if isinstance(servers_obj.get("everos"), dict) else None
        is_http_everos = bool(prev_everos and (prev_everos.get("transport") == "http" or (prev_everos.get("url") and not prev_everos.get("command"))))
        if is_http_everos and prev_everos:
            prev_ev_env = dict(prev_everos.get("env")) if isinstance(prev_everos.get("env"), dict) else {}
            prev_ev_env["EVEROS_BASE_URL"] = everos_url_oc
            prev_ev_env["EVEROS_USER_ID"] = everos_user_id_oc
            servers_obj["everos"] = {
                **prev_everos,
                "enabled": prev_everos.get("enabled", True) is not False,
                "env": prev_ev_env,
            }
        else:
            prev_ev_env = dict(prev_everos.get("env")) if isinstance(prev_everos, dict) and isinstance(prev_everos.get("env"), dict) else {}
            prev_ev_env["EVEROS_BASE_URL"] = everos_url_oc
            prev_ev_env["EVEROS_USER_ID"] = everos_user_id_oc
            prev_ev_env["EVEROS_MCP_TRANSPORT"] = everos_transport_oc
            servers_obj["everos"] = {
                **(prev_everos or {}),
                "enabled": (prev_everos.get("enabled", True) is not False) if prev_everos else True,
                "transport": "stdio",
                "command": (prev_everos.get("command") if prev_everos else None) or "everos-mcp",
                "args": prev_everos["args"] if (prev_everos and isinstance(prev_everos.get("args"), list)) else [],
                "env": prev_ev_env,
            }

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
    skip_container_sync: bool = False,
    run_cli_onboard: bool = True,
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

    if skip_container_sync and not restart_if_needed:
        return {
            "execLogs": exec_logs,
            "containerOnboarded": False,
            "containerRestarted": False,
            "containerName": "",
        }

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
                extra_cp_targets = list(
                    dict.fromkeys(
                        p for p in env_targets if not container_onboarded or p != "/home/openclaw/.openclaw/openclaw.json"
                    )
                )
                if not container_onboarded and "/home/openclaw/.openclaw/openclaw.json" not in extra_cp_targets:
                    extra_cp_targets.append("/home/openclaw/.openclaw/openclaw.json")
                for extra in extra_cp_targets:
                    try:
                        cp_extra = subprocess.run(["docker", "cp", tmp_stage, f"{container_name}:{extra}"], capture_output=True, timeout=3, env=get_docker_env())
                        if cp_extra.returncode == 0:
                            container_onboarded = True
                    except Exception:
                        pass
                if run_cli_onboard:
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


from discord_sync_helpers import (  # noqa: E402,F401
    DISCORD_WEBHOOK_ALLOWED_HOSTS,
    DISCORD_WEBHOOK_PATH_RE,
    _DISCORD_SNOWFLAKE_RE,
    _DISCORD_TEST_AGENT_IDS,
    _TOML_KEY_ASSIGN_RE,
    _TOML_SECTION_HEADER_RE,
    _ZEROCLAW_DISCORD_MANAGED_KEYS,
    _check_live_runtime_discord_token_sync_py,
    _ensure_picoclaw_discord_channel_py,
    _get_agent_discord_bot_token_keys_py,
    _get_agent_env_file_ids_py,
    _inspect_zeroclaw_toml_discord_py,
    _is_discord_webhook_placeholder_py,
    _is_env_placeholder_or_mask_py,
    _is_real_literal_secret_py,
    _load_existing_picoclaw_base_py,
    _mask_token_ref_for_status_py,
    _normalize_discord_bot_token_py,
    _parse_csv_or_list_py,
    _read_agent_env_map_py,
    _resolve_agent_discord_bot_token_py,
    _resolve_agent_discord_webhook_url_py,
    _resolve_discord_env_value_py,
    _resolve_openclaw_runtime_content_py,
    _resolve_openclaw_runtime_obj_py,
    _resolve_runtime_config_secrets_py,
    _resolve_saved_hermes_webhook_url,
    _safe_discord_snowflake,
    _sync_agent_discord_env_vars_py,
    _sync_zeroclaw_discord_toml_files_py,
    _upsert_agent_env_vars_py,
    _upsert_zeroclaw_discord_toml_py,
    _validate_discord_webhook_url,
)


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


from agentgateway_helpers import (  # noqa: E402,F401
    AGENTGATEWAY_DEFAULT_SETTINGS,
    AGENTGATEWAY_MAX_YAML_BYTES,
    AGENTGATEWAY_SAFE_CONTAINER_NAME_RE,
    AGENTGATEWAY_SAFE_IMAGE_RE,
    _agentgateway_admin_url,
    _agentgateway_compose_service,
    _agentgateway_docker_run_cmd,
    _agentgateway_paths,
    _agentgateway_status_payload,
    _default_agentgateway_yaml,
    _inspect_agentgateway_runtime,
    _normalize_agentgateway_settings,
    _validate_agentgateway_payload,
)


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
        dist_root = os.path.realpath("dist")
        file_path = os.path.realpath(os.path.join(dist_root, full_path))
        if (
            full_path
            and os.path.commonpath([dist_root, file_path]) == dist_root
            and os.path.isfile(file_path)
        ):
            if os.path.basename(file_path) == "index.html":
                return FileResponse(
                    file_path,
                    headers={"Cache-Control": "no-store, no-cache, must-revalidate", "Pragma": "no-cache"},
                )
            if full_path.startswith("assets/"):
                return FileResponse(
                    file_path,
                    headers={"Cache-Control": "public, max-age=31536000, immutable"},
                )
            return FileResponse(file_path)
        if full_path.startswith("assets/"):
            raise HTTPException(status_code=404, detail="Asset not found")
        return FileResponse(
            "dist/index.html",
            headers={"Cache-Control": "no-store, no-cache, must-revalidate", "Pragma": "no-cache"},
        )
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
