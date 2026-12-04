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
import tomlkit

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


def _run_isolated(manager: Any, content: bytes, require_current: bool = False) -> bytes:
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

        try:
            first = migrate()
        except RepairError as exc:
            if require_current and exc.status == 422:
                raise RepairError(f"ZeroClaw configuration needs repair; use the Native tab's repair preview. {exc}", 409) from exc
            raise
        if require_current and (first.get("migrated") is not False or first.get("valid") is not True):
            raise RepairError("ZeroClaw configuration needs migration or repair. Use the Native tab's repair preview.", 409)
        validation = migrate()
        if validation.get("migrated") is not False or validation.get("valid") is not True:
            raise RepairError(f"ZeroClaw did not validate the migrated configuration: {validation.get('error') or 'unexpected report'}", 422)
        return _read_file(stage / "config.toml")


def preview(manager: Any, text: str, expected_hash: str | None = None, require_current: bool = False) -> Dict[str, Any]:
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
    if expected_hash is not None and hashlib.sha256(original).hexdigest() != expected_hash:
        raise RepairError("The live configuration changed; reload it before saving.", 409)
    try:
        if require_current:
            _run_isolated(manager, original, require_current=True)
            candidate = _run_isolated(manager, content, require_current=True)
        else:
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


_MODEL_FIELDS = {
    "model": ("string", "Model identifier"),
    "uri": ("string", "Base URL / endpoint"),
    "temperature": ("number", "Temperature"),
    "max_tokens": ("integer", "Max tokens"),
    "context_window": ("integer", "Context window"),
}
_CHANNEL_FIELDS = {
    "telegram": {"enabled": ("boolean", "Enabled")},
    "discord": {"enabled": ("boolean", "Enabled"), "guild_ids": ("strings", "Guild IDs")},
    "slack": {"enabled": ("boolean", "Enabled")},
}


def _form_document(content: bytes) -> tuple:
    try:
        text = content.decode("utf-8")
        document = tomlkit.parse(text)
    except (UnicodeDecodeError, ValueError) as exc:
        raise RepairError(f"Invalid ZeroClaw TOML: {exc}; use repair preview.", 409) from exc
    version = document.get("schema_version")
    if isinstance(version, bool) or not isinstance(version, int) or version < 1:
        raise RepairError("ZeroClaw configuration has no valid schema_version; use repair preview.", 409)
    agents = document.get("agents")
    if not isinstance(agents, dict) or len(agents) != 1:
        raise RepairError("ZeroClaw must have exactly one agent for form saves; use repair preview.", 409)
    agent_name = next(iter(agents))
    agent = agents[agent_name]
    reference = agent.get("model_provider") if isinstance(agent, dict) else None
    if not isinstance(reference, str) or len(reference.split(".")) != 2:
        raise RepairError("The agent's model provider is ambiguous; use repair preview.", 409)
    family, alias = reference.split(".")
    try:
        profile = document["providers"]["models"][family][alias]
    except (KeyError, TypeError):
        raise RepairError("The agent's model provider profile was not found; use repair preview.", 409)
    if not isinstance(profile, dict):
        raise RepairError("The agent's model provider profile is malformed; use repair preview.", 409)

    fields = {}
    for key, (kind, label) in _MODEL_FIELDS.items():
        fields[f"model.{key}"] = {"label": label, "type": kind, "value": profile.get(key)}
    channel_refs = agent.get("channels", [])
    if not isinstance(channel_refs, list):
        raise RepairError("The agent's channel references are malformed; use repair preview.", 409)
    seen = set()
    for ref in channel_refs:
        if not isinstance(ref, str) or len(ref.split(".")) != 2:
            raise RepairError("A channel reference is malformed; use repair preview.", 409)
        channel_type, channel_alias = ref.split(".")
        if channel_type not in _CHANNEL_FIELDS:
            continue
        if channel_type in seen:
            raise RepairError(f"Multiple {channel_type} channels are linked; use repair preview.", 409)
        seen.add(channel_type)
        try:
            channel = document["channels"][channel_type][channel_alias]
        except (KeyError, TypeError):
            raise RepairError(f"The linked {channel_type} channel was not found; use repair preview.", 409)
        if not isinstance(channel, dict):
            raise RepairError(f"The linked {channel_type} channel is malformed; use repair preview.", 409)
        for key, (kind, label) in _CHANNEL_FIELDS[channel_type].items():
            default = False if kind == "boolean" else []
            fields[f"channel.{channel_type}.{channel_alias}.{key}"] = {
                "label": f"{channel_type.title()} {label}", "type": kind,
                "value": channel.get(key, default),
            }
    return document, agent_name, reference, fields


