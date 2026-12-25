"""Safe reader, validator, secret-redacting serializer, and writer for everos.toml."""

from __future__ import annotations

import copy
import datetime
import json
import os
import re
from pathlib import Path
from typing import Any, Dict, List, Optional, Tuple
from urllib.parse import urlsplit

try:
    import tomllib  # Python 3.11+
except ImportError:  # pragma: no cover
    import tomli as tomllib  # type: ignore[no-redef]

EVEROS_TOML_HOST_MOUNT = "/opt/bots/home/everos/everos.toml"
EVEROS_TOML_CONTAINER_MOUNT = "/data/everos/everos.toml"
REDACTED_MARKER = "<REDACTED>"

_ALLOWED_LOG_LEVELS = {"debug", "info", "warning", "error"}
_ALLOWED_STORAGE_ENGINES = {"markdown_sqlite_lancedb", "markdown_sqlite", "markdown_only"}
_ENV_INTERP_RE = re.compile(r"^\$\{[A-Z0-9_]+\}$")


def create_default_everos_toml_config() -> Dict[str, Any]:
    return {
        "server": {
            "port": 8888,
            "log_level": "info",
            "storage_dir": "/data/everos",
            "storage_engine": "markdown_sqlite_lancedb",
            "hybrid_mrag_alpha": 0.6,
            "case_consolidation": True,
            "consolidation_interval_min": 30,
        },
        "llm": {
            "model": "openai/gpt-4.1-mini",
            "base_url": "https://openrouter.ai/api/v1",
            "api_key": "",
        },
        "embedding": {
            "enabled": True,
            "model": "Qwen/Qwen3-Embedding-4B",
            "base_url": "https://api.deepinfra.com/v1/openai",
            "api_key": "",
            "timeout_seconds": 30,
            "max_retries": 3,
            "batch_size": 10,
        },
        "rerank": {
            "enabled": False,
            "model": "Qwen/Qwen3-Reranker-4B",
            "base_url": "https://api.deepinfra.com/v1/inference",
            "api_key": "",
            "timeout_seconds": 30,
            "max_retries": 3,
            "batch_size": 10,
            "max_concurrent": 5,
        },
        "multimodal": {
            "enabled": False,
            "model": "openai/gpt-4.1-mini",
            "base_url": "https://openrouter.ai/api/v1",
            "api_key": "",
            "max_concurrency": 4,
            "file_uri_max_bytes": 52428800,
            "file_uri_allow_dirs": [],
        },
    }


def resolve_everos_toml_path(storage_root: Path) -> Path:
    configured = (os.environ.get("EVEROS_CONFIG_PATH") or os.environ.get("EVEROS_TOML_PATH") or "").strip()
    if configured:
        resolved = Path(configured).resolve()
        return resolved if resolved.suffix == ".toml" else (resolved / "everos.toml").resolve()
    base = storage_root.resolve()
    candidate = (base / "everos.toml").resolve()
    if candidate != base and base not in candidate.parents:
        raise ValueError("Resolved EverOS TOML path escapes storage root.")
    return candidate


def _clamp_int(val: Any, fallback: int, min_val: int, max_val: int) -> int:
    if isinstance(val, bool):
        return fallback
    try:
        num = int(round(float(val)))
        return max(min_val, min(max_val, num))
    except (TypeError, ValueError):
        return fallback


def _clamp_float(val: Any, fallback: float, min_val: float, max_val: float) -> float:
    if isinstance(val, bool):
        return fallback
    try:
        num = float(val)
        return round(max(min_val, min(max_val, num)), 4)
    except (TypeError, ValueError):
        return fallback


def _clean_str(val: Any, fallback: str, max_len: int = 512) -> str:
    if not isinstance(val, str):
        return fallback
    return val.replace("\r", "").replace("\n", "").replace("\0", "").strip()[:max_len]


