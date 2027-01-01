"""ZeroClaw v4 (schema_version = 4) TOML parsing, generation, and lossless merge helpers."""

from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional, Tuple

try:
    import tomllib
except ModuleNotFoundError:  # pragma: no cover - Python <3.11 fallback
    import tomli as tomllib  # type: ignore

_SECTION_HEADER_RE = re.compile(r"^\s*\[([^\]]+)\]\s*(?:#.*)?$")
_KEY_ASSIGN_RE = re.compile(r"^\s*([A-Za-z0-9_-]+)\s*=")
_ENV_PLACEHOLDER_RE = re.compile(r"^(?:env:[A-Za-z0-9_.-]+|\$\{[A-Za-z_][A-Za-z0-9_]*\})$")


def _split_provider_ref(ref: Any) -> Optional[Tuple[str, str]]:
    if not isinstance(ref, str):
        return None
    trimmed = ref.strip()
    if not trimmed:
        return None
    if "." not in trimmed:
        return trimmed, "default"
    family, alias = trimmed.split(".", 1)
    family = family.strip()
    alias = alias.strip() or "default"
    return (family, alias) if family else None


def _lookup_model_provider(
    models_root: Any, ref_str: Optional[str] = None
) -> Optional[Tuple[str, str, Dict[str, Any]]]:
    if not isinstance(models_root, dict):
        return None
    split = _split_provider_ref(ref_str)
    if split:
        fam, alias = split
        fam_obj = models_root.get(fam)
        if isinstance(fam_obj, dict):
            aliased = fam_obj.get(alias)
            if isinstance(aliased, dict):
                return fam, alias, aliased
            if any(k in fam_obj for k in ("model", "uri", "api_key", "base_url")):
                return fam, "default", fam_obj
            for k, v in fam_obj.items():
                if isinstance(v, dict) and any(mk in v for mk in ("model", "uri", "api_key", "base_url")):
                    return fam, str(k), v
    for fam, fam_obj in models_root.items():
        if not isinstance(fam_obj, dict):
            continue
        if any(k in fam_obj for k in ("model", "uri", "api_key", "base_url")):
            return str(fam), "default", fam_obj
        for al, entry in fam_obj.items():
            if isinstance(entry, dict) and any(mk in entry for mk in ("model", "uri", "api_key", "base_url")):
                return str(fam), str(al), entry
    return None


def _to_csv(val: Any) -> str:
    if isinstance(val, list):
        return ", ".join(str(v).strip() for v in val if str(v).strip())
    if isinstance(val, str):
        return val.strip()
    return ""


def _safe_token_ref(raw_token: Any, default_ref: str) -> str:
    if not isinstance(raw_token, str):
        return ""
    trimmed = raw_token.strip()
    if not trimmed:
        return ""
    if _ENV_PLACEHOLDER_RE.match(trimmed):
        return trimmed
    return default_ref


