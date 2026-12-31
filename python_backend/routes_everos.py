"""Modular FastAPI router implementing the full EverOS persistent memory layer API."""

from __future__ import annotations

import asyncio
import copy
import datetime
import json
import logging
import os
import re
import time
import subprocess
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request
from fastapi.responses import StreamingResponse
from starlette.responses import JSONResponse

try:
    from .docker_manager import get_docker_env, resolve_docker_socket_path
    from .hermes_config import _check_access as _check_trusted_client_access
except ImportError:
    from docker_manager import get_docker_env, resolve_docker_socket_path
    from hermes_config import _check_access as _check_trusted_client_access

from everos_client import (
    call_everos_v2_api,
    clear_everos_gateway_logs,
    fetch_remote_memories,
    list_everos_gateway_logs,
    normalize_remote_memories,
    normalize_remote_skills,
    normalize_remote_tasks,
    probe_everos_daemon_health,
    resolve_everos_api_targets,
    subscribe_everos_gateway_logs,
    verify_everos_endpoints,
)
try:
    from .everos_diagnostics import (
        heal_everos_stdio_streams,
        inspect_everos_stdio_and_streams,
        probe_everos_stdio_streams,
        rotate_everos_auth_and_align,
        verify_everos_auth_and_tokens,
    )
    from .routes_mcp import validate_mcp_stdio_probe_payload
except ImportError:
    from everos_diagnostics import (
        heal_everos_stdio_streams,
        inspect_everos_stdio_and_streams,
        probe_everos_stdio_streams,
        rotate_everos_auth_and_align,
        verify_everos_auth_and_tokens,
    )
    from routes_mcp import validate_mcp_stdio_probe_payload
from everos_toml import (
    EVEROS_TOML_CONTAINER_MOUNT,
    EVEROS_TOML_HOST_MOUNT,
    compute_toml_line_diff,
    load_raw_everos_toml_config,
    normalize_and_validate_everos_toml_config,
    parse_raw_everos_toml,
    read_everos_toml_from_disk,
    sanitize_everos_toml_for_client,
    write_everos_toml_to_disk,
)

router = APIRouter(tags=["everos"])

_ALLOWED_CONFIG_KEYS = {
    "enabled",
    "serverUrl",
    "storagePath",
    "storageEngine",
    "hybridMragAlpha",
    "autoConsolidateCases",
    "consolidationIntervalMin",
    "sharedNamespace",
    "botSync",
}
_UNSAFE_KEYS = {"__proto__", "constructor", "prototype"}
_MAX_SNAPSHOT_MEMORIES = 2000


def _default_server_url() -> str:
    for env_key in ("EVEROS_URL", "EVEROS_ENDPOINT"):
        raw = os.environ.get(env_key, "").strip()
        if raw:
            parsed = urlsplit(raw)
            if parsed.scheme.lower() in ("http", "https") and parsed.netloc:
                return raw.rstrip("/")
    raw_port = os.environ.get("EVEROS_PORT", "").strip()
    if raw_port.isdigit() and 1 <= int(raw_port) <= 65535:
        return f"http://everos:{int(raw_port)}"
    return "http://everos:8888"


def _resolve_server_url(request: Request) -> str:
    configured = str(_config_store.get("serverUrl") or "").strip()
    if configured:
        return configured
    resolver = getattr(request.app.state, "resolve_everos_url", None)
    if callable(resolver):
        try:
            url = str(resolver() or "").strip()
            if url:
                return url
        except Exception:
            pass
    return _default_server_url()


def _resolve_inside_root(root_dir: Path, *parts: str) -> Path:
    base = root_dir.resolve()
    candidate = (base.joinpath(*parts)).resolve()
    if candidate != base and base not in candidate.parents:
        raise ValueError("Resolved path escapes the EverOS storage directory.")
    return candidate


def _storage_root() -> Path:
    env_dir = os.environ.get("EVEROS_DATA_DIR", "").strip()
    if env_dir:
        return Path(env_dir).resolve()
    return (Path.cwd() / "data" / "everos").resolve()


_memories_store: List[Dict[str, Any]] = [
    {
        "id": "mem-001",
        "title": "ClawStack Network Topology & Docker Socket Permissions",
        "content": (
            "# ClawStack Network Topology & Docker Socket Permissions\n\n"
            "All agent containers reside inside the bridge network `claw-network`.\n"
            "- Hermes core listens on `http://hermes-agent:8080`\n"
            "- ZeroClaw Rust daemon runs on port 8081\n"
            "- OpenClaw gateway routes on port 8082\n"
            "- PicoClaw runs on port 8083\n"
            "- EverOS memory runtime daemon listens on `http://everos:8888`"
        ),
        "type": "fact",
        "sourceBot": "hermes-agent",
        "targetBots": ["all"],
        "tags": ["docker", "networking", "security", "topology"],
        "relevanceScore": 0.96,
        "bm25Score": 0.94,
        "vectorScore": 0.98,
        "filePath": "memories/infrastructure/docker-topology.md",
        "createdAt": "2026-09-02 14:20",
        "lastAccessed": "Just now",
        "accessCount": 42,
    },
    {
        "id": "mem-002",
        "title": "User Coding Preference: Modular TypeScript & Pydantic v2",
        "content": (
            "# User Coding Conventions\n\n"
            "- **Frontend:** Strict TypeScript, Tailwind CSS utility styling, Lucide icons.\n"
            "- **Backend:** FastAPI with Pydantic v2 `BaseModel` validation and type annotations.\n"
            "- **Memory:** Use EverOS hybrid mRAG across all 4 bots."
        ),
        "type": "preference",
        "sourceBot": "user",
        "targetBots": ["all"],
        "tags": ["preferences", "typescript", "fastapi", "styleguide"],
        "relevanceScore": 0.93,
        "bm25Score": 0.91,
        "vectorScore": 0.95,
        "filePath": "memories/preferences/user-styleguide.md",
        "createdAt": "2026-09-01 09:15",
        "lastAccessed": "12 mins ago",
        "accessCount": 89,
    },
    {
        "id": "mem-003",
        "title": "Case 038: ZeroClaw Edge Memory Optimization Under 15MB",
        "content": "# Trajectory Case 038: ZeroClaw Memory Pruning\n\nMemory reduced from 18MB to 12.4MB RSS using pooled buffers.",
        "type": "case",
        "sourceBot": "zeroclaw",
        "targetBots": ["zeroclaw", "picoclaw"],
        "tags": ["rust", "memory-tuning", "edge", "trajectory"],
        "relevanceScore": 0.88,
        "bm25Score": 0.85,
        "vectorScore": 0.91,
        "filePath": "memories/zeroclaw/cases/case_038_memory_tuning.md",
        "createdAt": "2026-09-03 16:40",
        "lastAccessed": "1 hour ago",
        "accessCount": 15,
    },
    {
        "id": "mem-004",
        "title": "Case 041: OpenClaw Multi-Channel Webhook Rate-Limit Recovery",
        "content": "# Trajectory Case 041: Telegram & Discord Webhook Recovery\n\nImplemented token-bucket rate limiter and exponential jitter.",
        "type": "case",
        "sourceBot": "openclaw",
        "targetBots": ["openclaw", "hermes-agent"],
        "tags": ["telegram", "webhooks", "rate-limit", "trajectory"],
        "relevanceScore": 0.89,
        "bm25Score": 0.87,
        "vectorScore": 0.92,
        "filePath": "memories/openclaw/cases/case_041_ratelimits.md",
        "createdAt": "2026-09-03 19:10",
        "lastAccessed": "35 mins ago",
        "accessCount": 23,
    },
    {
        "id": "mem-005",
        "title": "PicoClaw Sipeed RISC-V Cross-Compilation Flags",
        "content": "# PicoClaw RISC-V Build Instructions\n\n`CGO_ENABLED=0 GOOS=linux GOARCH=riscv64 go build -ldflags=\"-s -w\" -o picoclaw-edge main.go`",
        "type": "code_snippet",
        "sourceBot": "picoclaw",
        "targetBots": ["picoclaw", "zeroclaw"],
        "tags": ["go", "riscv", "sipeed", "embedded", "cross-compile"],
        "relevanceScore": 0.84,
        "bm25Score": 0.81,
        "vectorScore": 0.87,
        "filePath": "memories/picoclaw/snippets/riscv-build.md",
        "createdAt": "2026-09-02 22:05",
        "lastAccessed": "3 hours ago",
        "accessCount": 9,
    },
    {
        "id": "mem-006",
        "title": "Consolidated Skill: Autonomous Docker Stack Rollback",
        "content": "# Autonomous Docker Stack Health Verification & Safe Rollback\n\nDistilled from 6 recurring troubleshooting cases.",
        "type": "skill",
        "sourceBot": "hermes-agent",
        "targetBots": ["all"],
        "tags": ["skill", "docker", "devops", "self-healing"],
        "relevanceScore": 0.95,
        "bm25Score": 0.93,
        "vectorScore": 0.97,
        "filePath": "skills/distilled/autonomous-docker-rollback.md",
        "createdAt": "2026-09-04 11:30",
        "lastAccessed": "18 mins ago",
        "accessCount": 31,
    },
]

