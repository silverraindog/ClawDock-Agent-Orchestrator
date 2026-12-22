"""Shared clawdock_persistence.json read/merge/write and gateway audit helpers."""

from __future__ import annotations

import json
import os
from typing import Any, Dict, List


def _m():
    import main

    return main


def _is_dir_writable_or_creatable_py(path: str) -> bool:
    return _m()._is_dir_writable_or_creatable_py(path)


def convert_legacy_version_to_int(value: Any, default: int = 1) -> int:
    return _m().convert_legacy_version_to_int(value, default=default)


def sanitize_pre_save_payload(*args: Any, **kwargs: Any):
    return _m().sanitize_pre_save_payload(*args, **kwargs)


class _MainLoggerProxy:
    def __getattr__(self, name: str):
        return getattr(_m().logger, name)


logger = _MainLoggerProxy()

def _default_persistence_file() -> str:
    return _m().PERSISTENCE_FILE


def get_persistence_target_paths() -> List[str]:
    paths: List[str] = []
    primary = os.path.abspath(_default_persistence_file())
    if _is_dir_writable_or_creatable_py(os.path.dirname(primary)):
        paths.append(primary)
    for extra_dir in ["/data/clawdock", os.path.join("data", "clawdock")]:
        if not _is_dir_writable_or_creatable_py(extra_dir):
            continue
        candidate = os.path.abspath(os.path.join(extra_dir, "persistence.json"))
        if candidate not in paths:
            paths.append(candidate)
    if not paths:
        paths.append(primary)
    return paths


def read_persistence_all() -> Dict[str, Any]:
    read_candidates = list(get_persistence_target_paths())
    for fallback_dir in ["/data/clawdock", os.path.join("data", "clawdock")]:
        cand = os.path.abspath(os.path.join(fallback_dir, "persistence.json"))
        if cand not in read_candidates:
            read_candidates.append(cand)
    for p_file in read_candidates:
        if os.path.isfile(p_file):
            try:
                with open(p_file, "r", encoding="utf-8") as f:
                    loaded = json.load(f)
                if isinstance(loaded, dict):
                    return loaded
            except Exception:
                pass
    return {}


def log_persistence_gateway_audit(phase: str, context_label: str, state: Dict[str, Any], paths: List[str]) -> None:
    top_gw = state.get("gateway") if isinstance(state.get("gateway"), dict) else {}
    oc_gw = ((state.get("configs") or {}).get("openclaw") or {}).get("gateway")
    oc_gw = oc_gw if isinstance(oc_gw, dict) else {}
    top_mode = top_gw.get("mode")
    oc_mode = oc_gw.get("mode")
    agent_keys = list((state.get("configs") or {}).keys()) if isinstance(state.get("configs"), dict) else []
    msg = (
        f'[Python Backend][Gateway Defensive Audit][{phase}] context="{context_label}" '
        f'paths={paths} topLevelGatewayMode={json.dumps(top_mode)} openclawConfigGatewayMode={json.dumps(oc_mode)} '
        f'configAgents={json.dumps(agent_keys)}'
    )
    if phase == "CLOBBER_PREVENTED" or (not top_mode and not oc_mode):
        logger.warning(msg)
    else:
        logger.info(msg)


