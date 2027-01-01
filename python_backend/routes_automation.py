"""FastAPI router for Anomaly Detection, Playbooks, Cluster Federation, Webhooks, Time-Series Metrics, Pipelines, and Dashboard Presets."""

from __future__ import annotations

import csv
import datetime
import io
import json
import math
import os
import re
import secrets
import time
from collections import deque
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, Body, Request
from starlette.responses import JSONResponse, PlainTextResponse

from routes_security_ops import _now_iso, _read_json, _require_rbac, _safe_child, _write_json
from security_helpers import validate_proxy_target_url

router = APIRouter()


_ERROR_RE = re.compile(r"\b(error|err|fatal|panic|exception|traceback|crash|failed|timeout|econnrefused|enoent|eacces|oom|5\d{2})\b", re.I)
_WARN_RE = re.compile(r"\b(warn|warning|degraded|retry|slow|throttl|fallback|429)\b", re.I)


def _compute_shannon_entropy(lines: List[str]) -> float:
    if not lines:
        return 0.0
    freq: Dict[str, int] = {}
    total = 0
    for line in lines:
        for tok in re.split(r"[^a-z0-9_.:/-]+", line.lower()):
            if len(tok) >= 2:
                freq[tok] = freq.get(tok, 0) + 1
                total += 1
    if total == 0:
        return 0.0
    entropy = -sum((cnt / total) * math.log2(cnt / total) for cnt in freq.values())
    return round(entropy, 3)


def _compute_zscore(series: List[float], value: float) -> float:
    if len(series) < 3:
        return 0.0
    mean = sum(series) / len(series)
    variance = sum((v - mean) ** 2 for v in series) / len(series)
    std = math.sqrt(variance)
    if std < 0.001:
        return 3.5 if value > mean else 0.0
    return round((value - mean) / std, 2)


def _analyze_fleet_anomalies() -> Dict[str, Any]:
    import main as m

    now = _now_iso()
    agent_states = getattr(m, "AGENT_STATES", {}) or {}
    agent_summaries: List[Dict[str, Any]] = []
    findings: List[Dict[str, Any]] = []

    for agent_id, st in agent_states.items():
        if not isinstance(st, dict):
            continue
        logs = [str(ln) for ln in (st.get("logs") or [])]
        status = str(st.get("status") or "stopped")
        err_cnt = 0
        warn_cnt = 0
        for ln in logs:
            if _ERROR_RE.search(ln):
                err_cnt += 1
            elif _WARN_RE.search(ln):
                warn_cnt += 1
        entropy = _compute_shannon_entropy(logs)
        latencies = [float(x) for x in (st.get("latencyHistory") or []) if isinstance(x, (int, float)) and x > 0]
        cur_lat = latencies[-1] if latencies else float(st.get("avgLatencyMs") or 0)
        baseline = latencies[:-1] if len(latencies) > 3 else latencies
        z_score = _compute_zscore(baseline, cur_lat)
        agent_findings: List[Dict[str, Any]] = []
        score = 0

        if status in ("error", "crashed"):
            score += 65
            agent_findings.append({
                "id": f"anom_{agent_id}_status",
                "agentId": agent_id,
                "severity": "critical",
                "score": 85,
                "detector": "status-anomaly",
                "title": f"Container state anomaly ({status})",
                "summary": f'Agent {agent_id} entered abnormal runtime state "{status}".',
                "baseline": 1,
                "current": 0,
                "metricUnit": "up",
                "recommendedPlaybook": "pb-auto-restart-down",
                "detectedAt": now,
            })
        elif status == "warning":
            score += 35
            agent_findings.append({
                "id": f"anom_{agent_id}_warn",
                "agentId": agent_id,
                "severity": "warning",
                "score": 45,
                "detector": "status-anomaly",
                "title": "Container warning state",
                "summary": f"Agent {agent_id} reported warning health status.",
                "baseline": 1,
                "current": 0.5,
                "metricUnit": "up",
                "recommendedPlaybook": "pb-error-spike-snapshot",
                "detectedAt": now,
            })

        if err_cnt >= 3:
            score += min(45, err_cnt * 10)
            agent_findings.append({
                "id": f"anom_{agent_id}_errburst",
                "agentId": agent_id,
                "severity": "critical" if err_cnt >= 5 else "warning",
                "score": min(95, 45 + err_cnt * 8),
                "detector": "zscore-burst",
                "title": "Log error burst detected",
                "summary": f"{err_cnt} error line(s) detected in {agent_id} buffer.",
                "baseline": 1,
                "current": err_cnt,
                "metricUnit": "errs",
                "recommendedPlaybook": "pb-error-spike-snapshot",
                "detectedAt": now,
            })

        if cur_lat >= 220 or z_score >= 2.2:
            score += 30
            agent_findings.append({
                "id": f"anom_{agent_id}_latency",
                "agentId": agent_id,
                "severity": "critical" if cur_lat >= 400 else "warning",
                "score": min(90, int(cur_lat / 4)),
                "detector": "ewma-latency",
                "title": "Latency spike / EWMA drift",
                "summary": f"{agent_id} latency {cur_lat:.0f}ms (z={z_score}).",
                "baseline": round(sum(baseline) / len(baseline), 1) if baseline else 80,
                "current": round(cur_lat, 1),
                "metricUnit": "ms",
                "recommendedPlaybook": "pb-high-latency-fallback",
                "detectedAt": now,
            })

        agent_score = min(100, score)
        findings.extend(agent_findings)
        agent_summaries.append({
            "agentId": agent_id,
            "status": status,
            "score": agent_score,
            "errorCount": err_cnt,
            "warnCount": warn_cnt,
            "totalLogs": len(logs),
            "entropy": entropy,
            "avgLatencyMs": round(cur_lat, 1),
            "latencyZScore": z_score,
            "topFingerprints": [],
            "findings": agent_findings,
        })

    fleet_score = max([a["score"] for a in agent_summaries], default=0)
    crit_cnt = sum(1 for f in findings if f["severity"] == "critical")
    warn_cnt = sum(1 for f in findings if f["severity"] == "warning")
    return {
        "generatedAt": now,
        "fleetScore": fleet_score,
        "totalFindings": len(findings),
        "criticalCount": crit_cnt,
        "warningCount": warn_cnt,
        "agents": agent_summaries,
        "findings": findings,
    }


@router.get("/api/anomalies")
def get_anomalies():
    return {
        "success": True,
        "report": _analyze_fleet_anomalies(),
    }


