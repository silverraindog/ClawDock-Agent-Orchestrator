import asyncio
from contextlib import ExitStack, contextmanager
import errno
import http.server
import json
import os
import socket
import socketserver
import stat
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

_REAL_EXISTS = os.path.exists
_REAL_STAT = os.stat
_REAL_ACCESS = os.access
_REAL_MAKEDIRS = os.makedirs


def _is_data_probe_path(path_value) -> bool:
    text = os.fspath(path_value)
    return text == "/" or text == "/data" or text.startswith("/data/")


@contextmanager
def _mock_unwritable_data(data_exists: bool = True, allow_access_check: bool = False, makedirs_error=None):
    fake_dir_stat = os.stat_result((stat.S_IFDIR | 0o755, 0, 0, 1, 0, 0, 0, 0, 0, 0))

    def fake_exists(path_value):
        text = os.fspath(path_value)
        if text == "/":
            return True
        if text == "/data":
            return data_exists
        if text.startswith("/data/"):
            return False
        return _REAL_EXISTS(path_value)

    def fake_stat(path_value, *args, **kwargs):
        if _is_data_probe_path(path_value):
            return fake_dir_stat
        return _REAL_STAT(path_value, *args, **kwargs)

    def fake_access(path_value, mode, *args, **kwargs):
        if _is_data_probe_path(path_value):
            return allow_access_check
        return _REAL_ACCESS(path_value, mode, *args, **kwargs)

    def fake_makedirs(path_value, *args, **kwargs):
        if _is_data_probe_path(path_value) and makedirs_error is not None:
            raise makedirs_error
        return _REAL_MAKEDIRS(path_value, *args, **kwargs)

    with ExitStack() as stack:
        stack.enter_context(mock.patch("os.path.exists", side_effect=fake_exists))
        stack.enter_context(mock.patch("os.stat", side_effect=fake_stat))
        stack.enter_context(mock.patch("os.geteuid", return_value=1000, create=True))
        stack.enter_context(mock.patch("os.access", side_effect=fake_access))
        mock_mkdir = stack.enter_context(mock.patch("os.makedirs", side_effect=fake_makedirs))
        yield mock_mkdir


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


