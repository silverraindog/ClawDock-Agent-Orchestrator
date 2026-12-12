import asyncio
import json
import os
import sys
import unittest
from unittest.mock import patch

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import main as backend_main


def _sample_webhook_url(host: str = "discord.com") -> str:
    synthetic_segment = "placeholder_segment_" + ("a" * 24)
    return f"https://{host}/api/webhooks/123456789012345678/{synthetic_segment}"


class _FakeResponse:
    def __init__(self, status_code: int, body=None):
        self.status_code = status_code
        self._body = body if body is not None else {}

    def json(self):
        return self._body


class _FakeAsyncClient:
    def __init__(self, response=None, error=None, calls=None):
        self._response = response
        self._error = error
        self._calls = calls if calls is not None else []

    async def __aenter__(self):
        return self

    async def __aexit__(self, exc_type, exc, tb):
        return False

    async def get(self, url, headers=None):
        self._calls.append({"url": url, "headers": headers or {}})
        if self._error is not None:
            raise self._error
        return self._response


class TestDiscordWebhookHealth(unittest.TestCase):
    def test_rejects_unsupported_agent(self):
        resp = asyncio.run(backend_main.post_agent_discord_webhook_health("unknown-agent", {}))
        self.assertEqual(resp.status_code, 400)
        self.assertEqual(resp.headers.get("cache-control"), "no-store")
        payload = json.loads(resp.body.decode("utf-8"))
        self.assertFalse(payload["success"])
        self.assertEqual(payload["state"], "invalid")

    def test_returns_unconfigured_when_no_webhook_saved(self):
        with patch.object(backend_main, "_read_agent_env_map_py", return_value={}), patch.object(
            backend_main, "read_persistence_all", return_value={}
        ):
            resp = asyncio.run(backend_main.post_agent_discord_webhook_health("picoclaw", {"webhookUrl": ""}))
        self.assertEqual(resp.status_code, 200)
        payload = json.loads(resp.body.decode("utf-8"))
        self.assertTrue(payload["success"])
        self.assertFalse(payload["configured"])
        self.assertFalse(payload["live"])
        self.assertEqual(payload["state"], "unconfigured")
        self.assertEqual(payload["source"], "none")

    def test_rejects_disallowed_or_internal_hosts(self):
        bad_urls = [
            "http://127.0.0.1:8080/api/webhooks/123456789012345678/" + ("x" * 32),
            "http://169.254.169.254/latest/meta-data/",
            "https://evil.example.com/api/webhooks/123456789012345678/" + ("x" * 32),
            "http://discord.com/api/webhooks/123456789012345678/" + ("x" * 32),
            "https://user:pass@discord.com/api/webhooks/123456789012345678/" + ("x" * 32),
            "https://discord.com/api/webhooks/not-a-snowflake/" + ("x" * 32),
        ]
        for bad_url in bad_urls:
            with self.subTest(url=bad_url):
                resp = asyncio.run(
                    backend_main.post_agent_discord_webhook_health("zeroclaw", {"webhookUrl": bad_url})
                )
                self.assertEqual(resp.status_code, 400)
                raw_body = resp.body.decode("utf-8")
                self.assertNotIn("xxxxxxxxxxxxxxxx", raw_body)
                payload = json.loads(raw_body)
                self.assertFalse(payload["success"])
                self.assertFalse(payload["live"])
                self.assertEqual(payload["state"], "invalid")

    def test_live_handshake_returns_safe_metadata_without_token(self):
        sample_url = _sample_webhook_url("discord.com")
        calls = []
        upstream = _FakeResponse(
            200,
            {
                "id": "123456789012345678",
                "name": "ClawDock Alerts",
                "channel_id": "223456789012345678",
                "guild_id": "323456789012345678",
                "token": "must_never_be_echoed_back",
            },
        )
        with patch.object(
            backend_main.httpx,
            "AsyncClient",
            side_effect=lambda **kwargs: _FakeAsyncClient(response=upstream, calls=calls),
        ):
            resp = asyncio.run(
                backend_main.post_agent_discord_webhook_health("picoclaw", {"webhookUrl": sample_url})
            )
        self.assertEqual(resp.status_code, 200)
        self.assertEqual(resp.headers.get("cache-control"), "no-store")
        raw_body = resp.body.decode("utf-8")
        self.assertNotIn("must_never_be_echoed_back", raw_body)
        self.assertNotIn("placeholder_segment_", raw_body)
        payload = json.loads(raw_body)
        self.assertTrue(payload["success"])
        self.assertTrue(payload["live"])
        self.assertEqual(payload["state"], "live")
        self.assertEqual(payload["source"], "supplied")
        self.assertEqual(payload["webhookName"], "ClawDock Alerts")
        self.assertEqual(payload["channelId"], "223456789012345678")
        self.assertEqual(payload["maskedTarget"], "https://discord.com/api/webhooks/123456789012345678/****")
        self.assertEqual(len(calls), 1)
        self.assertEqual(calls[0]["url"], sample_url)

    def test_unauthorized_and_deleted_webhook_states(self):
        sample_url = _sample_webhook_url("canary.discord.com")
        for status_code in (401, 403, 404):
            with self.subTest(status_code=status_code):
                upstream = _FakeResponse(status_code, {"message": "Unknown Webhook"})
                with patch.object(
                    backend_main.httpx,
                    "AsyncClient",
                    side_effect=lambda **kwargs: _FakeAsyncClient(response=upstream),
                ):
                    resp = asyncio.run(
                        backend_main.post_agent_discord_webhook_health("openclaw", {"webhookUrl": sample_url})
                    )
                self.assertEqual(resp.status_code, 200)
                payload = json.loads(resp.body.decode("utf-8"))
                self.assertTrue(payload["success"])
                self.assertFalse(payload["live"])
                self.assertEqual(payload["state"], "unauthorized")
                self.assertEqual(payload["httpStatus"], status_code)

    def test_redirect_and_network_failure_marked_unreachable(self):
        sample_url = _sample_webhook_url("ptb.discord.com")
        redirect_resp = _FakeResponse(302, {})
        with patch.object(
            backend_main.httpx,
            "AsyncClient",
            side_effect=lambda **kwargs: _FakeAsyncClient(response=redirect_resp),
        ):
            resp = asyncio.run(
                backend_main.post_agent_discord_webhook_health("hermes-agent", {"webhookUrl": sample_url})
            )
        payload = json.loads(resp.body.decode("utf-8"))
        self.assertFalse(payload["live"])
        self.assertEqual(payload["state"], "unreachable")

        with patch.object(
            backend_main.httpx,
            "AsyncClient",
            side_effect=lambda **kwargs: _FakeAsyncClient(error=RuntimeError(f"boom {sample_url}")),
        ):
            resp = asyncio.run(
                backend_main.post_agent_discord_webhook_health("hermes-agent", {"webhookUrl": sample_url})
            )
        raw_body = resp.body.decode("utf-8")
        self.assertNotIn("placeholder_segment_", raw_body)
        payload = json.loads(raw_body)
        self.assertFalse(payload["live"])
        self.assertEqual(payload["state"], "unreachable")


if __name__ == "__main__":
    unittest.main()
