"""EverOS / vector memory discovery, normalization, and probe helpers."""

from __future__ import annotations

import errno
import os
import socket
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlsplit

import httpx
import yaml

import env_files


def _m():
    import main

    return main


def _get_agent_env_file_ids_py(agent_id: str):
    return _m()._get_agent_env_file_ids_py(agent_id)


def _upsert_agent_env_vars_py(agent_id: str, updates: Dict[str, str], **kwargs: Any):
    return _m()._upsert_agent_env_vars_py(agent_id, updates, **kwargs)


def read_persistence_all() -> Dict[str, Any]:
    return _m().read_persistence_all()


def merge_persistence_safely(*args: Any, **kwargs: Any):
    return _m().merge_persistence_safely(*args, **kwargs)


def write_persistence_all(*args: Any, **kwargs: Any):
    return _m().write_persistence_all(*args, **kwargs)


class _MainLoggerProxy:
    def __getattr__(self, name: str):
        return getattr(_m().logger, name)


logger = _MainLoggerProxy()

_EVEROS_AGENT_IDS = ("hermes-agent", "zeroclaw", "openclaw", "picoclaw")
_EVEROS_USER_ID_BY_AGENT: Dict[str, str] = {
    "hermes-agent": "hermes",
    "hermes": "hermes",
    "zeroclaw": "zeroclaw",
    "openclaw": "openclaw",
    "picoclaw": "picoclaw",
}
_DEFAULT_EVEROS_PORT = 8888
_DEFAULT_EVEROS_STORAGE_ROOT = "/data/everos"
_LEGACY_EVEROS_URLS = {"http://everos:8080", "http://everos:8080/"}


def _resolve_everos_user_id_py(agent_id: str) -> str:
    normalized = str(agent_id or "").strip().lower()
    if normalized in _EVEROS_USER_ID_BY_AGENT:
        return _EVEROS_USER_ID_BY_AGENT[normalized]
    return normalized.removesuffix("-agent") or "hermes"


def _resolve_default_everos_url_py() -> str:
    for env_key in ("EVEROS_BASE_URL", "EVEROS_URL", "EVEROS_ENDPOINT"):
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

    everos_user_id = _resolve_everos_user_id_py(agent_id)
    upserts: List[Dict[str, Any]] = [
        {"key": "MEMORY_BACKEND", "value": backend, "enabled": True, "onlyIfMissing": only_if_missing},
    ]
    if sync_everos:
        upserts.extend([
            {"key": "EVEROS_URL", "value": resolved_url, "enabled": True, "onlyIfMissing": only_if_missing},
            {"key": "EVEROS_ENDPOINT", "value": resolved_url, "enabled": True, "onlyIfMissing": only_if_missing},
            {"key": "EVEROS_BASE_URL", "value": resolved_url, "enabled": True, "onlyIfMissing": only_if_missing},
            {"key": "EVEROS_USER_ID", "value": everos_user_id, "enabled": True, "onlyIfMissing": only_if_missing},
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
            has_legacy_or_blank: Dict[str, bool] = {
                "EVEROS_URL": False,
                "EVEROS_ENDPOINT": False,
                "EVEROS_BASE_URL": False,
                "EVEROS_USER_ID": False,
            }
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
