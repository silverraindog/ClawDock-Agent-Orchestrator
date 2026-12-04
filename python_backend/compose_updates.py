import json
import os
import re
import shutil
import subprocess
import threading
from typing import Any, Dict, List, Optional

try:
    from docker.errors import DockerException, NotFound
except ImportError:  # pragma: no cover - fallback when docker SDK isn't installed in test env
    class DockerException(Exception):
        pass

    class NotFound(DockerException):
        pass

try:
    from docker_manager import get_docker_env
except ImportError:  # pragma: no cover - fallback when run standalone
    def get_docker_env() -> Dict[str, str]:
        return os.environ.copy()


HERMES_IMAGE = "docker.io/nousresearch/hermes-agent:latest"
ACCEPTED_HERMES_IMAGES = {HERMES_IMAGE, "nousresearch/hermes-agent:latest"}
OPENCLAW_IMAGE = "ghcr.io/openclaw/openclaw:latest"
ZEROCLAW_IMAGE = "ghcr.io/zeroclaw-labs/zeroclaw:latest"
PICOCLAW_IMAGE = "sipeed/picoclaw:launcher"
ACCEPTED_PICOCLAW_IMAGES = {PICOCLAW_IMAGE, "sipeed/picoclaw:latest"}
_SAFE_IMAGE_REF_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._:/@-]{1,255}$")
_SAFE_PROJECT_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$")
_update_lock = threading.Lock()


class UpdateError(Exception):
    """Exception raised during compose update operations."""
    pass


class ComposeUpdateError(UpdateError):
    """Subexception for compose-specific update errors."""
    pass


def to_latest_tag(image_ref: str) -> str:
    """Normalize an image reference to its ':latest' tag."""
    cleaned = (image_ref or "").strip()
    if not cleaned or not _SAFE_IMAGE_REF_RE.match(cleaned):
        raise ComposeUpdateError("Invalid Docker image reference for latest tagging.")
    without_digest = cleaned.split("@", 1)[0]
    last_slash = without_digest.rfind("/")
    tag_colon = without_digest.find(":", last_slash + 1)
    repo = without_digest[:tag_colon] if tag_colon != -1 else without_digest
    latest_tag = f"{repo}:latest"
    if not _SAFE_IMAGE_REF_RE.match(latest_tag):
        raise ComposeUpdateError("Derived latest image tag failed validation.")
    return latest_tag


def tag_image_latest(
    source_image: str,
    target_image: str,
    env: Optional[Dict[str, str]] = None,
    cwd: Optional[str] = None,
) -> str:
    """Run `docker tag` to point the local ':latest' tag at the updated image."""
    src = (source_image or "").strip()
    if not src or not _SAFE_IMAGE_REF_RE.match(src):
        raise ComposeUpdateError("Invalid source image reference for docker tag.")
    latest_tag = to_latest_tag(target_image)
    try:
        subprocess.run(
            ["docker", "tag", src, latest_tag],
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=60,
            env=env,
            cwd=cwd,
        )
    except subprocess.TimeoutExpired as exc:
        raise ComposeUpdateError(
            "Docker tag latest timed out. Check Docker daemon responsiveness."
        ) from exc
    except (subprocess.CalledProcessError, OSError) as exc:
        raise ComposeUpdateError(
            f"Docker tag latest failed ({getattr(exc, 'returncode', 'error')}). Inspect Docker logs."
        ) from exc
    return latest_tag


def run_compose_up_detached(
    directory: str,
    project: str,
    compose_file: str,
    env: Optional[Dict[str, str]] = None,
) -> List[str]:
    """Run `docker-compose up -d` (with `docker compose` plugin fallback) to roll out the latest tag."""
    plugin_cmd = [
        "docker", "compose", "--project-name", project,
        "--project-directory", directory, "-f", compose_file, "up", "-d",
    ]
    compose_bin = shutil.which("docker-compose")
    if compose_bin:
        standalone_cmd = [
            "docker-compose", "-p", project, "-f", compose_file, "up", "-d",
        ]
        try:
            subprocess.run(
                standalone_cmd,
                check=True,
                stdout=subprocess.PIPE,
                stderr=subprocess.PIPE,
                timeout=180,
                env=env,
                cwd=directory,
            )
            return standalone_cmd
        except FileNotFoundError:
            pass
        except subprocess.TimeoutExpired as exc:
            raise ComposeUpdateError(
                "Docker compose up -d timed out after tagging latest."
            ) from exc
        except (subprocess.CalledProcessError, OSError) as exc:
            raise ComposeUpdateError(
                f"Docker compose up -d failed after tagging latest ({getattr(exc, 'returncode', 'error')})."
            ) from exc

    try:
        subprocess.run(
            plugin_cmd,
            check=True,
            stdout=subprocess.PIPE,
            stderr=subprocess.PIPE,
            timeout=180,
            env=env,
            cwd=directory,
        )
        return plugin_cmd
    except subprocess.TimeoutExpired as exc:
        raise ComposeUpdateError(
            "Docker compose up -d timed out after tagging latest."
        ) from exc
    except (subprocess.CalledProcessError, OSError) as exc:
        raise ComposeUpdateError(
            f"Docker compose up -d failed after tagging latest ({getattr(exc, 'returncode', 'error')})."
        ) from exc


