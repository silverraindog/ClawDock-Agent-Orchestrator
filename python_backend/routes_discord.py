"""Discord webhook health, test delivery, gateway bot status, and env sync routes."""

import datetime
import json
import os
import time
from pathlib import Path
from typing import Any, Dict, List

from fastapi import APIRouter, Body
from starlette.responses import JSONResponse

router = APIRouter()


def _m():
    import main

    return main


async def _check_agent_discord_webhook_health_py(agent_id: str, supplied_url: str = "") -> JSONResponse:
    m = _m()
    checked_at = datetime.datetime.now(datetime.timezone.utc).isoformat()
    if agent_id not in m._DISCORD_TEST_AGENT_IDS:
        return JSONResponse(
            status_code=400,
            content={
                "success": False,
                "configured": False,
                "live": False,
                "state": "invalid",
                "source": "none",
                "latencyMs": 0,
                "checkedAt": checked_at,
                "error": "Unsupported agent identifier.",
            },
            headers={"Cache-Control": "no-store"},
        )

    resolved = m._resolve_agent_discord_webhook_url_py(agent_id, supplied_url)
    effective_url = resolved["effective_url"]
    source = resolved["source"]

    if not effective_url:
        return JSONResponse(
            status_code=200,
            content={
                "success": True,
                "agentId": agent_id,
                "configured": False,
                "live": False,
                "state": "unconfigured",
                "source": "none",
                "maskedTarget": None,
                "webhookId": None,
                "webhookName": None,
                "channelId": None,
                "guildId": None,
                "httpStatus": None,
                "latencyMs": 0,
                "checkedAt": checked_at,
                "message": "No Discord webhook URL configured yet.",
            },
            headers={"Cache-Control": "no-store"},
        )

    validation = m._validate_discord_webhook_url(effective_url)
    if not validation.get("valid") or not validation.get("handshake_url"):
        reason = validation.get("error", "Invalid Discord webhook URL.")
        return JSONResponse(
            status_code=400,
            content={
                "success": False,
                "agentId": agent_id,
                "configured": True,
                "live": False,
                "state": "invalid",
                "source": source,
                "maskedTarget": None,
                "webhookId": None,
                "webhookName": None,
                "channelId": None,
                "guildId": None,
                "httpStatus": None,
                "latencyMs": 0,
                "checkedAt": checked_at,
                "error": reason,
                "message": reason,
            },
            headers={"Cache-Control": "no-store"},
        )

    handshake_url = validation["handshake_url"]
    masked_target = validation["masked_target"]
    default_webhook_id = validation.get("webhook_id")
    started = time.monotonic()

    try:
        async with m.httpx.AsyncClient(timeout=5.0, follow_redirects=False) as client:
            upstream = await client.get(
                handshake_url,
                headers={"Accept": "application/json"},
            )
        latency_ms = max(0, int(round((time.monotonic() - started) * 1000)))

        if 300 <= upstream.status_code < 400:
            return JSONResponse(
                status_code=200,
                content={
                    "success": True,
                    "agentId": agent_id,
                    "configured": True,
                    "live": False,
                    "state": "unreachable",
                    "source": source,
                    "maskedTarget": masked_target,
                    "webhookId": default_webhook_id,
                    "webhookName": None,
                    "channelId": None,
                    "guildId": None,
                    "httpStatus": upstream.status_code,
                    "latencyMs": latency_ms,
                    "checkedAt": checked_at,
                    "message": "Discord webhook endpoint returned an unexpected redirect.",
                },
                headers={"Cache-Control": "no-store"},
            )

        if upstream.status_code == 200:
            try:
                data = upstream.json()
            except Exception:
                data = {}
            if not isinstance(data, dict):
                data = {}
            raw_name = data.get("name")
            webhook_name = raw_name.strip()[:120] if isinstance(raw_name, str) and raw_name.strip() else None
            webhook_id = m._safe_discord_snowflake(data.get("id"), default_webhook_id)
            channel_id = m._safe_discord_snowflake(data.get("channel_id"))
            guild_id = m._safe_discord_snowflake(data.get("guild_id"))
            return JSONResponse(
                status_code=200,
                content={
                    "success": True,
                    "agentId": agent_id,
                    "configured": True,
                    "live": True,
                    "state": "live",
                    "source": source,
                    "maskedTarget": masked_target,
                    "webhookId": webhook_id,
                    "webhookName": webhook_name,
                    "channelId": channel_id,
                    "guildId": guild_id,
                    "httpStatus": 200,
                    "latencyMs": latency_ms,
                    "checkedAt": checked_at,
                    "message": (
                        f'Handshake verified with webhook "{webhook_name}".'
                        if webhook_name
                        else "Discord webhook handshake verified."
                    ),
                },
                headers={"Cache-Control": "no-store"},
            )

        if upstream.status_code in (401, 403, 404):
            return JSONResponse(
                status_code=200,
                content={
                    "success": True,
                    "agentId": agent_id,
                    "configured": True,
                    "live": False,
                    "state": "unauthorized",
                    "source": source,
                    "maskedTarget": masked_target,
                    "webhookId": default_webhook_id,
                    "webhookName": None,
                    "channelId": None,
                    "guildId": None,
                    "httpStatus": upstream.status_code,
                    "latencyMs": latency_ms,
                    "checkedAt": checked_at,
                    "message": (
                        "Discord webhook was not found or has been deleted."
                        if upstream.status_code == 404
                        else "Discord rejected the webhook token (invalid or revoked)."
                    ),
                },
                headers={"Cache-Control": "no-store"},
            )

        if upstream.status_code == 429:
            return JSONResponse(
                status_code=200,
                content={
                    "success": True,
                    "agentId": agent_id,
                    "configured": True,
                    "live": False,
                    "state": "degraded",
                    "source": source,
                    "maskedTarget": masked_target,
                    "webhookId": default_webhook_id,
                    "webhookName": None,
                    "channelId": None,
                    "guildId": None,
                    "httpStatus": 429,
                    "latencyMs": latency_ms,
                    "checkedAt": checked_at,
                    "message": "Discord rate-limited the handshake check. Retry shortly.",
                },
                headers={"Cache-Control": "no-store"},
            )

        return JSONResponse(
            status_code=200,
            content={
                "success": True,
                "agentId": agent_id,
                "configured": True,
                "live": False,
                "state": "unreachable",
                "source": source,
                "maskedTarget": masked_target,
                "webhookId": default_webhook_id,
                "webhookName": None,
                "channelId": None,
                "guildId": None,
                "httpStatus": upstream.status_code,
                "latencyMs": latency_ms,
                "checkedAt": checked_at,
                "message": f"Discord webhook endpoint responded with HTTP {upstream.status_code}.",
            },
            headers={"Cache-Control": "no-store"},
        )
    except m.httpx.TimeoutException:
        latency_ms = max(0, int(round((time.monotonic() - started) * 1000)))
        return JSONResponse(
            status_code=200,
            content={
                "success": True,
                "agentId": agent_id,
                "configured": True,
                "live": False,
                "state": "unreachable",
                "source": source,
                "maskedTarget": masked_target,
                "webhookId": default_webhook_id,
                "webhookName": None,
                "channelId": None,
                "guildId": None,
                "httpStatus": None,
                "latencyMs": latency_ms,
                "checkedAt": checked_at,
                "message": "Timed out waiting for the Discord webhook handshake.",
            },
            headers={"Cache-Control": "no-store"},
        )
    except Exception:
        latency_ms = max(0, int(round((time.monotonic() - started) * 1000)))
        return JSONResponse(
            status_code=200,
            content={
                "success": True,
                "agentId": agent_id,
                "configured": True,
                "live": False,
                "state": "unreachable",
                "source": source,
                "maskedTarget": masked_target,
                "webhookId": default_webhook_id,
                "webhookName": None,
                "channelId": None,
                "guildId": None,
                "httpStatus": None,
                "latencyMs": latency_ms,
                "checkedAt": checked_at,
                "message": "Could not reach the Discord webhook endpoint from the backend.",
            },
            headers={"Cache-Control": "no-store"},
        )