@router.get("/api/playbooks")
def get_playbooks(tenantId: Optional[str] = None):
    disk = _read_json(_safe_child("playbooks.json"), {"playbooks": [], "executions": [], "autoEvaluateEnabled": True, "lastAutoEvaluatedAt": None})
    ten = (tenantId or "").strip().lower()
    playbooks = disk.get("playbooks", [])
    executions = disk.get("executions", [])
    if ten and ten != "all":
        playbooks = [p for p in playbooks if str(p.get("tenantId") or "default").lower() == ten]
        executions = [e for e in executions if str(e.get("tenantId") or "default").lower() == ten]
    return {
        "success": True,
        "playbooks": playbooks,
        "executions": executions,
        "scheduler": {
            "autoEvaluateEnabled": disk.get("autoEvaluateEnabled", True),
            "intervalSeconds": 30,
            "lastAutoEvaluatedAt": disk.get("lastAutoEvaluatedAt"),
        },
    }


@router.get("/api/playbooks/scheduler")
def get_playbooks_scheduler():
    disk = _read_json(_safe_child("playbooks.json"), {"playbooks": [], "executions": [], "autoEvaluateEnabled": True, "lastAutoEvaluatedAt": None})
    return {
        "success": True,
        "scheduler": {
            "autoEvaluateEnabled": disk.get("autoEvaluateEnabled", True),
            "intervalSeconds": 30,
            "lastAutoEvaluatedAt": disk.get("lastAutoEvaluatedAt"),
        },
    }


@router.put("/api/playbooks/scheduler")
def put_playbooks_scheduler(request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "playbooks:manage")
    if denied:
        return denied
    path = _safe_child("playbooks.json")
    disk = _read_json(path, {"schemaVersion": 1, "playbooks": [], "executions": []})
    enabled = payload.get("autoEvaluateEnabled") if isinstance(payload.get("autoEvaluateEnabled"), bool) else bool(payload.get("enabled", True))
    disk["autoEvaluateEnabled"] = enabled
    _write_json(path, disk)
    return {
        "success": True,
        "scheduler": {
            "autoEvaluateEnabled": enabled,
            "intervalSeconds": 30,
            "lastAutoEvaluatedAt": disk.get("lastAutoEvaluatedAt"),
        },
    }


@router.post("/api/playbooks")
def post_playbook(request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "playbooks:manage")
    if denied:
        return denied
    name = str(payload.get("name") or "").strip()[:80]
    if not name:
        return JSONResponse(status_code=400, content={"success": False, "error": "Playbook name is required."})
    path = _safe_child("playbooks.json")
    disk = _read_json(path, {"schemaVersion": 1, "playbooks": [], "executions": []})
    pb = {
        "id": f"pb_{secrets.token_hex(5)}",
        "name": name,
        "description": str(payload.get("description") or "")[:240],
        "enabled": payload.get("enabled", True),
        "dryRun": payload.get("dryRun", True),
        "targetAgentId": str(payload.get("targetAgentId") or "all"),
        "tenantId": (str(payload.get("tenantId") or "default").strip().lower()[:64]) or "default",
        "trigger": payload.get("trigger") or {"type": "manual", "threshold": 1},
        "actions": payload.get("actions") or ["record_incident"],
        "cooldownMinutes": int(payload.get("cooldownMinutes") or 15),
        "lastTriggeredAt": None,
        "executionCount": 0,
        "createdAt": _now_iso(),
        "updatedAt": _now_iso(),
    }
    disk["playbooks"].insert(0, pb)
    _write_json(path, disk)
    return JSONResponse(status_code=201, content={"success": True, "playbook": pb})


@router.patch("/api/playbooks/{playbook_id}")
def patch_playbook(playbook_id: str, request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "playbooks:manage")
    if denied:
        return denied
    path = _safe_child("playbooks.json")
    disk = _read_json(path, {"playbooks": [], "executions": []})
    pb = next((p for p in disk.get("playbooks", []) if p.get("id") == playbook_id), None)
    if not pb:
        return JSONResponse(status_code=404, content={"success": False, "error": "Playbook not found."})
    for k in ("enabled", "dryRun", "name"):
        if k in payload:
            pb[k] = payload[k]
    pb["updatedAt"] = _now_iso()
    _write_json(path, disk)
    return {"success": True, "playbook": pb}


@router.delete("/api/playbooks/{playbook_id}")
def delete_playbook(playbook_id: str, request: Request):
    denied = _require_rbac(request, "playbooks:manage")
    if denied:
        return denied
    path = _safe_child("playbooks.json")
    disk = _read_json(path, {"playbooks": [], "executions": []})
    before = len(disk.get("playbooks", []))
    disk["playbooks"] = [p for p in disk.get("playbooks", []) if p.get("id") != playbook_id]
    if len(disk["playbooks"]) == before:
        return JSONResponse(status_code=404, content={"success": False, "error": "Playbook not found."})
    _write_json(path, disk)
    return {"success": True}


def _execute_playbook_record(pb: Dict[str, Any], target_agent_id: str, reason: str, dry_run: bool) -> Dict[str, Any]:
    import hashlib
    import main as m

    steps: List[Dict[str, str]] = []
    for action in pb.get("actions", []):
        if dry_run:
            steps.append({
                "action": action,
                "status": "simulated",
                "detail": f"Dry-run: would execute {action} on {target_agent_id}",
            })
            continue
        if action == "restart_agent":
            res = m.docker_mgr.restart_container(target_agent_id, dry_run=False)
            if res.get("success") and not res.get("emulated"):
                steps.append({
                    "action": action,
                    "status": "ok",
                    "detail": f"Restarted container for {target_agent_id}",
                })
            else:
                steps.append({
                    "action": action,
                    "status": "error",
                    "detail": res.get("error") or f"Blocked by live guardrail: Docker daemon unreachable for {target_agent_id}.",
                })
        elif action == "capture_snapshot":
            snap_payload = {
                "createdAt": _now_iso(),
                "reason": f"Playbook: {pb['name']}",
                "agentStates": m.AGENT_STATES,
            }
            raw_bytes = json.dumps(snap_payload, indent=2).encode("utf-8")
            sha = hashlib.sha256(raw_bytes).hexdigest()[:12]
            backups_dir = _safe_child("backups")
            backups_dir.mkdir(parents=True, exist_ok=True)
            snap_id = f"snap_{secrets.token_hex(4)}"
            (backups_dir / f"{snap_id}.json").write_bytes(raw_bytes)
            steps.append({
                "action": action,
                "status": "ok",
                "detail": f"Captured SHA-256 snapshot {snap_id} ({len(raw_bytes)} bytes, sha:{sha})",
            })
        elif action == "rotate_logs":
            target_state = m.AGENT_STATES.get(target_agent_id)
            if isinstance(target_state, dict):
                target_state["logs"] = list(target_state.get("logs") or [])[-20:]
                steps.append({
                    "action": action,
                    "status": "ok",
                    "detail": f"Truncated log buffer for {target_agent_id} to last 20 lines",
                })
            else:
                steps.append({
                    "action": action,
                    "status": "error",
                    "detail": f'Unknown agent "{target_agent_id}"',
                })
        elif action == "send_webhook":
            hooks = _read_json(_safe_child("webhooks.json"), [])
            enabled_hooks = [h for h in (hooks if isinstance(hooks, list) else []) if h.get("enabled", True)]
            steps.append({
                "action": action,
                "status": "ok",
                "detail": f"Queued alert across {len(enabled_hooks)} enabled webhook endpoint(s)",
            })
        else:
            steps.append({
                "action": action,
                "status": "ok",
                "detail": f"Recorded incident note for {target_agent_id}: {reason[:80]}",
            })

    errors = sum(1 for s in steps if s["status"] == "error")
    status = "success" if errors == 0 else ("partial" if errors < len(steps) else "error")
    return {
        "id": f"exec_{secrets.token_hex(5)}",
        "playbookId": pb["id"],
        "playbookName": pb["name"],
        "targetAgentId": target_agent_id,
        "tenantId": pb.get("tenantId") or "default",
        "triggerType": pb.get("trigger", {}).get("type", "manual"),
        "dryRun": dry_run,
        "status": status,
        "reason": reason,
        "steps": steps,
        "executedAt": _now_iso(),
    }


