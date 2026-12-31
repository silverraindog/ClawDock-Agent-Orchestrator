"""EverOS v2 HTTP client, SSRF-safe base URL resolution, and payload normalizers."""

from __future__ import annotations

import asyncio
import datetime
import ipaddress
import json
import re
import time
import uuid
from typing import Any, Callable, Dict, List, Optional, Tuple
from urllib.parse import urlsplit

try:
    import httpx
except ModuleNotFoundError:  # pragma: no cover - host Python test environment fallback
    httpx = None  # type: ignore[assignment]

import urllib.error
import urllib.request

_BLOCKED_METADATA_HOSTS = {
    "169.254.169.254",
    "metadata.google.internal",
    "metadata.goog",
}


def _is_link_local_or_metadata(hostname: str) -> bool:
    lower = (hostname or "").strip().lower().strip("[]")
    if not lower:
        return True
    if lower in _BLOCKED_METADATA_HOSTS or lower.startswith("169.254.") or lower.startswith("fe80:"):
        return True
    try:
        ip = ipaddress.ip_address(lower)
        return ip.is_link_local
    except ValueError:
        return False


def resolve_everos_api_targets(raw_url: Any) -> Dict[str, Any]:
    text = str(raw_url or "").strip() if isinstance(raw_url, str) else ""
    if not text:
        return {"valid": False, "error": "EverOS serverUrl cannot be empty."}
    try:
        parsed = urlsplit(text)
    except Exception:
        return {"valid": False, "error": "EverOS serverUrl must be a valid http:// or https:// URL."}

    scheme = parsed.scheme.lower()
    if scheme not in ("http", "https"):
        return {"valid": False, "error": f"Unsupported EverOS URL scheme: {parsed.scheme}"}
    if parsed.username or parsed.password:
        return {"valid": False, "error": "Embedded credentials in EverOS serverUrl are not allowed."}
    hostname = parsed.hostname or ""
    if not hostname or _is_link_local_or_metadata(hostname):
        return {"valid": False, "error": "Blocked or metadata host in EverOS serverUrl."}

    origin = f"{scheme}://{parsed.netloc}"
    trimmed_path = (parsed.path or "").rstrip("/")
    base_url = f"{origin}{trimmed_path}"

    has_version_suffix = False
    root_path = trimmed_path
    for suffix in ("/api/v2", "/api/v1", "/API/V2", "/API/V1"):
        if trimmed_path.endswith(suffix):
            has_version_suffix = True
            root_path = trimmed_path[: -len(suffix)]
            break

    root_url = f"{origin}{root_path}"
    api_base = base_url if has_version_suffix else f"{base_url}/api/v2"

    health_candidates: List[str] = []
    for candidate in (f"{root_url}/health", f"{api_base}/health", f"{origin}/health"):
        if candidate not in health_candidates:
            health_candidates.append(candidate)

    return {
        "valid": True,
        "baseUrl": base_url,
        "origin": origin,
        "apiBase": api_base,
        "healthCandidates": health_candidates,
    }


def _call_everos_http_urllib(
    url: str,
    method: str,
    body: Optional[Any],
    timeout_sec: float,
) -> Tuple[int, Any]:
    headers = {"Accept": "application/json"}
    data_bytes = None
    if body is not None:
        headers["Content-Type"] = "application/json"
        data_bytes = json.dumps(body).encode("utf-8")
    req = urllib.request.Request(url, data=data_bytes, headers=headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=timeout_sec) as resp:
            status = getattr(resp, "status", 200)
            raw = resp.read().decode("utf-8", errors="replace")
            try:
                return status, json.loads(raw) if raw else None
            except Exception:
                return status, raw
    except urllib.error.HTTPError as err:
        raw = err.read().decode("utf-8", errors="replace")
        try:
            return err.code, json.loads(raw) if raw else None
        except Exception:
            return err.code, raw


_MAX_GATEWAY_LOG_ENTRIES = 120
_gateway_logs_buffer: List[Dict[str, Any]] = []
_gateway_log_listeners: set[Callable[[Dict[str, Any]], None]] = set()

