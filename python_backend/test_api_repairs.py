import json
import os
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

    def test_config_response_normalizes_schema_keys_without_changing_user_keys(self):
        stored = {
            "agent_id": "picoclaw",
            "model": {"model": "example", "api_key": "secret", "context_window": 4096},
            "security": {"sandbox_mode": "read_only", "block_network_access": False},
            "channels": {"discord": {"bot_token": "token", "guild_ids": "123"}},
            "custom_env": {"MY_CUSTOM_KEY": "value"},
        }
        with tempfile.TemporaryDirectory() as directory:
            with open(f"{directory}/picoclaw_config.json", "w") as config_file:
                json.dump(stored, config_file)
            with patch.object(main, "CONFIG_STORE_DIR", directory):
                all_configs = self.client.get("/api/agents/all/configs").json()["configs"]
                single = self.client.get("/api/agents/picoclaw/config").json()["config"]
        for config in (all_configs["picoclaw"], single):
            self.assertEqual(config["security"]["sandboxMode"], "read_only")
            self.assertFalse(config["security"]["blockNetworkAccess"])
            self.assertEqual(config["model"]["contextWindow"], 4096)
            self.assertEqual(config["channels"]["discord"]["guildIds"], "123")
            self.assertEqual(config["customEnv"], {"MY_CUSTOM_KEY": "value"})
        self.assertIn("sandboxMode", all_configs["zeroclaw"]["security"])

    def test_llm_health_reports_unavailable_in_python_backend(self):
        response = self.client.get("/api/llm-health")
        self.assertEqual(response.status_code, 200)
        self.assertFalse(response.json()["available"])

    def test_legacy_doctor_cannot_bypass_review(self):
        response = self.client.post("/api/agents/openclaw/doctor-fix")
        self.assertEqual(response.status_code, 409)
        self.assertIn("review", response.json()["detail"])

    def test_doctor_requires_approval_and_rejects_cross_origin(self):
        with patch.object(main.openclaw_doctor, "apply") as apply:
            response = self.client.post("/api/openclaw/repair/doctor/apply", json={"token": "token"})
            self.assertEqual(response.status_code, 400)
            response = self.client.post("/api/openclaw/repair/doctor/apply",
                                        json={"token": "token", "confirmed": True},
                                        headers={"Origin": "https://other.example"})
            self.assertEqual(response.status_code, 403)
            apply.assert_not_called()

    def test_openclaw_update_dispatches_and_blocks_pending_doctor(self):
        with patch.object(main, "update_openclaw", return_value={"success": True, "containerId": "id"}) as update:
            response = self.client.post("/api/updates/apply", json={"id": "update-agent-openclaw", "targetVersion": "latest"})
            self.assertEqual(response.status_code, 200)
            update.assert_called_once_with(main.docker_mgr.client)
            with patch.object(main.openclaw_doctor, "_pending", {"token": "pending"}):
                response = self.client.post("/api/updates/apply", json={"id": "update-agent-openclaw"})
                self.assertEqual(response.status_code, 409)
                self.assertIn("doctor review", response.json()["detail"])
                self.assertEqual(update.call_count, 1)
                with patch.object(main, "update_hermes") as hermes:
                    response = self.client.post("/api/updates/apply", json={"id": "update-agent-hermes"})
                    self.assertEqual(response.status_code, 409)
                    hermes.assert_not_called()

    def test_openclaw_update_rejects_unverified_versions(self):
        with patch.object(main, "update_openclaw") as update:
            response = self.client.post("/api/updates/apply", json={"id": "update-agent-openclaw", "targetVersion": "v1"})
        self.assertEqual(response.status_code, 400)
        update.assert_not_called()

    def test_other_agent_updates_dispatch(self):
        for agent in ("hermes", "zeroclaw", "picoclaw"):
            with self.subTest(agent=agent), patch.object(main, f"update_{agent}", return_value={"success": True}) as update:
                response = self.client.post("/api/updates/apply", json={"id": f"update-agent-{agent}"})
                self.assertEqual(response.status_code, 200)
                update.assert_called_once_with(main.docker_mgr.client)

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
        response = self.client.post("/api/zeroclaw/repair/form", json={},
                                    headers={"Origin": "https://other.example"})
        self.assertEqual(response.status_code, 403)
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

    def test_picoclaw_saves_validate_json_and_persist_config(self):
        with tempfile.TemporaryDirectory() as directory, \
             patch.object(main, "CONFIG_STORE_DIR", directory), \
             patch.object(main.docker_mgr, "restart_container", return_value={"success": True, "containerRestarted": False, "emulated": True}) as restart:
            invalid = self.client.put("/api/agents/picoclaw/config", json={
                "nativeContent": "{not-valid-json",
                "restartContainer": False,
            })
            self.assertEqual(invalid.status_code, 400)
            self.assertIn("Invalid PicoClaw JSON", invalid.json()["detail"])
            self.assertEqual(os.listdir(directory), [])
            restart.assert_not_called()

            valid = self.client.put("/api/agents/picoclaw/config", json={
                "config": {"model": {"model": "qwen2.5-coder:7b", "provider": "ollama"}},
                "restartContainer": False,
            })
            self.assertEqual(valid.status_code, 200)
            self.assertTrue(valid.json()["success"])
            self.assertTrue(os.path.isfile(f"{directory}/picoclaw_config.json"))
            restart.assert_not_called()

    def test_zeroclaw_preview_surfaces_migration_errors(self):
        error = main.zeroclaw_repair.RepairError("migration rejected", 422)
        with patch.object(main.zeroclaw_repair, "preview", side_effect=error):
            response = self.client.post("/api/zeroclaw/repair/preview", json={"content": "schema_version = 3"})
        self.assertEqual(response.status_code, 422)
        self.assertEqual(response.json()["detail"], "migration rejected")

    def test_zeroclaw_form_save_restarts_only_after_success(self):
        body = {"revision": "revision", "changes": {"model.model": "new"}, "restart": True}
        with patch.object(main.zeroclaw_repair, "save_form", return_value={"backup": "backup", "message": "saved"}) as save, \
             patch.object(main.docker_mgr, "restart_container", return_value={"success": True, "containerRestarted": True}) as restart:
            response = self.client.post("/api/zeroclaw/repair/form", json=body)
            self.assertEqual(response.status_code, 200)
            self.assertIn("restarted", response.json()["message"])
            save.assert_called_once_with(main.docker_mgr, "revision", body["changes"], None)
            restart.assert_called_once_with("zeroclaw")
        with patch.object(main.zeroclaw_repair, "save_form", side_effect=main.zeroclaw_repair.RepairError("needs migration", 409)), \
             patch.object(main.docker_mgr, "restart_container") as restart:
            response = self.client.post("/api/zeroclaw/repair/form", json=body)
            self.assertEqual(response.status_code, 409)
            restart.assert_not_called()

    def test_zeroclaw_form_reports_failed_restart_after_save(self):
        with patch.object(main.zeroclaw_repair, "save_form", return_value={"backup": "backup", "message": "saved"}), \
             patch.object(main.docker_mgr, "restart_container", return_value={"success": True, "containerRestarted": False, "emulated": True}):
            response = self.client.post("/api/zeroclaw/repair/form", json={
                "revision": "revision", "changes": {"model.model": "new"}, "restart": True,
            })
        self.assertEqual(response.status_code, 502)
        self.assertIn("was saved", response.json()["detail"])

    def test_zeroclaw_form_round_trip_saves_only_changed_fields(self):
        content = '''schema_version = 4
[agents.worker]
model_provider = "ollama.home"
[providers.models.ollama.home]
model = "old"
api_key = "private"
'''
        with tempfile.TemporaryDirectory() as directory:
            path = os.path.join(directory, "config.toml")
            with open(path, "w") as config:
                config.write(content)
            with patch.object(main.zeroclaw_repair, "CONFIG_DIR", main.zeroclaw_repair.Path(directory)), \
                 patch.object(main.zeroclaw_repair, "_run_isolated", side_effect=lambda _manager, data, **_: data):
                loaded = self.client.get("/api/zeroclaw/repair/form")
                self.assertEqual(loaded.status_code, 200)
                self.assertNotIn("api_key", str(loaded.json()))
                saved = self.client.post("/api/zeroclaw/repair/form", json={
                    "revision": loaded.json()["revision"], "provider": "ollama.home",
                    "changes": {"model.model": "new"}, "restart": False,
                })
                self.assertEqual(saved.status_code, 200)
                with open(path) as config:
                    updated = main.zeroclaw_repair.tomllib.loads(config.read())
                self.assertEqual(updated["providers"]["models"]["ollama"]["home"]["model"], "new")
                self.assertEqual(updated["providers"]["models"]["ollama"]["home"]["api_key"], "private")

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

    def test_hermes_get_config_includes_live_native_content(self):
        with tempfile.TemporaryDirectory() as directory:
            config_json = f"{directory}/hermes-agent_config.json"
            with open(config_json, "w", encoding="utf-8") as f:
                json.dump({"model": {"provider": "ollama", "model": "saved-model"}}, f)
            live_yaml = (
                "model:\n  provider: ollama\n  model: saved-model\n"
                "mcp_servers:\n  everos:\n    transport: http\n    url: http://everos-mcp:8765/mcp\n"
            )
            fake_live = {
                "success": True,
                "agentId": "hermes-agent",
                "nativeFileName": "config.yaml",
                "nativeFormat": "yaml",
                "nativeContent": live_yaml,
                "filePath": "/home/hermes-agent/config.yaml",
                "source": "runtime_home_file:/home/hermes-agent/config.yaml",
                "configSchema": {},
                "config": {},
            }
            with patch.object(main, "CONFIG_STORE_DIR", directory), \
                 patch.object(main.routes_agents, "docker_exec_config", return_value=fake_live):
                response = self.client.get("/api/agents/hermes-agent/config")
            self.assertEqual(response.status_code, 200)
            payload = response.json()
            self.assertEqual(payload["config"]["model"]["model"], "saved-model")
            self.assertIn("mcp_servers:", payload["nativeContent"])
            self.assertIn("everos:", payload["nativeContent"])

    def test_hermes_save_uses_container_exec_or_fails_when_active_file_blocked(self):
        with tempfile.TemporaryDirectory() as directory:
            prev_cwd = os.getcwd()
            os.chdir(directory)
            try:
                blocked_path = os.path.join(directory, "hermes_runtime", "config.yaml")
                os.makedirs(os.path.dirname(blocked_path), exist_ok=True)
                with open(blocked_path, "w", encoding="utf-8") as f:
                    f.write("model:\n  provider: ollama\n  model: old-model\n")

                yaml_with_mcp = (
                    "model:\n"
                    "  provider: ollama\n"
                    "  model: qwen3:8b\n"
                    "mcp_servers:\n"
                    "  everos:\n"
                    "    transport: http\n"
                    "    url: http://everos-mcp:8765/mcp\n"
                    "    headers:\n"
                    "      Authorization: Bearer ${EVEROS_API_KEY}\n"
                )
                real_open = open

                def guarded_open(file, mode="r", *args, **kwargs):
                    if os.path.abspath(str(file)) == os.path.abspath(blocked_path) and "w" in mode:
                        raise PermissionError("Permission denied")
                    return real_open(file, mode, *args, **kwargs)

                hermes_paths = (blocked_path, blocked_path, [blocked_path], [blocked_path])
                with patch.object(main, "CONFIG_STORE_DIR", directory), \
                     patch.object(main.routes_agents, "_resolve_hermes_config_paths", return_value=hermes_paths), \
                     patch.object(
                         main.routes_agents,
                         "_sync_native_config_into_container",
                         return_value=(True, "hermes-agent", ["Synced via docker exec"]),
                     ) as sync_exec, \
                     patch("builtins.open", side_effect=guarded_open):
                    ok_resp = self.client.put(
                        "/api/agents/hermes-agent/config",
                        json={
                            "config": {"model": {"provider": "ollama", "model": "qwen3:8b"}},
                            "nativeContent": yaml_with_mcp,
                            "restartContainer": False,
                        },
                    )
                self.assertEqual(ok_resp.status_code, 200)
                self.assertTrue(ok_resp.json()["containerSynced"])
                sync_exec.assert_called_once()
                self.assertIn("everos:", sync_exec.call_args.args[2])

                with patch.object(main, "CONFIG_STORE_DIR", directory), \
                     patch.object(main.routes_agents, "_resolve_hermes_config_paths", return_value=hermes_paths), \
                     patch.object(
                         main.routes_agents,
                         "_sync_native_config_into_container",
                         return_value=(False, "hermes-agent", []),
                     ), \
                     patch("builtins.open", side_effect=guarded_open):
                    fail_resp = self.client.put(
                        "/api/agents/hermes-agent/config",
                        json={
                            "config": {"model": {"provider": "ollama", "model": "qwen3:8b"}},
                            "nativeContent": yaml_with_mcp,
                            "restartContainer": False,
                        },
                    )
                self.assertEqual(fail_resp.status_code, 500)
                self.assertIn("could not update active runtime config", fail_resp.json()["detail"])
            finally:
                os.chdir(prev_cwd)

    def test_hermes_save_and_get_config_roundtrip_preserves_mcp_servers(self):
        with tempfile.TemporaryDirectory() as directory:
            prev_cwd = os.getcwd()
            os.chdir(directory)
            try:
                runtime_path = os.path.join(directory, "hermes_runtime", "config.yaml")
                os.makedirs(os.path.dirname(runtime_path), exist_ok=True)
                yaml_with_mcp = (
                    "model:\n"
                    "  provider: ollama\n"
                    "  model: qwen3:8b\n"
                    "mcp_servers:\n"
                    "  everos:\n"
                    "    transport: http\n"
                    "    url: http://everos-mcp:8765/mcp\n"
                    "    headers:\n"
                    "      Authorization: Bearer ${EVEROS_API_KEY}\n"
                )
                hermes_paths = (runtime_path, runtime_path, [runtime_path], [runtime_path])
                with patch.object(main, "CONFIG_STORE_DIR", directory), \
                     patch.object(main.routes_agents, "_resolve_hermes_config_paths", return_value=hermes_paths), \
                     patch.object(
                         main.routes_agents,
                         "_sync_native_config_into_container",
                         return_value=(False, "", []),
                     ):
                    save_resp = self.client.put(
                        "/api/agents/hermes-agent/config",
                        json={
                            "config": {"model": {"provider": "ollama", "model": "qwen3:8b"}},
                            "nativeContent": yaml_with_mcp,
                            "restartContainer": False,
                        },
                    )
                self.assertEqual(save_resp.status_code, 200)
                with open(runtime_path, "r", encoding="utf-8") as f:
                    disk_yaml = f.read()
                self.assertIn("everos:", disk_yaml)
                self.assertIn("Bearer ${EVEROS_API_KEY}", disk_yaml)

                fake_live = {
                    "success": True,
                    "agentId": "hermes-agent",
                    "nativeFileName": "config.yaml",
                    "nativeFormat": "yaml",
                    "nativeContent": disk_yaml,
                    "filePath": runtime_path,
                    "source": f"runtime_home_file:{runtime_path}",
                    "configSchema": {},
                    "config": {},
                }
                with patch.object(main, "CONFIG_STORE_DIR", directory), \
                     patch.object(main.routes_agents, "docker_exec_config", return_value=fake_live):
                    get_resp = self.client.get("/api/agents/hermes-agent/config")
                self.assertEqual(get_resp.status_code, 200)
                self.assertIn("everos:", get_resp.json()["nativeContent"])
                self.assertIn("Bearer ${EVEROS_API_KEY}", get_resp.json()["nativeContent"])
            finally:
                os.chdir(prev_cwd)

