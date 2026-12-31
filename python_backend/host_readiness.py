"""Pure-stdlib host filesystem & Docker readiness inspector for ClawDock (Python parity)."""

from __future__ import annotations

import os
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence, Tuple

AGENT_HOME_SPECS: Tuple[Tuple[str, str, Tuple[str, ...], str], ...] = (
    ("hermes-agent", "hermes-agent", ("config.yaml", ".hermes/config.yaml"), "hermes-config.yaml"),
    ("zeroclaw", "zeroclaw", ("config.toml", ".zeroclaw/config.toml"), "zeroclaw-config.toml"),
    ("openclaw", "openclaw", (".openclaw/openclaw.json", "openclaw.json"), "openclaw.json"),
    ("picoclaw", "picoclaw", (".picoclaw/config.json", "config.json"), "picoclaw-config.json"),
)

TRACKED_ENV_KEYS: Tuple[Tuple[str, str], ...] = (
    ("OPENCLAW_GATEWAY_TOKEN", "OpenClaw gateway authentication & ClawDock WS control"),
    ("EVEROS_BASE_URL", "EverOS memory API URL reached by in-container stdio everos-mcp"),
    ("EVEROS_USER_ID", "Per-agent EverOS memory namespace identifier (hermes/zeroclaw/openclaw/picoclaw)"),
    ("HERMES_GATEWAY_TOKEN", "Hermes Agent gateway/bot runtime"),
    ("ZEROCLAW_GATEWAY_TOKEN", "ZeroClaw daemon gateway runtime"),
    ("PICOCLAW_GATEWAY_TOKEN", "PicoClaw edge gateway runtime"),
)


def _parse_env_file_presence(file_path: Path) -> set[str]:
    found: set[str] = set()
    try:
        if not file_path.is_file():
            return found
        content = file_path.read_text(encoding="utf-8", errors="ignore")
        for raw_line in content.splitlines():
            line = raw_line.strip()
            if not line or line.startswith("#"):
                continue
            if line.startswith("export "):
                line = line[7:].strip()
            if "=" not in line:
                continue
            k, v = line.split("=", 1)
            k = k.strip()
            v = v.strip().strip('"').strip("'").strip()
            if k and v and "changeme" not in v and "your_" not in v:
                found.add(k)
    except OSError:
        return found
    return found


