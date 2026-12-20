"""Restricted access to the PicoClaw launcher configuration API."""

import ipaddress
import os
import re
from urllib.parse import urlsplit

import httpx
from fastapi import APIRouter, HTTPException, Request
from starlette.responses import Response

router = APIRouter()
PREFIX = "/api/picoclaw/launcher"
COOKIE = "picoclaw_launcher_auth"
MAX_BODY = 1024 * 1024

ROUTES = {
    "auth/status": {"GET"},
    "auth/login": {"POST"},
    "auth/setup": {"POST"},
    "auth/logout": {"POST"},
    "config": {"GET", "PATCH"},
    "models": {"GET", "POST"},
    "models/default": {"POST"},
    "channels/catalog": {"GET"},
    "tools": {"GET"},
    "gateway/status": {"GET"},
    "gateway/logs": {"GET"},
    "gateway/start": {"POST"},
    "gateway/stop": {"POST"},
    "gateway/restart": {"POST"},
    "skills": {"GET"},
    "oauth/providers": {"GET"},
}
PARAMETERIZED = (
    (re.compile(r"models/[0-9]+"), {"DELETE"}),
    (re.compile(r"channels/[a-z0-9_]+/config"), {"GET"}),
    (re.compile(r"tools/[a-z0-9_-]+/state"), {"PUT"}),
)


def _check_access(request: Request) -> str:
    raw_cidrs = os.environ.get("CLAWDOCK_PICOCLAW_CLIENT_CIDRS", "").strip()
    if not raw_cidrs:
        raise HTTPException(503, "PicoClaw access is disabled; configure CLAWDOCK_PICOCLAW_CLIENT_CIDRS.")
    try:
        networks = [ipaddress.ip_network(value.strip(), strict=False) for value in raw_cidrs.split(",")]
        peer = ipaddress.ip_address(request.client.host if request.client else "")
    except ValueError as exc:
        raise HTTPException(503, "Invalid PicoClaw client network configuration.") from exc
    if not any(peer in network for network in networks):
        raise HTTPException(403, "Client is not allowed to access PicoClaw.")
    origin = request.headers.get("origin")
    if request.headers.get("sec-fetch-site", "").lower() == "cross-site":
        raise HTTPException(403, "Cross-origin PicoClaw requests are not allowed.")
    if origin:
        try:
            parsed = urlsplit(origin)
            allowed = (parsed.scheme == request.url.scheme and
                       parsed.netloc.lower() == request.headers.get("host", "").lower() and
                       parsed.path in ("", "/") and not parsed.query and not parsed.fragment)
        except ValueError:
            allowed = False
        if not allowed:
            raise HTTPException(403, "Cross-origin PicoClaw requests are not allowed.")
    url = os.environ.get("CLAWDOCK_PICOCLAW_LAUNCHER_URL", "http://picoclaw-launcher:18800").rstrip("/")
    try:
        parsed = urlsplit(url)
        valid = (parsed.scheme in ("http", "https") and parsed.hostname and parsed.port != 0 and not parsed.username and
                 not parsed.password and not parsed.path and not parsed.query and not parsed.fragment)
    except ValueError:
        valid = False
    if not valid:
        raise HTTPException(503, "Invalid PicoClaw launcher URL.")
    return url


@router.api_route(PREFIX + "/{path:path}", methods=["GET", "POST", "PUT", "PATCH", "DELETE"])
async def launcher_request(path: str, request: Request):
    base = _check_access(request)
    methods = ROUTES.get(path)
    if methods is None:
        methods = next((allowed for pattern, allowed in PARAMETERIZED if pattern.fullmatch(path)), None)
    if methods is None or request.method not in methods:
        raise HTTPException(404, "Unsupported PicoClaw launcher operation.")
    body = bytearray()
    async for chunk in request.stream():
        body.extend(chunk)
        if len(body) > MAX_BODY:
            raise HTTPException(413, "PicoClaw request exceeds the 1 MiB limit.")
    headers = {"Accept": "application/json", "Host": request.headers.get("host", "")}
    for name in ("content-type", "origin", "referer", "sec-fetch-site"):
        if name in request.headers:
            headers[name] = request.headers[name]
    headers["X-Forwarded-Proto"] = request.url.scheme
    headers["X-Forwarded-For"] = request.client.host
    cookie = request.cookies.get(COOKIE)
    if cookie and re.fullmatch(r"[A-Za-z0-9_-]{43}", cookie):
        headers["Cookie"] = f"{COOKIE}={cookie}"
    try:
        async with httpx.AsyncClient(timeout=30, follow_redirects=False, trust_env=False) as client:
            upstream = await client.request(request.method, f"{base}/api/{path}", headers=headers, content=bytes(body))
    except httpx.RequestError as exc:
        raise HTTPException(502, "Cannot connect to the PicoClaw launcher.") from exc
    response = Response(content=upstream.content, status_code=upstream.status_code,
                        media_type=upstream.headers.get("content-type", "application/json"),
                        headers={"Cache-Control": "no-store"})
    if path in ("auth/login", "auth/logout") and upstream.status_code == 200:
        value = upstream.cookies.get(COOKIE)
        if path == "auth/logout":
            response.delete_cookie(COOKIE, path=PREFIX, secure=request.url.scheme == "https",
                                   httponly=True, samesite="strict")
        elif value and re.fullmatch(r"[A-Za-z0-9_-]{43}", value):
            response.set_cookie(COOKIE, value, max_age=31 * 24 * 3600, path=PREFIX,
                                secure=request.url.scheme == "https", httponly=True, samesite="strict")
        else:
            raise HTTPException(502, "The PicoClaw launcher did not return a valid session cookie.")
    return response
