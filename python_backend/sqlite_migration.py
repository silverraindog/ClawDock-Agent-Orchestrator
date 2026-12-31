"""
Automated SQLite schema migration utility and pre-save credential sanitization filter
for PicoClaw and ZeroClaw configuration files.
"""

from __future__ import annotations

import copy
import datetime
import json
import math
import os
import re
import sqlite3
import tomllib
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

ALLOWED_MIGRATION_FILENAMES = {
    "picoclaw.json",
    "picoclaw_config.json",
    "config.json",
    "zeroclaw.toml",
    "config.toml",
    "zeroclaw_config.json",
    "persistence.json",
}

PICOCLAW_ALLOWED_TOP_LEVEL_KEYS = {
    "version",
    "agents",
    "session",
    "model_list",
    "channel_list",
    "tools",
    "heartbeat",
    "devices",
    "voice",
    "hooks",
    "gateway",
    "isolation",
}

EXCLUDED_METADATA_KEY_RE = re.compile(
    r"(?:_mode|_type|_enabled|_ttl|_count|_url|_uri|_endpoint|_header|_prefix|"
    r"^max_tokens$|^prompt_tokens$|^completion_tokens$|^total_tokens$|^context_window$|"
    r"^token_limit$|^mode$|^type$|^enabled$|^label$|^title$|^description$|^name$)",
    re.IGNORECASE,
)

SECRET_LEAF_KEY_RE = re.compile(
    r"(?:^|[_.-])(?:secret|token|credential|credentials|password|passwd|pwd|"
    r"api[_.-]?keys?|auth[_.-]?token|auth[_.-]?key|bot[_.-]?token|webhook[_.-]?secret|"
    r"signing[_.-]?secret|access[_.-]?token|refresh[_.-]?token|client[_.-]?secret|"
    r"bearer[_.-]?token|private[_.-]?key)$",
    re.IGNORECASE,
)

SECRET_PARENT_CONTAINER_RE = re.compile(r"^(?:auth|credentials|secrets)$", re.IGNORECASE)
SECRET_CHILD_IN_CONTAINER_RE = re.compile(
    r"^(?:token|key|secret|password|passwd|value|auth)$", re.IGNORECASE
)

ENV_VAR_SECRET_NAME_RE = re.compile(
    r"(?:SECRET|TOKEN|CREDENTIAL|AUTH_KEY|AUTH_TOKEN|API_KEY|PASSWORD|PASSWD|PRIVATE_KEY)",
    re.IGNORECASE,
)

SAFE_REFERENCE_RE = re.compile(
    r"^(?:env:[A-Z0-9_.-]+|\$\{[A-Z0-9_.-]+\}|%[A-Z0-9_.-]+%|\*\*\*MASKED\*\*\*|"
    r"\[REDACTED\]|\[NOT_HERE\]|redacted|none)$",
    re.IGNORECASE,
)

KNOWN_SECRET_PREFIX_RE = re.compile(
    r"^(?:sk-|sk-ant-|sk-proj-|ghp_|gho_|github_pat_|AIza|xoxb-|xoxp-|AKIA|"
    r"glpat-|hf_|npm_|rk_live_|pk_live_|eyJ[A-Za-z0-9_-]{8,})",
    re.IGNORECASE,
)

PLACEHOLDER_CREDENTIAL_RE = re.compile(
    r"^(?:your[_-].*(?:key|token|secret)|changeme|replace[_-]?me|insert[_-]?(?:key|token)|"
    r"hardcoded[_-]?.*)",
    re.IGNORECASE,
)

URL_USERINFO_SECRET_RE = re.compile(r"^https?://[^/\s:@]+:[^/\s@]+@", re.IGNORECASE)
URL_QUERY_SECRET_RE = re.compile(r"[?&](?:token|key|secret|auth)=", re.IGNORECASE)


def convert_legacy_version_to_int(value: Any, agent_id: str = "picoclaw") -> int:
    default_version = 1 if agent_id == "zeroclaw" else 2

    if isinstance(value, int) and not isinstance(value, bool) and value > 0:
        return value

    if isinstance(value, str):
        trimmed = value.strip()
        if not trimmed:
            return default_version
        if trimmed.isdigit():
            parsed = int(trimmed)
            return parsed if parsed > 0 else default_version

        match = re.match(r"^v?(\d+)\.(\d+)(?:\.(\d+))?(?:[-+].*)?$", trimmed, re.IGNORECASE)
        if match:
            major = int(match.group(1))
            minor = int(match.group(2))
            if agent_id == "picoclaw" and major == 1 and minor == 0:
                return 2
            return major if major > 0 else default_version

    return default_version


def is_secret_bearing_key(key: str, parent_key: str = "") -> bool:
    normalized = str(key or "").strip()
    if not normalized:
        return False
    if EXCLUDED_METADATA_KEY_RE.search(normalized):
        return False
    if SECRET_LEAF_KEY_RE.search(normalized):
        return True
    if SECRET_PARENT_CONTAINER_RE.match(str(parent_key or "").strip()) and SECRET_CHILD_IN_CONTAINER_RE.match(normalized):
        return True
    return False


def _shannon_entropy(text: str) -> float:
    if not text:
        return 0.0
    counts: Dict[str, int] = {}
    for ch in text:
        counts[ch] = counts.get(ch, 0) + 1
    entropy = 0.0
    length = len(text)
    for count in counts.values():
        p = count / length
        entropy -= p * math.log2(p)
    return entropy


