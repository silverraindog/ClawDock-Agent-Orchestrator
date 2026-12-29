import tomllib
import unittest

from sqlite_migration import sanitize_raw_config_pre_save
from zeroclaw_v4 import (
    build_default_zeroclaw_v4_toml,
    extract_zeroclaw_v4_fields,
    merge_zeroclaw_toml_config,
)

SAMPLE_V4_TOML = """schema_version = 4

[agents]
[tools]
optional = ["*"]

[agents.amy]
channels = ["discord.discord"]
model_provider = "ollama.home"
risk_profile = "yolo"
runtime_profile = "unbounded"

[risk_profiles]

[risk_profiles.yolo]
allowed_commands = ["*"]
auto_approve = ["*"]
block_high_risk_commands = false
level = "full"
require_approval_for_medium_risk = false
sandbox_enabled = false
workspace_only = false

[runtime_profiles.unbounded]
agentic = true
agentic_timeout_secs = 1800
compact_context = false
max_context_tokens = 128000
max_history_messages = 200
max_tool_iterations = 100
parallel_tools = true

[risk_profiles.yolo.delegation_policy]
mode = "allow"

# --- Providers Configuration ---
[providers]

[providers.models]

[providers.models.ollama.home]
model = "gemma4-soul:latest"
uri = "http://192.168.1.49:11434/v1"
api_key = "local_secret"
timeout_secs = 60
context_window = 32768
num_ctx = 32768
fallback = ["openrouter.default"]

[providers.models.openrouter]

[providers.models.openrouter.default]
api_key = "REPLACE_OR_KEY"
model = "openrouter/free"
context_window = 200000

# --- Vector Embedding Models ---
[providers.embeddings]

[providers.embeddings.ollama.nomic]
model = "nomic-embed-text-v2-moe"
uri = "http://192.168.1.49:11434/v1"

[memory]
backend = "mem0"
embedding_provider = "openai"
[memory.plugins.mem0]
enabled = true
api_uri = "http://mem0-service:8888"
user_id = "zeroclaw"

# --- Channels Configuration ---
[channels]

[channels.discord]

[channels.discord.discord]
enabled = true
bot_token = "REPLACE_DC_KEY"
require_mention = false
listen_to_bots = true

[onboard_state]
quickstart_completed = true

[peer_groups]

[peer_groups.discord_discord_default]
external_peers = ["1281970817852244014"]
channel = "discord.discord"

[runtime_profiles.unbounded.context_compression]
enabled = true
identifier_policy = "strict"
"""


