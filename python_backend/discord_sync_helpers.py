"""Discord webhook, bot token, and native TOML/JSON secret synchronization helpers."""

from __future__ import annotations

import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlsplit

import env_files


def _m():
    import main

    return main


def read_persistence_all() -> Dict[str, Any]:
    return _m().read_persistence_all()


def _is_unresolved_env_placeholder_py(value: Any) -> bool:
    return _m()._is_unresolved_env_placeholder_py(value)


class _MainLoggerProxy:
    def __getattr__(self, name: str):
        return getattr(_m().logger, name)


logger = _MainLoggerProxy()

DISCORD_WEBHOOK_ALLOWED_HOSTS = {
    "discord.com",
    "ptb.discord.com",
    "canary.discord.com",
    "discordapp.com",
}
DISCORD_WEBHOOK_PATH_RE = re.compile(
    r"^/api/(?:v\d{1,2}/)?webhooks/(\d{15,22})/([A-Za-z0-9._-]{20,120})/?$"
)
_DISCORD_TEST_AGENT_IDS = {"hermes-agent", "openclaw", "zeroclaw", "picoclaw"}
_DISCORD_SNOWFLAKE_RE = re.compile(r"^\d{15,22}$")
_TOML_SECTION_HEADER_RE = re.compile(r"^\s*\[([^\]]+)\]\s*(?:#.*)?$")
_TOML_KEY_ASSIGN_RE = re.compile(r"^\s*([A-Za-z0-9_-]+)\s*=")
_ZEROCLAW_DISCORD_MANAGED_KEYS = {
    "enabled",
    "bot_token",
    "guild_ids",
    "guild_id",
    "channel_ids",
    "mention_only",
    "require_mention",
    "allowed_users",
}


def _resolve_saved_hermes_webhook_url() -> str:
    catalog = env_files.catalog()
    for candidate_id in ("hermes-home", "hermes-dot-env", "hermes-compose"):
        entry = catalog.get(candidate_id)
        if not entry:
            continue
        try:
            raw_bytes = env_files._read(entry["path"])
            if not raw_bytes:
                continue
            for raw_line in env_files._split(env_files._decode(raw_bytes)):
                parsed = env_files._parse(raw_line)
                if parsed and parsed.get("enabled") and parsed.get("key") == "DISCORD_WEBHOOK_URL":
                    val = str(parsed.get("value") or "").strip()
                    if val:
                        return val
        except Exception:
            continue

    try:
        persisted = read_persistence_all()
        cfg_url = (
            ((persisted.get("configs") or {}).get("hermes-agent") or {})
            .get("channels", {})
            .get("discord", {})
            .get("webhookUrl", "")
        )
        if isinstance(cfg_url, str) and cfg_url.strip() and cfg_url.strip() != env_files.MASK:
            return cfg_url.strip()
    except Exception:
        pass

    return os.environ.get("DISCORD_WEBHOOK_URL", "").strip()


def _validate_discord_webhook_url(raw_url: str) -> Dict[str, Any]:
    trimmed = (raw_url or "").strip()
    if not trimmed:
        return {
            "valid": False,
            "error": "No Discord webhook URL configured. Enter a webhook URL or save DISCORD_WEBHOOK_URL first.",
        }
    try:
        parsed = urlsplit(trimmed)
    except ValueError:
        return {
            "valid": False,
            "error": "Invalid Discord webhook URL format. Expected https://discord.com/api/webhooks/<id>/<token>.",
        }

    hostname = (parsed.hostname or "").lower()
    raw_path = parsed.path or ""
    try:
        port = parsed.port
    except ValueError:
        return {"valid": False, "error": "Invalid Discord webhook port."}

    if (
        parsed.scheme.lower() != "https"
        or parsed.username
        or parsed.password
        or (port is not None and port != 443)
        or hostname not in DISCORD_WEBHOOK_ALLOWED_HOSTS
        or ".." in raw_path
        or "\\" in raw_path
    ):
        return {
            "valid": False,
            "error": "Webhook URL must use HTTPS on an official Discord host (discord.com, ptb.discord.com, canary.discord.com, or discordapp.com).",
        }

    path_match = DISCORD_WEBHOOK_PATH_RE.match(raw_path)
    if not path_match:
        return {
            "valid": False,
            "error": "Webhook URL path must match /api/webhooks/<webhook_id>/<webhook_token>.",
        }

    webhook_id = path_match.group(1)
    normalized_path = raw_path.rstrip("/")
    handshake_url = f"https://{hostname}{normalized_path}"
    target_url = f"{handshake_url}?wait=true"
    masked_target = f"https://{hostname}/api/webhooks/{webhook_id}/****"
    return {
        "valid": True,
        "target_url": target_url,
        "handshake_url": handshake_url,
        "webhook_id": webhook_id,
        "masked_target": masked_target,
    }


def _is_discord_webhook_placeholder_py(value: Any) -> bool:
    trimmed = str(value or "").strip()
    return (
        not trimmed
        or trimmed == env_files.MASK
        or trimmed.startswith("env:")
        or (trimmed.startswith("${") and trimmed.endswith("}"))
    )