_skills_store: List[Dict[str, Any]] = [
    {
        "id": "skill-01",
        "name": "Autonomous Docker Stack Rollback",
        "description": "Diagnoses unhealthy containers, captures logs, and orchestrates zero-downtime rollback to last stable tag.",
        "pattern": "Unhealthy healthcheck polling -> capture stderr -> rollback tag -> emit EverOS incident log",
        "distilledFromCases": ["case-012", "case-019", "case-027", "case-033"],
        "confidence": 0.96,
        "timesApplied": 14,
        "sourceBot": "hermes-agent",
        "createdAt": "2026-09-04",
        "executablePrompt": "When container healthcheck status transitions to unhealthy for 3 intervals, trigger safe rollback protocol.",
    },
    {
        "id": "skill-02",
        "name": "Multi-Channel Telegram/Discord Rate Limiter Jitter",
        "description": "Intercepts burst traffic across Telegram and Discord gateways and schedules exponential jitter.",
        "pattern": "429 detection -> token bucket throttling -> decouple EverOS offline consolidation -> retry with jitter",
        "distilledFromCases": ["case-039", "case-041"],
        "confidence": 0.92,
        "timesApplied": 28,
        "sourceBot": "openclaw",
        "createdAt": "2026-09-03",
        "executablePrompt": "Apply token-bucket smoothing when webhook requests exceed 25 events per second.",
    },
    {
        "id": "skill-03",
        "name": "Rust Edge Memory Buffer Recycling",
        "description": "Reclaims dynamic allocations on ZeroClaw to guarantee steady sub-15MB RAM operation on edge boards.",
        "pattern": "Buffer reuse -> zero-copy serde deserialization -> UNIX socket EverOS transmission",
        "distilledFromCases": ["case-024", "case-038"],
        "confidence": 0.94,
        "timesApplied": 9,
        "sourceBot": "zeroclaw",
        "createdAt": "2026-09-03",
        "executablePrompt": "Enforce zero-copy deserialization for high-throughput sensor telemetry pipelines.",
    },
    {
        "id": "skill-04",
        "name": "Cross-Bot Context Synchronization Protocol",
        "description": "Synchronizes problem-solving breakthroughs made by Hermes to ZeroClaw and OpenClaw via EverOS mRAG.",
        "pattern": "Hermes marks solution verified -> EverOS generates LanceDB vector embedding -> broadcasts sync signal to active bots",
        "distilledFromCases": ["case-015", "case-022", "case-044"],
        "confidence": 0.98,
        "timesApplied": 62,
        "sourceBot": "hermes-agent",
        "createdAt": "2026-09-04",
        "executablePrompt": "Broadcast newly verified architectural patterns across all active bots in claw-network.",
    },
]

_config_store: Dict[str, Any] = {
    "enabled": True,
    "serverUrl": _default_server_url(),
    "storagePath": "/data/everos",
    "storageEngine": "markdown_sqlite_lancedb",
    "hybridMragAlpha": 0.6,
    "autoConsolidateCases": True,
    "consolidationIntervalMin": 30,
    "sharedNamespace": True,
    "botSync": {
        "hermes-agent": {"enabled": True, "namespace": "global", "autoRecordCases": True, "mragInjection": True, "maxContextTokens": 2048},
        "zeroclaw": {"enabled": True, "namespace": "global", "autoRecordCases": True, "mragInjection": True, "maxContextTokens": 1024},
        "openclaw": {"enabled": True, "namespace": "global", "autoRecordCases": True, "mragInjection": True, "maxContextTokens": 2048},
        "picoclaw": {"enabled": True, "namespace": "global", "autoRecordCases": True, "mragInjection": True, "maxContextTokens": 512},
    },
}

_tasks_store: List[Dict[str, Any]] = [
    {"id": "task-hermes-01", "title": "Container Stack Healthcheck & Safe Rollback", "description": "Autonomous health verification polling and container stderr telemetry inspection.", "agentId": "hermes-agent", "status": "running", "category": "devops", "startedAt": "15m ago", "priority": "high"},
    {"id": "task-hermes-02", "title": "Docker Socket & GID 999 Permissions Auditor", "description": "Enforces non-root container isolation, unix socket rw rights, and bridge network isolation.", "agentId": "hermes-agent", "status": "active", "category": "security", "startedAt": "32m ago", "priority": "medium"},
    {"id": "task-zeroclaw-01", "title": "MQTT Sensor Stream Ingest & Sub-15MB RSS Pruner", "description": "High-frequency telemetry buffering with zero-copy serde deserialization.", "agentId": "zeroclaw", "status": "running", "category": "edge", "startedAt": "1h ago", "priority": "high"},
    {"id": "task-zeroclaw-02", "title": "Zero-Copy UNIX Socket EverOS Memory Pipeline", "description": "Streams binary trajectory snapshots over local domain sockets.", "agentId": "zeroclaw", "status": "active", "category": "memory", "startedAt": "45m ago", "priority": "high"},
    {"id": "task-openclaw-01", "title": "Multi-Channel Telegram / Discord Rate Limit Jitter", "description": "Token-bucket queue management and webhook backoff scheduling.", "agentId": "openclaw", "status": "running", "category": "messaging", "startedAt": "22m ago", "priority": "high"},
    {"id": "task-openclaw-02", "title": "TypeScript Schema Validation & Pydantic v2 Bridge", "description": "Type-safe contract enforcement and JSON schema serialization for agent tool calling.", "agentId": "openclaw", "status": "active", "category": "coding", "startedAt": "10m ago", "priority": "medium"},
    {"id": "task-picoclaw-01", "title": "Sipeed RISC-V Edge Telemetry & PicoLM Inference", "description": "Quantized on-device lightweight reasoning and telemetry syncing over HTTP REST.", "agentId": "picoclaw", "status": "running", "category": "edge", "startedAt": "2h ago", "priority": "medium"},
    {"id": "task-everos-01", "title": "Cross-Agent Memory Matrix Consolidation & LanceDB Indexing", "description": "Performs background BM25 keyword re-indexing and LanceDB vector embedding updates.", "agentId": "everos-daemon", "status": "running", "category": "memory", "startedAt": "5m ago", "priority": "high"},
]

