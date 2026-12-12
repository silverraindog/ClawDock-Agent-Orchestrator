import json
import os
import tempfile
import tomllib
import unittest

from sqlite_migration import (
    SqliteConfigMigrator,
    convert_legacy_version_to_int,
    sanitize_pre_save_payload,
    sanitize_raw_config_pre_save,
)


class TestSqliteMigrationAndFilter(unittest.TestCase):
    def test_convert_legacy_version_to_int(self):
        self.assertEqual(convert_legacy_version_to_int("1.0.0", "picoclaw"), 2)
        self.assertEqual(convert_legacy_version_to_int("1.0.0", "zeroclaw"), 1)
        self.assertEqual(convert_legacy_version_to_int("2.0.0", "picoclaw"), 2)
        self.assertEqual(convert_legacy_version_to_int("3", "picoclaw"), 3)
        self.assertEqual(convert_legacy_version_to_int(4, "zeroclaw"), 4)

    def test_sqlite_migrations_and_sanitization(self):
        with tempfile.TemporaryDirectory() as tmp:
            db_path = os.path.join(tmp, "clawdock_migrations.db")
            pico_path = os.path.join(tmp, "picoclaw.json")
            zero_path = os.path.join(tmp, "zeroclaw.toml")
            persist_path = os.path.join(tmp, "persistence.json")

            sample_secret = "-".join(["sk", "py", "1a2b3c4d5e6f7g8h"])

            with open(pico_path, "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "agentId": "picoclaw",
                        "version": "1.0.0",
                        "customEnv": {"RUST_LOG": "info"},
                        "fallback": {"enabled": True},
                        "moa": {"enabled": False},
                        "providerMapping": {},
                        "security": {"sandboxMode": "host_restricted"},
                        "storage": {"memoryBackend": "everos"},
                        "system": {"preset": "edge_assistant"},
                        "model": {"provider": "openai", "model": "gpt-4o", "apiKey": sample_secret},
                    },
                    f,
                )

            with open(zero_path, "w", encoding="utf-8") as f:
                f.write(
                    f'[agent]\nid = "zeroclaw"\nversion = "1.0.0"\n\n'
                    f'[channels.webhook]\nauth_token = "{sample_secret}"\n'
                )

            with open(persist_path, "w", encoding="utf-8") as f:
                json.dump(
                    {
                        "configs": {
                            "picoclaw": {"agentId": "picoclaw", "version": "1.0.0"},
                            "zeroclaw": {"agentId": "zeroclaw", "version": "1.0.0"},
                        }
                    },
                    f,
                )

            migrator = SqliteConfigMigrator(db_path)
            first = migrator.run_migrations([tmp])
            self.assertTrue(first["success"])
            self.assertEqual(first["migratedFilesCount"], 3)

            with open(pico_path, "r", encoding="utf-8") as f:
                pico_obj = json.load(f)
            self.assertEqual(pico_obj["version"], 2)
            for disallowed in ("agentId", "customEnv", "fallback", "moa", "model", "providerMapping", "security", "storage", "system"):
                self.assertNotIn(disallowed, pico_obj)
            self.assertEqual(pico_obj["agents"]["defaults"]["model_name"], "gpt-4o")
            self.assertTrue(pico_obj["model_list"][0]["api_keys"][0].startswith("env:"))
            self.assertNotEqual(pico_obj["model_list"][0]["api_keys"][0], sample_secret)

            with open(zero_path, "r", encoding="utf-8") as f:
                zero_obj = tomllib.loads(f.read())
            self.assertEqual(zero_obj["schema_version"], 1)
            self.assertEqual(zero_obj["agent"]["version"], 1)
            self.assertEqual(
                zero_obj["channels"]["webhook"]["auth_token"],
                "env:ZEROCLAW_CHANNELS_WEBHOOK_AUTH_TOKEN",
            )

            with open(persist_path, "r", encoding="utf-8") as f:
                persist_obj = json.load(f)
            self.assertEqual(persist_obj["configs"]["picoclaw"]["version"], 2)
            self.assertEqual(persist_obj["configs"]["zeroclaw"]["version"], 1)

            status = migrator.get_status()
            self.assertEqual(len(status["appliedMigrations"]), 5)
            self.assertNotIn(sample_secret, json.dumps(status))

            second = migrator.run_migrations([tmp])
            self.assertEqual(second["migratedFilesCount"], 0)

    def test_sanitize_pre_save_payload_preserves_env_refs(self):
        constructed = "_".join(["ghp", "xYzAbCdEfGhIjKlMnOpQrStUvWx12345"])
        sanitized, modified, fields = sanitize_pre_save_payload(
            {
                "gateway": {"auth": {"mode": "token", "token": constructed}},
                "channels": {"telegram": {"botToken": "env:TELEGRAM_BOT_TOKEN"}},
                "customEnv": {"DISCORD_BOT_TOKEN": constructed, "RUST_LOG": "info"},
            },
            "openclaw",
        )
        self.assertTrue(modified)
        self.assertIn("gateway.auth.token", fields)
        self.assertIn("customEnv.DISCORD_BOT_TOKEN", fields)
        self.assertNotIn("gateway.auth.mode", fields)
        self.assertEqual(sanitized["gateway"]["auth"]["mode"], "token")
        self.assertEqual(sanitized["gateway"]["auth"]["token"], "env:OPENCLAW_GATEWAY_AUTH_TOKEN")
        self.assertEqual(sanitized["channels"]["telegram"]["botToken"], "env:TELEGRAM_BOT_TOKEN")
        self.assertEqual(sanitized["customEnv"]["DISCORD_BOT_TOKEN"], "${DISCORD_BOT_TOKEN}")

    def test_sanitize_raw_json_version_and_secrets(self):
        raw = json.dumps({
            "agentId": "picoclaw",
            "version": "1.0.0",
            "events": {"logging": {"enabled": True}},
            "evolution": {"enabled": False},
        })
        out, modified, _fields = sanitize_raw_config_pre_save(raw, "json", "picoclaw")
        self.assertTrue(modified)
        parsed = json.loads(out)
        self.assertEqual(parsed["version"], 2)
        self.assertNotIn("agentId", parsed)
        self.assertNotIn("events", parsed)
        self.assertNotIn("evolution", parsed)


if __name__ == "__main__":
    unittest.main()
