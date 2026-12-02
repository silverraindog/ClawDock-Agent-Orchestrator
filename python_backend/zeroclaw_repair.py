"""Preview ZeroClaw configuration migrations without touching the live file."""

import difflib
import hashlib
import json
import os
import secrets
import stat
import tempfile
import threading
import time
import tarfile
from pathlib import Path
from typing import Any, Dict

from docker.errors import DockerException
from requests.exceptions import RequestException

try:
    import tomllib
except ModuleNotFoundError:
    import tomli as tomllib


CONFIG_DIR = Path("/home/zeroclaw")
HOST_CONFIG_DIR = Path("/opt/bots/home/zeroclaw")
MAX_CONFIG_BYTES = 2 * 1024 * 1024
PREVIEW_TTL = 600
_previews: Dict[str, Dict[str, Any]] = {}
_lock = threading.Lock()


class RepairError(Exception):
    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.status = status


def _read_file(path: Path) -> bytes:
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
        with os.fdopen(fd, "rb") as file:
            if not stat.S_ISREG(os.fstat(file.fileno()).st_mode):
                raise RepairError("The configuration must be a regular file.")
            content = file.read(MAX_CONFIG_BYTES + 1)
    except OSError as exc:
        raise RepairError(f"Cannot read {path.name}: {exc}", 500) from exc
    if len(content) > MAX_CONFIG_BYTES:
        raise RepairError("Configuration exceeds the 2 MiB limit.")
    return content


