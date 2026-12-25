import os
import sys
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT_DIR = Path(__file__).resolve().parent.parent
PY_DIR = Path(__file__).resolve().parent
sys.path.insert(0, str(PY_DIR))

import docker_profiles_store as dps  # noqa: E402

try:
    from fastapi.testclient import TestClient  # type: ignore
    import main  # type: ignore

    HAS_FASTAPI = True
except Exception:
    TestClient = None  # type: ignore
    main = None  # type: ignore
    HAS_FASTAPI = False


class DockerProfilesStoreTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self._saved_env = {
            "CLAWDOCK_DATA_DIR": os.environ.get("CLAWDOCK_DATA_DIR"),
            "DOCKER_HOST": os.environ.get("DOCKER_HOST"),
            "DOCKER_SOCKET_PATH": os.environ.get("DOCKER_SOCKET_PATH"),
        }
        os.environ["CLAWDOCK_DATA_DIR"] = self._tmp.name
        os.environ.pop("DOCKER_HOST", None)
        os.environ.pop("DOCKER_SOCKET_PATH", None)

    def tearDown(self):
        for k, v in self._saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self._tmp.cleanup()

    def test_validate_docker_endpoint_uri_parity(self):
        ok_unix, kind_u, uri_u, _ = dps.validate_docker_endpoint_uri("unix:///var/run/docker.sock")
        self.assertTrue(ok_unix)
        self.assertEqual(kind_u, "unix")
        self.assertEqual(uri_u, "unix:///var/run/docker.sock")

        ok_tcp, kind_t, uri_t, _ = dps.validate_docker_endpoint_uri("tcp://10.0.0.25:2375")
        self.assertTrue(ok_tcp)
        self.assertEqual(kind_t, "tcp")
        self.assertEqual(uri_t, "tcp://10.0.0.25:2375")

        for bad in (
            "http://10.0.0.25:2375",
            "unix:///var/../etc/passwd",
            "tcp://10.0.0.25:70000",
            "tcp://bad host:2375",
            "",
        ):
            ok, _, _, err = dps.validate_docker_endpoint_uri(bad)
            self.assertFalse(ok, f"Expected invalid URI: {bad}")
            self.assertTrue(err)

    def test_profile_lifecycle_and_env_sync(self):
        initial = dps.list_docker_profiles()
        self.assertEqual([p["id"] for p in initial["profiles"]], ["local-relay", "local-daemon"])
        self.assertEqual(initial["activeProfileId"], "local-relay")

        ok, code, created = dps.create_docker_profile(
            name="Remote GPU Proxy",
            uri="tcp://192.168.1.90:2375",
            description="Homelab host",
            activate=False,
        )
        self.assertTrue(ok)
        self.assertEqual(code, 201)
        pid = created["profile"]["id"]

        ok_dup, code_dup, _ = dps.create_docker_profile("Dup", "tcp://192.168.1.90:2375")
        self.assertFalse(ok_dup)
        self.assertEqual(code_dup, 409)

        ok_act, code_act, _ = dps.activate_docker_profile(pid)
        self.assertTrue(ok_act)
        self.assertEqual(code_act, 200)
        self.assertEqual(os.environ.get("DOCKER_HOST"), "tcp://192.168.1.90:2375")
        self.assertNotIn("DOCKER_SOCKET_PATH", os.environ)

        ok_bi, code_bi, _ = dps.delete_docker_profile("local-relay")
        self.assertFalse(ok_bi)
        self.assertEqual(code_bi, 400)

        ok_del, code_del, _ = dps.delete_docker_profile(pid)
        self.assertTrue(ok_del)
        self.assertEqual(code_del, 200)
        self.assertEqual(dps.list_docker_profiles()["activeProfileId"], "local-relay")