def merge_persistence_safely(existing_input: Dict[str, Any], patch_input: Dict[str, Any], context_label: str):
    existing = json.loads(json.dumps(existing_input or {})) if isinstance(existing_input, dict) else {}
    patch = json.loads(json.dumps(patch_input or {})) if isinstance(patch_input, dict) else {}

    prev_top_gw = existing.get("gateway") if isinstance(existing.get("gateway"), dict) else None
    prev_oc_gw = ((existing.get("configs") or {}).get("openclaw") or {}).get("gateway")
    prev_oc_gw = prev_oc_gw if isinstance(prev_oc_gw, dict) else None

    prev_valid_mode = ""
    if prev_top_gw and isinstance(prev_top_gw.get("mode"), str) and prev_top_gw["mode"].strip():
        prev_valid_mode = prev_top_gw["mode"].strip()
    elif prev_oc_gw and isinstance(prev_oc_gw.get("mode"), str) and prev_oc_gw["mode"].strip():
        prev_valid_mode = prev_oc_gw["mode"].strip()

    next_data: Dict[str, Any] = {**existing, **patch}
    clobber_prevented = False

    if isinstance(patch.get("configs"), dict):
        existing_configs = existing.get("configs") if isinstance(existing.get("configs"), dict) else {}
        next_configs = {**existing_configs, **patch["configs"]}
        if isinstance(existing_configs.get("openclaw"), dict) and isinstance(next_configs.get("openclaw"), dict):
            merged_oc = {**existing_configs["openclaw"], **next_configs["openclaw"]}
            incoming_oc_gw = next_configs["openclaw"].get("gateway")
            if not isinstance(incoming_oc_gw, dict) or not str(incoming_oc_gw.get("mode") or "").strip():
                if prev_oc_gw or prev_top_gw:
                    merged_oc["gateway"] = {
                        **(prev_top_gw or {}),
                        **(prev_oc_gw or {}),
                        **(incoming_oc_gw if isinstance(incoming_oc_gw, dict) else {}),
                        "mode": prev_valid_mode or "local",
                    }
                    clobber_prevented = True
            next_configs["openclaw"] = merged_oc
        next_data["configs"] = next_configs

    if "gateway" in patch:
        incoming_top_gw = patch.get("gateway")
        if not isinstance(incoming_top_gw, dict) or not str(incoming_top_gw.get("mode") or "").strip():
            if prev_top_gw or prev_oc_gw:
                next_data["gateway"] = {
                    **(prev_oc_gw or {}),
                    **(prev_top_gw or {}),
                    **(incoming_top_gw if isinstance(incoming_top_gw, dict) else {}),
                    "mode": prev_valid_mode or "local",
                }
                clobber_prevented = True
        else:
            next_data["gateway"] = {**(prev_top_gw or {}), **incoming_top_gw}
    elif not next_data.get("gateway") and (prev_top_gw or ((next_data.get("configs") or {}).get("openclaw") or {}).get("gateway")):
        next_data["gateway"] = ((next_data.get("configs") or {}).get("openclaw") or {}).get("gateway") or prev_top_gw

    top_candidate = next_data.get("gateway") if isinstance(next_data.get("gateway"), dict) else None
    oc_candidate = ((next_data.get("configs") or {}).get("openclaw") or {}).get("gateway")
    oc_candidate = oc_candidate if isinstance(oc_candidate, dict) else None
    auth_gw = (
        (top_candidate if top_candidate and str(top_candidate.get("mode") or "").strip() else None)
        or (oc_candidate if oc_candidate and str(oc_candidate.get("mode") or "").strip() else None)
    )
    if auth_gw:
        next_data["gateway"] = auth_gw
        if not isinstance(next_data.get("configs"), dict):
            next_data["configs"] = {}
        existing_oc = next_data["configs"].get("openclaw") if isinstance(next_data["configs"].get("openclaw"), dict) else {"agentId": "openclaw"}
        next_data["configs"]["openclaw"] = {
            **existing_oc,
            "agentId": "openclaw",
            "gateway": {**(existing_oc.get("gateway") if isinstance(existing_oc.get("gateway"), dict) else {}), **auth_gw},
        }

    is_gw_write = bool(
        "gateway" in patch
        or isinstance(patch.get("configs"), dict) and "openclaw" in patch["configs"]
        or "gateway" in context_label.lower()
        or "openclaw" in context_label.lower()
    )
    if clobber_prevented:
        log_persistence_gateway_audit("CLOBBER_PREVENTED", context_label, next_data, get_persistence_target_paths())

    return next_data, is_gw_write, clobber_prevented


def _normalize_persistence_versions_and_secrets(data: Dict[str, Any]) -> Tuple[Dict[str, Any], List[str]]:
    sanitized, _modified, sec_fields = sanitize_pre_save_payload(data, "clawdock")
    if isinstance(sanitized, dict) and isinstance(sanitized.get("configs"), dict):
        for aid in ("picoclaw", "zeroclaw"):
            cfg = sanitized["configs"].get(aid)
            if isinstance(cfg, dict) and isinstance(cfg.get("version"), str):
                cfg["version"] = convert_legacy_version_to_int(cfg["version"], aid)
    return sanitized, sec_fields


def write_persistence_all(data: Dict[str, Any], context_label: str = "write_persistence_all", force_gateway_audit: bool = False) -> None:
    sanitized_data, sec_fields = _normalize_persistence_versions_and_secrets(data)
    target_paths = get_persistence_target_paths()
    should_audit = (
        force_gateway_audit
        or bool(sanitized_data.get("gateway") or ((sanitized_data.get("configs") or {}).get("openclaw") or {}).get("gateway"))
        or "gateway" in context_label.lower()
        or "openclaw" in context_label.lower()
    )
    if should_audit:
        log_persistence_gateway_audit("PRE_WRITE", context_label, read_persistence_all(), target_paths)
    serialized = json.dumps(sanitized_data, indent=2)
    for p_file in target_paths:
        try:
            os.makedirs(os.path.dirname(p_file), exist_ok=True)
            with open(p_file, "w", encoding="utf-8") as f:
                f.write(serialized)
        except Exception as exc:
            logger.warning("Failed writing persistence.json to %s: %s", p_file, exc)
    if sec_fields:
        try:
            _m().CONFIG_MIGRATOR.record_runtime_sanitization("persistence", target_paths[0] if target_paths else "persistence.json", sec_fields)
        except Exception:
            pass
    if should_audit:
        log_persistence_gateway_audit("POST_WRITE", context_label, read_persistence_all(), target_paths)

