"""Modular FastAPI router exposing config pre-flight validation and backend parity diagnostics."""

from __future__ import annotations

from datetime import datetime, timezone
from typing import Any, Dict, List

from fastapi import APIRouter, HTTPException, Request

try:
    from .config_preflight import VALID_AGENTS, is_supported_agent_id, run_config_preflight
    from .host_readiness import inspect_host_readiness
except ImportError:
    from config_preflight import VALID_AGENTS, is_supported_agent_id, run_config_preflight
    from host_readiness import inspect_host_readiness

router = APIRouter(tags=["preflight", "parity"])


@router.get("/api/setup/host-status")
async def api_setup_host_status() -> Dict[str, Any]:
    """Inspect Docker socket, /opt/bots/home bind dirs, everos.toml file status, and env secret presence."""
    return inspect_host_readiness()


@router.post("/api/agents/{agent_id}/config/preflight")
async def api_config_preflight(agent_id: str, request: Request) -> Dict[str, Any]:
    """Validate an agent config payload before saving or restarting a container."""
    if not is_supported_agent_id(agent_id):
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported agentId '{agent_id}'. Expected one of: {', '.join(sorted(VALID_AGENTS))}.",
        )
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    config = body.get("config") if isinstance(body.get("config"), dict) else body
    manual_native = body.get("manualNativeContent")
    if not isinstance(manual_native, str):
        manual_native = None

    return run_config_preflight(
        agent_id=agent_id,
        config=config,
        manual_native_content=manual_native,
        source="python",
    )


@router.post("/api/fleet/preflight")
async def api_fleet_preflight(request: Request) -> Dict[str, Any]:
    """Evaluate all four agent configs side by side for blockers and warnings."""
    try:
        body = await request.json()
    except Exception:
        body = {}
    if not isinstance(body, dict):
        body = {}

    configs_map = body.get("configs") if isinstance(body.get("configs"), dict) else body
    reports: Dict[str, Any] = {}
    total_blockers = 0
    total_warnings = 0

    for agent_id in sorted(VALID_AGENTS):
        cfg = configs_map.get(agent_id) if isinstance(configs_map.get(agent_id), dict) else {}
        report = run_config_preflight(agent_id=agent_id, config=cfg, source="python")
        reports[agent_id] = report
        total_blockers += len(report["blockers"])
        total_warnings += len(report["warnings"])

    return {
        "source": "python",
        "ok": total_blockers == 0 and total_warnings == 0,
        "canProceedAll": total_blockers == 0,
        "totalBlockers": total_blockers,
        "totalWarnings": total_warnings,
        "reports": reports,
        "checkedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }


@router.get("/api/system/parity")
async def api_system_parity(request: Request) -> Dict[str, Any]:
    """Return registered FastAPI route summary and supported agents for parity checks."""
    route_entries: List[str] = []
    app = request.app
    for route in getattr(app, "routes", []):
        path = getattr(route, "path", None)
        methods = getattr(route, "methods", None)
        if not path or not path.startswith("/api/"):
            continue
        if methods:
            for method in sorted(methods):
                if method in {"HEAD", "OPTIONS"}:
                    continue
                route_entries.append(f"{method} {path}")
        else:
            route_entries.append(f"ANY {path}")

    route_entries = sorted(set(route_entries))
    return {
        "backend": "python-fastapi",
        "agents": sorted(VALID_AGENTS),
        "routers": ["routes_preflight", "routes_presets", "routes_everos", "routes_mcp", "routes_parity"],
        "routeCount": len(route_entries),
        "routes": route_entries,
        "preflightSupported": True,
        "fleetPreflightSupported": True,
        "checkedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }
