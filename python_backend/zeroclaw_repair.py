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
_RISK_PROFILE_FIELDS = {
    "level": ("select", "Autonomy Level", ["readonly", "supervised", "full"], "Controls whether the agent can only observe, requires approval, or runs autonomously."),
    "sandbox_enabled": ("nullable_boolean", "Sandbox Enabled", None, "Override global sandbox setting for this profile (Inherit uses global default)."),
    "sandbox_backend": ("select", "Sandbox Backend", ["", "firejail", "landlock", "docker"], "Sandbox isolation driver. Blank inherits the global backend."),
    "sandbox_image": ("string", "Sandbox Image", None, "Container image tag or digest when sandbox_backend is docker."),
    "workspace_only": ("boolean", "Workspace Only", None, "Restrict filesystem access to workspace-relative paths."),
    "block_high_risk_commands": ("boolean", "Block High-Risk Commands", None, "Block high-risk shell commands even when allowlisted."),
    "require_approval_for_medium_risk": ("boolean", "Approve Medium-Risk Actions", None, "Require human approval before executing medium-risk operations."),
    "deny_all_tools": ("boolean", "Deny All Tools", None, "Explicitly block every built-in, MCP, and skill tool under this profile."),
    "delegation_policy.mode": ("select", "Delegation Policy Mode", ["forbidden", "allow"], "Whether agents using this profile may delegate work to other agents."),
    "allowed_commands": ("strings", "Allowed Commands", None, "Executable allowlist for shell execution (* permits all)."),
    "allowed_roots": ("strings", "Allowed Roots", None, "Extra directory roots the agent may access."),
    "allowed_directories": ("strings", "Allowed Directories (Legacy)", None, "Legacy directory allowlist retained when already present in config.toml."),
    "allowed_tools": ("strings", "Allowed Tools", None, "Closed tool allowlist (empty leaves built-ins unrestricted unless deny_all_tools is true)."),
    "excluded_tools": ("strings", "Excluded Tools", None, "Tools blocked from non-CLI channels and delegated runs (including MCP tools)."),
    "auto_approve": ("strings", "Auto-Approve Tools", None, "Tools that never prompt for approval (* approves all)."),
    "always_ask": ("strings", "Always Ask Tools", None, "Tools that always prompt for approval under this profile."),
    "forbidden_paths": ("strings", "Forbidden Paths", None, "Explicit filesystem path denylist."),
    "firejail_args": ("strings", "Firejail Args", None, "Extra arguments passed to firejail when sandbox_backend is firejail."),
    "shell_env_passthrough": ("strings", "Shell Env Passthrough", None, "Environment variable names forwarded to shell subprocesses."),
}
_RISK_PROFILE_LEGACY_ONLY = {"allowed_directories"}

_RUNTIME_PROFILE_FIELDS = {
    "agentic": ("boolean", "Agentic Loop", None, "Enable multi-step tool-calling agentic execution."),
    "agentic_timeout_secs": ("integer", "Agentic Timeout (s)", None, "Maximum duration in seconds for an agentic run."),
    "parallel_tools": ("nullable_boolean", "Parallel Tools", None, "Execute independent tool calls concurrently (Inherit uses global default)."),
    "single_tool_rounds": ("nullable_boolean", "Single Tool Rounds", None, "Request one native tool call per provider turn when supported."),
    "strict_tool_parsing": ("boolean", "Strict Tool Parsing", None, "Reject malformed tool-call payloads instead of recovering loosely."),
    "deferred_builtin_tools": ("boolean", "Deferred Built-In Tools", None, "Register built-in tools lazily on demand."),
    "compact_context": ("nullable_boolean", "Compact Context", None, "Use compact context formatting (Inherit uses global default)."),
    "context_compact_ratio": ("number", "Context Compact Ratio", None, "Fraction of context capacity that triggers proactive trimming (0 to 1)."),
    "max_context_tokens": ("integer", "Max Context Tokens", None, "Token cap before history trimming (0 disables proactive trimming)."),
    "max_history_messages": ("integer", "Max History Messages", None, "Retained session history limit (blank inherits default of 50)."),
    "max_tool_iterations": ("integer", "Max Tool Iterations", None, "Maximum tool-call iterations per run (0 inherits global default)."),
    "max_actions_per_hour": ("integer", "Max Actions / Hour", None, "Per-sender hourly action budget."),
    "max_cost_per_day_cents": ("integer", "Max Cost / Day (cents)", None, "Daily spend ceiling in cents (0 inherits global limit)."),
    "max_delegation_depth": ("integer", "Max Delegation Depth", None, "Maximum recursion depth for delegated subagents (0 inherits default)."),
    "shell_timeout_secs": ("integer", "Shell Timeout (s)", None, "Shell subprocess timeout in seconds (0 inherits global timeout)."),
    "memory_recall_limit": ("integer", "Memory Recall Limit", None, "Max memory entries injected per turn (0 for unlimited)."),
    "keep_tool_context_turns": ("integer", "Keep Tool Context Turns", None, "Prior completed turns retaining full tool-call rows."),
    "max_system_prompt_chars": ("integer", "Max System Prompt Chars", None, "Character cap for assembled system prompts."),
    "max_tool_result_chars": ("integer", "Max Tool Result Chars", None, "Character cap for individual tool outputs."),
    "prompt_injection_mode": ("select", "Skills Prompt Mode", ["", "full", "compact"], "How skills are injected into the system prompt. Blank inherits global setting."),
    "tool_dispatcher": ("string", "Tool Dispatcher", None, "Tool dispatch strategy (e.g. auto). Blank inherits global default."),
    "tool_call_dedup_exempt": ("strings", "Tool Dedup Exempt", None, "Tools exempt from within-turn duplicate-call checks."),
}

_MCP_FIELDS = {
    "enabled": ("boolean", "Enable MCP", True, "Enable external MCP tool loading."),
    "deferred_loading": ("boolean", "Deferred Tool Loading", False, "Load MCP tool schemas on demand via tool_search instead of eagerly including them in context."),
}

_KNOWN_RISK_PROFILE_DESCRIPTIONS = {
    "default": "Balanced safety-first guardrails for general everyday tasks.",
    "supervised": "Acts with workspace boundaries and requires approval for risky operations.",
    "yolo": "High-autonomy execution with relaxed safety gates for trusted workflows.",
    "unbounded": "Unrestricted autonomy profile with minimal command or path constraints.",
    "readonly": "Observation-only profile that prevents mutating or executing actions.",
}

_KNOWN_RUNTIME_PROFILE_DESCRIPTIONS = {
    "default": "Standard execution budgets, history limits, and tool loop pacing.",
    "unbounded": "Extended timeouts, larger context windows, and high tool-iteration ceilings.",
    "compact": "Tighter history retention and smaller context budgets for fast responses.",
}


def _describe_risk_profile(name: str, table: dict) -> str:
    preset = _KNOWN_RISK_PROFILE_DESCRIPTIONS.get(name.lower())
    if preset:
        return preset
    level = table.get("level")
    sandbox = table.get("sandbox_enabled")
    parts = [f"Custom risk profile '{name}'"]
    if isinstance(level, str) and level:
        parts.append(f"autonomy: {level}")
    if isinstance(sandbox, bool):
        parts.append("sandboxed" if sandbox else "unsandboxed")
    return " · ".join(parts)


def _describe_runtime_profile(name: str, table: dict) -> str:
    preset = _KNOWN_RUNTIME_PROFILE_DESCRIPTIONS.get(name.lower())
    if preset:
        return preset
    parts = [f"Custom runtime profile '{name}'"]
    if isinstance(table.get("agentic"), bool):
        parts.append("agentic" if table["agentic"] else "single-turn")
    if isinstance(table.get("max_tool_iterations"), int) and table["max_tool_iterations"] > 0:
        parts.append(f"up to {table['max_tool_iterations']} tool iterations")
    return " · ".join(parts)


def _options_with_current(options: list | None, current: Any) -> list | None:
    if options is None:
        return None
    result = list(options)
    if isinstance(current, str) and current not in result:
        result.append(current)
    return result