def _validate_optional_base_url(raw: str, field_name: str) -> Optional[str]:
    if not raw or _ENV_INTERP_RE.match(raw):
        return None
    parsed = urlsplit(raw)
    if parsed.scheme.lower() not in ("http", "https") or not parsed.netloc:
        return f"{field_name} must use http:// or https://"
    if parsed.username or parsed.password:
        return f"{field_name} must not include embedded credentials"
    return None


def _merge_api_key(incoming: Any, existing: str, clear_requested: bool) -> str:
    if clear_requested:
        return ""
    if not isinstance(incoming, str):
        return existing
    trimmed = incoming.replace("\r", "").replace("\n", "").replace("\0", "").strip()
    if not trimmed or trimmed == REDACTED_MARKER:
        return existing
    return trimmed[:512]


def normalize_and_validate_everos_toml_config(
    data: Any,
    existing: Optional[Dict[str, Any]] = None,
    clear_api_keys: Optional[Dict[str, Any]] = None,
) -> Tuple[bool, Dict[str, Any] | str]:
    if not isinstance(data, dict):
        return False, "TOML config payload must be an object."
    base = copy.deepcopy(existing) if isinstance(existing, dict) else create_default_everos_toml_config()
    clears = clear_api_keys if isinstance(clear_api_keys, dict) else {}

    srv = data.get("server") if isinstance(data.get("server"), dict) else {}
    llm = data.get("llm") if isinstance(data.get("llm"), dict) else {}
    emb = data.get("embedding") if isinstance(data.get("embedding"), dict) else {}
    rrk = data.get("rerank") if isinstance(data.get("rerank"), dict) else {}
    mm = data.get("multimodal") if isinstance(data.get("multimodal"), dict) else {}

    log_level = _clean_str(srv.get("log_level"), base["server"]["log_level"], 32).lower()
    storage_engine = _clean_str(srv.get("storage_engine"), base["server"]["storage_engine"], 64)

    allow_dirs_raw = mm.get("file_uri_allow_dirs")
    allow_dirs: List[str] = list(base["multimodal"]["file_uri_allow_dirs"])
    if isinstance(allow_dirs_raw, list):
        allow_dirs = [
            item.replace("\r", "").replace("\n", "").replace("\0", "").strip()
            for item in allow_dirs_raw
            if isinstance(item, str) and item.strip()
        ][:32]
    elif isinstance(allow_dirs_raw, str):
        allow_dirs = [
            part.replace("\r", "").replace("\n", "").replace("\0", "").strip()
            for part in re.split(r"[\n,]", allow_dirs_raw)
            if part.strip()
        ][:32]

    config: Dict[str, Any] = {
        "server": {
            "port": _clamp_int(srv.get("port"), base["server"]["port"], 1, 65535),
            "log_level": log_level if log_level in _ALLOWED_LOG_LEVELS else base["server"]["log_level"],
            "storage_dir": _clean_str(srv.get("storage_dir"), base["server"]["storage_dir"], 256) or "/data/everos",
            "storage_engine": storage_engine if storage_engine in _ALLOWED_STORAGE_ENGINES else base["server"]["storage_engine"],
            "hybrid_mrag_alpha": _clamp_float(srv.get("hybrid_mrag_alpha"), base["server"]["hybrid_mrag_alpha"], 0.0, 1.0),
            "case_consolidation": srv["case_consolidation"] if isinstance(srv.get("case_consolidation"), bool) else base["server"]["case_consolidation"],
            "consolidation_interval_min": _clamp_int(srv.get("consolidation_interval_min"), base["server"]["consolidation_interval_min"], 1, 1440),
        },
        "llm": {
            "model": _clean_str(llm.get("model"), base["llm"]["model"], 256),
            "base_url": _clean_str(llm.get("base_url"), base["llm"]["base_url"], 512),
            "api_key": _merge_api_key(llm.get("api_key"), base["llm"]["api_key"], bool(clears.get("llm"))),
        },
        "embedding": {
            "enabled": emb["enabled"] if isinstance(emb.get("enabled"), bool) else base["embedding"]["enabled"],
            "model": _clean_str(emb.get("model"), base["embedding"]["model"], 256),
            "base_url": _clean_str(emb.get("base_url"), base["embedding"]["base_url"], 512),
            "api_key": _merge_api_key(emb.get("api_key"), base["embedding"]["api_key"], bool(clears.get("embedding"))),
            "timeout_seconds": _clamp_int(emb.get("timeout_seconds"), base["embedding"]["timeout_seconds"], 1, 300),
            "max_retries": _clamp_int(emb.get("max_retries"), base["embedding"]["max_retries"], 0, 10),
            "batch_size": _clamp_int(emb.get("batch_size"), base["embedding"]["batch_size"], 1, 256),
        },
        "rerank": {
            "enabled": rrk["enabled"] if isinstance(rrk.get("enabled"), bool) else base["rerank"]["enabled"],
            "model": _clean_str(rrk.get("model"), base["rerank"]["model"], 256),
            "base_url": _clean_str(rrk.get("base_url"), base["rerank"]["base_url"], 512),
            "api_key": _merge_api_key(rrk.get("api_key"), base["rerank"]["api_key"], bool(clears.get("rerank"))),
            "timeout_seconds": _clamp_int(rrk.get("timeout_seconds"), base["rerank"]["timeout_seconds"], 1, 300),
            "max_retries": _clamp_int(rrk.get("max_retries"), base["rerank"]["max_retries"], 0, 10),
            "batch_size": _clamp_int(rrk.get("batch_size"), base["rerank"]["batch_size"], 1, 256),
            "max_concurrent": _clamp_int(rrk.get("max_concurrent"), base["rerank"]["max_concurrent"], 1, 64),
        },
        "multimodal": {
            "enabled": mm["enabled"] if isinstance(mm.get("enabled"), bool) else base["multimodal"]["enabled"],
            "model": _clean_str(mm.get("model"), base["multimodal"]["model"], 256),
            "base_url": _clean_str(mm.get("base_url"), base["multimodal"]["base_url"], 512),
            "api_key": _merge_api_key(
                mm.get("api_key"),
                base["multimodal"]["api_key"],
                bool(clears.get("multimodal")),
            ),
            "max_concurrency": _clamp_int(mm.get("max_concurrency"), base["multimodal"]["max_concurrency"], 1, 32),
            "file_uri_max_bytes": _clamp_int(mm.get("file_uri_max_bytes"), base["multimodal"]["file_uri_max_bytes"], 1024, 524288000),
            "file_uri_allow_dirs": allow_dirs,
        },
    }

    for section, field in (
        ("llm", "base_url"),
        ("embedding", "base_url"),
        ("rerank", "base_url"),
        ("multimodal", "base_url"),
    ):
        err = _validate_optional_base_url(config[section][field], f"{section}.{field}")
        if err:
            return False, err

    return True, config


