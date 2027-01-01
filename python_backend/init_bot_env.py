#!/usr/bin/env python3
"""Initialize default per-bot `.env` files under `data/bots-home/<agent>/.env`.

Pure Python standard library implementation so it can run before application
dependencies are installed, before pytest execution, and at container start.

Idempotent and non-destructive: existing `.env` files are never overwritten.
"""

from __future__ import annotations

import argparse
import os
import sys
from pathlib import Path
from typing import List, Optional, Sequence, Tuple

DEFAULT_BOT_ENV_TARGETS: Tuple[Tuple[str, str], ...] = (
    ("hermes-agent", "hermes"),
    ("zeroclaw", "zeroclaw"),
    ("openclaw", "openclaw"),
    ("picoclaw", "picoclaw"),
)


def _resolve_home_root(home_root: Optional[os.PathLike[str] | str]) -> Path:
    if home_root:
        return Path(home_root).resolve()
    env_root = os.environ.get("CLAWDOCK_HOME_ROOT", "").strip()
    if env_root:
        return Path(env_root).resolve()
    return (Path.cwd() / "data" / "bots-home").resolve()


def _resolve_default_url(default_url: Optional[str]) -> str:
    raw = (
        default_url
        or os.environ.get("EVEROS_BASE_URL")
        or os.environ.get("EVEROS_URL")
        or "http://everos:8888"
    )
    cleaned = raw.strip().rstrip("/")
    return cleaned or "http://everos:8888"


def _build_env_content(agent_dir: str, user_id: str, default_url: str) -> str:
    lines = (
        "MEMORY_BACKEND=everos",
        f"EVEROS_URL={default_url}",
        f"EVEROS_ENDPOINT={default_url}",
        f"EVEROS_BASE_URL={default_url}",
        f"EVEROS_USER_ID={user_id}",
        f"EVEROS_STORAGE_DIR=/data/everos/memories/{agent_dir}",
        "EVEROS_HYBRID_MRAG_ALPHA=0.6",
    )
    return "\n".join(lines) + "\n"


def ensure_bot_env_files(
    home_root: Optional[os.PathLike[str] | str] = None,
    default_url: Optional[str] = None,
    *,
    best_effort: bool = False,
) -> List[str]:
    """Ensure every managed bot directory has a default `.env` file.

    Creates missing files atomically with mode ``0o600`` and never overwrites
    existing files. Returns absolute paths of newly created `.env` files.
    """
    resolved_root = _resolve_home_root(home_root)
    resolved_url = _resolve_default_url(default_url)
    created: List[str] = []

    for agent_dir, user_id in DEFAULT_BOT_ENV_TARGETS:
        env_path = resolved_root / agent_dir / ".env"
        if env_path.exists():
            continue
        try:
            env_path.parent.mkdir(parents=True, exist_ok=True, mode=0o750)
            payload = _build_env_content(agent_dir, user_id, resolved_url).encode("utf-8")
            fd = os.open(str(env_path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
            with os.fdopen(fd, "wb") as env_file:
                env_file.write(payload)
            created.append(str(env_path))
        except FileExistsError:
            continue
        except OSError as exc:
            if best_effort:
                print(
                    f"[init-bot-env] Skipping {env_path} ({exc})",
                    file=sys.stderr,
                )
                continue
            raise

    return created


def _parse_args(argv: Optional[Sequence[str]] = None) -> argparse.Namespace:
    parser = argparse.ArgumentParser(
        description="Create missing default per-bot .env files under data/bots-home/*."
    )
    parser.add_argument(
        "--home-root",
        default=None,
        help="Target directory containing bot subdirectories (defaults to CLAWDOCK_HOME_ROOT or ./data/bots-home).",
    )
    parser.add_argument(
        "--everos-url",
        default=None,
        help="Default EverOS base URL (defaults to EVEROS_BASE_URL, EVEROS_URL, or http://everos:8888).",
    )
    parser.add_argument(
        "--best-effort",
        action="store_true",
        help="Log and continue if a target directory is read-only or not writable.",
    )
    return parser.parse_args(argv)


def main(argv: Optional[Sequence[str]] = None) -> int:
    args = _parse_args(argv)
    created = ensure_bot_env_files(
        home_root=args.home_root,
        default_url=args.everos_url,
        best_effort=args.best_effort,
    )
    if created:
        cwd = Path.cwd().resolve()
        display_paths = []
        for entry in created:
            try:
                display_paths.append(str(Path(entry).relative_to(cwd)))
            except ValueError:
                display_paths.append(entry)
        print(
            f"[init-bot-env] Created {len(created)} default bot .env file(s): "
            + ", ".join(display_paths)
        )
    else:
        print("[init-bot-env] All default bot .env files already exist.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