def is_hardcoded_credential_literal(value: Any) -> bool:
    if not isinstance(value, str):
        return False
    trimmed = value.strip()
    if not trimmed:
        return False
    if SAFE_REFERENCE_RE.match(trimmed):
        return False
    if URL_USERINFO_SECRET_RE.match(trimmed):
        return True
    if re.match(r"^https?://", trimmed, re.IGNORECASE) and not URL_QUERY_SECRET_RE.search(trimmed):
        return False
    if KNOWN_SECRET_PREFIX_RE.match(trimmed):
        return True
    if re.match(r"^Bearer\s+[A-Za-z0-9._~+/=-]{6,}$", trimmed, re.IGNORECASE):
        return True
    if PLACEHOLDER_CREDENTIAL_RE.match(trimmed):
        return True
    if len(trimmed) >= 12 and _shannon_entropy(trimmed) >= 2.6:
        return True
    if len(trimmed) >= 6 and not re.search(r"\s", trimmed):
        return True
    return len(trimmed) > 0


def _to_canonical_env_placeholder(
    agent_id: Optional[str], field_path: str, inside_env_map: bool, leaf_key: str
) -> str:
    if inside_env_map:
        env_var = re.sub(r"[^A-Za-z0-9]+", "_", leaf_key).strip("_").upper()
        return f"${{{env_var or 'REDACTED_CREDENTIAL'}}}"

    norm_agent = re.sub(r"[^A-Za-z0-9]+", "_", str(agent_id or "CLAWDOCK")).strip("_").upper()
    camel_to_snake = re.sub(r"([a-z0-9])([A-Z])", r"\1_\2", field_path)
    norm_path = re.sub(r"[^A-Za-z0-9]+", "_", camel_to_snake).strip("_").upper()
    var_name = norm_path if norm_path.startswith(norm_agent) else f"{norm_agent}_{norm_path}"
    return f"env:{var_name or 'CLAWDOCK_CREDENTIAL'}"


def sanitize_pre_save_payload(
    payload: Any, agent_id: Optional[str] = None
) -> Tuple[Any, bool, List[str]]:
    sanitized_fields: List[str] = []
    modified = False

    def visit(node: Any, current_path: str, parent_key: str, in_env_map: bool) -> Any:
        nonlocal modified
        if isinstance(node, list):
            out_list = []
            for idx, item in enumerate(node):
                item_path = f"{current_path}[{idx}]"
                if isinstance(item, str) and is_secret_bearing_key(parent_key, "") and is_hardcoded_credential_literal(item):
                    sanitized_fields.append(item_path)
                    modified = True
                    out_list.append(_to_canonical_env_placeholder(agent_id, item_path, in_env_map, parent_key))
                else:
                    out_list.append(visit(item, item_path, parent_key, in_env_map))
            return out_list

        if isinstance(node, dict):
            out: Dict[str, Any] = {}
            for key, val in node.items():
                next_path = f"{current_path}.{key}" if current_path else str(key)
                child_is_env_map = key in ("customEnv", "vars") or (key == "env" and isinstance(val, dict))

                if isinstance(val, str):
                    is_env_secret = in_env_map and bool(ENV_VAR_SECRET_NAME_RE.search(str(key)))
                    is_secret_key = is_secret_bearing_key(str(key), parent_key)
                    if (is_env_secret or is_secret_key) and is_hardcoded_credential_literal(val):
                        out[key] = _to_canonical_env_placeholder(agent_id, next_path, in_env_map, str(key))
                        sanitized_fields.append(next_path)
                        modified = True
                        continue

                out[key] = visit(val, next_path, str(key), in_env_map or child_is_env_map)
            return out

        return copy.deepcopy(node)

    sanitized = visit(payload, "", "", False)
    return sanitized, modified, sanitized_fields


def _normalize_allow_from(val: Any, fallback: List[str]) -> List[str]:
    if isinstance(val, list):
        cleaned = [str(v or "").strip() for v in val if str(v or "").strip()]
        return cleaned or fallback
    if isinstance(val, str):
        cleaned = [v.strip() for v in val.split(",") if v.strip()]
        return cleaned or fallback
    return fallback