_SENSITIVE_KEY_RE = re.compile(
    r"(token|secret|apikey|api_key|password|passphrase|routing_key|vaultSecret|authorization|proxy-authorization|auth_token|private_key|cookie|set-cookie)",
    re.IGNORECASE,
)
_SECRET_VALUE_PATTERNS = [
    (re.compile(r"\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}", re.IGNORECASE), r"\1[REDACTED]"),
    (re.compile(r"\b(sk-(?:ant-|or-|proj-)?)[A-Za-z0-9_-]{12,}"), r"\1[REDACTED]"),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{20,}"), "[REDACTED]"),
    (re.compile(r"\b(gh[pousr]_)[A-Za-z0-9_]{16,}"), r"\1[REDACTED]"),
    (re.compile(r"\b(xox[baprs]-)[A-Za-z0-9-]{12,}"), r"\1[REDACTED]"),
    (re.compile(r"([?&](?:key|api_key|apikey|token|access_token|secret)=)[^&\s]+", re.IGNORECASE), r"\1[REDACTED]"),
]


def _redact_text(text: str) -> str:
    out = text
    for pattern, repl in _SECRET_VALUE_PATTERNS:
        out = pattern.sub(repl, out)
    return out


def _sanitize_gateway_payload(value: Any, depth: int = 0) -> Any:
    if value is None:
        return None
    if isinstance(value, str):
        redacted = _redact_text(value)
        return f"{redacted[:2000]}… ({len(redacted)} chars)" if len(redacted) > 2000 else redacted
    if isinstance(value, (bool, int, float)):
        return value
    if depth >= 5:
        return "[Truncated nested object]"
    if isinstance(value, list):
        sliced = [_sanitize_gateway_payload(item, depth + 1) for item in value[:20]]
        if len(value) > 20:
            sliced.append(f"… (+{len(value) - 20} more items)")
        return sliced
    if isinstance(value, dict):
        out: Dict[str, Any] = {}
        items = list(value.items())
        for key, val in items[:30]:
            k_str = str(key)
            if _SENSITIVE_KEY_RE.search(k_str):
                out[k_str] = "[REDACTED]"
            else:
                out[k_str] = _sanitize_gateway_payload(val, depth + 1)
        if len(items) > 30:
            out["_truncatedKeys"] = len(items) - 30
        return out
    return _redact_text(str(value))[:500]


def _infer_operation_name(method: str, pathname: str, explicit: Optional[str] = None) -> str:
    if explicit:
        return explicit
    if pathname.endswith("/health"):
        return "health_probe"
    if pathname.endswith("/memory/get"):
        return "memory_get"
    if pathname.endswith("/memory/add"):
        return "memory_add"
    if pathname.endswith("/memory/search"):
        return "memory_search"
    if pathname.endswith("/memory/delete_by_ids") or pathname.endswith("/memory/delete"):
        return "memory_delete"
    if pathname.endswith("/ome/trigger"):
        return "ome_trigger"
    if pathname.endswith("/cascade/quiesce"):
        return "cascade_quiesce"
    if pathname.endswith("/tasks"):
        return "tasks_list"
    cleaned = re.sub(r"[^a-zA-Z0-9]+", "_", pathname.strip("/")) or "root"
    return f"{method.lower()}_{cleaned}"


def record_everos_gateway_event(entry: Dict[str, Any]) -> Dict[str, Any]:
    sanitized = {
        **entry,
        "id": f"evg_{uuid.uuid4().hex[:12]}",
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "targetUrl": _redact_text(str(entry.get("targetUrl") or "")),
        "requestPayload": _sanitize_gateway_payload(entry.get("requestPayload")),
        "responsePayload": _sanitize_gateway_payload(entry.get("responsePayload")),
        "error": _redact_text(str(entry["error"]))[:240] if entry.get("error") else None,
    }
    _gateway_logs_buffer.insert(0, sanitized)
    if len(_gateway_logs_buffer) > _MAX_GATEWAY_LOG_ENTRIES:
        del _gateway_logs_buffer[_MAX_GATEWAY_LOG_ENTRIES:]
    for listener in list(_gateway_log_listeners):
        try:
            listener(sanitized)
        except Exception:
            pass
    return sanitized


