"""Pytest configuration ensuring default bot .env files exist before tests run."""

from __future__ import annotations

import sys
from pathlib import Path

BACKEND_DIR = Path(__file__).resolve().parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

from init_bot_env import ensure_bot_env_files  # noqa: E402


def pytest_configure(config) -> None:  # noqa: ARG001
    """Ensure missing data/bots-home/*/.env files are initialized before collection."""
    ensure_bot_env_files(best_effort=True)
