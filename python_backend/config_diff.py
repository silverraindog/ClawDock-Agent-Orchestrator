"""Pure-stdlib native config line-diff, secret redaction, persistence verification,
and MCP stdio probe parsing helpers shared across FastAPI routers and unit tests."""

from __future__ import annotations

import json
import re
from typing import Any, Dict, List, Optional

try:
    import tomllib  # Python 3.11+
except ImportError:  # pragma: no cover
    tomllib = None  # type: ignore[assignment]

_SECRET_KV_RE = re.compile(
    r'^(\s*(?:["\']?)(?:api[_-]?key|apikey|bot[_-]?token|access[_-]?token|auth[_-]?token|'
    r'signing[_-]?secret|app[_-]?token|secret[_-]?key|password|token|authorization)(?:["\']?)\s*[:=]\s*)(.+)$',
    re.IGNORECASE,
)
_INLINE_TOKEN_RE = re.compile(
    r'\b(sk-(?:or-|ant-|proj-)?[A-Za-z0-9_-]{10,}|gsk_[A-Za-z0-9]{10,}|xox[baop]-[A-Za-z0-9-]{10,}|'
    r'[MN][A-Za-z\d_-]{20,}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{25,}|\d{8,12}:[A-Za-z0-9_-]{30,})\b'
)


def _is_env_or_placeholder(raw_val: str) -> bool:
    cleaned = raw_val.strip().strip('"\', ').strip()
    if not cleaned or cleaned.lower() in {"null", '""', "''", "none", "placeholder", "changeme", "your_token_here", "your-token-here", "local", "token"}:
        return True
    if cleaned.startswith(("env:", "$", "${")) or "***" in cleaned or "••" in cleaned:
        return True
    if cleaned.startswith("<") and cleaned.endswith(">"):
        return True
    return False


def redact_secrets_in_text(text: str) -> str:
    """Mask literal API keys and tokens in YAML/TOML/JSON lines while preserving env: references."""
    if not text:
        return ""
    out: List[str] = []
    for line in text.replace("\r\n", "\n").split("\n"):
        redacted = _INLINE_TOKEN_RE.sub("[REDACTED]", line)
        match = _SECRET_KV_RE.match(redacted)
        if match:
            prefix, rhs = match.group(1), match.group(2).strip()
            trailing_comma = "," if rhs.endswith(",") else ""
            if not _is_env_or_placeholder(rhs) and not rhs.startswith(("{", "[")):
                redacted = f'{prefix}"[REDACTED]"{trailing_comma}'
        out.append(redacted)
    return "\n".join(out)


def compute_unified_line_diff(
    current_text: str,
    proposed_text: str,
    max_lines: int = 400,
) -> Dict[str, Any]:
    """Compute a redacted LCS line-by-line unified diff."""
    old_lines = redact_secrets_in_text(current_text).split("\n")[:max_lines]
    new_lines = redact_secrets_in_text(proposed_text).split("\n")[:max_lines]
    if old_lines and old_lines[-1] == "":
        old_lines.pop()
    if new_lines and new_lines[-1] == "":
        new_lines.pop()

    m = len(old_lines)
    n = len(new_lines)
    dp = [[0] * (n + 1) for _ in range(m + 1)]
    for i in range(m - 1, -1, -1):
        row = dp[i]
        next_row = dp[i + 1]
        oi = old_lines[i]
        for j in range(n - 1, -1, -1):
            if oi == new_lines[j]:
                row[j] = next_row[j + 1] + 1
            else:
                row[j] = next_row[j] if next_row[j] >= row[j + 1] else row[j + 1]

    lines: List[Dict[str, Any]] = []
    i = 0
    j = 0
    added_count = 0
    removed_count = 0

    while i < m and j < n:
        if old_lines[i] == new_lines[j]:
            lines.append({"type": "context", "line": old_lines[i], "oldLineNo": i + 1, "newLineNo": j + 1})
            i += 1
            j += 1
        elif dp[i + 1][j] >= dp[i][j + 1]:
            lines.append({"type": "remove", "line": old_lines[i], "oldLineNo": i + 1, "newLineNo": None})
            removed_count += 1
            i += 1
        else:
            lines.append({"type": "add", "line": new_lines[j], "oldLineNo": None, "newLineNo": j + 1})
            added_count += 1
            j += 1
    while i < m:
        lines.append({"type": "remove", "line": old_lines[i], "oldLineNo": i + 1, "newLineNo": None})
        removed_count += 1
        i += 1
    while j < n:
        lines.append({"type": "add", "line": new_lines[j], "oldLineNo": None, "newLineNo": j + 1})
        added_count += 1
        j += 1

    return {
        "hasChanges": added_count > 0 or removed_count > 0,
        "addedCount": added_count,
        "removedCount": removed_count,
        "lines": lines,
    }


def _extract_yaml_scalar(text: str, key: str) -> Optional[str]:
    match = re.search(rf'^\s*{re.escape(key)}\s*:\s*["\']?([^"\'\n#]+)["\']?\s*$', text, re.MULTILINE)
    if match:
        val = match.group(1).strip()
        return val or None
    return None


def _extract_hermes_yaml_facts(native_content: str) -> Dict[str, Any]:
    """Extract model, provider, and mcp_servers entries from Hermes config.yaml with stdlib only."""
    model = None
    provider = None
    mcp_names: List[str] = []
    everos_configured = False
    everos_transport: Optional[str] = None

    in_model = False
    model_indent = -1
    in_mcp = False
    mcp_indent = -1
    current_mcp_name: Optional[str] = None
    current_mcp_indent = -1

    for raw_line in native_content.replace("\r\n", "\n").splitlines():
        if not raw_line.strip() or raw_line.lstrip().startswith("#"):
            continue
        indent = len(raw_line) - len(raw_line.lstrip(" "))
        stripped = raw_line.strip()

        if re.match(r"^model\s*:\s*$", stripped) and indent == 0:
            in_model = True
            model_indent = indent
            in_mcp = False
            continue
        if re.match(r"^mcp_servers\s*:\s*(?:\{\s*\})?$", stripped) and indent == 0:
            in_mcp = True
            mcp_indent = indent
            in_model = False
            current_mcp_name = None
            continue
        if indent == 0 and ":" in stripped:
            in_model = False
            in_mcp = False
            current_mcp_name = None

        if in_model and indent > model_indent:
            key, _, val = stripped.partition(":")
            clean_val = val.strip().strip('"\'')
            k = key.strip()
            if k in {"default", "model", "model_name"} and clean_val:
                model = clean_val
            elif k == "provider" and clean_val:
                provider = clean_val
        elif in_mcp and indent > mcp_indent:
            key, _, val = stripped.partition(":")
            k = key.strip()
            v = val.strip().strip('"\'')
            if current_mcp_name is None or indent <= current_mcp_indent:
                if not v and k:
                    current_mcp_name = k
                    current_mcp_indent = indent
                    if k not in mcp_names:
                        mcp_names.append(k)
                    if "everos" in k.lower():
                        everos_configured = True
            else:
                if current_mcp_name and "everos" in current_mcp_name.lower():
                    if k == "command" and v:
                        everos_transport = "stdio"
                    elif k == "url" and v and everos_transport is None:
                        everos_transport = "http"

    if model is None:
        model = _extract_yaml_scalar(native_content, "default") or _extract_yaml_scalar(native_content, "model")
    if provider is None:
        provider = _extract_yaml_scalar(native_content, "provider")

    return {
        "parsedOk": True,
        "persistedModel": model,
        "persistedProvider": provider,
        "mcpServersFound": mcp_names,
        "everosConfigured": everos_configured,
        "everosTransport": everos_transport,
    }


