import json
import tempfile
import unittest
from unittest.mock import patch

from fastapi.testclient import TestClient

import main


class ApiRepairTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app)

    def test_all_configs_endpoint_returns_saved_configs(self):
        with tempfile.TemporaryDirectory() as directory:
            with open(f"{directory}/openclaw_config.json", "w") as config_file:
                json.dump({"model": {"model": "saved-model"}}, config_file)
            with patch.object(main, "CONFIG_STORE_DIR", directory):
                response = self.client.get("/api/agents/all/configs")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["configs"]["openclaw"]["model"]["model"], "saved-model")

    def test_doctor_error_is_not_reported_as_success(self):
        with patch.object(main.docker_mgr, "doctor_fix", return_value={"success": False, "error": "doctor failed"}):
            response = self.client.post("/api/agents/openclaw/doctor-fix")
        self.assertEqual(response.status_code, 502)
        self.assertIn("doctor failed", response.json()["detail"])

    def test_doctor_success_reports_actual_result(self):
        fix_result = {
            "success": True, "status": "running", "containerId": "real-id",
            "message": "Doctor completed and the container was restarted.", "output": "done",
        }
        with patch.object(main.docker_mgr, "doctor_fix", return_value=fix_result):
            response = self.client.post("/api/agents/openclaw/doctor-fix")
        self.assertEqual(response.status_code, 200)
        self.assertEqual(response.json()["containerId"], "real-id")
        self.assertEqual(response.json()["output"], "done")

    def test_bulk_restart_reports_each_failure(self):
        def restart(agent_id):
            if agent_id == "zeroclaw":
                return {"success": False, "status": "error", "error": "restart failed"}
            return {"success": True, "containerRestarted": True, "status": "running", "action": "restarted"}

        with patch.object(main, "sync_openclaw_gateway_config"), \
             patch.object(main.docker_mgr, "restart_container", side_effect=restart):
            response = self.client.post("/api/containers/restart-all")
        result = response.json()
        self.assertFalse(result["success"])
        failure = next(item for item in result["results"] if item["agentId"] == "zeroclaw")
        self.assertFalse(failure["success"])
        self.assertEqual(failure["error"], "restart failed")

    def test_bulk_restart_does_not_count_emulation_as_success(self):
        with patch.object(main, "sync_openclaw_gateway_config"), \
             patch.object(main.docker_mgr, "restart_container", return_value={
                 "success": True, "emulated": True, "containerRestarted": False,
             }):
            result = self.client.post("/api/containers/restart-all").json()
        self.assertFalse(result["success"])
        self.assertTrue(all(not item["success"] for item in result["results"]))

