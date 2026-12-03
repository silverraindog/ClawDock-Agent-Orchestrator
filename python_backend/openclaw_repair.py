"""Preview and apply a validated OpenClaw configuration without restarting it."""

import difflib
import hashlib
import json
import os
import re
import secrets
import stat
import tempfile
import threading
import time
from pathlib import Path
from typing import Any, Dict

from docker.errors import DockerException
from requests.exceptions import RequestException, Timeout

from zeroclaw_repair import MAX_CONFIG_BYTES, PREVIEW_TTL, RepairError, _read_file, _sync_directory

CONFIG_DIR = Path("/home/openclaw")
HOST_CONFIG_DIR = Path("/opt/bots/home/openclaw")
CONFIG_NAME = "openclaw.json"
FILESYSTEM_CHECK_TIMEOUT = 300
_previews: Dict[str, Dict[str, Any]] = {}
_lock = threading.Lock()


def list_sources() -> list:
    try:
        return sorted(
            item.name for item in CONFIG_DIR.iterdir()
            if item.name.startswith(CONFIG_NAME) and item.is_file() and not item.is_symlink()
        )
    except OSError as exc:
        raise RepairError(f"Cannot list OpenClaw configuration files: {exc}", 500) from exc


def read_source(name: str) -> Dict[str, str]:
    if not name.startswith(CONFIG_NAME) or any(
        c not in "abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789._-" for c in name
    ):
        raise RepairError("Choose an openclaw.json file or backup in the OpenClaw home directory.")
    try:
        return {"name": name, "content": _read_file(CONFIG_DIR / name).decode("utf-8")}
    except UnicodeDecodeError as exc:
        raise RepairError("The configuration is not UTF-8.") from exc


def _candidate(text: str) -> tuple[bytes, list[str]]:
    try:
        content = text.encode("utf-8")
        data = json.loads(text)
    except (UnicodeEncodeError, json.JSONDecodeError) as exc:
        raise RepairError(f"Invalid JSON: {exc}") from exc
    if len(content) > MAX_CONFIG_BYTES:
        raise RepairError("Configuration exceeds the 2 MiB limit.")
    if not isinstance(data, dict):
        raise RepairError("The configuration must be a JSON object.")
    agents = data.get("agents")
    defaults = agents.get("defaults") if isinstance(agents, dict) else None
    changed = False
    warnings = []
    if isinstance(defaults, dict) and "tools" in defaults:
        nested = defaults["tools"]
        root = data.get("tools", {})
        if not isinstance(nested, dict) or not isinstance(root, dict):
            raise RepairError("Both tools sections must be objects; edit the configuration before previewing.")
        conflicts = [key for key, value in nested.items() if key in root and root[key] != value]
        if conflicts:
            raise RepairError(
                "Conflicting tools settings need manual review before preview: " + ", ".join(sorted(conflicts)),
                409,
            )
        data["tools"] = {**root, **nested}
        del defaults["tools"]
        changed = True

    def conflict(path: str) -> None:
        raise RepairError(f"{path} needs manual review in the editor before preview.", 409)

    def migrate_value(channel: dict, source: str, target: str, value: Any, path: str) -> None:
        if target in channel and (type(channel[target]) is not type(value) or channel[target] != value):
            conflict(path)
        channel[target] = value
        del channel[source]

    channels = data.get("channels")
    if isinstance(channels, dict):
        telegram = channels.get("telegram")
        if isinstance(telegram, dict):
            if "allowedUsers" in telegram:
                raw = telegram["allowedUsers"]
                if not isinstance(raw, str):
                    conflict("channels.telegram.allowedUsers")
                users = [user.strip() for user in raw.split(",") if user.strip()]
                if any(user != "*" and not re.fullmatch(r"[0-9]+", user) for user in users):
                    conflict("channels.telegram.allowedUsers")
                if users:
                    migrate_value(telegram, "allowedUsers", "allowFrom", users, "channels.telegram.allowedUsers and allowFrom")
                else:
                    del telegram["allowedUsers"]
                changed = True
            if "mode" in telegram:
                if telegram["mode"] != "polling" or telegram.get("webhookUrl"):
                    conflict("channels.telegram.mode and webhookUrl")
                del telegram["mode"]
                changed = True

        discord = channels.get("discord")
        if isinstance(discord, dict):
            for source, target in (("botToken", "token"), ("clientId", "applicationId")):
                if source in discord:
                    value = discord[source]
                    if not isinstance(value, str):
                        conflict(f"channels.discord.{source}")
                    if value:
                        migrate_value(discord, source, target, value, f"channels.discord.{source} and {target}")
                    else:
                        del discord[source]
                    changed = True
            if "guildIds" in discord:
                raw = discord["guildIds"]
                if not isinstance(raw, str):
                    conflict("channels.discord.guildIds")
                ids = [part for part in re.split(r"[,\s]+", raw.strip()) if part]
                if any(not re.fullmatch(r"[0-9]+", guild) for guild in ids):
                    conflict("channels.discord.guildIds")
                if ids:
                    guilds = discord.get("guilds")
                    if (discord.get("groupPolicy", "allowlist") != "allowlist"
                            or ("guilds" in discord and
                                (not isinstance(guilds, dict) or set(guilds) != set(ids)))):
                        conflict("channels.discord.guildIds, guilds and groupPolicy")
                    if guilds is None:
                        discord["guilds"] = {guild: {} for guild in ids}
                    discord["groupPolicy"] = "allowlist"
                    warnings.append(
                        "Discord guild entries without channel restrictions allow all channels in those guilds "
                        "subject to OpenClaw's mention and sender policies; review access before applying."
                    )
                del discord["guildIds"]
                changed = True

        slack = channels.get("slack")
        if isinstance(slack, dict) and "socketMode" in slack:
            if not isinstance(slack["socketMode"], bool):
                conflict("channels.slack.socketMode")
            mode = "socket" if slack["socketMode"] else "http"
            migrate_value(slack, "socketMode", "mode", mode, "channels.slack.socketMode and mode")
            changed = True

        for name, field in (("whatsapp", "sessionId"), ("matrix", "roomIds")):
            channel = channels.get(name)
            if isinstance(channel, dict) and field in channel:
                if channel[field] != "":
                    conflict(f"channels.{name}.{field}")
                del channel[field]
                changed = True

    candidate = (json.dumps(data, indent=2, ensure_ascii=False) + "\n").encode("utf-8") if changed else content
    return candidate, warnings