@router.get("/api/agents/{agent_id}/discord/webhook-health")
async def get_agent_discord_webhook_health(agent_id: str):
    return await _check_agent_discord_webhook_health_py(agent_id, "")


@router.post("/api/agents/{agent_id}/discord/webhook-health")
async def post_agent_discord_webhook_health(agent_id: str, payload: Dict[str, Any] = Body(default={})):
    supplied_url = str(payload.get("webhookUrl") or "").strip() if isinstance(payload, dict) else ""
    return await _check_agent_discord_webhook_health_py(agent_id, supplied_url)


@router.post("/api/agents/{agent_id}/discord/test-webhook")
async def test_agent_discord_webhook(agent_id: str, payload: Dict[str, Any] = Body(default={})):
    m = _m()
    if agent_id not in m._DISCORD_TEST_AGENT_IDS:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": "Unsupported agent identifier."},
            headers={"Cache-Control": "no-store"},
        )
    supplied_url = str(payload.get("webhookUrl") or "").strip() if isinstance(payload, dict) else ""
    fallback_url = ""
    if agent_id == "hermes-agent":
        fallback_url = m._resolve_saved_hermes_webhook_url()
    else:
        env_map = m._read_agent_env_map_py(agent_id)
        if env_map.get("DISCORD_WEBHOOK_URL"):
            fallback_url = env_map["DISCORD_WEBHOOK_URL"].strip()
        if not fallback_url:
            try:
                persisted = m.read_persistence_all()
                cfg_url = (
                    (persisted.get("configs") or {})
                    .get(agent_id, {})
                    .get("channels", {})
                    .get("discord", {})
                    .get("webhookUrl", "")
                )
                if (
                    isinstance(cfg_url, str)
                    and cfg_url.strip()
                    and cfg_url.strip() != m.env_files.MASK
                    and not cfg_url.strip().startswith("env:")
                ):
                    fallback_url = cfg_url.strip()
            except Exception:
                pass
    effective_url = (
        supplied_url
        if (supplied_url and supplied_url != m.env_files.MASK and not supplied_url.startswith("env:"))
        else fallback_url
    )

    validation = m._validate_discord_webhook_url(effective_url)
    if not validation.get("valid"):
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": validation.get("error", "Invalid Discord webhook URL.")},
            headers={"Cache-Control": "no-store"},
        )

    display_names = {
        "hermes-agent": "Hermes-Agent",
        "openclaw": "OpenClaw",
        "zeroclaw": "ZeroClaw",
        "picoclaw": "PicoClaw",
    }
    agent_label = display_names.get(agent_id, agent_id)
    raw_msg = str(payload.get("message") or "").strip() if isinstance(payload, dict) else ""
    message_text = (
        raw_msg
        or f"**{agent_label} Notification**\n> Discord channel webhook test delivered successfully.\n- Timestamp: `{datetime.datetime.now(datetime.timezone.utc).isoformat()}`"
    )[:2000]

    target_url = validation["target_url"]
    masked_target = validation["masked_target"]

    try:
        async with m.httpx.AsyncClient(timeout=8.0, follow_redirects=False) as client:
            upstream = await client.post(
                target_url,
                headers={"Content-Type": "application/json", "Accept": "application/json"},
                json={"content": message_text, "username": f"{agent_label} (ClawDock)"},
            )

        if 300 <= upstream.status_code < 400:
            return JSONResponse(
                status_code=502,
                content={
                    "success": False,
                    "status": upstream.status_code,
                    "maskedTarget": masked_target,
                    "error": "Discord webhook endpoint returned an unexpected redirect.",
                },
                headers={"Cache-Control": "no-store"},
            )

        if upstream.status_code in (200, 204):
            if m._is_real_literal_secret_py(supplied_url):
                m._upsert_agent_env_vars_py(agent_id, [{"key": "DISCORD_WEBHOOK_URL", "value": supplied_url, "enabled": True}])
            data = {}
            if upstream.status_code == 200:
                try:
                    data = upstream.json()
                except Exception:
                    data = {}
            if agent_id in m.AGENT_STATES:
                m.AGENT_STATES[agent_id]["logs"].append(
                    f"{datetime.datetime.now(datetime.timezone.utc).isoformat()} [{agent_label} Discord] Test message delivered to {masked_target} (HTTP {upstream.status_code})."
                )
            return JSONResponse(
                status_code=200,
                content={
                    "success": True,
                    "status": upstream.status_code,
                    "messageId": data.get("id") if isinstance(data, dict) else None,
                    "channelId": data.get("channel_id") if isinstance(data, dict) else None,
                    "maskedTarget": masked_target,
                    "message": "Test message sent to Discord channel webhook.",
                },
                headers={"Cache-Control": "no-store"},
            )

        try:
            err_json = upstream.json()
            reason = err_json.get("message") if isinstance(err_json, dict) else None
        except Exception:
            reason = None
        reason = reason or f"Discord API responded with HTTP {upstream.status_code}."
        out_status = upstream.status_code if 400 <= upstream.status_code < 500 else 502
        return JSONResponse(
            status_code=out_status,
            content={
                "success": False,
                "status": upstream.status_code,
                "maskedTarget": masked_target,
                "error": f"Discord webhook rejected the test message: {reason}",
            },
            headers={"Cache-Control": "no-store"},
        )
    except m.httpx.TimeoutException:
        return JSONResponse(
            status_code=502,
            content={
                "success": False,
                "maskedTarget": masked_target,
                "error": "Timed out while contacting the Discord webhook endpoint.",
            },
            headers={"Cache-Control": "no-store"},
        )
    except Exception:
        return JSONResponse(
            status_code=502,
            content={
                "success": False,
                "maskedTarget": masked_target,
                "error": "Could not reach the Discord webhook endpoint from the backend.",
            },
            headers={"Cache-Control": "no-store"},
        )


