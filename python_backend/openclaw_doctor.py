"""Run OpenClaw doctor independently of a failing gateway container."""

from __future__ import annotations

import os
import secrets
import tarfile
import threading
import time
from pathlib import Path
from typing import Any, Callable

from docker.types import Mount

from openclaw_repair import CONFIG_DIR, CONFIG_NAME, HOST_CONFIG_DIR, _filesystem_changes


_lock = threading.Lock()
_pending: dict[str, Any] | None = None


class PendingDoctorReviewError(Exception):
    pass


def _environment(config: dict) -> dict[str, str]:
    return dict(item.split("=", 1) for item in config.get("Env", []) if "=" in item)


def _mounts(attrs: dict) -> list:
    result = []
    for mount in attrs.get("Mounts", []):
        kind = mount.get("Type")
        if kind not in ("bind", "volume"):
            raise RuntimeError(f"Unsupported OpenClaw mount type: {kind}.")
        source = mount.get("Name") if kind == "volume" else mount.get("Source")
        if not source or not mount.get("Destination"):
            raise RuntimeError("Cannot reproduce an OpenClaw mount.")
        result.append(Mount(target=mount["Destination"], source=source,
                            type=kind, read_only=not mount.get("RW", False)))
    return result


def _backup(container: Any, backup_dir: str) -> str:
    attrs = container.attrs
    env = _environment(attrs.get("Config", {}))
    if env.get("OPENCLAW_STATE_DIR") != str(CONFIG_DIR) or env.get("OPENCLAW_CONFIG_PATH") != str(CONFIG_DIR / CONFIG_NAME):
        raise RuntimeError("OpenClaw must explicitly use the shared home for its state and config; backup was not created.")
    mounts = attrs.get("Mounts", [])
    if not any(m.get("Type") == "bind" and m.get("Destination") == str(CONFIG_DIR)
               and m.get("Source") == str(HOST_CONFIG_DIR) and m.get("RW") for m in mounts):
        raise RuntimeError("Cannot verify the writable OpenClaw home mount.")
    if any(str(m.get("Destination", "")).startswith(str(CONFIG_DIR) + "/") for m in mounts):
        raise RuntimeError("Nested mounts in the OpenClaw home cannot be backed up safely.")
    if not os.path.samefile(CONFIG_DIR, HOST_CONFIG_DIR):
        raise RuntimeError("ClawDock does not share the OpenClaw home mount.")
    if (CONFIG_DIR / CONFIG_NAME).is_symlink():
        raise RuntimeError("The OpenClaw configuration is a symbolic link; its target cannot be backed up safely.")
    directory = Path(backup_dir) / "openclaw-doctor-backups"
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    if directory.resolve().is_relative_to(CONFIG_DIR.resolve()):
        raise RuntimeError("The backup directory must be outside the OpenClaw home.")
    path = directory / f"openclaw-{int(time.time())}-{secrets.token_hex(4)}.tar.gz"
    fd = os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600)
    try:
        with os.fdopen(fd, "wb") as file, tarfile.open(fileobj=file, mode="w:gz", dereference=False) as archive:
            archive.add(CONFIG_DIR, arcname="openclaw")
    except Exception:
        path.unlink(missing_ok=True)
        raise
    return str(path)


def _run(manager: Any, live: Any, command: list[str], mounts: list) -> str:
    config = live.attrs.get("Config", {})
    failures = []
    for attempt in range(2):
        temporary = None
        try:
            temporary = manager.client.containers.create(
                image=live.image.id,
                entrypoint="node",
                command=["/app/openclaw.mjs", *command],
                working_dir=config.get("WorkingDir") or "/app",
                user=config.get("User") or None,
                environment=_environment(config),
                mounts=mounts,
                network_disabled=True,
                stdin_open=False,
            )
            temporary.start()
            status = temporary.wait(timeout=300).get("StatusCode")
            output = temporary.logs(stdout=True, stderr=True).decode("utf-8", errors="replace")
            if status == 0:
                return output
            failures.append(f"Attempt {attempt + 1} exited {status}:\n{output}")
        except Exception as exc:
            failures.append(f"Attempt {attempt + 1} failed: {exc}")
        finally:
            if temporary is not None:
                temporary.remove(force=True)
    raise RuntimeError("\n".join(failures))


