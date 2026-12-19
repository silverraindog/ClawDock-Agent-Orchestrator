"""Shared pure-stdlib configuration pre-flight validator mirroring src/utils/configPreflight.ts."""

from __future__ import annotations

import json
import re
from datetime import datetime, timezone
from typing import Any, Dict, List, Optional
from urllib.parse import urlsplit

VALID_AGENTS = frozenset({"hermes-agent", "zeroclaw", "openclaw", "picoclaw"})

OPENCLAW_DISALLOWED_CHANNEL_KEYS: Dict[str, List[str]] = {
    "telegram": ["allowedUsers", "mode"],
    "discord": ["botToken", "clientId", "guildIds", "allowedUsers"],
    "slack": ["socketMode"],
    "whatsapp": ["sessionId"],
    "matrix": ["roomIds"],
}

DUMMY_APP_IDS = frozenset({"1234567890", "0000000000", "123456789", "placeholder"})

_CORRUPTED_HOST_RE = re.compile(r"\d{2,5}[a-zA-Z]+:\d{2,5}")
_DISCORD_TOKEN_RE = re.compile(r"^[MN][A-Za-z\d_-]{20,}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{25,}$")
_TELEGRAM_TOKEN_RE = re.compile(r"^\d{8,12}:[A-Za-z0-9_-]{30,}$")
_GUILD_SNOWFLAKE_RE = re.compile(r"^\d{5,25}$")


def is_supported_agent_id(agent_id: str) -> bool:
    return agent_id in VALID_AGENTS


def _is_env_reference(value: str) -> bool:
    trimmed = value.strip()
    if not trimmed:
        return False
    return (
        trimmed.startswith("env:")
        or trimmed.startswith("$")
        or (trimmed.startswith("${") and trimmed.endswith("}"))
        or "***" in trimmed
        or trimmed.upper().startswith("REDACTED")
    )


def _is_placeholder_token(value: str) -> bool:
    trimmed = value.strip().lower()
    if not trimmed:
        return True
    if trimmed in {"your_token_here", "your-token-here", "changeme", "placeholder", "todo"}:
        return True
    if trimmed.startswith("env:") and len(trimmed) <= 4:
        return True
    return False


def _is_corrupted_endpoint(url: str) -> bool:
    trimmed = url.strip()
    if not trimmed:
        return False
    return bool(
        _CORRUPTED_HOST_RE.search(trimmed)
        or trimmed.startswith("moa://local")
        or trimmed.startswith("http://local:")
        or trimmed == "http://local"
    )


def _is_valid_http_url(url: str) -> bool:
    trimmed = url.strip()
    if not trimmed or not (trimmed.startswith("http://") or trimmed.startswith("https://")):
        return False
    try:
        parsed = urlsplit(trimmed)
        return bool(parsed.hostname)
    except Exception:
        return False


def _looks_like_plaintext_secret(value: str) -> bool:
    trimmed = value.strip()
    if not trimmed or _is_env_reference(trimmed) or _is_placeholder_token(trimmed):
        return False
    return bool(
        trimmed.startswith(("sk-", "sk-or-", "sk-ant-", "gsk_", "xoxb-", "xapp-"))
        or _DISCORD_TOKEN_RE.match(trimmed)
        or _TELEGRAM_TOKEN_RE.match(trimmed)
    )


def _parse_native_json(raw: Optional[str]) -> tuple[Optional[Dict[str, Any]], Optional[str]]:
    if not raw or not raw.strip():
        return None, None
    trimmed = raw.strip()
    if not (trimmed.startswith("{") or trimmed.startswith("[")):
        return None, None
    try:
        parsed = json.loads(trimmed)
        if isinstance(parsed, dict):
            return parsed, None
        return None, None
    except Exception as exc:
        return None, str(exc)


