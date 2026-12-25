"""Multi-host Docker endpoint profile persistence and validation for FastAPI."""

import datetime
import json
import os
import re
import time
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple


BUILTIN_PROFILES: List[Dict[str, Any]] = [
    {
        "id": "local-relay",
        "name": "ClawDock Socket Relay",
        "kind": "unix",
        "uri": "unix:///tmp/clawdock.sock",
        "description": "Default shared socat relay socket from docker-socket-proxy",
        "tlsVerify": False,
        "builtin": True,
        "createdAt": "2025-01-01T00:00:00.000Z",
        "updatedAt": "2025-01-01T00:00:00.000Z",
    },
    {
        "id": "local-daemon",
        "name": "Host Docker Socket",
        "kind": "unix",
        "uri": "unix:///var/run/docker.sock",
        "description": "Direct host Docker Engine UNIX socket mount",
        "tlsVerify": False,
        "builtin": True,
        "createdAt": "2025-01-01T00:00:00.000Z",
        "updatedAt": "2025-01-01T00:00:00.000Z",
    },
]

BUILTIN_IDS = {p["id"] for p in BUILTIN_PROFILES}
_UNIX_PATH_RE = re.compile(r"^/[a-zA-Z0-9._/-]{1,200}$")
_TCP_HOST_RE = re.compile(r"^(?:[a-zA-Z0-9][a-zA-Z0-9.-]{0,126}[a-zA-Z0-9]|[a-zA-Z0-9])$")


def _resolve_profiles_file() -> Path:
    env_dir = os.environ.get("CLAWDOCK_DATA_DIR", "").strip()
    data_dir = Path(env_dir).resolve() if env_dir else (Path.cwd() / "data" / "clawdock")
    return data_dir / "docker_profiles.json"


def validate_docker_endpoint_uri(raw_uri: Any) -> Tuple[bool, Optional[str], Optional[str], Optional[str]]:
    if not isinstance(raw_uri, str):
        return False, None, None, "Endpoint URI must be a string (unix:///... or tcp://host:port)."
    uri = raw_uri.strip()
    if not uri or re.search(r"[\s\r\n\0?#@%]", uri):
        return False, None, None, "Endpoint URI contains whitespace or disallowed characters."

    if uri.startswith("unix://"):
        sock_path = uri[len("unix://"):]
        if not sock_path.startswith("/") or ".." in sock_path or "//" in sock_path:
            return False, None, None, "UNIX socket URI must be an absolute path like unix:///var/run/docker.sock."
        if not _UNIX_PATH_RE.match(sock_path):
            return False, None, None, "UNIX socket path contains unsupported characters."
        return True, "unix", f"unix://{sock_path}", None

    if uri.startswith("tcp://"):
        host_port = uri[len("tcp://"):]
        if not host_port or "/" in host_port or ":" not in host_port:
            return False, None, None, "TCP endpoint must use format tcp://host:port without a path."
        host, port_str = host_port.rsplit(":", 1)
        if not _TCP_HOST_RE.match(host):
            return False, None, None, "TCP hostname must be a valid DNS name or IPv4 address."
        if not port_str.isdigit():
            return False, None, None, "TCP port must be numeric (1-65535)."
        port_num = int(port_str)
        if port_num < 1 or port_num > 65535:
            return False, None, None, "TCP port must be between 1 and 65535."
        return True, "tcp", f"tcp://{host}:{port_num}", None

    return False, None, None, "Unsupported scheme. Use unix:///... or tcp://host:port."


def _read_persisted_file() -> Dict[str, Any]:
    path = _resolve_profiles_file()
    try:
        if path.exists():
            data = json.loads(path.read_text(encoding="utf-8"))
            if isinstance(data, dict):
                custom = []
                for item in data.get("customProfiles", []):
                    if not isinstance(item, dict):
                        continue
                    pid = item.get("id")
                    if not isinstance(pid, str) or not pid or pid in BUILTIN_IDS:
                        continue
                    ok, _, _, _ = validate_docker_endpoint_uri(item.get("uri"))
                    if ok:
                        custom.append(item)
                active_id = data.get("activeProfileId")
                if not isinstance(active_id, str) or not active_id.strip():
                    active_id = "local-relay"
                return {"activeProfileId": active_id.strip(), "customProfiles": custom}
    except Exception:
        pass
    return {"activeProfileId": "local-relay", "customProfiles": []}


def _write_persisted_file(data: Dict[str, Any]) -> None:
    path = _resolve_profiles_file()
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(data, indent=2), encoding="utf-8")
    except Exception:
        pass


def _is_profile_reachable(profile: Dict[str, Any]) -> bool:
    if profile.get("kind") == "tcp":
        return os.environ.get("DOCKER_HOST", "").strip() == profile.get("uri")
    sock_path = str(profile.get("uri", ""))[len("unix://"):]
    return bool(sock_path and os.path.exists(sock_path))