_relationships_store: List[Dict[str, Any]] = [
    {"id": "rel-01", "memoryId": "mem-001", "taskId": "task-hermes-02", "weight": 0.98, "reason": "Direct topology & socket permission rules enforced during container permission audits", "accessFrequency": 42, "lastReinforced": "2m ago"},
    {"id": "rel-02", "memoryId": "mem-001", "taskId": "task-hermes-01", "weight": 0.89, "reason": "Bridge network port mapping referenced during healthcheck port probes", "accessFrequency": 38, "lastReinforced": "5m ago"},
    {"id": "rel-03", "memoryId": "mem-006", "taskId": "task-hermes-01", "weight": 0.96, "reason": "Execution blueprint for 3-strike unhealthy container rollback", "accessFrequency": 54, "lastReinforced": "1m ago"},
    {"id": "rel-04", "memoryId": "mem-002", "taskId": "task-openclaw-02", "weight": 0.94, "reason": "Pydantic v2 & TypeScript conventions strictly enforced on tool schemas", "accessFrequency": 89, "lastReinforced": "8m ago"},
    {"id": "rel-05", "memoryId": "mem-003", "taskId": "task-zeroclaw-01", "weight": 0.95, "reason": "Zero-copy serde memory recycling technique applied to MQTT payloads", "accessFrequency": 31, "lastReinforced": "4m ago"},
    {"id": "rel-06", "memoryId": "mem-003", "taskId": "task-zeroclaw-02", "weight": 0.91, "reason": "UNIX domain socket buffer allocation parameters", "accessFrequency": 27, "lastReinforced": "12m ago"},
    {"id": "rel-07", "memoryId": "mem-004", "taskId": "task-openclaw-01", "weight": 0.93, "reason": "Token-bucket rate limit algorithm & Telegram 429 jitter backoff pattern", "accessFrequency": 48, "lastReinforced": "3m ago"},
    {"id": "rel-08", "memoryId": "mem-005", "taskId": "task-picoclaw-01", "weight": 0.92, "reason": "RISC-V build flags and EverOS REST transmission specification", "accessFrequency": 19, "lastReinforced": "15m ago"},
]


_logger = logging.getLogger(__name__)
_DEFAULT_MEMORIES = copy.deepcopy(_memories_store)
_DEFAULT_SKILLS = copy.deepcopy(_skills_store)
_DEFAULT_CONFIG = copy.deepcopy(_config_store)
_DEFAULT_TASKS = copy.deepcopy(_tasks_store)
_DEFAULT_RELATIONSHIPS = copy.deepcopy(_relationships_store)


def _strip_unsafe_dict(item: Dict[str, Any]) -> Dict[str, Any]:
    return {k: v for k, v in item.items() if isinstance(k, str) and k not in _UNSAFE_KEYS}


def _apply_config_patch(body: Dict[str, Any]) -> None:
    for key, val in body.items():
        if key not in _ALLOWED_CONFIG_KEYS or key in _UNSAFE_KEYS:
            continue
        if key == "botSync" and isinstance(val, dict):
            bot_sync = _config_store["botSync"]
            for bot_id, entry in val.items():
                if bot_id not in bot_sync or not isinstance(entry, dict):
                    continue
                cur = bot_sync[bot_id]
                cur["enabled"] = bool(entry["enabled"]) if isinstance(entry.get("enabled"), bool) else cur["enabled"]
                if isinstance(entry.get("namespace"), str) and entry["namespace"].strip():
                    cur["namespace"] = entry["namespace"].strip()[:64]
                if isinstance(entry.get("autoRecordCases"), bool):
                    cur["autoRecordCases"] = entry["autoRecordCases"]
                if isinstance(entry.get("mragInjection"), bool):
                    cur["mragInjection"] = entry["mragInjection"]
                if isinstance(entry.get("maxContextTokens"), (int, float)) and not isinstance(entry.get("maxContextTokens"), bool):
                    cur["maxContextTokens"] = max(128, min(32768, int(round(entry["maxContextTokens"]))))
        elif key in ("enabled", "autoConsolidateCases", "sharedNamespace") and isinstance(val, bool):
            _config_store[key] = val
        elif key in ("serverUrl", "storagePath", "storageEngine") and isinstance(val, str) and val.strip() and len(val) <= 512:
            _config_store[key] = val.strip()
        elif key == "hybridMragAlpha" and isinstance(val, (int, float)) and not isinstance(val, bool):
            _config_store[key] = max(0.0, min(1.0, float(val)))
        elif key == "consolidationIntervalMin" and isinstance(val, (int, float)) and not isinstance(val, bool):
            _config_store[key] = max(1, min(1440, int(round(val))))


def _load_state() -> None:
    global _memories_store, _skills_store, _tasks_store, _relationships_store
    try:
        state_path = _resolve_inside_root(_storage_root(), "state.json")
        if not state_path.exists():
            return
        parsed = json.loads(state_path.read_text(encoding="utf-8"))
        if not isinstance(parsed, dict):
            return
        if isinstance(parsed.get("config"), dict):
            _apply_config_patch(parsed["config"])
        if isinstance(parsed.get("memories"), list):
            _memories_store = [_strip_unsafe_dict(m) for m in parsed["memories"] if isinstance(m, dict)]
        if isinstance(parsed.get("skills"), list):
            _skills_store = [_strip_unsafe_dict(s) for s in parsed["skills"] if isinstance(s, dict)]
        if isinstance(parsed.get("tasks"), list):
            _tasks_store = [_strip_unsafe_dict(t) for t in parsed["tasks"] if isinstance(t, dict)]
        if isinstance(parsed.get("relationships"), list):
            _relationships_store = [_strip_unsafe_dict(r) for r in parsed["relationships"] if isinstance(r, dict)]
    except Exception as exc:
        _logger.warning("Failed to load EverOS state.json; keeping current defaults: %s", exc)


def _save_state() -> None:
    try:
        root = _storage_root()
        root.mkdir(parents=True, exist_ok=True)
        state_path = _resolve_inside_root(root, "state.json")
        tmp_path = _resolve_inside_root(root, f"state.json.tmp.{os.getpid()}.{time.time_ns()}")
        payload = {
            "version": 1,
            "updatedAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
            "config": _config_store,
            "memories": _memories_store,
            "skills": _skills_store,
            "tasks": _tasks_store,
            "relationships": _relationships_store,
        }
        tmp_path.write_text(json.dumps(payload, indent=2), encoding="utf-8")
        os.replace(tmp_path, state_path)
    except Exception as exc:
        _logger.warning("Failed to persist EverOS state.json: %s", exc)


def reload_state_from_disk() -> None:
    """Reset in-memory stores to defaults and reload from EVEROS_DATA_DIR/state.json."""
    global _memories_store, _skills_store, _tasks_store, _relationships_store
    _memories_store = copy.deepcopy(_DEFAULT_MEMORIES)
    _skills_store = copy.deepcopy(_DEFAULT_SKILLS)
    _config_store.clear()
    _config_store.update(copy.deepcopy(_DEFAULT_CONFIG))
    _tasks_store = copy.deepcopy(_DEFAULT_TASKS)
    _relationships_store = copy.deepcopy(_DEFAULT_RELATIONSHIPS)
    _load_state()


_load_state()


async def _read_json_dict(request: Request) -> Dict[str, Any]:
    try:
        body = await request.json()
        return body if isinstance(body, dict) else {}
    except Exception:
        return {}


@router.get("/api/everos/status")
async def get_everos_status(request: Request) -> Dict[str, Any]:
    server_url = _resolve_server_url(request)
    probe = await probe_everos_daemon_health(server_url, timeout_sec=2.0)
    payload_stats = probe.get("payload") if isinstance(probe.get("payload"), dict) else {}

    def _num(key1: str, key2: str, default: float) -> float:
        raw = payload_stats.get(key1, payload_stats.get(key2))
        try:
            if raw is not None and not isinstance(raw, bool):
                return float(raw)
        except (TypeError, ValueError):
            pass
        return default

    bot_sync = _config_store.get("botSync") if isinstance(_config_store.get("botSync"), dict) else {}
    active_bots = sum(1 for v in bot_sync.values() if isinstance(v, dict) and v.get("enabled"))
    reachable = bool(probe["reachable"])

    return {
        "status": "healthy" if reachable else "offline",
        "live": reachable,
        "daemonReachable": reachable,
        "sampleMode": not reachable,
        "source": "everos-daemon" if reachable else "offline-sample",
        "probedUrl": probe["probedUrl"],
        "apiBase": probe["apiBase"],
        "daemonHttpStatus": probe["httpStatus"],
        "errorDetail": probe["error"],
        "totalMemories": int(_num("total_memories", "totalMemories", 0.0)) if reachable else 0,
        "totalCases": int(_num("total_cases", "totalCases", 0.0)) if reachable else 0,
        "consolidatedSkills": int(_num("consolidated_skills", "consolidatedSkills", 0.0)) if reachable else 0,
        "vectorEmbeddings": int(_num("vector_embeddings", "vectorEmbeddings", 0.0)) if reachable else 0,
        "markdownFiles": int(_num("markdown_files", "markdownFiles", 0.0)) if reachable else 0,
        "hybridSearchLatencyMs": probe["latencyMs"] if reachable else None,
        "diskUsageMb": _num("disk_usage_mb", "diskUsageMb", 0.0) if reachable else 0,
        "activeBots": active_bots,
        "lastSyncTime": "Just now (Live Daemon)" if reachable else "Offline (no daemon)",
        "storageEngine": str(payload_stats.get("storage_engine") or payload_stats.get("storageEngine") or "Markdown-Native + SQLite BM25 + LanceDB Vectors"),
        "serverUrl": server_url,
        "persisted": True,
    }


