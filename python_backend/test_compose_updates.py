import json
import os
import subprocess
import unittest
from unittest.mock import Mock, patch

from compose_updates import HERMES_IMAGE, OPENCLAW_IMAGE, UpdateError, update_hermes, update_openclaw


class ComposeUpdateTests(unittest.TestCase):
    def setUp(self):
        self.environment = patch.dict(os.environ, {
            "CLAWDOCK_COMPOSE_DIR": "/host/project",
            "CLAWDOCK_COMPOSE_PROJECT": "clawdock",
            "CLAWDOCK_ENABLE_COMPOSE_UPDATES": "true",
        })
        self.environment.start()
        self.addCleanup(self.environment.stop)
        self.file = patch("compose_updates.os.path.isfile", return_value=True)
        self.file.start()
        self.addCleanup(self.file.stop)
        self.client = Mock()
        self.container = Mock()
        self.container.status = "running"
        self.container.id = "0123456789abcdef"
        self.container.image.id = "sha256:updated"
        self.container.attrs = {"Config": {"Labels": {
            "com.docker.compose.project": "clawdock",
            "com.docker.compose.service": "hermes",
            "com.docker.compose.project.working_dir": "/host/project",
        }}}
        self.client.containers.get.return_value = self.container
        self.client.images.get.return_value.id = "sha256:updated"
        self.config = json.dumps({"services": {"hermes": {
            "image": HERMES_IMAGE, "container_name": "hermes-agent",
        }}}).encode()

    @patch("compose_updates.shutil.which", return_value="/usr/bin/docker-compose")
    @patch("compose_updates.subprocess.run")
    def test_pulls_recreates_tags_latest_and_runs_compose_up(self, run, _which):
        run.return_value.stdout = self.config
        result = update_hermes(self.client)
        self.assertEqual(result["containerId"], "0123456789ab")
        self.assertEqual(result["latestTag"], HERMES_IMAGE)
        self.assertTrue(result["composeUp"])
        self.assertEqual([call.args[0][-2:] for call in run.call_args_list], [
            ["json", "hermes"],
            ["pull", "hermes"],
            ["--force-recreate", "hermes"],
            ["sha256:updated", HERMES_IMAGE],
            ["up", "-d"],
        ])
        self.assertEqual(run.call_args_list[3].args[0], ["docker", "tag", "sha256:updated", HERMES_IMAGE])
        self.assertEqual(
            run.call_args_list[4].args[0],
            ["docker-compose", "-p", "clawdock", "-f", "/host/project/docker-compose.yml", "up", "-d"],
        )
        self.client.images.get.assert_called_once_with(HERMES_IMAGE)
        self.container.reload.assert_called_once()

    @patch("compose_updates.shutil.which", return_value=None)
    @patch("compose_updates.subprocess.run")
    def test_falls_back_to_docker_compose_plugin_when_binary_missing(self, run, _which):
        run.return_value.stdout = self.config
        result = update_hermes(self.client)
        self.assertEqual(result["latestTag"], HERMES_IMAGE)
        self.assertEqual(run.call_args_list[3].args[0], ["docker", "tag", "sha256:updated", HERMES_IMAGE])
        self.assertEqual(
            run.call_args_list[4].args[0],
            [
                "docker", "compose", "--project-name", "clawdock",
                "--project-directory", "/host/project", "-f", "/host/project/docker-compose.yml",
                "up", "-d",
            ],
        )

    @patch("compose_updates.shutil.which", return_value="/usr/bin/docker-compose")
    @patch("compose_updates.subprocess.run")
    def test_accepts_short_hermes_image_and_tags_latest(self, run, _which):
        short_image = "nousresearch/hermes-agent:latest"
        run.return_value.stdout = json.dumps({"services": {"hermes": {
            "image": short_image, "container_name": "hermes-agent",
        }}}).encode()
        result = update_hermes(self.client)
        self.assertEqual(result["latestTag"], short_image)
        self.assertEqual(run.call_args_list[3].args[0], ["docker", "tag", "sha256:updated", short_image])

    @patch("compose_updates.subprocess.run")
    def test_rejects_another_compose_project_before_pulling(self, run):
        self.container.attrs["Config"]["Labels"]["com.docker.compose.project"] = "hermes"
        with self.assertRaisesRegex(UpdateError, "migration"):
            update_hermes(self.client)
        run.assert_not_called()

    @patch("compose_updates.subprocess.run")
    def test_rejects_unexpected_image_before_pulling(self, run):
        run.return_value.stdout = b'{"services":{"hermes":{"image":"wrong","container_name":"hermes-agent"}}}'
        with self.assertRaisesRegex(UpdateError, "expected official"):
            update_hermes(self.client)
        self.assertEqual(run.call_count, 1)

    @patch("compose_updates.subprocess.run")
    def test_rejects_non_root_hermes_before_pull(self, run):
        run.return_value.stdout = json.dumps({"services": {"hermes": {
            "image": HERMES_IMAGE, "container_name": "hermes-agent", "user": "1000:1000",
        }}}).encode()
        with self.assertRaisesRegex(UpdateError, "must start as root"):
            update_hermes(self.client)
        self.assertEqual(run.call_count, 1)

    @patch("compose_updates.subprocess.run")
    def test_pull_failure_never_recreates(self, run):
        run.side_effect = [Mock(stdout=self.config), subprocess.CalledProcessError(1, ["docker"])]
        with self.assertRaisesRegex(UpdateError, "pull failed"):
            update_hermes(self.client)
        self.assertEqual(run.call_count, 2)

    @patch("compose_updates.subprocess.run")
    def test_recreate_failure_is_not_reported_as_success(self, run):
        run.side_effect = [Mock(stdout=self.config), Mock(), subprocess.CalledProcessError(1, ["docker"])]
        with self.assertRaisesRegex(UpdateError, "up failed"):
            update_hermes(self.client)
        self.client.images.get.assert_not_called()

    @patch("compose_updates.subprocess.run")
    def test_missing_compose_configuration_does_not_pull(self, run):
        run.return_value.stdout = b"{}"
        with self.assertRaisesRegex(UpdateError, "validate"):
            update_hermes(self.client)
        self.assertEqual(run.call_count, 1)

    @patch("compose_updates.subprocess.run")
    def test_does_not_report_success_for_wrong_running_image(self, run):
        run.return_value.stdout = self.config
        self.container.image.id = "sha256:old"
        with self.assertRaisesRegex(UpdateError, "could not be verified"):
            update_hermes(self.client)
        self.assertEqual(run.call_count, 3)

    @patch("compose_updates.shutil.which", return_value="/usr/bin/docker-compose")
    @patch("compose_updates.subprocess.run")
    def test_docker_tag_failure_does_not_run_compose_up(self, run, _which):
        run.side_effect = [
            Mock(stdout=self.config),
            Mock(),
            Mock(),
            subprocess.CalledProcessError(1, ["docker", "tag"]),
        ]
        with self.assertRaisesRegex(UpdateError, "tag latest failed"):
            update_hermes(self.client)
        self.assertEqual(run.call_count, 4)

    @patch("compose_updates.shutil.which", return_value="/usr/bin/docker-compose")
    @patch("compose_updates.subprocess.run")
    def test_final_compose_up_failure_is_not_reported_as_success(self, run, _which):
        run.side_effect = [
            Mock(stdout=self.config),
            Mock(),
            Mock(),
            Mock(),
            subprocess.CalledProcessError(1, ["docker-compose", "up", "-d"]),
        ]
        with self.assertRaisesRegex(UpdateError, "compose up -d failed"):
            update_hermes(self.client)
        self.assertEqual(run.call_count, 5)

    def test_unavailable_docker_is_an_error(self):
        with self.assertRaisesRegex(UpdateError, "unavailable"):
            update_hermes(None)

    def test_updates_require_explicit_opt_in(self):
        with patch.dict(os.environ, {"CLAWDOCK_ENABLE_COMPOSE_UPDATES": "false"}):
            with self.assertRaisesRegex(UpdateError, "disabled"):
                update_hermes(self.client)
        self.client.containers.get.assert_not_called()


