# ClawDock & EverOS MCP Agent Technical Architecture (`SKILLS.md`)

This document outlines the technical architecture, operational patterns, and design specifications for ClawDock Agent Orchestrator, EverOS daemon, baked-in Model Context Protocol (MCP) servers, custom agent runtimes, and automated CI/CD release pipelines.

---

## 1. System Overview & Core Components

ClawDock provides a unified control plane and configuration studio for multi-agent autonomous deployments across:
- **Hermes-Agent** (`clawdock-hermes`)
- **ZeroClaw** (`clawdock-zeroclaw`)
- **OpenClaw** (`clawdock-openclaw`)
- **PicoClaw** (`clawdock-picoclaw`)
- **EverOS** (`everos` daemon & reasoning hub)

---

## 2. Baked-in MCP & Agent Dockerfiles

To eliminate sidecar synchronization issues, `everos-mcp` and `uv` are baked directly into dedicated custom Dockerfiles located under `/docker/`:
- **Hermes**: `/docker/Dockerfile.hermes`
- **ZeroClaw**: `/docker/Dockerfile.zeroclaw`
- **OpenClaw**: `/docker/Dockerfile.openclaw`
- **PicoClaw**: `/docker/Dockerfile.picoclaw`

Each container initializes its local Python/uv environment and connects directly to the EverOS MCP bridge (`http://everos:8888/mcp`).

---

## 3. Backend Architecture & Security

- **Orchestrator Backend**: Express server (`server.ts` & `/server/`) mounted with Vite middleware in development and built to `dist/server.cjs` for production.
- **API Version Endpoint**: `/api/app/version` queries git tags, commit hash, build timestamp, and `package.json` version to surface the active application version badge in the UI header.
- **Security Guards**: Trusted CIDR allowlists (`CLAWDOCK_*_CLIENT_CIDRS`), role-based access control (RBAC), and socket security proxies (`docker-socket-proxy` + `socat`).

---

## 4. CI/CD Automated Release & Versioning

- **Workflow**: `/.github/workflows/ci.yml` runs continuous testing and builds orchestrator, EverOS, and all 4 agent container images.
- **Tag Synchronization**: The automated release script bumps `package.json`, updates image tags across `docker-compose.yml`, commits changes, pushes versioned `vX.Y.Z` tags, and publishes GHCR images.
