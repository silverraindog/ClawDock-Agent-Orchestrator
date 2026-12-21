"""
Persistent local redacted audit trail for config changes, container lifecycle,
gateway/env mutations, and rejected unauthorized mutation attempts.
"""

from __future__ import annotations

import datetime
import json
import os
import uuid
from pathlib import Path
from typing import Any, Dict, List, Optional
from urllib.parse import unquote

from security_middleware import redact_sensitive_data, redact_sensitive_string

MAX_AUDIT_ENTRIES = 500
AUDIT_FILE_NAME = "audit-log.json"


def resolve_audit_data_dir(custom_dir: Optional[str] = None) -> Path:
    candidate = (custom_dir or os.environ.get("CLAWDOCK_DATA_DIR") or "").strip()
    if not candidate:
        return (Path.cwd() / "data" / "clawdock").resolve()
    return Path(candidate).resolve()


def _mask_actor(raw_actor: Optional[str]) -> str:
    text = (raw_actor or "").strip()
    if not text:
        return "local-operator"
    if text in ("127.0.0.1", "::1", "::ffff:127.0.0.1"):
        return "localhost"
    return redact_sensitive_string(text)[:64]


def classify_api_mutation_audit(
    method: str,
    req_path: str,
    status: int = 200,
) -> Dict[str, Any]:
    upper = method.upper()
    if upper not in ("POST", "PUT", "PATCH", "DELETE"):
        return {"record": False, "action": "read", "category": "system", "target": req_path, "summary": ""}

    if status not in (401, 403) and (
        req_path.startswith("/api/test-conn")
        or req_path in ("/api/benchmark", "/api/proxy/models", "/api/proxy/llm", "/api/chat")
    ):
        return {"record": False, "action": "probe", "category": "system", "target": req_path, "summary": ""}

    if status == 401:
        return {
            "record": True,
            "action": "auth.rejected",
            "category": "security",
            "target": req_path,
            "summary": f"Rejected unauthorized {upper} {req_path} (token guard)",
        }

    parts = [p for p in req_path.split("/") if p]
    if len(parts) >= 4 and parts[0] == "api" and parts[1] == "agents" and parts[3] == "config":
        agent_id = unquote(parts[2])
        is_rollback = len(parts) >= 5 and parts[4] == "rollback"
        return {
            "record": True,
            "action": "config.rollback" if is_rollback else "config.save",
            "category": "config",
            "target": agent_id,
            "summary": f"{'Rolled back' if is_rollback else 'Saved'} configuration for {agent_id}",
        }

    if req_path in ("/api/save-config", "/api/persistence/commit"):
        return {
            "record": True,
            "action": "config.save" if req_path == "/api/save-config" else "persistence.commit",
            "category": "config",
            "target": "fleet",
            "summary": "Saved configuration" if req_path == "/api/save-config" else "Committed fleet persistence state",
        }

    if req_path.startswith("/api/presets/apply"):
        return {
            "record": True,
            "action": "preset.apply",
            "category": "config",
            "target": "agent",
            "summary": f"Applied model preset ({upper} {req_path})",
        }

    if len(parts) == 4 and parts[0] == "api" and parts[1] == "agents" and parts[3] in (
        "start",
        "stop",
        "restart",
        "install",
        "repair",
    ):
        agent_id = unquote(parts[2])
        op = parts[3]
        return {
            "record": True,
            "action": f"container.{op}",
            "category": "container",
            "target": agent_id,
            "summary": f"Executed container {op} for {agent_id}",
        }

    if req_path == "/api/agents/restart-all":
        return {
            "record": True,
            "action": "container.restart_all",
            "category": "container",
            "target": "fleet",
            "summary": "Executed bulk restart across all agent containers",
        }

    if req_path.startswith(("/api/openclaw/repair", "/api/zeroclaw/repair")) or req_path == "/api/agents/openclaw/fix":
        return {
            "record": True,
            "action": "container.repair",
            "category": "container",
            "target": "zeroclaw" if "zeroclaw" in req_path else "openclaw",
            "summary": f"Ran runtime repair flow ({upper} {req_path})",
        }

    if req_path.startswith(("/api/docker/containers/", "/api/agentgateway/container/")):
        return {
            "record": True,
            "action": "container.control",
            "category": "container",
            "target": req_path,
            "summary": f"Container action {upper} {req_path}",
        }

    if req_path.startswith(("/api/gateway", "/api/agentgateway/")):
        return {
            "record": True,
            "action": "gateway.update",
            "category": "gateway",
            "target": "gateway",
            "summary": f"Updated gateway setting ({upper} {req_path})",
        }

    if req_path.startswith("/api/env-files"):
        return {
            "record": True,
            "action": "env.delete" if upper == "DELETE" else "env.write",
            "category": "env",
            "target": req_path,
            "summary": f"Modified environment file via {upper} {req_path}",
        }

    if "/skills" in req_path or "/installed-skills" in req_path:
        return {
            "record": True,
            "action": f"skills.{upper.lower()}",
            "category": "skills",
            "target": req_path,
            "summary": f"Skill action via {upper} {req_path}",
        }

    if (req_path == "/api/audit-logs" and upper == "DELETE") or req_path.startswith("/api/diagnostics/"):
        return {"record": False, "action": "system", "category": "system", "target": req_path, "summary": ""}

    return {
        "record": True,
        "action": f"{upper.lower()}.mutation",
        "category": "config" if ("memory-backend" in req_path or "everos" in req_path) else "system",
        "target": req_path,
        "summary": f"{upper} {req_path}",
    }