def sanitize_picoclaw_native_object(
    input_obj: Any, existing_base: Optional[Dict[str, Any]] = None
) -> Tuple[Dict[str, Any], List[str]]:
    src = input_obj if isinstance(input_obj, dict) else {}
    base = existing_base if isinstance(existing_base, dict) else {}
    removed_unknown = [k for k in src.keys() if k not in PICOCLAW_ALLOWED_TOP_LEVEL_KEYS]

    next_obj: Dict[str, Any] = {}
    for key in PICOCLAW_ALLOWED_TOP_LEVEL_KEYS:
        if key in base and base[key] is not None:
            next_obj[key] = copy.deepcopy(base[key])
        if key in src and src[key] is not None:
            next_obj[key] = copy.deepcopy(src[key])

    next_obj["version"] = convert_legacy_version_to_int(
        src.get("version") if src.get("version") is not None else base.get("version"),
        "picoclaw",
    )

    model_obj = src.get("model") if isinstance(src.get("model"), dict) else None
    security_obj = src.get("security") if isinstance(src.get("security"), dict) else None
    channels_obj = src.get("channels") if isinstance(src.get("channels"), dict) else None

    existing_agents = next_obj.get("agents") if isinstance(next_obj.get("agents"), dict) else {}
    existing_defaults = existing_agents.get("defaults") if isinstance(existing_agents.get("defaults"), dict) else {}

    model_id = str((model_obj or {}).get("model") or existing_defaults.get("model_name") or "qwen2.5-coder:7b").strip()
    provider = str((model_obj or {}).get("provider") or "").strip()
    api_base = str((model_obj or {}).get("baseUrl") or (model_obj or {}).get("base_url") or "").strip()
    api_key = str((model_obj or {}).get("apiKey") or (model_obj or {}).get("api_key") or "").strip()

    allowed_dirs = (security_obj or {}).get("allowedDirectories")
    workspace_dir = (
        existing_defaults.get("workspace")
        or (allowed_dirs[0] if isinstance(allowed_dirs, list) and allowed_dirs else None)
        or "~/.picoclaw/workspace"
    )

    merged_defaults: Dict[str, Any] = {
        "workspace": workspace_dir,
        "restrict_to_workspace": existing_defaults.get("restrict_to_workspace", True),
        "model_name": model_id,
        "max_tokens": existing_defaults.get("max_tokens", 2048),
        "context_window": existing_defaults.get("context_window", 32000),
        "temperature": existing_defaults.get("temperature", 0.4),
        **existing_defaults,
    }
    if security_obj and security_obj.get("sandboxMode") is not None:
        merged_defaults["restrict_to_workspace"] = security_obj.get("sandboxMode") != "unrestricted"
    if model_obj:
        if model_obj.get("model"):
            merged_defaults["model_name"] = model_id
        if model_obj.get("maxTokens") is not None:
            merged_defaults["max_tokens"] = int(model_obj["maxTokens"] or 2048)
        if model_obj.get("contextWindow") is not None:
            merged_defaults["context_window"] = int(model_obj["contextWindow"] or 32000)
        if model_obj.get("temperature") is not None:
            merged_defaults["temperature"] = float(model_obj["temperature"])

    next_obj["agents"] = {
        "list": existing_agents.get("list") if isinstance(existing_agents.get("list"), list) else [],
        "dispatch": existing_agents.get("dispatch") if isinstance(existing_agents.get("dispatch"), dict) else {"rules": []},
        **existing_agents,
        "defaults": merged_defaults,
    }

    current_model_list = list(next_obj.get("model_list") or []) if isinstance(next_obj.get("model_list"), list) else []
    if model_id:
        idx = next(
            (i for i, m in enumerate(current_model_list) if isinstance(m, dict) and (m.get("model_name") == model_id or m.get("model") == model_id)),
            -1,
        )
        if idx >= 0:
            entry = dict(current_model_list[idx])
            entry["model_name"] = entry.get("model_name") or model_id
            if provider:
                entry["provider"] = provider
            entry["model"] = model_id
            if api_base:
                entry["api_base"] = api_base
            if api_key:
                entry["api_keys"] = [api_key]
            current_model_list[idx] = entry
        elif current_model_list and model_obj:
            entry = dict(current_model_list[0])
            entry["model_name"] = model_id
            entry["model"] = model_id
            if provider:
                entry["provider"] = provider
            if api_base:
                entry["api_base"] = api_base
            if api_key:
                entry["api_keys"] = [api_key]
            current_model_list[0] = entry
        elif not current_model_list:
            new_entry: Dict[str, Any] = {
                "model_name": model_id,
                "provider": provider or "ollama",
                "model": model_id,
                "api_base": api_base or "http://localhost:11434",
            }
            if api_key:
                new_entry["api_keys"] = [api_key]
            current_model_list.append(new_entry)
    next_obj["model_list"] = current_model_list

    storage_obj = src.get("storage") if isinstance(src.get("storage"), dict) else None
    if storage_obj and storage_obj.get("autoSummarizeInterval") is not None:
        try:
            interval_val = int(storage_obj["autoSummarizeInterval"])
            if interval_val > 0:
                next_obj["agents"]["defaults"]["summarize_message_threshold"] = interval_val
        except (TypeError, ValueError):
            pass

    has_base_channel_list = isinstance(base.get("channel_list"), dict) and len(base["channel_list"]) > 0
    existing_channels = dict(next_obj.get("channel_list") or {}) if isinstance(next_obj.get("channel_list"), dict) else {}
    if not src.get("channel_list"):
        tg = (channels_obj or {}).get("telegram")
        if isinstance(tg, dict):
            tg_token_raw = str(tg.get("botToken") or "").strip()
            should_sync_tg = (
                not has_base_channel_list
                or bool(tg.get("enabled"))
                or (bool(tg_token_raw) and tg_token_raw != "env:PICOCLAW_TELEGRAM_TOKEN")
            )
            if should_sync_tg:
                prev_tg = dict(existing_channels.get("telegram") or {}) if isinstance(existing_channels.get("telegram"), dict) else {}
                prev_settings = dict(prev_tg.get("settings") or {}) if isinstance(prev_tg.get("settings"), dict) else {}
                existing_channels["telegram"] = {
                    **prev_tg,
                    "enabled": bool(tg.get("enabled")),
                    "type": prev_tg.get("type") or "telegram",
                    "allow_from": _normalize_allow_from(tg.get("allowedUsers"), prev_tg.get("allow_from") or ["@sipeed_user"]),
                    "settings": {
                        **prev_settings,
                        "token": str(tg.get("botToken") or prev_settings.get("token") or "env:PICOCLAW_TELEGRAM_TOKEN"),
                    },
                }

        dc = (channels_obj or {}).get("discord")
        if isinstance(dc, dict):
            dc_token_raw = str(dc.get("botToken") or "").strip()
            dc_guilds_raw = str(dc.get("guildIds") or "").strip()
            dc_webhook_raw = str(dc.get("webhookUrl") or "").strip()
            dc_users_raw = str(dc.get("allowedUsers") or "").strip()
            has_custom_dc = (
                bool(existing_channels.get("discord"))
                or (bool(dc_token_raw) and dc_token_raw != "env:DISCORD_BOT_TOKEN")
                or (bool(dc_guilds_raw) and dc_guilds_raw != "env:DISCORD_GUILD_ID")
                or bool(dc_users_raw)
                or bool(dc_webhook_raw)
            )
            should_sync_dc = (not has_base_channel_list and bool(dc.get("enabled"))) or has_custom_dc
            if should_sync_dc:
                prev_dc = dict(existing_channels.get("discord") or {}) if isinstance(existing_channels.get("discord"), dict) else {}
                prev_settings = dict(prev_dc.get("settings") or {}) if isinstance(prev_dc.get("settings"), dict) else {}
                resolved_token = (
                    dc_token_raw
                    if (dc_token_raw and dc_token_raw != "********")
                    else str(prev_settings.get("token") or "env:DISCORD_BOT_TOKEN")
                )
                allow_source = dc.get("allowedUsers") if dc_users_raw else None
                dc_settings = {**prev_settings, "token": resolved_token}
                if dc.get("requireMention") is not None:
                    dc_settings["mention_only"] = bool(dc.get("requireMention"))
                existing_channels["discord"] = {
                    **prev_dc,
                    "enabled": bool(dc.get("enabled")),
                    "type": prev_dc.get("type") or "discord",
                    "allow_from": _normalize_allow_from(allow_source, prev_dc.get("allow_from") or []),
                    "settings": dc_settings,
                }
    if existing_channels:
        next_obj["channel_list"] = existing_channels

    existing_gw = dict(next_obj.get("gateway") or {}) if isinstance(next_obj.get("gateway"), dict) else {}
    if existing_gw or src.get("port") is not None or src.get("logLevel") is not None:
        next_obj["gateway"] = {
            "host": existing_gw.get("host") or "localhost",
            "port": int(existing_gw.get("port") or src.get("port") or 8083),
            "hot_reload": bool(existing_gw.get("hot_reload", False)),
            "log_level": existing_gw.get("log_level") or src.get("logLevel") or "info",
        }

    return next_obj, removed_unknown


