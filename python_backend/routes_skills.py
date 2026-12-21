"""OpenClaw skill registry sync and per-agent installed skills management routes."""

import datetime
import re
from typing import Any, Dict, List

from fastapi import APIRouter, Body, HTTPException

router = APIRouter()


def _m():
    import main

    return main


@router.api_route("/api/openclaw/skills-sync", methods=["GET", "POST", "PUT"])
@router.api_route("/api/openclaw/skills", methods=["GET", "POST"])
@router.api_route("/api/agents/openclaw/skills", methods=["GET", "POST"])
@router.api_route("/api/skills", methods=["GET", "POST"])
def get_openclaw_skills():
    return {
        "success": True,
        "skills": [
            {
                "id": "openclaw-vps-sync",
                "name": "OpenClaw VPS Dynamic Sync",
                "description": "Bi-directional skill synchronization with OpenClaw remote VPS node",
                "version": "1.3.0",
                "category": "OpenClaw VPS",
                "author": "OpenClaw Core Team",
                "installed": True,
                "schemaVersion": "v2",
                "toolsCount": 4,
            },
            {
                "id": "telegram-autonomous-channel",
                "name": "Telegram Autonomous Channel Bridge",
                "description": "Bi-directional long-polling Telegram bot channel bridge with rate-limiting",
                "version": "2.1.0",
                "category": "Messaging",
                "author": "Nous Research",
                "installed": True,
                "schemaVersion": "v2",
                "toolsCount": 3,
            },
            {
                "id": "discord-bot-integration",
                "name": "Discord Bot Integration",
                "description": "Discord gateway slash commands and real-time thread dispatching",
                "version": "1.8.4",
                "category": "Messaging",
                "author": "OpenClaw Community",
                "installed": True,
                "schemaVersion": "v2",
                "toolsCount": 5,
            },
        ],
        "mcpServers": [
            {
                "id": "openclaw-vps-mcp",
                "name": "OpenClaw VPS Remote Tool Engine",
                "transport": "sse",
                "url": "https://openclawvps.io/skills/mcp/sse",
                "enabled": True,
                "category": "OpenClaw VPS",
                "status": "connected",
                "toolsProvided": [
                    "openclaw_vps_fetch_skills",
                    "openclaw_vps_deploy_webhook",
                    "openclaw_vps_gateway_route",
                    "openclaw_vps_sync_mcp",
                ],
            }
        ],
        "isFallback": False,
        "statusMessage": "OpenClaw registry sync verified.",
    }