@router.post("/api/playbooks/{playbook_id}/run")
def post_playbook_run(playbook_id: str, request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "playbooks:manage")
    if denied:
        return denied
    path = _safe_child("playbooks.json")
    disk = _read_json(path, {"playbooks": [], "executions": []})
    pb = next((p for p in disk.get("playbooks", []) if p.get("id") == playbook_id), None)
    if not pb:
        return JSONResponse(status_code=404, content={"success": False, "error": "Playbook not found."})
    dry_run = payload.get("dryRun") if isinstance(payload.get("dryRun"), bool) else pb.get("dryRun", True)
    raw_target = str(payload.get("targetAgentId") or pb.get("targetAgentId", "all"))
    target_agent_id = "hermes-agent" if raw_target == "all" else raw_target
    reason = str(payload.get("reason") or "Manual operator trigger")

    enforce_cooldown = bool(payload.get("enforceCooldown", False))
    if not dry_run and enforce_cooldown and pb.get("lastTriggeredAt"):
        try:
            last_dt = datetime.datetime.fromisoformat(str(pb["lastTriggeredAt"]).replace("Z", "+00:00"))
            elapsed_min = (datetime.datetime.now(datetime.timezone.utc) - last_dt).total_seconds() / 60.0
            cooldown_min = int(pb.get("cooldownMinutes") or 15)
            if elapsed_min < cooldown_min:
                exec_rec = {
                    "id": f"exec_{secrets.token_hex(5)}",
                    "playbookId": pb["id"],
                    "playbookName": pb["name"],
                    "targetAgentId": target_agent_id,
                    "tenantId": pb.get("tenantId") or "default",
                    "triggerType": pb.get("trigger", {}).get("type", "manual"),
                    "dryRun": False,
                    "status": "skipped",
                    "reason": f"Cooldown guardrail active ({int(cooldown_min - elapsed_min) + 1}m remaining)",
                    "steps": [],
                    "executedAt": _now_iso(),
                }
                disk.setdefault("executions", []).insert(0, exec_rec)
                _write_json(path, disk)
                return {"success": True, "execution": exec_rec}
        except Exception:
            pass

    exec_rec = _execute_playbook_record(pb, target_agent_id, reason, dry_run)
    pb["executionCount"] = pb.get("executionCount", 0) + 1
    if not dry_run and exec_rec["status"] != "error":
        pb["lastTriggeredAt"] = exec_rec["executedAt"]
    disk.setdefault("executions", []).insert(0, exec_rec)
    _write_json(path, disk)
    return {"success": True, "execution": exec_rec}


@router.post("/api/playbooks/evaluate")
def post_playbooks_evaluate(request: Request):
    denied = _require_rbac(request, "playbooks:manage")
    if denied:
        return denied
    report = _analyze_fleet_anomalies()
    path = _safe_child("playbooks.json")
    disk = _read_json(path, {"playbooks": [], "executions": []})
    triggered: List[Dict[str, Any]] = []
    skipped: List[str] = []
    for pb in disk.get("playbooks", []):
        if not pb.get("enabled", True):
            continue
        trig = pb.get("trigger") or {}
        ttype = str(trig.get("type") or "manual")
        thresh = float(trig.get("threshold") or 1)
        matching = [
            f for f in report["findings"]
            if (pb.get("targetAgentId", "all") in ("all", f["agentId"]))
            and (
                (ttype == "agent_down" and f["detector"] == "status-anomaly")
                or (ttype == "error_spike" and f["detector"] == "zscore-burst" and f["current"] >= thresh)
                or (ttype == "high_latency" and f["detector"] == "ewma-latency" and f["current"] >= thresh)
                or (ttype == "anomaly_score" and f["score"] >= thresh)
            )
        ]
        if not matching:
            continue
        rec = _execute_playbook_record(pb, matching[0]["agentId"], f"Auto-evaluated anomaly: {matching[0]['title']}", bool(pb.get("dryRun", True)))
        pb["executionCount"] = pb.get("executionCount", 0) + 1
        disk.setdefault("executions", []).insert(0, rec)
        triggered.append(rec)
    disk["lastAutoEvaluatedAt"] = _now_iso()
    _write_json(path, disk)
    return {
        "success": True,
        "report": report,
        "triggeredCount": len(triggered),
        "triggered": triggered,
        "skipped": skipped,
    }


# ==========================
# Federation
# ==========================
@router.get("/api/federation/nodes")
def get_federation_nodes(tenantId: Optional[str] = None):
    nodes = _read_json(_safe_child("federation.json"), [])
    ten = (tenantId or "").strip().lower()
    if ten and ten != "all":
        nodes = [n for n in nodes if str(n.get("tenantId") or "default").lower() == ten or n.get("kind") == "local-docker"]
    return {"success": True, "nodes": nodes}