@router.get("/api/everos/config")
def get_everos_config(request: Request) -> Dict[str, Any]:
    server_url = _resolve_server_url(request)
    resolved = resolve_everos_api_targets(server_url)
    return {
        **_config_store,
        "apiBase": resolved.get("apiBase", "") if resolved.get("valid") else "",
    }


@router.post("/api/everos/config")
async def update_everos_config(request: Request) -> Any:
    body = await _read_json_dict(request)
    raw_url = body.get("serverUrl")
    if isinstance(raw_url, str) and raw_url.strip():
        check = resolve_everos_api_targets(raw_url)
        if not check.get("valid"):
            return JSONResponse(status_code=400, content={"success": False, "error": check.get("error", "Invalid serverUrl")})
        body["serverUrl"] = check["baseUrl"]
    _apply_config_patch(body)
    _save_state()
    resolved = resolve_everos_api_targets(_resolve_server_url(request))
    return {
        "success": True,
        "config": _config_store,
        "apiBase": resolved.get("apiBase", "") if resolved.get("valid") else "",
    }


def _guard_trusted_client(request: Request) -> Optional[JSONResponse]:
    try:
        _check_trusted_client_access(request)
        return None
    except HTTPException as exc:
        return JSONResponse(status_code=exc.status_code, content={"success": False, "error": str(exc.detail)})


def _has_docker_control_channel() -> bool:
    if os.environ.get("DOCKER_HOST", "").strip():
        return True
    sock = resolve_docker_socket_path()
    return bool(sock and os.path.exists(sock))