def _resolve_agent_discord_webhook_url_py(agent_id: str, supplied_url: str) -> Dict[str, str]:
    trimmed_supplied = (supplied_url or "").strip()
    if trimmed_supplied and not _is_discord_webhook_placeholder_py(trimmed_supplied):
        return {"effective_url": trimmed_supplied, "source": "supplied"}

    if agent_id == "hermes-agent":
        catalog = env_files.catalog()
        for candidate_id in ("hermes-home", "hermes-dot-env", "hermes-compose"):
            entry = catalog.get(candidate_id)
            if not entry:
                continue
            try:
                raw_bytes = env_files._read(entry["path"])
                if not raw_bytes:
                    continue
                for raw_line in env_files._split(env_files._decode(raw_bytes)):
                    parsed = env_files._parse(raw_line)
                    if parsed and parsed.get("enabled") and parsed.get("key") == "DISCORD_WEBHOOK_URL":
                        val = str(parsed.get("value") or "").strip()
                        if val and not _is_discord_webhook_placeholder_py(val):
                            return {"effective_url": val, "source": "env"}
            except Exception:
                continue
        try:
            persisted = read_persistence_all()
            cfg_url = (
                ((persisted.get("configs") or {}).get("hermes-agent") or {})
                .get("channels", {})
                .get("discord", {})
                .get("webhookUrl", "")
            )
            if isinstance(cfg_url, str) and not _is_discord_webhook_placeholder_py(cfg_url):
                return {"effective_url": cfg_url.strip(), "source": "persistence"}
        except Exception:
            pass
        proc_env = os.environ.get("DISCORD_WEBHOOK_URL", "").strip()
        if proc_env and not _is_discord_webhook_placeholder_py(proc_env):
            return {"effective_url": proc_env, "source": "env"}
        return {"effective_url": "", "source": "none"}

    env_map = _read_agent_env_map_py(agent_id)
    env_val = str(env_map.get("DISCORD_WEBHOOK_URL") or "").strip()
    if env_val and not _is_discord_webhook_placeholder_py(env_val):
        return {"effective_url": env_val, "source": "env"}

    try:
        persisted = read_persistence_all()
        cfg_url = (
            (persisted.get("configs") or {})
            .get(agent_id, {})
            .get("channels", {})
            .get("discord", {})
            .get("webhookUrl", "")
        )
        if isinstance(cfg_url, str) and not _is_discord_webhook_placeholder_py(cfg_url):
            return {"effective_url": cfg_url.strip(), "source": "persistence"}
    except Exception:
        pass

    return {"effective_url": "", "source": "none"}


def _safe_discord_snowflake(value: Any, fallback: Optional[str] = None) -> Optional[str]:
    if isinstance(value, str) and _DISCORD_SNOWFLAKE_RE.match(value):
        return value
    return fallback


def _get_agent_env_file_ids_py(agent_id: str) -> List[str]:
    mapping = {
        "hermes-agent": ["hermes-home", "hermes-dot-env", "hermes-compose"],
        "openclaw": ["openclaw-compose", "openclaw-home"],
        "zeroclaw": ["zeroclaw-compose", "zeroclaw-home"],
        "picoclaw": ["picoclaw-compose", "picoclaw-home"],
    }
    return mapping.get(agent_id, [])


_DEFAULT_GET_AGENT_ENV_FILE_IDS_PY = _get_agent_env_file_ids_py


def _resolve_agent_env_file_ids_py(agent_id: str) -> List[str]:
    try:
        fn = getattr(_m(), "_get_agent_env_file_ids_py", None)
        if callable(fn) and fn is not _DEFAULT_GET_AGENT_ENV_FILE_IDS_PY:
            return fn(agent_id)
    except Exception:
        pass
    return _get_agent_env_file_ids_py(agent_id)


def _is_env_placeholder_or_mask_py(raw: Any) -> bool:
    if not isinstance(raw, str):
        return True
    trimmed = raw.strip()
    if not trimmed:
        return True
    if trimmed in (env_files.MASK, "[REDACTED]", "REDACTED", "***", "<redacted>", "undefined", "null"):
        return True
    if trimmed.startswith("env:") or trimmed.startswith("enc2:"):
        return True
    if re.fullmatch(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}", trimmed):
        return True
    return False


def _normalize_discord_bot_token_py(raw: Any) -> str:
    if not isinstance(raw, str):
        return ""
    val = raw.strip()
    if len(val) >= 2 and ((val[0] == '"' and val[-1] == '"') or (val[0] == "'" and val[-1] == "'")):
        val = val[1:-1].strip()
    if re.match(r"^bot\s+", val, flags=re.IGNORECASE):
        val = re.sub(r"^bot\s+", "", val, flags=re.IGNORECASE).strip()
    if _is_env_placeholder_or_mask_py(val):
        return ""
    return val


def _read_agent_env_map_py(agent_id: str) -> Dict[str, str]:
    out: Dict[str, str] = {}
    catalog = env_files.catalog()
    for file_id in _resolve_agent_env_file_ids_py(agent_id):
        entry = catalog.get(file_id)
        if not entry:
            continue
        try:
            raw_bytes = env_files._read(entry["path"])
            if not raw_bytes:
                continue
            for raw_line in env_files._split(env_files._decode(raw_bytes)):
                parsed = env_files._parse(raw_line)
                if parsed and parsed.get("enabled") and parsed.get("key"):
                    key = parsed["key"]
                    val = str(parsed.get("value") or "").strip()
                    if not val:
                        continue
                    prev = out.get(key)
                    if prev is None or (_is_env_placeholder_or_mask_py(prev) and not _is_env_placeholder_or_mask_py(val)):
                        out[key] = val
        except Exception:
            continue
    return out


def _upsert_agent_env_vars_py(agent_id: str, upserts: List[Dict[str, Any]]) -> None:
    if not upserts:
        return
    catalog = env_files.catalog()
    for file_id in _resolve_agent_env_file_ids_py(agent_id):
        entry = catalog.get(file_id)
        if not entry:
            continue
        file_path: Path = entry["path"]
        try:
            raw_bytes = env_files._read(file_path)
            lines = env_files._split(env_files._decode(raw_bytes or b""))
            updated = env_files.apply_changes(lines, {"upserts": upserts})
            out_bytes = ("\n".join(updated) + "\n" if updated else "").encode("utf-8")
            if len(out_bytes) > env_files.MAX_FILE:
                continue
            file_path.parent.mkdir(parents=True, exist_ok=True)
            fd = os.open(file_path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, "wb") as handle:
                handle.write(out_bytes)
            os.chmod(file_path, 0o600)
        except Exception:
            continue