def extract_persistence_facts_from_native(agent_id: str, native_content: str) -> Dict[str, Any]:
    """Inspect rendered YAML/TOML/JSON native config text and extract persisted verification fields."""
    empty = {
        "parsedOk": False,
        "persistedModel": None,
        "persistedProvider": None,
        "mcpServersFound": [],
        "everosConfigured": False,
        "everosTransport": None,
    }
    if not isinstance(native_content, str) or not native_content.strip():
        return {**empty, "parseError": "Empty configuration file"}

    try:
        if agent_id == "hermes-agent":
            return _extract_hermes_yaml_facts(native_content)

        if agent_id == "zeroclaw":
            doc: Dict[str, Any] = {}
            if tomllib is not None:
                doc = tomllib.loads(native_content)
            model = doc.get("default_model") or (doc.get("model") or {}).get("model")
            provider = doc.get("default_provider") or (doc.get("model") or {}).get("provider")
            mcp_names: List[str] = []
            everos_configured = False
            everos_transport: Optional[str] = None
            servers = (doc.get("mcp") or {}).get("servers")
            if isinstance(servers, list):
                for entry in servers:
                    if isinstance(entry, dict) and isinstance(entry.get("name"), str):
                        name = entry["name"]
                        mcp_names.append(name)
                        if "everos" in name.lower():
                            everos_configured = True
                            everos_transport = entry.get("transport") or ("stdio" if entry.get("command") else "http" if entry.get("url") else None)
            return {
                "parsedOk": True,
                "persistedModel": str(model) if model else None,
                "persistedProvider": str(provider) if provider else None,
                "mcpServersFound": mcp_names,
                "everosConfigured": everos_configured,
                "everosTransport": everos_transport,
            }

        doc_json = json.loads(native_content)
        if not isinstance(doc_json, dict):
            return {**empty, "parseError": "JSON root must be an object"}

        model = None
        provider = None
        mcp_names = []
        everos_configured = False
        everos_transport = None

        if agent_id == "openclaw":
            defaults_model = ((doc_json.get("agents") or {}).get("defaults") or {}).get("model")
            primary_ref = (
                defaults_model
                if isinstance(defaults_model, str)
                else (defaults_model.get("primary") if isinstance(defaults_model, dict) else "")
            ) or ""
            if "/" in primary_ref:
                provider, model = primary_ref.split("/", 1)
            elif primary_ref:
                model = primary_ref
            else:
                model = (doc_json.get("model") or {}).get("model") if isinstance(doc_json.get("model"), dict) else None
                provider = (doc_json.get("model") or {}).get("provider") if isinstance(doc_json.get("model"), dict) else None

            raw_servers = ((doc_json.get("mcp") or {}).get("servers")) or doc_json.get("mcpServers")
        else:
            model = ((doc_json.get("agents") or {}).get("defaults") or {}).get("model_name") or (
                (doc_json.get("model") or {}).get("model") if isinstance(doc_json.get("model"), dict) else None
            )
            model_list = doc_json.get("model_list")
            if isinstance(model_list, list) and model_list and isinstance(model_list[0], dict):
                provider = model_list[0].get("provider")
            if not provider and isinstance(doc_json.get("model"), dict):
                provider = doc_json["model"].get("provider")
            raw_servers = (((doc_json.get("tools") or {}).get("mcp") or {}).get("servers")) or doc_json.get("mcpServers")

        if isinstance(raw_servers, dict):
            for name, entry in raw_servers.items():
                mcp_names.append(str(name))
                if "everos" in str(name).lower():
                    everos_configured = True
                    if isinstance(entry, dict):
                        everos_transport = "stdio" if entry.get("command") else ("http" if entry.get("url") else None)
        elif isinstance(raw_servers, list):
            for entry in raw_servers:
                if isinstance(entry, dict):
                    name = entry.get("name") or entry.get("id")
                    if isinstance(name, str) and name:
                        mcp_names.append(name)
                        if "everos" in name.lower():
                            everos_configured = True
                            everos_transport = entry.get("transport") or ("stdio" if entry.get("command") else "http" if entry.get("url") else None)

        return {
            "parsedOk": True,
            "persistedModel": str(model) if model else None,
            "persistedProvider": str(provider) if provider else None,
            "mcpServersFound": mcp_names,
            "everosConfigured": everos_configured,
            "everosTransport": everos_transport,
        }
    except Exception as exc:
        return {**empty, "parseError": str(exc)}


def build_stdio_mcp_probe_stdin() -> str:
    """Return newline-delimited JSON-RPC 2.0 initialize + initialized + tools/list frames."""
    init_req = json.dumps({
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": {"name": "clawdock-stdio-probe", "version": "1.0.0"},
        },
    })
    notify_req = json.dumps({"jsonrpc": "2.0", "method": "notifications/initialized"})
    tools_req = json.dumps({"jsonrpc": "2.0", "id": 2, "method": "tools/list", "params": {}})
    return f"{init_req}\n{notify_req}\n{tools_req}\n"


def _sanitize_tool_schema(raw: Any, max_bytes: int = 32768) -> Optional[Dict[str, Any]]:
    if not isinstance(raw, dict):
        return None
    unsafe = {"__proto__", "constructor", "prototype"}

    def _strip(val: Any) -> Any:
        if isinstance(val, dict):
            return {k: _strip(v) for k, v in val.items() if k not in unsafe}
        if isinstance(val, list):
            return [_strip(v) for v in val]
        return val

    cleaned = _strip(raw)
    try:
        if len(json.dumps(cleaned)) > max_bytes:
            return None
    except Exception:
        return None
    return cleaned