def _audit_file_path(custom_dir: Optional[str] = None) -> Path:
    data_dir = resolve_audit_data_dir(custom_dir)
    target = (data_dir / AUDIT_FILE_NAME).resolve()
    if not str(target).startswith(str(data_dir) + os.sep):
        raise ValueError("Audit log path escaped target directory")
    return target


def read_audit_logs(custom_dir: Optional[str] = None) -> List[Dict[str, Any]]:
    path = _audit_file_path(custom_dir)
    try:
        if not path.is_file():
            return []
        raw = path.read_text(encoding="utf-8")
        if not raw.strip():
            return []
        parsed = json.loads(raw)
        return parsed if isinstance(parsed, list) else []
    except Exception:
        return []


def _write_audit_logs(entries: List[Dict[str, Any]], custom_dir: Optional[str] = None) -> None:
    path = _audit_file_path(custom_dir)
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        tmp_path = path.with_name(f"{AUDIT_FILE_NAME}.{os.getpid()}.tmp")
        tmp_path.write_text(json.dumps(entries[:MAX_AUDIT_ENTRIES], indent=2), encoding="utf-8")
        os.replace(tmp_path, path)
    except Exception:
        pass


def append_audit_log(
    *,
    action: str,
    category: str,
    target: str,
    outcome: str,
    status: int,
    summary: str,
    request_id: Optional[str] = None,
    actor: Optional[str] = None,
    tenant_id: Optional[str] = None,
    changed_paths: Optional[List[str]] = None,
    custom_dir: Optional[str] = None,
) -> Dict[str, Any]:
    safe_tenant = (str(tenant_id or "default").strip().lower()[:64]) or "default"
    entry: Dict[str, Any] = {
        "id": f"aud_{int(datetime.datetime.now(datetime.timezone.utc).timestamp() * 1000)}_{uuid.uuid4().hex[:6]}",
        "timestamp": datetime.datetime.now(datetime.timezone.utc).isoformat(),
        "action": str(action or "system.event")[:80],
        "category": category,
        "target": redact_sensitive_string(str(target or "system"))[:160],
        "outcome": outcome,
        "status": int(status),
        "requestId": str(request_id)[:128] if request_id else None,
        "actor": _mask_actor(actor),
        "tenantId": safe_tenant,
        "summary": redact_sensitive_string(str(summary or action))[:400],
    }
    if changed_paths:
        entry["changedPaths"] = [redact_sensitive_string(str(p))[:120] for p in changed_paths[:20]]
    clean_entry = redact_sensitive_data(entry)
    logs = read_audit_logs(custom_dir)
    logs.insert(0, clean_entry)
    _write_audit_logs(logs, custom_dir)
    return clean_entry


def query_audit_logs(
    *,
    category: Optional[str] = None,
    target: Optional[str] = None,
    tenant_id: Optional[str] = None,
    limit: int = 200,
    custom_dir: Optional[str] = None,
) -> Dict[str, Any]:
    all_logs = read_audit_logs(custom_dir)
    cat = (category or "").strip().lower()
    tgt = (target or "").strip().lower()
    ten = (tenant_id or "").strip().lower()
    filtered = []
    for item in all_logs:
        if cat and cat != "all" and str(item.get("category", "")).lower() != cat:
            continue
        if ten and ten != "all" and str(item.get("tenantId") or "default").lower() != ten:
            continue
        if tgt and tgt not in str(item.get("target", "")).lower() and tgt not in str(item.get("summary", "")).lower():
            continue
        filtered.append(item)
    bounded_limit = min(max(int(limit or 200), 1), MAX_AUDIT_ENTRIES)
    return {
        "logs": filtered[:bounded_limit],
        "total": len(filtered),
        "filePath": str(_audit_file_path(custom_dir)),
    }


def clear_audit_logs(custom_dir: Optional[str] = None) -> None:
    _write_audit_logs([], custom_dir)