def _update_toml_version_and_secrets(
    raw_toml: str, agent_id: str = "zeroclaw"
) -> Tuple[str, bool, List[Dict[str, Any]], List[str]]:
    parsed = tomllib.loads(raw_toml)
    converted_fields: List[Dict[str, Any]] = []
    updated = raw_toml
    modified = False

    if isinstance(parsed.get("schema_version"), str):
        next_int = convert_legacy_version_to_int(parsed["schema_version"], agent_id)
        converted_fields.append({
            "field": "schema_version",
            "previousValue": str(parsed["schema_version"]),
            "convertedValue": next_int,
        })
        updated = re.sub(
            r'^(\s*schema_version\s*=\s*)(["\'])[^"\']*\2',
            rf"\g<1>{next_int}",
            updated,
            count=1,
            flags=re.MULTILINE,
        )
        modified = True
    elif "schema_version" not in parsed and agent_id == "zeroclaw":
        inferred_int = convert_legacy_version_to_int(
            parsed.get("version") or (parsed.get("agent") or {}).get("version"),
            agent_id,
        )
        converted_fields.append({
            "field": "schema_version",
            "previousValue": "missing",
            "convertedValue": inferred_int,
        })
        updated = f"schema_version = {inferred_int}\n\n{updated}"
        modified = True

    if isinstance(parsed.get("version"), str):
        next_int = convert_legacy_version_to_int(parsed["version"], agent_id)
        converted_fields.append({
            "field": "version",
            "previousValue": str(parsed["version"]),
            "convertedValue": next_int,
        })
        updated = re.sub(
            r'^(\s*version\s*=\s*)(["\'])[^"\']*\2',
            rf"\g<1>{next_int}",
            updated,
            count=1,
            flags=re.MULTILINE,
        )
        modified = True

    agent_section = parsed.get("agent")
    if isinstance(agent_section, dict) and isinstance(agent_section.get("version"), str):
        next_int = convert_legacy_version_to_int(agent_section["version"], agent_id)
        converted_fields.append({
            "field": "agent.version",
            "previousValue": str(agent_section["version"]),
            "convertedValue": next_int,
        })
        updated = re.sub(
            r'(\[agent\][\s\S]*?^\s*version\s*=\s*)(["\'])[^"\']*\2',
            rf"\g<1>{next_int}",
            updated,
            count=1,
            flags=re.MULTILINE,
        )
        modified = True

    reparsed = tomllib.loads(updated)
    sanitized_obj, secrets_modified, sanitized_fields = sanitize_pre_save_payload(reparsed, agent_id)
    if secrets_modified:
        lines = updated.splitlines()
        section_header_re = re.compile(r"^\s*\[([^\]]+)\]\s*(?:#.*)?$")
        for field_path in sanitized_fields:
            parts = field_path.split(".")
            leaf_key = parts[-1]
            target_section = ".".join(parts[:-1]) if len(parts) > 1 else ""
            cursor: Any = sanitized_obj
            for p in parts:
                if isinstance(cursor, dict) and p in cursor:
                    cursor = cursor[p]
                else:
                    cursor = None
                    break
            if isinstance(cursor, str):
                escaped_val = cursor.replace('"', '\\"')
                key_line_re = re.compile(rf'^(\s*{re.escape(leaf_key)}\s*=\s*)(["\'])[^"\']*\2')
                current_section = ""
                for idx, line in enumerate(lines):
                    sec_match = section_header_re.match(line)
                    if sec_match:
                        current_section = sec_match.group(1).strip()
                        continue
                    if current_section == target_section:
                        next_line, sub_count = key_line_re.subn(rf'\g<1>"{escaped_val}"', line, count=1)
                        if sub_count:
                            lines[idx] = next_line
        updated = "\n".join(lines) + ("\n" if updated.endswith("\n") else "")
        modified = True

    # Validate final TOML
    tomllib.loads(updated)
    return updated, modified, converted_fields, sanitized_fields


