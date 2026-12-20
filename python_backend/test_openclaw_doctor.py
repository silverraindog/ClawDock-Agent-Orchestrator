import os
import tarfile
import tempfile
import unittest
from pathlib import Path
from unittest.mock import Mock, patch

import openclaw_doctor as doctor


class DoctorTests(unittest.TestCase):
    def setUp(self):
        doctor._pending = None
        self.addCleanup(setattr, doctor, "_pending", None)
        self.manager = Mock()
        self.manager._validate_docker_client.return_value = True
        self.live = Mock()
        self.live.id = "gateway-id"
        self.live.image.id = "image-id"
        self.live.attrs = {
            "State": {"Status": "running"},
            "Config": {"Env": [], "User": "1000:1000", "WorkingDir": "/app",
                       "Cmd": ["node", "openclaw.mjs", "gateway"]},
            "Mounts": [],
        }
        self.manager._find_sdk_container.return_value = self.live
        self.manager.client.containers.get.return_value = self.live

    def preview(self):
        with patch.object(doctor, "_filesystem_changes", return_value=[]), \
             patch.object(doctor, "_backup", return_value="/private/backup.tar.gz"), \
             patch.object(doctor, "_run", return_value="doctor report") as run:
            result = doctor.preview(self.manager, "/backups")
        self.live.stop.assert_called_once_with(timeout=10)
        self.assertEqual(run.call_args.args[2], ["doctor", "--json"])
        self.assertEqual(result["output"], "doctor report")
        return result

    def test_preview_requires_approval_and_resumes_review(self):
        result = self.preview()
        self.assertEqual(doctor.current(), result)
        with self.assertRaisesRegex(RuntimeError, "Approve"):
            doctor.apply(self.manager, result["token"], False)
        with self.assertRaisesRegex(RuntimeError, "already pending"):
            doctor.preview(self.manager, "/backups")
        self.live.start.assert_not_called()

    def test_fix_uses_one_off_and_starts_previously_running_gateway(self):
        result = self.preview()
        self.live.attrs["State"]["Status"] = "exited"
        with patch.object(doctor, "_run", return_value="fix output") as run:
            fixed = doctor.apply(self.manager, result["token"], True)
        self.assertEqual(run.call_args.args[2], ["doctor", "--fix", "--non-interactive"])
        self.assertEqual(fixed["output"], "fix output")
        self.live.start.assert_called_once()
        self.assertIsNone(doctor.current())

    def test_failed_fix_leaves_gateway_stopped_and_reports_backup(self):
        result = self.preview()
        self.live.attrs["State"]["Status"] = "exited"
        with patch.object(doctor, "_run", side_effect=RuntimeError("doctor failed")):
            with self.assertRaisesRegex(RuntimeError, "doctor failed.*",):
                doctor.apply(self.manager, result["token"], True)
        self.live.start.assert_not_called()
        self.assertIsNone(doctor.current())

    def test_cancel_restores_gateway_without_fix(self):
        result = self.preview()
        self.live.attrs["State"]["Status"] = "exited"
        doctor.cancel(self.manager, result["token"])
        self.live.start.assert_called_once()
        self.assertIsNone(doctor.current())

    def test_temporary_doctor_retries_and_removes_containers(self):
        first, second = Mock(), Mock()
        first.wait.return_value = {"StatusCode": 137}
        first.logs.return_value = b"killed"
        second.wait.return_value = {"StatusCode": 0}
        second.logs.return_value = b"done"
        self.manager.client.containers.create.side_effect = [first, second]
        self.assertEqual(doctor._run(self.manager, self.live, ["doctor", "--json"], []), "done")
        self.assertEqual(self.manager.client.containers.create.call_count, 2)
        first.remove.assert_called_once_with(force=True)
        second.remove.assert_called_once_with(force=True)

    def test_two_doctor_failures_show_both_outputs(self):
        attempts = [Mock(), Mock()]
        for i, temporary in enumerate(attempts):
            temporary.wait.return_value = {"StatusCode": 1}
            temporary.logs.return_value = f"failure {i + 1}".encode()
        self.manager.client.containers.create.side_effect = attempts
        with self.assertRaises(RuntimeError) as error:
            doctor._run(self.manager, self.live, ["doctor", "--fix"], [])
        self.assertIn("failure 1", str(error.exception))
        self.assertIn("failure 2", str(error.exception))
        for temporary in attempts:
            temporary.remove.assert_called_once_with(force=True)

    def test_backup_failure_prevents_doctor_and_leaves_gateway_stopped(self):
        with patch.object(doctor, "_filesystem_changes", return_value=[]), \
             patch.object(doctor, "_backup", side_effect=OSError("disk full")), \
             patch.object(doctor, "_run") as run:
            with self.assertRaisesRegex(RuntimeError, "disk full"):
                doctor.preview(self.manager, "/backups")
        run.assert_not_called()
        self.live.start.assert_not_called()

    def test_modified_application_blocks_doctor_before_stopping(self):
        with patch.object(doctor, "_filesystem_changes", return_value=[{"Path": "/app/openclaw.mjs"}]):
            with self.assertRaisesRegex(RuntimeError, "differs from its image"):
                doctor.preview(self.manager, "/backups")
        self.live.stop.assert_not_called()

    def test_backup_contains_state_and_config_and_is_private(self):
        with tempfile.TemporaryDirectory() as root:
            home = Path(root) / "home"
            home.mkdir()
            (home / "openclaw.json").write_text("{}")
            (home / "agent.sqlite").write_bytes(b"state")
            self.live.attrs["Config"]["Env"] = [
                f"OPENCLAW_STATE_DIR={home}", f"OPENCLAW_CONFIG_PATH={home / 'openclaw.json'}",
            ]
            self.live.attrs["Mounts"] = [{
                "Type": "bind", "Destination": str(home), "Source": str(home), "RW": True,
            }]
            with patch.object(doctor, "CONFIG_DIR", home), patch.object(doctor, "HOST_CONFIG_DIR", home):
                backup = doctor._backup(self.live, str(Path(root) / "backups"))
            self.assertEqual(os.stat(backup).st_mode & 0o777, 0o600)
            with tarfile.open(backup) as archive:
                self.assertEqual(archive.extractfile("openclaw/agent.sqlite").read(), b"state")
                self.assertEqual(archive.extractfile("openclaw/openclaw.json").read(), b"{}")


if __name__ == "__main__":
    unittest.main()
