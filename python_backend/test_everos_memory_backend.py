import asyncio
import http.server
import json
import os
import socket
import socketserver
import sys
import tempfile
import threading
import unittest
from pathlib import Path
from unittest import mock

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import main as backend_main  # noqa: E402


class _HealthOnlyHandler(http.server.BaseHTTPRequestHandler):
    def do_GET(self):  # noqa: N802
        if self.path == "/health":
            body = b'{"status":"ok"}'
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)
            return
        self.send_response(404)
        self.end_headers()

    def log_message(self, format, *args):  # noqa: A002
        return


def _free_port() -> int:
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as sock:
        sock.bind(("127.0.0.1", 0))
        return sock.getsockname()[1]


class TestEverosMemoryBackend(unittest.TestCase):
    def test_resolves_default_port_8888_from_compose_and_respects_env(self):
        with mock.patch.dict(os.environ, {}, clear=False):
            os.environ.pop("EVEROS_URL", None)
            os.environ.pop("EVEROS_ENDPOINT", None)
            os.environ.pop("EVEROS_PORT", None)
            self.assertEqual(backend_main._resolve_default_everos_url_py(), "http://everos:8888")

        with mock.patch.dict(os.environ, {"EVEROS_URL": "http://custom-everos:9999/"}, clear=False):
            self.assertEqual(backend_main._resolve_default_everos_url_py(), "http://custom-everos:9999")

    def test_normalizes_legacy_8080_storage_url_but_preserves_custom(self):
        migrated = backend_main._normalize_storage_for_read_py(
            "picoclaw",
            {"memoryBackend": "everos", "vectorDbUrl": "http://everos:8080", "dbPath": "/data/everos/memories/picoclaw"},
        )
        self.assertEqual(migrated["vectorDbUrl"], "http://everos:8888")

        custom = backend_main._normalize_storage_for_read_py(
            "picoclaw",
            {"memoryBackend": "everos", "vectorDbUrl": "http://192.168.1.49:8888/api/v2", "dbPath": "/data/everos/memories/picoclaw"},
        )
        self.assertEqual(custom["vectorDbUrl"], "http://192.168.1.49:8888/api/v2")

    def test_memory_probe_succeeds_for_api_v2_uri_when_health_returns_200(self):
        server = socketserver.TCPServer(("127.0.0.1", 0), _HealthOnlyHandler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            resp = asyncio.run(
                backend_main.test_memory_backend(
                    "picoclaw",
                    {
                        "storage": {
                            "memoryBackend": "everos",
                            "dbPath": "/data/everos/memories/picoclaw",
                            "vectorDbUrl": f"http://127.0.0.1:{port}/api/v2",
                            "embeddingCacheSizeMb": 128,
                        }
                    },
                )
            )
            self.assertEqual(resp.status_code, 200)
            payload = json.loads(resp.body.decode("utf-8"))
            self.assertTrue(payload["success"])
            self.assertTrue(payload["reachable"])
            self.assertEqual(payload["httpStatus"], 200)
            self.assertEqual(payload["target"], f"http://127.0.0.1:{port}/api/v2")
            self.assertEqual(payload["probedUrl"], f"http://127.0.0.1:{port}/health")
            self.assertEqual(payload["embeddingCacheSizeMb"], 128)
            self.assertIn("T", payload["checkedAt"])
        finally:
            server.shutdown()
            server.server_close()

    def test_memory_probe_reports_reason_on_connection_refused(self):
        closed_port = _free_port()
        resp = asyncio.run(
            backend_main.test_memory_backend(
                "zeroclaw",
                {
                    "storage": {
                        "memoryBackend": "everos",
                        "dbPath": "/data/everos/memories/zeroclaw",
                        "vectorDbUrl": f"http://127.0.0.1:{closed_port}/api/v2",
                    }
                },
            )
        )
        self.assertEqual(resp.status_code, 200)
        payload = json.loads(resp.body.decode("utf-8"))
        self.assertTrue(payload["success"])
        self.assertFalse(payload["reachable"])
        self.assertIn("connection refused", payload["message"].lower())
        self.assertIn("T", payload["checkedAt"])

    def test_sqlite_validation_returns_checked_at_without_datetime_error(self):
        resp = asyncio.run(
            backend_main.test_memory_backend(
                "zeroclaw",
                {"storage": {"memoryBackend": "sqlite", "dbPath": "/data/sqlite/zeroclaw/memory.db"}},
            )
        )
        self.assertEqual(resp.status_code, 200)
        payload = json.loads(resp.body.decode("utf-8"))
        self.assertTrue(payload["success"])
        self.assertTrue(payload["reachable"])
        self.assertIn("T", payload["checkedAt"])

    def test_sync_everos_env_vars_writes_and_upgrades_legacy_8080(self):
        with tempfile.TemporaryDirectory() as tmp:
            env_path = Path(tmp) / ".env.picoclaw"
            env_path.write_text("EVEROS_URL=http://everos:8080\nCUSTOM_FLAG=keep\n", encoding="utf-8")
            fake_catalog = {"picoclaw": {"id": "picoclaw", "label": "PicoClaw", "path": env_path}}
            with mock.patch.object(backend_main.env_files, "catalog", return_value=fake_catalog), mock.patch.object(
                backend_main, "_get_agent_env_file_ids_py", return_value=["picoclaw"]
            ):
                ok = backend_main._sync_agent_everos_env_vars_py(
                    "picoclaw",
                    {
                        "memoryBackend": "everos",
                        "dbPath": "/data/everos/memories/picoclaw",
                        "vectorDbUrl": "http://everos:8888",
                        "hybridAlpha": 0.6,
                        "embeddingCacheSizeMb": 128,
                    },
                    only_if_missing=True,
                )
            self.assertTrue(ok)
            content = env_path.read_text(encoding="utf-8")
            self.assertIn("EVEROS_URL=http://everos:8888", content)
            self.assertIn("EVEROS_ENDPOINT=http://everos:8888", content)
            self.assertIn("EVEROS_STORAGE_DIR=/data/everos/memories/picoclaw", content)
            self.assertIn("MEMORY_BACKEND=everos", content)
            self.assertIn("CUSTOM_FLAG=keep", content)


if __name__ == "__main__":
    unittest.main()