def _sync_directory(path: Path) -> None:
    fd = os.open(path, os.O_RDONLY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def read_source(name: str) -> Dict[str, Any]:
    if not name.startswith("config.toml") or any(c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-" for c in name):
        raise RepairError("Choose a config.toml file or backup in the ZeroClaw home directory.")
    content = _read_file(CONFIG_DIR / name)
    try:
        text = content.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise RepairError("The configuration is not UTF-8.") from exc
    return {"name": name, "content": text}


def list_sources() -> list:
    try:
        return sorted(
            item.name for item in CONFIG_DIR.iterdir()
            if item.name.startswith("config.toml") and item.is_file() and not item.is_symlink()
        )
    except OSError as exc:
        raise RepairError(f"Cannot list ZeroClaw configuration files: {exc}", 500) from exc


def _run_isolated(manager: Any, content: bytes) -> bytes:
    if not manager._validate_docker_client() or not manager.client:
        raise RepairError("Docker is unavailable; no migration was run.", 503)
    live = manager._find_sdk_container("zeroclaw")
    if live is None or live.status != "running":
        raise RepairError("A running ZeroClaw container is required for migration preview.", 503)
    mounts = live.attrs.get("Mounts", [])
    if not any(m.get("Destination") == "/home/zeroclaw" and m.get("Source") == str(HOST_CONFIG_DIR) for m in mounts):
        raise RepairError("The ZeroClaw home mount does not match the ClawDock configuration mount.")
    try:
        if not os.path.samefile(CONFIG_DIR, HOST_CONFIG_DIR):
            raise RepairError("ClawDock cannot verify that it shares ZeroClaw's home mount.")
    except OSError as exc:
        raise RepairError(f"Cannot verify the shared ZeroClaw home mount: {exc}", 500) from exc

    def executable_hash(container: Any) -> bytes:
        chunks, metadata = container.get_archive("/usr/local/bin/zeroclaw")
        if metadata.get("size", 0) > 256 * 1024 * 1024:
            raise RepairError("ZeroClaw executable is unexpectedly large.", 502)
        with tempfile.TemporaryFile() as archive_file:
            for chunk in chunks:
                archive_file.write(chunk)
            archive_file.seek(0)
            with tarfile.open(fileobj=archive_file, mode="r:") as archive:
                member = archive.next()
                if member is None or not member.isfile():
                    raise RepairError("Cannot verify the ZeroClaw executable.", 502)
                executable = archive.extractfile(member)
                if executable is None:
                    raise RepairError("Cannot verify the ZeroClaw executable.", 502)
                digest = hashlib.sha256()
                for block in iter(lambda: executable.read(1024 * 1024), b""):
                    digest.update(block)
                return digest.digest()

    version_exit, version_output = live.exec_run(["/usr/local/bin/zeroclaw", "--version"])
    if version_exit != 0:
        raise RepairError("Could not identify the running ZeroClaw executable.", 502)
    expected_version = bytes(version_output).strip()
    expected_hash = executable_hash(live)
    image = live.image.id

    with tempfile.TemporaryDirectory(prefix=".clawdock-repair-", dir=CONFIG_DIR) as directory:
        stage = Path(directory)
        os.chmod(stage, 0o700)
        (stage / "config.toml").write_bytes(content)
        os.chmod(stage / "config.toml", 0o600)
        host_stage = HOST_CONFIG_DIR / stage.name

        def run(args: list, verify_executable: bool = False) -> bytes:
            container = manager.client.containers.create(
                image=image,
                entrypoint="/usr/local/bin/zeroclaw",
                command=args,
                user=f"{os.geteuid()}:{os.getegid()}",
                network_disabled=True,
                read_only=True,
                tmpfs={"/tmp": "rw,noexec,nosuid,size=64m"},
                environment={"HOME": "/tmp"},
                volumes={str(host_stage): {"bind": "/config", "mode": "rw"}},
            )
            try:
                if verify_executable and executable_hash(container) != expected_hash:
                    raise RepairError("The isolated image does not contain the running ZeroClaw executable.", 409)
                container.start()
                result = container.wait(timeout=60)
                output = container.logs(stdout=True, stderr=False)
                if result.get("StatusCode") != 0:
                    stderr = container.logs(stdout=False, stderr=True)
                    raise RepairError(
                        f"ZeroClaw command failed: {(output + stderr).decode('utf-8', errors='replace')}",
                        422,
                    )
                return output
            finally:
                container.remove(force=True)

        if run(["--version"], verify_executable=True).strip() != expected_version:
            raise RepairError("The isolated image does not match the running ZeroClaw version.", 409)

        def migrate() -> Dict[str, Any]:
            output = run(["--config-dir", "/config", "config", "migrate", "--json"])
            try:
                result = json.loads(output)
            except (UnicodeDecodeError, json.JSONDecodeError) as exc:
                raise RepairError("ZeroClaw did not return a valid migration report.", 502) from exc
            if not isinstance(result, dict):
                raise RepairError("ZeroClaw returned an unexpected migration report.", 502)
            return result

        migrate()
        validation = migrate()
        if validation.get("migrated") is not False or validation.get("valid") is not True:
            raise RepairError(f"ZeroClaw did not validate the migrated configuration: {validation.get('error') or 'unexpected report'}", 422)
        return _read_file(stage / "config.toml")


def preview(manager: Any, text: str) -> Dict[str, Any]:
    try:
        content = text.encode("utf-8")
        parsed = tomllib.loads(text)
    except (UnicodeEncodeError, tomllib.TOMLDecodeError) as exc:
        raise RepairError(f"Invalid TOML: {exc}") from exc
    if len(content) > MAX_CONFIG_BYTES:
        raise RepairError("Configuration exceeds the 2 MiB limit.")
    version = parsed.get("schema_version")
    if "schema_version" in parsed and (isinstance(version, bool) or not isinstance(version, int) or version < 1):
        raise RepairError("schema_version must be a positive integer.")

    original = _read_file(CONFIG_DIR / "config.toml")
    try:
        candidate = _run_isolated(manager, content)
    except (DockerException, RequestException, OSError, tarfile.TarError) as exc:
        raise RepairError(f"Could not run isolated ZeroClaw preview: {exc}", 502) from exc
    try:
        old_text = original.decode("utf-8")
        candidate_text = candidate.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise RepairError("Configuration is not UTF-8.") from exc
    token = None
    if version is not None:
        token = secrets.token_urlsafe(32)
        now = time.monotonic()
        with _lock:
            for key in list(_previews):
                if _previews[key]["expires"] <= now:
                    _previews.pop(key)["timer"].cancel()
            if len(_previews) >= 20:
                raise RepairError("Too many pending previews; wait for them to expire.", 429)

            def expire() -> None:
                with _lock:
                    _previews.pop(token, None)

            timer = threading.Timer(PREVIEW_TTL, expire)
            timer.daemon = True
            _previews[token] = {
                "original_hash": hashlib.sha256(original).digest(),
                "candidate": candidate,
                "expires": now + PREVIEW_TTL,
                "timer": timer,
            }
            timer.start()
    return {
        "token": token,
        "diff": "".join(difflib.unified_diff(
            old_text.splitlines(keepends=True), candidate_text.splitlines(keepends=True),
            fromfile="live/config.toml", tofile="preview/config.toml",
        )),
        "changed": original != candidate,
        "expiresInSeconds": PREVIEW_TTL,
        "warning": (
            "The source has no schema_version. This diagnostic can assume an older layout and reshape settings. "
            "Determine and set the original version before creating an applicable preview."
            if version is None else None
        ),
    }


def apply(token: str) -> Dict[str, str]:
    with _lock:
        saved = _previews.pop(token, None)
        if not saved or saved["expires"] <= time.monotonic():
            raise RepairError("Preview expired or was already used; create another preview.", 409)
        saved["timer"].cancel()
        path = CONFIG_DIR / "config.toml"
        original = _read_file(path)
        if hashlib.sha256(original).digest() != saved["original_hash"]:
            raise RepairError("The live configuration changed since preview; create another preview.", 409)
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode):
            raise RepairError("The live configuration must be a regular file.")
        if info.st_uid != os.geteuid():
            raise RepairError("The live configuration is not owned by ClawDock's user; refusing to replace it.")
        backup = CONFIG_DIR / f"config.toml.clawdock-{secrets.token_hex(8)}.backup"
        temporary = None
        try:
            fd = os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, "wb") as file:
                file.write(original)
                file.flush()
                os.fsync(file.fileno())
            _sync_directory(CONFIG_DIR)
            fd, temporary = tempfile.mkstemp(prefix=".clawdock-config-", dir=CONFIG_DIR)
            with os.fdopen(fd, "wb") as file:
                os.fchown(file.fileno(), info.st_uid, info.st_gid)
                os.fchmod(file.fileno(), stat.S_IMODE(info.st_mode))
                file.write(saved["candidate"])
                file.flush()
                os.fsync(file.fileno())
            if _read_file(path) != original:
                raise RepairError("The live configuration changed during apply; the backup was retained.", 409)
            os.replace(temporary, path)
            temporary = None
            _sync_directory(CONFIG_DIR)
        except OSError as exc:
            raise RepairError(f"Could not apply configuration; check the live file and backup {backup.name}: {exc}", 500) from exc
        finally:
            if temporary is not None:
                os.unlink(temporary)
        return {"backup": str(backup), "message": "Configuration applied. ZeroClaw was not restarted."}