def extract_zeroclaw_v4_fields(raw: Any) -> Dict[str, Any]:
    result: Dict[str, Any] = {
        "is_v4": False,
        "schema_version": int(raw.get("schema_version") or 1) if isinstance(raw, dict) else 1,
        "agent_alias": "main",
    }
    if not isinstance(raw, dict):
        return result

    agents_tbl = raw.get("agents") if isinstance(raw.get("agents"), dict) else {}
    agent_entries = [
        (str(k), v)
        for k, v in agents_tbl.items()
        if k not in ("defaults", "entries") and isinstance(v, dict)
    ]

    providers_tbl = raw.get("providers") if isinstance(raw.get("providers"), dict) else {}
    has_v4 = bool(
        (isinstance(raw.get("schema_version"), int) and raw.get("schema_version", 1) >= 2)
        or agent_entries
        or isinstance(providers_tbl.get("models"), dict)
        or isinstance(raw.get("memory"), dict)
        or isinstance(raw.get("risk_profiles"), dict)
        or isinstance(raw.get("runtime_profiles"), dict)
    )
    if not has_v4:
        return result

    result["is_v4"] = True
    chosen_pair = next(
        ((k, v) for k, v in agent_entries if k in ("main", "zeroclaw", "amy")),
        agent_entries[0] if agent_entries else None,
    )
    agent_alias = chosen_pair[0] if chosen_pair else "main"
    agent_entry = chosen_pair[1] if chosen_pair else None
    result["agent_alias"] = agent_alias

    if isinstance(agent_entry, dict):
        name_val = agent_entry.get("name")
        result["agent_name"] = name_val.strip() if isinstance(name_val, str) and name_val.strip() else agent_alias
        sp = agent_entry.get("system_prompt")
        if isinstance(sp, str) and sp.strip():
            result["system_prompt"] = sp
        channels_list = agent_entry.get("channels")
        if isinstance(channels_list, list):
            for binding in channels_list:
                if not isinstance(binding, str):
                    continue
                if binding.startswith("discord.") and "bound_discord_alias" not in result:
                    result["bound_discord_alias"] = binding.split(".", 1)[1].strip()
                elif binding.startswith("telegram.") and "bound_telegram_alias" not in result:
                    result["bound_telegram_alias"] = binding.split(".", 1)[1].strip()

    runtime_profiles = raw.get("runtime_profiles") if isinstance(raw.get("runtime_profiles"), dict) else {}
    rp_name = agent_entry.get("runtime_profile") if isinstance(agent_entry, dict) else None
    runtime_profile = (
        runtime_profiles.get(rp_name)
        if isinstance(rp_name, str) and isinstance(runtime_profiles.get(rp_name), dict)
        else next((v for v in runtime_profiles.values() if isinstance(v, dict)), None)
    )

    risk_profiles = raw.get("risk_profiles") if isinstance(raw.get("risk_profiles"), dict) else {}
    rk_name = agent_entry.get("risk_profile") if isinstance(agent_entry, dict) else None
    risk_profile = (
        risk_profiles.get(rk_name)
        if isinstance(rk_name, str) and isinstance(risk_profiles.get(rk_name), dict)
        else next((v for v in risk_profiles.values() if isinstance(v, dict)), None)
    )

    if isinstance(risk_profile, dict):
        if risk_profile.get("sandbox_enabled") is False:
            sb_mode = "unrestricted"
        elif risk_profile.get("workspace_only"):
            sb_mode = "host_restricted"
        else:
            sb_mode = "docker_isolated"
        sec: Dict[str, Any] = {"sandboxMode": sb_mode}
        if isinstance(risk_profile.get("allowed_directories"), list):
            sec["allowedDirectories"] = risk_profile["allowed_directories"]
        result["security"] = sec

    mp_ref = agent_entry.get("model_provider") if isinstance(agent_entry, dict) and isinstance(agent_entry.get("model_provider"), str) else None
    result["model_provider_ref"] = mp_ref
    resolved = _lookup_model_provider(providers_tbl.get("models"), mp_ref)
    if resolved:
        fam, _al, entry = resolved
        result["provider"] = fam
        if isinstance(entry.get("model"), str):
            result["model"] = entry["model"]
        base_url = entry.get("uri") or entry.get("base_url") or entry.get("baseUrl")
        if isinstance(base_url, str) and base_url.strip():
            result["base_url"] = base_url.strip()
        if entry.get("temperature") is not None:
            result["temperature"] = float(entry["temperature"])
        max_tok = entry.get("max_tokens") or entry.get("maxTokens")
        if max_tok is not None:
            result["max_tokens"] = int(max_tok)
        ctx_val = entry.get("context_window") or entry.get("num_ctx") or entry.get("contextWindow") or (
            runtime_profile.get("max_context_tokens") if isinstance(runtime_profile, dict) else None
        )
        if ctx_val is not None:
            result["context_window"] = int(ctx_val)
        fb_list = entry.get("fallback")
        if isinstance(fb_list, list) and fb_list:
            fb_ref = str(fb_list[0] or "").strip()
            if fb_ref:
                fb_resolved = _lookup_model_provider(providers_tbl.get("models"), fb_ref)
                fb_split = _split_provider_ref(fb_ref)
                fb_fam = fb_resolved[0] if fb_resolved else (fb_split[0] if fb_split else "openrouter")
                fb_mod = (fb_resolved[2].get("model") if fb_resolved else None) or fb_ref
                fb_uri = (fb_resolved[2].get("uri") or fb_resolved[2].get("base_url") if fb_resolved else "") or ""
                result["fallback"] = {
                    "enabled": True,
                    "provider": fb_fam,
                    "fallbackProvider": fb_fam,
                    "model": fb_mod,
                    "fallbackModel": fb_mod,
                    **({"baseUrl": fb_uri} if fb_uri else {}),
                }
    elif isinstance(runtime_profile, dict) and runtime_profile.get("max_context_tokens") is not None:
        result["context_window"] = int(runtime_profile["max_context_tokens"])

    raw_mem = raw.get("memory") if isinstance(raw.get("memory"), dict) else None
    raw_stor = raw.get("storage") if isinstance(raw.get("storage"), dict) else None
    if raw_mem is not None or raw_stor is not None:
        raw_backend_ref = str(
            (raw_mem or {}).get("backend")
            or (raw_stor or {}).get("memory_backend")
            or (raw_stor or {}).get("memoryBackend")
            or ""
        ).strip()
        if "." in raw_backend_ref:
            base_backend, backend_alias = raw_backend_ref.split(".", 1)
        else:
            base_backend, backend_alias = raw_backend_ref, "default"
        base_backend = base_backend.strip()
        backend_alias = backend_alias.strip() or "default"

        plugins_map = (raw_mem or {}).get("plugins") if isinstance((raw_mem or {}).get("plugins"), dict) else {}
        plugin_cfg = plugins_map.get(base_backend) if isinstance(plugins_map.get(base_backend), dict) else next(
            (v for v in plugins_map.values() if isinstance(v, dict)),
            {},
        )

        typed_stor_map = (raw_stor or {}).get(base_backend) if base_backend and isinstance((raw_stor or {}).get(base_backend), dict) else {}
        typed_stor_cfg = typed_stor_map.get(backend_alias) if isinstance(typed_stor_map.get(backend_alias), dict) else next(
            (v for v in typed_stor_map.values() if isinstance(v, dict)),
            {},
        )

        storage_out: Dict[str, Any] = {}
        if base_backend:
            storage_out["memoryBackend"] = base_backend
        vec_url = (
            plugin_cfg.get("api_uri")
            or plugin_cfg.get("url")
            or plugin_cfg.get("endpoint")
            or typed_stor_cfg.get("url")
            or typed_stor_cfg.get("api_uri")
            or (raw_stor or {}).get("vector_db_url")
            or (raw_stor or {}).get("vectorDbUrl")
        )
        if isinstance(vec_url, str) and vec_url.strip():
            storage_out["vectorDbUrl"] = vec_url.strip()
        db_path = (
            plugin_cfg.get("db_path")
            or plugin_cfg.get("path")
            or typed_stor_cfg.get("db_path")
            or typed_stor_cfg.get("path")
            or (raw_stor or {}).get("db_path")
            or (raw_stor or {}).get("dbPath")
        )
        if isinstance(db_path, str) and db_path.strip():
            storage_out["dbPath"] = db_path.strip()
        emb_model = (raw_mem or {}).get("embedding_model") or (raw_stor or {}).get("embedding_model") or (raw_stor or {}).get("embeddingModel")
        if isinstance(emb_model, str) and emb_model.strip():
            storage_out["embeddingModel"] = emb_model.strip()
        auto_sum = (
            plugin_cfg.get("auto_summarize_interval")
            or typed_stor_cfg.get("auto_summarize_interval")
            or (raw_stor or {}).get("auto_summarize_interval")
            or (raw_stor or {}).get("autoSummarizeInterval")
        )
        if auto_sum is not None:
            storage_out["autoSummarizeInterval"] = int(auto_sum)
        max_turns = (
            plugin_cfg.get("max_history_turns")
            or typed_stor_cfg.get("max_history_turns")
            or (raw_stor or {}).get("max_history_turns")
            or (raw_stor or {}).get("maxHistoryTurns")
            or (runtime_profile.get("max_history_messages") if isinstance(runtime_profile, dict) else None)
        )
        if max_turns is not None:
            storage_out["maxHistoryTurns"] = int(max_turns)
        cache_mb = (raw_mem or {}).get("embedding_cache_size_mb") or (raw_stor or {}).get("embedding_cache_size_mb") or (raw_stor or {}).get("embeddingCacheSizeMb")
        if cache_mb is not None:
            storage_out["embeddingCacheSizeMb"] = max(16, min(4096, int(round(float(cache_mb)))))
        if storage_out:
            result["storage"] = storage_out

    channels_tbl = raw.get("channels") if isinstance(raw.get("channels"), dict) else {}
    raw_dc = channels_tbl.get("discord")
    if isinstance(raw_dc, dict):
        is_direct = any(k in raw_dc for k in ("enabled", "bot_token", "guild_ids"))
        dc_entry = (
            raw_dc
            if is_direct
            else raw_dc.get(result.get("bound_discord_alias") or "")
            or raw_dc.get("main")
            or raw_dc.get("discord")
            or next((v for v in raw_dc.values() if isinstance(v, dict)), None)
        )
        if isinstance(dc_entry, dict):
            mention_val = (
                bool(dc_entry["mention_only"])
                if "mention_only" in dc_entry
                else (bool(dc_entry["require_mention"]) if "require_mention" in dc_entry else False)
            )
            result["discord"] = {
                "enabled": bool(dc_entry.get("enabled")),
                "botToken": _safe_token_ref(dc_entry.get("bot_token"), "env:ZEROCLAW_DISCORD_TOKEN"),
                "guildIds": _to_csv(dc_entry.get("guild_ids")),
                "allowedChannels": _to_csv(dc_entry.get("channel_ids") or dc_entry.get("allowed_channels")),
                "allowedUsers": _to_csv(dc_entry.get("allowed_users")),
                "requireMention": mention_val,
            }

    raw_tg = channels_tbl.get("telegram")
    if isinstance(raw_tg, dict):
        is_direct = any(k in raw_tg for k in ("enabled", "bot_token"))
        tg_entry = (
            raw_tg
            if is_direct
            else raw_tg.get(result.get("bound_telegram_alias") or "")
            or raw_tg.get("main")
            or next((v for v in raw_tg.values() if isinstance(v, dict)), None)
        )
        if isinstance(tg_entry, dict):
            result["telegram"] = {
                "enabled": bool(tg_entry.get("enabled", True)),
                "botToken": _safe_token_ref(tg_entry.get("bot_token"), "env:ZEROCLAW_TELEGRAM_TOKEN") or "env:ZEROCLAW_TELEGRAM_TOKEN",
                "allowedUsers": _to_csv(tg_entry.get("allowed_users")),
                "mode": str(tg_entry.get("mode") or "polling"),
            }

    return result