def _infer_active_id(profiles: List[Dict[str, Any]], persisted_active_id: str) -> str:
    env_host = os.environ.get("DOCKER_HOST", "").strip()
    env_sock = os.environ.get("DOCKER_SOCKET_PATH", "").strip()
    if env_host.startswith("tcp://"):
        for p in profiles:
            if p.get("uri") == env_host:
                return p["id"]
    if env_sock:
        for p in profiles:
            if p.get("kind") == "unix" and p.get("uri") == f"unix://{env_sock}":
                return p["id"]
    if any(p["id"] == persisted_active_id for p in profiles):
        return persisted_active_id
    return "local-relay"


def apply_docker_profile_to_env(profile: Dict[str, Any]) -> None:
    if profile.get("kind") == "tcp":
        os.environ["DOCKER_HOST"] = profile["uri"]
        os.environ.pop("DOCKER_SOCKET_PATH", None)
        return
    sock_path = str(profile["uri"])[len("unix://"):]
    os.environ["DOCKER_SOCKET_PATH"] = sock_path
    os.environ["DOCKER_HOST"] = profile["uri"]


def list_docker_profiles() -> Dict[str, Any]:
    persisted = _read_persisted_file()
    combined = [dict(p) for p in BUILTIN_PROFILES] + [
        {**p, "builtin": False} for p in persisted["customProfiles"]
    ]
    active_id = _infer_active_id(combined, persisted["activeProfileId"])
    profiles = []
    for p in combined:
        profiles.append({
            **p,
            "active": p["id"] == active_id,
            "reachable": _is_profile_reachable(p),
        })
    active_prof = next((p for p in profiles if p["id"] == active_id), profiles[0])
    return {
        "activeProfileId": active_prof["id"],
        "activeUri": active_prof["uri"],
        "profiles": profiles,
    }


def create_docker_profile(
    name: Any,
    uri: Any,
    description: Any = "",
    tls_verify: bool = False,
    activate: bool = False,
) -> Tuple[bool, int, Dict[str, Any]]:
    clean_name = name.strip() if isinstance(name, str) else ""
    if not clean_name or len(clean_name) > 64:
        return False, 400, {"success": False, "error": "Profile name must be 1 to 64 characters."}

    valid, kind, clean_uri, err = validate_docker_endpoint_uri(uri)
    if not valid or not kind or not clean_uri:
        return False, 400, {"success": False, "error": err or "Invalid Docker endpoint URI."}

    persisted = _read_persisted_file()
    existing = next(
        (p for p in BUILTIN_PROFILES + persisted["customProfiles"] if p.get("uri") == clean_uri),
        None,
    )
    if existing:
        return (
            False,
            409,
            {
                "success": False,
                "error": f'Endpoint "{clean_uri}" already exists as profile "{existing["name"]}".',
            },
        )

    slug = re.sub(r"[^a-z0-9]+", "-", clean_name.lower()).strip("-")[:32] or "host"
    pid = f"prof_{slug}_{int(time.time() * 1000):x}"
    now = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    entry = {
        "id": pid,
        "name": clean_name,
        "kind": kind,
        "uri": clean_uri,
        "description": description.strip()[:160] if isinstance(description, str) else "",
        "tlsVerify": bool(tls_verify),
        "createdAt": now,
        "updatedAt": now,
    }
    persisted["customProfiles"].append(entry)
    if activate:
        persisted["activeProfileId"] = pid
        apply_docker_profile_to_env(entry)
    _write_persisted_file(persisted)
    state = list_docker_profiles()
    created = next(p for p in state["profiles"] if p["id"] == pid)
    return True, 201, {"success": True, "profile": created, **state}


def activate_docker_profile(profile_id: str) -> Tuple[bool, int, Dict[str, Any]]:
    clean_id = profile_id.strip() if isinstance(profile_id, str) else ""
    persisted = _read_persisted_file()
    all_profiles = BUILTIN_PROFILES + persisted["customProfiles"]
    target = next((p for p in all_profiles if p["id"] == clean_id), None)
    if not target:
        return False, 404, {"success": False, "error": f'Docker profile "{clean_id}" was not found.'}

    persisted["activeProfileId"] = target["id"]
    _write_persisted_file(persisted)
    apply_docker_profile_to_env(target)
    state = list_docker_profiles()
    active = next(p for p in state["profiles"] if p["id"] == target["id"])
    return True, 200, {"success": True, "profile": active, **state}


def delete_docker_profile(profile_id: str) -> Tuple[bool, int, Dict[str, Any]]:
    clean_id = profile_id.strip() if isinstance(profile_id, str) else ""
    if clean_id in BUILTIN_IDS:
        return False, 400, {"success": False, "error": "Built-in local socket profiles cannot be deleted."}
    persisted = _read_persisted_file()
    before_len = len(persisted["customProfiles"])
    persisted["customProfiles"] = [p for p in persisted["customProfiles"] if p["id"] != clean_id]
    if len(persisted["customProfiles"]) == before_len:
        return False, 404, {"success": False, "error": f'Docker profile "{clean_id}" was not found.'}
    if persisted["activeProfileId"] == clean_id:
        persisted["activeProfileId"] = "local-relay"
        apply_docker_profile_to_env(BUILTIN_PROFILES[0])
    _write_persisted_file(persisted)
    return True, 200, {"success": True, "deletedId": clean_id, **list_docker_profiles()}