class StaticContractParityTests(unittest.TestCase):
    def test_routes_and_503_dryrun_contracts_match_node(self):
        py_docker = (PY_DIR / "routes_docker.py").read_text(encoding="utf-8")
        py_gw = (PY_DIR / "routes_memory_gateway.py").read_text(encoding="utf-8")
        py_agents = (PY_DIR / "routes_agents.py").read_text(encoding="utf-8")
        py_auto = (PY_DIR / "routes_automation.py").read_text(encoding="utf-8")

        for route in (
            "/api/docker/profiles",
            "/api/docker/profiles/{profile_id}/activate",
            "/api/docker/profiles/{profile_id}",
        ):
            self.assertIn(route, py_docker)

        self.assertRegex(py_docker, r"status_code\s*=.*503")
        self.assertIn("manualForce", py_docker)
        self.assertRegex(py_gw, r"status_code\s*=.*503")
        self.assertIn("dryRun", py_gw)
        self.assertIn("remediation", py_gw)
        self.assertIn("status_code=503", py_agents)
        self.assertIn("remediation", py_agents)
        self.assertIn("rotate_logs", py_auto)
        self.assertIn("capture_snapshot", py_auto)
        self.assertIn("enforceCooldown", py_auto)


@unittest.skipUnless(HAS_FASTAPI, "FastAPI is not installed in host Python interpreter")
class FastApiLiveParityTests(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory()
        self._saved_env = {
            "CLAWDOCK_DATA_DIR": os.environ.get("CLAWDOCK_DATA_DIR"),
            "DOCKER_HOST": os.environ.get("DOCKER_HOST"),
            "DOCKER_SOCKET_PATH": os.environ.get("DOCKER_SOCKET_PATH"),
        }
        os.environ["CLAWDOCK_DATA_DIR"] = self._tmp.name
        os.environ.pop("DOCKER_HOST", None)
        os.environ.pop("DOCKER_SOCKET_PATH", None)
        self.client = TestClient(main.app)  # type: ignore[arg-type]

    def tearDown(self):
        for k, v in self._saved_env.items():
            if v is None:
                os.environ.pop(k, None)
            else:
                os.environ[k] = v
        self._tmp.cleanup()

    def test_docker_profiles_http_endpoints(self):
        r_list = self.client.get("/api/docker/profiles")
        self.assertEqual(r_list.status_code, 200)
        self.assertGreaterEqual(len(r_list.json()["profiles"]), 2)

        r_bad = self.client.post("/api/docker/profiles", json={"name": "Bad", "uri": "http://bad:2375"})
        self.assertEqual(r_bad.status_code, 400)

        r_add = self.client.post(
            "/api/docker/profiles",
            json={"name": "Worker 1", "uri": "tcp://10.10.0.12:2375", "activate": True},
        )
        self.assertEqual(r_add.status_code, 201)
        pid = r_add.json()["profile"]["id"]
        self.assertEqual(os.environ.get("DOCKER_HOST"), "tcp://10.10.0.12:2375")

        r_del = self.client.delete(f"/api/docker/profiles/{pid}")
        self.assertEqual(r_del.status_code, 200)

    def test_offline_503_and_dry_run_gating(self):
        with patch("routes_memory_gateway.resolve_docker_socket_path", return_value=""), patch(
            "routes_docker.resolve_docker_socket_path", return_value=""
        ), patch.object(main.docker_mgr, "client", None):
            r_gw_503 = self.client.post("/api/agentgateway/container/start", json={})
            self.assertEqual(r_gw_503.status_code, 503)
            self.assertIn("remediation", r_gw_503.json())

            r_gw_dry = self.client.post("/api/agentgateway/container/start", json={"dryRun": True})
            self.assertEqual(r_gw_dry.status_code, 200)
            self.assertTrue(r_gw_dry.json()["dryRun"])

            r_ping_503 = self.client.post("/api/docker/containers/ping", json={"containerName": "openclaw-gateway"})
            self.assertEqual(r_ping_503.status_code, 503)

            r_ping_force = self.client.post(
                "/api/docker/containers/ping",
                json={"containerName": "openclaw-gateway", "manualForce": True},
            )
            self.assertEqual(r_ping_force.status_code, 200)


if __name__ == "__main__":
    unittest.main()