def _toml_value(val: Any) -> str:
    if isinstance(val, bool):
        return "true" if val else "false"
    if isinstance(val, (int, float)):
        return str(val)
    if isinstance(val, list):
        return "[" + ", ".join(json.dumps(str(v)) for v in val) + "]"
    return json.dumps(str(val))


def serialize_everos_toml(config: Dict[str, Any], redact_secrets: bool = False) -> str:
    def _mask(val: str) -> str:
        return REDACTED_MARKER if (redact_secrets and val) else val

    sections: List[Tuple[str, List[Tuple[str, Any]]]] = [
        (
            "server",
            [
                ("port", config["server"]["port"]),
                ("log_level", config["server"]["log_level"]),
                ("storage_dir", config["server"]["storage_dir"]),
                ("storage_engine", config["server"]["storage_engine"]),
                ("hybrid_mrag_alpha", config["server"]["hybrid_mrag_alpha"]),
                ("case_consolidation", config["server"]["case_consolidation"]),
                ("consolidation_interval_min", config["server"]["consolidation_interval_min"]),
            ],
        ),
        (
            "llm",
            [
                ("model", config["llm"]["model"]),
                ("base_url", config["llm"]["base_url"]),
                *([("api_key", _mask(config["llm"]["api_key"]))] if config["llm"]["api_key"] else []),
            ],
        ),
        (
            "embedding",
            [
                ("enabled", config["embedding"]["enabled"]),
                ("model", config["embedding"]["model"]),
                ("base_url", config["embedding"]["base_url"]),
                *([("api_key", _mask(config["embedding"]["api_key"]))] if config["embedding"]["api_key"] else []),
                ("timeout_seconds", config["embedding"]["timeout_seconds"]),
                ("max_retries", config["embedding"]["max_retries"]),
                ("batch_size", config["embedding"]["batch_size"]),
            ],
        ),
        (
            "rerank",
            [
                ("enabled", config["rerank"]["enabled"]),
                ("model", config["rerank"]["model"]),
                ("base_url", config["rerank"]["base_url"]),
                *([("api_key", _mask(config["rerank"]["api_key"]))] if config["rerank"]["api_key"] else []),
                ("timeout_seconds", config["rerank"]["timeout_seconds"]),
                ("max_retries", config["rerank"]["max_retries"]),
                ("batch_size", config["rerank"]["batch_size"]),
                ("max_concurrent", config["rerank"]["max_concurrent"]),
            ],
        ),
        (
            "multimodal",
            [
                ("enabled", config["multimodal"]["enabled"]),
                ("model", config["multimodal"]["model"]),
                ("base_url", config["multimodal"]["base_url"]),
                *([("api_key", _mask(config["multimodal"]["api_key"]))] if config["multimodal"]["api_key"] else []),
                ("max_concurrency", config["multimodal"]["max_concurrency"]),
                ("file_uri_max_bytes", config["multimodal"]["file_uri_max_bytes"]),
                *(
                    [("file_uri_allow_dirs", config["multimodal"]["file_uri_allow_dirs"])]
                    if config["multimodal"]["file_uri_allow_dirs"]
                    else []
                ),
            ],
        ),
    ]

    lines = [
        "# EverOS configuration (managed by ClawDock Orchestrator)",
        f"# Container mount: {EVEROS_TOML_HOST_MOUNT}:{EVEROS_TOML_CONTAINER_MOUNT}",
        "",
    ]
    for name, entries in sections:
        lines.append(f"[{name}]")
        for key, value in entries:
            lines.append(f"{key} = {_toml_value(value)}")
        lines.append("")
    return "\n".join(lines)


