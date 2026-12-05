import os
import unittest
from unittest.mock import patch

import httpx
from fastapi.testclient import TestClient

import main
import picoclaw_launcher


class PicoClawLauncherTests(unittest.TestCase):
    def setUp(self):
        self.client = TestClient(main.app, client=("127.0.0.1", 1234))
        self.env = patch.dict(os.environ, {
            "CLAWDOCK_PICOCLAW_CLIENT_CIDRS": "127.0.0.0/8",
            "CLAWDOCK_PICOCLAW_LAUNCHER_URL": "http://launcher:18800",
        })
        self.env.start()
        self.addCleanup(self.env.stop)

    def test_denies_unconfigured_clients_and_cross_origin(self):
        with patch.dict(os.environ, {"CLAWDOCK_PICOCLAW_CLIENT_CIDRS": ""}):
            self.assertEqual(self.client.get("/api/picoclaw/launcher/auth/status").status_code, 503)
        with patch.dict(os.environ, {"CLAWDOCK_PICOCLAW_CLIENT_CIDRS": "10.0.0.0/8"}):
            self.assertEqual(self.client.get("/api/picoclaw/launcher/auth/status").status_code, 403)
        self.assertEqual(self.client.get("/api/picoclaw/launcher/auth/status",
                                         headers={"Origin": "https://other.example"}).status_code, 403)
        self.assertEqual(self.client.get("/api/picoclaw/launcher/../auth/status").status_code, 404)

    def test_auth_and_patch_forward_only_launcher_cookie(self):
        seen = []
        token = "A" * 43

        def upstream(request):
            seen.append(request)
            if request.url.path == "/api/auth/login":
                return httpx.Response(200, json={"status": "ok"},
                                      headers={"set-cookie": f"picoclaw_launcher_auth={token}; Path=/; HttpOnly"})
            return httpx.Response(200, json={"status": "ok"})

        real_client = httpx.AsyncClient
        transport = httpx.MockTransport(upstream)
        with patch.object(picoclaw_launcher.httpx, "AsyncClient",
                          side_effect=lambda **kwargs: real_client(transport=transport, **kwargs)):
            login = self.client.post("/api/picoclaw/launcher/auth/login", json={"password": "test-password"})
            self.assertEqual(login.status_code, 200)
            self.assertIn("HttpOnly", login.headers["set-cookie"])
            self.assertIn("Path=/api/picoclaw/launcher", login.headers["set-cookie"])
            response = self.client.patch("/api/picoclaw/launcher/config", json={"tools": {"exec": {"enabled": False}}},
                                         headers={"Origin": "http://testserver", "X-Forwarded-For": "9.9.9.9"})
        self.assertEqual(response.status_code, 200)
        self.assertEqual(seen[-1].url.path, "/api/config")
        self.assertEqual(seen[-1].headers["cookie"], f"picoclaw_launcher_auth={token}")
        self.assertEqual(seen[-1].headers["x-forwarded-for"], "127.0.0.1")
        self.assertEqual(response.headers["cache-control"], "no-store")

    def test_disallows_unrecognized_operations_and_large_bodies(self):
        self.assertEqual(self.client.post("/api/picoclaw/launcher/system/update").status_code, 404)
        self.assertEqual(self.client.put("/api/picoclaw/launcher/config").status_code, 404)
        self.assertEqual(self.client.put("/api/picoclaw/launcher/models/0").status_code, 404)
        response = self.client.patch("/api/picoclaw/launcher/config", content=b"a" * (1024 * 1024 + 1))
        self.assertEqual(response.status_code, 413)

    def test_login_rejects_missing_launcher_session(self):
        real_client = httpx.AsyncClient
        transport = httpx.MockTransport(lambda request: httpx.Response(200, json={"status": "ok"}))
        with patch.object(picoclaw_launcher.httpx, "AsyncClient",
                          side_effect=lambda **kwargs: real_client(transport=transport, **kwargs)):
            response = self.client.post("/api/picoclaw/launcher/auth/login", json={"password": "test-password"})
        self.assertEqual(response.status_code, 502)


if __name__ == "__main__":
    unittest.main()