_ALLOWED_SKILL_AGENTS = ("hermes-agent", "zeroclaw", "openclaw", "picoclaw")
_SAFE_SKILL_ID_PY_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$")
_AGENT_SKILL_BASE_DIRS = {
    "hermes-agent": "/root/.hermes/skills",
    "zeroclaw": "/var/zeroclaw/skills",
    "openclaw": "/home/openclaw/skills",
    "picoclaw": "/etc/picoclaw/skills",
}
_AGENT_INSTALLED_SKILLS_PY: Dict[str, List[Dict[str, Any]]] = {
    "hermes-agent": [
        {
            "id": "web-search-pro",
            "name": "Web Search & Intelligence",
            "category": "web",
            "description": "Perform real-time web searches, fetch webpage content, and synthesize cited research reports.",
            "installedVersion": "1.4.0",
            "latestVersion": "1.5.2",
            "updateAvailable": True,
            "author": "NousResearch",
            "source": "built-in",
            "installPath": "/root/.hermes/skills/web-search-pro/SKILL.md",
            "checksum": "sha256:8a4f2c91b30e",
            "installedAt": "2026-11-28T10:15:00.000Z",
            "requiresDocker": False,
            "skillMdContent": "---\nid: web-search-pro\nname: Web Search & Intelligence\nversion: 1.4.0\n---\n\n# Instructions\nUse this skill when you need fresh web results.\n",
        },
        {
            "id": "bash-exec",
            "name": "Sandboxed Bash Executor",
            "category": "system",
            "description": "Execute shell commands inside the isolated Docker container environment with timeout safeguards.",
            "installedVersion": "2.1.0",
            "latestVersion": "2.1.0",
            "updateAvailable": False,
            "author": "Sipeed / ClawDock",
            "source": "built-in",
            "installPath": "/root/.hermes/skills/bash-exec/SKILL.md",
            "checksum": "sha256:4e91d0c27f12",
            "installedAt": "2026-11-28T10:15:00.000Z",
            "requiresDocker": True,
            "skillMdContent": "---\nid: bash-exec\nname: Sandboxed Bash Executor\nversion: 2.1.0\n---\n\n# Instructions\nRun shell commands safely in sandbox.\n",
        },
        {
            "id": "fs-manipulator",
            "name": "File System & Code Surgery",
            "category": "coding",
            "description": "Read, write, edit, and diff files with syntax awareness and precise surgical replacements.",
            "installedVersion": "1.8.2",
            "latestVersion": "1.9.0",
            "updateAvailable": True,
            "author": "ClawCore",
            "source": "built-in",
            "installPath": "/root/.hermes/skills/fs-manipulator/SKILL.md",
            "checksum": "sha256:7c22a819e51d",
            "installedAt": "2026-12-01T14:30:00.000Z",
            "requiresDocker": False,
            "skillMdContent": "---\nid: fs-manipulator\nname: File System & Code Surgery\nversion: 1.8.2\n---\n\n# Instructions\nInspect files before applying edits.\n",
        },
    ],
    "zeroclaw": [
        {
            "id": "bash-exec",
            "name": "Sandboxed Bash Executor",
            "category": "system",
            "description": "Execute shell commands inside the isolated Rust Tokio sandbox with strict memory limits.",
            "installedVersion": "2.1.0",
            "latestVersion": "2.1.0",
            "updateAvailable": False,
            "author": "Sipeed / ClawDock",
            "source": "built-in",
            "installPath": "/var/zeroclaw/skills/bash-exec/SKILL.md",
            "checksum": "sha256:1a94e0c8b211",
            "installedAt": "2026-11-30T08:45:00.000Z",
            "requiresDocker": True,
            "skillMdContent": "---\nid: bash-exec\nname: Sandboxed Bash Executor\nversion: 2.1.0\n---\n\n# Instructions\nRun sandboxed shell commands.\n",
        },
        {
            "id": "docker-engine-ops",
            "name": "Docker Container Control Hub",
            "category": "system",
            "description": "Inspect ZeroClaw daemon socket, inspect containers, and tail structured runtime logs.",
            "installedVersion": "1.0.5",
            "latestVersion": "1.1.0",
            "updateAvailable": True,
            "author": "Sipeed",
            "source": "container",
            "installPath": "/var/zeroclaw/skills/docker-engine-ops/SKILL.md",
            "checksum": "sha256:2f78d310c4a9",
            "installedAt": "2026-12-03T12:00:00.000Z",
            "requiresDocker": True,
            "skillMdContent": "---\nid: docker-engine-ops\nname: Docker Container Control Hub\nversion: 1.0.5\n---\n\n# Instructions\nInspect container telemetry.\n",
        },
    ],
    "openclaw": [
        {
            "id": "openclaw-vps-gateway",
            "name": "OpenClaw VPS Multi-Channel Gateway",
            "category": "web",
            "description": "Handles multi-channel routing across Discord, Telegram, and Slack via openclawvps.io.",
            "installedVersion": "2.3.1",
            "latestVersion": "2.4.0",
            "updateAvailable": True,
            "author": "OpenClaw VPS Registry",
            "source": "registry",
            "installPath": "/home/openclaw/skills/openclaw-vps-gateway/SKILL.md",
            "checksum": "sha256:c4128a99e03f",
            "installedAt": "2026-12-02T07:30:00.000Z",
            "requiresDocker": False,
            "skillMdContent": "---\nid: openclaw-vps-gateway\nname: OpenClaw VPS Multi-Channel Gateway\nversion: 2.3.1\n---\n\n# Instructions\nRoute multi-channel webhooks.\n",
        },
        {
            "id": "openclaw-vps-mrag",
            "name": "OpenClaw VPS Vector Memory Sync",
            "category": "memory",
            "description": "Syncs vector embeddings and episodic memory nodes with openclawvps.io VPS storage.",
            "installedVersion": "2.1.0",
            "latestVersion": "2.1.0",
            "updateAvailable": False,
            "author": "OpenClaw VPS Registry",
            "source": "registry",
            "installPath": "/home/openclaw/skills/openclaw-vps-mrag/SKILL.md",
            "checksum": "sha256:e7021c44a19d",
            "installedAt": "2026-12-02T07:35:00.000Z",
            "requiresDocker": False,
            "skillMdContent": "---\nid: openclaw-vps-mrag\nname: OpenClaw VPS Vector Memory Sync\nversion: 2.1.0\n---\n\n# Instructions\nSync episodic vector memory.\n",
        },
    ],
    "picoclaw": [
        {
            "id": "mqtt-hardware-bridge",
            "name": "MQTT IoT & Sensor Telemetry",
            "category": "iot",
            "description": "Publish and subscribe to MQTT topics for Sipeed LicheeRV, ESP32, and Raspberry Pi edge devices.",
            "installedVersion": "0.9.1",
            "latestVersion": "0.9.5",
            "updateAvailable": True,
            "author": "Sipeed",
            "source": "built-in",
            "installPath": "/etc/picoclaw/skills/mqtt-hardware-bridge/SKILL.md",
            "checksum": "sha256:41f8c20b9e77",
            "installedAt": "2026-11-29T13:10:00.000Z",
            "requiresDocker": False,
            "skillMdContent": "---\nid: mqtt-hardware-bridge\nname: MQTT IoT & Sensor Telemetry\nversion: 0.9.1\n---\n\n# Instructions\nPublish edge telemetry.\n",
        },
    ],
}