def list_everos_gateway_logs(
    method: str = "",
    outcome: str = "",
    search: str = "",
    limit: int = 80,
) -> Dict[str, Any]:
    items = list(_gateway_logs_buffer)
    m_filter = method.strip().upper()
    if m_filter and m_filter != "ALL":
        items = [item for item in items if item.get("method") == m_filter]
    o_filter = outcome.strip().lower()
    if o_filter in ("ok", "success"):
        items = [item for item in items if item.get("ok")]
    elif o_filter in ("error", "errors"):
        items = [item for item in items if not item.get("ok")]
    s_filter = search.strip().lower()
    if s_filter:
        filtered: List[Dict[str, Any]] = []
        for item in items:
            hay = " ".join([
                str(item.get("endpointPath") or ""),
                str(item.get("operation") or ""),
                str(item.get("error") or ""),
                json.dumps(item.get("requestPayload"), default=str),
                json.dumps(item.get("responsePayload"), default=str),
            ]).lower()
            if s_filter in hay:
                filtered.append(item)
        items = filtered
    bounded_limit = max(1, min(_MAX_GATEWAY_LOG_ENTRIES, int(limit or 80)))
    return {
        "logs": items[:bounded_limit],
        "totalCount": len(_gateway_logs_buffer),
    }


def clear_everos_gateway_logs() -> int:
    count = len(_gateway_logs_buffer)
    _gateway_logs_buffer.clear()
    return count


def subscribe_everos_gateway_logs(listener: Callable[[Dict[str, Any]], None]) -> Callable[[], None]:
    _gateway_log_listeners.add(listener)

    def _unsub() -> None:
        _gateway_log_listeners.discard(listener)

    return _unsub


def get_everos_gateway_stream_subscriber_count() -> int:
    return len(_gateway_log_listeners)


async def call_everos_http(
    url: str,
    method: str = "GET",
    body: Optional[Any] = None,
    timeout_sec: float = 4.0,
    operation: Optional[str] = None,
    skip_gateway_log: bool = False,
    extra_headers: Optional[Dict[str, str]] = None,
) -> Dict[str, Any]:
    started = time.monotonic()
    headers: Dict[str, str] = {**(extra_headers or {}), "Accept": "application/json"}
    try:
        endpoint_path = urlsplit(url).path or "/"
    except Exception:
        endpoint_path = url
    op_name = _infer_operation_name(method, endpoint_path, operation)
    try:
        if httpx is not None:
            async with httpx.AsyncClient(timeout=timeout_sec, follow_redirects=False) as client:
                if body is not None:
                    headers["Content-Type"] = "application/json"
                    res = await client.request(method, url, json=body, headers=headers)
                else:
                    res = await client.request(method, url, headers=headers)
            status_code = res.status_code
            parsed_data: Any = None
            if res.content:
                try:
                    parsed_data = res.json()
                except Exception:
                    parsed_data = res.text
        else:
            status_code, parsed_data = await asyncio.to_thread(
                _call_everos_http_urllib, url, method, body, timeout_sec
            )
        latency_ms = max(1, int(round((time.monotonic() - started) * 1000)))
        if not (200 <= status_code < 300):
            detail = None
            if isinstance(parsed_data, dict):
                detail = parsed_data.get("detail") or parsed_data.get("error") or parsed_data.get("message")
            elif isinstance(parsed_data, str) and parsed_data.strip():
                detail = parsed_data.strip()[:160]
            err_msg = str(detail or f"HTTP {status_code}")
            if not skip_gateway_log:
                record_everos_gateway_event({
                    "method": method,
                    "endpointPath": endpoint_path,
                    "targetUrl": url,
                    "operation": op_name,
                    "ok": False,
                    "status": status_code,
                    "latencyMs": latency_ms,
                    "requestPayload": body,
                    "responsePayload": parsed_data,
                    "error": err_msg,
                })
            return {
                "ok": False,
                "status": status_code,
                "url": url,
                "latencyMs": latency_ms,
                "data": parsed_data,
                "error": err_msg,
            }
        if not skip_gateway_log:
            record_everos_gateway_event({
                "method": method,
                "endpointPath": endpoint_path,
                "targetUrl": url,
                "operation": op_name,
                "ok": True,
                "status": status_code,
                "latencyMs": latency_ms,
                "requestPayload": body,
                "responsePayload": parsed_data,
                "error": None,
            })
        return {
            "ok": True,
            "status": status_code,
            "url": url,
            "latencyMs": latency_ms,
            "data": parsed_data,
            "error": None,
        }
    except Exception as exc:
        latency_ms = max(1, int(round((time.monotonic() - started) * 1000)))
        detail = str(exc).strip()[:180] or f"Failed to connect to {url}"
        if not skip_gateway_log:
            record_everos_gateway_event({
                "method": method,
                "endpointPath": endpoint_path,
                "targetUrl": url,
                "operation": op_name,
                "ok": False,
                "status": None,
                "latencyMs": latency_ms,
                "requestPayload": body,
                "responsePayload": None,
                "error": detail,
            })
        return {
            "ok": False,
            "status": None,
            "url": url,
            "latencyMs": latency_ms,
            "data": None,
            "error": detail,
        }


