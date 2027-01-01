"""Restricted editor for the agents' .env files."""

import fcntl
import hashlib
import json
import os
import re
import subprocess
import threading
from pathlib import Path
from typing import Any, Dict, List, Optional

from fastapi import APIRouter, HTTPException, Request
from fastapi.concurrency import run_in_threadpool

from compose_updates import _SAFE_PROJECT_RE, _update_lock
from docker_manager import get_docker_env
from hermes_config import _check_access

router = APIRouter()
PREFIX = "/api/env-files"
HOME_ROOT = Path("/opt/bots/home")
OPENCLAW_MCP = Path("/opt/bots/openclaw/.env-mcp")
MAX_BODY = 1024 * 1024
MAX_FILE = 256 * 1024
MAX_VALUE = 8192
MASK = "********"
SERVICES = {"hermes": "hermes", "openclaw": "openclaw", "zeroclaw": "zeroclaw", "picoclaw": "picoclaw-launcher"}
AGENTS = {"hermes": "hermes-agent", "openclaw": "openclaw", "zeroclaw": "zeroclaw", "picoclaw": "picoclaw"}

KEY = r"[A-Za-z_][A-Za-z0-9_]*"
ACTIVE = re.compile(rf"^\s*(export\s+)?({KEY})=(.*)$")
COMMENTED = re.compile(r"^\s*#\s*(export\s+)?([A-Z][A-Z0-9_]*)=(.*)$")
SECRET = re.compile(r"(TOKEN|SECRET|PASSWORD|PASSWD|API_?KEY|PRIVATE|CREDENTIAL|AUTH|WEBHOOK|(^|_)KEY($|_))", re.I)
_lock = threading.Lock()


def _compose_dir() -> Path:
    return Path(os.environ.get("CLAWDOCK_COMPOSE_DIR") or "/opt/bots/ClawDock-Agent-Orchestrator")


def _home_root() -> Path:
    explicit = os.environ.get("CLAWDOCK_HOME_ROOT", "").strip()
    if explicit:
        return Path(explicit).resolve()
    if HOME_ROOT.exists():
        return HOME_ROOT
    return (Path.cwd() / "data" / "bots-home").resolve()


def _openclaw_mcp() -> Path:
    return Path(os.environ.get("CLAWDOCK_OPENCLAW_MCP") or str(OPENCLAW_MCP))


def catalog() -> Dict[str, Dict[str, Any]]:
    entries: Dict[str, Dict[str, Any]] = {}
    home_root = _home_root()
    compose_dir = _compose_dir()
    for short, agent in AGENTS.items():
        entries[f"{short}-home"] = {
            "label": f"{agent} home .env", "agent": agent, "service": short,
            "path": home_root / agent / ".env",
        }
        if short == "hermes":
            entries["hermes-dot-env"] = {
                "label": "hermes ~/.hermes/.env", "agent": agent, "service": short,
                "path": home_root / agent / ".hermes" / ".env",
            }
        entries[f"{short}-compose"] = {
            "label": f"Compose .env.{short}", "agent": agent, "service": short,
            "path": compose_dir / f".env.{short}",
        }
    entries["openclaw-mcp"] = {
        "label": "openclaw .env-mcp", "agent": "openclaw", "service": "openclaw", "path": _openclaw_mcp(),
    }
    entries["zeroclaw-mcp"] = {
        "label": "zeroclaw .env-mcp", "agent": "zeroclaw", "service": "zeroclaw",
        "path": home_root / "zeroclaw" / ".env-mcp",
    }
    return entries


def _entry(file_id: str) -> Dict[str, Any]:
    entry = catalog().get(file_id)
    if entry is None:
        raise HTTPException(404, "Unknown environment file.")
    return entry


def _read(path: Path) -> Optional[bytes]:
    try:
        fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW)
    except FileNotFoundError:
        return None
    except OSError as exc:
        raise HTTPException(502, "Could not read the environment file.") from exc
    with os.fdopen(fd, "rb") as handle:
        data = handle.read(MAX_FILE + 1)
    if len(data) > MAX_FILE:
        raise HTTPException(413, "The environment file is too large to edit.")
    return data