def _format_toml_literal(val: Any) -> str:
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, int):
        return str(val)
    if isinstance(val, float):
        return str(val)
    if isinstance(val, list):
        return "[" + ", ".join(json.dumps(str(v)) for v in val) + "]"
    return json.dumps(str(val if val is not None else ""))


def _upsert_toml_section_keys(
    raw_lines: List[str], section_name: str, entries: List[Tuple[str, Any]]
) -> List[str]:
    if not entries:
        return raw_lines
    lines = list(raw_lines)
    sec_start = -1
    sec_end = len(lines)
    for idx, line in enumerate(lines):
        m = _SECTION_HEADER_RE.match(line)
        if m:
            if sec_start == -1 and m.group(1).strip() == section_name:
                sec_start = idx
            elif sec_start != -1:
                sec_end = idx
                break

    if sec_start == -1:
        if lines and lines[-1].strip():
            lines.append("")
        lines.append(f"[{section_name}]")
        for k, v in entries:
            lines.append(f"{k} = {_format_toml_literal(v)}")
        return lines

    update_map = {k: f"{k} = {_format_toml_literal(v)}" for k, v in entries}
    replaced = set()
    for idx in range(sec_start + 1, sec_end):
        km = _KEY_ASSIGN_RE.match(lines[idx])
        if km and km.group(1) in update_map:
            lines[idx] = update_map[km.group(1)]
            replaced.add(km.group(1))

    missing = [update_map[k] for k, _ in entries if k not in replaced]
    if missing:
        insert_at = sec_end
        while insert_at > sec_start + 1 and not lines[insert_at - 1].strip():
            insert_at -= 1
        lines[insert_at:insert_at] = missing
    return lines


def _format_toml_inline_table(obj: Dict[str, str]) -> str:
    inner = ", ".join(f"{k} = {json.dumps(str(v if v is not None else ''))}" for k, v in obj.items())
    return f"{{ {inner} }}"


