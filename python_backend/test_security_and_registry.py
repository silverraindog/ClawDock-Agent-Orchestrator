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

if __name__ == "__main__":
    unittest.main()