def _decode(data: bytes) -> str:
    try:
        return data.decode("utf-8")
    except UnicodeDecodeError as exc:
        raise HTTPException(422, "The environment file is not valid UTF-8.") from exc


def _revision(data: Optional[bytes]) -> str:
    return hashlib.sha256(data or b"").hexdigest()


def _split(text: str) -> List[str]:
    lines = text.split("\n")
    if lines and lines[-1] == "":
        lines.pop()
    return lines


def _parse(line: str) -> Optional[Dict[str, Any]]:
    body = line.rstrip("\r")
    match = ACTIVE.match(body)
    enabled = True
    if not match:
        match = COMMENTED.match(body)
        enabled = False
    if not match:
        return None
    return {"export": bool(match.group(1)), "key": match.group(2), "value": match.group(3), "enabled": enabled}


def snapshot(file_id: str, reveal: bool) -> Dict[str, Any]:
    entry = _entry(file_id)
    data = _read(entry["path"])
    lines = []
    for index, raw in enumerate(_split(_decode(data or b""))):
        parsed = _parse(raw)
        if parsed is None:
            lines.append({"line": index, "kind": "raw", "text": raw.rstrip("\r")})
            continue
        secret = bool(SECRET.search(parsed["key"])) and parsed["value"] != ""
        lines.append({
            "line": index, "kind": "var", "key": parsed["key"], "enabled": parsed["enabled"],
            "secret": secret, "value": MASK if secret and not reveal else parsed["value"],
        })
    return {"id": file_id, "label": entry["label"], "exists": data is not None,
            "revision": _revision(data), "lines": lines}


def _valid_value(value: Any) -> str:
    if (not isinstance(value, str) or len(value) > MAX_VALUE
            or any(char in value for char in "\n\r\0")):
        raise HTTPException(400, "Invalid environment value.")
    return value


def _render(parsed: Dict[str, Any], key: str, value: str, enabled: bool) -> str:
    return f"{'' if enabled else '# '}{'export ' if parsed['export'] else ''}{key}={value}"


def apply_changes(lines: List[str], payload: Dict[str, Any]) -> List[str]:
    edits = payload.get("edits", [])
    deletes = payload.get("deletes", [])
    additions = payload.get("additions", [])
    upserts = payload.get("upserts", [])
    if (not isinstance(edits, list) or not isinstance(deletes, list)
            or not isinstance(additions, list) or not isinstance(upserts, list)):
        raise HTTPException(400, "Invalid environment change request.")
    result = list(lines)
    removed = set()
    for index in deletes:
        if (not isinstance(index, int) or isinstance(index, bool) or not 0 <= index < len(lines)
                or _parse(lines[index]) is None):
            raise HTTPException(400, "Invalid environment line.")
        removed.add(index)
    for edit in edits:
        index = edit.get("line") if isinstance(edit, dict) else None
        if (not isinstance(index, int) or isinstance(index, bool) or not 0 <= index < len(lines)
                or index in removed or _parse(lines[index]) is None):
            raise HTTPException(400, "Invalid environment line.")
        parsed = _parse(lines[index])
        value = _valid_value(edit["value"]) if "value" in edit else parsed["value"]
        enabled = edit["enabled"] if "enabled" in edit else parsed["enabled"]
        if not isinstance(enabled, bool):
            raise HTTPException(400, "Invalid environment line state.")
        suffix = "\r" if lines[index].endswith("\r") else ""
        result[index] = _render(parsed, parsed["key"], value, enabled) + suffix
    for item in upserts:
        key = item.get("key") if isinstance(item, dict) else None
        if not isinstance(key, str) or not re.fullmatch(KEY, key):
            raise HTTPException(400, "Invalid environment variable name.")
        value = _valid_value(item.get("value", ""))
        enabled = item["enabled"] if "enabled" in item else True
        if not isinstance(enabled, bool):
            raise HTTPException(400, "Invalid environment line state.")
        matched_index = None
        matched_parsed = None
        for idx, candidate in enumerate(result):
            if idx in removed:
                continue
            parsed = _parse(candidate)
            if parsed and parsed["key"] == key:
                matched_index = idx
                matched_parsed = parsed
                break
        if matched_index is not None and matched_parsed is not None:
            if item.get("onlyIfMissing"):
                continue
            suffix = "\r" if result[matched_index].endswith("\r") else ""
            result[matched_index] = _render(matched_parsed, key, value, enabled) + suffix
        else:
            prefix = "" if enabled else "# "
            result.append(f"{prefix}{key}={value}")
    for item in additions:
        key = item.get("key") if isinstance(item, dict) else None
        if not isinstance(key, str) or not re.fullmatch(KEY, key):
            raise HTTPException(400, "Invalid environment variable name.")
        result.append(f"{key}={_valid_value(item.get('value', ''))}")
    return [line for index, line in enumerate(result) if index not in removed]