def sanitize_everos_toml_for_client(config: Dict[str, Any]) -> Dict[str, Any]:
    api_key_status = {
        "llm": bool(config["llm"]["api_key"]),
        "embedding": bool(config["embedding"]["api_key"]),
        "rerank": bool(config["rerank"]["api_key"]),
        "multimodal": bool(config["multimodal"]["api_key"]),
    }
    redacted = copy.deepcopy(config)
    for section in ("llm", "embedding", "rerank", "multimodal"):
        redacted[section]["api_key"] = ""
    return {
        "config": redacted,
        "apiKeyStatus": api_key_status,
        "rawToml": serialize_everos_toml(config, redact_secrets=True),
    }


def load_raw_everos_toml_config(storage_root: Path) -> Dict[str, Any]:
    defaults = create_default_everos_toml_config()
    toml_path = resolve_everos_toml_path(storage_root)
    try:
        if toml_path.exists() and not toml_path.is_dir():
            raw_text = toml_path.read_text(encoding="utf-8")
            if raw_text.strip():
                parsed = tomllib.loads(raw_text)
                ok, result = normalize_and_validate_everos_toml_config(parsed, defaults)
                if ok and isinstance(result, dict):
                    return result
    except Exception:
        pass
    return defaults


def read_everos_toml_from_disk(storage_root: Path) -> Dict[str, Any]:
    toml_path = resolve_everos_toml_path(storage_root)
    warnings: List[str] = []
    config = create_default_everos_toml_config()
    exists = False
    is_dir_error = False
    updated_at: Optional[str] = None

    try:
        if toml_path.exists():
            if toml_path.is_dir():
                is_dir_error = True
                warnings.append(
                    f"{toml_path} is a directory (Docker creates a directory if a single-file mount target does not exist before first start). Remove it and run touch {EVEROS_TOML_HOST_MOUNT}."
                )
            else:
                exists = True
                stat = toml_path.stat()
                updated_at = datetime.datetime.fromtimestamp(stat.st_mtime, tz=datetime.timezone.utc).isoformat().replace("+00:00", "Z")
                raw_text = toml_path.read_text(encoding="utf-8")
                if raw_text.strip():
                    parsed = tomllib.loads(raw_text)
                    ok, result = normalize_and_validate_everos_toml_config(parsed, config)
                    if ok and isinstance(result, dict):
                        config = result
                    else:
                        warnings.append(f"Existing TOML had validation warnings: {result}")
    except Exception as exc:
        warnings.append(f"Failed to read or parse {toml_path}: {exc}")

    sanitized = sanitize_everos_toml_for_client(config)
    return {
        "path": str(toml_path),
        "exists": exists,
        "isDirectoryError": is_dir_error,
        "updatedAt": updated_at,
        "mountHostPath": EVEROS_TOML_HOST_MOUNT,
        "mountContainerPath": EVEROS_TOML_CONTAINER_MOUNT,
        **sanitized,
        "warnings": warnings,
    }


