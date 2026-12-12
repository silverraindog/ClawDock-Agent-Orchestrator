"""
Semantic Versioning 2.0.0 (https://semver.org/) parser, validator, comparator,
differ, bumper, and structured metadata helper for the FastAPI backend.
"""

from __future__ import annotations

from dataclasses import dataclass
from functools import cmp_to_key
import re
from typing import Any, Dict, Iterable, List, Optional, Tuple

SEMVER_CORE_SOURCE = (
    r"(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)"
    r"(?:-((?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)"
    r"(?:\.(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*))*))?"
    r"(?:\+([0-9a-zA-Z-]+(?:\.[0-9a-zA-Z-]+)*))?"
)

SEMVER_RE = re.compile(rf"^{SEMVER_CORE_SOURCE}$")
SEMVER_WITH_V_RE = re.compile(rf"^[vV]?{SEMVER_CORE_SOURCE}$")
NUMERIC_IDENT_RE = re.compile(r"^(?:0|[1-9]\d*)$")
PRERELEASE_IDENT_RE = re.compile(r"^(?:0|[1-9]\d*|\d*[a-zA-Z-][0-9a-zA-Z-]*)$")
BUILD_IDENT_RE = re.compile(r"^[0-9a-zA-Z-]+$")
BREAKING_HEADER_RE = re.compile(r"^[a-z][a-z0-9-]*(?:\([^)]+\))?!:", re.IGNORECASE)
BREAKING_FOOTER_RE = re.compile(r"^BREAKING[ -]CHANGE:\s+")
FEAT_HEADER_RE = re.compile(r"^feat(?:\([^)]+\))?:", re.IGNORECASE)


@dataclass(frozen=True)
class ParsedSemver:
    major: int
    minor: int
    patch: int
    prerelease: Tuple[str, ...] = ()
    build: Tuple[str, ...] = ()
    raw: str = ""

    @property
    def version(self) -> str:
        return format_semver(self)

    @property
    def is_prerelease(self) -> bool:
        return len(self.prerelease) > 0


def format_semver(
    parsed: ParsedSemver,
    *,
    include_v: bool = False,
    include_build: bool = True,
) -> str:
    value = f"{parsed.major}.{parsed.minor}.{parsed.patch}"
    if parsed.prerelease:
        value += "-" + ".".join(parsed.prerelease)
    if include_build and parsed.build:
        value += "+" + ".".join(parsed.build)
    return f"v{value}" if include_v else value


def parse_semver(value: Any, *, allow_leading_v: bool = True) -> Optional[ParsedSemver]:
    if not isinstance(value, str):
        return None
    trimmed = value.strip()
    if not trimmed:
        return None
    pattern = SEMVER_WITH_V_RE if allow_leading_v else SEMVER_RE
    match = pattern.match(trimmed)
    if not match:
        return None
    prerelease = tuple(match.group(4).split(".")) if match.group(4) else ()
    build = tuple(match.group(5).split(".")) if match.group(5) else ()
    return ParsedSemver(
        major=int(match.group(1)),
        minor=int(match.group(2)),
        patch=int(match.group(3)),
        prerelease=prerelease,
        build=build,
        raw=trimmed,
    )


def is_valid_semver(value: Any, *, allow_leading_v: bool = True) -> bool:
    return parse_semver(value, allow_leading_v=allow_leading_v) is not None


def is_docker_safe_semver(value: Any, *, allow_leading_v: bool = True) -> bool:
    parsed = parse_semver(value, allow_leading_v=allow_leading_v)
    return parsed is not None and len(parsed.build) == 0


def normalize_semver(version: Optional[str], fallback: str = "1.0.0") -> str:
    parsed = parse_semver(version, allow_leading_v=True)
    return parsed.version if parsed else fallback


def _compare_identifier(a: str, b: str) -> int:
    if a == b:
        return 0
    a_num = bool(NUMERIC_IDENT_RE.match(a))
    b_num = bool(NUMERIC_IDENT_RE.match(b))
    if a_num and b_num:
        return -1 if int(a) < int(b) else 1
    if a_num:
        return -1
    if b_num:
        return 1
    return -1 if a < b else 1


def compare_semver(a: Optional[str], b: Optional[str]) -> int:
    """Compare two SemVer 2.0.0 strings per Section 11 precedence rules."""
    pa = parse_semver(normalize_semver(a, "0.0.0"), allow_leading_v=True)
    pb = parse_semver(normalize_semver(b, "0.0.0"), allow_leading_v=True)
    assert pa is not None and pb is not None

    for left, right in ((pa.major, pb.major), (pa.minor, pb.minor), (pa.patch, pb.patch)):
        if left != right:
            return 1 if left > right else -1

    if not pa.prerelease and not pb.prerelease:
        return 0
    if not pa.prerelease:
        return 1
    if not pb.prerelease:
        return -1

    for left_id, right_id in zip(pa.prerelease, pb.prerelease):
        cmp = _compare_identifier(left_id, right_id)
        if cmp != 0:
            return cmp

    if len(pa.prerelease) == len(pb.prerelease):
        return 0
    return 1 if len(pa.prerelease) > len(pb.prerelease) else -1