def save(file_id: str, payload: Dict[str, Any]) -> Dict[str, Any]:
    entry = _entry(file_id)
    path: Path = entry["path"]
    if not isinstance(payload.get("revision"), str):
        raise HTTPException(400, "Missing revision.")
    with _lock:
        try:
            fd = os.open(path, os.O_RDWR | os.O_NOFOLLOW)
        except FileNotFoundError:
            if not path.parent.is_dir():
                raise HTTPException(404, "The environment file directory does not exist.")
            try:
                fd = os.open(path, os.O_RDWR | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o600)
            except OSError as exc:
                raise HTTPException(502, "Could not create the environment file.") from exc
        except OSError as exc:
            raise HTTPException(502, "Could not open the environment file for writing.") from exc
        with os.fdopen(fd, "r+b") as handle:
            fcntl.flock(handle, fcntl.LOCK_EX)
            current = handle.read(MAX_FILE + 1)
            if len(current) > MAX_FILE:
                raise HTTPException(413, "The environment file is too large to edit.")
            if payload["revision"] != _revision(current):
                raise HTTPException(409, "The environment file changed; reload before saving.")
            lines = apply_changes(_split(_decode(current)), payload)
            output = ("\n".join(lines) + "\n" if lines else "").encode("utf-8")
            if len(output) > MAX_FILE:
                raise HTTPException(413, "The environment file would be too large.")
            handle.seek(0)
            handle.truncate()
            handle.write(output)
            handle.flush()
            os.fsync(handle.fileno())
    return {"message": "Environment file saved. Recreate the agent for changes to take effect.",
            "revision": _revision(output)}


def recreate(file_id: str) -> Dict[str, Any]:
    entry = _entry(file_id)
    service = SERVICES[entry["service"]]
    if os.environ.get("CLAWDOCK_ENABLE_COMPOSE_UPDATES", "").lower() != "true":
        raise HTTPException(403, "Compose operations are disabled; set CLAWDOCK_ENABLE_COMPOSE_UPDATES=true.")
    directory = _compose_dir()
    project = os.environ.get("CLAWDOCK_COMPOSE_PROJECT", "")
    compose_file = directory / "docker-compose.yml"
    if not project or not _SAFE_PROJECT_RE.match(project) or not compose_file.is_file():
        raise HTTPException(503, "Compose directory and project must be configured.")
    if not _update_lock.acquire(blocking=False):
        raise HTTPException(409, "A Compose operation is already in progress.")
    try:
        subprocess.run(
            ["docker", "compose", "--project-name", project, "--project-directory", str(directory),
             "-f", str(compose_file), "up", "-d", "--no-deps", "--force-recreate", service],
            check=True, stdout=subprocess.PIPE, stderr=subprocess.PIPE, timeout=180,
            env=get_docker_env(), cwd=str(directory),
        )
    except subprocess.TimeoutExpired as exc:
        raise HTTPException(502, "Recreating the agent timed out.") from exc
    except (subprocess.CalledProcessError, OSError) as exc:
        raise HTTPException(502, "Recreating the agent failed. Inspect Docker and Compose logs.") from exc
    finally:
        _update_lock.release()
    return {"message": f"{entry['agent']} was recreated."}


