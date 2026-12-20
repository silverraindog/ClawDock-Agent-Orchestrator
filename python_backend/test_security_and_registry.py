import unittest
import os
import tempfile
import json
import sys
from unittest.mock import MagicMock

# Stub external dependencies if running in minimal environment without fastapi
for mod in [
    "fastapi",
    "fastapi.responses",
    "fastapi.middleware.cors",
    "starlette",
    "starlette.responses",
    "httpx",
    "docker",
    "yaml",
    "requests",
]:
    if mod not in sys.modules:
        sys.modules[mod] = MagicMock()

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from security_helpers import validate_proxy_target_url, parse_cors_origins
from security_middleware import (
    resolve_request_id,
    apply_security_headers,
    parse_rate_limit_config,
    InMemoryRateLimiter,
    redact_sensitive_string,
    redact_sensitive_data,
)
from registry_checks import parse_image_ref, normalize_digest, check_single_agent_update
import routes_everos

class TestSecurityAndRegistry(unittest.TestCase):
    def test_validate_proxy_target_url(self):
        # Valid public URLs and local/LAN
        ok, _, _ = validate_proxy_target_url("https://api.openai.com/v1/chat")
        self.assertTrue(ok)
        ok, _, _ = validate_proxy_target_url("http://localhost:11434/api/tags")
        self.assertTrue(ok)
        ok, _, _ = validate_proxy_target_url("http://192.168.1.50:11434/")
        self.assertTrue(ok)

        # Blocked metadata / cloud endpoints
        ok, _, _ = validate_proxy_target_url("http://169.254.169.254/latest/meta-data")
        self.assertFalse(ok)
        ok, _, _ = validate_proxy_target_url("http://metadata.google.internal/")
        self.assertFalse(ok)
        ok, _, _ = validate_proxy_target_url("http://[::ffff:169.254.169.254]/")
        self.assertFalse(ok)
        ok, _, _ = validate_proxy_target_url("http://[fe80::1]/")
        self.assertFalse(ok)
        ok, _, _ = validate_proxy_target_url("http://[fd00:ec2::254]/")
        self.assertFalse(ok)

        # Blocked obfuscated IPs (decimal 2852039166 = 169.254.169.254)
        ok, _, _ = validate_proxy_target_url("http://2852039166/")
        self.assertFalse(ok)
        ok, _, _ = validate_proxy_target_url("http://0xa9fea9fe/")
        self.assertFalse(ok)

        # Blocked file/ftp schemes and embedded credentials
        ok, _, _ = validate_proxy_target_url("file:///etc/passwd")
        self.assertFalse(ok)
        ok, _, _ = validate_proxy_target_url("ftp://api.openai.com/")
        self.assertFalse(ok)
        ok, _, _ = validate_proxy_target_url("https://user:pass@api.openai.com/")
        self.assertFalse(ok)

    def test_parse_cors_origins(self):
        origins, allow_creds = parse_cors_origins("*")
        self.assertEqual(origins, ["*"])
        self.assertFalse(allow_creds)

        origins2, allow_creds2 = parse_cors_origins("http://localhost:3000, https://example.com")
        self.assertEqual(len(origins2), 2)
        self.assertTrue(allow_creds2)

    def test_parse_image_ref(self):
        ref1 = parse_image_ref("docker.io/nousresearch/hermes-agent:latest")
        self.assertEqual(ref1.registry, "registry-1.docker.io")
        self.assertEqual(ref1.repository, "nousresearch/hermes-agent")
        self.assertEqual(ref1.tag, "latest")

        ref2 = parse_image_ref("sipeed/picoclaw:launcher")
        self.assertEqual(ref2.registry, "registry-1.docker.io")
        self.assertEqual(ref2.repository, "sipeed/picoclaw")
        self.assertEqual(ref2.tag, "launcher")

    def test_everos_disk_persistence(self):
        with tempfile.TemporaryDirectory() as tmpdir:
            os.environ["EVEROS_DATA_DIR"] = tmpdir
            routes_everos.reload_state_from_disk()

            # Test writing a memory
            routes_everos._memories_store.append({"id": "mem_test", "content": "hello disk"})
            routes_everos._save_state()

            # Verify state.json was written
            state_file = os.path.join(tmpdir, "state.json")
            self.assertTrue(os.path.exists(state_file))

            # Reload state and verify persistence
            routes_everos.reload_state_from_disk()
            self.assertTrue(any(m.get("id") == "mem_test" for m in routes_everos._memories_store))

    def test_request_id_and_security_headers(self):
        self.assertEqual(resolve_request_id("req-valid_1.2"), "req-valid_1.2")
        bad = resolve_request_id("evil\r\nSet-Cookie: a=1")
        self.assertNotIn("\r", bad)
        self.assertNotEqual(bad, "evil\r\nSet-Cookie: a=1")
        self.assertEqual(len(bad), 36)

        headers = {}
        apply_security_headers(headers, "req-1", is_https=False)
        self.assertEqual(headers["X-Request-Id"], "req-1")
        self.assertEqual(headers["X-Content-Type-Options"], "nosniff")
        self.assertEqual(headers["Referrer-Policy"], "strict-origin-when-cross-origin")
        self.assertIn("camera=()", headers["Permissions-Policy"])
        self.assertEqual(headers["X-DNS-Prefetch-Control"], "off")
        self.assertFalse(any(k.lower() == "x-frame-options" for k in headers))
        self.assertNotIn("Strict-Transport-Security", headers)

        https_headers = {}
        apply_security_headers(https_headers, "req-2", is_https=True)
        self.assertIn("max-age=", https_headers["Strict-Transport-Security"])

    def test_rate_limiter_config_exemptions_and_limits(self):
        defaults = parse_rate_limit_config({})
        self.assertEqual(defaults["window_ms"], 60_000)
        self.assertEqual(defaults["max_requests"], 600)
        self.assertEqual(defaults["proxy_max_requests"], 120)

        custom = parse_rate_limit_config(
            {"RATE_LIMIT_WINDOW_MS": "5000", "RATE_LIMIT_MAX_REQUESTS": "50", "RATE_LIMIT_PROXY_MAX_REQUESTS": "10"}
        )
        self.assertEqual(custom, {"window_ms": 5000, "max_requests": 50, "proxy_max_requests": 10})

        limiter = InMemoryRateLimiter(window_ms=10_000, max_requests=2, proxy_max_requests=1)
        ok1, h1, _ = limiter.check("GET", "/api/agents", "127.0.0.1", now=100.0)
        ok2, h2, _ = limiter.check("GET", "/api/agents", "127.0.0.1", now=101.0)
        ok3, h3, retry = limiter.check("GET", "/api/agents", "127.0.0.1", now=102.0)
        self.assertTrue(ok1 and ok2)
        self.assertFalse(ok3)
        self.assertGreaterEqual(retry, 1)
        self.assertIn("Retry-After", h3)
        self.assertEqual(h1["X-RateLimit-Limit"], "2")
        self.assertEqual(h2["X-RateLimit-Remaining"], "0")

        # Exempt paths & OPTIONS
        self.assertTrue(limiter.check("GET", "/api/health", "127.0.0.1", now=102.0)[0])
        self.assertTrue(limiter.check("GET", "/api/docker/status", "127.0.0.1", now=102.0)[0])
        self.assertTrue(limiter.check("OPTIONS", "/api/agents", "127.0.0.1", now=102.0)[0])

        # Proxy bucket is separate and stricter
        self.assertTrue(limiter.check("POST", "/api/proxy/llm", "127.0.0.1", now=102.0)[0])
        self.assertFalse(limiter.check("POST", "/api/proxy/llm", "127.0.0.1", now=102.0)[0])

        # Window expiration resets bucket
        self.assertTrue(limiter.check("GET", "/api/agents", "127.0.0.1", now=111.0)[0])
        limiter.reset()
        self.assertTrue(limiter.check("POST", "/api/proxy/llm", "127.0.0.1", now=111.0)[0])

    def test_secret_redaction_preserves_env_and_drops_unsafe_keys(self):
        raw_text = "Authorization: Bearer secretTokenValue999 key=sk-proj-1234567890abcdef?token=abc"
        redacted_text = redact_sensitive_string(raw_text)
        self.assertNotIn("secretTokenValue999", redacted_text)
        self.assertNotIn("1234567890abcdef", redacted_text)

        data = {
            "apiKey": "sk-proj-rawsecret123456",
            "tokenRef": "env:BOT_TOKEN",
            "braceRef": "${API_SECRET}",
            "webhookUrl": "https://discord.com/api/webhooks/111/secret222",
            "__proto__": {"admin": True},
            "nested": {"password": "hunter2password"},
        }
        cleaned = redact_sensitive_data(data)
        self.assertEqual(cleaned["apiKey"], "[REDACTED]")
        self.assertEqual(cleaned["tokenRef"], "env:BOT_TOKEN")
        self.assertEqual(cleaned["braceRef"], "${API_SECRET}")
        self.assertEqual(cleaned["webhookUrl"], "[REDACTED]")
        self.assertEqual(cleaned["nested"]["password"], "[REDACTED]")
        self.assertNotIn("__proto__", cleaned)

if __name__ == "__main__":
    unittest.main()