async def probe_everos_daemon_health(server_url: str, timeout_sec: float = 2.0) -> Dict[str, Any]:
    targets = resolve_everos_api_targets(server_url)
    if not targets.get("valid"):
        return {
            "reachable": False,
            "httpStatus": None,
            "probedUrl": str(server_url or ""),
            "apiBase": "",
            "latencyMs": None,
            "payload": None,
            "error": targets.get("error"),
        }

    last_res: Optional[Dict[str, Any]] = None
    for candidate in targets["healthCandidates"]:
        res = await call_everos_http(candidate, method="GET", timeout_sec=timeout_sec)
        if res["ok"]:
            return {
                "reachable": True,
                "httpStatus": res["status"],
                "probedUrl": candidate,
                "apiBase": targets["apiBase"],
                "latencyMs": res["latencyMs"],
                "payload": res["data"],
                "error": None,
            }
        last_res = res
        if res["status"] is None:
            lower = str(res.get("error") or "").lower()
            if any(tok in lower for tok in ("refused", "name or service", "nodename", "getaddrinfo", "connect")):
                break

    return {
        "reachable": False,
        "httpStatus": last_res.get("status") if last_res else None,
        "probedUrl": last_res.get("url") if last_res else (targets["healthCandidates"][0] if targets["healthCandidates"] else targets["baseUrl"]),
        "apiBase": targets["apiBase"],
        "latencyMs": last_res.get("latencyMs") if last_res else None,
        "payload": last_res.get("data") if last_res else None,
        "error": (last_res.get("error") if last_res else None) or f"No response from {targets['baseUrl']}",
    }


async def call_everos_v2_api(
    server_url: str,
    endpoint_path: str,
    method: str = "GET",
    body: Optional[Any] = None,
    timeout_sec: float = 4.0,
    operation: Optional[str] = None,
    skip_gateway_log: bool = False,
) -> Dict[str, Any]:
    targets = resolve_everos_api_targets(server_url)
    if not targets.get("valid"):
        return {
            "ok": False,
            "status": None,
            "url": str(server_url or ""),
            "apiBase": "",
            "latencyMs": 0,
            "data": None,
            "error": targets.get("error"),
        }
    suffix = endpoint_path if endpoint_path.startswith("/") else f"/{endpoint_path}"
    full_url = f"{targets['apiBase']}{suffix}"
    res = await call_everos_http(
        full_url,
        method=method,
        body=body,
        timeout_sec=timeout_sec,
        operation=operation,
        skip_gateway_log=skip_gateway_log,
    )
    return {**res, "apiBase": targets["apiBase"]}


