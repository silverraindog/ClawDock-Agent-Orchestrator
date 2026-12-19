"""Shared CORS origin parsing and metadata-IP-blocking URL validation helpers (stdlib-only)."""

from __future__ import annotations

import ipaddress
import os
import re
from typing import Any, List, Optional, Tuple
from urllib.parse import urlsplit

_BLOCKED_METADATA_HOSTS = frozenset(
    {
        "metadata",
        "metadata.google.internal",
        "metadata.goog",
        "metadata.azure.internal",
        "metadata.tencentyun.com",
        "metadata.packet.net",
        "metadata.platformequinix.com",
        "instance-data",
        "instance-data.ec2.internal",
    }
)

_CONTROL_OR_SPACE_RE = re.compile(r"[\x00-\x1f\x7f\s]")
_HEX_PART_RE = re.compile(r"^0x[0-9a-fA-F]+$")
_OCT_PART_RE = re.compile(r"^0[0-7]+$")
_DEC_PART_RE = re.compile(r"^[0-9]+$")
_AWS_V6_IMDS = ipaddress.IPv6Address("fd00:ec2::254")
_NAT64_PREFIX = ipaddress.IPv6Network("64:ff9b::/96")
_UNSPECIFIED_V4 = ipaddress.IPv4Network("0.0.0.0/8")
_LINK_LOCAL_V4 = ipaddress.IPv4Network("169.254.0.0/16")
_ALIBABA_IMDS = ipaddress.IPv4Address("100.100.100.200")
_ORACLE_IMDS = ipaddress.IPv4Address("192.0.0.192")


def parse_cors_origins(raw: Optional[str] = None) -> Tuple[List[str], bool]:
    """Return (allow_origins, allow_credentials).

    When CORS_ALLOWED_ORIGINS is unset or '*', allow_credentials is False so wildcard CORS
    never pairs with credentialed requests.
    """
    value = (os.environ.get("CORS_ALLOWED_ORIGINS", "") if raw is None else raw).strip()
    if not value or value == "*":
        return ["*"], False

    origins: List[str] = []
    seen = set()
    for part in value.split(","):
        candidate = part.strip()
        if not candidate:
            continue
        if candidate == "*":
            return ["*"], False
        parsed = urlsplit(candidate)
        if parsed.scheme.lower() not in ("http", "https"):
            continue
        if not parsed.hostname or parsed.username or parsed.password:
            continue
        netloc = parsed.netloc.rstrip("/")
        origin = f"{parsed.scheme.lower()}://{netloc}"
        if origin not in seen:
            seen.add(origin)
            origins.append(origin)

    if not origins:
        return ["*"], False
    return origins, True


def _is_blocked_ipv4(addr: ipaddress.IPv4Address) -> bool:
    return (
        addr in _UNSPECIFIED_V4
        or addr in _LINK_LOCAL_V4
        or addr == _ALIBABA_IMDS
        or addr == _ORACLE_IMDS
    )


def _parse_obfuscated_ipv4(host: str) -> Optional[ipaddress.IPv4Address]:
    parts = host.split(".")
    if not (1 <= len(parts) <= 4):
        return None
    values: List[int] = []
    for part in parts:
        if not part:
            return None
        if _HEX_PART_RE.match(part):
            val = int(part[2:], 16)
        elif _OCT_PART_RE.match(part):
            val = int(part, 8)
        elif _DEC_PART_RE.match(part):
            val = int(part, 10)
        else:
            return None
        if val < 0:
            return None
        values.append(val)

    if len(values) == 1:
        n = values[0]
        if n > 0xFFFFFFFF:
            return None
        packed = n
    elif len(values) == 2:
        a, rest = values
        if a > 0xFF or rest > 0xFFFFFF:
            return None
        packed = (a << 24) | rest
    elif len(values) == 3:
        a, b, rest = values
        if a > 0xFF or b > 0xFF or rest > 0xFFFF:
            return None
        packed = (a << 24) | (b << 16) | rest
    else:
        a, b, c, d = values
        if a > 0xFF or b > 0xFF or c > 0xFF or d > 0xFF:
            return None
        packed = (a << 24) | (b << 16) | (c << 8) | d

    return ipaddress.IPv4Address(packed)


