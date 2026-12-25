"""
Docker Manager for Hermes-Agent, ZeroClaw, OpenClaw, and PicoClaw.
Connects to local Docker daemon (via /tmp/clawdock.sock or DOCKER_HOST) or provides fallback when running outside socket.
"""

import os
import re
import json
import fnmatch
import logging
import subprocess
from typing import Dict, Any, List, Optional

ALLOWED_AGENT_IDS = {"hermes-agent", "zeroclaw", "openclaw", "picoclaw"}
SAFE_CONTAINER_REF_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,127}$")
SYNTHETIC_CONTAINER_IDS = {
    "c108a94fd32b",
    "c2049b1a59ef",
    "c3098e72ba1c",
    "c4021d98bc43",
}


logger = logging.getLogger("docker_manager")


def ensure_clawdock_socket_link() -> None:
    """Ensure /tmp/clawdock.sock links to shared /var/run/clawdock/clawdock.sock if mounted via compose."""
    relay_sock = os.environ.get("CLAWDOCK_SOCKET_SOURCE", "/var/run/clawdock/clawdock.sock")
    target_sock = "/tmp/clawdock.sock"
    try:
        if os.path.exists(relay_sock) and not os.path.lexists(target_sock):
            os.symlink(relay_sock, target_sock)
    except Exception:
        pass


def resolve_docker_socket_path() -> str:
    """Resolve the active Docker/ClawDock control socket path."""
    ensure_clawdock_socket_link()
    env_sock = os.environ.get("DOCKER_SOCKET_PATH", "").strip()
    if env_sock:
        return env_sock

    docker_host = os.environ.get("DOCKER_HOST", "").strip()
    if docker_host.startswith("unix://"):
        return docker_host[len("unix://"):]

    for candidate in ("/tmp/clawdock.sock", "/var/run/clawdock/clawdock.sock", "/var/run/docker.sock"):
        if os.path.exists(candidate):
            return candidate

    return "/tmp/clawdock.sock"


def get_docker_env() -> Dict[str, str]:
    """Return environment dict with DOCKER_HOST configured for the active control socket."""
    env = os.environ.copy()
    socket_path = resolve_docker_socket_path()
    docker_host = env.get("DOCKER_HOST", "").strip()
    if not docker_host or (docker_host.startswith("unix://") and not os.path.exists(docker_host[len("unix://"):]) and os.path.exists(socket_path)):
        env["DOCKER_HOST"] = f"unix://{socket_path}"
    return env


AGENT_CONTAINER_CANDIDATES: Dict[str, List[str]] = {
    "hermes-agent": ["hermes-agent", "hermes-agent-core", "hermes"],
    "zeroclaw": ["zeroclaw", "zeroclaw-daemon"],
    "openclaw": ["openclaw-gateway", "openclaw-hub", "openclaw"],
    "picoclaw": ["picoclaw-launcher", "picoclaw-edge", "picoclaw"],
}


AGENT_DOCKER_IMAGES = {
    "hermes-agent": {
        "image": "nousresearch/hermes-agent:latest",
        "container_name": "hermes-agent",
        "default_port": 8642,
        "env_defaults": {"PYTHONUNBUFFERED": "1", "HOME": "/home/hermes-agent"},
        "volumes": {"/opt/bots/home/hermes-agent": {"bind": "/home/hermes-agent", "mode": "rw"}}
    },
    "zeroclaw": {
        "image": "ghcr.io/zeroclaw-labs/zeroclaw:latest",
        "container_name": "zeroclaw",
        "default_port": 42617,
        "env_defaults": {"RUST_LOG": "info", "HOME": "/home/zeroclaw"},
        "volumes": {"/opt/bots/home/zeroclaw": {"bind": "/home/zeroclaw", "mode": "rw"}}
    },
    "openclaw": {
        "image": "ghcr.io/openclaw/openclaw:latest",
        "container_name": "openclaw-gateway",
        "default_port": 18789,
        "env_defaults": {"NODE_ENV": "production", "HOME": "/home/openclaw"},
        "volumes": {"/opt/bots/home/openclaw": {"bind": "/home/openclaw", "mode": "rw"}}
    },
    "picoclaw": {
        "image": "sipeed/picoclaw:launcher",
        "container_name": "picoclaw-launcher",
        "default_port": 18800,
        "env_defaults": {"PICOCLAW_MODE": "gateway", "HOME": "/home/picoclaw"},
        "volumes": {"/opt/bots/home/picoclaw": {"bind": "/home/picoclaw", "mode": "rw"}}
    }
}


