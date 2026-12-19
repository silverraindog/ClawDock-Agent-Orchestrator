"""Live OCI container registry digest checks for the four official ClawDock agent images (stdlib-only)."""

from __future__ import annotations

import datetime
import json
import os
import re
import subprocess
from dataclasses import dataclass
from typing import Any, Callable, Dict, Iterable, List, Optional, Sequence, Tuple
from urllib.error import HTTPError, URLError
from urllib.parse import quote, urlencode
from urllib.request import HTTPRedirectHandler, Request, build_opener

ALLOWED_REGISTRIES = frozenset({"docker.io", "registry-1.docker.io", "index.docker.io", "ghcr.io"})
_SAFE_REPO_RE = re.compile(r"^[a-z0-9]+(?:[._-][a-z0-9]+)*(?:/[a-z0-9]+(?:[._-][a-z0-9]+)*)*$")
_SAFE_TAG_RE = re.compile(r"^[A-Za-z0-9_][A-Za-z0-9._-]{0,127}$")
_SHA256_DIGEST_RE = re.compile(r"sha256:[a-f0-9]{64}", re.IGNORECASE)
_MANIFEST_ACCEPT = ", ".join(
    [
        "application/vnd.oci.image.index.v1+json",
        "application/vnd.oci.image.manifest.v1+json",
        "application/vnd.docker.distribution.manifest.list.v2+json",
        "application/vnd.docker.distribution.manifest.v2+json",
    ]
)


@dataclass(frozen=True)
class OfficialAgentImageSpec:
    agent_id: str
    update_id: str
    name: str
    service_name: str
    container_name: str
    image: str
    accepted_images: Tuple[str, ...]
    container_candidates: Tuple[str, ...]


@dataclass(frozen=True)
class ParsedImageRef:
    registry: str
    auth_host: str
    auth_service: Optional[str]
    repository: str
    tag: str
    canonical: str


OFFICIAL_AGENT_IMAGES: List[OfficialAgentImageSpec] = [
    OfficialAgentImageSpec(
        agent_id="hermes-agent",
        update_id="update-agent-hermes",
        name="Hermes",
        service_name="hermes",
        container_name="hermes-agent",
        image="docker.io/nousresearch/hermes-agent:latest",
        accepted_images=("docker.io/nousresearch/hermes-agent:latest", "nousresearch/hermes-agent:latest"),
        container_candidates=("hermes-agent", "hermes-agent-core", "hermes"),
    ),
    OfficialAgentImageSpec(
        agent_id="zeroclaw",
        update_id="update-agent-zeroclaw",
        name="ZeroClaw",
        service_name="zeroclaw",
        container_name="zeroclaw",
        image="ghcr.io/zeroclaw-labs/zeroclaw:latest",
        accepted_images=("ghcr.io/zeroclaw-labs/zeroclaw:latest",),
        container_candidates=("zeroclaw", "zeroclaw-daemon"),
    ),
    OfficialAgentImageSpec(
        agent_id="openclaw",
        update_id="update-agent-openclaw",
        name="OpenClaw",
        service_name="openclaw",
        container_name="openclaw-gateway",
        image="ghcr.io/openclaw/openclaw:latest",
        accepted_images=("ghcr.io/openclaw/openclaw:latest",),
        container_candidates=("openclaw-gateway", "openclaw-hub", "openclaw"),
    ),
    OfficialAgentImageSpec(
        agent_id="picoclaw",
        update_id="update-agent-picoclaw",
        name="PicoClaw",
        service_name="picoclaw-launcher",
        container_name="picoclaw-launcher",
        image="sipeed/picoclaw:launcher",
        accepted_images=("sipeed/picoclaw:launcher", "sipeed/picoclaw:latest"),
        container_candidates=("picoclaw-launcher", "picoclaw-edge", "picoclaw"),
    ),
]


