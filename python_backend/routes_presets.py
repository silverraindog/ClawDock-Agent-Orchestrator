"""Modular FastAPI router exposing saved configuration presets CRUD backed by persistence."""

from __future__ import annotations

import json
import os
from pathlib import Path
from typing import Any, Dict, List

from fastapi import APIRouter, Request
from starlette.responses import JSONResponse

router = APIRouter(tags=["presets"])

_UNSAFE_KEYS = {"__proto__", "constructor", "prototype"}
_MAX_PRESETS = 200


def _sanitize_value(value: Any) -> Any:
    if isinstance(value, list):
        return [_sanitize_value(item) for item in value]
    if isinstance(value, dict):
        return {
            str(k): _sanitize_value(v)
            for k, v in value.items()
            if str(k) not in _UNSAFE_KEYS
        }
    return value


def _fallback_persistence_path() -> Path:
    base = Path(os.environ.get("CONFIG_STORE_DIR", "/tmp/clawdock_configs")).resolve()
    base.mkdir(parents=True, exist_ok=True)
    return base / "clawdock_persistence.json"


def _load_persistence(request: Request) -> Dict[str, Any]:
    reader = getattr(request.app.state, "read_persistence", None)
    if callable(reader):
        data = reader()
        return data if isinstance(data, dict) else {}
    target = _fallback_persistence_path()
    if target.is_file():
        try:
            loaded = json.loads(target.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                return loaded
        except Exception:
            pass
    return {}


def _save_persistence(request: Request, data: Dict[str, Any], context_label: str) -> None:
    writer = getattr(request.app.state, "write_persistence", None)
    if callable(writer):
        writer(data, context_label)
        return
    target = _fallback_persistence_path()
    target.write_text(json.dumps(data, indent=2), encoding="utf-8")


@router.get("/api/presets")
def list_presets(request: Request) -> Any:
    try:
        current = _load_persistence(request)
        presets = current.get("presets")
        if not isinstance(presets, list):
            presets = []
        return {"success": True, "presets": presets, "count": len(presets)}
    except Exception as exc:
        return JSONResponse(status_code=500, content={"success": False, "error": str(exc)})


@router.post("/api/presets")
async def save_presets(request: Request) -> Any:
    try:
        try:
            body = await request.json()
        except Exception:
            body = {}
        if not isinstance(body, dict):
            body = {}

        current = _load_persistence(request)
        presets_payload = body.get("presets")
        preset_payload = body.get("preset")

        if isinstance(presets_payload, list):
            cleaned: List[Dict[str, Any]] = [
                _sanitize_value(item)
                for item in presets_payload
                if isinstance(item, dict) and isinstance(item.get("id"), str) and item["id"].strip()
            ][:_MAX_PRESETS]
            current["presets"] = cleaned
            _save_persistence(request, current, "api_presets_replace")
            return {
                "success": True,
                "presets": cleaned,
                "message": "All presets updated in persistence.json",
            }

        if isinstance(preset_payload, dict) and isinstance(preset_payload.get("id"), str) and preset_payload["id"].strip():
            cleaned_preset = _sanitize_value(preset_payload)
            existing = list(current.get("presets")) if isinstance(current.get("presets"), list) else []
            replaced = False
            for idx, item in enumerate(existing):
                if isinstance(item, dict) and item.get("id") == cleaned_preset["id"]:
                    existing[idx] = cleaned_preset
                    replaced = True
                    break
            if not replaced:
                existing.insert(0, cleaned_preset)
            current["presets"] = existing[:_MAX_PRESETS]
            _save_persistence(request, current, "api_presets_upsert")
            return {
                "success": True,
                "preset": cleaned_preset,
                "presets": current["presets"],
                "message": "Preset snapshot saved to persistence.json",
            }

        return JSONResponse(status_code=400, content={"success": False, "error": "Invalid preset payload"})
    except Exception as exc:
        return JSONResponse(status_code=500, content={"success": False, "error": str(exc)})


@router.delete("/api/presets/{preset_id}")
def delete_preset(preset_id: str, request: Request) -> Any:
    try:
        target_id = (preset_id or "").strip()
        if not target_id:
            return JSONResponse(status_code=400, content={"success": False, "error": "Preset id is required"})
        current = _load_persistence(request)
        existing = current.get("presets")
        if isinstance(existing, list):
            current["presets"] = [
                item for item in existing if not (isinstance(item, dict) and item.get("id") == target_id)
            ]
            _save_persistence(request, current, "api_presets_delete")
        else:
            current["presets"] = []
        return {
            "success": True,
            "message": f"Preset {target_id} removed from persistence.json",
            "presets": current["presets"],
        }
    except Exception as exc:
        return JSONResponse(status_code=500, content={"success": False, "error": str(exc)})