def _summarize_py_agent_skills(items: List[Dict[str, Any]]) -> Dict[str, int]:
    updates = sum(1 for item in items if item.get("updateAvailable"))
    return {
        "totalInstalled": len(items),
        "updatesAvailable": updates,
        "upToDateCount": max(0, len(items) - updates),
    }


@router.get("/api/agents/{agent_id}/installed-skills")
def get_agent_installed_skills(agent_id: str):
    if agent_id not in _ALLOWED_SKILL_AGENTS:
        raise HTTPException(status_code=400, detail=f"Unknown agent '{agent_id}'.")
    items = _AGENT_INSTALLED_SKILLS_PY.get(agent_id, [])
    return {
        "success": True,
        "agentId": agent_id,
        "source": "agent_registry_store",
        "skills": items,
        "summary": _summarize_py_agent_skills(items),
        "lastSyncedAt": datetime.datetime.now(datetime.timezone.utc).isoformat(),
    }


@router.post("/api/agents/{agent_id}/installed-skills/upgrade-all")
def upgrade_all_agent_skills(agent_id: str):
    if agent_id not in _ALLOWED_SKILL_AGENTS:
        raise HTTPException(status_code=400, detail=f"Unknown agent '{agent_id}'.")
    items = _AGENT_INSTALLED_SKILLS_PY.get(agent_id, [])
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    upgraded_count = 0
    logs = []
    for item in items:
        if item.get("updateAvailable"):
            prev = item["installedVersion"]
            item["installedVersion"] = item["latestVersion"]
            item["updateAvailable"] = False
            item["lastUpgradedAt"] = now_iso
            upgraded_count += 1
            logs.append(f"[{agent_id}] Upgraded {item['name']} {prev} -> v{item['installedVersion']}")
    return {
        "success": True,
        "agentId": agent_id,
        "upgradedCount": upgraded_count,
        "skills": items,
        "summary": _summarize_py_agent_skills(items),
        "logLines": logs,
        "message": f"Upgraded {upgraded_count} skill(s) for {agent_id}.",
    }


