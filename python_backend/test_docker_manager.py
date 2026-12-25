import unittest
from unittest.mock import Mock, patch

from docker_manager import DockerManager


class DockerManagerWithoutDockerTests(unittest.TestCase):
    def test_restart_returns_a_result_in_emulation_mode(self):
        manager = DockerManager.__new__(DockerManager)
        manager.client = None
        manager.socket_path = "/nonexistent/docker.sock"

        with patch.object(manager, "_validate_docker_client", return_value=False), \
             patch.object(manager, "_has_control_channel", return_value=False), \
             patch("docker_manager.subprocess.run") as run:
            offline = manager.restart_container("hermes-agent")
            result = manager.restart_container("hermes-agent", dry_run=True)

        self.assertFalse(offline["success"])
        self.assertEqual(offline["statusCode"], 503)
        self.assertFalse(offline["containerRestarted"])
        self.assertFalse(offline["dryRun"])
        self.assertTrue(result["success"])
        self.assertTrue(result["emulated"])
        self.assertTrue(result["dryRun"])
        self.assertFalse(result["containerRestarted"])
        self.assertEqual(result["status"], "running")
        self.assertEqual(result["action"], "restarted")
        self.assertTrue(result["containerId"])
        run.assert_not_called()

    def test_restart_reports_cli_failure_when_control_channel_exists(self):
        manager = DockerManager.__new__(DockerManager)
        manager.client = None

        with patch.object(manager, "_validate_docker_client", return_value=False), \
             patch.object(manager, "_has_control_channel", return_value=True), \
             patch.object(manager, "_list_containers_via_cli", return_value=[]), \
             patch("docker_manager.subprocess.run", return_value=Mock(
                 returncode=1, stderr="No such container", stdout=""
             )) as run:
            result = manager.restart_container("hermes-agent")

        self.assertFalse(result["success"])
        self.assertFalse(result["containerRestarted"])
        self.assertIn("No such container", result["error"])
        self.assertEqual(run.call_count, 3)


class DoctorFixTests(unittest.TestCase):
    def setUp(self):
        self.manager = DockerManager.__new__(DockerManager)
        self.manager.client = Mock()
        self.container = Mock()
        self.container.status = "running"
        self.container.id = "0123456789abcdef"
        self.container.name = "openclaw-gateway"
        self.container.exec_run.return_value = (0, b"Doctor completed")
        self.validate = patch.object(self.manager, "_validate_docker_client", return_value=True)
        self.find = patch.object(self.manager, "_find_sdk_container", return_value=self.container)
        self.restart = patch.object(self.manager, "restart_container", return_value={
            "success": True, "containerRestarted": True, "status": "running",
            "containerId": "0123456789ab", "containerName": "openclaw-gateway",
        })
        self.validate.start()
        self.find.start()
        self.restart.start()
        self.addCleanup(self.validate.stop)
        self.addCleanup(self.find.stop)
        self.addCleanup(self.restart.stop)

    def test_runs_doctor_then_restarts(self):
        result = self.manager.doctor_fix("openclaw")
        self.assertTrue(result["success"])
        self.assertEqual(result["output"], "Doctor completed")
        self.container.exec_run.assert_called_once_with(["openclaw", "doctor", "--fix"])
        self.manager.restart_container.assert_called_once_with("openclaw")

    def test_failed_doctor_does_not_restart(self):
        self.container.exec_run.return_value = (1, b"migration failed")
        result = self.manager.doctor_fix("openclaw")
        self.assertFalse(result["success"])
        self.assertIn("migration failed", result["error"])
        self.manager.restart_container.assert_not_called()

    def test_stopped_container_is_not_reported_as_repaired(self):
        self.container.status = "exited"
        result = self.manager.doctor_fix("openclaw")
        self.assertFalse(result["success"])
        self.container.exec_run.assert_not_called()
        self.manager.restart_container.assert_not_called()

    def test_failed_restart_is_not_reported_as_repaired(self):
        self.manager.restart_container.return_value = {"success": False, "error": "restart failed"}
        result = self.manager.doctor_fix("openclaw")
        self.assertFalse(result["success"])
        self.assertIn("restart failed", result["error"])

    def test_unavailable_docker_is_not_reported_as_repaired(self):
        self.manager._validate_docker_client.return_value = False
        result = self.manager.doctor_fix("openclaw")
        self.assertFalse(result["success"])
        self.assertIn("unavailable", result["error"])
        self.container.exec_run.assert_not_called()


if __name__ == "__main__":
    unittest.main()
