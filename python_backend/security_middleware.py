"""
Pure-Python security headers, request ID validation, lightweight rate limiting,
and secret redaction helpers shared by the FastAPI backend.
"""

from __future__ import annotations

import hashlib
import hmac
import math
import os
import re
import time
import uuid
from typing import Any, Dict, Mapping, MutableMapping, Optional, Tuple

REQUEST_ID_RE = re.compile(r"^[A-Za-z0-9._-]{1,128}$")

UNSAFE_KEYS = frozenset({"__proto__", "constructor", "prototype"})
SENSITIVE_KEY_RE = re.compile(
    r"(token|secret|apikey|api_key|password|authorization|proxy-authorization|auth_token|private_key|cookie|set-cookie)",
    re.IGNORECASE,
)
WEBHOOK_KEY_RE = re.compile(r"webhook_?url", re.IGNORECASE)
WEBHOOK_SECRET_URL_RE = re.compile(r"/api/webhooks/", re.IGNORECASE)

SECRET_VALUE_PATTERNS: Tuple[Tuple[re.Pattern[str], str], ...] = (
    (re.compile(r"\b(Bearer\s+)[A-Za-z0-9._~+/=-]{8,}", re.IGNORECASE), r"\1[REDACTED]"),
    (re.compile(r"\b(sk-(?:ant-|or-|proj-)?)[A-Za-z0-9_-]{12,}"), r"\1[REDACTED]"),
    (re.compile(r"\bAIza[0-9A-Za-z_-]{20,}"), "[REDACTED]"),
    (re.compile(r"\b(gh[pousr]_)[A-Za-z0-9_]{16,}"), r"\1[REDACTED]"),
    (re.compile(r"\b(xox[baprs]-)[A-Za-z0-9-]{12,}"), r"\1[REDACTED]"),
    (re.compile(r"\b(gsk_)[A-Za-z0-9]{16,}"), r"\1[REDACTED]"),
    (re.compile(r"\b[MN][A-Za-z\d_-]{20,}\.[A-Za-z\d_-]{6}\.[A-Za-z\d_-]{25,}\b"), "[REDACTED]"),
    (re.compile(r"\b\d{8,12}:[A-Za-z0-9_-]{30,}\b"), "[REDACTED]"),
    (re.compile(r"([?&](?:key|api_key|apikey|token|access_token|secret)=)[^&\s]+", re.IGNORECASE), r"\1[REDACTED]"),
)

DEFAULT_EXEMPT_PATHS = frozenset(
    {
        "/api/health",
        "/api/docker/status",
        "/api/docker/status/",
        "/api/diagnostics/request-logs",
        "/api/diagnostics/logs",
    }
)

PROXY_RATE_LIMIT_PATHS = frozenset(
    {
        "/api/proxy/llm",
        "/api/test-connection",
        "/api/test-conn-v2",
        "/api/benchmark",
        "/api/updates/check",
    }
)


def resolve_request_id(inbound: Optional[str]) -> str:
    if isinstance(inbound, str):
        trimmed = inbound.strip()
        if REQUEST_ID_RE.match(trimmed):
            return trimmed
    return str(uuid.uuid4())


def apply_security_headers(
    headers: MutableMapping[str, str],
    request_id: str,
    is_https: bool = False,
) -> None:
    headers["X-Request-Id"] = request_id
    headers["X-Content-Type-Options"] = "nosniff"
    headers["Referrer-Policy"] = "strict-origin-when-cross-origin"
    headers["Permissions-Policy"] = "camera=(), microphone=(), geolocation=(), payment=()"
    headers["X-DNS-Prefetch-Control"] = "off"
    if is_https:
        headers["Strict-Transport-Security"] = "max-age=31536000; includeSubDomains"


def _parse_positive_int(raw: Optional[str], fallback: int, minimum: int, maximum: int) -> int:
    if not raw or not raw.strip():
        return fallback
    try:
        parsed = int(raw.strip())
    except ValueError:
        return fallback
    if parsed < minimum:
        return fallback
    return min(parsed, maximum)


def parse_rate_limit_config(env: Optional[MutableMapping[str, str]] = None) -> Dict[str, int]:
    source = env if env is not None else os.environ
    return {
        "window_ms": _parse_positive_int(source.get("RATE_LIMIT_WINDOW_MS"), 60_000, 1_000, 3_600_000),
        "max_requests": _parse_positive_int(source.get("RATE_LIMIT_MAX_REQUESTS"), 600, 10, 100_000),
        "proxy_max_requests": _parse_positive_int(source.get("RATE_LIMIT_PROXY_MAX_REQUESTS"), 120, 5, 10_000),
    }