def _filesystem_changes(api: Any, container_id: str) -> list:
    # Docker SDK's diff() has no per-request timeout argument.
    try:
        response = api._get(
            api._url("/containers/{0}/changes", container_id),
            timeout=FILESYSTEM_CHECK_TIMEOUT,
        )
        return api._result(response, True)
    except Timeout as exc:
        raise RepairError(
            "The OpenClaw filesystem safety check timed out after 300 seconds; "
            "check Docker storage and try again. No validation was run.",
            504,
        ) from exc


def _validate_isolated(manager: Any, content: bytes) -> None:
    if not manager._validate_docker_client() or not manager.client:
        raise RepairError("Docker is unavailable; no validation was run.", 503)
    live = manager._find_sdk_container("openclaw")
    if live is None:
        raise RepairError("The OpenClaw container was not found; no validation was run.", 503)
    attrs = live.attrs
    mounts = attrs.get("Mounts", [])
    if not any(m.get("Destination") == str(CONFIG_DIR) and m.get("Source") == str(HOST_CONFIG_DIR) for m in mounts):
        raise RepairError("The OpenClaw home mount does not match the ClawDock configuration mount.")
    config = attrs.get("Config", {})
    env = dict(item.split("=", 1) for item in config.get("Env", []) if "=" in item)
    if env.get("OPENCLAW_CONFIG_PATH") != str(CONFIG_DIR / CONFIG_NAME):
        raise RepairError("Cannot verify that OpenClaw uses /home/openclaw/openclaw.json; no repair was run.")
    if config.get("WorkingDir") != "/app" or config.get("Cmd", [])[:2] != ["node", "openclaw.mjs"]:
        raise RepairError("The OpenClaw container uses an unsupported executable; no validation was run.")
    if any(m.get("Destination") in ("/app", "/usr", "/usr/local") or
           str(m.get("Destination", "")).startswith("/app/") for m in mounts):
        raise RepairError("The OpenClaw executable is mounted from outside its image; no validation was run.")
    try:
        if not os.path.samefile(CONFIG_DIR, HOST_CONFIG_DIR):
            raise RepairError("ClawDock cannot verify that it shares OpenClaw's home mount.")
    except OSError as exc:
        raise RepairError(f"Cannot verify the shared OpenClaw home mount: {exc}", 500) from exc
    changes = _filesystem_changes(manager.client.api, live.id)
    if any(item.get("Path", "") == "/app" or item.get("Path", "").startswith("/app/") for item in changes):
        raise RepairError("The OpenClaw application differs from its image; no validation was run.", 409)

    with tempfile.TemporaryDirectory(prefix=".clawdock-openclaw-repair-", dir=CONFIG_DIR) as directory:
        stage = Path(directory)
        os.chmod(stage, 0o700)
        (stage / CONFIG_NAME).write_bytes(content)
        os.chmod(stage / CONFIG_NAME, 0o600)
        container = manager.client.containers.create(
            image=live.image.id,
            entrypoint="node",
            command=["openclaw.mjs", "config", "validate", "--json"],
            working_dir="/app",
            user=f"{os.geteuid()}:{os.getegid()}",
            network_disabled=True,
            read_only=True,
            tmpfs={"/tmp": "rw,nosuid,size=64m"},
            environment={"HOME": "/tmp", "OPENCLAW_STATE_DIR": "/tmp/state",
                         "OPENCLAW_CONFIG_PATH": "/config/openclaw.json"},
            volumes={str(HOST_CONFIG_DIR / stage.name): {"bind": "/config", "mode": "ro"}},
        )
        try:
            container.start()
            result = container.wait(timeout=120)
            output = container.logs(stdout=True, stderr=True).decode("utf-8", errors="replace")
            try:
                report = json.loads(output)
            except json.JSONDecodeError as exc:
                raise RepairError(f"OpenClaw returned an invalid validation report: {output}", 502) from exc
            if result.get("StatusCode") != 0 or not isinstance(report, dict) or report.get("valid") is not True:
                raise RepairError(f"OpenClaw validation failed: {output}", 422)
        finally:
            container.remove(force=True)