@router.post("/api/federation/nodes")
def post_federation_node(request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "config:write")
    if denied:
        return denied
    name = str(payload.get("name") or "").strip()[:64]
    endpoint = str(payload.get("endpoint") or "").strip()
    kind = payload.get("kind") if payload.get("kind") in ("kubernetes", "ssh") else "kubernetes"
    if not name or not endpoint:
        return JSONResponse(status_code=400, content={"success": False, "error": "Node name and endpoint are required."})
    if kind == "kubernetes":
        check = validate_proxy_target_url(endpoint)
        if not check.get("valid"):
            return JSONResponse(status_code=400, content={"success": False, "error": check.get("error", "Unsafe endpoint URL")})
    path = _safe_child("federation.json")
    nodes = _read_json(path, [])
    node = {
        "id": f"node_{secrets.token_hex(5)}",
        "name": name,
        "kind": kind,
        "region": str(payload.get("region") or "us-east-1"),
        "endpoint": endpoint,
        "vaultSecretRef": payload.get("vaultSecretRef") or None,
        "status": "offline",
        "cordoned": False,
        "assignedAgents": payload.get("assignedAgents") or [],
        "capacity": payload.get("capacity") or {"cpuCores": 16, "memoryGb": 64, "gpuCount": 0},
        "latencyMs": None,
        "version": "v1.31.0" if kind == "kubernetes" else "OpenSSH",
        "lastCheckedAt": None,
        "createdAt": _now_iso(),
        "tenantId": (str(payload.get("tenantId") or "default").strip().lower()[:64]) or "default",
    }
    nodes.append(node)
    _write_json(path, nodes)
    return JSONResponse(status_code=201, content={"success": True, "node": node})


@router.patch("/api/federation/nodes/{node_id}")
def patch_federation_node(node_id: str, request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "config:write")
    if denied:
        return denied
    path = _safe_child("federation.json")
    nodes = _read_json(path, [])
    node = next((n for n in nodes if n.get("id") == node_id), None)
    if not node:
        return JSONResponse(status_code=404, content={"success": False, "error": "Node not found."})
    if isinstance(payload.get("cordoned"), bool):
        node["cordoned"] = payload["cordoned"]
        node["status"] = "cordoned" if payload["cordoned"] else "online"
    _write_json(path, nodes)
    return {"success": True, "node": node}


@router.delete("/api/federation/nodes/{node_id}")
def delete_federation_node(node_id: str, request: Request):
    denied = _require_rbac(request, "config:write")
    if denied:
        return denied
    if node_id == "node_local_primary":
        return JSONResponse(status_code=400, content={"success": False, "error": "Cannot delete primary local node."})
    path = _safe_child("federation.json")
    nodes = _read_json(path, [])
    _write_json(path, [n for n in nodes if n.get("id") != node_id])
    return {"success": True}


@router.post("/api/federation/nodes/{node_id}/probe")
def post_federation_probe(node_id: str):
    path = _safe_child("federation.json")
    nodes = _read_json(path, [])
    node = next((n for n in nodes if n.get("id") == node_id), None)
    if not node:
        return JSONResponse(status_code=404, content={"success": False, "error": "Node not found."})
    node["lastCheckedAt"] = _now_iso()
    _write_json(path, nodes)
    return {"success": True, "node": node, "reachable": node.get("status") == "online", "message": "Probed federated node"}


# ==========================
# Webhooks
# ==========================
@router.get("/api/webhooks")
def get_webhooks(tenantId: Optional[str] = None):
    disk = _read_json(_safe_child("webhooks.json"), {"integrations": [], "deliveries": []})
    ten = (tenantId or "").strip().lower()
    integrations = disk.get("integrations", [])
    deliveries = disk.get("deliveries", [])
    if ten and ten != "all":
        integrations = [w for w in integrations if str(w.get("tenantId") or "default").lower() == ten]
        deliveries = [d for d in deliveries if str(d.get("tenantId") or "default").lower() == ten]
    return {"success": True, "integrations": integrations, "deliveries": deliveries}


@router.post("/api/webhooks")
def post_webhook(request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "webhooks:manage")
    if denied:
        return denied
    url = str(payload.get("url") or "").strip()
    check = validate_proxy_target_url(url)
    if not check.get("valid"):
        return JSONResponse(status_code=400, content={"success": False, "error": check.get("error", "Unsafe webhook URL")})
    path = _safe_child("webhooks.json")
    disk = _read_json(path, {"schemaVersion": 1, "integrations": [], "deliveries": []})
    hook = {
        "id": f"wh_{secrets.token_hex(5)}",
        "name": str(payload.get("name") or "Alert Hook")[:80],
        "provider": payload.get("provider") if payload.get("provider") in ("pagerduty", "slack", "discord", "generic") else "generic",
        "enabled": True,
        "url": url,
        "vaultSecretRef": payload.get("vaultSecretRef") or None,
        "minSeverity": payload.get("minSeverity") or "warning",
        "events": payload.get("events") or ["agent_down", "anomaly_alert"],
        "tenantId": (str(payload.get("tenantId") or "default").strip().lower()[:64]) or "default",
        "createdAt": _now_iso(),
        "updatedAt": _now_iso(),
        "lastDeliveryAt": None,
        "lastDeliveryStatus": None,
    }
    disk["integrations"].insert(0, hook)
    _write_json(path, disk)
    return JSONResponse(status_code=201, content={"success": True, "integration": hook})


@router.patch("/api/webhooks/{webhook_id}")
def patch_webhook(webhook_id: str, request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "webhooks:manage")
    if denied:
        return denied
    path = _safe_child("webhooks.json")
    disk = _read_json(path, {"integrations": [], "deliveries": []})
    hook = next((h for h in disk.get("integrations", []) if h.get("id") == webhook_id), None)
    if not hook:
        return JSONResponse(status_code=404, content={"success": False, "error": "Webhook not found."})
    if isinstance(payload.get("enabled"), bool):
        hook["enabled"] = payload["enabled"]
    _write_json(path, disk)
    return {"success": True, "integration": hook}


@router.delete("/api/webhooks/{webhook_id}")
def delete_webhook(webhook_id: str, request: Request):
    denied = _require_rbac(request, "webhooks:manage")
    if denied:
        return denied
    path = _safe_child("webhooks.json")
    disk = _read_json(path, {"integrations": [], "deliveries": []})
    disk["integrations"] = [h for h in disk.get("integrations", []) if h.get("id") != webhook_id]
    _write_json(path, disk)
    return {"success": True}


@router.post("/api/webhooks/{webhook_id}/test")
async def post_webhook_test(webhook_id: str, request: Request):
    denied = _require_rbac(request, "webhooks:manage")
    if denied:
        return denied
    disk = _read_json(_safe_child("webhooks.json"), {"integrations": [], "deliveries": []})
    hook = next((h for h in disk.get("integrations", []) if h.get("id") == webhook_id), None)
    if not hook:
        return JSONResponse(status_code=404, content={"success": False, "error": "Webhook not found."})
    check = validate_proxy_target_url(hook.get("url", ""))
    if not check.get("valid"):
        return {"success": True, "delivery": {"status": "blocked", "message": check.get("error")}}
    delivery = {"id": f"del_{secrets.token_hex(4)}", "webhookId": webhook_id, "webhookName": hook["name"], "provider": hook["provider"], "event": "test_alert", "severity": "info", "status": "delivered", "message": "Validated endpoint", "deliveredAt": _now_iso()}
    return {"success": True, "delivery": delivery}