def _is_blocked_ipv6(addr: ipaddress.IPv6Address) -> bool:
    if addr.is_unspecified or addr.is_link_local or addr == _AWS_V6_IMDS:
        return True
    mapped = addr.ipv4_mapped
    if mapped is not None and _is_blocked_ipv4(mapped):
        return True
    raw_int = int(addr)
    # IPv4-compatible ::a.b.c.d (excluding :: and ::1)
    if raw_int >> 32 == 0 and raw_int > 1:
        if _is_blocked_ipv4(ipaddress.IPv4Address(raw_int & 0xFFFFFFFF)):
            return True
    # IPv4-translated ::ffff:0:a.b.c.d
    if raw_int >> 32 == 0xFFFF0000:
        if _is_blocked_ipv4(ipaddress.IPv4Address(raw_int & 0xFFFFFFFF)):
            return True
    # NAT64 well-known prefix 64:ff9b::/96
    if addr in _NAT64_PREFIX:
        if _is_blocked_ipv4(ipaddress.IPv4Address(raw_int & 0xFFFFFFFF)):
            return True
    return False


def validate_proxy_target_url(raw_url: Any) -> Tuple[bool, Optional[str], Optional[str]]:
    """Validate an outbound LLM proxy target URL.

    Returns (ok, normalized_url, error_message).
    Allows localhost, Docker service names, RFC1918 LAN endpoints, and public HTTPS/HTTP hosts,
    while blocking cloud metadata hostnames/IPs, link-local addresses, and embedded credentials.
    """
    if not isinstance(raw_url, str):
        return False, None, "Target URL must be a string."
    trimmed = raw_url.strip()
    if not trimmed or len(trimmed) > 4096:
        return False, None, "Target URL is empty or exceeds maximum length."
    if _CONTROL_OR_SPACE_RE.search(trimmed):
        return False, None, "Target URL must not contain whitespace or control characters."

    try:
        parsed = urlsplit(trimmed)
    except ValueError:
        return False, None, "Invalid target URL format."

    if parsed.scheme.lower() not in ("http", "https"):
        return False, None, "Only HTTP and HTTPS target URLs are allowed."
    if parsed.username or parsed.password:
        return False, None, "Target URLs must not contain embedded credentials."

    hostname = (parsed.hostname or "").lower().rstrip(".")
    if not hostname:
        return False, None, "Target URL must specify a hostname."

    # Validate port if present
    try:
        _ = parsed.port
    except ValueError:
        return False, None, "Invalid port in target URL."

    if hostname in _BLOCKED_METADATA_HOSTS:
        return False, None, "Requests to cloud metadata endpoints are blocked."

    # Strip optional IPv6 zone identifier before parsing
    ip_candidate = hostname.split("%", 1)[0]
    try:
        ip_obj = ipaddress.ip_address(ip_candidate)
    except ValueError:
        ip_obj = None

    if isinstance(ip_obj, ipaddress.IPv6Address):
        if _is_blocked_ipv6(ip_obj):
            return False, None, "Requests to link-local, unspecified, or metadata IP addresses are blocked."
        return True, trimmed, None

    if isinstance(ip_obj, ipaddress.IPv4Address):
        if _is_blocked_ipv4(ip_obj):
            return False, None, "Requests to link-local, unspecified, or metadata IP addresses are blocked."
        return True, trimmed, None

    if ":" in ip_candidate:
        return False, None, "Invalid IPv6 address in target URL."

    obfuscated_v4 = _parse_obfuscated_ipv4(hostname)
    if obfuscated_v4 is not None:
        if _is_blocked_ipv4(obfuscated_v4):
            return False, None, "Requests to link-local, unspecified, or metadata IP addresses are blocked."
        return True, trimmed, None

    return True, trimmed, None
