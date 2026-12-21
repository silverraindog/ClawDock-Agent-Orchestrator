"""FastAPI router for reading and clearing the persistent local audit trail."""

from __future__ import annotations

from typing import Optional

from fastapi import APIRouter
from starlette.responses import JSONResponse

from audit_log import clear_audit_logs, query_audit_logs
from security_middleware import is_api_token_guard_enabled

router = APIRouter()


@router.get("/api/audit-logs")
def get_audit_logs(category: Optional[str] = None, target: Optional[str] = None, tenantId: Optional[str] = None, limit: int = 200):
    result = query_audit_logs(category=category, target=target, tenant_id=tenantId, limit=limit)
    return JSONResponse(
        content={
            "success": True,
            "logs": result["logs"],
            "total": result["total"],
            "filePath": result["filePath"],
            "tokenGuardEnabled": is_api_token_guard_enabled(),
        },
        headers={"Cache-Control": "no-store"},
    )


@router.delete("/api/audit-logs")
def delete_audit_logs():
    clear_audit_logs()
    return JSONResponse(
        content={
            "success": True,
            "logs": [],
            "total": 0,
        },
        headers={"Cache-Control": "no-store"},
    )