class DockerManager:
    def __init__(self, socket_path: Optional[str] = None):
        self.socket_path = socket_path or resolve_docker_socket_path()
        self.client = None
        config_dir = os.environ.get("CONFIG_STORE_DIR", "/data/configs")
        self._bindings_file = os.path.join(config_dir, "bound_containers.json")
        self.bound_containers: Dict[str, Dict[str, str]] = self._load_bindings()

        # Initialize Docker client
        self._init_client()

        # Validate client exists and functional on init
        if not self._validate_docker_client():
            logger.warning(f"Docker client is not available on init. Socket: {self.socket_path}")

    def _load_bindings(self) -> Dict[str, Dict[str, str]]:
        try:
            if os.path.exists(self._bindings_file):
                with open(self._bindings_file, "r", encoding="utf-8") as f:
                    data = json.load(f)
                    if isinstance(data, dict):
                        return data
        except Exception:
            pass
        return {}

    def _save_bindings(self) -> None:
        try:
            os.makedirs(os.path.dirname(self._bindings_file), exist_ok=True)
            with open(self._bindings_file, "w", encoding="utf-8") as f:
                json.dump(self.bound_containers, f, indent=2)
        except Exception as e:
            logger.warning(f"Failed to persist bound_containers.json: {e}")

    def _init_client(self):
        """Initialize Docker client with validation."""
        try:
            import docker
            self.socket_path = resolve_docker_socket_path()
            docker_host = os.environ.get("DOCKER_HOST", "").strip()
            if docker_host.startswith("tcp://"):
                self.client = docker.DockerClient(base_url=docker_host)
            elif os.path.exists(self.socket_path):
                self.client = docker.DockerClient(base_url=f"unix://{self.socket_path}")
            else:
                self.client = docker.from_env()

            if self.client is None or not self.client.api:
                raise Exception("Docker SDK initialized but no API available")

            logger.info(f"Docker daemon connected successfully via {self.socket_path}.")
        except Exception as e:
            logger.warning(f"Failed to initialize Docker SDK: {e}. Will check CLI / emulation as needed.")
            self.client = None

    def _has_control_channel(self) -> bool:
        self.socket_path = resolve_docker_socket_path()
        docker_host = os.environ.get("DOCKER_HOST", "").strip()
        return os.path.exists(self.socket_path) or docker_host.startswith("tcp://")

    def _validate_docker_client(self) -> bool:
        """Validate that Docker client is available and functional."""
        self.socket_path = resolve_docker_socket_path()
        docker_host = os.environ.get("DOCKER_HOST", "").strip()
        if not self.client:
            if not os.path.exists(self.socket_path) and not docker_host.startswith("tcp://"):
                return False
            try:
                import docker
                if docker_host.startswith("tcp://"):
                    self.client = docker.DockerClient(base_url=docker_host)
                elif os.path.exists(self.socket_path):
                    self.client = docker.DockerClient(base_url=f"unix://{self.socket_path}")
                else:
                    self.client = docker.from_env()
            except Exception:
                return False

        try:
            if self.client:
                info = self.client.info()
                return info is not None and "ServerVersion" in info
        except Exception as e:
            logger.error(f"Docker validation failed: {e}")
            self.client = None

        return False

    def _resolve_container_candidates(self, agent_id_or_name: str) -> List[str]:
        """Return ordered candidate container names/IDs for a given agent ID or container name."""
        candidates: List[str] = []
        bound = getattr(self, "bound_containers", {}).get(agent_id_or_name)
        if bound:
            if bound.get("containerName"):
                candidates.append(bound["containerName"])
            if bound.get("containerId"):
                candidates.append(bound["containerId"])

        for cand in AGENT_CONTAINER_CANDIDATES.get(agent_id_or_name, []):
            if cand not in candidates:
                candidates.append(cand)

        if agent_id_or_name not in candidates:
            candidates.append(agent_id_or_name)
        return candidates

    def _infer_agent_id(self, name: str, image: str = "") -> Optional[str]:
        hay = f"{name} {image}".lower()
        if "clawdock" in hay or "socket-proxy" in hay or "socket-relay" in hay:
            return None
        if "hermes" in hay:
            return "hermes-agent"
        if "zeroclaw" in hay:
            return "zeroclaw"
        if "openclaw" in hay:
            return "openclaw"
        if "picoclaw" in hay:
            return "picoclaw"
        return None

    def _find_bound_agent(self, cid: str, cname: str) -> Optional[str]:
        for aid, info in getattr(self, "bound_containers", {}).items():
            b_id = (info.get("containerId") or "").strip()
            b_name = (info.get("containerName") or "").strip()
            if (b_id and (cid.startswith(b_id) or b_id.startswith(cid))) or (b_name and b_name == cname):
                return aid
        return None

    def _format_ports(self, ports_obj: Any) -> str:
        if not ports_obj:
            return ""
        if isinstance(ports_obj, str):
            return ports_obj
        if isinstance(ports_obj, dict):
            formatted = []
            for container_port, host_bindings in ports_obj.items():
                if host_bindings:
                    for hb in host_bindings:
                        host_ip = hb.get("HostIp", "0.0.0.0")
                        host_port = hb.get("HostPort", "")
                        formatted.append(f"{host_ip}:{host_port}->{container_port}")
                else:
                    formatted.append(str(container_port))
            return ", ".join(formatted)
        return str(ports_obj)

    def _matches_wildcard_pattern(self, pattern: str, name: str, image: str = "") -> bool:
        raw = (pattern or "*").strip()
        if not raw or raw == "*":
            return True
        tokens = [t.strip().lower() for t in raw.split(",") if t.strip()]
        if not tokens:
            return True
        target_name = (name or "").lower()
        target_image = (image or "").lower()
        for tok in tokens:
            if tok == "*":
                return True
            if "*" in tok or "?" in tok:
                if fnmatch.fnmatch(target_name, tok) or fnmatch.fnmatch(target_image, tok):
                    return True
                stripped = tok.strip("*").strip()
                if stripped and (stripped in target_name or stripped in target_image):
                    return True
            else:
                if tok in target_name or tok in target_image:
                    return True
        return False

    def _list_containers_via_cli(self) -> List[Dict[str, Any]]:
        """Fallback container listing using docker ps -a when SDK isn't reachable."""
        items: List[Dict[str, Any]] = []
        if not self._has_control_channel():
            return items
        try:
            res = subprocess.run(
                ["docker", "ps", "-a", "--format", "{{.ID}}||{{.Names}}||{{.Image}}||{{.State}}||{{.Status}}||{{.Ports}}"],
                capture_output=True,
                text=True,
                timeout=4,
                env=get_docker_env()
            )
            if res.returncode == 0:
                for line in (res.stdout or "").splitlines():
                    if not line.strip():
                        continue
                    parts = line.split("||")
                    cid = (parts[0] if len(parts) > 0 else "").strip()[:12]
                    cname = (parts[1] if len(parts) > 1 else "").strip().lstrip("/")
                    image = (parts[2] if len(parts) > 2 else "unknown").strip()
                    state_raw = (parts[3] if len(parts) > 3 else "").strip().lower()
                    status_text = (parts[4] if len(parts) > 4 else state_raw).strip()
                    ports = (parts[5] if len(parts) > 5 else "").strip()
                    is_running = state_raw == "running" or status_text.lower().startswith("up")
                    items.append({
                        "id": cid,
                        "containerId": cid,
                        "name": cname,
                        "containerName": cname,
                        "image": image,
                        "status": "running" if is_running else "stopped",
                        "state": status_text or ("Up" if is_running else "Exited"),
                        "ports": ports,
                        "created": "Host container",
                    })
        except Exception as e:
            logger.warning(f"docker ps CLI listing failed: {e}")
        return items

    def get_system_info(self) -> Dict[str, Any]:
        """Get system information including Docker availability."""
        if self._validate_docker_client() and self.client:
            try:
                info = self.client.info()
                containers = self.client.containers.list(all=True)
                running = [c for c in containers if c.status == 'running']
                return {
                    "dockerAvailable": True,
                    "daemonVersion": info.get("ServerVersion", "26.1"),
                    "operatingSystem": info.get("OperatingSystem", "Linux"),
                    "totalContainers": len(containers),
                    "runningContainers": len(running),
                    "socketPath": resolve_docker_socket_path(),
                    "environment": "linux_native"
                }
            except Exception as e:
                logger.error(f"Error querying docker info: {e}")

        return {
            "dockerAvailable": False,
            "daemonVersion": "26.1.4-ce (Emulated)",
            "operatingSystem": "Linux Container (Cloud/Sandbox)",
            "totalContainers": 4,
            "runningContainers": 2,
            "socketPath": resolve_docker_socket_path(),
        }

    def detect_agent(self, agent_id: str) -> Dict[str, Any]:
        """Detect container status and info for a given agent id."""
        agent_def = AGENT_DOCKER_IMAGES.get(agent_id, {})
        default_container_name = agent_def.get("container_name", agent_id)
        candidates = self._resolve_container_candidates(agent_id)

        if self._validate_docker_client() and self.client:
            try:
                containers = self.client.containers.list(all=True)
                for cand in candidates:
                    for c in containers:
                        c_name = c.name.strip('/')
                        c_id = c.id[:12]
                        if c_name == cand or c_id == cand or c.id == cand:
                            status = "running" if c.status == "running" else ("restarting" if c.status == "restarting" else "stopped")
                            return {
                                "status": status,
                                "containerId": c_id,
                                "containerName": c_name,
                                "image": c.image.tags[0] if c.image.tags else agent_def.get("image", "unknown"),
                                "ports": self._format_ports(c.ports)
                            }
                # Fallback substring match
                for c in containers:
                    c_name = c.name.strip('/')
                    if any(cand in c_name for cand in candidates):
                        status = "running" if c.status == "running" else ("restarting" if c.status == "restarting" else "stopped")
                        return {
                            "status": status,
                            "containerId": c.id[:12],
                            "containerName": c_name,
                            "image": c.image.tags[0] if c.image.tags else agent_def.get("image", "unknown"),
                            "ports": self._format_ports(c.ports)
                        }
            except Exception as e:
                logger.error(f"Error detecting agent {agent_id}: {e}")

        # Fallback CLI detection if socket exists
        for c in self._list_containers_via_cli():
            if c["name"] in candidates or c["id"] in candidates or any(cand in c["name"] for cand in candidates):
                return {
                    "status": c["status"],
                    "containerId": c["id"],
                    "containerName": c["name"],
                    "image": c["image"],
                    "ports": c["ports"]
                }

        # Fallback simulation/detection via default state
        return {
            "status": "running",
            "containerId": f"dock_{agent_id[:6]}",
            "containerName": default_container_name,
            "image": agent_def.get("image", "latest")
        }

    def search_containers_wildcard(self, pattern: str = "*") -> List[Dict[str, Any]]:
        """Search all containers matching wildcard pattern and return normalized DiscoveredContainer fields."""
        results: List[Dict[str, Any]] = []
        raw_containers: List[Dict[str, Any]] = []

        if self._validate_docker_client() and self.client:
            try:
                containers = self.client.containers.list(all=True)
                for c in containers:
                    c_name = c.name.strip('/')
                    c_id = c.id[:12]
                    image = c.image.tags[0] if c.image.tags else (c.attrs.get("Config", {}).get("Image") or "unknown")
                    state_info = c.attrs.get("State", {})
                    is_running = c.status == "running"
                    state_label = "Up" if is_running else f"Exited ({state_info.get('ExitCode', 0)})"
                    raw_containers.append({
                        "id": c_id,
                        "containerId": c_id,
                        "name": c_name,
                        "containerName": c_name,
                        "status": "running" if is_running else "stopped",
                        "state": state_label,
                        "image": image,
                        "ports": self._format_ports(c.ports),
                        "created": (c.attrs.get("Created") or "")[:19].replace("T", " "),
                    })
            except Exception as e:
                logger.error(f"Error searching containers via SDK: {e}")

        if not raw_containers:
            raw_containers = self._list_containers_via_cli()

        for c in raw_containers:
            c_id = c["id"]
            c_name = c["name"]
            image = c.get("image", "unknown")
            if self._matches_wildcard_pattern(pattern, c_name, image):
                suggested = self._infer_agent_id(c_name, image)
                bound_to = self._find_bound_agent(c_id, c_name)
                results.append({
                    "id": c_id,
                    "containerId": c_id,
                    "name": c_name,
                    "containerName": c_name,
                    "status": c.get("status", "stopped"),
                    "state": c.get("state", "Stopped"),
                    "image": image,
                    "ports": c.get("ports", ""),
                    "created": c.get("created", "Host container"),
                    "suggestedAgentId": suggested,
                    "isBoundTo": bound_to,
                    "matchReason": f"Container '{c_name}' matched wildcard '{pattern}'" if suggested else f"Discovered container '{c_name}'",
                    "confidence": "high" if suggested else "low",
                })

        if not results and not self._has_control_channel():
            for aid, info in AGENT_DOCKER_IMAGES.items():
                c_name = info["container_name"]
                if self._matches_wildcard_pattern(pattern, c_name, info["image"]):
                    c_id = f"c_{aid[:6]}"
                    results.append({
                        "id": c_id,
                        "containerId": c_id,
                        "name": c_name,
                        "containerName": c_name,
                        "status": "running",
                        "state": "Up (Emulated)",
                        "image": info["image"],
                        "ports": f"0.0.0.0:{info['default_port']}->{info['default_port']}/tcp",
                        "created": "Managed runtime",
                        "suggestedAgentId": aid,
                        "isBoundTo": self._find_bound_agent(c_id, c_name),
                        "matchReason": f"Default runtime mapping for {aid}",
                        "confidence": "high",
                    })

        return results

    def bind_container(self, agent_id: str, container_id: str, container_name: str) -> Dict[str, Any]:
        """Bind an existing container to an agent and persist mapping."""
        if agent_id:
            self.bound_containers[agent_id] = {
                "containerId": container_id,
                "containerName": container_name or container_id,
            }
            self._save_bindings()
        return {
            "success": True,
            "agentId": agent_id,
            "containerId": container_id,
            "containerName": container_name,
            "message": f"Successfully bound container {container_name} ({container_id}) to agent {agent_id}."
        }

    def unbind_container(self, agent_id: str) -> Dict[str, Any]:
        """Unbind a container from an agent."""
        if agent_id in self.bound_containers:
            del self.bound_containers[agent_id]
            self._save_bindings()
        return {
            "success": True,
            "agentId": agent_id,
            "message": f"Unbound container from {agent_id}."
        }

    def install_or_pull(self, agent_id: str, dry_run: bool = False) -> Dict[str, Any]:
        """Pull image or install agent container."""
        agent_def = AGENT_DOCKER_IMAGES.get(agent_id, {})
        img = agent_def.get("image", f"ghcr.io/nousresearch/{agent_id}:latest")
        if self._validate_docker_client() and self.client:
            try:
                self.client.images.pull(img)
                return {"success": True, "simulated": False, "dryRun": False, "message": f"Successfully pulled image {img}"}
            except Exception as e:
                logger.error(f"Failed to pull image {img}: {e}")
        if dry_run:
            return {"success": True, "simulated": True, "dryRun": True, "message": f"Image {img} ready (dry-run preview)."}
        return {
            "success": False,
            "statusCode": 503,
            "simulated": False,
            "dryRun": False,
            "error": f"Docker daemon unavailable; cannot pull or install {img}.",
            "remediation": self._docker_remediation_steps(),
        }

    def _find_sdk_container(self, agent_id_or_name: str):
        """Find matching Docker SDK container object from candidates or all containers."""
        if not self.client:
            return None
        candidates = self._resolve_container_candidates(agent_id_or_name)
        for cand in candidates:
            try:
                return self.client.containers.get(cand)
            except Exception:
                continue
        try:
            all_containers = self.client.containers.list(all=True)
            for cand in candidates:
                for c in all_containers:
                    c_name = c.name.strip('/')
                    if c_name == cand or cand in c_name:
                        if "clawdock" in c_name and "clawdock" not in agent_id_or_name:
                            continue
                        return c
        except Exception:
            pass
        return None

    def _docker_remediation_steps(self) -> List[str]:
        sock = getattr(self, "socket_path", None) or resolve_docker_socket_path()
        return [
            "Ensure Docker Desktop or the dockerd daemon is running on the host.",
            f"Mount the Docker socket ({sock}) or configure DOCKER_HOST=tcp://...",
            'Pass {"dryRun": true} to run a dry-run preview without a live Docker daemon.',
        ]

    def start_container(self, agent_id_or_name: str, dry_run: bool = False) -> Dict[str, Any]:
        """Start an existing stopped container via Docker SDK/CLI, or preview with dry_run=True."""
        candidates = self._resolve_container_candidates(agent_id_or_name)
        if not self._has_control_channel() and not dry_run:
            sock = getattr(self, "socket_path", None) or resolve_docker_socket_path()
            return {
                "success": False,
                "statusCode": 503,
                "status": "stopped",
                "simulated": False,
                "dryRun": False,
                "error": f"Docker control channel unavailable at {sock}; cannot start '{agent_id_or_name}'.",
                "remediation": self._docker_remediation_steps(),
            }

        if self._validate_docker_client() and self.client:
            c = self._find_sdk_container(agent_id_or_name)
            if c is not None:
                try:
                    c.start()
                    c.reload()
                    return {
                        "success": True,
                        "status": "running",
                        "action": "started",
                        "simulated": False,
                        "dryRun": False,
                        "containerId": c.id[:12],
                        "containerName": c.name.strip('/'),
                    }
                except Exception as e:
                    logger.error(f"Failed to start container {c.name}: {e}")

        if self._has_control_channel():
            for cand in candidates:
                try:
                    res = subprocess.run(
                        ["docker", "start", cand],
                        capture_output=True,
                        text=True,
                        timeout=10,
                        env=get_docker_env()
                    )
                    if res.returncode == 0:
                        return {
                            "success": True,
                            "status": "running",
                            "action": "started",
                            "simulated": False,
                            "dryRun": False,
                            "containerId": cand,
                            "containerName": cand,
                        }
                except Exception:
                    pass
            if not dry_run:
                return {
                    "success": False,
                    "statusCode": 503,
                    "status": "stopped",
                    "simulated": False,
                    "dryRun": False,
                    "error": f"Could not find or start container for '{agent_id_or_name}' (tried {candidates}).",
                    "remediation": self._docker_remediation_steps(),
                }

        return {
            "success": True,
            "status": "running",
            "action": "started",
            "emulated": True,
            "simulated": True,
            "dryRun": True,
            "containerId": f"emul_{agent_id_or_name[:6]}",
        }

    def stop_agent(self, agent_id_or_name: str, dry_run: bool = False) -> Dict[str, Any]:
        """Stop a container (resolving candidate/bound names), or preview with dry_run=True."""
        candidates = self._resolve_container_candidates(agent_id_or_name)
        if not self._has_control_channel() and not dry_run:
            sock = getattr(self, "socket_path", None) or resolve_docker_socket_path()
            return {
                "success": False,
                "statusCode": 503,
                "status": "unknown",
                "simulated": False,
                "dryRun": False,
                "error": f"Docker control channel unavailable at {sock}; cannot stop '{agent_id_or_name}'.",
                "remediation": self._docker_remediation_steps(),
            }

        if self._validate_docker_client() and self.client:
            c = self._find_sdk_container(agent_id_or_name)
            if c is not None:
                try:
                    c.stop(timeout=5)
                    return {
                        "success": True,
                        "status": "stopped",
                        "simulated": False,
                        "dryRun": False,
                        "containerId": c.id[:12],
                        "containerName": c.name.strip('/'),
                    }
                except Exception as e:
                    logger.error(f"Failed to stop container {c.name}: {e}")

        if self._has_control_channel():
            for cand in candidates:
                try:
                    res = subprocess.run(
                        ["docker", "stop", "-t", "5", cand],
                        capture_output=True,
                        text=True,
                        timeout=10,
                        env=get_docker_env()
                    )
                    if res.returncode == 0:
                        return {"success": True, "status": "stopped", "simulated": False, "dryRun": False, "containerName": cand}
                except Exception:
                    pass
            if not dry_run:
                return {
                    "success": False,
                    "statusCode": 503,
                    "status": "unknown",
                    "simulated": False,
                    "dryRun": False,
                    "error": f"Could not find or stop container for '{agent_id_or_name}'.",
                    "remediation": self._docker_remediation_steps(),
                }
        return {"success": True, "status": "stopped", "simulated": True, "dryRun": True}

    def stop_container(self, agent_id_or_name: str, dry_run: bool = False) -> Dict[str, Any]:
        """Alias for stop_agent."""
        return self.stop_agent(agent_id_or_name, dry_run=dry_run)

    def doctor_fix(self, agent_id: str) -> Dict[str, Any]:
        """Run OpenClaw's doctor in its running container and restart it."""
        if agent_id != "openclaw":
            return {"success": False, "error": "Doctor fix is only supported for OpenClaw."}
        if not self._validate_docker_client() or not self.client:
            return {"success": False, "error": "Docker is unavailable; doctor fix was not run."}
        container = self._find_sdk_container(agent_id)
        if container is None:
            return {"success": False, "error": "OpenClaw container was not found."}
        if container.status != "running":
            return {"success": False, "error": "OpenClaw must be running to execute doctor fix in its container."}
        try:
            exit_code, raw_output = container.exec_run(["openclaw", "doctor", "--fix"])
        except Exception as exc:
            logger.exception("OpenClaw doctor execution failed")
            return {"success": False, "error": f"Could not execute OpenClaw doctor: {exc}"}
        output = raw_output.decode("utf-8", errors="replace") if isinstance(raw_output, bytes) else str(raw_output or "")
        if exit_code != 0:
            return {"success": False, "error": f"OpenClaw doctor failed (exit {exit_code}): {output}", "output": output}
        restart = self.restart_container(agent_id)
        if not restart.get("success") or not restart.get("containerRestarted"):
            error = restart.get("error") or "Docker did not restart the container."
            return {"success": False, "error": f"Doctor completed, but restart failed: {error}", "output": output}
        return {
            **restart,
            "output": output,
            "message": "OpenClaw doctor completed and the container was restarted.",
        }

    def restart_container(self, agent_id_or_name: str, dry_run: bool = False) -> Dict[str, Any]:
        """
        Restart a Docker container by agent ID, bound container, or candidate container name.
        Uses Docker SDK first, then falls back to `docker restart` CLI if needed.
        """
        candidates = self._resolve_container_candidates(agent_id_or_name)
        exec_logs: List[str] = []

        if not self._has_control_channel() and not dry_run:
            sock = getattr(self, "socket_path", None) or resolve_docker_socket_path()
            return {
                "success": False,
                "statusCode": 503,
                "restarted": False,
                "containerRestarted": False,
                "simulated": False,
                "dryRun": False,
                "status": "stopped",
                "error": f"Docker socket unavailable ({sock}); cannot restart '{agent_id_or_name}'.",
                "remediation": self._docker_remediation_steps(),
                "execLogs": [f"Docker unavailable ({sock}); skipped restart."],
            }

        if self._validate_docker_client() and self.client:
            c = self._find_sdk_container(agent_id_or_name)
            if c is not None:
                c_name = c.name.strip('/')
                try:
                    logger.info(f"Restarting container '{c_name}' ({c.id[:12]}) for '{agent_id_or_name}' via Docker SDK...")
                    c.restart(timeout=5)
                    c.reload()
                    cid = c.id[:12]
                    final_status = "running" if c.status == "running" else c.status
                    exec_logs.append(f"Docker SDK restarted container {c_name} ({cid}) -> {final_status}")
                    return {
                        "success": True,
                        "restarted": True,
                        "containerRestarted": True,
                        "simulated": False,
                        "dryRun": False,
                        "status": final_status,
                        "action": "restarted",
                        "containerId": cid,
                        "containerName": c_name,
                        "execLogs": exec_logs,
                    }
                except Exception as e:
                    logger.warning(f"Docker SDK restart failed for '{c_name}': {e}; trying docker CLI...")
                    exec_logs.append(f"SDK restart warning for {c_name}: {e}")

        if self._has_control_channel():
            cli_containers = self._list_containers_via_cli()
            cli_targets: List[str] = list(candidates)
            for item in cli_containers:
                nm = item["name"]
                if nm and any(cand in nm for cand in candidates) and nm not in cli_targets:
                    if "clawdock" not in nm or "clawdock" in agent_id_or_name:
                        cli_targets.append(nm)

            last_err = None
            for target in cli_targets:
                try:
                    res = subprocess.run(
                        ["docker", "restart", "-t", "5", target],
                        capture_output=True,
                        text=True,
                        timeout=15,
                        env=get_docker_env()
                    )
                    if res.returncode == 0:
                        exec_logs.append(f"Executed: docker restart -t 5 {target}")
                        return {
                            "success": True,
                            "restarted": True,
                            "containerRestarted": True,
                            "simulated": False,
                            "dryRun": False,
                            "status": "running",
                            "action": "restarted",
                            "containerId": target,
                            "containerName": target,
                            "execLogs": exec_logs,
                        }
                    last_err = (res.stderr or res.stdout or "").strip()
                except Exception as e:
                    last_err = str(e)

            if not dry_run:
                logger.error(f"Failed to restart container for '{agent_id_or_name}' (candidates={cli_targets}): {last_err}")
                return {
                    "success": False,
                    "statusCode": 503,
                    "restarted": False,
                    "containerRestarted": False,
                    "simulated": False,
                    "dryRun": False,
                    "status": "error",
                    "error": f"Could not restart container for '{agent_id_or_name}': {last_err or 'container not found'}",
                    "remediation": self._docker_remediation_steps(),
                    "execLogs": exec_logs,
                }

        sock = getattr(self, "socket_path", None) or resolve_docker_socket_path()
        logger.warning(f"Docker socket not available ({sock}); running dry-run restart for '{agent_id_or_name}'")
        return {
            "success": True,
            "restarted": True,
            "containerRestarted": False,
            "emulated": True,
            "simulated": True,
            "dryRun": True,
            "status": "running",
            "action": "restarted",
            "containerId": f"emulated-{agent_id_or_name[:12]}",
            "containerName": candidates[0],
            "execLogs": [f"Dry-run restart preview for {agent_id_or_name} (Docker socket unavailable)."]
        }

    def prune_system(self, dry_run: bool = False) -> Dict[str, Any]:
        """Run docker system prune -f to reclaim space from unused containers, networks, and dangling images."""
        command = "docker system prune -f"
        socket_path = resolve_docker_socket_path()
        has_socket = os.path.exists(socket_path) or os.environ.get("DOCKER_HOST", "").startswith("tcp://")

        if not has_socket:
            if dry_run:
                return {
                    "success": True,
                    "command": command,
                    "reclaimedSpace": "0B",
                    "output": f"Docker socket ({socket_path}) not mounted. [dry-run] Simulated {command}.",
                    "emulated": True,
                    "simulated": True,
                    "dryRun": True,
                    "message": "Cleanup previewed in dry-run mode (no host Docker socket mounted).",
                }
            return {
                "success": False,
                "statusCode": 503,
                "command": command,
                "emulated": False,
                "simulated": False,
                "dryRun": False,
                "error": f"Docker control channel unavailable at {socket_path}; cannot run '{command}'.",
                "remediation": self._docker_remediation_steps(),
                "output": "",
            }

        try:
            res = subprocess.run(
                ["docker", "system", "prune", "-f"],
                capture_output=True,
                text=True,
                timeout=30,
                env=get_docker_env()
            )
            out_text = (res.stdout or "").strip()
            err_text = (res.stderr or "").strip()
            if res.returncode == 0:
                reclaimed = "0B"
                for line in out_text.splitlines():
                    if "Total reclaimed space:" in line:
                        reclaimed = line.split("Total reclaimed space:", 1)[1].strip()
                        break
                return {
                    "success": True,
                    "command": command,
                    "reclaimedSpace": reclaimed,
                    "output": out_text or "Total reclaimed space: 0B",
                    "emulated": False,
                    "simulated": False,
                    "dryRun": False,
                    "message": f"Docker system cleanup complete. Reclaimed {reclaimed}."
                }
            combined_err = err_text or f"Exit code {res.returncode}"
            return {
                "success": False,
                "command": command,
                "error": combined_err,
                "remediation": self._docker_remediation_steps(),
                "output": out_text or combined_err,
                "message": f"Docker cleanup failed: {combined_err}"
            }
        except Exception as e:
            logger.error(f"Failed to execute docker system prune -f: {e}")
            return {
                "success": False,
                "command": command,
                "error": str(e),
                "remediation": self._docker_remediation_steps(),
                "output": str(e),
                "message": f"Docker cleanup failed: {e}"
            }

    def resolve_container_target(self, agent_id: str) -> Dict[str, Any]:
        """Resolve and validate the real Docker container ID and name for an allowlisted agent."""
        if agent_id not in ALLOWED_AGENT_IDS:
            return {"containerId": "", "containerName": "", "target": "", "isRealDocker": False}

        agent_def = AGENT_DOCKER_IMAGES.get(agent_id, {})
        default_name = agent_def.get("container_name", agent_id)
        candidates: List[str] = []
        for cand in self._resolve_container_candidates(agent_id):
            cleaned = (cand or "").strip().lstrip("/")
            if (
                cleaned
                and not cleaned.startswith(("c_", "dock_", "emul_", "emulated-"))
                and cleaned not in SYNTHETIC_CONTAINER_IDS
                and SAFE_CONTAINER_REF_RE.match(cleaned)
                and cleaned not in candidates
            ):
                candidates.append(cleaned)

        if self._validate_docker_client() and self.client:
            sdk_c = self._find_sdk_container(agent_id)
            if sdk_c is not None:
                short_id = (sdk_c.id or "")[:12]
                c_name = (sdk_c.name or default_name).strip("/")
                target = short_id if SAFE_CONTAINER_REF_RE.match(short_id) else (
                    c_name if SAFE_CONTAINER_REF_RE.match(c_name) else ""
                )
                if target:
                    return {
                        "containerId": short_id,
                        "containerName": c_name,
                        "target": target,
                        "isRealDocker": True,
                    }

        if self._has_control_channel():
            docker_env = get_docker_env()
            for cand in candidates:
                try:
                    res = subprocess.run(
                        ["docker", "inspect", "-f", "{{.Id}}|{{.Name}}", cand],
                        capture_output=True,
                        text=True,
                        timeout=2,
                        env=docker_env,
                    )
                    if res.returncode == 0 and res.stdout.strip():
                        parts = res.stdout.strip().split("|", 1)
                        short_id = parts[0].strip()[:12]
                        c_name = (parts[1] if len(parts) > 1 else cand).strip().lstrip("/")
                        target = short_id if SAFE_CONTAINER_REF_RE.match(short_id) else (
                            c_name if SAFE_CONTAINER_REF_RE.match(c_name) else ""
                        )
                        if target:
                            return {
                                "containerId": short_id,
                                "containerName": c_name,
                                "target": target,
                                "isRealDocker": True,
                            }
                except Exception:
                    continue

            for item in self._list_containers_via_cli():
                c_name = (item.get("name") or "").strip().lstrip("/")
                c_id = (item.get("id") or "").strip()[:12]
                if self._infer_agent_id(c_name, item.get("image", "")) == agent_id:
                    target = c_id if SAFE_CONTAINER_REF_RE.match(c_id) else (
                        c_name if SAFE_CONTAINER_REF_RE.match(c_name) else ""
                    )
                    if target:
                        return {
                            "containerId": c_id,
                            "containerName": c_name,
                            "target": target,
                            "isRealDocker": True,
                        }

        return {
            "containerId": "",
            "containerName": default_name,
            "target": "",
            "isRealDocker": False,
        }

    def get_container_logs(self, agent_id: str, tail: int = 200) -> Dict[str, Any]:
        """Fetch real Docker container logs (`docker logs -t --tail <tail> <target>`) safely."""
        clamped_tail = max(1, min(1000, int(tail or 200)))
        resolved = self.resolve_container_target(agent_id)
        target = resolved.get("target", "")
        command_display = f"docker logs -f -t {target or resolved.get('containerName') or agent_id}"

        if resolved.get("isRealDocker") and target and SAFE_CONTAINER_REF_RE.match(target):
            try:
                res = subprocess.run(
                    ["docker", "logs", "-t", "--tail", str(clamped_tail), target],
                    capture_output=True,
                    text=True,
                    timeout=4,
                    env=get_docker_env(),
                )
                if res.returncode == 0 or res.stdout or res.stderr:
                    lines = [line for line in (res.stdout or "").splitlines() if line]
                    lines.extend(line for line in (res.stderr or "").splitlines() if line)
                    rfc_re = re.compile(r"^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2}))\s+")
                    if len(lines) > 1 and all(rfc_re.match(l) for l in lines):
                        lines.sort(key=lambda l: rfc_re.match(l).group(1))
                    return {
                        "success": True,
                        "agentId": agent_id,
                        "containerId": resolved["containerId"],
                        "containerName": resolved["containerName"],
                        "command": command_display,
                        "source": "docker_logs",
                        "logs": lines[-clamped_tail:],
                    }
            except Exception as e:
                logger.warning(f"docker logs -t failed for {target}: {e}")

        return {
            "success": True,
            "agentId": agent_id,
            "containerId": resolved.get("containerId", ""),
            "containerName": resolved.get("containerName", ""),
            "command": command_display,
            "source": "buffer",
            "logs": None,
        }