def sort_semver(versions: Iterable[str], *, descending: bool = True) -> List[str]:
    factor = -1 if descending else 1
    indexed = [(idx, val, parse_semver(val, allow_leading_v=True)) for idx, val in enumerate(versions)]

    def _cmp(left: Tuple[int, str, Optional[ParsedSemver]], right: Tuple[int, str, Optional[ParsedSemver]]) -> int:
        if left[2] is not None and right[2] is not None:
            res = compare_semver(left[2].version, right[2].version)
            if res != 0:
                return res * factor
            return left[0] - right[0]
        if left[2] is not None:
            return -1
        if right[2] is not None:
            return 1
        return left[0] - right[0]

    return [item[1] for item in sorted(indexed, key=cmp_to_key(_cmp))]


def diff_semver(from_version: str, to_version: str) -> Optional[str]:
    pf = parse_semver(from_version, allow_leading_v=True)
    pt = parse_semver(to_version, allow_leading_v=True)
    if not pf or not pt:
        return None
    if pf.major != pt.major:
        return "major"
    if pf.minor != pt.minor:
        return "minor"
    if pf.patch != pt.patch:
        return "patch"
    if pf.prerelease != pt.prerelease:
        return "prerelease"
    if pf.build != pt.build:
        return "build"
    return None


def _parse_identifiers(raw: Optional[str], pattern: re.Pattern[str], label: str) -> List[str]:
    if not raw:
        return []
    parts = raw.split(".")
    for part in parts:
        if not pattern.match(part):
            raise ValueError(f'Invalid SemVer {label} identifier: "{part}"')
    return parts


def bump_semver(
    version: str,
    release: str,
    *,
    preid: Optional[str] = None,
    build: Optional[str] = None,
) -> str:
    parsed = parse_semver(version, allow_leading_v=True)
    if not parsed:
        raise ValueError(f'Invalid SemVer 2.0.0 version: "{version}"')

    pre_parts = _parse_identifiers(preid, PRERELEASE_IDENT_RE, "pre-release")
    build_parts = tuple(_parse_identifiers(build, BUILD_IDENT_RE, "build metadata"))
    major, minor, patch = parsed.major, parsed.minor, parsed.patch
    prerelease: List[str] = []

    if release == "major":
        if minor != 0 or patch != 0 or not parsed.prerelease:
            major += 1
        minor = 0
        patch = 0
    elif release == "minor":
        if patch != 0 or not parsed.prerelease:
            minor += 1
        patch = 0
    elif release == "patch":
        if not parsed.prerelease:
            patch += 1
    elif release == "premajor":
        major += 1
        minor = 0
        patch = 0
        prerelease = [*pre_parts, "0"]
    elif release == "preminor":
        minor += 1
        patch = 0
        prerelease = [*pre_parts, "0"]
    elif release == "prepatch":
        patch += 1
        prerelease = [*pre_parts, "0"]
    elif release == "prerelease":
        if not parsed.prerelease:
            patch += 1
            prerelease = [*pre_parts, "0"]
        elif pre_parts and list(parsed.prerelease[: len(pre_parts)]) != pre_parts:
            candidate = ParsedSemver(major, minor, patch, tuple([*pre_parts, "0"]))
            if compare_semver(candidate.version, parsed.version) <= 0:
                patch += 1
            prerelease = [*pre_parts, "0"]
        else:
            next_pre = list(parsed.prerelease)
            incremented = False
            for idx in range(len(next_pre) - 1, -1, -1):
                if NUMERIC_IDENT_RE.match(next_pre[idx]):
                    next_pre[idx] = str(int(next_pre[idx]) + 1)
                    incremented = True
                    break
            if not incremented:
                next_pre.append("0")
            prerelease = next_pre
    else:
        raise ValueError(f'Unsupported release type: "{release}"')

    return format_semver(ParsedSemver(major, minor, patch, tuple(prerelease), build_parts))


def determine_release_bump_from_commits(commit_messages: Iterable[str]) -> str:
    bump = "patch"
    for raw_message in commit_messages:
        lines = str(raw_message or "").replace("\r\n", "\n").split("\n")
        header = lines[0].strip() if lines else ""
        if not header:
            continue
        if BREAKING_HEADER_RE.match(header) or any(BREAKING_FOOTER_RE.match(line.strip()) for line in lines[1:]):
            return "major"
        if FEAT_HEADER_RE.match(header):
            bump = "minor"
    return bump


def to_semver_metadata(version: Optional[str], fallback: str = "0.0.0") -> Dict[str, Any]:
    parsed = parse_semver(version, allow_leading_v=True)
    if not parsed:
        fb = parse_semver(fallback, allow_leading_v=True)
        return {
            "valid": False,
            "major": fb.major if fb else 0,
            "minor": fb.minor if fb else 0,
            "patch": fb.patch if fb else 0,
            "prerelease": list(fb.prerelease) if fb else [],
            "build": list(fb.build) if fb else [],
            "version": fb.version if fb else "0.0.0",
            "isPrerelease": bool(fb and fb.is_prerelease),
            "spec": "2.0.0",
        }
    return {
        "valid": True,
        "major": parsed.major,
        "minor": parsed.minor,
        "patch": parsed.patch,
        "prerelease": list(parsed.prerelease),
        "build": list(parsed.build),
        "version": parsed.version,
        "isPrerelease": parsed.is_prerelease,
        "spec": "2.0.0",
    }