_RISK_PROFILE_BOOL_DEFAULTS = {
    "workspace_only": True,
    "block_high_risk_commands": True,
    "require_approval_for_medium_risk": True,
    "deny_all_tools": False,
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

    fields: Dict[str, Dict[str, Any]] = {}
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

    risk_profiles = document.get("risk_profiles", {})
    risk_profile_names = []
    if isinstance(risk_profiles, dict):
        for rp_name, rp in risk_profiles.items():
            if not isinstance(rp, dict) or "." in rp_name:
                continue
            risk_profile_names.append(rp_name)
            for key, (kind, label, options, description) in _RISK_PROFILE_FIELDS.items():
                if key in _RISK_PROFILE_LEGACY_ONLY and key not in rp:
                    continue
                if "." in key:
                    sub, subkey = key.split(".")
                    sub_dict = rp.get(sub, {})
                    val = sub_dict.get(subkey) if isinstance(sub_dict, dict) else None
                else:
                    val = rp.get(key)
                if kind == "strings":
                    norm_val: Any = val if isinstance(val, list) else []
                elif kind == "boolean":
                    norm_val = bool(val) if val is not None else _RISK_PROFILE_BOOL_DEFAULTS.get(key, False)
                elif kind == "nullable_boolean":
                    norm_val = val if isinstance(val, bool) else None
                else:
                    norm_val = val if val is not None else ""
                entry: Dict[str, Any] = {
                    "label": label,
                    "type": kind,
                    "value": norm_val,
                    "description": description,
                    "group": f"risk_profiles.{rp_name}",
                }
                resolved_opts = _options_with_current(options, norm_val)
                if resolved_opts is not None:
                    entry["options"] = resolved_opts
                fields[f"risk_profiles.{rp_name}.{key}"] = entry

    runtime_profiles = document.get("runtime_profiles", {})
    runtime_profile_names = []
    if isinstance(runtime_profiles, dict):
        for rt_name, rt in runtime_profiles.items():
            if not isinstance(rt, dict) or "." in rt_name:
                continue
            runtime_profile_names.append(rt_name)
            for key, (kind, label, options, description) in _RUNTIME_PROFILE_FIELDS.items():
                val = rt.get(key)
                if kind == "strings":
                    norm_val = val if isinstance(val, list) else []
                elif kind == "boolean":
                    norm_val = bool(val) if val is not None else False
                elif kind == "nullable_boolean":
                    norm_val = val if isinstance(val, bool) else None
                elif kind in ("integer", "number"):
                    norm_val = val if val is not None else None
                else:
                    norm_val = val if val is not None else ""
                entry = {
                    "label": label,
                    "type": kind,
                    "value": norm_val,
                    "description": description,
                    "group": f"runtime_profiles.{rt_name}",
                }
                resolved_opts = _options_with_current(options, norm_val)
                if resolved_opts is not None:
                    entry["options"] = resolved_opts
                fields[f"runtime_profiles.{rt_name}.{key}"] = entry

    if risk_profile_names:
        current_rp = agent.get("risk_profile") if isinstance(agent.get("risk_profile"), str) else ""
        fields["agent.risk_profile"] = {
            "label": "Active Risk Profile",
            "type": "select",
            "value": current_rp,
            "options": _options_with_current([""] + risk_profile_names, current_rp),
            "description": "Risk profile applied to this agent.",
            "group": "agent",
        }
    if runtime_profile_names:
        current_rt = agent.get("runtime_profile") if isinstance(agent.get("runtime_profile"), str) else ""
        fields["agent.runtime_profile"] = {
            "label": "Active Runtime Profile",
            "type": "select",
            "value": current_rt,
            "options": _options_with_current([""] + runtime_profile_names, current_rt),
            "description": "Runtime execution profile applied to this agent.",
            "group": "agent",
        }

    mcp_table = document.get("mcp", {})
    if not isinstance(mcp_table, dict):
        mcp_table = {}
    for key, (kind, label, default_val, description) in _MCP_FIELDS.items():
        val = mcp_table.get(key)
        fields[f"mcp.{key}"] = {
            "label": label,
            "type": kind,
            "value": bool(val) if isinstance(val, bool) else default_val,
            "description": description,
            "group": "mcp",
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

    risk_meta = []
    risk_profiles = document.get("risk_profiles", {})
    if isinstance(risk_profiles, dict):
        for rp_name, rp in risk_profiles.items():
            if isinstance(rp, dict) and "." not in rp_name:
                risk_meta.append({"name": rp_name, "description": _describe_risk_profile(rp_name, rp)})

    runtime_meta = []
    runtime_profiles = document.get("runtime_profiles", {})
    if isinstance(runtime_profiles, dict):
        for rt_name, rt in runtime_profiles.items():
            if isinstance(rt, dict) and "." not in rt_name:
                runtime_meta.append({"name": rt_name, "description": _describe_runtime_profile(rt_name, rt)})

    mcp_servers = []
    mcp_table = document.get("mcp", {})
    if isinstance(mcp_table, dict) and isinstance(mcp_table.get("servers"), list):
        for item in mcp_table["servers"]:
            if not isinstance(item, dict):
                continue
            mcp_servers.append({
                "name": str(item.get("name", "")),
                "transport": str(item.get("transport", "stdio")),
                "url": str(item.get("url")) if item.get("url") else None,
                "command": str(item.get("command")) if item.get("command") else None,
                "args": [str(a) for a in item.get("args", [])] if isinstance(item.get("args"), list) else [],
                "toolTimeoutSecs": item.get("tool_timeout_secs") if isinstance(item.get("tool_timeout_secs"), int) and not isinstance(item.get("tool_timeout_secs"), bool) else None,
                "hasSecretEnv": bool(isinstance(item.get("env"), dict) and len(item.get("env")) > 0),
                "hasSecretHeaders": bool(isinstance(item.get("headers"), dict) and len(item.get("headers")) > 0),
                "hasAuthHeader": bool(
                    isinstance(item.get("headers"), dict)
                    and any(
                        str(k).lower() == "authorization" and isinstance(v, str) and bool(v.strip())
                        for k, v in item.get("headers", {}).items()
                    )
                ),
                "source": "mcp.servers",
            })
    legacy_mcp = document.get("mcp_servers", {})
    if isinstance(legacy_mcp, dict):
        for name, item in legacy_mcp.items():
            if not isinstance(item, dict):
                continue
            mcp_servers.append({
                "name": str(name),
                "transport": str(item.get("transport", "http" if item.get("url") else "stdio")),
                "url": str(item.get("url")) if item.get("url") else None,
                "command": str(item.get("command")) if item.get("command") else None,
                "args": [str(a) for a in item.get("args", [])] if isinstance(item.get("args"), list) else [],
                "toolTimeoutSecs": item.get("tool_timeout_secs") if isinstance(item.get("tool_timeout_secs"), int) and not isinstance(item.get("tool_timeout_secs"), bool) else None,
                "hasSecretEnv": bool(isinstance(item.get("env"), dict) and len(item.get("env")) > 0),
                "hasSecretHeaders": bool(isinstance(item.get("headers"), dict) and len(item.get("headers")) > 0),
                "hasAuthHeader": bool(
                    isinstance(item.get("headers"), dict)
                    and any(
                        str(k).lower() == "authorization" and isinstance(v, str) and bool(v.strip())
                        for k, v in item.get("headers", {}).items()
                    )
                ),
                "source": f"mcp_servers.{name}",
            })

    agent_table = document["agents"][agent]
    return {
        "revision": hashlib.sha256(content).hexdigest(),
        "agent": agent,
        "provider": provider,
        "activeRiskProfile": agent_table.get("risk_profile") if isinstance(agent_table, dict) else None,
        "activeRuntimeProfile": agent_table.get("runtime_profile") if isinstance(agent_table, dict) else None,
        "riskProfiles": risk_meta,
        "runtimeProfiles": runtime_meta,
        "mcpServers": mcp_servers,
        "fields": {key: value for key, value in fields.items() if not key.startswith("model.")},
        "profiles": profiles,
    }


def _apply_mcp_servers(document: Any, submitted: list[Any]) -> None:
    existing_by_name: Dict[str, Dict[str, Any]] = {}
    mcp_table = document.get("mcp")
    if isinstance(mcp_table, dict) and isinstance(mcp_table.get("servers"), list):
        for item in mcp_table["servers"]:
            if isinstance(item, dict) and item.get("name"):
                existing_by_name[str(item["name"])] = dict(item)
    legacy_table = document.get("mcp_servers")
    legacy_by_name: Dict[str, Dict[str, Any]] = {}
    if isinstance(legacy_table, dict):
        for legacy_name, item in legacy_table.items():
            if isinstance(item, dict):
                legacy_by_name[str(legacy_name)] = dict(item)

    seen_names: set[str] = set()
    kept_legacy_names: set[str] = set()
    aot = tomlkit.aot()

    for idx, raw in enumerate(submitted):
        if not isinstance(raw, dict):
            raise RepairError(f"MCP server entry #{idx + 1} must be an object.")
        name = raw.get("name")
        if not isinstance(name, str) or not name.strip():
            raise RepairError(f"MCP server entry #{idx + 1} requires a non-empty name.")
        name = name.strip()
        if name in seen_names:
            raise RepairError(f"Duplicate MCP server name: {name}")
        seen_names.add(name)

        transport = raw.get("transport")
        if transport not in ("stdio", "http", "sse"):
            raise RepairError(f"Invalid transport for MCP server '{name}': expected stdio, http, or sse.")

        previous_name = raw.get("previousName")
        lookup = str(previous_name).strip() if isinstance(previous_name, str) and previous_name.strip() else name
        source = raw.get("source")
        is_legacy_entry = isinstance(source, str) and source.startswith("mcp_servers.")

        if is_legacy_entry and lookup in legacy_by_name:
            kept_legacy_names.add(lookup)
            base_entry = legacy_by_name[lookup]
        elif lookup in existing_by_name:
            base_entry = existing_by_name[lookup]
        elif lookup in legacy_by_name:
            kept_legacy_names.add(lookup)
            base_entry = legacy_by_name[lookup]
        else:
            base_entry = {}

        if is_legacy_entry and lookup == name and raw.get("migrateToV4") is not True:
            # Keep untouched legacy [mcp_servers.<name>] tables in place
            continue

        table = tomlkit.table()
        # Preserve existing secret env/headers and untouched optional schema properties
        for extra_key, extra_val in base_entry.items():
            if extra_key in ("name", "transport", "url", "command", "args", "tool_timeout_secs"):
                continue
            table[extra_key] = extra_val

        table["name"] = name
        table["transport"] = transport

        if transport == "stdio":
            command = raw.get("command")
            if not isinstance(command, str) or not command.strip():
                raise RepairError(f"MCP server '{name}' requires a command for stdio transport.")
            args = raw.get("args", [])
            if not isinstance(args, list) or not all(isinstance(arg, str) for arg in args):
                raise RepairError(f"MCP server '{name}' args must be a list of strings.")
            table["command"] = command.strip()
            if args:
                table["args"] = [a for a in args if a]
        else:
            url = raw.get("url")
            if not isinstance(url, str) or not url.strip():
                raise RepairError(f"MCP server '{name}' requires a URL for {transport} transport.")
            url = url.strip()
            if not (url.startswith("http://") or url.startswith("https://")):
                raise RepairError(f"MCP server '{name}' URL must start with http:// or https://.")
            table["url"] = url
            auth_header = raw.get("authorizationHeader")
            if auth_header is not None:
                if not isinstance(auth_header, str):
                    raise RepairError(f"MCP server '{name}' Authorization header must be a string.")
                if auth_header.strip():
                    existing_headers = table.get("headers")
                    headers_table = tomlkit.table()
                    if isinstance(existing_headers, dict):
                        for hk, hv in existing_headers.items():
                            headers_table[hk] = hv
                    headers_table["Authorization"] = auth_header.strip()
                    table["headers"] = headers_table

        timeout = raw.get("toolTimeoutSecs")
        if timeout is not None:
            if type(timeout) is not int or timeout < 0:
                raise RepairError(f"MCP server '{name}' tool_timeout_secs must be a non-negative integer.")
            table["tool_timeout_secs"] = timeout

        aot.append(table)

    # Remove any legacy [mcp_servers.<name>] tables that were deleted or migrated to [[mcp.servers]]
    if isinstance(legacy_table, dict):
        migrated_or_removed = [
            key for key in list(legacy_table.keys())
            if str(key) not in kept_legacy_names or any(
                isinstance(r, dict)
                and str(r.get("source", "")) == f"mcp_servers.{key}"
                and (r.get("migrateToV4") is True or str(r.get("name", "")).strip() != str(key))
                for r in submitted
            )
        ]
        for key in migrated_or_removed:
            legacy_table.pop(key, None)
        if len(legacy_table) == 0:
            document.pop("mcp_servers", None)

    if "mcp" not in document or not isinstance(document["mcp"], dict):
        document["mcp"] = tomlkit.table()
    if len(aot) > 0:
        document["mcp"]["servers"] = aot
    else:
        document["mcp"].pop("servers", None)


def save_form(
    manager: Any,
    revision: str,
    changes: Dict[str, Any],
    provider: str | None = None,
    mcp_servers: list[Any] | None = None,
) -> Dict[str, str]:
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
    if not changes and provider == current_provider and mcp_servers is None:
        raise RepairError("No changes to save.")
    if provider != current_provider:
        document["agents"][agent]["model_provider"] = provider
    for key, value in changes.items():
        if key not in fields:
            raise RepairError(f"Unsupported ZeroClaw field: {key}")
        meta = fields[key]
        kind = meta["type"]
        parts = key.split(".")
        allow_zero_int = parts[0] == "runtime_profiles"
        options = meta.get("options")
        valid = (
            (kind == "boolean" and isinstance(value, bool))
            or (kind == "nullable_boolean" and (value is None or isinstance(value, bool)))
            or (kind == "string" and isinstance(value, str))
            or (kind == "select" and isinstance(value, str) and (options is None or value in options))
            or (kind == "integer" and (value is None or (type(value) is int and (value >= 0 if allow_zero_int else value > 0))))
            or (kind == "number" and (value is None or (type(value) in (int, float) and 0 <= value <= (1 if key.endswith(".context_compact_ratio") else 2))))
            or (kind == "strings" and isinstance(value, list) and all(isinstance(item, str) and item for item in value))
        )
        if not valid or (key == "model.model" and not value.strip()):
            raise RepairError(f"Invalid value for {meta['label']}.")
        if parts[0] == "model":
            target = target_profile
            field = parts[-1]
        elif parts[0] == "agent":
            target = document["agents"][agent]
            field = parts[1]
        elif parts[0] == "risk_profiles":
            rp_name = parts[1]
            if "risk_profiles" not in document or not isinstance(document["risk_profiles"], dict):
                document["risk_profiles"] = tomlkit.table()
            if rp_name not in document["risk_profiles"] or not isinstance(document["risk_profiles"][rp_name], dict):
                document["risk_profiles"][rp_name] = tomlkit.table()
            target = document["risk_profiles"][rp_name]
            if len(parts) == 4 and parts[2] == "delegation_policy":
                if "delegation_policy" not in target or not isinstance(target["delegation_policy"], dict):
                    target["delegation_policy"] = tomlkit.table()
                target = target["delegation_policy"]
                field = parts[3]
            else:
                field = parts[2]
        elif parts[0] == "runtime_profiles":
            rt_name = parts[1]
            if "runtime_profiles" not in document or not isinstance(document["runtime_profiles"], dict):
                document["runtime_profiles"] = tomlkit.table()
            if rt_name not in document["runtime_profiles"] or not isinstance(document["runtime_profiles"][rt_name], dict):
                document["runtime_profiles"][rt_name] = tomlkit.table()
            target = document["runtime_profiles"][rt_name]
            field = parts[2]
        elif parts[0] == "mcp":
            if "mcp" not in document or not isinstance(document["mcp"], dict):
                document["mcp"] = tomlkit.table()
            target = document["mcp"]
            field = parts[1]
        else:
            target = document["channels"][parts[1]][parts[2]]
            field = parts[-1]
        if value is None or (kind in ("string", "select") and value == "" and field != "model"):
            target.pop(field, None)
        else:
            target[field] = value
    if mcp_servers is not None:
        _apply_mcp_servers(document, mcp_servers)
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
