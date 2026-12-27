"""OpenClaw and ZeroClaw configuration repair and doctor review routes."""

from typing import Any, Dict

from fastapi import APIRouter, Body, HTTPException

router = APIRouter()


def _m():
    import main

    return main


@router.post("/api/openclaw/repair/doctor/preview")
def preview_openclaw_doctor():
    m = _m()
    try:
        return m.openclaw_doctor.preview(m.docker_mgr, m.CONFIG_STORE_DIR)
    except Exception as exc:
        m.logger.error("OpenClaw doctor preview failed (%s); details returned to caller", type(exc).__name__)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/api/openclaw/repair/doctor/current")
def current_openclaw_doctor():
    return {"review": _m().openclaw_doctor.current()}


@router.post("/api/openclaw/repair/doctor/apply")
def apply_openclaw_doctor(body: Dict[str, Any] = Body(...)):
    m = _m()
    if body.get("confirmed") is not True or not isinstance(body.get("token"), str):
        raise HTTPException(status_code=400, detail="Explicit approval of the doctor report is required.")
    try:
        return m.openclaw_doctor.apply(m.docker_mgr, body["token"], True)
    except Exception as exc:
        m.logger.error("OpenClaw doctor fix failed (%s); details returned to caller", type(exc).__name__)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.post("/api/openclaw/repair/doctor/cancel")
def cancel_openclaw_doctor(body: Dict[str, Any] = Body(...)):
    m = _m()
    if not isinstance(body.get("token"), str):
        raise HTTPException(status_code=400, detail="The doctor review token is required.")
    try:
        return m.openclaw_doctor.cancel(m.docker_mgr, body["token"])
    except Exception as exc:
        m.logger.error("OpenClaw doctor cancellation failed (%s); details returned to caller", type(exc).__name__)
        raise HTTPException(status_code=502, detail=str(exc)) from exc


@router.get("/api/zeroclaw/repair/sources")
def zeroclaw_repair_sources():
    m = _m()
    try:
        return {"sources": m.zeroclaw_repair.list_sources()}
    except m.zeroclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@router.get("/api/zeroclaw/repair/source")
def zeroclaw_repair_source(name: str = "config.toml"):
    m = _m()
    try:
        return m.zeroclaw_repair.read_source(name)
    except m.zeroclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@router.post("/api/zeroclaw/repair/preview")
def zeroclaw_repair_preview(payload: Dict[str, Any] = Body(...)):
    m = _m()
    if not isinstance(payload.get("content"), str):
        raise HTTPException(status_code=400, detail="Configuration content is required.")
    try:
        return m.zeroclaw_repair.preview(m.docker_mgr, payload["content"])
    except m.zeroclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@router.post("/api/zeroclaw/repair/apply")
def zeroclaw_repair_apply(payload: Dict[str, Any] = Body(...)):
    m = _m()
    if payload.get("confirmed") is not True or not isinstance(payload.get("token"), str):
        raise HTTPException(status_code=400, detail="A preview token and explicit confirmation are required.")
    try:
        return m.zeroclaw_repair.apply(payload["token"])
    except m.zeroclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@router.get("/api/zeroclaw/repair/form")
def zeroclaw_config_form():
    m = _m()
    try:
        return m.zeroclaw_repair.form()
    except m.zeroclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@router.post("/api/zeroclaw/repair/form")
def zeroclaw_config_form_save(payload: Dict[str, Any] = Body(...)):
    m = _m()
    revision = payload.get("revision")
    changes = payload.get("changes")
    provider = payload.get("provider")
    mcp_servers = payload.get("mcpServers")
    restart = payload.get("restart", False)
    if (
        not isinstance(revision, str)
        or not isinstance(changes, dict)
        or not isinstance(restart, bool)
        or (provider is not None and not isinstance(provider, str))
        or (mcp_servers is not None and not isinstance(mcp_servers, list))
    ):
        raise HTTPException(status_code=400, detail="A revision, changes object and boolean restart are required.")
    try:
        if mcp_servers is None:
            result = m.zeroclaw_repair.save_form(m.docker_mgr, revision, changes, provider)
        else:
            result = m.zeroclaw_repair.save_form(m.docker_mgr, revision, changes, provider, mcp_servers)
    except m.zeroclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc
    if restart:
        restart_result = m.docker_mgr.restart_container("zeroclaw")
        if not restart_result.get("success") or not restart_result.get("containerRestarted", restart_result.get("restarted", False)):
            raise HTTPException(
                status_code=502,
                detail="Configuration was saved, but ZeroClaw did not restart. Reload before retrying.",
            )
        result["message"] = "Configuration saved and ZeroClaw restarted."
    return result


@router.get("/api/openclaw/repair/sources")
def openclaw_repair_sources():
    m = _m()
    try:
        return {"sources": m.openclaw_repair.list_sources()}
    except m.openclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@router.get("/api/openclaw/repair/source")
def openclaw_repair_source(name: str = "openclaw.json"):
    m = _m()
    try:
        return m.openclaw_repair.read_source(name)
    except m.openclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@router.post("/api/openclaw/repair/preview")
def openclaw_repair_preview(payload: Dict[str, Any] = Body(...)):
    m = _m()
    if not isinstance(payload.get("content"), str):
        raise HTTPException(status_code=400, detail="Configuration content is required.")
    try:
        return m.openclaw_repair.preview(m.docker_mgr, payload["content"])
    except m.openclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc


@router.post("/api/openclaw/repair/apply")
def openclaw_repair_apply(payload: Dict[str, Any] = Body(...)):
    m = _m()
    if payload.get("confirmed") is not True or not isinstance(payload.get("token"), str):
        raise HTTPException(status_code=400, detail="A preview token and explicit confirmation are required.")
    try:
        return m.openclaw_repair.apply(payload["token"])
    except m.openclaw_repair.RepairError as exc:
        raise HTTPException(status_code=exc.status, detail=str(exc)) from exc
