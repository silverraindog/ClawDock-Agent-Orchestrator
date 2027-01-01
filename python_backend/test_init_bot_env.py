"""Unit tests for bot .env initialization and routes_agents EverOS user ID helper."""

from __future__ import annotations

import ast
import os
import stat
import sys
import tempfile
import unittest
from pathlib import Path
from unittest import mock

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

import conftest  # noqa: E402
import init_bot_env  # noqa: E402


def _load_routes_agents_user_id_helper():
    source = (BACKEND_DIR / "routes_agents.py").read_text(encoding="utf-8")
    tree = ast.parse(source)
    namespace = {"Dict": dict}
    for node in tree.body:
        if (
            isinstance(node, ast.AnnAssign)
            and isinstance(node.target, ast.Name)
            and node.target.id == "_EVEROS_USER_ID_BY_AGENT"
        ):
            exec(compile(ast.Module(body=[node], type_ignores=[]), "routes_agents.py", "exec"), namespace)
        elif isinstance(node, ast.FunctionDef) and node.name == "_resolve_everos_user_id_py":
            exec(compile(ast.Module(body=[node], type_ignores=[]), "routes_agents.py", "exec"), namespace)
    return namespace["_resolve_everos_user_id_py"]


class TestInitBotEnvAndUserIdHelper(unittest.TestCase):
    def test_creates_missing_bot_env_files_without_overwriting_existing(self) -> None:
        with tempfile.TemporaryDirectory(prefix="clawdock-bot-env-") as tmp:
            existing_dir = Path(tmp) / "openclaw"
            existing_dir.mkdir(parents=True)
            existing_env = existing_dir / ".env"
            existing_env.write_text(
                "EVEROS_BASE_URL=http://custom-everos:9999\nEVEROS_USER_ID=custom-oc\n",
                encoding="utf-8",
            )

            created = init_bot_env.ensure_bot_env_files(
                home_root=tmp, default_url="http://everos:8888/"
            )
            self.assertEqual(len(created), 3)

            for bot_dir, user_id in (
                ("hermes-agent", "hermes"),
                ("zeroclaw", "zeroclaw"),
                ("picoclaw", "picoclaw"),
            ):
                env_path = Path(tmp) / bot_dir / ".env"
                content = env_path.read_text(encoding="utf-8")
                self.assertIn("EVEROS_BASE_URL=http://everos:8888\n", content)
                self.assertIn(f"EVEROS_USER_ID={user_id}\n", content)
                self.assertEqual(stat.S_IMODE(env_path.stat().st_mode), 0o600)

            self.assertEqual(
                existing_env.read_text(encoding="utf-8"),
                "EVEROS_BASE_URL=http://custom-everos:9999\nEVEROS_USER_ID=custom-oc\n",
            )
            self.assertEqual(
                init_bot_env.ensure_bot_env_files(home_root=tmp, default_url="http://everos:8888"),
                [],
            )

    def test_respects_env_var_overrides_and_pytest_hook(self) -> None:
        with tempfile.TemporaryDirectory(prefix="clawdock-env-override-") as tmp:
            with mock.patch.dict(
                os.environ,
                {
                    "CLAWDOCK_HOME_ROOT": tmp,
                    "EVEROS_BASE_URL": "http://everos-env:7777/",
                },
                clear=False,
            ):
                conftest.pytest_configure(None)

            for bot_dir, user_id in init_bot_env.DEFAULT_BOT_ENV_TARGETS:
                content = (Path(tmp) / bot_dir / ".env").read_text(encoding="utf-8")
                self.assertIn("EVEROS_BASE_URL=http://everos-env:7777\n", content)
                self.assertIn(f"EVEROS_USER_ID={user_id}\n", content)

    def test_routes_agents_defines_resolve_everos_user_id_py(self) -> None:
        resolve_fn = _load_routes_agents_user_id_helper()
        self.assertEqual(resolve_fn("hermes-agent"), "hermes")
        self.assertEqual(resolve_fn("hermes"), "hermes")
        self.assertEqual(resolve_fn("zeroclaw"), "zeroclaw")
        self.assertEqual(resolve_fn("openclaw"), "openclaw")
        self.assertEqual(resolve_fn("picoclaw"), "picoclaw")
        self.assertEqual(resolve_fn("custom-agent"), "custom")
        self.assertEqual(resolve_fn("  Hermes-Agent  "), "hermes")
        self.assertEqual(resolve_fn(""), "hermes")

    def test_main_defines_save_persistent_state_and_parity_routes(self) -> None:
        main_src = (BACKEND_DIR / "main.py").read_text(encoding="utf-8")
        self.assertIn("def save_persistent_state(", main_src)
        self.assertIn("def _restore_agent_runtime_state(", main_src)
        self.assertIn("_restore_agent_runtime_state()", main_src)

        env_src = (BACKEND_DIR / "env_files.py").read_text(encoding="utf-8")
        self.assertIn('PREFIX + "/drift"', env_src)
        self.assertIn('PREFIX + "/drift/repair"', env_src)
        self.assertLess(
            env_src.index('PREFIX + "/drift/repair"'),
            env_src.index('PREFIX + "/{file_id}"'),
        )

        parity_src = (BACKEND_DIR / "routes_parity.py").read_text(encoding="utf-8")
        self.assertIn('"/api/parity/status"', parity_src)


if __name__ == "__main__":
    unittest.main()