def preview(manager: Any, text: str) -> Dict[str, Any]:
    candidate, warnings = _candidate(text)
    original = _read_file(CONFIG_DIR / CONFIG_NAME)
    try:
        _validate_isolated(manager, candidate)
    except (DockerException, RequestException, OSError) as exc:
        raise RepairError(f"Could not run isolated OpenClaw validation: {exc}", 502) from exc
    try:
        old_text = original.decode("utf-8")
        candidate_text = candidate.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise RepairError("Configuration is not UTF-8.") from exc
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
        _previews[token] = {"original_hash": hashlib.sha256(original).digest(), "candidate": candidate,
                            "expires": now + PREVIEW_TTL, "timer": timer}
        timer.start()
    return {
        "token": token,
        "diff": "".join(difflib.unified_diff(
            old_text.splitlines(keepends=True), candidate_text.splitlines(keepends=True),
            fromfile="live/openclaw.json", tofile="preview/openclaw.json",
        )),
        "changed": original != candidate,
        "warning": " ".join(warnings) if warnings else None,
        "expiresInSeconds": PREVIEW_TTL,
    }


def apply(token: str) -> Dict[str, str]:
    with _lock:
        saved = _previews.pop(token, None)
        if not saved or saved["expires"] <= time.monotonic():
            raise RepairError("Preview expired or was already used; create another preview.", 409)
        saved["timer"].cancel()
        path = CONFIG_DIR / CONFIG_NAME
        original = _read_file(path)
        if hashlib.sha256(original).digest() != saved["original_hash"]:
            raise RepairError("The live configuration changed since preview; create another preview.", 409)
        info = path.lstat()
        if not stat.S_ISREG(info.st_mode) or info.st_uid != os.geteuid():
            raise RepairError("The live configuration must be a regular file owned by ClawDock's user.")
        backup = CONFIG_DIR / f"{CONFIG_NAME}.clawdock-{secrets.token_hex(8)}.backup"
        temporary = None
        try:
            fd = os.open(backup, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            with os.fdopen(fd, "wb") as file:
                file.write(original)
                file.flush()
                os.fsync(file.fileno())
            _sync_directory(CONFIG_DIR)
            fd, temporary = tempfile.mkstemp(prefix=".clawdock-openclaw-config-", dir=CONFIG_DIR)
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
        return {"backup": str(backup), "message": "Configuration applied. OpenClaw was not restarted."}