class _NoRedirectHandler(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # type: ignore[override]
        raise HTTPError(newurl, code, f"Unexpected redirect ({code}) blocked", headers, fp)


_NO_REDIRECT_OPENER = build_opener(_NoRedirectHandler())


def normalize_digest(raw: Optional[str]) -> Optional[str]:
    if not isinstance(raw, str):
        return None
    match = _SHA256_DIGEST_RE.search(raw.strip())
    return match.group(0).lower() if match else None


def parse_image_ref(raw_image: str) -> ParsedImageRef:
    if not isinstance(raw_image, str):
        raise ValueError("Image reference must be a string.")
    cleaned = raw_image.strip()
    if not cleaned or len(cleaned) > 256 or re.search(r"[\s\x00-\x1f]", cleaned):
        raise ValueError("Invalid image reference format.")

    without_digest = cleaned.split("@", 1)[0]
    segments = without_digest.split("/")
    registry_host = "docker.io"
    repo_and_tag = without_digest

    if len(segments) >= 2 and ("." in segments[0] or ":" in segments[0] or segments[0] == "localhost"):
        registry_host = segments[0].lower()
        repo_and_tag = "/".join(segments[1:])

    if registry_host not in ALLOWED_REGISTRIES:
        raise ValueError(f"Registry '{registry_host}' is not in the allowlist.")

    last_colon = repo_and_tag.rfind(":")
    last_slash = repo_and_tag.rfind("/")
    repository = repo_and_tag
    tag = "latest"
    if last_colon > last_slash:
        repository = repo_and_tag[:last_colon]
        tag = repo_and_tag[last_colon + 1 :]

    if registry_host != "ghcr.io" and "/" not in repository:
        repository = f"library/{repository}"

    if not _SAFE_REPO_RE.match(repository):
        raise ValueError(f"Invalid repository name '{repository}'.")
    if not _SAFE_TAG_RE.match(tag):
        raise ValueError(f"Invalid image tag '{tag}'.")

    if registry_host == "ghcr.io":
        return ParsedImageRef(
            registry="ghcr.io",
            auth_host="ghcr.io",
            auth_service=None,
            repository=repository,
            tag=tag,
            canonical=f"ghcr.io/{repository}:{tag}",
        )

    return ParsedImageRef(
        registry="registry-1.docker.io",
        auth_host="auth.docker.io",
        auth_service="registry.docker.io",
        repository=repository,
        tag=tag,
        canonical=f"docker.io/{repository}:{tag}",
    )


def _resolve_local_digest(spec: OfficialAgentImageSpec, env: Optional[Dict[str, str]] = None) -> Optional[str]:
    run_env = env if env is not None else os.environ.copy()
    seen = set()
    for img in (spec.image, *spec.accepted_images):
        if img in seen:
            continue
        seen.add(img)
        try:
            proc = subprocess.run(
                ["docker", "image", "inspect", "--format", "{{range .RepoDigests}}{{println .}}{{end}}", img],
                capture_output=True,
                text=True,
                timeout=2.5,
                env=run_env,
                check=False,
            )
            if proc.returncode == 0:
                for line in proc.stdout.splitlines():
                    digest = normalize_digest(line)
                    if digest:
                        return digest
        except (OSError, subprocess.SubprocessError):
            continue

    for container in spec.container_candidates:
        try:
            proc = subprocess.run(
                ["docker", "inspect", "--format", "{{.Image}}", container],
                capture_output=True,
                text=True,
                timeout=2.0,
                env=run_env,
                check=False,
            )
            image_id = proc.stdout.strip() if proc.returncode == 0 else ""
            if not image_id:
                continue
            img_proc = subprocess.run(
                ["docker", "image", "inspect", "--format", "{{range .RepoDigests}}{{println .}}{{end}}", image_id],
                capture_output=True,
                text=True,
                timeout=2.0,
                env=run_env,
                check=False,
            )
            if img_proc.returncode == 0:
                for line in img_proc.stdout.splitlines():
                    digest = normalize_digest(line)
                    if digest:
                        return digest
        except (OSError, subprocess.SubprocessError):
            continue
    return None


def _fetch_registry_token(parsed: ParsedImageRef, timeout: float = 8.0) -> Optional[str]:
    params: Dict[str, str] = {"scope": f"repository:{parsed.repository}:pull"}
    if parsed.auth_service:
        params["service"] = parsed.auth_service
    url = f"https://{parsed.auth_host}/token?{urlencode(params)}"
    req = Request(url, headers={"Accept": "application/json"}, method="GET")
    with _NO_REDIRECT_OPENER.open(req, timeout=timeout) as resp:
        data = json.loads(resp.read().decode("utf-8", errors="replace"))
    token = data.get("token") or data.get("access_token")
    return token if isinstance(token, str) and token else None


def _fetch_remote_digest(parsed: ParsedImageRef, timeout: float = 8.0) -> str:
    token = _fetch_registry_token(parsed, timeout=timeout)
    manifest_url = f"https://{parsed.registry}/v2/{parsed.repository}/manifests/{quote(parsed.tag, safe='')}"
    headers = {"Accept": _MANIFEST_ACCEPT}
    if token:
        headers["Authorization"] = f"Bearer {token}"

    for method in ("HEAD", "GET"):
        req = Request(manifest_url, headers=headers, method=method)
        try:
            with _NO_REDIRECT_OPENER.open(req, timeout=timeout) as resp:
                digest = normalize_digest(resp.headers.get("Docker-Content-Digest"))
                if digest:
                    return digest
        except HTTPError as exc:
            if method == "HEAD" and exc.code == 405:
                continue
            raise RuntimeError(f"Registry manifest lookup returned HTTP {exc.code}.") from exc
        except URLError as exc:
            raise RuntimeError(f"Unable to reach container registry: {exc.reason}") from exc

    raise RuntimeError("Registry response did not include a Docker-Content-Digest header.")


def select_image_specs(selector: Optional[Any] = None) -> List[OfficialAgentImageSpec]:
    if not selector:
        return list(OFFICIAL_AGENT_IMAGES)
    if isinstance(selector, str):
        raw_items: Iterable[Any] = [selector]
    elif isinstance(selector, Sequence):
        raw_items = selector
    else:
        return list(OFFICIAL_AGENT_IMAGES)

    wanted = {item.strip().lower() for item in raw_items if isinstance(item, str) and item.strip()}
    if not wanted or "all" in wanted:
        return list(OFFICIAL_AGENT_IMAGES)
    return [
        spec
        for spec in OFFICIAL_AGENT_IMAGES
        if spec.agent_id.lower() in wanted
        or spec.update_id.lower() in wanted
        or spec.service_name.lower() in wanted
    ]


def check_single_agent_update(
    spec: OfficialAgentImageSpec,
    *,
    env: Optional[Dict[str, str]] = None,
    has_docker: bool = True,
    timeout: float = 8.0,
    fetch_digest: Optional[Callable[[ParsedImageRef], str]] = None,
    get_local_digest: Optional[Callable[[OfficialAgentImageSpec], Optional[str]]] = None,
) -> Dict[str, Any]:
    checked_at = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    parsed = parse_image_ref(spec.image)
    if get_local_digest is not None:
        local_digest = normalize_digest(get_local_digest(spec))
    elif not has_docker:
        local_digest = None
    else:
        local_digest = _resolve_local_digest(spec, env=env)

    try:
        remote_raw = fetch_digest(parsed) if fetch_digest is not None else _fetch_remote_digest(parsed, timeout=timeout)
        remote_digest = normalize_digest(remote_raw)
        if not remote_digest:
            return {
                "agentId": spec.agent_id,
                "updateId": spec.update_id,
                "name": spec.name,
                "image": spec.image,
                "tag": parsed.tag,
                "localDigest": local_digest,
                "remoteDigest": None,
                "updateAvailable": False,
                "status": "error",
                "error": "Registry returned an invalid digest.",
                "checkedAt": checked_at,
            }

        if not local_digest:
            return {
                "agentId": spec.agent_id,
                "updateId": spec.update_id,
                "name": spec.name,
                "image": spec.image,
                "tag": parsed.tag,
                "localDigest": None,
                "remoteDigest": remote_digest,
                "updateAvailable": False,
                "status": "not-pulled",
                "checkedAt": checked_at,
            }

        update_available = local_digest != remote_digest
        return {
            "agentId": spec.agent_id,
            "updateId": spec.update_id,
            "name": spec.name,
            "image": spec.image,
            "tag": parsed.tag,
            "localDigest": local_digest,
            "remoteDigest": remote_digest,
            "updateAvailable": update_available,
            "status": "update-available" if update_available else "up-to-date",
            "checkedAt": checked_at,
        }
    except Exception as exc:
        return {
            "agentId": spec.agent_id,
            "updateId": spec.update_id,
            "name": spec.name,
            "image": spec.image,
            "tag": parsed.tag,
            "localDigest": local_digest,
            "remoteDigest": None,
            "updateAvailable": False,
            "status": "error",
            "error": str(exc) or "Unable to reach container registry.",
            "checkedAt": checked_at,
        }


def check_agent_updates(
    selector: Optional[Any] = None,
    *,
    env: Optional[Dict[str, str]] = None,
    has_docker: bool = True,
    timeout: float = 8.0,
) -> Dict[str, Any]:
    specs = select_image_specs(selector)
    results = [
        check_single_agent_update(spec, env=env, has_docker=has_docker, timeout=timeout)
        for spec in specs
    ]
    checked_at = datetime.datetime.now(datetime.timezone.utc).isoformat().replace("+00:00", "Z")
    return {
        "success": True,
        "results": results,
        "updates": results,
        "hasUpdates": any(item.get("updateAvailable") for item in results),
        "checkedAt": checked_at,
    }