async def verify_everos_endpoints(server_url: str, timeout_sec: float = 2.5) -> Dict[str, Any]:
    checked_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    targets = resolve_everos_api_targets(server_url)
    if not targets.get("valid"):
        return {
            "success": False,
            "overallStatus": "offline",
            "reachable": False,
            "serverUrl": str(server_url or ""),
            "apiBase": "",
            "checkedAt": checked_at,
            "reachableCount": 0,
            "totalEndpoints": 0,
            "avgLatencyMs": None,
            "maxLatencyMs": None,
            "error": targets.get("error"),
            "endpoints": [],
        }

    health_url = (targets.get("healthCandidates") or [f"{targets['origin']}/health"])[0]
    health_path = urlsplit(health_url).path or "/health"
    api_prefix = urlsplit(targets["apiBase"]).path.rstrip("/") or "/api/v2"

    specs: List[Dict[str, Any]] = [
        {
            "id": "health",
            "label": "Daemon Health Check",
            "method": "GET",
            "path": health_path,
            "url": health_url,
            "operation": "verify_health",
            "body": None,
        },
        {
            "id": "tasks",
            "label": "OME Task Queue",
            "method": "GET",
            "path": f"{api_prefix}/tasks",
            "url": f"{targets['apiBase']}/tasks",
            "operation": "verify_tasks",
            "body": None,
        },
        {
            "id": "memory_episode",
            "label": "Episode Track Read",
            "method": "POST",
            "path": f"{api_prefix}/memory/get",
            "url": f"{targets['apiBase']}/memory/get",
            "operation": "verify_memory_episode",
            "body": {
                "memory_type": "episode",
                "user_id": "default",
                "app_id": "clawdock",
                "project_id": "default",
                "page": 1,
                "page_size": 1,
            },
        },
        {
            "id": "memory_skill",
            "label": "Skill Track Read",
            "method": "POST",
            "path": f"{api_prefix}/memory/get",
            "url": f"{targets['apiBase']}/memory/get",
            "operation": "verify_memory_skill",
            "body": {
                "memory_type": "agent_skill",
                "agent_id": "hermes-agent",
                "app_id": "clawdock",
                "project_id": "default",
                "page": 1,
                "page_size": 1,
            },
        },
        {
            "id": "memory_search",
            "label": "Hybrid mRAG Search",
            "method": "POST",
            "path": f"{api_prefix}/memory/search",
            "url": f"{targets['apiBase']}/memory/search",
            "operation": "verify_memory_search",
            "body": {
                "query": "healthcheck",
                "method": "hybrid",
                "retrieve_method": "hybrid",
                "top_k": 1,
                "app_id": "clawdock",
            },
        },
    ]

    async def _run_spec(spec: Dict[str, Any]) -> Dict[str, Any]:
        res = await call_everos_http(
            spec["url"],
            method=spec["method"],
            body=spec["body"],
            timeout_sec=timeout_sec,
            operation=spec["operation"],
        )
        return {
            "id": spec["id"],
            "label": spec["label"],
            "method": spec["method"],
            "path": spec["path"],
            "url": spec["url"],
            "ok": res["ok"],
            "status": res["status"],
            "latencyMs": res["latencyMs"],
            "error": res["error"],
            "responsePreview": _sanitize_gateway_payload(res.get("data")),
        }

    endpoints = list(await asyncio.gather(*[_run_spec(spec) for spec in specs]))
    reachable_count = sum(1 for ep in endpoints if ep["ok"])
    ok_latencies = [ep["latencyMs"] for ep in endpoints if ep["ok"] and isinstance(ep.get("latencyMs"), int)]
    all_latencies = [ep["latencyMs"] for ep in endpoints if isinstance(ep.get("latencyMs"), int)]
    metric_pool = ok_latencies or all_latencies
    avg_latency = round(sum(metric_pool) / len(metric_pool)) if metric_pool else None
    max_latency = max(metric_pool) if metric_pool else None
    overall_status = (
        "healthy" if reachable_count == len(endpoints)
        else "degraded" if reachable_count > 0
        else "offline"
    )
    first_error = next((ep["error"] for ep in endpoints if ep.get("error")), None)
    return {
        "success": True,
        "overallStatus": overall_status,
        "reachable": reachable_count > 0,
        "serverUrl": targets["baseUrl"],
        "apiBase": targets["apiBase"],
        "checkedAt": checked_at,
        "reachableCount": reachable_count,
        "totalEndpoints": len(endpoints),
        "avgLatencyMs": avg_latency,
        "maxLatencyMs": max_latency,
        "error": (first_error or "EverOS daemon unreachable") if reachable_count == 0 else None,
        "endpoints": endpoints,
    }