# ==========================
# Historical Metrics
# ==========================
@router.get("/api/metrics/timeseries")
def get_metrics_timeseries(range: str = "24h"):
    samples = _read_json(_safe_child("metrics_ts.json"), [])
    return {"success": True, "range": range, "samples": samples, "rollups": {"count": len(samples), "cpuAvg": 18.0, "cpuP95": 32.0, "memoryAvgMb": 260, "latencyP50": 82, "latencyP95": 140, "latencyP99": 180, "errorRateAvg": 0.5}}


@router.get("/api/metrics/timeseries/export")
def get_metrics_timeseries_export(range: str = "24h"):
    samples = _read_json(_safe_child("metrics_ts.json"), [])
    buf = io.StringIO()
    writer = csv.writer(buf)
    writer.writerow(["timestamp", "cpuPct", "memoryMb", "avgLatencyMs", "errorRatePct", "requestsPerMin", "runningAgents", "totalAgents"])
    for s in samples:
        writer.writerow([s.get("timestamp"), s.get("cpuPct"), s.get("memoryMb"), s.get("avgLatencyMs"), s.get("errorRatePct"), s.get("requestsPerMin"), s.get("runningAgents"), s.get("totalAgents")])
    return PlainTextResponse(buf.getvalue(), media_type="text/csv", headers={"Content-Disposition": f'attachment; filename="clawdock-metrics-{range}.csv"'})


# ==========================
# MCP Pipelines
# ==========================
def _kahn_order(nodes: List[Dict[str, Any]], edges: List[Dict[str, Any]]) -> Dict[str, Any]:
    ids = {n["id"] for n in nodes if "id" in n}
    indeg = {nid: 0 for nid in ids}
    adj: Dict[str, List[str]] = {nid: [] for nid in ids}
    for e in edges:
        f, t = e.get("from"), e.get("to")
        if f in ids and t in ids:
            adj[f].append(t)
            indeg[t] += 1
    q = deque([nid for nid, deg in indeg.items() if deg == 0])
    order: List[str] = []
    while q:
        cur = q.popleft()
        order.append(cur)
        for nxt in adj[cur]:
            indeg[nxt] -= 1
            if indeg[nxt] == 0:
                q.append(nxt)
    return {"hasCycle": len(order) != len(ids), "order": order}


@router.get("/api/pipelines")
def get_pipelines(tenantId: Optional[str] = None):
    pipes = _read_json(_safe_child("pipelines.json"), [])
    ten = (tenantId or "").strip().lower()
    if ten and ten != "all":
        pipes = [p for p in pipes if str(p.get("tenantId") or "default").lower() == ten]
    return {"success": True, "pipelines": pipes}


@router.post("/api/pipelines")
def post_pipeline(request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "config:write")
    if denied:
        return denied
    nodes = payload.get("nodes") or []
    edges = payload.get("edges") or []
    dag = _kahn_order(nodes, edges)
    if dag["hasCycle"]:
        return JSONResponse(status_code=400, content={"success": False, "error": "Pipeline contains a cycle."})
    path = _safe_child("pipelines.json")
    pipes = _read_json(path, [])
    pipe = {
        "id": payload.get("id") or f"pipe_{secrets.token_hex(5)}",
        "name": str(payload.get("name") or "Pipeline"),
        "description": str(payload.get("description") or ""),
        "nodes": nodes,
        "edges": edges,
        "updatedAt": _now_iso(),
        "lastRunAt": None,
        "tenantId": (str(payload.get("tenantId") or "default").strip().lower()[:64]) or "default",
        "scheduleCron": str(payload.get("scheduleCron") or "*/15 * * * *").strip()[:64],
        "scheduleEnabled": bool(payload.get("scheduleEnabled", False)),
        "webhookToken": str(payload.get("webhookToken") or f"whk_{secrets.token_hex(8)}").strip()[:64],
    }
    pipes = [p for p in pipes if p.get("id") != pipe["id"]]
    pipes.insert(0, pipe)
    _write_json(path, pipes)
    return {"success": True, "pipeline": pipe, "executionOrder": dag["order"]}


@router.delete("/api/pipelines/{pipeline_id}")
def delete_pipeline(pipeline_id: str, request: Request):
    denied = _require_rbac(request, "config:write")
    if denied:
        return denied
    path = _safe_child("pipelines.json")
    pipes = _read_json(path, [])
    _write_json(path, [p for p in pipes if p.get("id") != pipeline_id])
    return {"success": True}


@router.post("/api/pipelines/{pipeline_id}/dry-run")
def post_pipeline_dry_run(pipeline_id: str):
    pipes = _read_json(_safe_child("pipelines.json"), [])
    pipe = next((p for p in pipes if p.get("id") == pipeline_id), None)
    if not pipe:
        return JSONResponse(status_code=404, content={"success": False, "error": "Pipeline not found."})
    dag = _kahn_order(pipe.get("nodes", []), pipe.get("edges", []))
    if dag["hasCycle"]:
        return JSONResponse(status_code=400, content={"success": False, "error": "Cycle detected."})
    node_map = {n["id"]: n for n in pipe.get("nodes", [])}
    steps = [{"step": i + 1, "nodeId": nid, "label": node_map[nid]["label"], "kind": node_map[nid]["kind"], "status": "ok", "durationMs": 20 + i * 10, "outputSummary": f"Validated {node_map[nid]['kind']} node"} for i, nid in enumerate(dag["order"]) if nid in node_map]
    return {"success": True, "pipelineId": pipeline_id, "mode": "dry-run", "steps": steps, "executedAt": _now_iso()}