def build_stdio_mcp_tool_call_stdin(
    tool_name: str, tool_args: Dict[str, Any], request_id: int = 2
) -> Tuple[str, Dict[str, Any]]:
    """Return newline-delimited JSON-RPC 2.0 initialize + initialized + tools/call frames."""
    init_req = {
        "jsonrpc": "2.0",
        "id": 1,
        "method": "initialize",
        "params": {
            "protocolVersion": "2024-11-05",
            "capabilities": {},
            "clientInfo": {"name": "clawdock-tool-inspector", "version": "1.0.0"},
        },
    }
    notify_req = {"jsonrpc": "2.0", "method": "notifications/initialized"}
    rpc_request = {
        "jsonrpc": "2.0",
        "id": request_id,
        "method": "tools/call",
        "params": {"name": tool_name, "arguments": tool_args},
    }
    stdin_text = "\n".join(json.dumps(m) for m in (init_req, notify_req, rpc_request)) + "\n"
    return stdin_text, rpc_request


def parse_stdio_mcp_tool_call_output(stdout_text: str, request_id: int = 2) -> Dict[str, Any]:
    """Parse initialize + tools/call JSON-RPC 2.0 frames emitted by a stdio MCP server."""
    protocol_version: Optional[str] = None
    server_info: Optional[Dict[str, Optional[str]]] = None
    rpc_response: Optional[Dict[str, Any]] = None
    init_ok = False

    for raw_line in (stdout_text or "").splitlines():
        line = raw_line.strip()
        if not line or not line.startswith("{"):
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        if not isinstance(msg, dict):
            continue
        msg_id = msg.get("id")
        if msg_id == 1 and isinstance(msg.get("result"), dict):
            init_ok = True
            res = msg["result"]
            if isinstance(res.get("protocolVersion"), str):
                protocol_version = res["protocolVersion"][:64]
            raw_info = res.get("serverInfo")
            if isinstance(raw_info, dict) and isinstance(raw_info.get("name"), str):
                server_info = {
                    "name": raw_info["name"][:128],
                    "version": raw_info["version"][:64] if isinstance(raw_info.get("version"), str) else None,
                }
        elif msg_id == request_id or (msg_id != 1 and ("result" in msg or "error" in msg)):
            rpc_response = msg

    return {
        "reachable": init_ok,
        "protocolVersion": protocol_version,
        "serverInfo": server_info,
        "rpcResponse": rpc_response,
    }


def parse_stdio_mcp_probe_output(stdout_text: str) -> Dict[str, Any]:
    """Parse initialize + tools/list JSON-RPC 2.0 frames emitted by a stdio MCP server."""
    protocol_version: Optional[str] = None
    server_info: Optional[Dict[str, Optional[str]]] = None
    tools: List[Dict[str, Any]] = []
    tools_error: Optional[str] = None
    init_ok = False

    for raw_line in (stdout_text or "").splitlines():
        line = raw_line.strip()
        if not line or not line.startswith("{"):
            continue
        try:
            msg = json.loads(line)
        except Exception:
            continue
        if not isinstance(msg, dict):
            continue
        msg_id = msg.get("id")
        if msg_id == 1:
            if isinstance(msg.get("result"), dict):
                init_ok = True
                res = msg["result"]
                if isinstance(res.get("protocolVersion"), str):
                    protocol_version = res["protocolVersion"]
                raw_info = res.get("serverInfo")
                if isinstance(raw_info, dict) and isinstance(raw_info.get("name"), str):
                    server_info = {
                        "name": raw_info["name"][:128],
                        "version": raw_info["version"][:64] if isinstance(raw_info.get("version"), str) else None,
                    }
        elif msg_id == 2:
            if isinstance(msg.get("error"), dict):
                tools_error = str(msg["error"].get("message") or "tools/list returned an error")[:160]
            elif isinstance(msg.get("result"), dict) and isinstance(msg["result"].get("tools"), list):
                for entry in msg["result"]["tools"][:100]:
                    if not isinstance(entry, dict):
                        continue
                    name = entry.get("name").strip() if isinstance(entry.get("name"), str) else ""
                    if not name:
                        continue
                    desc = entry.get("description").strip() if isinstance(entry.get("description"), str) else ""
                    item: Dict[str, Any] = {"name": name[:128], "description": desc[:280]}
                    schema = _sanitize_tool_schema(entry.get("inputSchema"))
                    if schema is not None:
                        item["inputSchema"] = schema
                    tools.append(item)

    return {
        "reachable": init_ok,
        "protocolVersion": protocol_version,
        "serverInfo": server_info,
        "tools": tools,
        "toolsError": tools_error,
    }
