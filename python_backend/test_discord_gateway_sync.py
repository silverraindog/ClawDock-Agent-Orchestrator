import asyncio
import json
import os
import sys
import tempfile
import tomllib
import unittest
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import main as backend_main


class _FakeResponse:
    def __init__(self, status_code: int, body=None):
        self.status_code = status_code
        self.is_success = 200 <= status_code < 300
        self._body = body if body is not None else {}

    def json(self):
        return self._body


class _FakeAsyncClient:
    def __init__(self, routes=None, calls=None):
        self._routes = routes or {}
        self._calls = calls if calls is not None else []

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def get(self, url, headers=None):
        self._calls.append({"url": url, "headers": headers or {}})
        resp = self._routes.get(url)
        if isinstance(resp, Exception):
            raise resp
        return resp or _FakeResponse(404, {"message": "Not Found"})


class TestDiscordGatewaySync(unittest.TestCase):
    def test_normalize_discord_bot_token_strips_quotes_bot_prefix_and_rejects_placeholders(self):
        norm = backend_main._normalize_discord_bot_token_py
        self.assertEqual(norm('  "Bot synthetic-token-value-1"  '), "synthetic-token-value-1")
        self.assertEqual(norm("'bot synthetic-token-value-2'"), "synthetic-token-value-2")
        self.assertEqual(norm("env:ZEROCLAW_DISCORD_TOKEN"), "")
        self.assertEqual(norm("${DISCORD_BOT_TOKEN}"), "")
        self.assertEqual(norm("enc2:0123abcd"), "")
        self.assertEqual(norm("********"), "")
        self.assertEqual(norm("[REDACTED]"), "")
        self.assertEqual(norm("   "), "")

    def test_read_agent_env_map_does_not_let_placeholder_shadow_real_value(self):
        with tempfile.TemporaryDirectory() as tmp:
            compose_env = Path(tmp) / "compose.env"
            home_env = Path(tmp) / "home.env"
            compose_env.write_text(
                "DISCORD_BOT_TOKEN=${DISCORD_BOT_TOKEN}\nZEROCLAW_DISCORD_TOKEN=env:ZEROCLAW_DISCORD_TOKEN\n",
                encoding="utf-8",
            )
            home_env.write_text(
                "DISCORD_BOT_TOKEN=real-synthetic-token-xyz\nZEROCLAW_DISCORD_TOKEN=real-synthetic-token-xyz\n",
                encoding="utf-8",
            )
            fake_catalog = {
                "zeroclaw-compose": {"path": compose_env},
                "zeroclaw-home": {"path": home_env},
            }
            with patch.object(backend_main.env_files, "catalog", return_value=fake_catalog):
                env_map = backend_main._read_agent_env_map_py("zeroclaw")
            self.assertEqual(env_map.get("DISCORD_BOT_TOKEN"), "real-synthetic-token-xyz")
            self.assertEqual(env_map.get("ZEROCLAW_DISCORD_TOKEN"), "real-synthetic-token-xyz")

    def test_upsert_zeroclaw_toml_prefers_bound_discord_alias_and_preserves_agents(self):
        raw_toml = """schema_version = 2

[agents.default]
channels = ["discord.discord"]

[channels.discord.discord]
enabled = true
bot_token = "old-token"
guild_ids = []
mention_only = false

[channels.discord.main]
enabled = false
bot_token = "env:ZEROCLAW_DISCORD_TOKEN"
guild_ids = []
mention_only = false
"""
        updated, alias = backend_main._upsert_zeroclaw_discord_toml_py(
            raw_toml,
            {
                "enabled": True,
                "guildIds": "111222333444",
                "requireMention": True,
            },
            "new-live-synthetic-token",
            preserve_existing_if_empty=True,
        )
        self.assertEqual(alias, "discord")
        parsed = tomllib.loads(updated)
        self.assertEqual(parsed["channels"]["discord"]["discord"]["bot_token"], "new-live-synthetic-token")
        self.assertEqual(parsed["channels"]["discord"]["discord"]["guild_ids"], ["111222333444"])
        self.assertTrue(parsed["channels"]["discord"]["discord"]["mention_only"])
        # Secondary unbound section should not keep an unresolved env: placeholder either
        self.assertEqual(parsed["channels"]["discord"]["main"]["bot_token"], "new-live-synthetic-token")

    def test_upsert_zeroclaw_toml_preserve_existing_if_empty_never_writes_env_literal(self):
        raw_enc2 = """schema_version = 2

[agents.default]
channels = ["discord.discord"]

[channels.discord.discord]
enabled = true
bot_token = "enc2:sealed-value"
guild_ids = []
mention_only = false
"""
        kept, alias = backend_main._upsert_zeroclaw_discord_toml_py(
            raw_enc2,
            {"enabled": True},
            "",
            preserve_existing_if_empty=True,
        )
        self.assertEqual(alias, "discord")
        self.assertEqual(tomllib.loads(kept)["channels"]["discord"]["discord"]["bot_token"], "enc2:sealed-value")

        raw_env_ref = """schema_version = 2

[channels.discord.main]
enabled = true
bot_token = "env:ZEROCLAW_DISCORD_TOKEN"
guild_ids = []
mention_only = false
"""
        cleared, _ = backend_main._upsert_zeroclaw_discord_toml_py(
            raw_env_ref,
            {"enabled": True},
            "",
            preserve_existing_if_empty=True,
        )
        self.assertEqual(tomllib.loads(cleared)["channels"]["discord"]["main"]["bot_token"], "")

    def test_upsert_zeroclaw_toml_adds_discord_binding_to_agents_channels_when_missing(self):
        raw_toml = """schema_version = 2

[agents.default]
channels = ["telegram.main"]

[channels.discord.main]
enabled = false
bot_token = ""
guild_ids = []
mention_only = false
"""
        updated, alias = backend_main._upsert_zeroclaw_discord_toml_py(
            raw_toml,
            {"enabled": True},
            "synthetic-live-token",
            preserve_existing_if_empty=True,
        )
        parsed = tomllib.loads(updated)
        self.assertEqual(alias, "main")
        self.assertIn("discord.main", parsed["agents"]["default"]["channels"])

    def test_test_bot_checks_gateway_bot_endpoint_and_reports_unsynced_runtime_file(self):
        calls = []
        routes = {
            "https://discord.com/api/v10/users/@me": _FakeResponse(
                200, {"id": "99", "username": "ZeroClawBot", "discriminator": "0"}
            ),
            "https://discord.com/api/v10/gateway/bot": _FakeResponse(
                401, {"message": "401: Unauthorized"}
            ),
        }
        with patch.object(
            backend_main, "_resolve_agent_discord_bot_token_py", return_value=("bad-tok", "supplied")
        ), patch.object(
            backend_main.httpx,
            "AsyncClient",
            side_effect=lambda **kwargs: _FakeAsyncClient(routes=routes, calls=calls),
        ):
            resp = asyncio.run(backend_main.test_agent_discord_bot("zeroclaw", {"botToken": "bad-tok"}))
        self.assertEqual(resp.status_code, 401)
        payload = json.loads(resp.body.decode("utf-8"))
        self.assertFalse(payload["success"])
        self.assertFalse(payload["gatewayVerified"])
        self.assertEqual([c["url"] for c in calls], [
            "https://discord.com/api/v10/users/@me",
            "https://discord.com/api/v10/gateway/bot",
        ])

        calls.clear()
        routes["https://discord.com/api/v10/gateway/bot"] = _FakeResponse(200, {"url": "wss://gateway.discord.gg"})
        routes["https://discord.com/api/v10/users/@me/guilds"] = _FakeResponse(200, [{"id": "1"}])
        with patch.object(
            backend_main, "_resolve_agent_discord_bot_token_py", return_value=("good-tok", "env")
        ), patch.object(
            backend_main,
            "_check_live_runtime_discord_token_sync_py",
            return_value=(False, "ZeroClaw config.toml holds a different token."),
        ), patch.object(
            backend_main.httpx,
            "AsyncClient",
            side_effect=lambda **kwargs: _FakeAsyncClient(routes=routes, calls=calls),
        ):
            resp_ok = asyncio.run(backend_main.test_agent_discord_bot("zeroclaw", {}))
        self.assertEqual(resp_ok.status_code, 200)
        ok_payload = json.loads(resp_ok.body.decode("utf-8"))
        self.assertTrue(ok_payload["success"])
        self.assertTrue(ok_payload["gatewayVerified"])
        self.assertFalse(ok_payload["liveConfigSynced"])
        self.assertIn("cannot log in yet", ok_payload["message"])


if __name__ == "__main__":
    unittest.main()