def _map_remote_memory_type(raw_type: Any) -> str:
    val = str(raw_type or "").lower().strip()
    if val in ("preference", "profile"):
        return "preference"
    if val in ("case", "agent_case", "trajectory"):
        return "case"
    if val in ("skill", "agent_skill"):
        return "skill"
    if val in ("code_snippet", "snippet", "code"):
        return "code_snippet"
    return "fact"


def _map_source_bot(raw: Dict[str, Any]) -> str:
    cand = str(raw.get("sourceBot") or raw.get("source_bot") or raw.get("agent_id") or raw.get("sender_id") or "").lower().strip()
    if cand in ("hermes-agent", "hermes"):
        return "hermes-agent"
    if cand == "zeroclaw":
        return "zeroclaw"
    if cand == "openclaw":
        return "openclaw"
    if cand == "picoclaw":
        return "picoclaw"
    return "user"


def _extract_raw_arrays(data: Any) -> List[Tuple[str, Dict[str, Any]]]:
    out: List[Tuple[str, Dict[str, Any]]] = []
    if not isinstance(data, dict):
        return out
    containers: List[Dict[str, Any]] = [data]
    for subkey in ("result", "data"):
        sub = data.get(subkey)
        if isinstance(sub, dict):
            containers.append(sub)
    track_keys = (
        ("memories", "fact"),
        ("results", "fact"),
        ("items", "fact"),
        ("episodes", "fact"),
        ("profiles", "preference"),
        ("agent_cases", "case"),
        ("cases", "case"),
        ("agent_skills", "skill"),
        ("skills", "skill"),
        ("facts", "fact"),
    )
    for container in containers:
        for key, track_type in track_keys:
            lst = container.get(key)
            if isinstance(lst, list):
                for item in lst:
                    if isinstance(item, dict):
                        out.append((track_type, item))
    return out


def _safe_float(val: Any, default: float) -> float:
    try:
        if isinstance(val, bool) or val is None:
            return default
        num = float(val)
        return num
    except (TypeError, ValueError):
        return default