class InMemoryRateLimiter:
    def __init__(
        self,
        window_ms: Optional[int] = None,
        max_requests: Optional[int] = None,
        proxy_max_requests: Optional[int] = None,
    ) -> None:
        defaults = parse_rate_limit_config()
        self.window_seconds = (window_ms if window_ms is not None else defaults["window_ms"]) / 1000.0
        self.max_requests = max_requests if max_requests is not None else defaults["max_requests"]
        self.proxy_max_requests = (
            proxy_max_requests if proxy_max_requests is not None else defaults["proxy_max_requests"]
        )
        self._buckets: Dict[str, Tuple[int, float]] = {}

    def reset(self) -> None:
        self._buckets.clear()

    def check(
        self,
        method: str,
        path: str,
        client_ip: str,
        now: Optional[float] = None,
    ) -> Tuple[bool, Optional[Dict[str, str]], int]:
        if method.upper() == "OPTIONS" or not path.startswith("/api/"):
            return True, None, 0
        if path in DEFAULT_EXEMPT_PATHS:
            return True, None, 0

        is_proxy = path in PROXY_RATE_LIMIT_PATHS
        limit = self.proxy_max_requests if is_proxy else self.max_requests
        scope = "proxy" if is_proxy else "api"
        key = f"{scope}:{(client_ip or 'unknown')[:128]}"
        ts = time.time() if now is None else now

        # Opportunistic cleanup to keep memory bounded
        if len(self._buckets) > 2048:
            expired = [k for k, (_, reset_at) in self._buckets.items() if reset_at <= ts]
            for k in expired:
                self._buckets.pop(k, None)

        count, reset_at = self._buckets.get(key, (0, 0.0))
        if reset_at <= ts:
            count = 0
            reset_at = ts + self.window_seconds

        count += 1
        self._buckets[key] = (count, reset_at)
        remaining = max(0, limit - count)
        rate_headers = {
            "X-RateLimit-Limit": str(limit),
            "X-RateLimit-Remaining": str(remaining),
            "X-RateLimit-Reset": str(int(math.ceil(reset_at))),
        }

        if count > limit:
            retry_after = max(1, int(math.ceil(reset_at - ts)))
            rate_headers["Retry-After"] = str(retry_after)
            return False, rate_headers, retry_after

        return True, rate_headers, 0


MUTATING_METHODS = frozenset({"POST", "PUT", "PATCH", "DELETE"})


def resolve_configured_api_token(env: Optional[Mapping[str, str]] = None) -> str:
    source = env if env is not None else os.environ
    return str(source.get("CLAWDOCK_API_TOKEN") or "").strip()


def is_api_token_guard_enabled(env: Optional[Mapping[str, str]] = None) -> bool:
    return len(resolve_configured_api_token(env)) > 0


def verify_timing_safe_token(candidate: str, expected: str) -> bool:
    if not candidate or not expected:
        return False
    cand_digest = hashlib.sha256(candidate.encode("utf-8")).digest()
    exp_digest = hashlib.sha256(expected.encode("utf-8")).digest()
    return hmac.compare_digest(cand_digest, exp_digest)


def extract_client_api_token(headers: Mapping[str, str]) -> str:
    for k, v in headers.items():
        if k.lower() == "x-clawdock-token" and isinstance(v, str) and v.strip():
            return v.strip()
    for k, v in headers.items():
        if k.lower() == "authorization" and isinstance(v, str):
            m = re.match(r"^Bearer\s+(.+)$", v.strip(), re.IGNORECASE)
            if m and m.group(1).strip():
                return m.group(1).strip()
    return ""


def check_mutating_token_guard(
    method: str,
    path: str,
    headers: Mapping[str, str],
    env: Optional[Mapping[str, str]] = None,
) -> Tuple[bool, str]:
    configured = resolve_configured_api_token(env)
    if not configured:
        return True, "open"
    if not path.startswith("/api/") or method.upper() not in MUTATING_METHODS:
        return True, "safe_method"
    candidate = extract_client_api_token(headers)
    if verify_timing_safe_token(candidate, configured):
        return True, "valid_token"
    return False, "missing_or_invalid_token"


def redact_sensitive_string(text: str) -> str:
    out = text
    for pattern, replacement in SECRET_VALUE_PATTERNS:
        out = pattern.sub(replacement, out)
    return out


def redact_sensitive_data(value: Any, depth: int = 0) -> Any:
    if depth > 16 or value is None:
        return value
    if isinstance(value, str):
        return redact_sensitive_string(value)
    if isinstance(value, list):
        return [redact_sensitive_data(item, depth + 1) for item in value]
    if not isinstance(value, dict):
        return value

    out: Dict[str, Any] = {}
    for key, entry in value.items():
        key_str = str(key)
        if key_str in UNSAFE_KEYS:
            continue
        if isinstance(entry, str):
            trimmed = entry.strip()
            is_env_ref = trimmed.startswith("env:") or (trimmed.startswith("${") and trimmed.endswith("}"))
            if (
                not is_env_ref
                and trimmed
                and (
                    SENSITIVE_KEY_RE.search(key_str)
                    or (WEBHOOK_KEY_RE.search(key_str) and WEBHOOK_SECRET_URL_RE.search(trimmed))
                )
            ):
                out[key_str] = "[REDACTED]"
            else:
                out[key_str] = redact_sensitive_string(entry)
        elif isinstance(entry, list) and SENSITIVE_KEY_RE.search(key_str):
            out[key_str] = ["[REDACTED]"] if entry else []
        else:
            out[key_str] = redact_sensitive_data(entry, depth + 1)
    return out