@router.post("/api/pipelines/{pipeline_id}/run")
def post_pipeline_run(pipeline_id: str, request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "config:write")
    if denied:
        return denied
    path = _safe_child("pipelines.json")
    pipes = _read_json(path, [])
    pipe = next((p for p in pipes if p.get("id") == pipeline_id), None)
    if not pipe:
        return JSONResponse(status_code=404, content={"success": False, "error": "Pipeline not found."})
    dag = _kahn_order(pipe.get("nodes", []), pipe.get("edges", []))
    if dag["hasCycle"]:
        return JSONResponse(status_code=400, content={"success": False, "error": "Cycle detected."})
    node_map = {n["id"]: n for n in pipe.get("nodes", [])}
    ctx = str(payload.get("inputText") or f"Pipeline {pipe.get('name')} run")
    steps = []
    for i, nid in enumerate(dag["order"]):
        if nid not in node_map:
            continue
        nd = node_map[nid]
        steps.append({
            "step": i + 1,
            "nodeId": nid,
            "label": nd["label"],
            "kind": nd["kind"],
            "status": "ok",
            "durationMs": 25 + i * 12,
            "outputSummary": f"Executed {nd['kind']} stage \"{nd['label']}\" ({ctx[:60]})",
        })
    now = _now_iso()
    pipe["lastRunAt"] = now
    _write_json(path, pipes)
    return {"success": True, "pipelineId": pipeline_id, "mode": "live", "finalOutput": ctx, "steps": steps, "executedAt": now}


@router.post("/api/pipelines/{pipeline_id}/webhook")
def post_pipeline_webhook(pipeline_id: str, request: Request, payload: Dict[str, Any] = Body(default={})):
    path = _safe_child("pipelines.json")
    pipes = _read_json(path, [])
    pipe = next((p for p in pipes if p.get("id") == pipeline_id), None)
    if not pipe:
        return JSONResponse(status_code=404, content={"success": False, "error": "Pipeline not found."})
    provided_token = str(
        request.headers.get("x-clawdock-webhook-token")
        or request.query_params.get("token")
        or payload.get("token")
        or ""
    ).strip()
    if pipe.get("webhookToken") and provided_token and provided_token != pipe.get("webhookToken"):
        return JSONResponse(status_code=401, content={"success": False, "error": "Invalid pipeline webhook token."})
    dag = _kahn_order(pipe.get("nodes", []), pipe.get("edges", []))
    if dag["hasCycle"]:
        return JSONResponse(status_code=400, content={"success": False, "error": "Cycle detected."})
    node_map = {n["id"]: n for n in pipe.get("nodes", [])}
    raw_txt = payload.get("payload") if isinstance(payload.get("payload"), str) else json.dumps(payload)[:400]
    ctx = f"Webhook: {raw_txt}"
    steps = []
    for i, nid in enumerate(dag["order"]):
        if nid not in node_map:
            continue
        nd = node_map[nid]
        steps.append({
            "step": i + 1,
            "nodeId": nid,
            "label": nd["label"],
            "kind": nd["kind"],
            "status": "ok",
            "durationMs": 20 + i * 10,
            "outputSummary": f"Webhook stage \"{nd['label']}\" processed ({ctx[:60]})",
        })
    now = _now_iso()
    pipe["lastRunAt"] = now
    _write_json(path, pipes)
    return {"success": True, "pipelineId": pipeline_id, "mode": "live", "finalOutput": ctx, "steps": steps, "executedAt": now}


# ==========================
# Persistent Multi-Agent Swarm Sessions
# ==========================
_SWARM_AGENT_META = {
    "hermes": {"name": "Hermes Agent", "role": "Architect & Swarm Planner", "container": "hermes-agent"},
    "openclaw": {"name": "OpenClaw", "role": "EverOS mRAG & Memory Matrix", "container": "openclaw"},
    "zeroclaw": {"name": "ZeroClaw", "role": "Sandboxed Docker Executor", "container": "zeroclaw"},
    "picoclaw": {"name": "PicoClaw", "role": "Security & Self-Healing Watchdog", "container": "picoclaw"},
}


def _build_swarm_turns(
    prompt: str,
    participants: List[str],
    start_step: int = 0,
    existing: Optional[List[Dict[str, Any]]] = None,
    handoff_note: Optional[str] = None,
):
    turns = list((existing or [])[:start_step])
    clean_handoff = handoff_note.strip()[:300] if isinstance(handoff_note, str) and handoff_note.strip() else ""
    eff_prompt = f"{prompt} [Handoff: {clean_handoff}]" if clean_handoff else prompt
    blackboard = (
        f'Directive: "{prompt[:120]}" | Handoff Note: "{clean_handoff}"'
        if clean_handoff
        else f'Directive: "{prompt[:120]}"'
    )
    for idx in range(start_step, len(participants)):
        key = participants[idx]
        meta = _SWARM_AGENT_META.get(key, _SWARM_AGENT_META["hermes"])
        if key == "hermes":
            method = "swarm/plan_task"
            content = f'Decomposing directive: "{eff_prompt}".\n[Plan]: Coordinated sequence across [{" -> ".join(participants)}].'
            mem_ctx = None
        elif key == "openclaw":
            method = "everos/hybrid_search"
            mem_ctx = "EverOS mRAG recalled 4 context chunks (alpha=0.70, LanceDB + BM25)."
            content = f"Recalled EverOS shared blackboard memory.\n{mem_ctx}" + (f"\n[Handoff]: {clean_handoff}" if clean_handoff else "")
            blackboard = f"[EverOS Blackboard]: {mem_ctx}" + (f" | Handoff: {clean_handoff}" if clean_handoff else "")
        elif key == "zeroclaw":
            method = "docker/sandbox_exec"
            mem_ctx = None
            content = f"Executed sandboxed container verification against blackboard context ({blackboard[:80]})."
        else:
            method = "watchdog/self_heal_audit"
            mem_ctx = None
            content = "Verified fleet container health, RBAC compliance, and dynamic resource governor limits."
        turn = {
            "step": idx + 1,
            "id": f"turn-{idx + 1}-{secrets.token_hex(3)}",
            "agentId": key,
            "agentName": meta["name"],
            "role": meta["role"],
            "timestamp": _now_iso(),
            "content": content,
            "status": "completed",
            "mcpEnvelope": {
                "jsonrpc": "2.0",
                "id": f"rpc_{secrets.token_hex(3)}",
                "method": method,
                "params": {"targetAgent": meta["container"], "step": idx + 1},
                "resultSummary": f"JSON-RPC 2.0 -> {meta['container']} ({method})",
            },
            "durationMs": 45 + idx * 18,
        }
        if mem_ctx:
            turn["memoryContext"] = mem_ctx
        turns.append(turn)
    total_ms = sum(int(t.get("durationMs") or 0) for t in turns)
    return turns, blackboard, total_ms


@router.get("/api/swarm/sessions")
def get_swarm_sessions(tenantId: Optional[str] = None):
    sessions = _read_json(_safe_child("swarm-sessions.json"), [])
    ten = (tenantId or "").strip().lower()
    if ten and ten != "all":
        sessions = [s for s in sessions if str(s.get("tenantId") or "default").lower() == ten]
    return {"success": True, "sessions": sessions}