@router.get("/api/agents/{agent_id}/discord/status")
def get_agent_discord_status(agent_id: str):
    m = _m()
    if agent_id not in m._DISCORD_TEST_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agent identifier."}, headers={"Cache-Control": "no-store"})
    env_map = m._read_agent_env_map_py(agent_id)
    resolved_token, token_source = m._resolve_agent_discord_bot_token_py(agent_id)
    cfg_data = m.get_config(agent_id)
    dc_cfg = ((cfg_data.get("configSchema") or {}).get("channels") or {}).get("discord") or {}

    native_enabled = bool(dc_cfg.get("enabled"))
    has_channel_list = True
    runtime_token_resolved = bool(resolved_token)
    runtime_token_matches_env = True
    legacy_unaliased_zeroclaw = False
    missing_agent_binding = False
    active_discord_alias = "main" if agent_id == "zeroclaw" else ""
    token_ref = m._mask_token_ref_for_status_py(str(dc_cfg.get("botToken") or ""))
    if agent_id == "picoclaw":
        has_channel_list = False
        for cand, is_runtime in (
            ("/home/picoclaw/.picoclaw/config.json", True),
            ("/opt/bots/home/picoclaw/.picoclaw/config.json", True),
            ("/data/clawdock/picoclaw.json", False),
            (os.path.join("data", "clawdock", "picoclaw.json"), False),
        ):
            if os.path.isfile(cand):
                try:
                    parsed_native = json.loads(Path(cand).read_text(encoding="utf-8"))
                    dc_native = (parsed_native.get("channel_list") or {}).get("discord")
                    if isinstance(dc_native, dict):
                        has_channel_list = True
                        native_enabled = bool(dc_native.get("enabled"))
                        raw_tok_in_file = str((dc_native.get("settings") or {}).get("token") or "").strip()
                        token_ref = m._mask_token_ref_for_status_py(raw_tok_in_file)
                        if is_runtime:
                            norm_live = m._normalize_discord_bot_token_py(raw_tok_in_file)
                            env_pico_tok = m._normalize_discord_bot_token_py(env_map.get("PICOCLAW_CHANNELS_DISCORD_TOKEN"))
                            runtime_token_resolved = bool(norm_live or env_pico_tok)
                            if norm_live and resolved_token and norm_live != resolved_token:
                                runtime_token_matches_env = False
                                runtime_token_resolved = False
                    else:
                        native_enabled = False
                        runtime_token_resolved = False
                    break
                except Exception:
                    pass
    elif agent_id == "zeroclaw":
        has_channel_list = False
        for cand, is_runtime in (
            ("/home/zeroclaw/config.toml", True),
            ("/opt/bots/home/zeroclaw/config.toml", True),
            ("/data/clawdock/zeroclaw.toml", False),
            (os.path.join("data", "clawdock", "zeroclaw.toml"), False),
        ):
            if os.path.isfile(cand):
                try:
                    insp = m._inspect_zeroclaw_toml_discord_py(Path(cand).read_text(encoding="utf-8"))
                    active_discord_alias = insp["selected_alias"] or "main"
                    if insp["aliases"]:
                        has_channel_list = True
                        alias_cfg = insp["selected_cfg"] or {}
                        native_enabled = bool(alias_cfg.get("enabled"))
                        raw_tok_in_file = insp["selected_bot_token"]
                        token_ref = m._mask_token_ref_for_status_py(raw_tok_in_file)
                        if insp["agent_has_channels_key"] and native_enabled and not insp["has_any_discord_binding"]:
                            missing_agent_binding = True
                        if is_runtime:
                            if raw_tok_in_file.startswith("enc2:"):
                                runtime_token_resolved = True
                            else:
                                norm_live = m._normalize_discord_bot_token_py(raw_tok_in_file)
                                runtime_token_resolved = bool(norm_live)
                                if norm_live and resolved_token and norm_live != resolved_token:
                                    runtime_token_matches_env = False
                                    runtime_token_resolved = False
                    elif insp["legacy_unaliased"]:
                        legacy_unaliased_zeroclaw = True
                        alias_cfg = insp["selected_cfg"] or {}
                        native_enabled = bool(alias_cfg.get("enabled"))
                        runtime_token_resolved = False
                    else:
                        native_enabled = False
                        runtime_token_resolved = False
                    break
                except Exception:
                    pass
    elif agent_id == "openclaw":
        has_channel_list = False
        for cand, is_runtime in (
            ("/home/openclaw/.openclaw/openclaw.json", True),
            ("/home/openclaw/openclaw.json", True),
            ("/opt/bots/home/openclaw/.openclaw/openclaw.json", True),
            ("/opt/bots/home/openclaw/openclaw.json", True),
            ("/data/clawdock/openclaw.json", False),
            (os.path.join("data", "clawdock", "openclaw.json"), False),
        ):
            if os.path.isfile(cand):
                try:
                    parsed_native = json.loads(Path(cand).read_text(encoding="utf-8"))
                    dc_native = (parsed_native.get("channels") or {}).get("discord")
                    if isinstance(dc_native, dict):
                        has_channel_list = True
                        native_enabled = bool(dc_native.get("enabled"))
                        raw_tok_in_file = str(dc_native.get("token") or dc_native.get("botToken") or "").strip()
                        token_ref = m._mask_token_ref_for_status_py(raw_tok_in_file)
                        if is_runtime:
                            norm_live = m._normalize_discord_bot_token_py(raw_tok_in_file)
                            runtime_token_resolved = bool(norm_live)
                            if norm_live and resolved_token and norm_live != resolved_token:
                                runtime_token_matches_env = False
                                runtime_token_resolved = False
                    else:
                        native_enabled = False
                        runtime_token_resolved = False
                    break
                except Exception:
                    pass

    webhook_configured = bool(env_map.get("DISCORD_WEBHOOK_URL") or str(dc_cfg.get("webhookUrl") or "").strip())
    bot_token_present = bool(resolved_token)
    issues: List[str] = []
    if not bot_token_present:
        issues.append(
            "No Discord Bot Token is saved in .env. Webhook URLs only send one-way outbound notifications; a Bot Token from the Discord Developer Portal is required for the agent to connect to Discord."
        )
    if legacy_unaliased_zeroclaw:
        issues.append(
            "ZeroClaw config.toml uses a legacy [channels.discord] section instead of an aliased [channels.discord.main] block. Click Save & Apply to upgrade it."
        )
    elif not has_channel_list:
        section_hint = (
            "channel_list.discord in config.json"
            if agent_id == "picoclaw"
            else "channels.discord in openclaw.json"
            if agent_id == "openclaw"
            else f"[channels.discord.{active_discord_alias or 'main'}] in config.toml"
        )
        issues.append(f"Discord channel section ({section_hint}) is missing. Enable Discord Gateway and click Save & Apply to write it.")
    elif missing_agent_binding:
        issues.append(
            f"ZeroClaw config.toml is missing 'discord.{active_discord_alias}' inside [agents.<name>].channels, so ZeroClaw will not activate Discord. Click Save & Apply to bind it."
        )
    elif not native_enabled:
        issues.append("Discord Gateway is disabled in the agent configuration.")
    elif bot_token_present and not runtime_token_matches_env:
        target_label = (
            f"[channels.discord.{active_discord_alias or 'main'}] in config.toml"
            if agent_id == "zeroclaw"
            else "channels.discord in openclaw.json"
            if agent_id == "openclaw"
            else "channel_list.discord in config.json"
        )
        issues.append(
            f"The bot token inside {target_label} does not match the Bot Token in .env (causing 401 Unauthorized on Discord gateway/bot). Click Save & Apply to sync and restart {agent_id}."
        )
    elif bot_token_present and not runtime_token_resolved:
        issues.append(
            f"The container runtime config for {agent_id} still contains an unresolved or empty token instead of the bot token. Click Save & Apply to sync and recreate the container."
        )

    return JSONResponse(
        content={
            "success": True,
            "agentId": agent_id,
            "webhookConfigured": webhook_configured,
            "botEnabled": native_enabled,
            "botTokenPresent": bot_token_present,
            "tokenSource": token_source,
            "configHasDiscordChannel": has_channel_list,
            "runtimeTokenResolved": runtime_token_resolved,
            "runtimeTokenMatchesEnv": runtime_token_matches_env,
            "activeDiscordAlias": active_discord_alias or None,
            "tokenReferenceInConfig": token_ref,
            "ready": bot_token_present and has_channel_list and native_enabled and runtime_token_resolved and runtime_token_matches_env and not missing_agent_binding,
            "issues": issues,
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/agents/{agent_id}/discord/sync-env")
def sync_agent_discord_env_endpoint(agent_id: str, payload: Dict[str, Any] = Body(default={})):
    m = _m()
    if agent_id not in m._DISCORD_TEST_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agent identifier."}, headers={"Cache-Control": "no-store"})
    body = payload if isinstance(payload, dict) else {}
    res = m._sync_agent_discord_env_vars_py(agent_id, body, ensure_template_keys=True)
    return JSONResponse(
        content={
            "success": True,
            "agentId": agent_id,
            "syncedKeys": res["syncedKeys"],
            "envFiles": res["envFiles"],
        },
        headers={"Cache-Control": "no-store"},
    )


@router.post("/api/agents/{agent_id}/discord/test-bot")
async def test_agent_discord_bot(agent_id: str, payload: Dict[str, Any] = Body(default={})):
    m = _m()
    if agent_id not in m._DISCORD_TEST_AGENT_IDS:
        return JSONResponse(status_code=400, content={"success": False, "error": "Unsupported agent identifier."}, headers={"Cache-Control": "no-store"})
    supplied_token = str(payload.get("botToken") or "").strip() if isinstance(payload, dict) else ""
    token, source = m._resolve_agent_discord_bot_token_py(agent_id, supplied_token)
    if not token:
        return JSONResponse(
            status_code=400,
            content={"success": False, "error": "No Discord Bot Token configured. A webhook URL only delivers outbound messages—paste your Discord Bot Token from Discord Developer Portal -> Bot and try again."},
            headers={"Cache-Control": "no-store"},
        )
    try:
        async with m.httpx.AsyncClient(timeout=8.0) as client:
            me_res = await client.get(
                "https://discord.com/api/v10/users/@me",
                headers={"Authorization": f"Bot {token}", "Accept": "application/json"},
            )
        if not me_res.is_success:
            try:
                err_body = me_res.json()
                reason = err_body.get("message") if isinstance(err_body, dict) else None
            except Exception:
                reason = None
            return JSONResponse(
                status_code=401 if me_res.status_code == 401 else 502,
                content={"success": False, "status": me_res.status_code, "error": f"Discord rejected the Bot Token: {reason or f'Discord API HTTP {me_res.status_code}'}."},
                headers={"Cache-Control": "no-store"},
            )
        me_data = me_res.json()

        gateway_verified = False
        async with m.httpx.AsyncClient(timeout=8.0) as client:
            gw_res = await client.get(
                "https://discord.com/api/v10/gateway/bot",
                headers={"Authorization": f"Bot {token}", "Accept": "application/json"},
            )
        if not gw_res.is_success:
            try:
                gw_err = gw_res.json()
                gw_reason = gw_err.get("message") if isinstance(gw_err, dict) else None
            except Exception:
                gw_reason = None
            return JSONResponse(
                status_code=401 if gw_res.status_code == 401 else 502,
                content={
                    "success": False,
                    "status": gw_res.status_code,
                    "gatewayVerified": False,
                    "error": f"Discord Gateway (/api/v10/gateway/bot) rejected the Bot Token: {gw_reason or f'HTTP {gw_res.status_code}'}. Verify you pasted a Bot Token (not an OAuth client secret or webhook token).",
                },
                headers={"Cache-Control": "no-store"},
            )
        gateway_verified = True

        if source == "supplied":
            upserts = [{"key": k, "value": token, "enabled": True} for k in m._get_agent_discord_bot_token_keys_py(agent_id)]
            m._upsert_agent_env_vars_py(agent_id, upserts)
        guild_count = None
        try:
            async with m.httpx.AsyncClient(timeout=5.0) as client:
                g_res = await client.get("https://discord.com/api/v10/users/@me/guilds", headers={"Authorization": f"Bot {token}", "Accept": "application/json"})
                if g_res.is_success and isinstance(g_res.json(), list):
                    guild_count = len(g_res.json())
        except Exception:
            pass
        live_synced, live_issue = m._check_live_runtime_discord_token_sync_py(agent_id, token)
        disc = me_data.get("discriminator")
        bot_handle = f"{me_data.get('username')}#{disc}" if disc and disc != "0" else str(me_data.get("username") or "Discord Bot")
        suffix = f" ({guild_count} server{'s' if guild_count != 1 else ''})" if guild_count is not None else ""
        if live_synced:
            msg = f"Verified Discord Bot @{bot_handle}{suffix} on Discord Gateway (/gateway/bot). If you changed settings, click Save & Apply to reload {agent_id}."
        else:
            msg = f"Verified Discord Bot @{bot_handle}{suffix} on Discord Gateway (/gateway/bot), but {agent_id} cannot log in yet: {live_issue} Click Save & Apply to push it and restart {agent_id}."
        return JSONResponse(
            content={
                "success": True,
                "agentId": agent_id,
                "botId": me_data.get("id"),
                "botUsername": bot_handle,
                "guildCount": guild_count,
                "tokenSavedToEnv": True,
                "gatewayVerified": gateway_verified,
                "liveConfigSynced": live_synced,
                "message": msg,
            },
            headers={"Cache-Control": "no-store"},
        )
    except m.httpx.TimeoutException:
        return JSONResponse(status_code=502, content={"success": False, "error": "Timed out connecting to Discord API (gateway/bot)."}, headers={"Cache-Control": "no-store"})
    except Exception:
        return JSONResponse(status_code=502, content={"success": False, "error": "Could not reach Discord API from backend."}, headers={"Cache-Control": "no-store"})
