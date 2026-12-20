import json
import os
import stat
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

from requests.exceptions import ReadTimeout

import openclaw_repair as repair


class OpenClawRepairTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.path = self.root / "openclaw.json"
        self.original = json.dumps({
            "agents": {"defaults": {"tools": {"profile": "coding"}}},
            "tools": {"web": {"search": {"enabled": True}}},
        }, indent=2).encode()
        self.path.write_bytes(self.original)
        self.config_dir = patch.object(repair, "CONFIG_DIR", self.root)
        self.config_dir.start()
        self.addCleanup(self.config_dir.stop)
        self.addCleanup(self.clear_previews)

    def clear_previews(self):
        for saved in repair._previews.values():
            saved["timer"].cancel()
        repair._previews.clear()

    def preview(self):
        with patch.object(repair, "_validate_isolated") as validate:
            result = repair.preview(None, self.original.decode())
        candidate = json.loads(validate.call_args.args[1])
        self.assertNotIn("tools", candidate["agents"]["defaults"])
        self.assertEqual(candidate["tools"]["profile"], "coding")
        self.assertTrue(candidate["tools"]["web"]["search"]["enabled"])
        return result

    def test_preview_apply_and_private_backup(self):
        result = self.preview()
        self.assertIn('"profile": "coding"', result["diff"])
        self.assertEqual(self.path.read_bytes(), self.original)
        applied = repair.apply(result["token"])
        backup = Path(applied["backup"])
        self.assertEqual(backup.read_bytes(), self.original)
        self.assertEqual(stat.S_IMODE(backup.stat().st_mode), 0o600)
        self.assertEqual(json.loads(self.path.read_bytes())["tools"]["profile"], "coding")
        with self.assertRaisesRegex(repair.RepairError, "already used"):
            repair.apply(result["token"])

    def test_conflicts_and_validation_failures_do_not_modify_live_file(self):
        conflicting = json.loads(self.original)
        conflicting["tools"]["profile"] = "minimal"
        with self.assertRaisesRegex(repair.RepairError, "Conflicting tools settings"):
            repair.preview(None, json.dumps(conflicting))
        with patch.object(repair, "_validate_isolated", side_effect=repair.RepairError("invalid channels", 422)):
            with self.assertRaisesRegex(repair.RepairError, "invalid channels"):
                repair.preview(None, self.original.decode())
        self.assertEqual(self.path.read_bytes(), self.original)
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_channel_migration_preserves_credentials_and_discord_allowlist(self):
        source = {
            "agents": {"defaults": {"tools": {"profile": "coding"}}},
            "channels": {
                "telegram": {"enabled": False, "allowedUsers": "123, 456", "mode": "polling"},
                "discord": {"enabled": True, "botToken": "token", "clientId": "123",
                            "guildIds": "111,222"},
                "slack": {"enabled": False, "socketMode": True},
                "whatsapp": {"enabled": False, "sessionId": ""},
                "matrix": {"enabled": False, "roomIds": ""},
            },
        }
        self.path.write_text(json.dumps(source))
        with patch.object(repair, "_validate_isolated") as validate:
            result = repair.preview(None, json.dumps(source))
        candidate = json.loads(validate.call_args.args[1])
        channels = candidate["channels"]
        self.assertEqual(channels["telegram"]["allowFrom"], ["123", "456"])
        self.assertNotIn("allowedUsers", channels["telegram"])
        self.assertNotIn("mode", channels["telegram"])
        self.assertEqual(channels["discord"], {
            "enabled": True, "token": "token", "applicationId": "123",
            "groupPolicy": "allowlist", "guilds": {"111": {}, "222": {}},
        })
        self.assertEqual(channels["slack"]["mode"], "socket")
        self.assertNotIn("sessionId", channels["whatsapp"])
        self.assertNotIn("roomIds", channels["matrix"])
        self.assertEqual(candidate["tools"]["profile"], "coding")
        self.assertTrue(result["changed"])
        self.assertIn("all channels", result["warning"])
        self.assertEqual(json.loads(self.path.read_text()), source)
        applied = repair.apply(result["token"])
        self.assertEqual(json.loads(Path(applied["backup"]).read_text()), source)
        self.assertEqual(json.loads(self.path.read_text()), candidate)

    def test_ambiguous_channel_settings_require_manual_review(self):
        cases = [
            {"telegram": {"allowedUsers": "123", "allowFrom": ["*"]}},
            {"telegram": {"allowedUsers": "@name"}},
            {"telegram": {"mode": "polling", "webhookUrl": "https://example.test"}},
            {"discord": {"botToken": "one", "token": "other"}},
            {"discord": {"guildIds": "123", "groupPolicy": "open"}},
            {"discord": {"guildIds": "123", "guilds": {"456": {}}}},
            {"discord": {"guildIds": "123", "guilds": None}},
            {"discord": {"guildIds": "not-an-id"}},
            {"slack": {"socketMode": True, "mode": "http"}},
            {"matrix": {"roomIds": "!room:example.test"}},
            {"whatsapp": {"sessionId": "session"}},
        ]
        for channels in cases:
            with self.subTest(channels=list(channels)):
                with patch.object(repair, "_validate_isolated") as validate:
                    with self.assertRaisesRegex(repair.RepairError, "manual review"):
                        repair.preview(None, json.dumps({"channels": channels}))
                    validate.assert_not_called()
                self.assertEqual(self.path.read_bytes(), self.original)

    def test_no_migration_preserves_original_format(self):
        text = '{"channels":{"discord":{"enabled":false}}}'
        self.assertEqual(repair._candidate(text), (text.encode(), []))

    def test_existing_matching_guild_restrictions_are_preserved(self):
        source = {"channels": {"discord": {
            "guildIds": "123", "groupPolicy": "allowlist",
            "guilds": {"123": {"channels": {"456": {"enabled": True}}}},
            "token": "token", "botToken": "token",
        }}}
        candidate, _ = repair._candidate(json.dumps(source))
        discord = json.loads(candidate)["channels"]["discord"]
        self.assertEqual(discord["guilds"], source["channels"]["discord"]["guilds"])
        self.assertEqual(discord["token"], "token")
        self.assertNotIn("botToken", discord)

    def test_stale_preview_is_rejected(self):
        result = self.preview()
        self.path.write_text('{"external":true}')
        with self.assertRaisesRegex(repair.RepairError, "changed since preview"):
            repair.apply(result["token"])
        self.assertEqual(self.path.read_text(), '{"external":true}')
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_external_change_during_apply_preserves_backup(self):
        result = self.preview()
        read_file = repair._read_file
        reads = 0

        def concurrent_read(path):
            nonlocal reads
            reads += 1
            if reads == 2:
                self.path.write_bytes(b"concurrent edit")
            return read_file(path)

        with patch.object(repair, "_read_file", side_effect=concurrent_read):
            with self.assertRaisesRegex(repair.RepairError, "changed during apply"):
                repair.apply(result["token"])
        self.assertEqual(self.path.read_bytes(), b"concurrent edit")
        backups = list(self.root.glob("openclaw.json.clawdock-*.backup"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_bytes(), self.original)

    def test_rejects_missing_and_symlinked_sources(self):
        self.assertRaises(repair.RepairError, repair.read_source, "../openclaw.json")
        os.symlink(self.path, self.root / "openclaw.json.link")
        self.assertRaises(repair.RepairError, repair.read_source, "openclaw.json.link")

    def test_validation_uses_image_even_when_container_is_stopped(self):
        live = Mock()
        live.status = "exited"
        live.id = "live-id"
        live.image.id = "image-id"
        live.attrs = {
            "Mounts": [{"Destination": str(self.root), "Source": str(self.root)}],
            "Config": {"WorkingDir": "/app", "Cmd": ["node", "openclaw.mjs", "gateway"],
                       "Env": [f"OPENCLAW_CONFIG_PATH={self.path}"]},
        }
        container = Mock()
        container.wait.return_value = {"StatusCode": 0}
        container.logs.return_value = b'{"valid":true}'
        manager = Mock()
        manager._validate_docker_client.return_value = True
        manager._find_sdk_container.return_value = live
        manager.client.api._result.return_value = []
        manager.client.containers.create.return_value = container
        with patch.object(repair, "HOST_CONFIG_DIR", self.root):
            repair._validate_isolated(manager, b"{}")
        manager.client.api._url.assert_called_once_with("/containers/{0}/changes", live.id)
        manager.client.api._get.assert_called_once_with(
            manager.client.api._url.return_value, timeout=300
        )
        kwargs = manager.client.containers.create.call_args.kwargs
        self.assertEqual(kwargs["image"], "image-id")
        self.assertTrue(kwargs["network_disabled"])
        self.assertTrue(kwargs["read_only"])
        self.assertEqual(next(iter(kwargs["volumes"].values()))["mode"], "ro")
        container.remove.assert_called_once_with(force=True)
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_validation_failure_cleans_up_container_and_stage(self):
        live = Mock()
        live.id = "live-id"
        live.image.id = "image-id"
        live.attrs = {
            "Mounts": [{"Destination": str(self.root), "Source": str(self.root)}],
            "Config": {"WorkingDir": "/app", "Cmd": ["node", "openclaw.mjs", "gateway"],
                       "Env": [f"OPENCLAW_CONFIG_PATH={self.path}"]},
        }
        container = Mock()
        container.wait.return_value = {"StatusCode": 1}
        container.logs.return_value = b'{"valid":false,"issues":[{"path":"channels"}]}'
        manager = Mock()
        manager._validate_docker_client.return_value = True
        manager._find_sdk_container.return_value = live
        manager.client.api._result.return_value = []
        manager.client.containers.create.return_value = container
        with patch.object(repair, "HOST_CONFIG_DIR", self.root):
            with self.assertRaisesRegex(repair.RepairError, "channels"):
                repair._validate_isolated(manager, b"{}")
        container.remove.assert_called_once_with(force=True)
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_slow_diff_timeout_fails_closed_before_container_creation(self):
        live = Mock()
        live.id = "live-id"
        live.attrs = {
            "Mounts": [{"Destination": str(self.root), "Source": str(self.root)}],
            "Config": {"WorkingDir": "/app", "Cmd": ["node", "openclaw.mjs", "gateway"],
                       "Env": [f"OPENCLAW_CONFIG_PATH={self.path}"]},
        }
        manager = Mock()
        manager._validate_docker_client.return_value = True
        manager._find_sdk_container.return_value = live
        manager.client.api._get.side_effect = ReadTimeout("timed out")
        with patch.object(repair, "HOST_CONFIG_DIR", self.root):
            with self.assertRaisesRegex(repair.RepairError, "filesystem.*timed out") as caught:
                repair._validate_isolated(manager, b"{}")
        self.assertEqual(caught.exception.status, 504)
        manager.client.containers.create.assert_not_called()
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_application_changes_fail_closed_before_container_creation(self):
        live = Mock()
        live.id = "live-id"
        live.attrs = {
            "Mounts": [{"Destination": str(self.root), "Source": str(self.root)}],
            "Config": {"WorkingDir": "/app", "Cmd": ["node", "openclaw.mjs", "gateway"],
                       "Env": [f"OPENCLAW_CONFIG_PATH={self.path}"]},
        }
        manager = Mock()
        manager._validate_docker_client.return_value = True
        manager._find_sdk_container.return_value = live
        manager.client.api._result.return_value = [{"Path": "/app/openclaw.mjs", "Kind": 0}]
        with patch.object(repair, "HOST_CONFIG_DIR", self.root):
            with self.assertRaisesRegex(repair.RepairError, "differs from its image"):
                repair._validate_isolated(manager, b"{}")
        manager.client.containers.create.assert_not_called()


if __name__ == "__main__":
    unittest.main()
