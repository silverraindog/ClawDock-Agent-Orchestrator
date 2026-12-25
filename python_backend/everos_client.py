"""EverOS v2 HTTP client, SSRF-safe base URL resolution, and payload normalizers."""

from __future__ import annotations

import asyncio
import datetime
import ipaddress
import json
import time
from typing import Any, Dict, List, Optional, Tuple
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


async def call_everos_http(
    url: str,
    method: str = "GET",
    body: Optional[Any] = None,
    timeout_sec: float = 4.0,
) -> Dict[str, Any]:
    started = time.monotonic()
    headers = {"Accept": "application/json"}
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
            return {
                "ok": False,
                "status": status_code,
                "url": url,
                "latencyMs": latency_ms,
                "data": parsed_data,
                "error": str(detail or f"HTTP {status_code}"),
            }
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
    res = await call_everos_http(full_url, method=method, body=body, timeout_sec=timeout_sec)
    return {**res, "apiBase": targets["apiBase"]}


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