def update_hermes(client: Any, directory: Optional[str] = None, project: Optional[str] = None) -> Dict[str, Any]:
    return _update_service(client, "Hermes", "hermes", "hermes-agent",
                           ACCEPTED_HERMES_IMAGES, {"running"}, directory, project)


def update_openclaw(client: Any, directory: Optional[str] = None, project: Optional[str] = None) -> Dict[str, Any]:
    return _update_service(client, "OpenClaw", "openclaw", "openclaw-gateway",
                           {OPENCLAW_IMAGE}, {"running", "restarting", "exited", "created"},
                           directory, project)


def update_zeroclaw(client: Any, directory: Optional[str] = None, project: Optional[str] = None) -> Dict[str, Any]:
    return _update_service(client, "ZeroClaw", "zeroclaw", "zeroclaw",
                           {ZEROCLAW_IMAGE}, {"running", "restarting", "exited", "created"},
                           directory, project)


def update_picoclaw(client: Any, directory: Optional[str] = None, project: Optional[str] = None) -> Dict[str, Any]:
    return _update_service(client, "PicoClaw", "picoclaw-launcher", "picoclaw-launcher",
                           ACCEPTED_PICOCLAW_IMAGES, {"running", "restarting", "exited", "created"},
                           directory, project)


def _update_service(client: Any, name: str, service_name: str, container_name: str,
                    accepted_images: set, allowed_statuses: set,
                    directory: Optional[str], project: Optional[str]) -> Dict[str, Any]:
    if not directory:
        directory = os.environ.get("CLAWDOCK_COMPOSE_DIR")
    if not project:
        project = os.environ.get("CLAWDOCK_COMPOSE_PROJECT")

    if os.environ.get("CLAWDOCK_ENABLE_COMPOSE_UPDATES", "").lower() != "true":
        raise ComposeUpdateError(
            "Compose updates are disabled. Enable them after securing the orchestrator and completing migration."
        )

    if client is None:
        raise UpdateError("Docker is unavailable.")

    if not directory or not os.path.isabs(directory) or not project:
        raise UpdateError("Compose directory and project must be configured.")

    norm_directory = os.path.normpath(directory)
    if norm_directory != directory or ".." in norm_directory.split(os.sep):
        raise UpdateError("Compose directory path is invalid.")
    if not _SAFE_PROJECT_RE.match(project):
        raise UpdateError("Compose project name is invalid.")

    compose_file = os.path.join(norm_directory, "docker-compose.yml")
    if not os.path.isfile(compose_file):
        raise ComposeUpdateError("The host Compose file is not mounted inside the orchestrator.")

    if not _update_lock.acquire(blocking=True):
        raise UpdateError("An update is already in progress. Please wait for current update to complete.")

    docker_env = get_docker_env()
    command = [
        "docker", "compose", "--project-name", project,
        "--project-directory", norm_directory, "-f", compose_file,
    ]

    try:
        try:
            container = client.containers.get(container_name)
            labels = container.attrs["Config"].get("Labels") or {}

            if (
                labels.get("com.docker.compose.project") != project or
                labels.get("com.docker.compose.service") != service_name or
                labels.get("com.docker.compose.project.working_dir") != norm_directory or
                container.status not in allowed_statuses
            ):
                raise ComposeUpdateError(
                    f"{name} is not an eligible service of this Compose project. "
                    "Complete the documented migration first."
                )

            try:
                config = subprocess.run(
                    command + ["config", "--format", "json", service_name],
                    check=True,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    timeout=60,
                    env=docker_env,
                    cwd=norm_directory,
                )
                service = json.loads(config.stdout)["services"][service_name]
                service_image = service.get("image")

                if (
                    service_image not in accepted_images or
                    service.get("container_name") != container_name or
                    "build" in service
                ):
                    raise ComposeUpdateError(
                        f"The Compose {name} service does not use the expected official latest image."
                    )
                if service_name == "hermes":
                    configured_user = service.get("user")
                    if configured_user not in (None, "") and str(configured_user).split(":", 1)[0] not in ("0", "root"):
                        raise ComposeUpdateError(
                            "The Hermes Compose service must start as root; remove its user setting "
                            "and configure HERMES_UID/HERMES_GID before updating."
                        )
            except ComposeUpdateError:
                raise
            except subprocess.TimeoutExpired as exc:
                raise ComposeUpdateError(
                    f"{name} compose config timed out. Check Docker and network connectivity."
                ) from exc
            except (subprocess.CalledProcessError, OSError) as exc:
                raise ComposeUpdateError(
                    f"{name} compose config failed (exit {getattr(exc, 'returncode', 'unknown')}). "
                    "Inspect Docker and Compose logs."
                ) from exc
            except (ValueError, KeyError, TypeError) as exc:
                raise ComposeUpdateError(f"Could not validate the {name} Compose configuration.") from exc

            # Pull latest image
            try:
                subprocess.run(
                    command + ["pull", service_name],
                    check=True,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    timeout=300,
                    env=docker_env,
                    cwd=norm_directory,
                )
            except subprocess.TimeoutExpired as exc:
                raise ComposeUpdateError(f"{name} pull failed: timed out.") from exc
            except (subprocess.CalledProcessError, OSError) as exc:
                raise ComposeUpdateError(
                    f"{name} pull failed ({getattr(exc, 'returncode', 'error')}). Inspect Docker and registry logs."
                ) from exc

            # Recreate Hermes container
            try:
                subprocess.run(
                    command + ["up", "-d", "--force-recreate"] +
                    (["--no-deps"] if service_name == "openclaw" else []) + [service_name],
                    check=True,
                    stdout=subprocess.PIPE,
                    stderr=subprocess.PIPE,
                    timeout=180,
                    env=docker_env,
                    cwd=norm_directory,
                )
            except subprocess.TimeoutExpired as exc:
                raise ComposeUpdateError(f"{name} compose up failed: timed out.") from exc
            except (subprocess.CalledProcessError, OSError) as exc:
                raise ComposeUpdateError(
                    f"{name} compose up failed ({getattr(exc, 'returncode', 'error')}). Inspect Docker and Compose logs."
                ) from exc

            # Reload and verify the updated container image
            updated = client.containers.get(container_name)
            updated.reload()

            image = client.images.get(service_image)
            updated_labels = updated.attrs["Config"].get("Labels") or {}

            if (
                updated.status != "running" or
                updated.image.id != image.id or
                updated_labels.get("com.docker.compose.project") != project or
                updated_labels.get("com.docker.compose.service") != service_name
            ):
                raise ComposeUpdateError(
                    f"{name} was recreated but its running image could not be verified. "
                    "Inspect Docker before retrying."
                )

            if service_name == "openclaw":
                return {"success": True, "image": service_image,
                        "containerId": updated.id[:12], "status": "running"}

            # Preserve the existing Hermes post-update steps.
            raw_image_id = getattr(image, "id", None)
            source_image = (
                raw_image_id.strip()
                if isinstance(raw_image_id, str) and _SAFE_IMAGE_REF_RE.match(raw_image_id.strip())
                else service_image
            )
            latest_tag = tag_image_latest(source_image, service_image, env=docker_env, cwd=norm_directory)
            run_compose_up_detached(norm_directory, project, compose_file, env=docker_env)

            return {
                "success": True,
                "image": service_image,
                "latestTag": latest_tag,
                "containerId": updated.id[:12],
                "status": "running",
                "composeUp": True,
            }
        except NotFound as exc:
            raise ComposeUpdateError(
                f"{name} container was not found. Complete the documented migration first."
            ) from exc
    except DockerException as exc:
        raise ComposeUpdateError("Docker inspection failed; check the Docker daemon and permissions.") from exc
    finally:
        _update_lock.release()