def run_config_preflight(
    agent_id: str,
    config: Optional[Dict[str, Any]] = None,
    manual_native_content: Optional[str] = None,
    source: str = "python",
) -> Dict[str, Any]:
    """Evaluate a config payload for blockers and warnings before persisting or restarting."""
    checks: List[Dict[str, Any]] = []
    cfg = config if isinstance(config, dict) else {}
    model = cfg.get("model") if isinstance(cfg.get("model"), dict) else {}
    channels = cfg.get("channels") if isinstance(cfg.get("channels"), dict) else {}
    storage = cfg.get("storage") if isinstance(cfg.get("storage"), dict) else {}
    moa = cfg.get("moa") if isinstance(cfg.get("moa"), dict) else {}
    gateway = cfg.get("gateway") if isinstance(cfg.get("gateway"), dict) else {}

    # 1. Model identifier & provider
    model_name = str(model.get("model") or "").strip()
    provider = str(model.get("provider") or "").strip()
    if not model_name:
        checks.append({
            "id": "model-name",
            "label": "Model Identifier",
            "severity": "blocker",
            "field": "model.model",
            "message": "Model identifier is empty.",
            "remediation": "Select or enter a valid model name before saving.",
        })
    else:
        suffix = f" ({provider})" if provider else ""
        checks.append({
            "id": "model-name",
            "label": "Model Identifier",
            "severity": "pass",
            "field": "model.model",
            "message": f"Target model set to {model_name}{suffix}.",
        })

    # 2. Endpoint URL sanity
    base_url = str(model.get("baseUrl") or "").strip()
    if base_url:
        if _is_corrupted_endpoint(base_url):
            checks.append({
                "id": "model-base-url",
                "label": "Model Endpoint URL",
                "severity": "blocker",
                "field": "model.baseUrl",
                "message": f'Endpoint URL "{base_url}" appears malformed or uses an internal legacy alias.',
                "remediation": "Replace with a valid http:// or https:// URL (for example http://192.168.1.49:11434).",
            })
        elif not _is_valid_http_url(base_url):
            checks.append({
                "id": "model-base-url",
                "label": "Model Endpoint URL",
                "severity": "blocker",
                "field": "model.baseUrl",
                "message": f'Endpoint URL "{base_url}" is missing a valid http:// or https:// scheme.',
                "remediation": "Include http:// or https:// and a valid hostname.",
            })
        else:
            checks.append({
                "id": "model-base-url",
                "label": "Model Endpoint URL",
                "severity": "pass",
                "field": "model.baseUrl",
                "message": f"Endpoint URL looks valid ({base_url}).",
            })
    elif provider in {"ollama", "custom"}:
        checks.append({
            "id": "model-base-url",
            "label": "Model Endpoint URL",
            "severity": "warning",
            "field": "model.baseUrl",
            "message": f'Provider "{provider}" has no explicit Base URL; default fallback endpoint will be used.',
            "remediation": "Set an explicit Base URL to avoid unintended fallback routing.",
        })
    else:
        checks.append({
            "id": "model-base-url",
            "label": "Model Endpoint URL",
            "severity": "pass",
            "field": "model.baseUrl",
            "message": "Using provider default endpoint.",
        })

    # 3. Secret hygiene
    secret_findings: List[str] = []
    if isinstance(model.get("apiKey"), str) and _looks_like_plaintext_secret(model["apiKey"]):
        secret_findings.append("model.apiKey")
    discord = channels.get("discord") if isinstance(channels.get("discord"), dict) else {}
    if isinstance(discord.get("botToken"), str) and _looks_like_plaintext_secret(discord["botToken"]):
        secret_findings.append("channels.discord.botToken")
    telegram = channels.get("telegram") if isinstance(channels.get("telegram"), dict) else {}
    if isinstance(telegram.get("botToken"), str) and _looks_like_plaintext_secret(telegram["botToken"]):
        secret_findings.append("channels.telegram.botToken")
    slack = channels.get("slack") if isinstance(channels.get("slack"), dict) else {}
    if isinstance(slack.get("botToken"), str) and _looks_like_plaintext_secret(slack["botToken"]):
        secret_findings.append("channels.slack.botToken")

    if secret_findings:
        checks.append({
            "id": "plaintext-secrets",
            "label": "Secret Hygiene",
            "severity": "warning",
            "field": secret_findings[0],
            "message": f"Plaintext token detected in {', '.join(secret_findings)}.",
            "remediation": "Prefer env:VAR_NAME references and store real tokens in the agent .env file.",
        })
    else:
        checks.append({
            "id": "plaintext-secrets",
            "label": "Secret Hygiene",
            "severity": "pass",
            "message": "No plaintext API keys or bot tokens detected in config fields.",
        })

    # 4. Discord token readiness
    if discord.get("enabled"):
        token = str(discord.get("botToken") or "").strip()
        if not token or _is_placeholder_token(token):
            checks.append({
                "id": "discord-token",
                "label": "Discord Token Readiness",
                "severity": "warning",
                "field": "channels.discord.botToken",
                "message": "Discord is enabled without a configured bot token or env reference.",
                "remediation": "Set channels.discord.botToken to env:OPENCLAW_DISCORD_TOKEN (or the agent env variable) or disable Discord.",
            })
        elif token.startswith("env:"):
            checks.append({
                "id": "discord-token",
                "label": "Discord Token Readiness",
                "severity": "pass",
                "field": "channels.discord.botToken",
                "message": f"Discord uses env reference {token}.",
            })
        else:
            checks.append({
                "id": "discord-token",
                "label": "Discord Token Readiness",
                "severity": "pass",
                "field": "channels.discord.botToken",
                "message": "Discord bot token field is populated.",
            })

    # 5. EverOS endpoint
    if storage.get("memoryBackend") == "everos":
        vector_url = str(storage.get("vectorDbUrl") or "").strip()
        embed_url = str(storage.get("embeddingBaseUrl") or "").strip()
        if vector_url and not _is_valid_http_url(vector_url):
            checks.append({
                "id": "everos-url",
                "label": "EverOS Endpoint",
                "severity": "blocker",
                "field": "storage.vectorDbUrl",
                "message": f'EverOS endpoint "{vector_url}" is not a valid http:// or https:// URL.',
                "remediation": "Update the EverOS endpoint URL (for example http://everos:8888).",
            })
        elif embed_url and not _is_valid_http_url(embed_url):
            checks.append({
                "id": "everos-url",
                "label": "EverOS Embedding Endpoint",
                "severity": "blocker",
                "field": "storage.embeddingBaseUrl",
                "message": f'EverOS embedding Base URL "{embed_url}" is not a valid http:// or https:// URL.',
                "remediation": "Provide a full http:// or https:// Base URL for embeddings.",
            })
        else:
            checks.append({
                "id": "everos-url",
                "label": "EverOS Endpoint",
                "severity": "pass",
                "field": "storage.vectorDbUrl",
                "message": (
                    f"EverOS memory backend targets {vector_url}."
                    if vector_url
                    else "EverOS memory backend selected (uses default endpoint)."
                ),
            })

    # 6. Manual native JSON syntax check
    native_data, native_error = _parse_native_json(manual_native_content)
    if native_error:
        checks.append({
            "id": "native-json-syntax",
            "label": "Native Config Syntax",
            "severity": "blocker",
            "message": f"Manual native JSON contains a syntax error: {native_error}",
            "remediation": "Fix the JSON syntax error before applying to disk or restarting the container.",
        })

    # 7. Agent-specific rules (all 4 agents)
    if agent_id == "openclaw":
        gateway_mode = str(gateway.get("mode") or "").strip()
        if not gateway_mode:
            checks.append({
                "id": "openclaw-gateway-mode",
                "label": "OpenClaw Gateway Mode",
                "severity": "warning",
                "field": "gateway.mode",
                "message": 'gateway.mode is missing; OpenClaw may block startup until gateway.mode is set to "local" or "remote".',
                "remediation": 'Set gateway.mode to "local" (default) in Gateway or Configuration.',
            })
        else:
            checks.append({
                "id": "openclaw-gateway-mode",
                "label": "OpenClaw Gateway Mode",
                "severity": "pass",
                "field": "gateway.mode",
                "message": f'gateway.mode is "{gateway_mode}".',
            })

        client_id = str(discord.get("clientId") or "").strip()
        native_app_id = ""
        if native_data and isinstance(native_data.get("channels"), dict):
            native_discord = native_data["channels"].get("discord")
            if isinstance(native_discord, dict) and native_discord.get("applicationId") is not None:
                native_app_id = str(native_discord.get("applicationId")).strip()

        if client_id in DUMMY_APP_IDS or native_app_id in DUMMY_APP_IDS:
            checks.append({
                "id": "openclaw-discord-appid",
                "label": "OpenClaw Discord App ID",
                "severity": "blocker",
                "field": "channels.discord.clientId",
                "message": 'Placeholder Discord application/client ID ("1234567890") detected.',
                "remediation": "Clear the dummy ID or set your real Discord application ID.",
            })

        guild_ids = str(discord.get("guildIds") or "").strip()
        if guild_ids:
            invalid_guild = next(
                (g.strip() for g in guild_ids.split(",") if g.strip() and not _GUILD_SNOWFLAKE_RE.match(g.strip())),
                None,
            )
            if invalid_guild:
                checks.append({
                    "id": "openclaw-discord-guilds",
                    "label": "OpenClaw Discord Guild IDs",
                    "severity": "warning",
                    "field": "channels.discord.guildIds",
                    "message": f'Guild ID "{invalid_guild}" does not look like a numeric Discord snowflake.',
                    "remediation": "Use comma-separated numeric Discord server IDs.",
                })

        if native_data and isinstance(native_data.get("channels"), dict):
            offending: List[str] = []
            for ch_name, bad_keys in OPENCLAW_DISALLOWED_CHANNEL_KEYS.items():
                ch_obj = native_data["channels"].get(ch_name)
                if isinstance(ch_obj, dict):
                    for key in bad_keys:
                        if key in ch_obj:
                            offending.append(f"channels.{ch_name}.{key}")
            if offending:
                checks.append({
                    "id": "openclaw-legacy-keys",
                    "label": "OpenClaw Schema Guard",
                    "severity": "blocker",
                    "message": f"Legacy disallowed channel properties found: {', '.join(offending)}.",
                    "remediation": "Remove these keys or run schema sanitization before restarting OpenClaw.",
                })
            else:
                checks.append({
                    "id": "openclaw-legacy-keys",
                    "label": "OpenClaw Schema Guard",
                    "severity": "pass",
                    "message": "No legacy disallowed OpenClaw channel keys detected.",
                })
    elif agent_id == "zeroclaw":
        port = gateway.get("port")
        if port is not None and (not isinstance(port, (int, float)) or isinstance(port, bool) or port < 1 or port > 65535):
            checks.append({
                "id": "zeroclaw-gateway-port",
                "label": "ZeroClaw Port Range",
                "severity": "blocker",
                "field": "gateway.port",
                "message": f'Invalid port "{port}" for ZeroClaw.',
                "remediation": "Choose a TCP port between 1 and 65535.",
            })
        else:
            checks.append({
                "id": "zeroclaw-runtime",
                "label": "ZeroClaw Schema Check",
                "severity": "pass",
                "message": "ZeroClaw core configuration fields are structurally valid.",
            })
    elif agent_id == "picoclaw":
        version_val = cfg.get("version")
        if version_val is not None:
            try:
                int(str(version_val).strip())
            except ValueError:
                checks.append({
                    "id": "picoclaw-version",
                    "label": "PicoClaw Config Version",
                    "severity": "warning",
                    "field": "version",
                    "message": f'PicoClaw expects a numeric config version; got "{version_val}".',
                    "remediation": "Save through the dashboard to normalize version to an integer (e.g. 2).",
                })
            else:
                checks.append({
                    "id": "picoclaw-version",
                    "label": "PicoClaw Config Version",
                    "severity": "pass",
                    "field": "version",
                    "message": "PicoClaw config version is compatible.",
                })
        else:
            checks.append({
                "id": "picoclaw-version",
                "label": "PicoClaw Config Version",
                "severity": "pass",
                "field": "version",
                "message": "PicoClaw config version is compatible.",
            })
    elif agent_id == "hermes-agent":
        if moa.get("enabled"):
            raw_proposers = moa.get("proposerModels")
            proposers = (
                [m.strip() for m in raw_proposers if isinstance(m, str) and m.strip()]
                if isinstance(raw_proposers, list)
                else []
            )
            aggregator = str(moa.get("aggregatorModel") or "").strip()
            if not proposers and not aggregator:
                checks.append({
                    "id": "hermes-moa-models",
                    "label": "Hermes MoA Pipeline",
                    "severity": "warning",
                    "field": "moa.proposerModels",
                    "message": "Mixture-of-Agents (MoA) is enabled without any proposer or aggregator models.",
                    "remediation": "Add at least one proposer model and an aggregator model, or disable MoA.",
                })
            else:
                agg_text = f" and aggregator {aggregator}" if aggregator else ""
                checks.append({
                    "id": "hermes-moa-models",
                    "label": "Hermes MoA Pipeline",
                    "severity": "pass",
                    "field": "moa.proposerModels",
                    "message": f"MoA configured with {len(proposers)} proposer(s){agg_text}.",
                })
        else:
            checks.append({
                "id": "hermes-runtime",
                "label": "Hermes Agent Schema Check",
                "severity": "pass",
                "message": "Hermes single-model configuration looks ready.",
            })

    blockers = [c for c in checks if c["severity"] == "blocker"]
    warnings = [c for c in checks if c["severity"] == "warning"]

    return {
        "agentId": agent_id,
        "ok": len(blockers) == 0 and len(warnings) == 0,
        "canProceed": len(blockers) == 0,
        "blockers": blockers,
        "warnings": warnings,
        "checks": checks,
        "checkedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
        "source": source,
    }