@router.get("/api/everos/toml-config")
def get_everos_toml_config(request: Request) -> Any:
    denied = _guard_trusted_client(request)
    if denied is not None:
        return denied
    result = read_everos_toml_from_disk(_storage_root())
    return JSONResponse(
        content={"success": True, **result},
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/everos/toml-config/diff")
async def diff_everos_toml_config(request: Request) -> Any:
    denied = _guard_trusted_client(request)
    if denied is not None:
        return denied
    body = await _read_json_dict(request)
    storage_root = _storage_root()
    current = read_everos_toml_from_disk(storage_root)
    existing = load_raw_everos_toml_config(storage_root)
    clear_api_keys = body.get("clearApiKeys") if isinstance(body.get("clearApiKeys"), dict) else None
    mode = "raw" if body.get("mode") == "raw" else "structured"

    if mode == "raw":
        ok, result = parse_raw_everos_toml(str(body.get("rawToml") or ""), existing, clear_api_keys)
    else:
        payload = body.get("config") if isinstance(body.get("config"), dict) else body
        ok, result = normalize_and_validate_everos_toml_config(payload, existing, clear_api_keys)

    if not ok or not isinstance(result, dict):
        return JSONResponse(status_code=400, content={"success": False, "error": str(result)})

    proposed = sanitize_everos_toml_for_client(result)
    diff = compute_toml_line_diff(str(current.get("rawToml") or ""), str(proposed.get("rawToml") or ""))
    return JSONResponse(
        content={
            "success": True,
            "path": current.get("path"),
            "exists": bool(current.get("exists")),
            "currentToml": current.get("rawToml", ""),
            "proposedToml": proposed.get("rawToml", ""),
            **diff,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/everos/toml-config")
async def save_everos_toml_config(request: Request) -> Any:
    denied = _guard_trusted_client(request)
    if denied is not None:
        return denied
    body = await _read_json_dict(request)
    storage_root = _storage_root()
    existing = load_raw_everos_toml_config(storage_root)
    clear_api_keys = body.get("clearApiKeys") if isinstance(body.get("clearApiKeys"), dict) else None
    mode = "raw" if body.get("mode") == "raw" else "structured"

    if mode == "raw":
        ok, result = parse_raw_everos_toml(str(body.get("rawToml") or ""), existing, clear_api_keys)
    else:
        payload = body.get("config") if isinstance(body.get("config"), dict) else body
        ok, result = normalize_and_validate_everos_toml_config(payload, existing, clear_api_keys)

    if not ok or not isinstance(result, dict):
        return JSONResponse(status_code=400, content={"success": False, "error": str(result)})

    try:
        written = write_everos_toml_to_disk(storage_root, result)
        return JSONResponse(
            content={
                "success": True,
                "path": written["path"],
                "exists": True,
                "isDirectoryError": False,
                "updatedAt": written["updatedAt"],
                "mountHostPath": EVEROS_TOML_HOST_MOUNT,
                "mountContainerPath": EVEROS_TOML_CONTAINER_MOUNT,
                "config": written["config"],
                "apiKeyStatus": written["apiKeyStatus"],
                "rawToml": written["rawToml"],
                "warnings": [],
                "message": f"Saved everos.toml to {written['path']}. Restart the everos container to apply changes.",
            },
            headers={"Cache-Control": "no-store"},
        )
    except Exception as exc:
        return JSONResponse(status_code=500, content={"success": False, "error": str(exc) or "Failed to write everos.toml"})


@router.post("/api/everos/restart")
async def restart_everos_container(request: Request) -> Any:
    denied = _guard_trusted_client(request)
    if denied is not None:
        return denied
    body = await _read_json_dict(request)
    dry_run = body.get("dryRun") is True
    container_name = "everos"

    if dry_run:
        return {
            "success": True,
            "dryRun": True,
            "simulated": True,
            "containerName": container_name,
            "message": f"[dry-run] Would execute: docker restart {container_name}",
        }

    if not _has_docker_control_channel():
        return JSONResponse(
            status_code=503,
            content={
                "success": False,
                "error": 'Docker control channel is unavailable. Pass { "dryRun": true } for a preview or run "docker restart everos" on the host.',
            },
        )

    try:
        proc = subprocess.run(
            ["docker", "restart", container_name],
            shell=False,
            capture_output=True,
            text=True,
            timeout=30,
            env=get_docker_env(),
            check=False,
        )
        if proc.returncode != 0:
            detail = (proc.stderr or proc.stdout or f"docker exited with code {proc.returncode}").strip()
            return JSONResponse(status_code=500, content={"success": False, "error": detail})
        return {
            "success": True,
            "dryRun": False,
            "simulated": False,
            "containerName": container_name,
            "message": f'Restarted container "{container_name}".',
        }
    except Exception as exc:
        return JSONResponse(status_code=500, content={"success": False, "error": str(exc) or "Failed to restart everos container."})


@router.post("/api/everos/verify-endpoints")
async def verify_everos_daemon_endpoints(request: Request) -> Any:
    body = await _read_json_dict(request)
    raw_url = body.get("serverUrl")
    candidate = raw_url.strip() if isinstance(raw_url, str) and raw_url.strip() else _resolve_server_url(request)
    check = resolve_everos_api_targets(candidate)
    if not check.get("valid"):
        return JSONResponse(
            status_code=400,
            content={
                "success": False,
                "overallStatus": "offline",
                "reachable": False,
                "error": check.get("error", "Invalid serverUrl"),
                "endpoints": [],
            },
        )
    try:
        timeout_ms = max(400, min(8000, int(body.get("timeoutMs", 2500))))
    except (TypeError, ValueError):
        timeout_ms = 2500
    return await verify_everos_endpoints(check["baseUrl"], timeout_sec=timeout_ms / 1000.0)


async def _handle_verify_everos_auth(request: Request, body: Dict[str, Any]) -> Any:
    raw_url = body.get("serverUrl")
    override_url = raw_url.strip() if isinstance(raw_url, str) and raw_url.strip() else None
    if override_url:
        check = resolve_everos_api_targets(override_url)
        if not check.get("valid"):
            return JSONResponse(
                status_code=400,
                content={
                    "success": False,
                    "overallStatus": "failed",
                    "error": check.get("error", "Invalid serverUrl"),
                },
            )
    raw_user = body.get("userId")
    override_user_id = raw_user.strip() if isinstance(raw_user, str) and raw_user.strip() else None
    try:
        timeout_ms = max(400, min(8000, int(body.get("timeoutMs", 2500))))
    except (TypeError, ValueError):
        timeout_ms = 2500
    report = await verify_everos_auth_and_tokens(
        _resolve_server_url(request),
        override_server_url=override_url,
        override_user_id=override_user_id,
        timeout_ms=timeout_ms,
    )
    return JSONResponse(content=report, headers={"Cache-Control": "no-store"})


@router.get("/api/everos/verify-auth")
async def verify_everos_auth_get(request: Request) -> Any:
    return await _handle_verify_everos_auth(request, {})


@router.post("/api/everos/verify-auth")
async def verify_everos_auth_post(request: Request) -> Any:
    body = await _read_json_dict(request)
    return await _handle_verify_everos_auth(request, body)


@router.post("/api/everos/rotate-auth")
async def rotate_everos_auth_route(request: Request) -> Any:
    body = await _read_json_dict(request)
    ok, status_code, payload = await rotate_everos_auth_and_align(
        config_server_url=_resolve_server_url(request),
        server_url=body.get("serverUrl") if isinstance(body.get("serverUrl"), str) else None,
        user_id=body.get("userId") if isinstance(body.get("userId"), str) else None,
        api_token=body.get("apiToken") if isinstance(body.get("apiToken"), str) else None,
        generate_new_token=body.get("generateNewToken") if isinstance(body.get("generateNewToken"), bool) else True,
        align_namespaces=body.get("alignNamespaces") if isinstance(body.get("alignNamespaces"), bool) else True,
        agents=[str(a) for a in body["agents"]] if isinstance(body.get("agents"), list) else None,
        dry_run=bool(body.get("dryRun")),
        restart_containers=bool(body.get("restartContainers")),
        timeout_ms=int(body["timeoutMs"]) if isinstance(body.get("timeoutMs"), (int, float)) else 2500,
    )
    return JSONResponse(status_code=status_code, content=payload, headers={"Cache-Control": "no-store"})


@router.get("/api/everos/stdio-streams")
def get_everos_stdio_streams(request: Request) -> Any:
    agent_states = getattr(request.app.state, "agent_states", None)
    snapshot = inspect_everos_stdio_and_streams(
        _resolve_server_url(request),
        agent_states=agent_states if isinstance(agent_states, dict) else None,
    )
    return JSONResponse(content=snapshot, headers={"Cache-Control": "no-store"})


@router.post("/api/everos/stdio-streams/probe")
async def probe_everos_stdio_streams_route(request: Request) -> Any:
    body = await _read_json_dict(request)
    ok, agent_id, command, args, timeout_ms, error = validate_mcp_stdio_probe_payload(body)
    if not ok or not agent_id:
        return JSONResponse(status_code=400, content={"success": False, "error": error or "Invalid request"})
    agent_states = getattr(request.app.state, "agent_states", None)
    out = probe_everos_stdio_streams(
        agent_id=agent_id,
        command=command,
        args=args,
        timeout_ms=timeout_ms,
        config_server_url=_resolve_server_url(request),
        agent_states=agent_states if isinstance(agent_states, dict) else None,
    )
    results = out["results"]
    return JSONResponse(
        content={
            "success": True,
            "anyReachable": any(bool(r.get("reachable")) for r in results),
            "results": results,
            **out["snapshot"],
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/everos/stdio-streams/heal")
async def heal_everos_stdio_streams_route(request: Request) -> Any:
    body = await _read_json_dict(request)
    raw_aid = body.get("agentId")
    aid = raw_aid.strip() if isinstance(raw_aid, str) and raw_aid.strip() else "all"
    if aid not in ("all", "hermes-agent", "zeroclaw", "openclaw", "picoclaw"):
        return JSONResponse(status_code=400, content={"success": False, "error": f'Unknown agentId "{aid}".'})
    agent_states = getattr(request.app.state, "agent_states", None)
    out = heal_everos_stdio_streams(
        agent_id=aid,
        dry_run=bool(body.get("dryRun")),
        config_server_url=_resolve_server_url(request),
        agent_states=agent_states if isinstance(agent_states, dict) else None,
    )
    return JSONResponse(content=out, headers={"Cache-Control": "no-store"})


@router.get("/api/everos/gateway-logs")
def get_everos_gateway_logs(
    request: Request,
    method: str = "",
    outcome: str = "",
    search: str = "",
    limit: int = 80,
) -> Dict[str, Any]:
    result = list_everos_gateway_logs(method=method, outcome=outcome, search=search, limit=limit)
    server_url = _resolve_server_url(request)
    resolved = resolve_everos_api_targets(server_url)
    return {
        "success": True,
        "logs": result["logs"],
        "totalCount": result["totalCount"],
        "serverUrl": server_url,
        "apiBase": resolved.get("apiBase", "") if resolved.get("valid") else "",
    }


@router.get("/api/everos/gateway-logs/stream")
async def stream_everos_gateway_logs(request: Request) -> StreamingResponse:
    server_url = _resolve_server_url(request)
    resolved = resolve_everos_api_targets(server_url)
    queue: asyncio.Queue[Dict[str, Any]] = asyncio.Queue(maxsize=100)
    loop = asyncio.get_running_loop()

    def _on_event(entry: Dict[str, Any]) -> None:
        try:
            loop.call_soon_threadsafe(queue.put_nowait, entry)
        except Exception:
            pass

    unsubscribe = subscribe_everos_gateway_logs(_on_event)

    async def _event_generator():
        try:
            snapshot = list_everos_gateway_logs(limit=80)
            init_payload = json.dumps({
                "success": True,
                "logs": snapshot["logs"],
                "totalCount": snapshot["totalCount"],
                "serverUrl": server_url,
                "apiBase": resolved.get("apiBase", "") if resolved.get("valid") else "",
            })
            yield f"event: gateway-snapshot\ndata: {init_payload}\n\n"
            while True:
                if await request.is_disconnected():
                    break
                try:
                    entry = await asyncio.wait_for(queue.get(), timeout=15.0)
                    ev_payload = json.dumps({
                        "entry": entry,
                        "totalCount": list_everos_gateway_logs(limit=1)["totalCount"],
                    })
                    yield f"event: gateway-event\ndata: {ev_payload}\n\n"
                except asyncio.TimeoutError:
                    yield f": heartbeat {int(time.time() * 1000)}\n\n"
        finally:
            unsubscribe()

    return StreamingResponse(
        _event_generator(),
        media_type="text/event-stream",
        headers={"Cache-Control": "no-cache, no-transform", "X-Accel-Buffering": "no"},
    )


@router.delete("/api/everos/gateway-logs")
def clear_everos_gateway_logs_route() -> Dict[str, Any]:
    cleared = clear_everos_gateway_logs()
    return {"success": True, "cleared": cleared}


def _filter_memories_local(items: List[Dict[str, Any]], bot: Optional[str], mem_type: Optional[str], search: Optional[str]) -> List[Dict[str, Any]]:
    result = list(items)
    if bot and bot != "all":
        result = [
            m for m in result
            if m.get("sourceBot") == bot or bot in (m.get("targetBots") or []) or "all" in (m.get("targetBots") or [])
        ]
    if mem_type and mem_type != "all":
        result = [m for m in result if m.get("type") == mem_type]
    if search:
        q = search.lower()
        result = [
            m for m in result
            if q in str(m.get("title", "")).lower()
            or q in str(m.get("content", "")).lower()
            or any(q in str(t).lower() for t in (m.get("tags") or []))
        ]
    return result


@router.get("/api/everos/memories")
async def list_everos_memories(
    request: Request,
    bot: Optional[str] = None,
    type: Optional[str] = None,
    search: Optional[str] = None,
) -> Dict[str, Any]:
    server_url = _resolve_server_url(request)
    alpha = float(_config_store.get("hybridMragAlpha", 0.6))
    remote = await fetch_remote_memories(server_url, bot or "", type or "", search or "", alpha)
    if remote is not None:
        filtered = _filter_memories_local(remote["memories"], bot, type, search)
        return {
            "memories": filtered,
            "count": len(filtered),
            "live": True,
            "source": "everos-daemon",
            "apiBase": remote["apiBase"],
            "remoteEndpoint": remote["remoteEndpoint"],
        }

    result = _filter_memories_local(_memories_store, bot, type, search)
    resolved = resolve_everos_api_targets(server_url)
    return {
        "memories": result,
        "count": len(result),
        "live": False,
        "source": "local-cache",
        "apiBase": resolved.get("apiBase", "") if resolved.get("valid") else "",
    }


@router.post("/api/everos/memories")
async def create_everos_memory(request: Request) -> Dict[str, Any]:
    body = await _read_json_dict(request)
    raw_title = body.get("title")
    title = raw_title.strip()[:240] if isinstance(raw_title, str) and raw_title.strip() else "Untitled Memory"
    content = body.get("content") if isinstance(body.get("content"), str) else ""
    raw_type = body.get("type")
    mem_type = raw_type.strip()[:48] if isinstance(raw_type, str) and raw_type.strip() else "fact"
    raw_source = body.get("sourceBot")
    source_bot = re.sub(r"[^a-zA-Z0-9_-]", "_", raw_source.strip())[:64] if isinstance(raw_source, str) and raw_source.strip() else "user"
    raw_targets = body.get("targetBots")
    target_bots = [t.strip() for t in raw_targets if isinstance(t, str) and t.strip()][:16] if isinstance(raw_targets, list) else ["all"]
    raw_tags = body.get("tags")
    tags = [t.strip() for t in raw_tags if isinstance(t, str) and t.strip()][:32] if isinstance(raw_tags, list) else ["custom"]
    slug = re.sub(r"[^a-z0-9]", "_", title.lower())[:64] or "item"

    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    remote_payload: Dict[str, Any] = {
        "app_id": "clawdock",
        "project_id": "default",
        "session_id": f"clawdock-ui-{source_bot}",
        "user_id": "default",
        **({"agent_id": source_bot} if source_bot != "user" else {}),
        "messages": [
            {
                "sender_id": source_bot,
                "sender_name": source_bot,
                "role": "user" if source_bot == "user" else "assistant",
                "content": f"# {title}\n\n{content}" if title else content,
                "timestamp": now_iso,
            }
        ],
        "metadata": {"title": title, "type": mem_type, "tags": tags, "targetBots": target_bots},
    }
    remote_res = await call_everos_v2_api(_resolve_server_url(request), "/memory/add", method="POST", body=remote_payload, timeout_sec=4.0)
    remote_id = None
    if remote_res["ok"] and isinstance(remote_res.get("data"), dict):
        rd = remote_res["data"]
        remote_id = rd.get("memory_id") or rd.get("id") or (rd.get("result") or {}).get("memory_id") or (rd.get("result") or {}).get("id")

    new_memory = {
        "id": str(remote_id) if remote_id else f"mem-{int(time.time() * 1000):x}",
        "title": title,
        "content": content,
        "type": mem_type,
        "sourceBot": source_bot,
        "targetBots": target_bots or ["all"],
        "tags": tags or ["custom"],
        "relevanceScore": 0.95,
        "bm25Score": 0.93,
        "vectorScore": 0.96,
        "filePath": f"memories/{source_bot}/{slug}.md",
        "createdAt": datetime.datetime.now(datetime.timezone.utc).strftime("%H:%M"),
        "lastAccessed": "Just now",
        "accessCount": 1,
    }
    _memories_store.insert(0, new_memory)
    _save_state()
    return {
        "success": True,
        "memory": new_memory,
        "live": remote_res["ok"],
        "source": "everos-daemon" if remote_res["ok"] else "local-cache",
        "remoteEndpoint": remote_res["url"],
        "remoteStatus": remote_res["status"],
        "remoteResult": remote_res["data"] if remote_res["ok"] else None,
        "upstreamError": None if remote_res["ok"] else remote_res["error"],
    }


@router.delete("/api/everos/memories/{memory_id}")
async def delete_everos_memory(memory_id: str, request: Request) -> Dict[str, Any]:
    global _memories_store
    server_url = _resolve_server_url(request)
    remote_res = await call_everos_v2_api(server_url, "/memory/delete_by_ids", method="POST", body={"ids": [memory_id], "memory_ids": [memory_id]}, timeout_sec=3.0)
    if not remote_res["ok"] and remote_res["status"] in (404, 405, 422):
        remote_res = await call_everos_v2_api(server_url, "/memory/delete", method="POST", body={"id": memory_id, "memory_id": memory_id}, timeout_sec=3.0)

    _memories_store = [m for m in _memories_store if m.get("id") != memory_id]
    _save_state()
    return {
        "success": True,
        "message": f"Deleted memory {memory_id} on EverOS daemon ({remote_res['url']})" if remote_res["ok"] else f"Removed memory {memory_id} from local cache",
        "live": remote_res["ok"],
        "source": "everos-daemon" if remote_res["ok"] else "local-cache",
        "remoteEndpoint": remote_res["url"],
        "upstreamError": None if remote_res["ok"] else remote_res["error"],
    }


@router.put("/api/everos/memories/{memory_id}")
async def update_everos_memory(memory_id: str, request: Request) -> Any:
    body = await _read_json_dict(request)
    target = next((m for m in _memories_store if m.get("id") == memory_id), None)
    if not target:
        return JSONResponse(status_code=404, content={"error": "Memory chunk not found."})
    if isinstance(body.get("title"), str) and body["title"].strip():
        target["title"] = body["title"].strip()[:140]
    if isinstance(body.get("content"), str):
        target["content"] = body["content"].strip()[:4000]
    if isinstance(body.get("type"), str) and body["type"].strip():
        target["type"] = body["type"].strip().lower()
    if isinstance(body.get("tags"), list):
        target["tags"] = [str(t).strip() for t in body["tags"] if isinstance(t, str) and t.strip()][:12]
    if body.get("relevanceScore") is not None:
        try:
            target["relevanceScore"] = round(max(0.05, min(1.0, float(body["relevanceScore"]))), 2)
        except (TypeError, ValueError):
            pass
    target["updatedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    _save_state()
    return {"success": True, "memory": target}


@router.post("/api/everos/search")
async def search_everos_mrag(request: Request) -> Dict[str, Any]:
    body = await _read_json_dict(request)
    query = body.get("query") if isinstance(body.get("query"), str) else ""
    try:
        alpha = max(0.0, min(1.0, float(body.get("alpha", 0.6))))
    except (TypeError, ValueError):
        alpha = 0.6
    bot_id = body.get("botId") if isinstance(body.get("botId"), str) else ""
    explicit_method = body.get("method").strip() if isinstance(body.get("method"), str) else ""
    retrieve_method = explicit_method or ("keyword" if alpha <= 0.1 else "vector" if alpha >= 0.9 else "hybrid")

    remote_body: Dict[str, Any] = {
        "query": query.strip() or "*",
        "method": retrieve_method,
        "retrieve_method": retrieve_method,
        "top_k": 10,
        "app_id": "clawdock",
    }
    if bot_id and bot_id != "all":
        if bot_id == "user":
            remote_body["user_id"] = "default"
        else:
            remote_body["agent_id"] = bot_id

    remote_res = await call_everos_v2_api(_resolve_server_url(request), "/memory/search", method="POST", body=remote_body, timeout_sec=4.0)
    if remote_res["ok"]:
        normalized = normalize_remote_memories(remote_res["data"], alpha)
        normalized.sort(key=lambda item: float(item.get("relevanceScore", 0.0)), reverse=True)
        return {
            "query": query,
            "alpha": alpha,
            "method": retrieve_method,
            "latencyMs": remote_res["latencyMs"],
            "engine": f"EverOS v2 Daemon ({retrieve_method})",
            "results": normalized[:10],
            "live": True,
            "source": "everos-daemon",
            "apiBase": remote_res["apiBase"],
            "remoteEndpoint": remote_res["url"],
            "status": "success",
        }

    q = query.lower()
    pool = list(_memories_store)
    if bot_id and bot_id != "all":
        pool = [
            m for m in pool
            if m.get("sourceBot") == bot_id or bot_id in (m.get("targetBots") or []) or "all" in (m.get("targetBots") or [])
        ]

    scored: List[Dict[str, Any]] = []
    for mem in pool:
        bm25 = 0.3
        vector = 0.4
        if q:
            if q in str(mem.get("title", "")).lower():
                bm25 += 0.5
                vector += 0.4
            if q in str(mem.get("content", "")).lower():
                bm25 += 0.4
                vector += 0.35
            if any(q in str(t).lower() for t in (mem.get("tags") or [])):
                bm25 += 0.45
                vector += 0.38
        else:
            bm25 = float(mem.get("bm25Score", 0.85))
            vector = float(mem.get("vectorScore", 0.9))
        bm25 = min(0.99, bm25)
        vector = min(0.99, vector)
        hybrid = (1.0 - alpha) * bm25 + alpha * vector
        scored.append({
            **mem,
            "bm25Score": round(bm25, 2),
            "vectorScore": round(vector, 2),
            "relevanceScore": round(hybrid, 2),
        })

    scored.sort(key=lambda item: float(item.get("relevanceScore", 0.0)), reverse=True)
    return {
        "query": query,
        "alpha": alpha,
        "method": retrieve_method,
        "latencyMs": remote_res["latencyMs"] or 165,
        "engine": "LanceDB v0.14 + SQLite BM25 (Local Fallback)",
        "results": scored[:5],
        "live": False,
        "source": "local-cache",
        "apiBase": remote_res["apiBase"],
        "upstreamError": remote_res["error"],
        "status": "success",
    }


@router.post("/api/everos/consolidate")
async def consolidate_everos_cases(request: Request) -> Dict[str, Any]:
    body = await _read_json_dict(request)
    strategy = body.get("strategy").strip() if isinstance(body.get("strategy"), str) and body.get("strategy").strip() else "reflect_episodes"
    force_flag = bool(body.get("force", True))
    server_url = _resolve_server_url(request)

    remote_res = await call_everos_v2_api(
        server_url,
        "/ome/trigger",
        method="POST",
        body={"name": strategy, "force": force_flag, "timeout": 10.0},
        timeout_sec=8.0,
    )
    if remote_res["ok"]:
        skills_res = await call_everos_v2_api(
            server_url,
            "/memory/get",
            method="POST",
            body={"memory_type": "agent_skill", "agent_id": "hermes-agent", "page": 1, "page_size": 20},
            timeout_sec=2.5,
        )
        remote_skills = normalize_remote_skills(skills_res["data"]) if skills_res["ok"] else []
        new_skill = remote_skills[0] if remote_skills else None
        rd = remote_res["data"] if isinstance(remote_res.get("data"), dict) else {}
        return {
            "success": True,
            "live": True,
            "source": "everos-daemon",
            "remoteEndpoint": remote_res["url"],
            "remoteResult": remote_res["data"],
            "message": "EverOS daemon Offline Memory Evolution (OME) consolidation completed.",
            "casesProcessed": int(rd.get("cases_processed") or rd.get("casesProcessed") or 0),
            "skillsGenerated": int(rd.get("skills_generated") or rd.get("skillsGenerated") or (1 if new_skill else 0)),
            **({"newSkill": new_skill} if new_skill else {}),
        }

    new_skill = {
        "id": f"skill-{int(time.time() * 1000):x}",
        "name": "Autonomous Multi-Channel Message Debounce & Sync",
        "description": "Learned trajectory pattern: batching inbound messages during peak load and synchronizing thread context across Hermes and OpenClaw.",
        "pattern": "Detect rapid bursts -> buffer in SQLite -> summarize key facts via EverOS -> emit consolidated intent to agent loop",
        "distilledFromCases": ["case-045", "case-047"],
        "confidence": 0.97,
        "timesApplied": 1,
        "sourceBot": "openclaw",
        "createdAt": datetime.datetime.now(datetime.timezone.utc).date().isoformat(),
        "executablePrompt": "When message frequency from a single user exceeds 4 msgs/5s, invoke EverOS trajectory debouncer.",
    }
    _skills_store.insert(0, new_skill)
    _save_state()
    return {
        "success": True,
        "live": False,
        "source": "local-cache",
        "upstreamError": remote_res["error"],
        "message": "EverOS daemon offline — executed local consolidation cache fallback.",
        "casesProcessed": 7,
        "skillsGenerated": 1,
        "newSkill": new_skill,
    }


@router.post("/api/everos/sync-bots")
async def toggle_everos_bot_sync(request: Request) -> Dict[str, Any]:
    body = await _read_json_dict(request)
    bot_id = body.get("botId")
    enabled = body.get("enabled")
    if isinstance(bot_id, str) and bot_id in _config_store["botSync"] and isinstance(enabled, bool):
        _config_store["botSync"][bot_id]["enabled"] = enabled
        _save_state()
    return {"success": True, "botSync": _config_store["botSync"]}


@router.get("/api/everos/skills")
async def list_everos_skills(request: Request) -> Dict[str, Any]:
    server_url = _resolve_server_url(request)
    first = await call_everos_v2_api(
        server_url,
        "/memory/get",
        method="POST",
        body={"memory_type": "agent_skill", "agent_id": "hermes-agent", "page": 1, "page_size": 50},
        timeout_sec=2.5,
    )
    if first["ok"]:
        rest = await asyncio.gather(*[
            call_everos_v2_api(
                server_url,
                "/memory/get",
                method="POST",
                body={"memory_type": "agent_skill", "agent_id": aid, "page": 1, "page_size": 50},
                timeout_sec=2.5,
            )
            for aid in ("zeroclaw", "openclaw", "picoclaw")
        ])
        merged: List[Dict[str, Any]] = []
        seen: set[str] = set()
        for r in [first, *rest]:
            if not r.get("ok"):
                continue
            for item in normalize_remote_skills(r.get("data")):
                if item["id"] not in seen:
                    seen.add(item["id"])
                    merged.append(item)
        return {
            "skills": merged,
            "count": len(merged),
            "live": True,
            "source": "everos-daemon",
            "apiBase": first["apiBase"],
        }
    return {
        "skills": _skills_store,
        "count": len(_skills_store),
        "live": False,
        "source": "local-cache",
        "apiBase": first["apiBase"],
        "upstreamError": first["error"],
    }


@router.get("/api/everos/tasks")
async def list_everos_tasks(request: Request, agentId: Optional[str] = None) -> Dict[str, Any]:
    remote_res = await call_everos_v2_api(_resolve_server_url(request), "/tasks", method="GET", timeout_sec=2.5)
    if remote_res["ok"]:
        remote_tasks = normalize_remote_tasks(remote_res["data"])
        if agentId and agentId != "all":
            remote_tasks = [t for t in remote_tasks if t.get("agentId") == agentId]
        return {
            "tasks": remote_tasks,
            "count": len(remote_tasks),
            "live": True,
            "source": "everos-daemon",
            "apiBase": remote_res["apiBase"],
        }

    tasks = list(_tasks_store)
    if agentId and agentId != "all":
        tasks = [t for t in tasks if t.get("agentId") == agentId]
    return {
        "tasks": tasks,
        "count": len(tasks),
        "live": False,
        "source": "local-cache",
        "apiBase": remote_res["apiBase"],
        "upstreamError": remote_res["error"],
    }


@router.get("/api/everos/relationships")
def list_everos_relationships(
    minWeight: Optional[float] = None,
    memoryId: Optional[str] = None,
    taskId: Optional[str] = None,
) -> Dict[str, Any]:
    rels = list(_relationships_store)
    if minWeight is not None:
        rels = [r for r in rels if float(r.get("weight", 0.0)) >= minWeight]
    if memoryId:
        rels = [r for r in rels if r.get("memoryId") == memoryId]
    if taskId:
        rels = [r for r in rels if r.get("taskId") == taskId]
    return {
        "relationships": rels,
        "count": len(rels),
        "tasks": _tasks_store,
        "memories": _memories_store,
    }


@router.post("/api/everos/relationships")
async def upsert_everos_relationship(request: Request) -> Any:
    body = await _read_json_dict(request)
    memory_id = body.get("memoryId").strip() if isinstance(body.get("memoryId"), str) else ""
    task_id = body.get("taskId").strip() if isinstance(body.get("taskId"), str) else ""
    if not memory_id or not task_id:
        return JSONResponse(status_code=400, content={"error": "memoryId and taskId are required"})
    try:
        weight = max(0.0, min(1.0, float(body.get("weight", 0.85))))
    except (TypeError, ValueError):
        weight = 0.85
    raw_reason = body.get("reason")
    reason = raw_reason.strip()[:500] if isinstance(raw_reason, str) and raw_reason.strip() else "Linked via contextual mRAG trace"

    for rel in _relationships_store:
        if rel.get("memoryId") == memory_id and rel.get("taskId") == task_id:
            rel["weight"] = weight
            rel["reason"] = reason
            rel["lastReinforced"] = "Just now"
            rel["accessFrequency"] = int(rel.get("accessFrequency", 0)) + 1
            _save_state()
            return {"success": True, "relationship": rel}

    new_rel = {
        "id": f"rel-{int(time.time() * 1000):x}",
        "memoryId": memory_id,
        "taskId": task_id,
        "weight": weight,
        "reason": reason,
        "accessFrequency": 1,
        "lastReinforced": "Just now",
    }
    _relationships_store.insert(0, new_rel)
    _save_state()
    return {"success": True, "relationship": new_rel}


@router.post("/api/everos/relationships/reinforce")
async def reinforce_everos_relationships(request: Request) -> Dict[str, Any]:
    body = await _read_json_dict(request)
    raw_ids = body.get("ids")
    target_ids = {str(item) for item in raw_ids if isinstance(item, str)} if isinstance(raw_ids, list) else None
    try:
        delta = max(-0.5, min(0.5, float(body.get("delta", 0.05))))
    except (TypeError, ValueError):
        delta = 0.05

    for rel in _relationships_store:
        if target_ids is None or rel.get("id") in target_ids:
            next_weight = max(0.01, min(0.99, round(float(rel.get("weight", 0.5)) + delta, 2)))
            rel["weight"] = next_weight
            rel["accessFrequency"] = int(rel.get("accessFrequency", 0)) + 1
            rel["lastReinforced"] = "Just now"
    _save_state()
    return {"success": True, "relationships": _relationships_store}


@router.delete("/api/everos/relationships/{rel_id}")
async def delete_everos_relationship(rel_id: str) -> Any:
    global _relationships_store
    before = len(_relationships_store)
    _relationships_store = [r for r in _relationships_store if r.get("id") != rel_id]
    if len(_relationships_store) == before:
        return JSONResponse(status_code=404, content={"error": "Relationship not found."})
    _save_state()
    return {"success": True, "relationships": _relationships_store}


@router.post("/api/everos/snapshot")
async def create_everos_snapshot(request: Request) -> Any:
    body = await _read_json_dict(request)
    memories = body.get("memories")
    if not isinstance(memories, list):
        return JSONResponse(status_code=400, content={"error": "memories array is required"})

    try:
        root = _storage_root()
        snapshot_dir = _resolve_inside_root(root, "snapshots")
        snapshot_dir.mkdir(parents=True, exist_ok=True)
        now = datetime.datetime.now(datetime.timezone.utc)
        timestamp = now.isoformat().replace(":", "-").replace(".", "-")
        filename = f"snapshot-{timestamp}.md"
        filepath = _resolve_inside_root(snapshot_dir, filename)

        lines = [f"# EverOS Episodic Memory Snapshot\n*Taken at: {now.isoformat()}*\n\n"]
        for raw_mem in memories[:_MAX_SNAPSHOT_MEMORIES]:
            mem = raw_mem if isinstance(raw_mem, dict) else {}
            mem_type = str(mem.get("type") or "fact").strip().upper() or "FACT"
            mem_title = str(mem.get("title") or "Untitled Memory").strip() or "Untitled Memory"
            mem_id = str(mem.get("id") or "unknown")
            raw_tags = mem.get("tags")
            mem_tags = ", ".join(str(t) for t in raw_tags) if isinstance(raw_tags, list) else ""
            mem_created = str(mem.get("createdAt") or "")
            mem_content = str(mem.get("content") or "")
            lines.append(f"## [{mem_type}] {mem_title}\n")
            lines.append(f"- **ID:** {mem_id}\n")
            lines.append(f"- **Tags:** {mem_tags}\n")
            lines.append(f"- **Created At:** {mem_created}\n\n")
            lines.append(f"{mem_content}\n\n---\n\n")

        filepath.write_text("".join(lines), encoding="utf-8")
        return {"success": True, "filepath": str(filepath), "message": f"Snapshot saved to {filename}"}
    except Exception as exc:
        return JSONResponse(status_code=500, content={"error": "Failed to create snapshot", "details": str(exc)})


async def _sync_everos_vector_memory(server_url: str) -> Any:
    try:
        storage_dir = _storage_root()
        vector_db_dir = _resolve_inside_root(storage_dir, "lancedb")
        sqlite_db_path = _resolve_inside_root(storage_dir, "bm25_index.sqlite")
        vector_db_dir.mkdir(parents=True, exist_ok=True)

        remote_sync = await call_everos_v2_api(server_url, "/cascade/quiesce", method="POST", body={"flush": True}, timeout_sec=3.0)
        if not remote_sync["ok"] and remote_sync["status"] in (404, 405):
            remote_sync = await call_everos_v2_api(
                server_url,
                "/ome/trigger",
                method="POST",
                body={"name": "reflect_episodes", "force": True, "timeout": 8.0},
                timeout_sec=4.0,
            )

        now = datetime.datetime.now(datetime.timezone.utc)
        timestamp = now.isoformat()
        time_formatted = now.strftime("%H:%M:%S")
        memories_count = len(_memories_store)
        vectors_count = memories_count * 6 + 148
        skills_count = len(_skills_store)

        sync_state = {
            "lastSyncTimestamp": timestamp,
            "lastSyncTimeFormatted": time_formatted,
            "status": "consolidated" if remote_sync["ok"] else "local_fallback",
            "containerHostBridge": "everos-v2-daemon" if remote_sync["ok"] else "local-cache",
            "remoteEndpoint": remote_sync["url"],
            "remoteStatus": remote_sync["status"],
            "vectorDb": {
                "engine": "LanceDB v0.14",
                "path": str(vector_db_dir),
                "vectorEmbeddings": vectors_count,
                "indexedDocuments": memories_count,
            },
            "keywordDb": {
                "engine": "SQLite BM25",
                "path": str(sqlite_db_path),
            },
            "skillsConsolidated": skills_count,
            "agentsSynced": ["hermes-agent", "zeroclaw", "openclaw", "picoclaw"],
        }

        sync_log_path = _resolve_inside_root(storage_dir, "sync_state.json")
        sync_log_path.write_text(json.dumps(sync_state, indent=2), encoding="utf-8")
        return {
            "success": True,
            "live": remote_sync["ok"],
            "source": "everos-daemon" if remote_sync["ok"] else "local-cache",
            "remoteEndpoint": remote_sync["url"],
            "remoteStatus": remote_sync["status"],
            "upstreamError": None if remote_sync["ok"] else remote_sync["error"],
            "message": (
                f"Synced with live EverOS daemon at {remote_sync['url']} ({vectors_count} LanceDB vectors)."
                if remote_sync["ok"]
                else f"EverOS daemon offline ({remote_sync['error'] or 'unreachable'}); saved local persistence state instead."
            ),
            "timestamp": time_formatted,
            "syncState": sync_state,
        }
    except Exception as exc:
        return JSONResponse(status_code=500, content={"error": "Failed to sync vector memory", "details": str(exc)})


@router.post("/api/everos/sync-memory")
async def sync_everos_memory(request: Request) -> Any:
    return await _sync_everos_vector_memory(_resolve_server_url(request))


@router.post("/api/everos/sync")
async def sync_everos(request: Request) -> Any:
    return await _sync_everos_vector_memory(_resolve_server_url(request))