def _upsert_zeroclaw_everos_mcp_server(
    raw_lines: List[str],
    parsed: Dict[str, Any],
    everos_url: str,
    everos_user_id: str = "zeroclaw",
    everos_transport: str = "stdio",
) -> List[str]:
    lines = list(raw_lines)
    any_header_re = re.compile(r"^\s*\[+[^\]]+\]+\s*(?:#.*)?$")
    mcp_header_re = re.compile(r"^\s*\[\[mcp\.servers\]\]\s*(?:#.*)?$")
    name_re = re.compile(r"""^\s*name\s*=\s*["']([^"']+)["']""")

    mcp_obj = parsed.get("mcp") if isinstance(parsed.get("mcp"), dict) else {}
    existing_servers = mcp_obj.get("servers") if isinstance(mcp_obj.get("servers"), list) else []
    parsed_everos: Dict[str, Any] = next(
        (s for s in existing_servers if isinstance(s, dict) and str(s.get("name") or "") == "everos"),
        {},
    )
    parsed_env = {
        str(k): str(v if v is not None else "")
        for k, v in (parsed_everos.get("env") or {}).items()
    } if isinstance(parsed_everos.get("env"), dict) else {}

    match_start = -1
    match_end = len(lines)
    for idx, line in enumerate(lines):
        if not mcp_header_re.match(line):
            continue
        block_end = len(lines)
        for j in range(idx + 1, len(lines)):
            if any_header_re.match(lines[j]):
                block_end = j
                break
        if any((m := name_re.match(ln)) and m.group(1) == "everos" for ln in lines[idx + 1 : block_end]):
            match_start = idx
            match_end = block_end
            break

    is_http = (
        parsed_everos.get("transport") == "http"
        or (bool(parsed_everos.get("url")) and not parsed_everos.get("command"))
        or (
            match_start != -1
            and any(re.match(r"""^\s*transport\s*=\s*["']http["']""", ln) for ln in lines[match_start + 1 : match_end])
        )
    )

    next_env: Dict[str, str] = {
        **parsed_env,
        "EVEROS_BASE_URL": everos_url,
        "EVEROS_USER_ID": everos_user_id,
    }
    if not is_http:
        next_env["EVEROS_MCP_TRANSPORT"] = str(parsed_env.get("EVEROS_MCP_TRANSPORT") or everos_transport or "stdio")

    if match_start != -1:
        if not is_http:
            has_transport = any(re.match(r"^\s*transport\s*=", ln) for ln in lines[match_start + 1 : match_end])
            has_command = any(re.match(r"^\s*command\s*=", ln) for ln in lines[match_start + 1 : match_end])
            extra_head: List[str] = []
            if not has_transport:
                extra_head.append('transport = "stdio"')
            if not has_command:
                extra_head.extend(['command = "everos-mcp"', "args = []"])
            if extra_head:
                head_insert = match_end
                while head_insert > match_start + 1 and not lines[head_insert - 1].strip():
                    head_insert -= 1
                lines[head_insert:head_insert] = extra_head
                match_end += len(extra_head)

        env_line_idx = next(
            (i for i in range(match_start + 1, match_end) if re.match(r"^\s*env\s*=", lines[i])),
            -1,
        )
        if env_line_idx != -1:
            lines[env_line_idx] = f"env = {_format_toml_inline_table(next_env)}"
            return lines

        if match_end < len(lines) and re.match(r"^\s*\[mcp\.servers\.env\]\s*(?:#.*)?$", lines[match_end]):
            sub_end = len(lines)
            for k in range(match_end + 1, len(lines)):
                if any_header_re.match(lines[k]):
                    sub_end = k
                    break
            needed = {k: f"{k} = {json.dumps(v)}" for k, v in next_env.items()}
            for k in range(match_end + 1, sub_end):
                km = _KEY_ASSIGN_RE.match(lines[k])
                if km and km.group(1) in needed:
                    lines[k] = needed.pop(km.group(1))
            if needed:
                sub_insert = sub_end
                while sub_insert > match_end + 1 and not lines[sub_insert - 1].strip():
                    sub_insert -= 1
                lines[sub_insert:sub_insert] = list(needed.values())
            return lines

        insert_at = match_end
        while insert_at > match_start + 1 and not lines[insert_at - 1].strip():
            insert_at -= 1
        lines.insert(insert_at, f"env = {_format_toml_inline_table(next_env)}")
        return lines

    new_block = [
        "[[mcp.servers]]",
        'name = "everos"',
        'transport = "stdio"',
        'command = "everos-mcp"',
        "args = []",
        f"env = {_format_toml_inline_table(next_env)}",
    ]
    onboard_idx = next(
        (i for i, ln in enumerate(lines) if re.match(r"^\s*\[onboard_state\]\s*(?:#.*)?$", ln)),
        -1,
    )
    if onboard_idx != -1:
        insert_block = ([] if (onboard_idx > 0 and not lines[onboard_idx - 1].strip()) else [""]) + new_block + [""]
        lines[onboard_idx:onboard_idx] = insert_block
        return lines

    if lines and lines[-1].strip():
        lines.append("")
    lines.extend(new_block)
    return lines