def _start_health_stub():
    server = socketserver.TCPServer(("127.0.0.1", 0), _HealthOnlyHandler)
    port = server.server_address[1]
    thread = threading.Thread(target=server.serve_forever, daemon=True)
    thread.start()
    return server, port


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
        server, port = _start_health_stub()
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
            self.assertIn(payload["pathStatus"], ("writable", "permission_denied", "container_managed"))
            self.assertNotIn("[errno 13]", payload["message"].lower())
            self.assertIn("T", payload["checkedAt"])
        finally:
            server.shutdown()
            server.server_close()

    def test_memory_probe_checks_ownership_and_skips_mkdir_when_data_not_writable(self):
        server, port = _start_health_stub()
        try:
            with _mock_unwritable_data(data_exists=True, allow_access_check=False) as mock_mkdir:
                resp = asyncio.run(
                    backend_main.test_memory_backend(
                        "picoclaw",
                        {
                            "storage": {
                                "memoryBackend": "everos",
                                "dbPath": "/data/everos/memories/picoclaw",
                                "vectorDbUrl": f"http://127.0.0.1:{port}/api/v2",
                            }
                        },
                    )
                )
            mock_mkdir.assert_not_called()
            self.assertEqual(resp.status_code, 200)
            payload = json.loads(resp.body.decode("utf-8"))
            self.assertTrue(payload["success"])
            self.assertTrue(payload["reachable"])
            self.assertEqual(payload["httpStatus"], 200)
            self.assertFalse(payload["pathWritable"])
            self.assertEqual(payload["pathStatus"], "permission_denied")
            self.assertIn("uid=1000", payload["message"])
            self.assertIn("owner uid=0", payload["message"])
            self.assertNotIn("[errno 13]", payload["message"].lower())
        finally:
            server.shutdown()
            server.server_close()

    def test_memory_probe_handles_makedirs_permission_error_gracefully(self):
        server, port = _start_health_stub()
        try:
            with _mock_unwritable_data(
                data_exists=True,
                allow_access_check=True,
                makedirs_error=PermissionError(errno.EACCES, "Permission denied", "/data"),
            ):
                resp = asyncio.run(
                    backend_main.test_memory_backend(
                        "picoclaw",
                        {
                            "storage": {
                                "memoryBackend": "everos",
                                "dbPath": "/data/everos/memories/picoclaw",
                                "vectorDbUrl": f"http://127.0.0.1:{port}/api/v2",
                            }
                        },
                    )
                )
            self.assertEqual(resp.status_code, 200)
            payload = json.loads(resp.body.decode("utf-8"))
            self.assertTrue(payload["success"])
            self.assertTrue(payload["reachable"])
            self.assertFalse(payload["pathWritable"])
            self.assertEqual(payload["pathStatus"], "permission_denied")
            self.assertNotIn("[errno 13]", payload["message"].lower())
        finally:
            server.shutdown()
            server.server_close()

    def test_memory_probe_reports_writable_for_owned_directory(self):
        server, port = _start_health_stub()
        with tempfile.TemporaryDirectory(dir=os.getcwd()) as tmp:
            target_dir = os.path.join(tmp, "picoclaw")
            try:
                resp = asyncio.run(
                    backend_main.test_memory_backend(
                        "picoclaw",
                        {
                            "storage": {
                                "memoryBackend": "everos",
                                "dbPath": target_dir,
                                "vectorDbUrl": f"http://127.0.0.1:{port}",
                            }
                        },
                    )
                )
                self.assertEqual(resp.status_code, 200)
                payload = json.loads(resp.body.decode("utf-8"))
                self.assertTrue(payload["success"])
                self.assertTrue(payload["reachable"])
                self.assertTrue(payload["pathWritable"])
                self.assertEqual(payload["pathStatus"], "writable")
                self.assertTrue(os.path.isdir(target_dir))
            finally:
                server.shutdown()
                server.server_close()

    def test_memory_probe_reports_reason_on_connection_refused_without_data_access(self):
        closed_port = _free_port()
        with _mock_unwritable_data(
            data_exists=False,
            allow_access_check=False,
            makedirs_error=PermissionError(errno.EACCES, "Permission denied", "/data"),
        ) as mock_mkdir:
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
        mock_mkdir.assert_not_called()
        self.assertEqual(resp.status_code, 200)
        payload = json.loads(resp.body.decode("utf-8"))
        self.assertTrue(payload["success"])
        self.assertFalse(payload["reachable"])
        self.assertFalse(payload["pathWritable"])
        self.assertEqual(payload["pathStatus"], "container_managed")
        self.assertIn("connection refused", payload["message"].lower())
        self.assertNotIn("[errno 13]", payload["message"].lower())
        self.assertIn("T", payload["checkedAt"])

    def test_sqlite_validation_handles_permission_denied_gracefully(self):
        with _mock_unwritable_data(data_exists=False, allow_access_check=False):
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
        self.assertFalse(payload["pathWritable"])
        self.assertEqual(payload["pathStatus"], "container_managed")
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

    def test_sanitize_openclaw_native_obj_injects_everos_env_and_mcp(self):
        cleaned = backend_main.sanitize_openclaw_native_obj(
            {
                "model": {"provider": "ollama", "model": "bonsai-2:9b-65k"},
                "storage": {"memoryBackend": "everos", "vectorDbUrl": "http://everos-py:8888"},
            }
        )
        self.assertEqual(cleaned["env"]["vars"]["EVEROS_BASE_URL"], "http://everos-py:8888")
        self.assertEqual(cleaned["env"]["vars"]["EVEROS_USER_ID"], "openclaw")
        self.assertEqual(cleaned["mcp"]["servers"]["everos"]["env"]["EVEROS_BASE_URL"], "http://everos-py:8888")
        self.assertEqual(cleaned["mcp"]["servers"]["everos"]["env"]["EVEROS_USER_ID"], "openclaw")

    def test_hermes_save_config_preserves_and_injects_everos_env_and_mcp(self):
        from fastapi.testclient import TestClient
        import yaml

        with tempfile.TemporaryDirectory() as tmp:
            store_dir = Path(tmp) / "store"
            store_dir.mkdir(parents=True, exist_ok=True)
            data_dir = Path(tmp) / "data" / "clawdock"
            data_dir.mkdir(parents=True, exist_ok=True)
            existing_yaml = data_dir / "config.yaml"
            existing_yaml.write_text(
                yaml.safe_dump(
                    {
                        "mcp_servers": {
                            "custom_tool": {"enabled": True, "transport": "stdio", "command": "tool-mcp", "args": []}
                        }
                    },
                    sort_keys=False,
                ),
                encoding="utf-8",
            )
            orig_cwd = os.getcwd()
            client = TestClient(backend_main.app)
            try:
                os.chdir(tmp)
                with mock.patch.object(backend_main, "CONFIG_STORE_DIR", str(store_dir)), mock.patch.object(
                    backend_main, "_sync_agent_everos_env_vars_py", return_value=True
                ), mock.patch(
                    "routes_agents.os.path.isfile",
                    side_effect=lambda p: False if str(p).startswith(("/home/", "/opt/", "/data/")) else _REAL_EXISTS(p),
                ), mock.patch(
                    "routes_agents.os.makedirs",
                    side_effect=lambda p, *a, **kw: _raise_ro(p) if str(p) == "/data/clawdock" else _REAL_MAKEDIRS(p, *a, **kw),
                ):
                    resp = client.put(
                        "/api/agents/hermes-agent/config",
                        json={
                            "restartContainer": False,
                            "config": {
                                "model": {"provider": "ollama", "model": "gemma4-soul:latest"},
                                "storage": {"memoryBackend": "everos", "vectorDbUrl": "http://everos-hermes:8888"},
                            }
                        },
                    )
            finally:
                os.chdir(orig_cwd)
            self.assertEqual(resp.status_code, 200)
            written = yaml.safe_load(existing_yaml.read_text(encoding="utf-8"))
            self.assertEqual(written["env"]["EVEROS_BASE_URL"], "http://everos-hermes:8888")
            self.assertEqual(written["env"]["EVEROS_USER_ID"], "hermes")
            self.assertEqual(written["mcp_servers"]["custom_tool"]["command"], "tool-mcp")
            self.assertEqual(written["mcp_servers"]["everos"]["env"]["EVEROS_BASE_URL"], "http://everos-hermes:8888")
            self.assertEqual(written["mcp_servers"]["everos"]["env"]["EVEROS_USER_ID"], "hermes")


def _raise_ro(path_value: str) -> None:
    raise PermissionError(errno.EACCES, "mocked /data blocked", path_value)


if __name__ == "__main__":
    unittest.main()