@router.get(PREFIX)
async def list_files(request: Request):
    _check_access(request)

    def collect() -> List[Dict[str, Any]]:
        return [{"id": file_id, "label": entry["label"], "agent": entry["agent"],
                 "path": str(entry["path"]), "exists": os.path.lexists(entry["path"])}
                for file_id, entry in catalog().items()]
    return {"files": await run_in_threadpool(collect)}


_BOT_ENV_REQUIRED_KEYS = ("MEMORY_BACKEND", "EVEROS_BASE_URL", "EVEROS_URL", "EVEROS_ENDPOINT", "EVEROS_USER_ID")
_LEGACY_EVEROS_URL_RE = re.compile(r"^https?://everos:8080/?$", re.I)


def _canonical_everos_url() -> str:
    raw = os.environ.get("EVEROS_BASE_URL") or os.environ.get("EVEROS_URL") or "http://everos:8888"
    return raw.strip().rstrip("/") or "http://everos:8888"


def _build_drift_report() -> Dict[str, Any]:
    import datetime

    home_root = _home_root()
    canonical_url = _canonical_everos_url()
    agents: List[Dict[str, Any]] = []
    for short, agent_id in AGENTS.items():
        env_path = home_root / agent_id / ".env"
        exists = env_path.is_file()
        mode_str: Optional[str] = None
        env_map: Dict[str, str] = {}
        if exists:
            try:
                st = env_path.stat()
                mode_str = f"0{st.st_mode & 0o777:o}"
                for line in _split(_decode(env_path.read_bytes())):
                    parsed = _parse(line)
                    if parsed and parsed["enabled"]:
                        env_map[parsed["key"]] = parsed["value"]
            except Exception:
                pass
        missing_keys = [k for k in _BOT_ENV_REQUIRED_KEYS if not env_map.get(k)]
        legacy_keys = [
            k for k in ("EVEROS_BASE_URL", "EVEROS_URL", "EVEROS_ENDPOINT")
            if env_map.get(k) and _LEGACY_EVEROS_URL_RE.match(env_map[k].strip())
        ]
        wrong_user_id = bool(env_map.get("EVEROS_USER_ID")) and env_map["EVEROS_USER_ID"].strip() != short
        drifted = (not exists) or bool(missing_keys) or bool(legacy_keys) or wrong_user_id
        agents.append({
            "agentId": agent_id,
            "expectedUserId": short,
            "filePath": str(env_path),
            "exists": exists,
            "mode": mode_str,
            "missingKeys": missing_keys,
            "legacyKeys": legacy_keys,
            "wrongUserId": wrong_user_id,
            "actualUserId": env_map.get("EVEROS_USER_ID") or None,
            "actualBaseUrl": env_map.get("EVEROS_BASE_URL") or env_map.get("EVEROS_URL") or None,
            "drifted": drifted,
        })

    summary = {
        "total": len(agents),
        "healthy": sum(1 for a in agents if not a["drifted"]),
        "drifted": sum(1 for a in agents if a["drifted"] and a["exists"]),
        "missing": sum(1 for a in agents if not a["exists"]),
    }
    return {
        "success": True,
        "homeRoot": str(home_root),
        "canonicalUrl": canonical_url,
        "agents": agents,
        "summary": summary,
        "checkedAt": datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z"),
    }