def form() -> Dict[str, Any]:
    content = _read_file(CONFIG_DIR / "config.toml")
    document, agent, provider, fields = _form_document(content)
    profiles = {}
    for family, aliases in document["providers"]["models"].items():
        if not isinstance(aliases, dict):
            continue
        for alias, profile in aliases.items():
            if not isinstance(profile, dict) or "." in family or "." in alias:
                continue
            profiles[f"{family}.{alias}"] = {
                f"model.{key}": {"label": label, "type": kind, "value": profile.get(key)}
                for key, (kind, label) in _MODEL_FIELDS.items()
            }
    return {"revision": hashlib.sha256(content).hexdigest(), "agent": agent, "provider": provider,
            "fields": {key: value for key, value in fields.items() if not key.startswith("model.")},
            "profiles": profiles}


def save_form(manager: Any, revision: str, changes: Dict[str, Any], provider: str | None = None) -> Dict[str, str]:
    content = _read_file(CONFIG_DIR / "config.toml")
    if hashlib.sha256(content).hexdigest() != revision:
        raise RepairError("The live configuration changed; reload it before saving.", 409)
    document, agent, current_provider, fields = _form_document(content)
    provider = current_provider if provider is None else provider
    if not isinstance(provider, str) or len(provider.split(".")) != 2:
        raise RepairError("Invalid model provider profile.")
    family, alias = provider.split(".")
    try:
        target_profile = document["providers"]["models"][family][alias]
    except (KeyError, TypeError):
        raise RepairError("The selected model provider profile was not found.")
    if not isinstance(target_profile, dict):
        raise RepairError("The selected model provider profile is malformed.")
    if not changes and provider == current_provider:
        raise RepairError("No changes to save.")
    if provider != current_provider:
        document["agents"][agent]["model_provider"] = provider
    for key, value in changes.items():
        if key not in fields:
            raise RepairError(f"Unsupported ZeroClaw field: {key}")
        kind = fields[key]["type"]
        valid = (
            (kind == "boolean" and isinstance(value, bool))
            or (kind == "string" and isinstance(value, str))
            or (kind == "integer" and (value is None or (type(value) is int and value > 0)))
            or (kind == "number" and (value is None or (type(value) in (int, float) and 0 <= value <= 2)))
            or (kind == "strings" and isinstance(value, list) and all(isinstance(item, str) and item for item in value))
        )
        if not valid or (key == "model.model" and not value.strip()):
            raise RepairError(f"Invalid value for {fields[key]['label']}.")
        parts = key.split(".")
        if parts[0] == "model":
            target = target_profile
        else:
            target = document["channels"][parts[1]][parts[2]]
        field = parts[-1]
        if value is None or (kind == "string" and value == "" and field != "model"):
            target.pop(field, None)
        else:
            target[field] = value
    edited = tomlkit.dumps(document)
    if edited.encode("utf-8") == content:
        raise RepairError("No changes to save.")
    result = preview(manager, edited, expected_hash=revision, require_current=True)
    if not result["changed"]:
        with _lock:
            saved = _previews.pop(result["token"], None)
            if saved:
                saved["timer"].cancel()
        raise RepairError("No changes to save.")
    return apply(result["token"])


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
