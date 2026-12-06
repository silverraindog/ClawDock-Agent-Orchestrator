"""Restricted access to the installed Hermes configuration APIs."""

import ipaddress
import json
import os
import subprocess
from pathlib import Path
from urllib.parse import urlsplit

from fastapi import APIRouter, HTTPException, Request

from docker_manager import DockerManager, get_docker_env

router = APIRouter()
PREFIX = "/api/hermes/config"
HOME = Path("/home/hermes-agent")
HOST_HOME = Path("/opt/bots/home/hermes-agent")
DRIVER = Path(__file__).with_name("hermes_config_driver.py")
MAX_BODY = 1024 * 1024


def _check_access(request: Request) -> None:
    cidrs = os.environ.get("CLAWDOCK_HERMES_CLIENT_CIDRS", "").strip()
    if not cidrs:
        raise HTTPException(503, "Hermes settings access is disabled; configure CLAWDOCK_HERMES_CLIENT_CIDRS.")
    try:
        networks = [ipaddress.ip_network(value.strip(), strict=False) for value in cidrs.split(",")]
        peer = ipaddress.ip_address(request.client.host if request.client else "")
    except ValueError as exc:
        raise HTTPException(503, "Invalid Hermes client network configuration.") from exc
    if not any(peer in network for network in networks):
        raise HTTPException(403, "Client is not allowed to access Hermes settings.")
    if request.headers.get("sec-fetch-site", "").lower() == "cross-site":
        raise HTTPException(403, "Cross-origin Hermes settings requests are not allowed.")
    origin = request.headers.get("origin")
    if origin:
        try:
            parsed = urlsplit(origin)
            allowed = (parsed.scheme == request.url.scheme
                       and parsed.netloc.lower() == request.headers.get("host", "").lower()
                       and parsed.path in ("", "/") and not parsed.query and not parsed.fragment)
        except ValueError:
            allowed = False
        if not allowed:
            raise HTTPException(403, "Cross-origin Hermes settings requests are not allowed.")


def run(manager: DockerManager, payload: dict) -> dict:
    if not manager._validate_docker_client() or not manager.client:
        raise HTTPException(503, "Docker is unavailable.")
    container = manager._find_sdk_container("hermes-agent")
    if container is None:
        raise HTTPException(503, "The Hermes container was not found.")
    container.reload()
    attrs = container.attrs
    if attrs.get("State", {}).get("Status") != "running":
        raise HTTPException(503, "The Hermes container must be running.")
    mounts = attrs.get("Mounts", [])
    if not any(m.get("Type") == "bind" and m.get("Destination") == str(HOME)
               and m.get("Source") == str(HOST_HOME) and m.get("RW") for m in mounts):
        raise HTTPException(503, "Cannot verify the writable Hermes home mount.")
    environment = dict(item.split("=", 1) for item in attrs.get("Config", {}).get("Env", []) if "=" in item)
    if environment.get("HERMES_HOME") != str(HOME):
        raise HTTPException(503, "Cannot verify the active Hermes home.")
    try:
        if not os.path.samefile(HOME, HOST_HOME):
            raise HTTPException(503, "ClawDock does not share the Hermes home mount.")
        info = HOME.stat()
        script = DRIVER.read_text(encoding="utf-8")
        result = subprocess.run(
            ["docker", "exec", "-i", "-u", f"{info.st_uid}:{info.st_gid}",
             container.id, "python", "-c", script],
            input=json.dumps(payload, allow_nan=False).encode(), capture_output=True,
            timeout=120, env=get_docker_env(),
        )
    except (OSError, subprocess.TimeoutExpired) as exc:
        raise HTTPException(502, "Could not run Hermes configuration operation.") from exc
    if result.returncode:
        raise HTTPException(502, "Hermes configuration API is unavailable in the installed version.")
    try:
        report = json.loads(result.stdout)
    except (UnicodeDecodeError, json.JSONDecodeError) as exc:
        raise HTTPException(502, "Hermes returned an invalid configuration response.") from exc
    if not isinstance(report, dict):
        raise HTTPException(502, "Hermes returned an invalid configuration response.")
    if "error" in report:
        raise HTTPException(report.get("status", 502), str(report["error"]))
    if not isinstance(report.get("result"), dict):
        raise HTTPException(502, "Hermes returned an invalid configuration response.")
    return report["result"]


@router.api_route(PREFIX, methods=["GET", "POST"])
async def settings(request: Request):
    _check_access(request)
    if request.method == "GET":
        payload = {"operation": "load"}
    else:
        body = bytearray()
        async for chunk in request.stream():
            body.extend(chunk)
            if len(body) > MAX_BODY:
                raise HTTPException(413, "Hermes settings request exceeds the 1 MiB limit.")
        try:
            payload = json.loads(body)
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            raise HTTPException(400, "Invalid Hermes settings request.") from exc
        if not isinstance(payload, dict) or payload.get("operation") not in ("save", "provider", "save-provider"):
            raise HTTPException(400, "Unsupported Hermes settings request.")
    from fastapi.concurrency import run_in_threadpool
    return await run_in_threadpool(run, request.app.state.docker_manager, payload)