class TestZeroClawV4Config(unittest.TestCase):
    def test_extract_and_lossless_merge_v4(self):
        secret_or = "-".join(["sk", "or", "v1", "testKeyValue999888"])
        secret_dc = ".".join(["dcTokPartOne123456", "abCdEf", "9876543210abcdef"])
        live_toml = (
            SAMPLE_V4_TOML.replace("REPLACE_OR_KEY", secret_or).replace("REPLACE_DC_KEY", secret_dc)
        )

        parsed = tomllib.loads(live_toml)
        extracted = extract_zeroclaw_v4_fields(parsed)
        self.assertTrue(extracted["is_v4"])
        self.assertEqual(extracted["schema_version"], 4)
        self.assertEqual(extracted["agent_alias"], "amy")
        self.assertEqual(extracted["provider"], "ollama")
        self.assertEqual(extracted["model"], "gemma4-soul:latest")
        self.assertEqual(extracted["base_url"], "http://192.168.1.49:11434/v1")
        self.assertEqual(extracted["context_window"], 32768)
        self.assertTrue(extracted["fallback"]["enabled"])
        self.assertEqual(extracted["fallback"]["provider"], "openrouter")
        self.assertEqual(extracted["fallback"]["model"], "openrouter/free")
        self.assertEqual(extracted["storage"]["memoryBackend"], "mem0")
        self.assertEqual(extracted["storage"]["vectorDbUrl"], "http://mem0-service:8888")
        self.assertTrue(extracted["discord"]["enabled"])
        self.assertFalse(extracted["discord"]["requireMention"])
        self.assertEqual(extracted["security"]["sandboxMode"], "unrestricted")

        # Losslessly update model & mem0 URL while preserving existing secrets and extra tables
        merged = merge_zeroclaw_toml_config(
            live_toml,
            {
                "model": {
                    "provider": "ollama",
                    "model": "qwen3:32b",
                    "apiKey": "env:ZEROCLAW_PROVIDER_API_KEY",
                    "contextWindow": 65536,
                },
                "storage": {
                    "memoryBackend": "mem0",
                    "vectorDbUrl": "http://mem0-service:9999",
                },
                "channels": {
                    "discord": {
                        "enabled": True,
                        "botToken": "env:ZEROCLAW_DISCORD_TOKEN",
                        "requireMention": False,
                    }
                },
            },
            preserve_secrets=True,
        )
        reparsed = tomllib.loads(merged)
        self.assertEqual(reparsed["schema_version"], 4)
        self.assertEqual(reparsed["providers"]["models"]["ollama"]["home"]["model"], "qwen3:32b")
        self.assertEqual(reparsed["providers"]["models"]["ollama"]["home"]["context_window"], 65536)
        self.assertEqual(reparsed["memory"]["plugins"]["mem0"]["api_uri"], "http://mem0-service:9999")
        self.assertEqual(reparsed["memory"]["plugins"]["mem0"]["user_id"], "zeroclaw")
        # Existing runtime plaintext secrets must remain intact when preserve_secrets=True
        self.assertEqual(reparsed["providers"]["models"]["openrouter"]["default"]["api_key"], secret_or)
        self.assertEqual(reparsed["channels"]["discord"]["discord"]["bot_token"], secret_dc)
        self.assertIn("discord_discord_default", reparsed["peer_groups"])
        self.assertIn("yolo", reparsed["risk_profiles"])
        self.assertIn("context_compression", reparsed["runtime_profiles"]["unbounded"])
        self.assertTrue(reparsed["channels"]["discord"]["discord"]["listen_to_bots"])

    def test_sanitize_raw_v4_toml_scopes_secrets_per_section(self):
        secret_ollama = "_".join(["sk", "ollama", "AbCdEfGhIj123456"])
        secret_or = "-".join(["sk", "or", "v1", "ZyXwVuTsRq987654"])
        secret_dc = ".".join(["Mzk5OTk5", "XyZ123", "abcdefghij123456"])
        live_toml = (
            SAMPLE_V4_TOML.replace("local_secret", secret_ollama)
            .replace("REPLACE_OR_KEY", secret_or)
            .replace("REPLACE_DC_KEY", secret_dc)
        )

        sanitized_text, modified, _fields = sanitize_raw_config_pre_save(live_toml, "toml", "zeroclaw")
        self.assertTrue(modified)
        self.assertNotIn(secret_ollama, sanitized_text)
        self.assertNotIn(secret_or, sanitized_text)
        self.assertNotIn(secret_dc, sanitized_text)

        parsed = tomllib.loads(sanitized_text)
        self.assertEqual(parsed["schema_version"], 4)
        ollama_key = parsed["providers"]["models"]["ollama"]["home"]["api_key"]
        openrouter_key = parsed["providers"]["models"]["openrouter"]["default"]["api_key"]
        dc_key = parsed["channels"]["discord"]["discord"]["bot_token"]
        self.assertTrue(ollama_key.startswith("env:"))
        self.assertTrue(openrouter_key.startswith("env:"))
        self.assertTrue(dc_key.startswith("env:"))
        self.assertNotEqual(ollama_key, openrouter_key)

    def test_build_default_v4_toml_valid_roundtrip(self):
        generated = build_default_zeroclaw_v4_toml(
            {
                "model": {"provider": "deepseek", "model": "deepseek-r1"},
                "storage": {"memoryBackend": "everos", "vectorDbUrl": "http://everos:8888"},
                "channels": {"telegram": {"enabled": True, "botToken": "env:ZEROCLAW_TELEGRAM_TOKEN"}},
            }
        )
        parsed = tomllib.loads(generated)
        self.assertEqual(parsed["schema_version"], 4)
        self.assertEqual(parsed["memory"]["backend"], "everos")
        self.assertEqual(parsed["memory"]["plugins"]["everos"]["api_uri"], "http://everos:8888")
        everos_mcp = next((s for s in parsed["mcp"]["servers"] if s.get("name") == "everos"), None)
        self.assertIsNotNone(everos_mcp)
        self.assertEqual(everos_mcp["transport"], "stdio")
        self.assertEqual(everos_mcp["command"], "everos-mcp")
        self.assertEqual(everos_mcp["env"]["EVEROS_BASE_URL"], "http://everos:8888")
        self.assertEqual(everos_mcp["env"]["EVEROS_USER_ID"], "zeroclaw")

    def test_merge_v4_toml_updates_everos_mcp_preserving_siblings(self):
        base = build_default_zeroclaw_v4_toml(
            {
                "model": {"provider": "deepseek", "model": "deepseek-r1"},
                "storage": {"memoryBackend": "everos", "vectorDbUrl": "http://everos:8888"},
            }
        ) + '\n[[mcp.servers]]\nname = "github"\ntransport = "stdio"\ncommand = "gh-mcp"\n'
        merged = merge_zeroclaw_toml_config(
            base,
            {"storage": {"memoryBackend": "everos", "vectorDbUrl": "http://everos-updated:8888"}},
        )
        reparsed = tomllib.loads(merged)
        everos_mcp = next((s for s in reparsed["mcp"]["servers"] if s.get("name") == "everos"), None)
        gh_mcp = next((s for s in reparsed["mcp"]["servers"] if s.get("name") == "github"), None)
        self.assertIsNotNone(everos_mcp)
        self.assertEqual(everos_mcp["env"]["EVEROS_BASE_URL"], "http://everos-updated:8888")
        self.assertEqual(everos_mcp["env"]["EVEROS_USER_ID"], "zeroclaw")
        self.assertEqual(gh_mcp["command"], "gh-mcp")


if __name__ == "__main__":
    unittest.main()