def build_default_zeroclaw_v4_toml(cfg: Optional[Dict[str, Any]] = None) -> str:
    cfg = cfg if isinstance(cfg, dict) else {}
    m = cfg.get("model") if isinstance(cfg.get("model"), dict) else {}
    sec = cfg.get("security") if isinstance(cfg.get("security"), dict) else {}
    sto = cfg.get("storage") if isinstance(cfg.get("storage"), dict) else {}
    ch = cfg.get("channels") if isinstance(cfg.get("channels"), dict) else {}
    fb = cfg.get("fallback") if isinstance(cfg.get("fallback"), dict) else {}

    provider = str(m.get("provider") or "deepseek").strip()
    model = str(m.get("model") or "deepseek-r1").strip()
    api_key = str(m.get("apiKey") or "").strip()
    base_url = str(m.get("baseUrl") or "").strip()
    temperature = float(m.get("temperature") if m.get("temperature") is not None else 0.2)
    max_tokens = int(m.get("maxTokens") or 4096)
    context_window = int(m.get("contextWindow") or 64000)

    dc = ch.get("discord") if isinstance(ch.get("discord"), dict) else {}
    tg = ch.get("telegram") if isinstance(ch.get("telegram"), dict) else {}
    tg_enabled = bool(tg.get("enabled", True))
    has_discord = bool(dc and (dc.get("enabled") or dc.get("botToken") or dc.get("guildIds") or dc.get("allowedChannels")))
    agent_channels: List[str] = []
    if tg_enabled:
        agent_channels.append("telegram.main")
    if has_discord:
        agent_channels.append("discord.main")
    if not agent_channels:
        agent_channels.append("telegram.main")

    raw_backend = str(sto.get("memoryBackend") or "everos").strip()
    mem_backend_ref = f"{raw_backend}.default" if raw_backend in ("sqlite", "markdown") else raw_backend
    cache_mb = int(sto.get("embeddingCacheSizeMb") or 64)
    cache_entries = max(1000, cache_mb * 150)

    sb_mode = str(sec.get("sandboxMode") or "docker_isolated")
    allowed_dirs = sec.get("allowedDirectories") if isinstance(sec.get("allowedDirectories"), list) else ["/var/zeroclaw/workspace"]

    lines = [
        "schema_version = 4",
        "",
        "[tools]",
        'optional = ["*"]',
        "",
        "[agents.main]",
        f"channels = {json.dumps(agent_channels)}",
        f'model_provider = "{provider}.default"',
        'risk_profile = "default"',
        'runtime_profile = "default"',
        "",
        "[risk_profiles.default]",
        f'level = "{("full" if sb_mode == "unrestricted" else "standard")}"',
        f"sandbox_enabled = {('false' if sb_mode == 'unrestricted' else 'true')}",
        f"workspace_only = {('true' if sb_mode == 'host_restricted' else 'false')}",
        f"allowed_directories = {json.dumps(allowed_dirs)}",
        "",
        "[risk_profiles.default.delegation_policy]",
        'mode = "allow"',
        "",
        "[runtime_profiles.default]",
        "agentic = true",
        f"max_context_tokens = {context_window}",
        f"max_history_messages = {int(sto.get('maxHistoryTurns') or 40)}",
        "max_tool_iterations = 50",
        "parallel_tools = true",
        "",
        f"[providers.models.{provider}.default]",
        f"model = {json.dumps(model)}",
        f"temperature = {temperature}",
        f"max_tokens = {max_tokens}",
        f"context_window = {context_window}",
    ]
    if provider.lower() == "ollama":
        lines.append(f"num_ctx = {context_window}")
    if api_key:
        lines.append(f"api_key = {json.dumps(api_key)}")
    if base_url:
        lines.append(f"uri = {json.dumps(base_url)}")

    fb_prov = str(fb.get("provider") or fb.get("fallbackProvider") or "").strip()
    fb_mod = str(fb.get("model") or fb.get("fallbackModel") or "").strip()
    if fb.get("enabled") and fb_prov and fb_mod:
        lines.append(f'fallback = ["{fb_prov}.default"]')
        lines.extend(["", f"[providers.models.{fb_prov}.default]", f"model = {json.dumps(fb_mod)}"])
        if isinstance(fb.get("baseUrl"), str) and fb["baseUrl"].strip():
            lines.append(f"uri = {json.dumps(fb['baseUrl'].strip())}")

    lines.extend([
        "",
        "[memory]",
        f"backend = {json.dumps(mem_backend_ref)}",
        f"embedding_provider = {json.dumps(str(sto.get('embeddingProvider') or 'openai'))}",
        f"embedding_model = {json.dumps(str(sto.get('embeddingModel') or 'text-embedding-3-small'))}",
        f"embedding_cache_size = {cache_entries}",
        f"embedding_cache_size_mb = {cache_mb}",
    ])

    if raw_backend in ("mem0", "everos", "chroma", "redis"):
        lines.extend([
            "",
            f"[memory.plugins.{raw_backend}]",
            "enabled = true",
            f"api_uri = {json.dumps(str(sto.get('vectorDbUrl') or 'http://everos:8888'))}",
            f"db_path = {json.dumps(str(sto.get('dbPath') or f'/data/{raw_backend}/memories/zeroclaw'))}",
            f"auto_summarize_interval = {int(sto.get('autoSummarizeInterval') or 50)}",
            f"max_history_turns = {int(sto.get('maxHistoryTurns') or 40)}",
        ])
    else:
        lines.extend([
            "",
            f"[storage.{raw_backend}.default]",
            f"db_path = {json.dumps(str(sto.get('dbPath') or f'/data/{raw_backend}/zeroclaw'))}",
        ])

    tg_tok = str(tg.get("botToken") or "env:ZEROCLAW_TELEGRAM_TOKEN").strip() or "env:ZEROCLAW_TELEGRAM_TOKEN"
    tg_users = tg.get("allowedUsers")
    if isinstance(tg_users, str):
        tg_users_list = [u.strip() for u in tg_users.split(",") if u.strip()] or ["@edge_admin"]
    elif isinstance(tg_users, list):
        tg_users_list = [str(u).strip() for u in tg_users if str(u).strip()]
    else:
        tg_users_list = ["@edge_admin"]
    lines.extend([
        "",
        "[channels.telegram.main]",
        f"enabled = {'true' if tg_enabled else 'false'}",
        f"bot_token = {json.dumps(tg_tok)}",
        f"allowed_users = {json.dumps(tg_users_list)}",
    ])

    if has_discord:
        dc_tok = str(dc.get("botToken") or "").strip()
        safe_dc_tok = dc_tok if dc_tok.startswith("env:") else "env:ZEROCLAW_DISCORD_TOKEN"
        raw_g = dc.get("guildIds")
        guild_ids = [
            s.strip()
            for s in (raw_g if isinstance(raw_g, list) else str(raw_g or "").split(","))
            if str(s).strip() and str(s).strip() != "env:DISCORD_GUILD_ID"
        ]
        raw_ch = dc.get("allowedChannels")
        ch_ids = [
            s.strip()
            for s in (raw_ch if isinstance(raw_ch, list) else str(raw_ch or "").split(","))
            if str(s).strip()
        ]
        lines.extend([
            "",
            "[channels.discord.main]",
            f"enabled = {'true' if dc.get('enabled') else 'false'}",
            f"bot_token = {json.dumps(safe_dc_tok)}",
            f"guild_ids = {json.dumps(guild_ids)}",
        ])
        if ch_ids:
            lines.append(f"channel_ids = {json.dumps(ch_ids)}")
        lines.append(f"mention_only = {'true' if dc.get('requireMention') else 'false'}")

    custom_env = cfg.get("customEnv") if isinstance(cfg.get("customEnv"), dict) else {}
    if raw_backend == "everos" or bool(sto.get("syncWithEverOS")):
        raw_stor_url = str(sto.get("vectorDbUrl") or "").strip().rstrip("/")
        raw_env_url = str(custom_env.get("EVEROS_BASE_URL") or "").strip().rstrip("/")
        everos_transport = str(custom_env.get("EVEROS_MCP_TRANSPORT") or "stdio").strip() or "stdio"
        def _is_http_mcp(u: str) -> bool:
            return bool(re.search(r"/mcp$", u, re.I) or re.search(r"://everos-mcp(?::|/|$)", u, re.I))
        safe_stor_url = "" if (everos_transport == "stdio" and _is_http_mcp(raw_stor_url)) else raw_stor_url
        safe_env_url = "" if (everos_transport == "stdio" and _is_http_mcp(raw_env_url)) else raw_env_url
        everos_url = (
            safe_stor_url
            if (safe_stor_url and safe_stor_url != "http://everos:8888")
            else (safe_env_url or safe_stor_url or "http://everos:8888")
        ) or "http://everos:8888"
        everos_user_id = str(custom_env.get("EVEROS_USER_ID") or "zeroclaw").strip() or "zeroclaw"
        lines.extend([
            "",
            "[[mcp.servers]]",
            'name = "everos"',
            'transport = "stdio"',
            'command = "everos-mcp"',
            "args = []",
            f"env = {_format_toml_inline_table({'EVEROS_BASE_URL': everos_url, 'EVEROS_USER_ID': everos_user_id, 'EVEROS_MCP_TRANSPORT': everos_transport})}",
        ])

    lines.extend(["", "[onboard_state]", "quickstart_completed = true", ""])
    return "\n".join(lines)