class OpenClawComposeUpdateTests(unittest.TestCase):
    def setUp(self):
        ComposeUpdateTests.setUp(self)
        self.container.attrs["Config"]["Labels"]["com.docker.compose.service"] = "openclaw"
        self.config = json.dumps({"services": {"openclaw": {
            "image": OPENCLAW_IMAGE, "container_name": "openclaw-gateway",
        }}}).encode()

    @patch("compose_updates.subprocess.run")
    def test_stopped_openclaw_is_pulled_and_started_without_other_services(self, run):
        before = Mock()
        before.status = "exited"
        before.attrs = self.container.attrs
        self.client.containers.get.side_effect = [before, self.container]
        run.return_value.stdout = self.config
        result = update_openclaw(self.client)
        self.assertEqual(result["containerId"], "0123456789ab")
        self.assertEqual(result["image"], OPENCLAW_IMAGE)
        self.assertEqual([call.args[0][-2:] for call in run.call_args_list], [
            ["json", "openclaw"], ["pull", "openclaw"], ["--no-deps", "openclaw"],
        ])
        self.assertIn("--force-recreate", run.call_args_list[2].args[0])

    @patch("compose_updates.subprocess.run")
    def test_openclaw_rejects_wrong_image_before_pull(self, run):
        run.return_value.stdout = json.dumps({"services": {"openclaw": {
            "image": "example/other:latest", "container_name": "openclaw-gateway",
        }}}).encode()
        with self.assertRaisesRegex(UpdateError, "expected official"):
            update_openclaw(self.client)
        self.assertEqual(run.call_count, 1)

    @patch("compose_updates.subprocess.run")
    def test_openclaw_rejects_custom_build(self, run):
        run.return_value.stdout = json.dumps({"services": {"openclaw": {
            "image": OPENCLAW_IMAGE, "container_name": "openclaw-gateway", "build": {"context": "."},
        }}}).encode()
        with self.assertRaisesRegex(UpdateError, "expected official"):
            update_openclaw(self.client)
        self.assertEqual(run.call_count, 1)

    @patch("compose_updates.subprocess.run")
    def test_openclaw_rejects_wrong_compose_project(self, run):
        self.container.attrs["Config"]["Labels"]["com.docker.compose.project"] = "other"
        with self.assertRaisesRegex(UpdateError, "migration"):
            update_openclaw(self.client)
        run.assert_not_called()

    @patch("compose_updates.subprocess.run")
    def test_openclaw_does_not_report_success_for_wrong_image(self, run):
        run.return_value.stdout = self.config
        self.container.image.id = "sha256:old"
        with self.assertRaisesRegex(UpdateError, "could not be verified"):
            update_openclaw(self.client)
        self.assertEqual(run.call_count, 3)

    @patch("compose_updates.subprocess.run")
    def test_openclaw_pull_failure_does_not_start_container(self, run):
        run.side_effect = [Mock(stdout=self.config), subprocess.CalledProcessError(1, ["docker"])]
        with self.assertRaisesRegex(UpdateError, "pull failed"):
            update_openclaw(self.client)
        self.assertEqual(run.call_count, 2)


if __name__ == "__main__":
    unittest.main()