def write_everos_toml_to_disk(storage_root: Path, config: Dict[str, Any]) -> Dict[str, Any]:
    toml_path = resolve_everos_toml_path(storage_root)
    toml_path.parent.mkdir(parents=True, exist_ok=True)
    if toml_path.exists() and toml_path.is_dir():
        raise ValueError(f"{toml_path} is a directory instead of a file. Remove it and create an empty file first.")

    rendered = serialize_everos_toml(config, redact_secrets=False)
    tomllib.loads(rendered)  # Validate syntax before touching disk

    if toml_path.exists():
        # Write in-place to preserve inode for single-file Docker bind mounts
        toml_path.write_text(rendered, encoding="utf-8")
    else:
        tmp_path = toml_path.parent / f".everos.toml.tmp-{os.getpid()}"
        tmp_path.write_text(rendered, encoding="utf-8")
        os.replace(tmp_path, toml_path)

    stat = toml_path.stat()
    updated_at = datetime.datetime.fromtimestamp(stat.st_mtime, tz=datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    sanitized = sanitize_everos_toml_for_client(config)
    return {
        "path": str(toml_path),
        "updatedAt": updated_at,
        **sanitized,
    }


def parse_raw_everos_toml(
    raw_toml: str,
    existing: Dict[str, Any],
    clear_api_keys: Optional[Dict[str, Any]] = None,
) -> Tuple[bool, Dict[str, Any] | str]:
    if not isinstance(raw_toml, str) or not raw_toml.strip():
        return False, "TOML content must be a non-empty string."
    if len(raw_toml) > 65536:
        return False, "TOML content exceeds the 64KB size limit."
    try:
        parsed = tomllib.loads(raw_toml)
    except Exception as exc:
        return False, f"Invalid TOML syntax: {exc}"
    return normalize_and_validate_everos_toml_config(parsed, existing, clear_api_keys)


def compute_toml_line_diff(current_text: str, proposed_text: str) -> Dict[str, Any]:
    """Compute a simple LCS line-by-line diff between redacted TOML previews."""
    old_lines = current_text.replace("\r\n", "\n").split("\n")
    new_lines = proposed_text.replace("\r\n", "\n").split("\n")
    if old_lines and old_lines[-1] == "":
        old_lines.pop()
    if new_lines and new_lines[-1] == "":
        new_lines.pop()

    m, n = len(old_lines), len(new_lines)
    dp = [[0] * (n + 1) for _ in range(m + 1)]
    for i in range(m - 1, -1, -1):
        for j in range(n - 1, -1, -1):
            if old_lines[i] == new_lines[j]:
                dp[i][j] = dp[i + 1][j + 1] + 1
            else:
                dp[i][j] = max(dp[i + 1][j], dp[i][j + 1])

    lines: List[Dict[str, Any]] = []
    i = j = added_count = removed_count = 0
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