def _resolve_discord_env_value_py(var_name: str, env_map: Dict[str, str], agent_id: str) -> Optional[str]:
    direct = env_map.get(var_name)
    upper = var_name.upper()
    if "DISCORD" in upper and "WEBHOOK" not in upper and "CLIENT_ID" not in upper and "GUILD" not in upper:
        norm_direct = _normalize_discord_bot_token_py(direct)
        if norm_direct:
            return norm_direct
        for key in _get_agent_discord_bot_token_keys_py(agent_id):
            norm_val = _normalize_discord_bot_token_py(env_map.get(key))
            if norm_val:
                return norm_val
        proc_norm = _normalize_discord_bot_token_py(os.environ.get(var_name))
        if proc_norm:
            return proc_norm
        for key in _get_agent_discord_bot_token_keys_py(agent_id):
            proc_k = _normalize_discord_bot_token_py(os.environ.get(key))
            if proc_k:
                return proc_k
        return None
    if "TELEGRAM" in upper and "TOKEN" in upper:
        for tg_key in (var_name, "OPENCLAW_TELEGRAM_TOKEN", "TELEGRAM_BOT_TOKEN"):
            tg_val = env_map.get(tg_key) or os.environ.get(tg_key)
            if isinstance(tg_val, str) and tg_val.strip() and not _is_env_placeholder_or_mask_py(tg_val):
                return tg_val.strip()
        return None
    if isinstance(direct, str) and direct.strip() and not _is_env_placeholder_or_mask_py(direct):
        return direct.strip()
    if "DISCORD" in upper and "WEBHOOK" in upper:
        val = env_map.get("DISCORD_WEBHOOK_URL")
        if isinstance(val, str) and val.strip() and not _is_env_placeholder_or_mask_py(val):
            return val.strip()
    proc_val = os.environ.get(var_name)
    if isinstance(proc_val, str) and proc_val.strip() and not _is_env_placeholder_or_mask_py(proc_val):
        return proc_val.strip()
    return None


def _resolve_runtime_config_secrets_py(
    raw_json: str, agent_id: str, runtime_overrides: Optional[Dict[str, str]] = None
) -> str:
    if not raw_json or not raw_json.strip().startswith("{"):
        return raw_json
    env_map = _read_agent_env_map_py(agent_id)
    if runtime_overrides:
        env_map.update(runtime_overrides)
    try:
        parsed = json.loads(raw_json)

        def visit(node: Any) -> Any:
            if isinstance(node, str):
                trimmed = node.strip()
                var_name = ""
                if trimmed.startswith("env:"):
                    var_name = trimmed[4:].strip()
                else:
                    brace_match = re.fullmatch(r"\$\{([A-Za-z_][A-Za-z0-9_]*)\}", trimmed)
                    if brace_match:
                        var_name = brace_match.group(1)
                if var_name:
                    resolved = _resolve_discord_env_value_py(var_name, env_map, agent_id)
                    if resolved:
                        return resolved
                return node
            if isinstance(node, list):
                return [visit(v) for v in node]
            if isinstance(node, dict):
                return {k: visit(v) for k, v in node.items()}
            return node

        return json.dumps(visit(parsed), indent=2)
    except Exception:
        return raw_json