def _repair_bot_env_drift() -> Dict[str, Any]:
    home_root = _home_root()
    canonical_url = _canonical_everos_url()
    repaired_agents: List[str] = []

    with _lock:
        for short, agent_id in AGENTS.items():
            env_path = home_root / agent_id / ".env"
            defaults = {
                "MEMORY_BACKEND": "everos",
                "EVEROS_URL": canonical_url,
                "EVEROS_ENDPOINT": canonical_url,
                "EVEROS_BASE_URL": canonical_url,
                "EVEROS_USER_ID": short,
                "EVEROS_STORAGE_DIR": f"/data/everos/memories/{agent_id}",
                "EVEROS_HYBRID_MRAG_ALPHA": "0.6",
            }
            try:
                env_path.parent.mkdir(parents=True, exist_ok=True, mode=0o750)
                if not env_path.exists():
                    payload = ("\n".join(f"{k}={v}" for k, v in defaults.items()) + "\n").encode("utf-8")
                    fd = os.open(str(env_path), os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
                    with os.fdopen(fd, "wb") as handle:
                        handle.write(payload)
                    repaired_agents.append(agent_id)
                    continue

                lines = _split(_decode(env_path.read_bytes()))
                seen: set[str] = set()
                changed = False
                updated: List[str] = []
                for line in lines:
                    parsed = _parse(line)
                    if not parsed or not parsed["enabled"]:
                        updated.append(line)
                        continue
                    key = parsed["key"]
                    seen.add(key)
                    if key in ("EVEROS_BASE_URL", "EVEROS_URL", "EVEROS_ENDPOINT") and _LEGACY_EVEROS_URL_RE.match(parsed["value"].strip()):
                        updated.append(_render(parsed, key, canonical_url, True))
                        changed = True
                    elif key == "EVEROS_USER_ID" and parsed["value"].strip() != short:
                        updated.append(_render(parsed, key, short, True))
                        changed = True
                    else:
                        updated.append(line)
                for key in _BOT_ENV_REQUIRED_KEYS:
                    if key not in seen:
                        updated.append(f"{key}={defaults[key]}")
                        changed = True
                if changed:
                    output = ("\n".join(updated) + "\n").encode("utf-8")
                    fd = os.open(str(env_path), os.O_WRONLY | os.O_TRUNC | os.O_NOFOLLOW, 0o600)
                    with os.fdopen(fd, "wb") as handle:
                        handle.write(output)
                    try:
                        os.chmod(str(env_path), 0o600)
                    except OSError:
                        pass
                    repaired_agents.append(agent_id)
            except OSError:
                continue

    report = _build_drift_report()
    message = (
        f"Repaired {len(repaired_agents)} bot .env file(s): {', '.join(repaired_agents)}"
        if repaired_agents
        else "All bot .env files are already aligned."
    )
    return {
        **report,
        "repairedAgents": repaired_agents,
        "repairedCount": len(repaired_agents),
        "message": message,
    }


@router.get(PREFIX + "/drift")
async def get_env_drift(request: Request):
    _check_access(request)
    return await run_in_threadpool(_build_drift_report)


@router.post(PREFIX + "/drift/repair")
async def repair_env_drift(request: Request):
    _check_access(request)
    return await run_in_threadpool(_repair_bot_env_drift)


@router.get(PREFIX + "/{file_id}")
async def read_file(file_id: str, request: Request, reveal: bool = False):
    _check_access(request)
    return await run_in_threadpool(snapshot, file_id, reveal)


@router.post(PREFIX + "/{file_id}")
async def write_file(file_id: str, request: Request):
    _check_access(request)
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > MAX_BODY:
            raise HTTPException(413, "Environment request exceeds the 1 MiB limit.")
    try:
        payload = json.loads(body)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(400, "Invalid environment request.") from exc
    if not isinstance(payload, dict):
        raise HTTPException(400, "Invalid environment request.")
    return await run_in_threadpool(save, file_id, payload)


@router.post(PREFIX + "/{file_id}/recreate")
async def recreate_agent(file_id: str, request: Request):
    _check_access(request)
    return await run_in_threadpool(recreate, file_id)
