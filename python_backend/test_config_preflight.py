"""Pure-stdlib unit tests for python_backend/config_preflight.py covering all four agents."""

import unittest

from config_preflight import is_supported_agent_id, run_config_preflight


class ConfigPreflightTests(unittest.TestCase):
    def test_supported_agents(self):
        for agent_id in ("hermes-agent", "zeroclaw", "openclaw", "picoclaw"):
            self.assertTrue(is_supported_agent_id(agent_id))
        self.assertFalse(is_supported_agent_id("unknown-agent"))

    def test_openclaw_blocks_dummy_app_id_and_legacy_keys(self):
        report = run_config_preflight(
            "openclaw",
            {
                "model": {"provider": "ollama", "model": "qwen3:8b", "baseUrl": "http://192.168.1.49:11434"},
                "gateway": {"mode": "local"},
                "channels": {"discord": {"enabled": True, "botToken": "env:OPENCLAW_DISCORD_TOKEN", "clientId": "1234567890"}},
            },
            manual_native_content='{"channels":{"telegram":{"allowedUsers":["1"]},"discord":{"applicationId":"1234567890"}}}',
        )
        self.assertFalse(report["canProceed"])
        ids = {b["id"] for b in report["blockers"]}
        self.assertIn("openclaw-discord-appid", ids)
        self.assertIn("openclaw-legacy-keys", ids)

    def test_blocks_corrupted_base_url(self):
        report = run_config_preflight(
            "zeroclaw",
            {"model": {"provider": "ollama", "model": "llama3", "baseUrl": "http://11434host:11434"}},
        )
        self.assertFalse(report["canProceed"])
        self.assertEqual(report["blockers"][0]["id"], "model-base-url")

    def test_warns_on_plaintext_secret_and_missing_discord_token(self):
        report = run_config_preflight(
            "picoclaw",
            {
                "version": "not-an-int",
                "model": {"provider": "openai", "model": "gpt-4o", "apiKey": "sk-testsecretvalue123456789"},
                "channels": {"discord": {"enabled": True, "botToken": ""}},
            },
        )
        self.assertTrue(report["canProceed"])
        warning_ids = {w["id"] for w in report["warnings"]}
        self.assertIn("plaintext-secrets", warning_ids)
        self.assertIn("discord-token", warning_ids)
        self.assertIn("picoclaw-version", warning_ids)

    def test_hermes_moa_warning_and_pass(self):
        warn_report = run_config_preflight(
            "hermes-agent",
            {
                "model": {"provider": "ollama", "model": "gemma4", "baseUrl": "http://localhost:11434"},
                "moa": {"enabled": True, "proposerModels": [], "aggregatorModel": ""},
            },
        )
        self.assertTrue(warn_report["canProceed"])
        self.assertIn("hermes-moa-models", {w["id"] for w in warn_report["warnings"]})

        ok_report = run_config_preflight(
            "hermes-agent",
            {
                "model": {"provider": "ollama", "model": "gemma4", "baseUrl": "http://localhost:11434"},
                "moa": {"enabled": True, "proposerModels": ["qwen3:8b"], "aggregatorModel": "gemma4"},
                "storage": {"memoryBackend": "everos", "vectorDbUrl": "http://everos:8888"},
            },
        )
        self.assertTrue(ok_report["ok"])
        self.assertEqual(ok_report["source"], "python")


if __name__ == "__main__":
    unittest.main()
