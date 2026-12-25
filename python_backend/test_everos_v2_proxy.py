import asyncio
import http.server
import json
import sys
import threading
import unittest
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import everos_client  # noqa: E402


class _MockEverosV2Handler(http.server.BaseHTTPRequestHandler):
    calls = []

    def do_GET(self):  # noqa: N802
        self.__class__.calls.append(("GET", self.path, None))
        if self.path == "/health":
            self._send_json(200, {"status": "ok", "total_memories": 9})
            return
        if self.path == "/api/v2/tasks":
            self._send_json(200, {"tasks": [{"task_id": "py-task-1", "title": "Python OME Task", "agent_id": "hermes-agent", "status": "running"}]})
            return
        self._send_json(404, {"error": "not found"})

    def do_POST(self):  # noqa: N802
        length = int(self.headers.get("Content-Length", "0") or "0")
        raw = self.rfile.read(length).decode("utf-8") if length > 0 else ""
        body = json.loads(raw) if raw else None
        self.__class__.calls.append(("POST", self.path, body))
        if self.path == "/api/v2/memory/get":
            if isinstance(body, dict) and body.get("memory_type") == "agent_skill":
                self._send_json(200, {"agent_skills": [{"skill_id": "py-skill-1", "name": "Py Skill", "agent_id": body.get("agent_id", "hermes-agent")}]})
            else:
                self._send_json(200, {"episodes": [{"memory_id": "py-mem-1", "title": "Py Episode", "content": "Hello v2", "agent_id": "openclaw"}]})
            return
        if self.path == "/api/v2/memory/search":
            self._send_json(200, {"memories": [{"memory_id": "py-hit-1", "title": "Hit", "content": "Matched", "relevance_score": 0.91}]})
            return
        if self.path == "/api/v2/ome/trigger":
            self._send_json(200, {"status": "ok", "cases_processed": 3})
            return
        self._send_json(404, {"error": "not found"})

    def _send_json(self, status: int, payload):
        encoded = json.dumps(payload).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(encoded)))
        self.end_headers()
        self.wfile.write(encoded)

    def log_message(self, format, *args):  # noqa: A002
        return


class EverosV2ClientTests(unittest.TestCase):
    def test_resolve_everos_api_targets_and_ssrf_guards(self):
        bare = everos_client.resolve_everos_api_targets("http://everos:8888/")
        self.assertTrue(bare["valid"])
        self.assertEqual(bare["baseUrl"], "http://everos:8888")
        self.assertEqual(bare["apiBase"], "http://everos:8888/api/v2")
        self.assertEqual(bare["healthCandidates"][0], "http://everos:8888/health")

        v2 = everos_client.resolve_everos_api_targets("http://everos:8888/api/v2/")
        self.assertTrue(v2["valid"])
        self.assertEqual(v2["apiBase"], "http://everos:8888/api/v2")
        self.assertEqual(v2["healthCandidates"][0], "http://everos:8888/health")

        for bad in (
            "http://169.254.169.254/latest",
            "http://metadata.google.internal",
            "http://user:pass@everos:8888",
            "file:///etc/passwd",
        ):
            self.assertFalse(everos_client.resolve_everos_api_targets(bad)["valid"], bad)

    def test_live_http_calls_and_normalizers(self):
        _MockEverosV2Handler.calls = []
        server = http.server.ThreadingHTTPServer(("127.0.0.1", 0), _MockEverosV2Handler)
        port = server.server_address[1]
        thread = threading.Thread(target=server.serve_forever, daemon=True)
        thread.start()
        try:
            url = f"http://127.0.0.1:{port}"
            health = asyncio.run(everos_client.probe_everos_daemon_health(url))
            self.assertTrue(health["reachable"])
            self.assertEqual(health["apiBase"], f"{url}/api/v2")

            mems = asyncio.run(everos_client.fetch_remote_memories(url))
            self.assertIsNotNone(mems)
            self.assertEqual(mems["memories"][0]["id"], "py-mem-1")

            tasks_res = asyncio.run(everos_client.call_everos_v2_api(url, "/tasks", method="GET"))
            self.assertTrue(tasks_res["ok"])
            tasks = everos_client.normalize_remote_tasks(tasks_res["data"])
            self.assertEqual(tasks[0]["id"], "py-task-1")

            skills_res = asyncio.run(
                everos_client.call_everos_v2_api(url, "/memory/get", method="POST", body={"memory_type": "agent_skill", "agent_id": "hermes-agent"})
            )
            self.assertTrue(skills_res["ok"])
            skills = everos_client.normalize_remote_skills(skills_res["data"])
            self.assertEqual(skills[0]["id"], "py-skill-1")

            recorded_paths = [(m, p) for m, p, _b in _MockEverosV2Handler.calls]
            self.assertIn(("GET", "/health"), recorded_paths)
            self.assertIn(("POST", "/api/v2/memory/get"), recorded_paths)
            self.assertIn(("GET", "/api/v2/tasks"), recorded_paths)

            everos_client.clear_everos_gateway_logs()
            report = asyncio.run(everos_client.verify_everos_endpoints(url))
            self.assertTrue(report["success"])
            self.assertEqual(report["overallStatus"], "healthy")
            self.assertEqual(report["reachableCount"], 5)
            self.assertEqual(report["totalEndpoints"], 5)
            self.assertIsInstance(report["avgLatencyMs"], int)

            logs = everos_client.list_everos_gateway_logs(limit=20)
            self.assertEqual(logs["totalCount"], 5)
            everos_client.record_everos_gateway_event({
                "method": "POST",
                "endpointPath": "/api/v2/memory/search",
                "targetUrl": f"{url}/api/v2/memory/search",
                "operation": "memory_search",
                "ok": True,
                "status": 200,
                "latencyMs": 14,
                "requestPayload": {"api_key": "sk-secret-key", "query": "probe"},
                "responsePayload": {"token": "Bearer secret-jwt"},
                "error": None,
            })
            filtered = everos_client.list_everos_gateway_logs(search="probe")
            self.assertEqual(filtered["logs"][0]["requestPayload"]["api_key"], "[REDACTED]")
            self.assertEqual(filtered["logs"][0]["responsePayload"]["token"], "[REDACTED]")
            cleared = everos_client.clear_everos_gateway_logs()
            self.assertGreaterEqual(cleared, 6)
        finally:
            server.shutdown()
            server.server_close()


if __name__ == "__main__":
    unittest.main()