def sanitize_raw_config_pre_save(
    content: str, fmt: str, agent_id: Optional[str] = None
) -> Tuple[str, bool, List[str]]:
    if not isinstance(content, str) or not content.strip():
        return content, False, []

    if fmt == "json":
        try:
            parsed = json.loads(content)
        except Exception:
            return content, False, []
        if not isinstance(parsed, dict):
            return content, False, []
        working_obj = parsed
        schema_changed = False
        if agent_id == "picoclaw":
            pico_cleaned, removed_unknown = sanitize_picoclaw_native_object(working_obj)
            if removed_unknown or "agents" not in working_obj or not isinstance(working_obj.get("model_list"), list):
                working_obj = pico_cleaned
                schema_changed = True
        sanitized, modified, sanitized_fields = sanitize_pre_save_payload(working_obj, agent_id)
        version_changed = False
        if agent_id in ("picoclaw", "zeroclaw") and isinstance(sanitized, dict):
            if isinstance(sanitized.get("version"), str):
                sanitized["version"] = convert_legacy_version_to_int(sanitized["version"], agent_id)
                version_changed = True
            if isinstance(sanitized.get("schema_version"), str):
                sanitized["schema_version"] = convert_legacy_version_to_int(sanitized["schema_version"], agent_id)
                version_changed = True
        if not modified and not version_changed and not schema_changed:
            return content, False, []
        return json.dumps(sanitized, indent=2), True, sanitized_fields

    if fmt == "toml":
        try:
            updated, modified, _converted, sanitized_fields = _update_toml_version_and_secrets(
                content, agent_id or "zeroclaw"
            )
            return updated, modified, sanitized_fields
        except Exception:
            return content, False, []

    return content, False, []


def _confine_path(base_dir: str, file_name: str) -> Optional[Path]:
    if file_name not in ALLOWED_MIGRATION_FILENAMES:
        return None
    resolved_base = Path(base_dir).resolve()
    resolved_target = (resolved_base / file_name).resolve()
    if resolved_target.parent != resolved_base:
        return None
    return resolved_target