def normalize_remote_memories(data: Any, fallback_alpha: float = 0.6) -> List[Dict[str, Any]]:
    entries = _extract_raw_arrays(data)
    seen: set[str] = set()
    normalized: List[Dict[str, Any]] = []

    for idx, (track_type, item) in enumerate(entries):
        item_id = str(item.get("id") or item.get("memory_id") or item.get("episode_id") or item.get("event_id") or f"everos-{idx + 1}").strip()
        if not item_id or item_id in seen:
            continue
        seen.add(item_id)

        content = str(
            item.get("content")
            or item.get("episode")
            or item.get("narrative")
            or item.get("summary")
            or item.get("fact")
            or item.get("atomic_fact")
            or item.get("description")
            or item.get("text")
            or ""
        ).strip()
        raw_title = str(item.get("title") or item.get("subject") or item.get("name") or item.get("headline") or "").strip()
        first_line = content.split("\n")[0].lstrip("#").strip() if content else ""
        title = (raw_title or first_line or f"EverOS Memory {item_id}")[:180]

        source_bot = _map_source_bot(item)
        mem_type = _map_remote_memory_type(item.get("type") or item.get("memory_type") or track_type)
        raw_tags = item.get("tags") if isinstance(item.get("tags"), list) else item.get("keywords")
        tags = [str(t).strip() for t in raw_tags if str(t).strip()] if isinstance(raw_tags, list) else [mem_type]

        raw_score = item.get("relevanceScore", item.get("relevance_score", item.get("score")))
        bm25 = max(0.0, min(1.0, _safe_float(item.get("bm25Score", item.get("bm25_score", item.get("keyword_score"))), _safe_float(raw_score, 0.85))))
        vector = max(0.0, min(1.0, _safe_float(item.get("vectorScore", item.get("vector_score", item.get("semantic_score"))), _safe_float(raw_score, 0.85))))
        score = max(0.0, min(1.0, _safe_float(raw_score, (1.0 - fallback_alpha) * bm25 + fallback_alpha * vector)))

        raw_targets = item.get("targetBots") if isinstance(item.get("targetBots"), list) else item.get("target_bots")
        target_bots = [str(t) for t in raw_targets] if isinstance(raw_targets, list) and raw_targets else ["all"]

        raw_acc = item.get("accessCount", item.get("access_count", 1))
        try:
            access_count = int(raw_acc)
        except (TypeError, ValueError):
            access_count = 1

        normalized.append({
            "id": item_id,
            "title": title,
            "content": content or title,
            "type": mem_type,
            "sourceBot": source_bot,
            "targetBots": target_bots,
            "tags": tags or [mem_type],
            "relevanceScore": round(score, 2),
            "bm25Score": round(bm25, 2),
            "vectorScore": round(vector, 2),
            "filePath": str(item.get("filePath") or item.get("file_path") or item.get("path") or f"memories/{source_bot}/{item_id}.md"),
            "createdAt": str(item.get("createdAt") or item.get("created_at") or item.get("timestamp") or datetime.datetime.now(datetime.timezone.utc).isoformat()),
            "lastAccessed": str(item.get("lastAccessed") or item.get("last_accessed") or item.get("updated_at") or "Live"),
            "accessCount": access_count,
        })

    return normalized


def normalize_remote_skills(data: Any) -> List[Dict[str, Any]]:
    entries = _extract_raw_arrays(data)
    out: List[Dict[str, Any]] = []
    seen: set[str] = set()
    for idx, (_track, item) in enumerate(entries):
        sid = str(item.get("id") or item.get("skill_id") or f"remote-skill-{idx + 1}").strip()
        if not sid or sid in seen:
            continue
        seen.add(sid)
        name = str(item.get("name") or item.get("title") or item.get("skill_name") or f"Skill {sid}").strip()
        desc = str(item.get("description") or item.get("summary") or item.get("content") or "Distilled via EverOS OME").strip()
        raw_cases = item.get("distilledFromCases") if isinstance(item.get("distilledFromCases"), list) else item.get("source_cases")
        cases = [str(c) for c in raw_cases] if isinstance(raw_cases, list) else []
        try:
            applied = int(item.get("timesApplied", item.get("times_applied", 1)))
        except (TypeError, ValueError):
            applied = 1
        out.append({
            "id": sid,
            "name": name,
            "description": desc,
            "pattern": str(item.get("pattern") or item.get("workflow") or item.get("procedure") or desc[:140]),
            "distilledFromCases": cases,
            "confidence": _safe_float(item.get("confidence", item.get("score")), 0.9),
            "timesApplied": applied,
            "sourceBot": _map_source_bot(item),
            "createdAt": str(item.get("createdAt") or item.get("created_at") or datetime.datetime.now(datetime.timezone.utc).date().isoformat()),
            "executablePrompt": str(item.get("executablePrompt") or item.get("executable_prompt") or item.get("prompt") or desc),
        })
    return out


