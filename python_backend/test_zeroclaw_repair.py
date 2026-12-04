import os
import io
import json
import stat
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import zeroclaw_repair as repair


class ZeroClawRepairTests(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.TemporaryDirectory()
        self.addCleanup(self.directory.cleanup)
        self.root = Path(self.directory.name)
        self.path = self.root / "config.toml"
        self.original = b'schema_version = 3\n[providers.models.openrouter.default]\nmodel = "old"\n'
        self.candidate = b'schema_version = 4\n[providers.models.openrouter.default]\nmodel = "new"\n'
        self.path.write_bytes(self.original)
        self.config_dir = patch.object(repair, "CONFIG_DIR", self.root)
        self.config_dir.start()
        self.addCleanup(self.config_dir.stop)
        repair._previews.clear()
        self.addCleanup(repair._previews.clear)

    def preview(self):
        with patch.object(repair, "_run_isolated", return_value=self.candidate):
            return repair.preview(None, self.original.decode())

    def test_unversioned_diagnostic_cannot_be_applied(self):
        with patch.object(repair, "_run_isolated", return_value=self.candidate):
            result = repair.preview(None, '[providers.models.openrouter.default]\nmodel = "test"\n')
        self.assertIsNone(result["token"])
        self.assertIn("no schema_version", result["warning"])
        self.assertEqual(self.path.read_bytes(), self.original)

    def test_rejects_invalid_schema_version(self):
        for value in ('schema_version = true\n', 'schema_version = "3"\n'):
            with self.subTest(value=value), self.assertRaises(repair.RepairError):
                repair.preview(None, value)
        self.assertEqual(self.path.read_bytes(), self.original)

    def test_invalid_toml_and_migration_failure_leave_live_file_unchanged(self):
        with self.assertRaises(repair.RepairError):
            repair.preview(None, 'schema_version = 3\n[broken\n')
        with patch.object(repair, "_run_isolated", side_effect=repair.RepairError("parse error")):
            with self.assertRaisesRegex(repair.RepairError, "parse error"):
                repair.preview(None, self.original.decode())
        self.assertEqual(self.path.read_bytes(), self.original)
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_preview_and_apply_create_private_exact_backup(self):
        result = self.preview()
        self.assertIn('-model = "old"', result["diff"])
        self.assertIn('+model = "new"', result["diff"])
        self.assertEqual(self.path.read_bytes(), self.original)
        applied = repair.apply(result["token"])
        backup = Path(applied["backup"])
        self.assertEqual(backup.read_bytes(), self.original)
        self.assertEqual(stat.S_IMODE(backup.stat().st_mode), 0o600)
        self.assertEqual(self.path.read_bytes(), self.candidate)
        with self.assertRaisesRegex(repair.RepairError, "already used"):
            repair.apply(result["token"])

    def test_stale_preview_does_not_replace_or_backup(self):
        result = self.preview()
        self.path.write_bytes(b"new external content")
        with self.assertRaisesRegex(repair.RepairError, "changed since preview"):
            repair.apply(result["token"])
        self.assertEqual(self.path.read_bytes(), b"new external content")
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_change_during_apply_preserves_external_edit_and_backup(self):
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
        backups = list(self.root.glob("config.toml.clawdock-*.backup"))
        self.assertEqual(len(backups), 1)
        self.assertEqual(backups[0].read_bytes(), self.original)

    def test_missing_and_symlinked_sources_are_not_silently_substituted(self):
        with self.assertRaises(repair.RepairError):
            repair.read_source("../config.toml")
        with self.assertRaises(repair.RepairError):
            repair.read_source("config.toml.missing")
        os.symlink(self.path, self.root / "config.toml.link")
        with self.assertRaises(repair.RepairError):
            repair.read_source("config.toml.link")

    def test_form_save_preserves_other_profiles_comments_and_creates_backup(self):
        original = b'''schema_version = 4
# Keep this comment
[agents.worker]
model_provider = "ollama.home"
channels = ["discord.main"]
[providers.models.ollama.home]
model = "old"
api_key = "secret"
[providers.models.openrouter.other]
model = "untouched"
[channels.discord.main]
enabled = true
guild_ids = ["123"]
'''
        self.path.write_bytes(original)
        form = repair.form()
        def validate(_manager, content, require_current=False):
            self.assertTrue(require_current)
            return content
        with patch.object(repair, "_run_isolated", side_effect=validate) as isolated:
            result = repair.save_form(None, form["revision"], {
                "model.model": "new",
                "channel.discord.main.guild_ids": ["456", "789"],
            })
        self.assertEqual(isolated.call_count, 2)
        saved = self.path.read_text()
        self.assertIn('# Keep this comment', saved)
        parsed = repair.tomllib.loads(saved)
        self.assertEqual(parsed["providers"]["models"]["ollama"]["home"]["model"], "new")
        self.assertEqual(parsed["providers"]["models"]["ollama"]["home"]["api_key"], "secret")
        self.assertEqual(parsed["providers"]["models"]["openrouter"]["other"]["model"], "untouched")
        self.assertEqual(parsed["channels"]["discord"]["main"]["guild_ids"], ["456", "789"])
        self.assertEqual(Path(result["backup"]).read_bytes(), original)
        self.assertEqual(stat.S_IMODE(Path(result["backup"]).stat().st_mode), 0o600)

    def test_form_rejects_ambiguous_stale_and_unsupported_edits(self):
        content = b'''schema_version = 4
[agents.worker]
model_provider = "ollama.home"
[providers.models.ollama.home]
model = "old"
'''
        self.path.write_bytes(content)
        form = repair.form()
        with self.assertRaisesRegex(repair.RepairError, "Unsupported"):
            repair.save_form(None, form["revision"], {"model.api_key": "new"})
        self.path.write_bytes(content + b'\n# external edit\n')
        with self.assertRaisesRegex(repair.RepairError, "changed"):
            repair.save_form(None, form["revision"], {"model.model": "new"})
        self.path.write_bytes(content + b'\n[agents.other]\nmodel_provider = "ollama.home"\n')
        with self.assertRaisesRegex(repair.RepairError, "exactly one agent"):
            repair.form()

    def test_form_save_requires_current_schema_before_applying(self):
        content = b'''schema_version = 3
[agents.worker]
model_provider = "ollama.home"
[providers.models.ollama.home]
model = "old"
'''
        self.path.write_bytes(content)
        form = repair.form()
        with patch.object(repair, "_run_isolated", side_effect=repair.RepairError("needs migration", 409)):
            with self.assertRaisesRegex(repair.RepairError, "needs migration"):
                repair.save_form(None, form["revision"], {"model.model": "new"})
        self.assertEqual(self.path.read_bytes(), content)
        self.assertEqual(list(self.root.iterdir()), [self.path])

    def test_form_can_switch_to_existing_profile_without_rewriting_other_profile(self):
        content = b'''schema_version = 4
[agents.worker]
model_provider = "ollama.home"
[providers.models.ollama.home]
model = "local"
[providers.models.openrouter.default]
model = "remote"
'''
        self.path.write_bytes(content)
        form = repair.form()
        self.assertEqual(set(form["profiles"]), {"ollama.home", "openrouter.default"})
        with patch.object(repair, "_run_isolated", side_effect=lambda _manager, data, **_: data):
            repair.save_form(None, form["revision"], {"model.model": "remote-new"}, "openrouter.default")
        parsed = repair.tomllib.loads(self.path.read_text())
        self.assertEqual(parsed["agents"]["worker"]["model_provider"], "openrouter.default")
        self.assertEqual(parsed["providers"]["models"]["ollama"]["home"]["model"], "local")
        self.assertEqual(parsed["providers"]["models"]["openrouter"]["default"]["model"], "remote-new")

    def test_isolated_migration_requires_strict_second_validation(self):
        archive_data = io.BytesIO()
        with tarfile.open(fileobj=archive_data, mode="w") as archive:
            data = b"synthetic executable"
            info = tarfile.TarInfo("zeroclaw")
            info.size = len(data)
            archive.addfile(info, io.BytesIO(data))

        def archive():
            return iter([archive_data.getvalue()]), {"size": len(data)}

        live = Mock()
        live.status = "running"
        live.attrs = {"Mounts": [{"Destination": "/home/zeroclaw", "Source": str(self.root)}]}
        live.image.id = "image-id"
        live.exec_run.return_value = (0, b"zeroclaw test\n")
        live.get_archive.side_effect = lambda _: archive()

        def container(output):
            instance = Mock()
            instance.get_archive.side_effect = lambda _: archive()
            instance.wait.return_value = {"StatusCode": 0}
            instance.logs.return_value = output
            return instance

        created = [
            container(b"zeroclaw test\n"),
            container(json.dumps({"migrated": True}).encode()),
            container(json.dumps({"migrated": False, "valid": False, "error": "malformed provider"}).encode()),
        ]
        manager = Mock()
        manager._validate_docker_client.return_value = True
        manager._find_sdk_container.return_value = live
        manager.client.containers.create.side_effect = created
        with patch.object(repair, "HOST_CONFIG_DIR", self.root):
            with self.assertRaisesRegex(repair.RepairError, "malformed provider"):
                repair._run_isolated(manager, self.original)
        self.assertTrue(all(item.remove.called for item in created))
        self.assertEqual(list(self.root.iterdir()), [self.path])
        created = [
            container(b"zeroclaw test\n"),
            container(json.dumps({"migrated": True, "schema_version": 4}).encode()),
        ]
        manager.client.containers.create.side_effect = created
        with patch.object(repair, "HOST_CONFIG_DIR", self.root):
            with self.assertRaisesRegex(repair.RepairError, "migration or repair"):
                repair._run_isolated(manager, self.original, require_current=True)
        self.assertTrue(all(item.remove.called for item in created))
        self.assertEqual(self.path.read_bytes(), self.original)


if __name__ == "__main__":
    unittest.main()