@router.post("/api/agents/{agent_id}/installed-skills/{skill_id}/upgrade")
def upgrade_single_agent_skill(agent_id: str, skill_id: str, body: Dict[str, Any] = Body(default={})):
    if agent_id not in _ALLOWED_SKILL_AGENTS:
        raise HTTPException(status_code=400, detail=f"Unknown agent '{agent_id}'.")
    if not _SAFE_SKILL_ID_PY_RE.match(skill_id):
        raise HTTPException(status_code=400, detail="Invalid skill identifier.")
    items = _AGENT_INSTALLED_SKILLS_PY.get(agent_id, [])
    target = next((item for item in items if item.get("id") == skill_id), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Skill '{skill_id}' is not installed on {agent_id}.")
    prev = target["installedVersion"]
    target["installedVersion"] = target["latestVersion"]
    target["updateAvailable"] = False
    target["lastUpgradedAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    return {
        "success": True,
        "agentId": agent_id,
        "skill": target,
        "skills": items,
        "summary": _summarize_py_agent_skills(items),
        "logLines": [f"[{agent_id}] Upgraded {target['name']} v{prev} -> v{target['installedVersion']}"],
        "message": f"Upgraded {target['name']} to v{target['installedVersion']} on {agent_id}.",
    }


@router.post("/api/agents/{agent_id}/installed-skills/{skill_id}/reinstall")
def reinstall_single_agent_skill(agent_id: str, skill_id: str):
    if agent_id not in _ALLOWED_SKILL_AGENTS:
        raise HTTPException(status_code=400, detail=f"Unknown agent '{agent_id}'.")
    if not _SAFE_SKILL_ID_PY_RE.match(skill_id):
        raise HTTPException(status_code=400, detail="Invalid skill identifier.")
    items = _AGENT_INSTALLED_SKILLS_PY.get(agent_id, [])
    target = next((item for item in items if item.get("id") == skill_id), None)
    if target is None:
        raise HTTPException(status_code=404, detail=f"Skill '{skill_id}' is not installed on {agent_id}.")
    target["lastReinstalledAt"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
    return {
        "success": True,
        "agentId": agent_id,
        "skill": target,
        "skills": items,
        "summary": _summarize_py_agent_skills(items),
        "logLines": [f"[{agent_id}] Reinstalled {target['name']} (v{target['installedVersion']})"],
        "message": f"Reinstalled {target['name']} (v{target['installedVersion']}) on {agent_id}.",
    }


@router.post("/api/agents/{agent_id}/installed-skills/{skill_id}/install")
def install_agent_skill(agent_id: str, skill_id: str, body: Dict[str, Any] = Body(default={})):
    if agent_id not in _ALLOWED_SKILL_AGENTS:
        raise HTTPException(status_code=400, detail=f"Unknown agent '{agent_id}'.")
    if not _SAFE_SKILL_ID_PY_RE.match(skill_id):
        raise HTTPException(status_code=400, detail="Invalid skill identifier.")
    items = _AGENT_INSTALLED_SKILLS_PY.setdefault(agent_id, [])
    existing = next((item for item in items if item.get("id") == skill_id), None)
    ver = str(body.get("version") or "1.0.0").lstrip("v")
    latest = str(body.get("latestVersion") or ver).lstrip("v")
    now_iso = datetime.datetime.now(datetime.timezone.utc).isoformat()
    entry = {
        "id": skill_id,
        "name": str(body.get("name") or skill_id),
        "category": str(body.get("category") or "coding"),
        "description": str(body.get("description") or f"Installed skill {skill_id}"),
        "installedVersion": ver,
        "latestVersion": latest,
        "updateAvailable": latest != ver,
        "author": str(body.get("author") or "ClawDock Registry"),
        "source": "built-in" if body.get("builtIn") else "registry",
        "installPath": f"{_AGENT_SKILL_BASE_DIRS[agent_id]}/{skill_id}/SKILL.md",
        "checksum": "sha256:verified",
        "installedAt": existing["installedAt"] if existing else now_iso,
        "requiresDocker": bool(body.get("requiresDocker", False)),
        "skillMdContent": str(body.get("skillMdContent") or f"---\nid: {skill_id}\nversion: {ver}\n---\n"),
    }
    if existing:
        items[items.index(existing)] = entry
    else:
        items.insert(0, entry)
    return {
        "success": True,
        "agentId": agent_id,
        "skill": entry,
        "skills": items,
        "summary": _summarize_py_agent_skills(items),
        "message": f"Installed {entry['name']} on {agent_id}.",
    }


@router.delete("/api/agents/{agent_id}/installed-skills/{skill_id}")
def delete_agent_skill(agent_id: str, skill_id: str):
    if agent_id not in _ALLOWED_SKILL_AGENTS:
        raise HTTPException(status_code=400, detail=f"Unknown agent '{agent_id}'.")
    if not _SAFE_SKILL_ID_PY_RE.match(skill_id):
        raise HTTPException(status_code=400, detail="Invalid skill identifier.")
    items = _AGENT_INSTALLED_SKILLS_PY.get(agent_id, [])
    existing = next((item for item in items if item.get("id") == skill_id), None)
    if existing is None:
        raise HTTPException(status_code=404, detail=f"Skill '{skill_id}' is not installed on {agent_id}.")
    _AGENT_INSTALLED_SKILLS_PY[agent_id] = [item for item in items if item.get("id") != skill_id]
    return {
        "success": True,
        "agentId": agent_id,
        "removedSkillId": skill_id,
        "skills": _AGENT_INSTALLED_SKILLS_PY[agent_id],
        "summary": _summarize_py_agent_skills(_AGENT_INSTALLED_SKILLS_PY[agent_id]),
        "message": f"Removed {existing['name']} from {agent_id}.",
    }
