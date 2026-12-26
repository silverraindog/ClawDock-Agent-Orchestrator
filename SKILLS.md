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

## 2. Baked-in MCP & Dual-Process Agent Runtimes

To eliminate sidecar synchronization issues, `everos-mcp` and `uv` are baked directly into dedicated custom Dockerfiles and entrypoints located under `/docker/`:
- **Hermes**: `/docker/Dockerfile.hermes` (s6-overlay init script at `/etc/cont-init.d/99-everos-mcp.sh` and `/docker/hermes-entrypoint.sh`)
- **ZeroClaw**: `/docker/Dockerfile.zeroclaw` (`/docker/zeroclaw-entrypoint.sh` executing `zeroclaw daemon`)
- **OpenClaw**: `/docker/Dockerfile.openclaw` (`/docker/openclaw-entrypoint.sh` executing `openclaw gateway`)
- **PicoClaw**: `/docker/Dockerfile.picoclaw` (`/docker/picoclaw-entrypoint.sh` executing `/entrypoint.sh` or `picoclaw-launcher`)

### Dual-Process Orchestration Architecture:
1. **Background MCP Server**: Each container automatically launches `everos-mcp` in the background listening on `0.0.0.0:8765` (`http://127.0.0.1:8765/mcp`), bridged to `EVEROS_BASE_URL=http://everos:8888`.
2. **Foreground Bot Execution**: After spawning the MCP process (with idempotency guards to prevent duplicate instances), the container immediately execs the agent daemon/gateway as PID 1 (or under s6 supervision for Hermes).
3. **Internal & Cross-Container Networking**:
   - The agent inside each container accesses EverOS tools directly via `http://127.0.0.1:8765/mcp`.
   - Other stack services on `claw-network` can probe or interact with the agent's MCP bridge over container DNS.

---

## 3. Backend Architecture & Security

- **Orchestrator Backend**: Express server (`server.ts` & `/server/`) mounted with Vite middleware in development and built to `dist/server.cjs` for production.
- **API Version Endpoint**: `/api/app/version` queries git tags, commit hash, build timestamp, and `package.json` version to surface the active application version badge in the UI header.
- **Security Guards**: Trusted CIDR allowlists (`CLAWDOCK_*_CLIENT_CIDRS`), role-based access control (RBAC), and socket security proxies (`docker-socket-proxy` + `socat`).

---

## 4. CI/CD Automated Release & Versioning

- **Workflow**: `/.github/workflows/ci.yml` runs continuous testing and builds orchestrator, EverOS, and all 4 agent container images.
- **Tag Synchronization**: The automated release script bumps `package.json`, updates image tags across `docker-compose.yml`, commits changes, pushes versioned `vX.Y.Z` tags, and publishes GHCR images.