def inspect_host_readiness(
    base_bots_home: Optional[str] = None,
    data_clawdock_dir: Optional[str] = None,
    everos_toml_path: Optional[str] = None,
    env_file_candidates: Optional[Sequence[str]] = None,
    env_map: Optional[Dict[str, Optional[str]]] = None,
    docker_available_override: Optional[bool] = None,
    socket_path_override: Optional[str] = None,
) -> Dict[str, Any]:
    effective_base = base_bots_home or os.environ.get("CLAWDOCK_BOTS_HOME") or "/opt/bots/home"
    effective_data = data_clawdock_dir or str(Path.cwd() / "data" / "clawdock")
    effective_everos = everos_toml_path or os.environ.get("EVEROS_TOML_PATH") or "/opt/bots/everos.toml"
    socket_path = socket_path_override or os.environ.get("DOCKER_SOCKET_PATH") or "/var/run/docker.sock"
    if docker_available_override is not None:
        docker_available = docker_available_override
    else:
        docker_available = os.path.exists(socket_path) or os.environ.get("DOCKER_HOST", "").startswith("tcp://")

    effective_env = env_map if env_map is not None else dict(os.environ)

    candidates = (
        list(env_file_candidates)
        if env_file_candidates is not None
        else [
            str(Path.cwd() / ".env"),
            str(Path.cwd() / ".env.local"),
            str(Path.cwd() / ".env.openclaw"),
            "/opt/bots/.env",
            "/opt/bots/.env.openclaw",
        ]
    )

    env_file_sources: Dict[str, str] = {}
    for candidate in candidates:
        p = Path(candidate)
        for key in _parse_env_file_presence(p):
            if key not in env_file_sources:
                env_file_sources[key] = p.name

    agent_dirs: List[Dict[str, Any]] = []
    for agent_id, dir_name, rel_paths, runtime_file in AGENT_HOME_SPECS:
        host_dir = Path(effective_base) / dir_name
        dir_exists = host_dir.is_dir()

        resolved_cfg = host_dir / rel_paths[0]
        config_exists = False
        config_size = 0
        for rel in rel_paths:
            cand = host_dir / rel
            if cand.is_file():
                resolved_cfg = cand
                config_exists = True
                config_size = cand.stat().st_size
                break

        runtime_path = Path(effective_data) / runtime_file
        runtime_exists = runtime_path.is_file()

        status = (
            "missing_dir"
            if not dir_exists
            else ("ready" if (config_exists or runtime_exists) else "missing_config")
        )
        agent_dirs.append(
            {
                "agentId": agent_id,
                "hostDir": str(host_dir),
                "dirExists": dir_exists,
                "configPath": str(resolved_cfg),
                "configExists": config_exists,
                "configSizeBytes": config_size,
                "runtimeDataPath": str(runtime_path),
                "runtimeConfigExists": runtime_exists,
                "status": status,
            }
        )

    everos_p = Path(effective_everos)
    everos_exists = everos_p.exists()
    everos_is_file = everos_p.is_file()
    everos_is_dir = everos_p.is_dir()
    everos_size = everos_p.stat().st_size if everos_is_file else 0

    everos_status = (
        "directory_conflict"
        if everos_is_dir
        else ("ready" if everos_is_file else "missing")
    )
    everos_warning: Optional[str] = None
    if everos_is_dir:
        everos_warning = (
            f"{effective_everos} is a directory (Docker creates a directory if the file didn't exist before compose up). "
            "Remove the directory and touch/create it as a regular TOML file."
        )
    elif not everos_exists:
        everos_warning = f"{effective_everos} does not exist yet; create it as a regular file before starting everos/everos-mcp."

    env_secrets: List[Dict[str, Any]] = []
    for key, required_for in TRACKED_ENV_KEYS:
        raw_val = effective_env.get(key)
        has_process = isinstance(raw_val, str) and len(raw_val.strip()) > 0
        file_source = env_file_sources.get(key)
        env_secrets.append(
            {
                "key": key,
                "present": bool(has_process or file_source),
                "source": "process.env" if has_process else file_source,
                "requiredFor": required_for,
            }
        )

    remediation_commands: List[str] = []
    missing_dirs = [d["hostDir"] for d in agent_dirs if not d["dirExists"]]
    if missing_dirs:
        remediation_commands.append(f"mkdir -p {' '.join(missing_dirs)}")
    if everos_is_dir:
        remediation_commands.append(f"rm -rf {effective_everos} && touch {effective_everos}")
    elif not everos_exists:
        remediation_commands.append(f"mkdir -p {everos_p.parent} && touch {effective_everos}")
    if not docker_available:
        remediation_commands.append(f"docker compose up -d # ensure /var/run/docker.sock -> {socket_path} is mounted")
    missing_secrets = [s["key"] for s in env_secrets if not s["present"]]
    if missing_secrets:
        remediation_commands.append(f"# Populate missing env vars in .env / .env.openclaw: {', '.join(missing_secrets)}")

    all_dirs_ready = all(d["dirExists"] for d in agent_dirs)
    ready = bool(docker_available and all_dirs_ready and everos_status != "directory_conflict")

    return {
        "success": True,
        "ready": ready,
        "dockerAvailable": docker_available,
        "socketPath": socket_path,
        "baseBotsHome": effective_base,
        "agentDirs": agent_dirs,
        "everosToml": {
            "path": effective_everos,
            "exists": everos_exists,
            "isRegularFile": everos_is_file,
            "isDirectory": everos_is_dir,
            "sizeBytes": everos_size,
            "status": everos_status,
            "warning": everos_warning,
        },
        "envSecrets": env_secrets,
        "remediationCommands": remediation_commands,
        "checkedAt": datetime.now(timezone.utc).isoformat().replace("+00:00", "Z"),
    }
