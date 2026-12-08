import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

from fastapi.testclient import TestClient

import env_files
import main

SAMPLE = "# DISCORD\n# DISCORD_BOT_TOKEN=\nNAME=value\nAPI_TOKEN=abc123\n\nexport MODE=fast\n"


class EnvFilesTests(unittest.TestCase):
    def setUp(self):
        self.dir = tempfile.TemporaryDirectory()
        self.addCleanup(self.dir.cleanup)
        self.path = Path(self.dir.name) / ".env.hermes"
        self.path.write_text(SAMPLE)
        self.client = TestClient(main.app, client=("127.0.0.1", 1234))
        for patcher in (
            patch.dict(os.environ, {"CLAWDOCK_HERMES_CLIENT_CIDRS": "127.0.0.0/8",
                                    "CLAWDOCK_COMPOSE_DIR": self.dir.name}),
        ):
            patcher.start()
            self.addCleanup(patcher.stop)

    def load(self, reveal=False):
        return self.client.get("/api/env-files/hermes-compose", params={"reveal": reveal}).json()

    def test_requires_allowlist_and_only_known_files(self):
        with patch.dict(os.environ, {"CLAWDOCK_HERMES_CLIENT_CIDRS": ""}):
            self.assertEqual(self.client.get("/api/env-files").status_code, 503)
        self.assertEqual(self.client.get("/api/env-files/..%2Fetc%2Fpasswd").status_code, 404)
        self.assertEqual(self.client.get("/api/env-files/unknown").status_code, 404)

    def test_masks_secrets_until_revealed(self):
        masked = {row["key"]: row for row in self.load()["lines"] if row["kind"] == "var"}
        self.assertEqual(masked["API_TOKEN"]["value"], env_files.MASK)
        self.assertEqual(masked["NAME"]["value"], "value")
        self.assertFalse(masked["DISCORD_BOT_TOKEN"]["enabled"])
        revealed = {row["key"]: row for row in self.load(True)["lines"] if row["kind"] == "var"}
        self.assertEqual(revealed["API_TOKEN"]["value"], "abc123")

    def test_edits_uncomments_adds_and_deletes_preserving_the_rest(self):
        snapshot = self.load()
        lines = {row["key"]: row["line"] for row in snapshot["lines"] if row["kind"] == "var"}
        response = self.client.post("/api/env-files/hermes-compose", json={
            "revision": snapshot["revision"],
            "edits": [{"line": lines["DISCORD_BOT_TOKEN"], "value": "new", "enabled": True},
                      {"line": lines["MODE"], "value": "slow"}],
            "deletes": [lines["NAME"]],
            "additions": [{"key": "ADDED", "value": "1"}],
        })
        self.assertEqual(response.status_code, 200)
        self.assertEqual(self.path.read_text(),
                         "# DISCORD\nDISCORD_BOT_TOKEN=new\nAPI_TOKEN=abc123\n\nexport MODE=slow\nADDED=1\n")

    def test_rejects_stale_revision_and_invalid_input(self):
        snapshot = self.load()
        self.path.write_text("OTHER=1\n")
        post = lambda body: self.client.post("/api/env-files/hermes-compose", json=body)
        self.assertEqual(post({"revision": snapshot["revision"], "additions": []}).status_code, 409)
        fresh = self.load()
        self.assertEqual(post({"revision": fresh["revision"], "additions": [{"key": "bad key", "value": ""}]}).status_code, 400)
        self.assertEqual(post({"revision": fresh["revision"], "additions": [{"key": "A", "value": "x\ny"}]}).status_code, 400)
        self.assertEqual(post({"revision": fresh["revision"], "deletes": [0, 99]}).status_code, 400)
        self.assertEqual(self.path.read_text(), "OTHER=1\n")

    def test_refuses_symlinks_and_creates_missing_files_privately(self):
        target = Path(self.dir.name) / "target"
        target.write_text("X=1\n")
        link = Path(self.dir.name) / ".env.openclaw"
        link.symlink_to(target)
        self.assertEqual(self.client.get("/api/env-files/openclaw-compose").status_code, 502)
        link.unlink()
        snapshot = self.client.get("/api/env-files/openclaw-compose").json()
        self.assertFalse(snapshot["exists"])
        self.client.post("/api/env-files/openclaw-compose", json={
            "revision": snapshot["revision"], "additions": [{"key": "A", "value": "1"}]})
        self.assertEqual(link.read_text(), "A=1\n")
        self.assertEqual(link.stat().st_mode & 0o777, 0o600)

    def test_recreate_requires_compose_flag(self):
        with patch.dict(os.environ, {"CLAWDOCK_ENABLE_COMPOSE_UPDATES": "false"}):
            self.assertEqual(self.client.post("/api/env-files/hermes-compose/recreate").status_code, 403)

    def test_upserts_and_extended_catalog(self):
        dot_env_dir = Path(self.dir.name) / "hermes-agent" / ".hermes"
        dot_env_dir.mkdir(parents=True)
        with patch.dict(os.environ, {"CLAWDOCK_HOME_ROOT": self.dir.name}):
            files = {row["id"] for row in self.client.get("/api/env-files").json()["files"]}
            self.assertIn("hermes-dot-env", files)
            self.assertIn("zeroclaw-mcp", files)
            snap = self.client.get("/api/env-files/hermes-dot-env").json()
            res = self.client.post("/api/env-files/hermes-dot-env", json={
                "revision": snap["revision"],
                "upserts": [
                    {"key": "DISCORD_BOT_TOKEN", "value": "tok_123", "enabled": True},
                    {"key": "DISCORD_REQUIRE_MENTION", "value": "true", "enabled": True},
                ],
            })
            self.assertEqual(res.status_code, 200)
            res2 = self.client.post("/api/env-files/hermes-dot-env", json={
                "revision": res.json()["revision"],
                "upserts": [{"key": "DISCORD_BOT_TOKEN", "value": "tok_456", "enabled": True}],
            })
            self.assertEqual(res2.status_code, 200)
            self.assertEqual((dot_env_dir / ".env").read_text(), "DISCORD_BOT_TOKEN=tok_456\nDISCORD_REQUIRE_MENTION=true\n")


if __name__ == "__main__":
    unittest.main()