class SqliteConfigMigrator:
    def __init__(self, db_path: str):
        self.db_path = str(Path(db_path).resolve())
        os.makedirs(os.path.dirname(self.db_path), exist_ok=True)
        self._init_schema()

    def _connect(self) -> sqlite3.Connection:
        conn = sqlite3.connect(self.db_path)
        conn.row_factory = sqlite3.Row
        return conn

    def _init_schema(self) -> None:
        with self._connect() as conn:
            conn.execute("PRAGMA journal_mode = WAL;")
            conn.execute("PRAGMA foreign_keys = ON;")
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS schema_migrations (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    migration_key TEXT NOT NULL UNIQUE,
                    description TEXT NOT NULL,
                    applied_at TEXT NOT NULL,
                    status TEXT NOT NULL
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS agent_config_versions (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    agent_id TEXT NOT NULL,
                    file_path TEXT NOT NULL,
                    field_name TEXT NOT NULL,
                    previous_value TEXT,
                    converted_value INTEGER NOT NULL,
                    migrated_at TEXT NOT NULL,
                    UNIQUE(agent_id, file_path, field_name)
                )
                """
            )
            conn.execute(
                """
                CREATE TABLE IF NOT EXISTS migration_audit_log (
                    id INTEGER PRIMARY KEY AUTOINCREMENT,
                    migration_key TEXT NOT NULL,
                    agent_id TEXT NOT NULL,
                    file_path TEXT NOT NULL,
                    action TEXT NOT NULL,
                    sanitized_field_count INTEGER NOT NULL DEFAULT 0,
                    sanitized_fields_json TEXT NOT NULL DEFAULT '[]',
                    created_at TEXT NOT NULL
                )
                """
            )
            conn.commit()

    def _record_baseline(self, conn: sqlite3.Connection, key: str, description: str) -> None:
        now = datetime.datetime.now(datetime.timezone.utc).isoformat()
        conn.execute(
            """
            INSERT INTO schema_migrations (migration_key, description, applied_at, status)
            VALUES (?, ?, ?, ?)
            ON CONFLICT(migration_key) DO UPDATE SET
              description = excluded.description,
              status = excluded.status
            """,
            (key, description, now, "applied"),
        )

    def _upsert_version(
        self,
        conn: sqlite3.Connection,
        agent_id: str,
        file_path: str,
        field_name: str,
        previous_value: str,
        converted_value: int,
    ) -> None:
        now = datetime.datetime.now(datetime.timezone.utc).isoformat()
        conn.execute(
            """
            INSERT INTO agent_config_versions (
              agent_id, file_path, field_name, previous_value, converted_value, migrated_at
            )
            VALUES (?, ?, ?, ?, ?, ?)
            ON CONFLICT(agent_id, file_path, field_name) DO UPDATE SET
              previous_value = excluded.previous_value,
              converted_value = excluded.converted_value,
              migrated_at = excluded.migrated_at
            """,
            (agent_id, file_path, field_name, previous_value, converted_value, now),
        )

    def _insert_audit_log(
        self,
        conn: sqlite3.Connection,
        migration_key: str,
        agent_id: str,
        file_path: str,
        action: str,
        sanitized_fields: Sequence[str],
    ) -> None:
        now = datetime.datetime.now(datetime.timezone.utc).isoformat()
        conn.execute(
            """
            INSERT INTO migration_audit_log (
              migration_key, agent_id, file_path, action, sanitized_field_count, sanitized_fields_json, created_at
            )
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                migration_key,
                agent_id,
                file_path,
                action,
                len(sanitized_fields),
                json.dumps(list(sanitized_fields)),
                now,
            ),
        )

    def run_migrations(self, target_dirs: Sequence[str]) -> Dict[str, Any]:
        actions: List[Dict[str, Any]] = []
        seen_dirs = set()

        with self._connect() as conn:
            self._record_baseline(
                conn,
                "001_picoclaw_version_1_0_0_to_int",
                "Convert PicoClaw string version (e.g. 1.0.0) to integer schema version",
            )
            self._record_baseline(
                conn,
                "002_zeroclaw_version_1_0_0_to_int",
                "Convert ZeroClaw string version (e.g. 1.0.0) and schema_version to integer values",
            )
            self._record_baseline(
                conn,
                "003_persistence_agent_versions_to_int",
                "Normalize picoclaw and zeroclaw version fields in persistence.json to integers",
            )
            self._record_baseline(
                conn,
                "004_presave_secret_sanitization_baseline",
                "Sanitize hardcoded credential fields in agent configurations before persistence",
            )
            self._record_baseline(
                conn,
                "005_picoclaw_native_schema_cleanup",
                "Convert legacy ClawDock wrapper keys in picoclaw.json / config.json into valid PicoClaw native schema fields",
            )

            for raw_dir in target_dirs:
                if not raw_dir:
                    continue
                resolved_dir = str(Path(raw_dir).resolve())
                if resolved_dir in seen_dirs or not os.path.exists(resolved_dir):
                    continue
                seen_dirs.add(resolved_dir)

                for pico_name in ("picoclaw.json", "picoclaw_config.json", "config.json"):
                    if pico_name == "config.json" and "picoclaw" not in resolved_dir.lower():
                        continue
                    target = _confine_path(resolved_dir, pico_name)
                    if target and target.exists():
                        act = self._migrate_json_config(
                            conn,
                            str(target),
                            "picoclaw",
                            "001_picoclaw_version_1_0_0_to_int"
                            if pico_name == "picoclaw_config.json"
                            else "005_picoclaw_native_schema_cleanup",
                            enforce_strict_picoclaw_native=(pico_name != "picoclaw_config.json"),
                        )
                        if act:
                            actions.append(act)

                for zero_toml in ("zeroclaw.toml", "config.toml"):
                    target = _confine_path(resolved_dir, zero_toml)
                    if target and target.exists():
                        act = self._migrate_zeroclaw_toml(
                            conn, str(target), "002_zeroclaw_version_1_0_0_to_int"
                        )
                        if act:
                            actions.append(act)

                zero_json = _confine_path(resolved_dir, "zeroclaw_config.json")
                if zero_json and zero_json.exists():
                    act = self._migrate_json_config(
                        conn, str(zero_json), "zeroclaw", "002_zeroclaw_version_1_0_0_to_int"
                    )
                    if act:
                        actions.append(act)

                persist_file = _confine_path(resolved_dir, "persistence.json")
                if persist_file and persist_file.exists():
                    act = self._migrate_persistence_file(
                        conn, str(persist_file), "003_persistence_agent_versions_to_int"
                    )
                    if act:
                        actions.append(act)

            conn.commit()

        migrated_files_count = sum(1 for a in actions if a["action"] != "already_valid")
        sanitized_fields_count = sum(len(a["sanitizedFields"]) for a in actions)
        return {
            "success": True,
            "dbPath": self.db_path,
            "actions": actions,
            "migratedFilesCount": migrated_files_count,
            "sanitizedFieldsCount": sanitized_fields_count,
        }

    def _migrate_json_config(
        self,
        conn: sqlite3.Connection,
        file_path: str,
        agent_id: str,
        migration_key: str,
        enforce_strict_picoclaw_native: bool = False,
    ) -> Optional[Dict[str, Any]]:
        try:
            with open(file_path, "r", encoding="utf-8") as f:
                raw = f.read()
            if not raw.strip():
                return None
            parsed = json.loads(raw)
            if not isinstance(parsed, dict):
                return None

            converted_fields: List[Dict[str, Any]] = []
            modified = False
            schema_cleaned = False
            working = parsed

            cur_ver = working.get("version")
            if isinstance(cur_ver, bool) or not isinstance(cur_ver, int) or cur_ver < 1:
                prev = "missing" if cur_ver is None else str(cur_ver)
                next_int = convert_legacy_version_to_int(cur_ver, agent_id)
                working["version"] = next_int
                converted_fields.append({"field": "version", "previousValue": prev, "convertedValue": next_int})
                self._upsert_version(conn, agent_id, file_path, "version", prev, next_int)
                modified = True

            if "schema_version" in working and (
                isinstance(working["schema_version"], bool) or not isinstance(working["schema_version"], int)
            ):
                prev = str(working["schema_version"])
                next_int = convert_legacy_version_to_int(working["schema_version"], agent_id)
                working["schema_version"] = next_int
                converted_fields.append({"field": "schema_version", "previousValue": prev, "convertedValue": next_int})
                self._upsert_version(conn, agent_id, file_path, "schema_version", prev, next_int)
                modified = True

            if agent_id == "picoclaw" and enforce_strict_picoclaw_native:
                cleaned_pico, removed_unknown = sanitize_picoclaw_native_object(working)
                if removed_unknown or "agents" not in working or not isinstance(working.get("model_list"), list):
                    working = cleaned_pico
                    schema_cleaned = True
                    modified = True

            resolved_norm = str(Path(file_path).resolve()).replace("\\", "/")
            is_runtime_home = (
                resolved_norm.startswith("/home/")
                or resolved_norm.startswith("/opt/bots/home/")
                or resolved_norm.startswith("/root/")
            )

            final_obj = working
            sanitized_fields: List[str] = []
            if not is_runtime_home:
                final_obj, secrets_modified, sanitized_fields = sanitize_pre_save_payload(working, agent_id)
                if secrets_modified:
                    modified = True

            if modified:
                with open(file_path, "w", encoding="utf-8") as f:
                    json.dump(final_obj, f, indent=2)
                if is_runtime_home:
                    try:
                        os.chmod(file_path, 0o600)
                    except OSError:
                        pass
                action_type = (
                    "version_converted"
                    if converted_fields
                    else ("schema_cleaned" if schema_cleaned else "secrets_sanitized")
                )
                self._insert_audit_log(conn, migration_key, agent_id, file_path, action_type, sanitized_fields)
                return {
                    "migrationKey": migration_key,
                    "agentId": agent_id,
                    "filePath": file_path,
                    "action": action_type,
                    "convertedFields": converted_fields,
                    "sanitizedFields": sanitized_fields,
                }

            self._upsert_version(conn, agent_id, file_path, "version", str(working["version"]), int(working["version"]))
            return {
                "migrationKey": migration_key,
                "agentId": agent_id,
                "filePath": file_path,
                "action": "already_valid",
                "convertedFields": [],
                "sanitizedFields": [],
            }
        except Exception:
            return None

    def _migrate_zeroclaw_toml(
        self, conn: sqlite3.Connection, file_path: str, migration_key: str
    ) -> Optional[Dict[str, Any]]:
        try:
            with open(file_path, "r", encoding="utf-8") as f:
                raw = f.read()
            if not raw.strip():
                return None
            parsed = tomllib.loads(raw)
            if os.path.basename(file_path) == "config.toml":
                id_hint = str((parsed.get("agent") or {}).get("id") or parsed.get("agent_id") or "").lower()
                if id_hint and id_hint != "zeroclaw":
                    return None

            updated, modified, converted_fields, sanitized_fields = _update_toml_version_and_secrets(raw, "zeroclaw")
            for cf in converted_fields:
                self._upsert_version(conn, "zeroclaw", file_path, cf["field"], cf["previousValue"], int(cf["convertedValue"]))

            if modified:
                with open(file_path, "w", encoding="utf-8") as f:
                    f.write(updated)
                action_type = "version_converted" if converted_fields else "secrets_sanitized"
                self._insert_audit_log(conn, migration_key, "zeroclaw", file_path, action_type, sanitized_fields)
                return {
                    "migrationKey": migration_key,
                    "agentId": "zeroclaw",
                    "filePath": file_path,
                    "action": action_type,
                    "convertedFields": converted_fields,
                    "sanitizedFields": sanitized_fields,
                }

            cur_ver = int(parsed.get("schema_version") or (parsed.get("agent") or {}).get("version") or 1)
            self._upsert_version(conn, "zeroclaw", file_path, "schema_version", str(cur_ver), cur_ver)
            return {
                "migrationKey": migration_key,
                "agentId": "zeroclaw",
                "filePath": file_path,
                "action": "already_valid",
                "convertedFields": [],
                "sanitizedFields": [],
            }
        except Exception:
            return None

    def _migrate_persistence_file(
        self, conn: sqlite3.Connection, file_path: str, migration_key: str
    ) -> Optional[Dict[str, Any]]:
        try:
            with open(file_path, "r", encoding="utf-8") as f:
                raw = f.read()
            if not raw.strip():
                return None
            parsed = json.loads(raw)
            if not isinstance(parsed, dict):
                return None

            converted_fields: List[Dict[str, Any]] = []
            sanitized_fields: List[str] = []
            modified = False

            configs = parsed.get("configs")
            if isinstance(configs, dict):
                for aid in ("picoclaw", "zeroclaw"):
                    cfg = configs.get(aid)
                    if isinstance(cfg, dict):
                        if isinstance(cfg.get("version"), str):
                            prev = str(cfg["version"])
                            next_int = convert_legacy_version_to_int(cfg["version"], aid)
                            cfg["version"] = next_int
                            converted_fields.append({
                                "field": f"configs.{aid}.version",
                                "previousValue": prev,
                                "convertedValue": next_int,
                            })
                            self._upsert_version(conn, aid, file_path, f"configs.{aid}.version", prev, next_int)
                            modified = True
                        sanitized_cfg, sec_mod, sec_fields = sanitize_pre_save_payload(cfg, aid)
                        if sec_mod:
                            configs[aid] = sanitized_cfg
                            sanitized_fields.extend(f"configs.{aid}.{sf}" for sf in sec_fields)
                            modified = True

                for aid, cfg in list(configs.items()):
                    if aid in ("picoclaw", "zeroclaw") or not isinstance(cfg, dict):
                        continue
                    sanitized_cfg, sec_mod, sec_fields = sanitize_pre_save_payload(cfg, aid)
                    if sec_mod:
                        configs[aid] = sanitized_cfg
                        sanitized_fields.extend(f"configs.{aid}.{sf}" for sf in sec_fields)
                        modified = True

            if isinstance(parsed.get("gateway"), dict):
                sanitized_gw, sec_mod, sec_fields = sanitize_pre_save_payload(parsed["gateway"], "openclaw")
                if sec_mod:
                    parsed["gateway"] = sanitized_gw
                    sanitized_fields.extend(f"gateway.{sf}" for sf in sec_fields)
                    modified = True

            if modified:
                with open(file_path, "w", encoding="utf-8") as f:
                    json.dump(parsed, f, indent=2)
                action_type = "version_converted" if converted_fields else "secrets_sanitized"
                self._insert_audit_log(conn, migration_key, "picoclaw,zeroclaw", file_path, action_type, sanitized_fields)
                return {
                    "migrationKey": migration_key,
                    "agentId": "persistence",
                    "filePath": file_path,
                    "action": action_type,
                    "convertedFields": converted_fields,
                    "sanitizedFields": sanitized_fields,
                }

            return {
                "migrationKey": migration_key,
                "agentId": "persistence",
                "filePath": file_path,
                "action": "already_valid",
                "convertedFields": [],
                "sanitizedFields": [],
            }
        except Exception:
            return None

    def record_runtime_sanitization(
        self, agent_id: str, target_path: str, sanitized_fields: Sequence[str]
    ) -> None:
        if not sanitized_fields:
            return
        with self._connect() as conn:
            self._insert_audit_log(
                conn,
                "004_presave_secret_sanitization_baseline",
                agent_id,
                target_path,
                "secrets_sanitized",
                sanitized_fields,
            )
            conn.commit()

    def get_status(self) -> Dict[str, Any]:
        with self._connect() as conn:
            migrations = [
                {
                    "migrationKey": r["migration_key"],
                    "description": r["description"],
                    "appliedAt": r["applied_at"],
                    "status": r["status"],
                }
                for r in conn.execute(
                    "SELECT migration_key, description, applied_at, status FROM schema_migrations ORDER BY id ASC"
                ).fetchall()
            ]
            versions = [
                {
                    "agentId": r["agent_id"],
                    "filePath": r["file_path"],
                    "fieldName": r["field_name"],
                    "previousValue": r["previous_value"],
                    "convertedValue": int(r["converted_value"]),
                    "migratedAt": r["migrated_at"],
                }
                for r in conn.execute(
                    "SELECT agent_id, file_path, field_name, previous_value, converted_value, migrated_at FROM agent_config_versions ORDER BY id ASC"
                ).fetchall()
            ]
            audit_rows = []
            for r in conn.execute(
                "SELECT migration_key, agent_id, file_path, action, sanitized_field_count, sanitized_fields_json, created_at FROM migration_audit_log ORDER BY id DESC LIMIT 50"
            ).fetchall():
                try:
                    fields = json.loads(r["sanitized_fields_json"] or "[]")
                except Exception:
                    fields = []
                audit_rows.append({
                    "migrationKey": r["migration_key"],
                    "agentId": r["agent_id"],
                    "filePath": r["file_path"],
                    "action": r["action"],
                    "sanitizedFieldCount": int(r["sanitized_field_count"] or 0),
                    "sanitizedFields": fields if isinstance(fields, list) else [],
                    "createdAt": r["created_at"],
                })
        return {
            "dbPath": self.db_path,
            "appliedMigrations": migrations,
            "agentConfigVersions": versions,
            "recentAuditLog": audit_rows,
        }