def _resolve_openclaw_runtime_obj_py(
    native_obj: Any,
    runtime_overrides: Optional[Dict[str, str]] = None,
    discord_input: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if not isinstance(native_obj, dict):
        return {}
    overrides = runtime_overrides or {}
    env_map = _read_agent_env_map_py("openclaw")
    env_map.update(overrides)
    try:
        resolved_json = _resolve_runtime_config_secrets_py(json.dumps(native_obj), "openclaw", overrides)
        out = json.loads(resolved_json)
        if not isinstance(out, dict):
            out = json.loads(json.dumps(native_obj))
    except Exception:
        out = json.loads(json.dumps(native_obj))

    channels = out.get("channels")
    if isinstance(channels, dict):
        dc = channels.get("discord")
        if isinstance(dc, dict):
            app_id = str(dc.get("applicationId") or "").strip()
            if not app_id or app_id == "1234567890" or _is_env_placeholder_or_mask_py(app_id):
                dc.pop("applicationId", None)

            supplied_tok = str((discord_input or {}).get("botToken") or "").strip()
            resolved_dc_tok = _normalize_discord_bot_token_py(dc.get("token"))
            if not resolved_dc_tok:
                resolved_dc_tok = next(
                    (
                        _normalize_discord_bot_token_py(overrides.get(k))
                        for k in _get_agent_discord_bot_token_keys_py("openclaw")
                        if _normalize_discord_bot_token_py(overrides.get(k))
                    ),
                    "",
                )
            if not resolved_dc_tok:
                resolved_dc_tok, _ = _resolve_agent_discord_bot_token_py("openclaw", supplied_tok)

            if resolved_dc_tok:
                dc["token"] = resolved_dc_tok
            else:
                dc["enabled"] = False
                dc.pop("token", None)

        tg = channels.get("telegram")
        if isinstance(tg, dict):
            raw_tg = str(tg.get("botToken") or "").strip()
            if _is_unresolved_env_placeholder_py(raw_tg):
                resolved_tg = next(
                    (
                        str(env_map.get(k) or os.environ.get(k) or "").strip()
                        for k in ("OPENCLAW_TELEGRAM_TOKEN", "TELEGRAM_BOT_TOKEN")
                        if not _is_unresolved_env_placeholder_py(env_map.get(k) or os.environ.get(k))
                    ),
                    "",
                )
                if resolved_tg:
                    tg["botToken"] = resolved_tg
                else:
                    tg["enabled"] = False
                    tg.pop("botToken", None)

        sk = channels.get("slack")
        if isinstance(sk, dict):
            for sk_field in ("botToken", "appToken", "signingSecret"):
                if sk_field in sk and _is_unresolved_env_placeholder_py(sk.get(sk_field)):
                    sk.pop(sk_field, None)
            if sk.get("enabled") and not sk.get("botToken"):
                sk["enabled"] = False

    return out


def _resolve_openclaw_runtime_content_py(
    raw_json: str,
    runtime_overrides: Optional[Dict[str, str]] = None,
    discord_input: Optional[Dict[str, Any]] = None,
) -> str:
    if not raw_json or not raw_json.strip().startswith("{"):
        return raw_json
    try:
        parsed = json.loads(raw_json)
        if not isinstance(parsed, dict):
            return raw_json
        return json.dumps(_resolve_openclaw_runtime_obj_py(parsed, runtime_overrides, discord_input), indent=2)
    except Exception:
        return raw_json


def _load_existing_picoclaw_base_py() -> Dict[str, Any]:
    for cand in (
        "/home/picoclaw/.picoclaw/config.json",
        "/opt/bots/home/picoclaw/.picoclaw/config.json",
        "/data/clawdock/picoclaw.json",
        os.path.join("data", "clawdock", "picoclaw.json"),
    ):
        if os.path.isfile(cand):
            try:
                loaded = json.loads(Path(cand).read_text(encoding="utf-8"))
                if isinstance(loaded, dict):
                    return loaded
            except Exception:
                continue
    return {}


def _parse_csv_or_list_py(raw: Any, ignore_values: Tuple[str, ...] = ()) -> List[str]:
    if isinstance(raw, list):
        items = [str(v or "").strip() for v in raw]
    elif isinstance(raw, str):
        items = [v.strip() for v in raw.split(",")]
    else:
        return []
    ignored = set(ignore_values)
    return [item for item in items if item and item not in ignored]


def _ensure_picoclaw_discord_channel_py(
    native_obj: Dict[str, Any],
    discord_input: Optional[Dict[str, Any]],
    runtime_overrides: Optional[Dict[str, str]] = None,
    base_obj: Optional[Dict[str, Any]] = None,
) -> Dict[str, Any]:
    if not isinstance(native_obj, dict) or not isinstance(discord_input, dict):
        return native_obj
    overrides = runtime_overrides or {}
    supplied_tok = str(discord_input.get("botToken") or "").strip()
    env_tok = next(
        (_normalize_discord_bot_token_py(overrides.get(k)) for k in _get_agent_discord_bot_token_keys_py("picoclaw") if _normalize_discord_bot_token_py(overrides.get(k))),
        "",
    )
    if not env_tok:
        env_tok, _ = _resolve_agent_discord_bot_token_py("picoclaw", supplied_tok)

    channel_list = dict(native_obj.get("channel_list") or {}) if isinstance(native_obj.get("channel_list"), dict) else {}
    base_channels = base_obj.get("channel_list") if isinstance(base_obj, dict) and isinstance(base_obj.get("channel_list"), dict) else {}
    existing_dc = channel_list.get("discord") if isinstance(channel_list.get("discord"), dict) else (
        base_channels.get("discord") if isinstance(base_channels.get("discord"), dict) else None
    )
    enabled = bool(discord_input.get("enabled"))
    if not existing_dc and not (enabled and env_tok):
        return native_obj

    prev_dc = dict(existing_dc) if isinstance(existing_dc, dict) else {}
    prev_settings = dict(prev_dc.get("settings") or {}) if isinstance(prev_dc.get("settings"), dict) else {}
    if "allowedUsers" in discord_input:
        allow_from = _parse_csv_or_list_py(discord_input.get("allowedUsers"))
    else:
        allow_from = list(prev_dc.get("allow_from") or []) if isinstance(prev_dc.get("allow_from"), list) else []

    token_placeholder = "env:PICOCLAW_CHANNELS_DISCORD_TOKEN"
    if not env_tok and isinstance(prev_settings.get("token"), str) and prev_settings["token"].strip():
        token_placeholder = prev_settings["token"].strip()

    settings: Dict[str, Any] = {**prev_settings, "token": token_placeholder}
    if discord_input.get("requireMention") is not None:
        settings["mention_only"] = bool(discord_input.get("requireMention"))

    channel_list["discord"] = {
        **prev_dc,
        "enabled": enabled,
        "type": str(prev_dc.get("type") or "discord"),
        "allow_from": allow_from,
        "settings": settings,
    }
    return {**native_obj, "channel_list": channel_list}


def _inspect_zeroclaw_toml_discord_py(raw_toml: str) -> Dict[str, Any]:
    result: Dict[str, Any] = {
        "bound_aliases": [],
        "agent_has_channels_key": False,
        "has_any_discord_binding": False,
        "aliases": [],
        "legacy_unaliased": False,
        "selected_alias": "main",
        "selected_cfg": None,
        "selected_bot_token": "",
    }
    if not raw_toml or not raw_toml.strip():
        return result
    try:
        import tomllib as _toml_reader
        parsed = _toml_reader.loads(raw_toml)
    except Exception:
        return result

    agents_tbl = parsed.get("agents")
    bound_aliases: List[str] = []
    if isinstance(agents_tbl, dict):
        for agent_cfg in agents_tbl.values():
            if not isinstance(agent_cfg, dict):
                continue
            ch_list = agent_cfg.get("channels")
            if isinstance(ch_list, list):
                result["agent_has_channels_key"] = True
                for item in ch_list:
                    if isinstance(item, str) and item.startswith("discord."):
                        result["has_any_discord_binding"] = True
                        al = item.split(".", 1)[1].strip()
                        if al and al not in bound_aliases:
                            bound_aliases.append(al)
    result["bound_aliases"] = bound_aliases

    dc_table = (parsed.get("channels") or {}).get("discord")
    if not isinstance(dc_table, dict):
        if bound_aliases:
            result["selected_alias"] = bound_aliases[0]
        return result

    aliased_entries = {
        k: v for k, v in dc_table.items()
        if isinstance(k, str) and isinstance(v, dict)
    }
    result["aliases"] = list(aliased_entries.keys())
    if aliased_entries:
        chosen_alias = next((a for a in bound_aliases if a in aliased_entries), None)
        if chosen_alias is None:
            chosen_alias = next(iter(aliased_entries.keys()))
        chosen_cfg = aliased_entries[chosen_alias]
        result["selected_alias"] = chosen_alias
        result["selected_cfg"] = chosen_cfg
        result["selected_bot_token"] = str(chosen_cfg.get("bot_token") or "").strip()
    elif "enabled" in dc_table or "bot_token" in dc_table:
        result["legacy_unaliased"] = True
        result["selected_alias"] = bound_aliases[0] if bound_aliases else "main"
        result["selected_cfg"] = dc_table
        result["selected_bot_token"] = str(dc_table.get("bot_token") or "").strip()
    elif bound_aliases:
        result["selected_alias"] = bound_aliases[0]
    return result


def _upsert_zeroclaw_discord_toml_py(
    raw_toml: str,
    discord_input: Dict[str, Any],
    bot_token_value: str,
    *,
    preserve_existing_if_empty: bool = False,
) -> Tuple[str, str]:
    """Merge a schema-valid [channels.discord.<alias>] table into ZeroClaw TOML without clobbering other sections."""
    lines = raw_toml.splitlines() if raw_toml else []
    sections: List[Tuple[str, int, int]] = []
    current_name: Optional[str] = None
    current_start = 0
    for idx, line in enumerate(lines):
        match = _TOML_SECTION_HEADER_RE.match(line)
        if match:
            if current_name is not None:
                sections.append((current_name, current_start, idx))
            current_name = match.group(1).strip()
            current_start = idx
    if current_name is not None:
        sections.append((current_name, current_start, len(lines)))

    inspected = _inspect_zeroclaw_toml_discord_py(raw_toml)
    bound_aliases: List[str] = inspected["bound_aliases"]

    discord_alias_spans: List[Tuple[str, int, int]] = []
    bare_span: Optional[Tuple[int, int]] = None
    for name, start, end in sections:
        alias_match = re.fullmatch(r"channels\.discord\.([A-Za-z0-9_-]+)", name)
        if alias_match:
            discord_alias_spans.append((alias_match.group(1), start, end))
        elif name == "channels.discord" and bare_span is None:
            bare_span = (start, end)

    chosen_alias_entry = next(
        ((al, st, en) for (al, st, en) in discord_alias_spans if al in bound_aliases),
        discord_alias_spans[0] if discord_alias_spans else None,
    )
    alias = chosen_alias_entry[0] if chosen_alias_entry else (bound_aliases[0] if bound_aliases else "main")
    alias_span: Optional[Tuple[int, int]] = (chosen_alias_entry[1], chosen_alias_entry[2]) if chosen_alias_entry else None

    source_span = alias_span or bare_span
    preserved_lines: List[str] = []
    existing_channel_ids_line: Optional[str] = None
    existing_mention_only: Optional[bool] = None
    existing_raw_bot_token = ""
    if source_span is not None:
        for body_line in lines[source_span[0] + 1 : source_span[1]]:
            key_match = _TOML_KEY_ASSIGN_RE.match(body_line)
            if key_match:
                key_name = key_match.group(1)
                if key_name == "channel_ids":
                    existing_channel_ids_line = body_line
                elif key_name == "bot_token":
                    raw_rhs = body_line.split("=", 1)[1].split("#", 1)[0].strip()
                    try:
                        import tomllib as _toml_val
                        existing_raw_bot_token = str(_toml_val.loads(f"v = {raw_rhs}").get("v") or "").strip()
                    except Exception:
                        existing_raw_bot_token = raw_rhs.strip("\"' ")
                elif key_name in ("mention_only", "require_mention"):
                    val_part = body_line.split("=", 1)[1].split("#", 1)[0].strip().lower()
                    if val_part in ("true", "false"):
                        existing_mention_only = val_part == "true"
                if key_name in _ZEROCLAW_DISCORD_MANAGED_KEYS:
                    continue
            if body_line.strip():
                preserved_lines.append(body_line)

    effective_bot_token = bot_token_value
    if preserve_existing_if_empty and not bot_token_value:
        if existing_raw_bot_token.startswith("enc2:") or _normalize_discord_bot_token_py(existing_raw_bot_token):
            effective_bot_token = existing_raw_bot_token
        else:
            effective_bot_token = ""

    guild_ids = _parse_csv_or_list_py(discord_input.get("guildIds"), ignore_values=("env:DISCORD_GUILD_ID",))
    channel_ids = _parse_csv_or_list_py(discord_input.get("allowedChannels"))
    if discord_input.get("requireMention") is not None:
        mention_only = bool(discord_input.get("requireMention"))
    elif existing_mention_only is not None:
        mention_only = existing_mention_only
    else:
        mention_only = False

    block_lines = [
        f"[channels.discord.{alias}]",
        f"enabled = {'true' if bool(discord_input.get('enabled')) else 'false'}",
        f"bot_token = {json.dumps(effective_bot_token)}",
        f"guild_ids = {json.dumps(guild_ids)}",
    ]
    if channel_ids:
        block_lines.append(f"channel_ids = {json.dumps(channel_ids)}")
    elif "allowedChannels" not in discord_input and existing_channel_ids_line:
        block_lines.append(existing_channel_ids_line)
    block_lines.append(f"mention_only = {'true' if mention_only else 'false'}")
    block_lines.extend(preserved_lines)

    remove_spans = [sp for sp in (alias_span, bare_span) if sp is not None]
    if remove_spans:
        insert_at = alias_span[0] if alias_span is not None else bare_span[0]
        new_lines: List[str] = []
        inserted = False
        idx = 0
        while idx < len(lines):
            matched_span = next((sp for sp in remove_spans if sp[0] == idx), None)
            if matched_span is not None:
                if idx == insert_at and not inserted:
                    new_lines.extend(block_lines)
                    new_lines.append("")
                    inserted = True
                idx = matched_span[1]
                continue
            new_lines.append(lines[idx])
            idx += 1
        if not inserted:
            if new_lines and new_lines[-1].strip():
                new_lines.append("")
            new_lines.extend(block_lines)
    else:
        new_lines = list(lines)
        if new_lines and new_lines[-1].strip():
            new_lines.append("")
        new_lines.extend(block_lines)

    if effective_bot_token and not _is_env_placeholder_or_mask_py(effective_bot_token):
        in_other_discord = False
        for idx, line in enumerate(new_lines):
            sec_match = _TOML_SECTION_HEADER_RE.match(line)
            if sec_match:
                sec_name = sec_match.group(1).strip()
                in_other_discord = (
                    sec_name.startswith("channels.discord.")
                    and sec_name != f"channels.discord.{alias}"
                )
                continue
            if in_other_discord:
                km = _TOML_KEY_ASSIGN_RE.match(line)
                if km and km.group(1) == "bot_token":
                    rhs_val = line.split("=", 1)[1].split("#", 1)[0].strip().strip("\"' ")
                    if not rhs_val or rhs_val.startswith("env:") or re.fullmatch(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}", rhs_val):
                        new_lines[idx] = f"bot_token = {json.dumps(effective_bot_token)}"

    if bool(discord_input.get("enabled")) and inspected["agent_has_channels_key"] and not inspected["has_any_discord_binding"]:
        in_agent_sec = False
        for idx, line in enumerate(new_lines):
            sec_match = _TOML_SECTION_HEADER_RE.match(line)
            if sec_match:
                sec_name = sec_match.group(1).strip()
                in_agent_sec = bool(re.fullmatch(r"agents\.[A-Za-z0-9_-]+", sec_name))
                continue
            if in_agent_sec:
                km = _TOML_KEY_ASSIGN_RE.match(line)
                if km and km.group(1) == "channels":
                    try:
                        import tomllib as _toml_ch
                        parsed_ch = _toml_ch.loads(line).get("channels")
                        if isinstance(parsed_ch, list) and not any(isinstance(c, str) and c.startswith("discord.") for c in parsed_ch):
                            new_lines[idx] = f"channels = {json.dumps([*parsed_ch, f'discord.{alias}'])}"
                            break
                    except Exception:
                        pass

    rendered = "\n".join(new_lines).rstrip() + "\n"
    try:
        import tomllib as _toml_check
        _toml_check.loads(rendered)
    except Exception:
        pass
    return rendered, alias


def _sync_zeroclaw_discord_toml_files_py(
    discord_input: Dict[str, Any],
    runtime_overrides: Optional[Dict[str, str]] = None,
) -> List[str]:
    logs: List[str] = []
    overrides = runtime_overrides or {}
    supplied_tok = str(discord_input.get("botToken") or "").strip()
    resolved_tok = next(
        (_normalize_discord_bot_token_py(overrides.get(k)) for k in _get_agent_discord_bot_token_keys_py("zeroclaw") if _normalize_discord_bot_token_py(overrides.get(k))),
        "",
    )
    if not resolved_tok:
        resolved_tok, _ = _resolve_agent_discord_bot_token_py("zeroclaw", supplied_tok)

    runtime_candidates = [
        "/home/zeroclaw/config.toml",
        "/opt/bots/home/zeroclaw/config.toml",
    ]
    existing_runtime_raw = ""
    for cand in runtime_candidates:
        if os.path.isfile(cand):
            try:
                existing_runtime_raw = Path(cand).read_text(encoding="utf-8")
                break
            except OSError:
                continue

    store_candidates = ["/data/clawdock/zeroclaw.toml", os.path.join("data", "clawdock", "zeroclaw.toml")]
    existing_store_raw = ""
    for cand in store_candidates:
        if os.path.isfile(cand):
            try:
                existing_store_raw = Path(cand).read_text(encoding="utf-8")
                break
            except OSError:
                continue

    has_existing_section = "[channels.discord" in existing_runtime_raw or "[channels.discord" in existing_store_raw
    if not discord_input.get("enabled") and not resolved_tok and not has_existing_section:
        return logs

    sanitized_toml, alias = _upsert_zeroclaw_discord_toml_py(
        existing_store_raw or existing_runtime_raw,
        discord_input,
        "env:ZEROCLAW_DISCORD_TOKEN",
    )
    for cand in store_candidates:
        try:
            os.makedirs(os.path.dirname(cand), exist_ok=True)
            Path(cand).write_text(sanitized_toml, encoding="utf-8")
            break
        except OSError:
            continue

    written_realpaths = set()
    for cand in (*runtime_candidates, "/home/zeroclaw/.zeroclaw/config.toml"):
        parent_dir = os.path.dirname(cand)
        if cand.endswith("/.zeroclaw/config.toml") and not os.path.isfile(cand):
            continue
        if not os.path.isdir(parent_dir):
            continue
        real_target = os.path.realpath(cand)
        if real_target in written_realpaths:
            continue
        try:
            base_raw = Path(cand).read_text(encoding="utf-8") if os.path.isfile(cand) else existing_store_raw
            updated_runtime, alias = _upsert_zeroclaw_discord_toml_py(
                base_raw,
                discord_input,
                resolved_tok,
                preserve_existing_if_empty=True,
            )
            Path(cand).write_text(updated_runtime, encoding="utf-8")
            os.chmod(cand, 0o600)
            written_realpaths.add(real_target)
            logs.append(f"Synced [channels.discord.{alias}] into {cand}.")
        except OSError as exc:
            logger.warning("ZeroClaw runtime Discord TOML sync skipped for %s: %s", cand, exc)
    return logs


def _get_agent_discord_bot_token_keys_py(agent_id: str) -> List[str]:
    if agent_id == "picoclaw":
        return [
            "DISCORD_BOT_TOKEN",
            "PICOCLAW_CHANNELS_DISCORD_TOKEN",
            "PICOCLAW_CHANNELS_DISCORD_BOT_TOKEN",
            "PICOCLAW_DISCORD_TOKEN",
        ]
    if agent_id == "zeroclaw":
        return [
            "DISCORD_BOT_TOKEN",
            "ZEROCLAW_CHANNELS_DISCORD_TOKEN",
            "ZEROCLAW_CHANNELS_DISCORD_BOT_TOKEN",
            "ZEROCLAW_DISCORD_TOKEN",
        ]
    if agent_id == "openclaw":
        return [
            "DISCORD_BOT_TOKEN",
            "OPENCLAW_DISCORD_TOKEN",
            "OPENCLAW_CHANNELS_DISCORD_TOKEN",
            "OPENCLAW_CHANNELS_DISCORD_BOT_TOKEN",
        ]
    return ["DISCORD_BOT_TOKEN"]


def _resolve_agent_discord_bot_token_py(agent_id: str, supplied_token: str = "") -> Tuple[str, str]:
    clean = _normalize_discord_bot_token_py(supplied_token)
    if clean:
        return clean, "supplied"
    env_map = _read_agent_env_map_py(agent_id)
    candidate_keys = list(dict.fromkeys([
        *_get_agent_discord_bot_token_keys_py(agent_id),
        "OPENCLAW_DISCORD_TOKEN",
        "OPENCLAW_CHANNELS_DISCORD_TOKEN",
        "OPENCLAW_CHANNELS_DISCORD_BOT_TOKEN",
        "PICOCLAW_CHANNELS_DISCORD_TOKEN",
        "PICOCLAW_DISCORD_TOKEN",
        "PICOCLAW_CHANNELS_DISCORD_BOT_TOKEN",
        "ZEROCLAW_CHANNELS_DISCORD_TOKEN",
        "ZEROCLAW_DISCORD_TOKEN",
        "ZEROCLAW_CHANNELS_DISCORD_BOT_TOKEN",
    ]))
    for key in candidate_keys:
        val = _normalize_discord_bot_token_py(env_map.get(key))
        if val:
            return val, "env"
    for key in _get_agent_discord_bot_token_keys_py(agent_id):
        val = _normalize_discord_bot_token_py(os.environ.get(key))
        if val:
            return val, "env"
    try:
        persisted = read_persistence_all()
        cfg_tok = _normalize_discord_bot_token_py(
            (((persisted.get("configs") or {}).get(agent_id) or {}).get("channels") or {}).get("discord", {}).get("botToken")
        )
        if cfg_tok:
            return cfg_tok, "persistence"
    except Exception:
        pass
    return "", "none"


def _mask_token_ref_for_status_py(raw_value: str) -> str:
    trimmed = (raw_value or "").strip()
    if not trimmed:
        return ""
    if trimmed.startswith("env:") or re.fullmatch(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}", trimmed):
        return trimmed
    if trimmed.startswith("enc2:"):
        return "encrypted (enc2) in runtime config"
    return "resolved in runtime config"


def _check_live_runtime_discord_token_sync_py(agent_id: str, expected_token: str) -> Tuple[bool, str]:
    """Verify whether the live container config has a usable token (without leaking it)."""
    if agent_id == "zeroclaw":
        for cand in ("/home/zeroclaw/config.toml", "/opt/bots/home/zeroclaw/config.toml"):
            if not os.path.isfile(cand):
                continue
            try:
                raw_toml = Path(cand).read_text(encoding="utf-8")
            except OSError:
                continue
            insp = _inspect_zeroclaw_toml_discord_py(raw_toml)
            if insp["legacy_unaliased"]:
                return False, "ZeroClaw config.toml uses legacy [channels.discord] instead of an aliased [channels.discord.<alias>] section."
            if not insp["aliases"]:
                return False, "ZeroClaw config.toml is missing [channels.discord.<alias>]."
            raw_tok = insp["selected_bot_token"]
            if not raw_tok or raw_tok.startswith("env:") or re.fullmatch(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}", raw_tok):
                return False, f"ZeroClaw config.toml ([channels.discord.{insp['selected_alias']}]) still contains an unresolved placeholder instead of a live bot_token."
            if raw_tok.startswith("enc2:"):
                return True, ""
            norm_live = _normalize_discord_bot_token_py(raw_tok)
            if not norm_live:
                return False, f"ZeroClaw config.toml ([channels.discord.{insp['selected_alias']}]) has an invalid or empty bot_token."
            if expected_token and norm_live != expected_token:
                return False, f"ZeroClaw config.toml ([channels.discord.{insp['selected_alias']}]) holds a different token than the verified .env Bot Token."
            return True, ""
        return False, "ZeroClaw runtime config.toml was not found on disk."
    if agent_id == "picoclaw":
        for cand in ("/home/picoclaw/.picoclaw/config.json", "/opt/bots/home/picoclaw/.picoclaw/config.json"):
            if not os.path.isfile(cand):
                continue
            try:
                parsed_native = json.loads(Path(cand).read_text(encoding="utf-8"))
            except Exception:
                continue
            dc_native = (parsed_native.get("channel_list") or {}).get("discord")
            if not isinstance(dc_native, dict):
                return False, "PicoClaw runtime config.json is missing channel_list.discord."
            raw_tok = str((dc_native.get("settings") or {}).get("token") or "").strip()
            env_map = _read_agent_env_map_py("picoclaw")
            env_picoclaw_tok = _normalize_discord_bot_token_py(env_map.get("PICOCLAW_CHANNELS_DISCORD_TOKEN"))
            if raw_tok.startswith("env:") or re.fullmatch(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}", raw_tok):
                if env_picoclaw_tok and (not expected_token or env_picoclaw_tok == expected_token):
                    return True, ""
                return False, "PicoClaw runtime config.json has an unresolved token reference and PICOCLAW_CHANNELS_DISCORD_TOKEN is not synced."
            norm_live = _normalize_discord_bot_token_py(raw_tok)
            if not norm_live:
                return False, "PicoClaw runtime config.json has an empty channel_list.discord.settings.token."
            if expected_token and norm_live != expected_token:
                return False, "PicoClaw runtime config.json holds a different token than the verified .env Bot Token."
            return True, ""
        return False, "PicoClaw runtime config.json was not found on disk."
    if agent_id == "openclaw":
        for cand in (
            "/home/openclaw/.openclaw/openclaw.json",
            "/home/openclaw/openclaw.json",
            "/opt/bots/home/openclaw/.openclaw/openclaw.json",
            "/opt/bots/home/openclaw/openclaw.json",
        ):
            if not os.path.isfile(cand):
                continue
            try:
                parsed_native = json.loads(Path(cand).read_text(encoding="utf-8"))
            except Exception:
                continue
            dc_native = (parsed_native.get("channels") or {}).get("discord")
            if not isinstance(dc_native, dict):
                return False, "OpenClaw runtime openclaw.json is missing channels.discord."
            raw_tok = str(dc_native.get("token") or dc_native.get("botToken") or "").strip()
            if not raw_tok or raw_tok.startswith("env:") or re.fullmatch(r"\$\{[A-Za-z_][A-Za-z0-9_]*\}", raw_tok):
                return False, "OpenClaw runtime openclaw.json contains an unresolved or empty channels.discord.token ('env:...' is not expanded by OpenClaw)."
            norm_live = _normalize_discord_bot_token_py(raw_tok)
            if not norm_live:
                return False, "OpenClaw runtime openclaw.json has an invalid or empty channels.discord.token."
            if expected_token and norm_live != expected_token:
                return False, "OpenClaw runtime openclaw.json holds a different token than the verified .env Bot Token."
            return True, ""
        return False, "OpenClaw runtime openclaw.json was not found on disk."
    return True, ""


def _is_real_literal_secret_py(raw: Any) -> bool:
    if not isinstance(raw, str):
        return False
    return not _is_env_placeholder_or_mask_py(raw)


def _sync_agent_discord_env_vars_py(
    agent_id: str, discord_input: Optional[Dict[str, Any]], ensure_template_keys: bool = False
) -> Dict[str, Any]:
    if not isinstance(discord_input, dict):
        return {"syncedKeys": [], "runtimeOverrides": {}, "envFiles": _get_agent_env_file_ids_py(agent_id)}

    runtime_overrides: Dict[str, str] = {}
    existing_env_map = _read_agent_env_map_py(agent_id)
    upserts: List[Dict[str, Any]] = []

    raw_bot_tok = _normalize_discord_bot_token_py(discord_input.get("botToken"))
    bot_keys = _get_agent_discord_bot_token_keys_py(agent_id)
    if raw_bot_tok:
        for k in bot_keys:
            upserts.append({"key": k, "value": raw_bot_tok, "enabled": True})
            runtime_overrides[k] = raw_bot_tok
    elif ensure_template_keys or bool(discord_input.get("enabled")) or agent_id in ("picoclaw", "zeroclaw", "openclaw"):
        existing_tok = next(
            (_normalize_discord_bot_token_py(existing_env_map.get(k)) for k in bot_keys if _normalize_discord_bot_token_py(existing_env_map.get(k))),
            "",
        )
        for k in bot_keys:
            if existing_tok:
                runtime_overrides[k] = existing_tok
                if _normalize_discord_bot_token_py(existing_env_map.get(k)) != existing_tok:
                    upserts.append({"key": k, "value": existing_tok, "enabled": True})
            else:
                upserts.append({"key": k, "value": "", "enabled": True, "onlyIfMissing": True})

    if agent_id == "picoclaw" and (bool(discord_input.get("enabled")) or "enabled" in discord_input):
        upserts.append({
            "key": "PICOCLAW_CHANNELS_DISCORD_ENABLED",
            "value": "true" if bool(discord_input.get("enabled")) else "false",
            "enabled": True,
        })

    raw_wh_url = str(discord_input.get("webhookUrl") or "").strip()
    if _is_real_literal_secret_py(raw_wh_url):
        upserts.append({"key": "DISCORD_WEBHOOK_URL", "value": raw_wh_url, "enabled": True})
        runtime_overrides["DISCORD_WEBHOOK_URL"] = raw_wh_url
    elif ensure_template_keys or bool(discord_input.get("enabled")) or bool(raw_wh_url):
        upserts.append({"key": "DISCORD_WEBHOOK_URL", "value": "", "enabled": True, "onlyIfMissing": True})

    guild_ids = str(discord_input.get("guildIds") or "").strip()
    if guild_ids:
        upserts.append({"key": "DISCORD_GUILD_ID", "value": guild_ids, "enabled": True})
    elif ensure_template_keys or bool(discord_input.get("enabled")):
        upserts.append({"key": "DISCORD_GUILD_ID", "value": "", "enabled": True, "onlyIfMissing": True})

    allowed_users = str(discord_input.get("allowedUsers") or "").strip()
    if allowed_users:
        upserts.append({"key": "DISCORD_ALLOWED_USERS", "value": allowed_users, "enabled": True})
    elif ensure_template_keys or bool(discord_input.get("enabled")):
        upserts.append({"key": "DISCORD_ALLOWED_USERS", "value": "", "enabled": True, "onlyIfMissing": True})

    client_id = str(discord_input.get("clientId") or "").strip()
    if client_id:
        upserts.append({"key": "DISCORD_CLIENT_ID", "value": client_id, "enabled": True})

    if "requireMention" in discord_input and discord_input.get("requireMention") is not None:
        mention_val = "true" if bool(discord_input.get("requireMention")) else "false"
        upserts.append({
            "key": "DISCORD_REQUIRE_MENTION",
            "value": mention_val,
            "enabled": True,
        })
        if agent_id == "picoclaw":
            upserts.append({
                "key": "PICOCLAW_CHANNELS_DISCORD_MENTION_ONLY",
                "value": mention_val,
                "enabled": True,
            })

    if upserts:
        _upsert_agent_env_vars_py(agent_id, upserts)

    seen_keys = []
    for item in upserts:
        if item["key"] not in seen_keys:
            seen_keys.append(item["key"])

    return {
        "syncedKeys": seen_keys,
        "runtimeOverrides": runtime_overrides,
        "envFiles": _get_agent_env_file_ids_py(agent_id),
    }