def normalize_remote_tasks(data: Any) -> List[Dict[str, Any]]:
    candidates: List[Any] = []
    if isinstance(data, dict):
        if isinstance(data.get("tasks"), list):
            candidates = data["tasks"]
        elif isinstance(data.get("result"), dict) and isinstance(data["result"].get("tasks"), list):
            candidates = data["result"]["tasks"]
        elif isinstance(data.get("items"), list):
            candidates = data["items"]
        elif isinstance(data.get("result"), list):
            candidates = data["result"]
    elif isinstance(data, list):
        candidates = data

    out: List[Dict[str, Any]] = []
    for idx, item in enumerate(candidates):
        if not isinstance(item, dict):
            continue
        status_raw = str(item.get("status") or "").lower()
        cat_raw = str(item.get("category") or "").lower()
        prio_raw = str(item.get("priority") or "").lower()
        tid = str(item.get("id") or item.get("task_id") or f"everos-task-{idx + 1}")
        out.append({
            "id": tid,
            "title": str(item.get("title") or item.get("name") or item.get("strategy") or f"OME Task {tid}"),
            "description": str(item.get("description") or item.get("message") or f"EverOS background task ({status_raw or 'queued'})"),
            "agentId": str(item.get("agent_id") or item.get("agentId") or "everos-daemon"),
            "status": status_raw if status_raw in ("running", "active", "idle", "completed") else "active",
            "category": cat_raw if cat_raw in ("memory", "devops", "coding", "messaging", "security", "edge") else "memory",
            "startedAt": str(item.get("startedAt") or item.get("created_at") or item.get("updated_at") or "Live"),
            "priority": prio_raw if prio_raw in ("high", "medium", "low") else "medium",
        })
    return out


async def fetch_remote_memories(
    server_url: str,
    bot: str = "",
    mem_type: str = "",
    search: str = "",
    alpha: float = 0.6,
) -> Optional[Dict[str, Any]]:
    targets = resolve_everos_api_targets(server_url)
    if not targets.get("valid"):
        return None
    if search.strip():
        search_body: Dict[str, Any] = {
            "query": search.strip(),
            "method": "hybrid",
            "retrieve_method": "hybrid",
            "top_k": 25,
            "app_id": "clawdock",
        }
        if bot and bot != "all":
            if bot == "user":
                search_body["user_id"] = "default"
            else:
                search_body["agent_id"] = bot
        res = await call_everos_v2_api(server_url, "/memory/search", method="POST", body=search_body, timeout_sec=3.0)
        if res["ok"]:
            return {
                "memories": normalize_remote_memories(res["data"], alpha),
                "apiBase": res["apiBase"],
                "remoteEndpoint": res["url"],
            }
        return None

    track_requests: List[Dict[str, Any]] = []
    target_agents = [bot] if bot and bot not in ("all", "user") else ["hermes-agent", "zeroclaw", "openclaw", "picoclaw"]
    if not mem_type or mem_type in ("all", "fact", "preference", "code_snippet"):
        track_requests.append({
            "memory_type": "profile" if mem_type == "preference" else "episode",
            "user_id": "user" if bot == "user" else "default",
            "app_id": "clawdock",
            "project_id": "default",
            "page": 1,
            "page_size": 50,
        })
    if not mem_type or mem_type in ("all", "case", "skill"):
        agent_mem_type = "agent_skill" if mem_type == "skill" else "agent_case"
        for aid in target_agents:
            track_requests.append({
                "memory_type": agent_mem_type,
                "agent_id": aid,
                "app_id": "clawdock",
                "project_id": "default",
                "page": 1,
                "page_size": 50,
            })

    if not track_requests:
        return None
    first = await call_everos_v2_api(server_url, "/memory/get", method="POST", body=track_requests[0], timeout_sec=2.5)
    if not first["ok"]:
        return None
    rest = (
        await asyncio.gather(*[
            call_everos_v2_api(server_url, "/memory/get", method="POST", body=payload, timeout_sec=2.5)
            for payload in track_requests[1:]
        ])
        if len(track_requests) > 1
        else []
    )
    combined: List[Dict[str, Any]] = []
    seen_ids: set[str] = set()
    for call_res in [first, *rest]:
        if not call_res.get("ok"):
            continue
        for item in normalize_remote_memories(call_res.get("data"), alpha):
            if item["id"] not in seen_ids:
                seen_ids.add(item["id"])
                combined.append(item)
    return {
        "memories": combined,
        "apiBase": first["apiBase"],
        "remoteEndpoint": first["url"],
    }