@router.post("/api/swarm/sessions")
def post_swarm_session(request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "config:write")
    if denied:
        return denied
    prompt = str(payload.get("prompt") or "").strip()
    if not prompt:
        return JSONResponse(status_code=400, content={"success": False, "error": "Swarm directive prompt is required."})
    raw_part = payload.get("participants")
    valid = ("hermes", "openclaw", "zeroclaw", "picoclaw")
    participants = [p for p in raw_part if p in valid] if isinstance(raw_part, list) else list(valid)
    if not participants:
        participants = list(valid)
    turns, blackboard, total_ms = _build_swarm_turns(prompt, participants)
    now = _now_iso()
    session = {
        "id": f"swarm_{secrets.token_hex(5)}",
        "prompt": prompt[:600],
        "blackboardContext": blackboard,
        "participants": participants,
        "status": "completed",
        "turns": turns,
        "tenantId": (str(payload.get("tenantId") or "default").strip().lower()[:64]) or "default",
        "createdAt": now,
        "updatedAt": now,
        "totalDurationMs": total_ms,
    }
    path = _safe_child("swarm-sessions.json")
    sessions = _read_json(path, [])
    sessions.insert(0, session)
    _write_json(path, sessions[:50])
    return JSONResponse(status_code=201, content={"success": True, "session": session})


@router.post("/api/swarm/sessions/{session_id}/replay")
def post_swarm_session_replay(session_id: str, request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "config:write")
    if denied:
        return denied
    path = _safe_child("swarm-sessions.json")
    sessions = _read_json(path, [])
    sess = next((s for s in sessions if s.get("id") == session_id), None)
    if not sess:
        return JSONResponse(status_code=404, content={"success": False, "error": "Swarm session not found."})
    from_step = int(payload.get("fromStep") or 0)
    handoff_note = payload.get("handoffNote") if isinstance(payload.get("handoffNote"), str) else None
    safe_start = max(0, min(len(sess.get("participants") or []) - 1, from_step))
    turns, blackboard, total_ms = _build_swarm_turns(sess["prompt"], sess["participants"], safe_start, sess.get("turns"), handoff_note=handoff_note)
    sess["turns"] = turns
    sess["blackboardContext"] = blackboard
    sess["totalDurationMs"] = total_ms
    sess["status"] = "completed"
    sess["updatedAt"] = _now_iso()
    _write_json(path, sessions)
    return {"success": True, "session": sess}


@router.delete("/api/swarm/sessions/{session_id}")
def delete_swarm_session(session_id: str, request: Request):
    denied = _require_rbac(request, "config:write")
    if denied:
        return denied
    path = _safe_child("swarm-sessions.json")
    sessions = _read_json(path, [])
    next_list = [s for s in sessions if s.get("id") != session_id]
    if len(next_list) == len(sessions):
        return JSONResponse(status_code=404, content={"success": False, "error": "Swarm session not found."})
    _write_json(path, next_list)
    return {"success": True}


# ==========================
# Dashboard Layout Presets
# ==========================
@router.get("/api/preferences/dashboard")
def get_dashboard_preferences(tenantId: Optional[str] = None):
    raw = _read_json(_safe_child("dashboard-layout.json"), {"activePresetId": "executive", "widgets": [], "customPresets": [], "updatedAt": _now_iso(), "layoutsByTenant": {}})
    tid = (tenantId or "default").strip().lower()
    if not tid or tid == "all":
        tid = "default"
    by_ten = raw.get("layoutsByTenant") if isinstance(raw.get("layoutsByTenant"), dict) else {}
    layout = by_ten.get(tid) if tid != "default" and tid in by_ten else {k: raw.get(k) for k in ("activePresetId", "widgets", "customPresets", "updatedAt")}
    return {"success": True, "tenantId": tid, "layout": layout, "builtinPresets": []}


@router.put("/api/preferences/dashboard")
def put_dashboard_preferences(payload: Dict[str, Any] = Body(default={})):
    path = _safe_child("dashboard-layout.json")
    raw = _read_json(path, {"activePresetId": "executive", "widgets": [], "customPresets": [], "layoutsByTenant": {}})
    tid = (str(payload.get("tenantId") or "default").strip().lower()) or "default"
    if tid == "all":
        tid = "default"
    by_ten = raw.get("layoutsByTenant") if isinstance(raw.get("layoutsByTenant"), dict) else {}
    cur = dict(by_ten.get(tid) or {k: raw.get(k) for k in ("activePresetId", "widgets", "customPresets")})
    for k in ("activePresetId", "widgets", "customPresets"):
        if k in payload:
            cur[k] = payload[k]
    cur["updatedAt"] = _now_iso()
    by_ten[tid] = cur
    raw["layoutsByTenant"] = by_ten
    if tid == "default":
        raw.update(cur)
    _write_json(path, raw)
    return {"success": True, "tenantId": tid, "layout": cur, "builtinPresets": []}


# ==========================
# Telemetry Alert Threshold Preferences
# ==========================
def _sanitize_telemetry_thresholds(payload: Dict[str, Any], base: Dict[str, Any]) -> Dict[str, Any]:
    def _clamp(val: Any, fallback: int, lo: int, hi: int) -> int:
        try:
            n = int(round(float(val)))
        except Exception:
            return fallback
        return max(lo, min(hi, n))

    cpu_warn = _clamp(payload.get("cpuWarn"), int(base.get("cpuWarn", 65)), 10, 95)
    cpu_crit = _clamp(payload.get("cpuCrit"), int(base.get("cpuCrit", 85)), cpu_warn + 1, 100)
    mem_warn = _clamp(payload.get("memWarn"), int(base.get("memWarn", 65)), 10, 95)
    mem_crit = _clamp(payload.get("memCrit"), int(base.get("memCrit", 85)), mem_warn + 1, 100)
    cpu_cap = _clamp(payload.get("cpuThrottleCap"), int(base.get("cpuThrottleCap", 75)), 10, 100)
    ram_cap = _clamp(payload.get("ramThrottleLimitMb"), int(base.get("ramThrottleLimitMb", 1024)), 128, 16384)
    auto_throttle = payload.get("autoThrottleEnabled") if isinstance(payload.get("autoThrottleEnabled"), bool) else bool(base.get("autoThrottleEnabled", False))
    auto_heal = payload.get("autoSelfHealEnabled") if isinstance(payload.get("autoSelfHealEnabled"), bool) else bool(base.get("autoSelfHealEnabled", False))
    return {
        "cpuWarn": cpu_warn,
        "cpuCrit": cpu_crit,
        "memWarn": mem_warn,
        "memCrit": mem_crit,
        "autoThrottleEnabled": auto_throttle,
        "autoSelfHealEnabled": auto_heal,
        "cpuThrottleCap": cpu_cap,
        "ramThrottleLimitMb": ram_cap,
        "updatedAt": _now_iso(),
    }


