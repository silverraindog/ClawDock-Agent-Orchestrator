import importlib.util
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import AsyncMock, patch

from fastapi.testclient import TestClient

import hermes_config
import main


class HermesAccessTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app, client=("127.0.0.1", 1234))
        self.env = patch.dict(os.environ, {"CLAWDOCK_HERMES_CLIENT_CIDRS": "127.0.0.0/8"})
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_access_controls_and_no_store(self):
        with patch.dict(os.environ, {"CLAWDOCK_HERMES_CLIENT_CIDRS": ""}):
            self.assertEqual(self.client.get("/api/hermes/config").status_code, 503)
        with patch.dict(os.environ, {"CLAWDOCK_HERMES_CLIENT_CIDRS": "10.0.0.0/8"}):
            self.assertEqual(self.client.get("/api/hermes/config").status_code, 403)
            self.assertEqual(self.client.get("/api/hermes/config",
                                            headers={"X-Forwarded-For": "10.0.0.1"}).status_code, 403)
        self.assertEqual(self.client.get("/api/hermes/config",
                                        headers={"Origin": "https://other.example"}).status_code, 403)
        self.assertEqual(self.client.get("/api/hermes/config",
                                        headers={"Sec-Fetch-Site": "cross-site"}).status_code, 403)
        with patch.object(hermes_config, "run", return_value={"fields": {}}) as run:
            response = self.client.get("/api/hermes/config")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.headers["cache-control"], "no-store")
        self.assertEqual(run.call_args.args[1], {"operation": "load"})

    def test_rejects_unsupported_and_oversized_requests(self):
        self.assertEqual(self.client.post("/api/hermes/config", json={"operation": "exec"}).status_code, 400)
        self.assertEqual(self.client.post("/api/hermes/config", content=b"a" * (1024 * 1024 + 1)).status_code, 413)


class HermesDriverTests(unittest.TestCase):
    def setUp(self):
        self.home = tempfile.TemporaryDirectory()
        self.addCleanup(self.home.cleanup)
        self.path = Path(self.home.name) / "config.yaml"
        self.path.write_text("original")
        self.schema = {
            "database.mode": {"type": "string"},
            "services": {"type": "list"},
            "memory.provider": {"type": "select", "options": ["", "test"]},
            "auth.api_key": {"type": "string"},
        }
        self.config = {
            "database": {"mode": "wal"},
            "services": [{"name": "example", "api_key": "do-not-expose"}],
            "auth": {"api_key": "do-not-expose"},
        }
        self.update = AsyncMock()
        modules = {
            name: types.ModuleType(name)
            for name in (
                "hermes_cli", "hermes_cli.config", "hermes_cli.web_models",
                "hermes_cli.web_routers", "hermes_cli.web_routers.config_env",
                "hermes_cli.web_routers.memory_providers", "hermes_cli.web_server_config",
            )
        }
        modules["hermes_cli.config"].get_hermes_home = lambda: self.home.name
        modules["hermes_cli.web_models"].ConfigUpdate = lambda **kwargs: kwargs
        modules["hermes_cli.web_models"].MemoryProviderConfigUpdate = lambda **kwargs: kwargs
        modules["hermes_cli.web_routers.config_env"].get_config = AsyncMock(return_value=self.config)
        modules["hermes_cli.web_routers.config_env"].update_config = self.update
        modules["hermes_cli.web_routers.memory_providers"].get_memory_provider_config = AsyncMock(
            side_effect=lambda name: {"fields": [{"key": "api_key", "kind": "secret", "value": "do-not-expose"}]})
        modules["hermes_cli.web_routers.memory_providers"].update_memory_provider_config = AsyncMock()
        modules["hermes_cli.web_server_config"]._schema_with_dynamic_provider_options = lambda: self.schema
        spec = importlib.util.spec_from_file_location("hermes_test_driver", Path(__file__).with_name("hermes_config_driver.py"))
        self.driver = importlib.util.module_from_spec(spec)
        with patch.dict(sys.modules, modules):
            spec.loader.exec_module(self.driver)

    def test_secrets_are_not_exposed_or_overwritten(self):
        snapshot = self.driver.config_snapshot()
        self.assertNotIn("auth.api_key", snapshot["values"])
        self.assertNotIn("services", snapshot["values"])
        provider = self.driver.provider_config("test")
        self.assertEqual(provider["fields"][0]["value"], "")
        for path, value in (("auth.api_key", "replacement"), ("services", [])):
            with self.assertRaises(ValueError):
                self.driver.save_config({"revision": snapshot["revision"], "changes": {path: value}})

    def test_saves_only_valid_changes_and_rejects_stale_revision(self):
        snapshot = self.driver.config_snapshot()
        self.driver.save_config({"revision": snapshot["revision"], "changes": {"database.mode": "delete"}})
        self.update.assert_awaited_once_with({"config": {"database": {"mode": "delete"}}})
        self.path.write_text("modified")
        with self.assertRaisesRegex(ValueError, "changed"):
            self.driver.save_config({"revision": snapshot["revision"], "changes": {"database.mode": "wal"}})

    def test_provider_rejects_stale_or_unknown_settings(self):
        snapshot = self.driver.config_snapshot()
        provider = self.driver.provider_config("test")
        payload = {"name": "test", "revision": snapshot["revision"],
                   "providerRevision": provider["revision"], "values": {"unexpected": "value"}}
        with self.assertRaisesRegex(ValueError, "unsupported"):
            self.driver.save_provider(payload)
        payload["values"] = {"api_key": "new-value"}
        payload["providerRevision"] = "stale"
        with self.assertRaisesRegex(ValueError, "changed"):
            self.driver.save_provider(payload)


if __name__ == "__main__":
    unittest.main()
