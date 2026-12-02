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

    def test_zeroclaw_apply_requires_explicit_confirmation(self):
        with patch.object(main.zeroclaw_repair, "apply") as apply:
            response = self.client.post("/api/zeroclaw/repair/apply", json={"token": "token"})
        self.assertEqual(response.status_code, 400)
        apply.assert_not_called()

    def test_zeroclaw_repair_blocks_cross_origin_access(self):
        response = self.client.get("/api/zeroclaw/repair/sources", headers={"Origin": "https://other.example"})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.headers["cache-control"], "no-store")
        with patch.object(main.zeroclaw_repair, "list_sources", return_value=["config.toml"]):
            response = self.client.get("/api/zeroclaw/repair/sources", headers={"Origin": "http://testserver"})
        self.assertEqual(response.status_code, 200)

    def test_zeroclaw_normal_native_save_cannot_bypass_preview(self):
        response = self.client.put("/api/agents/zeroclaw/config", json={
            "config": {"model": {"model": "example"}},
            "nativeContent": "[model]\nmodel = 'example'\n",
        })
        self.assertEqual(response.status_code, 409)
        self.assertIn("preview", response.json()["detail"])

    def test_zeroclaw_preview_surfaces_migration_errors(self):
        error = main.zeroclaw_repair.RepairError("migration rejected", 422)
        with patch.object(main.zeroclaw_repair, "preview", side_effect=error):
            response = self.client.post("/api/zeroclaw/repair/preview", json={"content": "schema_version = 3"})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"], "migration rejected")

    def test_openclaw_repair_requires_confirmation_and_blocks_cross_origin(self):
        with patch.object(main.openclaw_repair, "apply") as apply:
            response = self.client.post("/api/openclaw/repair/apply", json={"token": "token"})
        self.assertEqual(response.status_code, 400)
        apply.assert_not_called()
        response = self.client.get("/api/openclaw/repair/sources", headers={"Origin": "https://other.example"})
        self.assertEqual(response.status_code, 403)
        self.assertEqual(response.headers["cache-control"], "no-store")

    def test_openclaw_native_save_rejects_invalid_nested_tools(self):
        response = self.client.put("/api/agents/openclaw/config", json={
            "config": {"model": {"model": "example"}},
            "nativeContent": json.dumps({"agents": {"defaults": {"tools": {"profile": "coding"}}}}),
        })
        self.assertEqual(response.status_code, 409)
        self.assertIn("repair preview", response.json()["detail"])