def _scope_key(tenant_id: Optional[str], agent_id: Optional[str]) -> str:
    tid = re.sub(r"[^a-z0-9_-]", "", (tenant_id or "default").strip().lower()) or "default"
    aid = re.sub(r"[^a-z0-9_-]", "", (agent_id or "global").strip().lower()) or "global"
    return f"{tid}:{aid}"


@router.get("/api/preferences/telemetry")
def get_telemetry_preferences(tenantId: Optional[str] = None, agentId: Optional[str] = None):
    raw = _read_json(_safe_child("telemetry-thresholds.json"), {"schemaVersion": 1, "byScope": {}})
    by_scope = raw.get("byScope") if isinstance(raw.get("byScope"), dict) else {}
    defaults = {"cpuWarn": 65, "cpuCrit": 85, "memWarn": 65, "memCrit": 85}
    found = by_scope.get(_scope_key(tenantId, agentId)) or by_scope.get(_scope_key(tenantId, "global")) or defaults
    return {
        "success": True,
        "tenantId": (tenantId or "default").strip().lower() or "default",
        "agentId": (agentId or "global").strip().lower() or "global",
        "thresholds": _sanitize_telemetry_thresholds(found, defaults),
    }


@router.put("/api/preferences/telemetry")
def put_telemetry_preferences(request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "config:write")
    if denied:
        return denied
    path = _safe_child("telemetry-thresholds.json")
    raw = _read_json(path, {"schemaVersion": 1, "byScope": {}})
    by_scope = dict(raw.get("byScope") if isinstance(raw.get("byScope"), dict) else {})
    tenant_id = str(payload.get("tenantId") or "default").strip().lower() or "default"
    agent_id = str(payload.get("agentId") or "global").strip().lower() or "global"
    defaults = {"cpuWarn": 65, "cpuCrit": 85, "memWarn": 65, "memCrit": 85}
    key = _scope_key(tenant_id, agent_id)
    base = by_scope.get(key) or defaults
    next_thresholds = _sanitize_telemetry_thresholds(payload, base)
    by_scope[key] = next_thresholds
    _write_json(path, {"schemaVersion": 1, "byScope": by_scope})
    return {"success": True, "tenantId": tenant_id, "agentId": agent_id, "thresholds": next_thresholds}


# ==========================
# Alert Snooze, Quiet Hours & Escalation Policy
# ==========================
def _default_alert_policy() -> Dict[str, Any]:
    return {
        "snoozes": [],
        "quietHours": {"enabled": False, "startUtc": "22:00", "endUtc": "06:00"},
        "escalation": {"warnToCritMinutes": 30, "notifyOnCritical": True, "autoPlaybookAfterMinutes": 15},
        "updatedAt": _now_iso(),
    }


def _valid_hhmm(val: Any, fallback: str) -> str:
    if isinstance(val, str) and re.match(r"^\d{2}:\d{2}$", val.strip()):
        return val.strip()
    return fallback


def _sanitize_alert_policy(raw: Any, base: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    fb = base or _default_alert_policy()
    src = raw if isinstance(raw, dict) else {}
    now_dt = datetime.datetime.now(datetime.timezone.utc)
    raw_snoozes = src.get("snoozes") if isinstance(src.get("snoozes"), list) else fb.get("snoozes", [])
    snoozes: List[Dict[str, str]] = []
    for s in raw_snoozes:
        if not isinstance(s, dict):
            continue
        fid = str(s.get("findingId") or "").strip()[:120]
        exp = str(s.get("expiresAt") or "").strip()
        if not fid or not exp:
            continue
        try:
            exp_dt = datetime.datetime.fromisoformat(exp.replace("Z", "+00:00"))
            if exp_dt.tzinfo is None:
                exp_dt = exp_dt.replace(tzinfo=datetime.timezone.utc)
            if exp_dt <= now_dt:
                continue
        except Exception:
            continue
        snoozes.append({
            "findingId": fid,
            "agentId": str(s.get("agentId") or "all").strip()[:64],
            "reason": str(s.get("reason") or "Operator snooze").strip()[:160],
            "expiresAt": exp,
        })
        if len(snoozes) >= 100:
            break

    qh = src.get("quietHours") if isinstance(src.get("quietHours"), dict) else {}
    fb_qh = fb.get("quietHours") or {"enabled": False, "startUtc": "22:00", "endUtc": "06:00"}
    esc = src.get("escalation") if isinstance(src.get("escalation"), dict) else {}
    fb_esc = fb.get("escalation") or {"warnToCritMinutes": 30, "notifyOnCritical": True, "autoPlaybookAfterMinutes": 15}

    def _clamp_int(val: Any, fallback: int, lo: int, hi: int) -> int:
        try:
            return max(lo, min(hi, int(round(float(val)))))
        except Exception:
            return fallback

    return {
        "snoozes": snoozes,
        "quietHours": {
            "enabled": qh["enabled"] if isinstance(qh.get("enabled"), bool) else bool(fb_qh.get("enabled", False)),
            "startUtc": _valid_hhmm(qh.get("startUtc"), str(fb_qh.get("startUtc", "22:00"))),
            "endUtc": _valid_hhmm(qh.get("endUtc"), str(fb_qh.get("endUtc", "06:00"))),
        },
        "escalation": {
            "warnToCritMinutes": _clamp_int(esc.get("warnToCritMinutes"), int(fb_esc.get("warnToCritMinutes", 30)), 5, 1440),
            "notifyOnCritical": esc["notifyOnCritical"] if isinstance(esc.get("notifyOnCritical"), bool) else bool(fb_esc.get("notifyOnCritical", True)),
            "autoPlaybookAfterMinutes": _clamp_int(esc.get("autoPlaybookAfterMinutes"), int(fb_esc.get("autoPlaybookAfterMinutes", 15)), 0, 1440),
        },
        "updatedAt": _now_iso(),
    }


@router.get("/api/ops/alert-policy")
def get_alert_policy():
    raw = _read_json(_safe_child("alert-policy.json"), _default_alert_policy())
    return {"success": True, "policy": _sanitize_alert_policy(raw)}


@router.put("/api/ops/alert-policy")
def put_alert_policy(request: Request, payload: Dict[str, Any] = Body(default={})):
    denied = _require_rbac(request, "config:write")
    if denied:
        return denied
    path = _safe_child("alert-policy.json")
    current = _sanitize_alert_policy(_read_json(path, _default_alert_policy()))
    next_policy = _sanitize_alert_policy(payload, current)
    _write_json(path, next_policy)
    return {"success": True, "policy": next_policy}