def merge_zeroclaw_toml_config(
    existing_toml: str,
    cfg: Optional[Dict[str, Any]],
    *,
    preserve_secrets: bool = True,
) -> str:
    if not existing_toml or not existing_toml.strip():
        return build_default_zeroclaw_v4_toml(cfg)
    try:
        parsed = tomllib.loads(existing_toml)
    except Exception:
        return build_default_zeroclaw_v4_toml(cfg)

    v4 = extract_zeroclaw_v4_fields(parsed)
    if not v4.get("is_v4"):
        return build_default_zeroclaw_v4_toml(cfg)

    cfg = cfg if isinstance(cfg, dict) else {}
    lines = existing_toml.splitlines()
    agent_alias = str(v4.get("agent_alias") or "main")
    cur_split = _split_provider_ref(v4.get("model_provider_ref"))
    cur_family = cur_split[0] if cur_split else str(v4.get("provider") or "ollama")
    cur_alias = cur_split[1] if cur_split else "default"

    m = cfg.get("model")
    if isinstance(m, dict):
        target_family = str(m.get("provider") or cur_family or "ollama").strip()
        target_alias = cur_alias
        models_root = (parsed.get("providers") or {}).get("models") if isinstance(parsed.get("providers"), dict) else {}
        if target_family != cur_family:
            existing_fam = models_root.get(target_family) if isinstance(models_root, dict) else None
            if isinstance(existing_fam, dict):
                target_alias = next((str(k) for k, v in existing_fam.items() if isinstance(v, dict)), "default")
            else:
                target_alias = "default"
            lines = _upsert_toml_section_keys(lines, f"agents.{agent_alias}", [("model_provider", f"{target_family}.{target_alias}")])

        model_entries: List[Tuple[str, Any]] = []
        if isinstance(m.get("model"), str) and m["model"].strip():
            model_entries.append(("model", m["model"].strip()))
        if isinstance(m.get("baseUrl"), str) and m["baseUrl"].strip():
            model_entries.append(("uri", m["baseUrl"].strip()))
        raw_key = str(m.get("apiKey") or "").strip()
        existing_key = str((((models_root or {}).get(target_family) or {}).get(target_alias) or {}).get("api_key") or "").strip()
        if raw_key:
            if not preserve_secrets and not raw_key.startswith("env:"):
                model_entries.append(("api_key", raw_key))
            elif raw_key.startswith("env:") and (not existing_key or existing_key.startswith("env:")):
                model_entries.append(("api_key", raw_key))
        if m.get("temperature") is not None:
            try:
                model_entries.append(("temperature", float(m["temperature"])))
            except (TypeError, ValueError):
                pass
        if m.get("maxTokens") is not None:
            try:
                model_entries.append(("max_tokens", int(round(float(m["maxTokens"])))))
            except (TypeError, ValueError):
                pass
        if m.get("contextWindow") is not None:
            try:
                ctx_val = int(round(float(m["contextWindow"])))
                model_entries.append(("context_window", ctx_val))
                if target_family.lower() == "ollama":
                    model_entries.append(("num_ctx", ctx_val))
            except (TypeError, ValueError):
                pass

        fb = cfg.get("fallback")
        if isinstance(fb, dict):
            fb_prov = str(fb.get("provider") or fb.get("fallbackProvider") or "").strip()
            fb_mod = str(fb.get("model") or fb.get("fallbackModel") or "").strip()
            if fb.get("enabled") and fb_prov and fb_mod:
                fb_res = _lookup_model_provider(models_root, f"{fb_prov}.default")
                fb_alias = fb_res[1] if fb_res and fb_res[0] == fb_prov else "default"
                model_entries.append(("fallback", [f"{fb_prov}.{fb_alias}"]))
                fb_entries: List[Tuple[str, Any]] = [("model", fb_mod)]
                if isinstance(fb.get("baseUrl"), str) and fb["baseUrl"].strip():
                    fb_entries.append(("uri", fb["baseUrl"].strip()))
                lines = _upsert_toml_section_keys(lines, f"providers.models.{fb_prov}.{fb_alias}", fb_entries)
            elif fb.get("enabled") is False and (((models_root or {}).get(target_family) or {}).get(target_alias) or {}).get("fallback"):
                model_entries.append(("fallback", []))

        lines = _upsert_toml_section_keys(lines, f"providers.models.{target_family}.{target_alias}", model_entries)

    sto = cfg.get("storage")
    if isinstance(sto, dict):
        raw_backend = str(sto.get("memoryBackend") or "").strip()
        existing_mem = parsed.get("memory") if isinstance(parsed.get("memory"), dict) else {}
        existing_mem_backend = str(existing_mem.get("backend") or "").strip()
        existing_base, existing_dot_alias = (
            existing_mem_backend.split(".", 1) if "." in existing_mem_backend else (existing_mem_backend, "")
        )
        mem_entries: List[Tuple[str, Any]] = []
        if raw_backend:
            if raw_backend == existing_base and existing_mem_backend:
                next_backend = existing_mem_backend
            elif raw_backend in ("sqlite", "markdown"):
                next_backend = f"{raw_backend}.default"
            else:
                next_backend = raw_backend
            mem_entries.append(("backend", next_backend))
        if isinstance(sto.get("embeddingModel"), str) and sto["embeddingModel"].strip():
            mem_entries.append(("embedding_model", sto["embeddingModel"].strip()))
        if sto.get("embeddingCacheSizeMb") is not None:
            try:
                mb = max(16, min(4096, int(round(float(sto["embeddingCacheSizeMb"])))))
                mem_entries.append(("embedding_cache_size_mb", mb))
            except (TypeError, ValueError):
                pass
        if mem_entries:
            lines = _upsert_toml_section_keys(lines, "memory", mem_entries)

        active_backend = raw_backend or existing_base
        if active_backend:
            plugins_tbl = existing_mem.get("plugins") if isinstance(existing_mem.get("plugins"), dict) else {}
            uses_plugin = active_backend in plugins_tbl or active_backend in ("mem0", "everos", "chroma", "redis")
            if uses_plugin:
                plugin_entries: List[Tuple[str, Any]] = [("enabled", True)]
                if isinstance(sto.get("vectorDbUrl"), str) and sto["vectorDbUrl"].strip():
                    plugin_entries.append(("api_uri", sto["vectorDbUrl"].strip()))
                if isinstance(sto.get("dbPath"), str) and sto["dbPath"].strip():
                    plugin_entries.append(("db_path", sto["dbPath"].strip()))
                if sto.get("autoSummarizeInterval") is not None:
                    try:
                        plugin_entries.append(("auto_summarize_interval", int(round(float(sto["autoSummarizeInterval"])))))
                    except (TypeError, ValueError):
                        pass
                if sto.get("maxHistoryTurns") is not None:
                    try:
                        plugin_entries.append(("max_history_turns", int(round(float(sto["maxHistoryTurns"])))))
                    except (TypeError, ValueError):
                        pass
                lines = _upsert_toml_section_keys(lines, f"memory.plugins.{active_backend}", plugin_entries)
            else:
                stor_alias = existing_dot_alias or "default"
                stor_entries: List[Tuple[str, Any]] = []
                if isinstance(sto.get("dbPath"), str) and sto["dbPath"].strip():
                    stor_entries.append(("db_path", sto["dbPath"].strip()))
                if isinstance(sto.get("vectorDbUrl"), str) and sto["vectorDbUrl"].strip():
                    stor_entries.append(("url", sto["vectorDbUrl"].strip()))
                if stor_entries:
                    lines = _upsert_toml_section_keys(lines, f"storage.{active_backend}.{stor_alias}", stor_entries)

        custom_env = cfg.get("customEnv") if isinstance(cfg.get("customEnv"), dict) else {}
        if active_backend == "everos" or bool(sto.get("syncWithEverOS")):
            raw_stor_url = str(sto.get("vectorDbUrl") or "").strip().rstrip("/")
            raw_env_url = str(custom_env.get("EVEROS_BASE_URL") or "").strip().rstrip("/")
            existing_plugin_url = str(((plugins_tbl.get("everos") or {}) if isinstance(plugins_tbl.get("everos"), dict) else {}).get("api_uri") or "").strip().rstrip("/")
            everos_transport = str(custom_env.get("EVEROS_MCP_TRANSPORT") or "stdio").strip() or "stdio"
            def _is_http_mcp_m(u: str) -> bool:
                return bool(re.search(r"/mcp$", u, re.I) or re.search(r"://everos-mcp(?::|/|$)", u, re.I))
            safe_stor_url = "" if (everos_transport == "stdio" and _is_http_mcp_m(raw_stor_url)) else raw_stor_url
            safe_env_url = "" if (everos_transport == "stdio" and _is_http_mcp_m(raw_env_url)) else raw_env_url
            safe_plugin_url = "" if (everos_transport == "stdio" and _is_http_mcp_m(existing_plugin_url)) else existing_plugin_url
            everos_url = (
                safe_stor_url
                if (safe_stor_url and safe_stor_url != "http://everos:8888")
                else (safe_env_url or safe_stor_url or safe_plugin_url or "http://everos:8888")
            ) or "http://everos:8888"
            everos_user_id = str(custom_env.get("EVEROS_USER_ID") or "zeroclaw").strip() or "zeroclaw"
            lines = _upsert_zeroclaw_everos_mcp_server(lines, parsed, everos_url, everos_user_id, everos_transport)
    elif isinstance(cfg.get("customEnv"), dict):
        cenv = cfg["customEnv"]
        existing_mem = parsed.get("memory") if isinstance(parsed.get("memory"), dict) else {}
        existing_base = str(existing_mem.get("backend") or "").split(".", 1)[0].strip()
        if existing_base == "everos" or cenv.get("EVEROS_BASE_URL") or cenv.get("EVEROS_USER_ID"):
            existing_plugin_url = str((((existing_mem.get("plugins") or {}) if isinstance(existing_mem.get("plugins"), dict) else {}).get("everos") or {}).get("api_uri") or "").strip().rstrip("/")
            everos_url = str(cenv.get("EVEROS_BASE_URL") or existing_plugin_url or "http://everos:8888").strip().rstrip("/") or "http://everos:8888"
            everos_user_id = str(cenv.get("EVEROS_USER_ID") or "zeroclaw").strip() or "zeroclaw"
            everos_transport = str(cenv.get("EVEROS_MCP_TRANSPORT") or "stdio").strip() or "stdio"
            lines = _upsert_zeroclaw_everos_mcp_server(lines, parsed, everos_url, everos_user_id, everos_transport)

    ch = cfg.get("channels")
    dc = ch.get("discord") if isinstance(ch, dict) and isinstance(ch.get("discord"), dict) else None
    if isinstance(dc, dict):
        dc_root = (parsed.get("channels") or {}).get("discord") if isinstance(parsed.get("channels"), dict) else None
        if dc.get("enabled") or dc_root or dc.get("botToken") or dc.get("guildIds") or dc.get("allowedChannels"):
            dc_alias = str(
                v4.get("bound_discord_alias")
                or (next((str(k) for k, v in dc_root.items() if isinstance(v, dict)), None) if isinstance(dc_root, dict) else None)
                or "main"
            )
            existing_dc = dc_root.get(dc_alias) if isinstance(dc_root, dict) and isinstance(dc_root.get(dc_alias), dict) else {}
            dc_entries: List[Tuple[str, Any]] = [("enabled", bool(dc.get("enabled")))]
            raw_tok = str(dc.get("botToken") or "").strip()
            existing_tok = str(existing_dc.get("bot_token") or "").strip()
            if raw_tok:
                if not preserve_secrets and not raw_tok.startswith("env:"):
                    dc_entries.append(("bot_token", raw_tok))
                elif raw_tok.startswith("env:") and (not existing_tok or existing_tok.startswith("env:")):
                    dc_entries.append(("bot_token", raw_tok))
            elif not existing_tok:
                dc_entries.append(("bot_token", "env:ZEROCLAW_DISCORD_TOKEN"))

            raw_guilds = dc.get("guildIds")
            guild_ids = [
                str(s).strip()
                for s in (raw_guilds if isinstance(raw_guilds, list) else str(raw_guilds or "").split(","))
                if str(s).strip() and str(s).strip() != "env:DISCORD_GUILD_ID"
            ]
            if guild_ids or isinstance(existing_dc.get("guild_ids"), list):
                dc_entries.append(("guild_ids", guild_ids))

            raw_ch = dc.get("allowedChannels")
            ch_ids = [
                str(s).strip()
                for s in (raw_ch if isinstance(raw_ch, list) else str(raw_ch or "").split(","))
                if str(s).strip()
            ]
            if ch_ids:
                dc_entries.append(("channel_ids", ch_ids))

            mention_key = "require_mention" if ("require_mention" in existing_dc and "mention_only" not in existing_dc) else "mention_only"
            if dc.get("requireMention") is not None:
                dc_entries.append((mention_key, bool(dc["requireMention"])))

            lines = _upsert_toml_section_keys(lines, f"channels.discord.{dc_alias}", dc_entries)

            existing_agent_ch = list(((parsed.get("agents") or {}).get(agent_alias) or {}).get("channels") or [])
            ref = f"discord.{dc_alias}"
            if dc.get("enabled") and existing_agent_ch and ref not in existing_agent_ch:
                lines = _upsert_toml_section_keys(lines, f"agents.{agent_alias}", [("channels", [*existing_agent_ch, ref])])

    return "\n".join(lines).rstrip() + "\n"