def preview(manager: Any, backup_dir: str) -> dict:
    global _pending
    with _lock:
        if _pending is not None:
            raise RuntimeError("A doctor review is already pending; approve or cancel it first.")
        if not manager._validate_docker_client() or not manager.client:
            raise RuntimeError("Docker is unavailable.")
        live = manager._find_sdk_container("openclaw")
        if live is None:
            raise RuntimeError("OpenClaw container was not found.")
        live.reload()
        attrs = live.attrs
        mounts = _mounts(attrs)
        config = attrs.get("Config", {})
        if config.get("WorkingDir") != "/app" or config.get("Cmd", [])[:2] != ["node", "openclaw.mjs"]:
            raise RuntimeError("The OpenClaw container uses an unsupported executable; doctor was not run.")
        if any(m.get("Destination") in ("/app", "/usr", "/usr/local")
               or str(m.get("Destination", "")).startswith("/app/")
               for m in attrs.get("Mounts", [])):
            raise RuntimeError("OpenClaw's application is externally mounted; doctor cannot verify its executable.")
        changes = _filesystem_changes(manager.client.api, live.id)
        if any(item.get("Path", "") == "/app" or item.get("Path", "").startswith("/app/") for item in changes):
            raise RuntimeError("OpenClaw's application differs from its image; doctor was not run.")
        status = attrs.get("State", {}).get("Status")
        if status not in ("running", "restarting", "exited", "created"):
            raise RuntimeError(f"OpenClaw container state {status!r} is not supported for doctor.")
        was_running = status in ("running", "restarting")
        if was_running:
            live.stop(timeout=10)
        backup = None
        try:
            backup = _backup(live, backup_dir)
            output = _run(manager, live, ["doctor", "--json"], mounts)
        except Exception as exc:
            backup_message = f"Backup: {backup}" if backup else "No complete backup was created."
            raise RuntimeError(f"{exc}\nThe gateway was left stopped. {backup_message}") from exc
        token = secrets.token_urlsafe(32)
        _pending = {"token": token, "container_id": live.id, "image_id": live.image.id,
                    "was_running": was_running, "backup": backup, "mounts": mounts, "output": output}
        return {"token": token, "backup": backup, "output": output}


def current() -> dict | None:
    with _lock:
        if _pending is None:
            return None
        return {key: _pending[key] for key in ("token", "backup", "output")}


def run_without_pending_review(operation: Callable[[], dict[str, Any]]) -> dict[str, Any]:
    if not _lock.acquire(blocking=False):
        raise PendingDoctorReviewError("An OpenClaw doctor or update operation is already in progress.")
    try:
        if _pending is not None:
            raise PendingDoctorReviewError("Finish or cancel the pending OpenClaw doctor review before updating.")
        return operation()
    finally:
        _lock.release()


def apply(manager: Any, token: str, confirmed: bool) -> dict:
    global _pending
    with _lock:
        if not confirmed or not _pending or not secrets.compare_digest(_pending["token"], token):
            raise RuntimeError("Approve the current doctor report before applying fixes.")
        pending = _pending
        _pending = None
        try:
            live = manager.client.containers.get(pending["container_id"])
            live.reload()
            if live.attrs.get("State", {}).get("Status") not in ("exited", "created") or live.image.id != pending["image_id"]:
                raise RuntimeError("Gateway state or image changed after the report; no fix was run.")
            output = _run(manager, live, ["doctor", "--fix", "--non-interactive"], pending["mounts"])
        except Exception as exc:
            raise RuntimeError(f"{exc}\nCheck the gateway state. Backup: {pending['backup']}") from exc
        if pending["was_running"]:
            try:
                live.start()
            except Exception as exc:
                raise RuntimeError(f"Doctor completed but the gateway could not start: {exc}\n{output}") from exc
        return {"output": output, "backup": pending["backup"],
                "message": "Doctor completed; the gateway was started." if pending["was_running"]
                else "Doctor completed; the gateway remains stopped."}


def cancel(manager: Any, token: str) -> dict:
    global _pending
    with _lock:
        if not _pending or not secrets.compare_digest(_pending["token"], token):
            raise RuntimeError("No matching doctor review is pending.")
        pending = _pending
        live = manager.client.containers.get(pending["container_id"])
        live.reload()
        if pending["was_running"] and live.attrs.get("State", {}).get("Status") == "exited":
            live.start()
        _pending = None
        return {"message": "Doctor fix cancelled.", "backup": pending["backup"]}
