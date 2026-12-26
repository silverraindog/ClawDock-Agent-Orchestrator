# ClawDock Agent Orchestrator

A unified Docker orchestration and configuration studio for **Hermes-Agent**, **ZeroClaw**, **OpenClaw**, and **PicoClaw**. Designed with the edge-tech aesthetics inspired by Sipeed PicoClaw WebUI.

---

## Supported AI Agent Runtimes

| Agent | Framework / Language | Default Port | Docker Image | Description |
|---|---|---|---|---|
| **Hermes Agent** | Nous Research / Python 3.11 | `8080` | `ghcr.io/nousresearch/hermes-agent:latest` | Autonomous coding and multi-step reasoning agent with episodic memory |
| **ZeroClaw** | ZeroClaw Engine / Rust | `8081` | `zeroclaw/zeroclaw:latest` | Sub-15MB RAM footprint agent for edge devices, VPS & embedded hardware |
| **OpenClaw** | OpenClaw / Node.js | `18791` | `openclaw/openclaw:latest` | Multi-channel gateway connecting 16+ chat platforms (Telegram, Discord, Slack) |
| **PicoClaw** | Sipeed Edge / Go | `8083` | `sipeed/picoclaw:latest` | Ultra-lightweight assistant for RISC-V LicheeRV and Raspberry Pi boards |

---

## Features

1. **Docker Agent Detection & Installation**
   - Automatically queries `/var/run/docker.sock` to detect installed or running agent containers.
   - One-click Pull, Run, Stop, Restart, and Log Inspection.
2. **Full Configuration Schema with Dropdown Menus**
   - **Model & Reasoning**: Dropdown selectors for LLM Provider (OpenAI, Anthropic Claude, Gemini, DeepSeek, Groq, Mistral, Ollama, OpenRouter), Model name, Reasoning Effort (None, Low, Medium, High, Extended), Temperature slider, Context Window size (4k to 2M), and Max Output Tokens.
   - **Multi-Channel Gateway**: Telegram (Polling/Webhook), Discord, Slack (Socket Mode), WhatsApp, Matrix, and REST Webhook.
   - **System Prompt & Persona**: Presets for Software Engineer, Autonomous Researcher, DevOps Specialist, and Edge Assistant.
   - **Security Sandbox**: Docker Container Isolated, Host Restricted, or Read-Only Safe Mode.
   - **Storage & Memory**: SQLite, Chroma Vector DB, Redis, or Markdown files.
   - **Raw Schema Editor**: Live bidirectional JSON schema editing and validation.
3. **Skills Hub (`SKILL.md` Specification)**
   - Search, install, and uninstall capabilities compliant with Hermes-Agent, OpenClaw, and PicoClaw.
   - Custom `SKILL.md` authoring tool.
4. **Model Context Protocol (MCP) Server Registry**
   - Connect official MCP servers (Filesystem, GitHub, Brave Search, PostgreSQL, SQLite, Docker, Puppeteer, Fetch).
   - Custom MCP server registration with `stdio`, `sse`, and `http` transports.
   - Live HTTP/SSE connectivity probes via `POST /api/mcp/probe` (with `/mcp` ↔ `/sse` fallback).
5. **Interactive Agent Console**
   - Live prompt execution with step-by-step chain-of-thought traces and tool execution logs.
6. **Application Version Badge & Technical Architecture (`SKILLS.md`)**
   - Dynamic application version tag displayed in the top navbar (synced from `/api/app/version`, package.json, and git release tags).
   - Dedicated technical architecture guide (`SKILLS.md`) for incoming agents and developers.

---

## Running with Docker Compose

Ensure both `docker-compose.yml` and `Dockerfile` are located in the target directory (e.g. `/opt/bots/bot-admin-ui`):

```bash
# In /opt/bots/bot-admin-ui
docker compose up -d --build clawdock-orchestrator
```

Access the web interface at **http://localhost:3000**.

OpenClaw's default gateway port is `8082` inside the container, published as
host port `18791`. If you change `gateway.port`, update both the OpenClaw port
mapping and health check in `docker-compose.yml` to match.

Pull requests run tests and a non-publishing Docker build. Pushes to the main
release branch publish versioned ClawDock and EverOS GHCR images, tag the
release commit, and open or update a pull request for the package version and
both Compose image tags. After
publication, the workflow approves and admin-merges that pull request. Its
merge does not publish another image. The `latest` image tag is promoted after
the Git tag is pushed.
The workflow uses `GITHUB_TOKEN` to push tags and branches and create pull
requests; allow these operations and enable **Allow GitHub Actions to create
and approve pull requests** in repository settings. Configure the `GH_PAT`
secret with contents and pull-request write permissions for a repository
administrator who can approve the bot-authored PR and bypass the applicable
branch rules. GitHub does not
allow a PR author to approve their own PR. Existing PRs created using that
account must be closed and recreated by the bot before they can be approved.
The workflow fails if approval or admin merge is rejected. This automated
approval is not a human review, and admin merge can bypass required checks and
reviews. Events created by `GITHUB_TOKEN` may not trigger the usual workflows,
and pull-request events that do run can require approval.

In OpenClaw's **Native** configuration tab, **OpenClaw doctor** stops the
gateway and backs up the shared OpenClaw home to an owner-only archive in
`CONFIG_STORE_DIR/openclaw-doctor-backups`. Stop other writers first. External
mounts and symbolic-link targets are not backed up. It runs a read-only
`openclaw doctor --json` in a temporary container using the same image and
mounts, with networking disabled. Review the output and approve before running
`openclaw doctor --fix --non-interactive` in another temporary container.
The read-only report does not preview every change the fix may make.
Failed commands are tried once more. On failure the gateway remains stopped;
on success or cancellation it is started only if it was running before.
Doctor may modify live configuration and state. Output and backups can contain
secrets. If ClawDock restarts during review, the review is lost and the gateway
remains stopped; inspect the backup before starting it. This workflow requires
the Python backend and an explicitly configured shared OpenClaw home for state
and configuration.

### OpenClaw configuration repair

The Native editor offers suggestions and advisory checks from the supplied
OpenClaw schema. Schema versions can differ from the installed agent; the
container's preview validation remains authoritative.

In the Native configuration tab, use **OpenClaw repair preview** to load
`openclaw.json` or a backup. It moves `agents.defaults.tools` to root `tools`
and migrates supported legacy channel fields when their values do not conflict.
Discord guild IDs become an explicit guild allowlist; review its channel access
before applying. Conflicting values, unrecognized IDs, and unsupported
nonempty WhatsApp session or Matrix room settings require manual review in the
editor. The ClawDock OpenClaw editor rejects these legacy native fields and
directs you to the repair preview rather than silently discarding them. The
preview validates the candidate
with the container's image in a network-isolated, read-only container, even
when the gateway is stopped. Docker's filesystem safety check can take several
minutes on large or busy containers; a timeout aborts the preview. It requires
the shared home mount and an explicit
`OPENCLAW_CONFIG_PATH=/home/openclaw/openclaw.json` in the gateway container.
It refuses an externally mounted or modified application.

Review the diff, then explicitly confirm to apply it. ClawDock checks for
changes since preview, creates an owner-only backup, and does not restart
OpenClaw. Stop other configuration writers during apply. Previews and backups
can contain secrets; use a trusted connection. After an unclean shutdown,
check for leftover `.clawdock-openclaw-repair-*` directories. Validation does
not fix database migrations, the restart-loop breaker, or provider credentials.

### ZeroClaw configuration repair

The Native TOML editor offers schema-based suggestions and an optional
**Check schema** action. These checks are advisory; preview validation uses
the installed ZeroClaw version.

In ZeroClaw's Native configuration tab, use **ZeroClaw repair preview** to
load the live `config.toml` or a backup from its home directory. Edit the
selected file if necessary, then preview the migration and review the full
diff before confirming. The preview runs the matching executable in a
network-isolated container and validates the migrated file a second time.
The running ZeroClaw container, shared home mount and Docker control channel
must be available.

An unversioned file can be diagnosed, but cannot be applied until its original
`schema_version` has been established and added. Do not guess the version: a
newer file read as V1 may have providers and channels reshaped. Stop other
configuration writers during apply; ClawDock checks for changes since the
preview, but cannot lock external editors. Applying creates an owner-only
backup and does not restart ZeroClaw. Configuration files, previews and
backups can contain secrets; use the interface only on a trusted connection.
The ZeroClaw Configuration tab also supports direct saves for existing
model profiles and supported linked channel fields when exactly one agent and an
unambiguous set of linked channels exist. It preserves other native settings
and comments, validates both the live file and the edited file with the
running executable, rejects migrations, and creates a private backup.
Changes requiring migration or involving ambiguous targets must use repair
preview. Credentials and unsupported settings are edited in Native repair
preview. **Save File** does not restart; **Save & Apply to Agent** restarts.
Stop other configuration writers during saves. The repair API is provided by
the Python backend.
Preview uses a private temporary directory in the shared ZeroClaw home; after
an unclean shutdown, check for leftover `.clawdock-repair-*` directories
before removing them. Validation checks the configuration schema, not whether
credentials or external services work.

### Hermes configuration

The Hermes Settings tab reads the schema from the running, installed Hermes
container and saves changes through its configuration API. Select a category
or search for settings. Provider/backend-specific fields are filtered based on
their names; use **Show all options** if an option is hidden incorrectly.
Memory provider forms are supplied by installed plugins. If a plugin cannot
load or exposes no schema, its fields cannot be edited here; install or repair
that plugin in Hermes. General credential settings and values containing
credential fields are not displayed: manage those in Hermes. Provider secret
fields are write-only. Saving a provider can partially succeed before Hermes
reports an error; reload before retrying.

Access is disabled by default. Set `CLAWDOCK_HERMES_CLIENT_CIDRS` in the
Compose environment to trusted client networks (for example
`192.168.1.0/24`), then deploy an updated ClawDock image and recreate the
service. This is a network allowlist, not authentication: use a trusted
network and HTTPS. ClawDock checks its direct peer, so configure proxy trust
carefully when using a reverse proxy. The
bridge requires the configured shared writable Hermes home and a running
compatible Hermes container. Stop other configuration writers during saves;
revision checks do not lock external writers or track every secret store.
Changes may require a Hermes restart. Existing generic and native editors can
replace configuration rather than merge it; use Hermes Settings to preserve
unrelated settings.

The Docker socket relay must allow time for Hermes configuration commands to
finish after their input closes. After updating its Compose configuration,
recreate `clawdock-socket-relay` to apply the change.

### Environment Files Editor

The Environment tab lets you edit `.env` files directly in the browser:

- **Supported files:** `.env.hermes`, `.env.openclaw`, `.env.picoclaw`,
  `.env.zeroclaw`, and `compose/.env.<short>` (where `<short>` is the
  compose project name).
- **Secret masking:** Keys matching `TOKEN|SECRET|PASSWORD|API_KEY|PRIVATE|
  CREDENTIAL|AUTH|KEY` are masked as `********`. Click "Show secrets" to
  reveal them.
- **Edit & enable:** Click Edit on any variable line. Enter a value or leave
  empty to unset. Click Enable to uncomment a commented line.
- **Delete & add:** Use the trash icon to remove a variable, or the plus icon
  to add a new one.
- **Save:** Writes only changed values (and enables/disables commented lines).
  The file's inode and permissions are preserved; new files are created with
  mode `0600` for security. Changes require a container restart to take effect.
- **Recreate agent:** Click "Recreate Agent" to restart the affected service
  so environment changes are applied. This requires `CLAWDOCK_ENABLE_COMPOSE_UPDATES=true`.

Access is controlled by `CLAWDOCK_HERMES_CLIENT_CIDRS`. Set it in the Compose
environment to a trusted network (for example `192.168.1.0/24`), then deploy
an updated image and recreate the orchestrator service.

### PicoClaw configuration

The PicoClaw Configuration tab uses the launcher's password authentication and
native configuration API. It displays native configuration sections and sends
only changed fields as a merge patch, which the launcher validates. Model
additions, default selection and deletion use the launcher's model API.
Existing models must be edited in the launcher. Gateway controls operate on
the launcher-managed gateway, not the Docker container. The old generic save
endpoint remains disabled. Stop other configuration writers while saving;
merge patches treat JSON null as removal.
The section editor suggests fields from the supplied PicoClaw example and
selected upstream configuration definitions, including `heartbeat`. The
example is not a complete schema and its values are not applied as defaults.
Schema guidance is advisory and may not match the installed launcher version.
The native editors also offer a plain-text fallback if the editor cannot load.

Access is disabled until `CLAWDOCK_PICOCLAW_CLIENT_CIDRS` is set on the
ClawDock service to a comma-separated list of trusted client networks, for
example `192.168.1.0/24`. The launcher address defaults to
`http://picoclaw-launcher:18800`; override it with
`CLAWDOCK_PICOCLAW_LAUNCHER_URL` if necessary. Only configure this for trusted
networks, and use HTTPS to protect the launcher password in transit. The
launcher sees ClawDock as its network peer, so configure its trusted proxy
CIDRs and allowlist appropriately; otherwise its client IP restrictions may
not reflect the actual user. ClawDock checks the direct peer address, not
untrusted forwarding headers; if it is behind another proxy, configure Uvicorn
to trust only that proxy. Restart the ClawDock service after changing settings.

This integration does not yet include chat, OAuth login flows, skill
installation, or channel QR binding. Use the launcher for those operations.

### EverOS, `everos.toml`, and `everos-mcp`

ClawDock connects all four agents to a shared EverOS memory daemon and HTTP/SSE MCP bridge on `claw-network`:

- **Core daemon (`everos`):** Serves the EverOS v2 API at `http://everos:8888/api/v2/*` (health check at `http://everos:8888/health`).
- **MCP bridge (`everos-mcp`):** Baked directly into all 4 agent container images (`Dockerfile.hermes`, `Dockerfile.zeroclaw`, `Dockerfile.openclaw`, `Dockerfile.picoclaw`) and runs concurrently in the background alongside each bot process on port `8765` with:
  - `EVEROS_BASE_URL=http://everos:8888`
  - `EVEROS_MCP_TRANSPORT=http`
  - `EVEROS_MCP_HOST=0.0.0.0`
  - `EVEROS_MCP_PORT=8765`
- **Agent wiring:** Each agent container connects to its co-located MCP bridge via `EVEROS_MCP_URL=http://127.0.0.1:8765/mcp`, while `clawdock-orchestrator` reaches EverOS at `http://everos:8888/mcp` or any agent's exposed MCP port over `claw-network`. When an agent container starts, its entrypoint wrapper launches `everos-mcp` before executing the bot daemon/gateway.
- **`everos.toml` mount point:** Mounted on `everos` at `/opt/bots/home/everos/everos.toml:/data/everos/everos.toml` with `EVEROS_CONFIG_PATH=/data/everos/everos.toml` (and `EVEROS_CONFIG_PATH=/opt/bots/home/everos/everos.toml` on `clawdock-orchestrator` through its `/opt/bots/home` mount). Before the first `docker compose up`, create the file on the host so Docker does not create a directory instead:

  ```bash
  mkdir -p /opt/bots/home/everos && touch /opt/bots/home/everos/everos.toml
  ```

- **Orchestrator UI:** Open **EverOS → Runtime Settings & Docker** for the **EverOS Configuration File (`everos.toml`)** section. It provides starter presets (`Local Keyword-Only`, `OpenRouter + DeepInfra`, `Ollama Local`), structured editors for `[server]`, `[llm]`, `[embedding]`, `[rerank]`, and `[multimodal]`, a raw TOML view, copy/download actions, and in-place saves that preserve the bind-mount inode (restart `everos` after saving to apply changes). Saved API keys are redacted as `<REDACTED>` on read/preview, and blank key fields keep the existing key on disk unless explicitly cleared.
- **Health & gateway logs:** Open **EverOS → Gateway Health & Logs** for live latency probes and real-time request/response payload logs.

Key EverOS & MCP API endpoints (implemented in both Express and FastAPI):

| Method & Path | Purpose |
|---|---|
| `GET /api/everos/toml-config` | Reads `everos.toml` (path confined to `EVEROS_CONFIG_PATH` / `EVEROS_TOML_PATH` or `<dataDir>/everos.toml`) with secrets redacted |
| `POST /api/everos/toml-config` | Validates and writes structured (`mode: "structured"`) or raw (`mode: "raw"`) TOML, preserving blank/redacted secrets |
| `POST /api/everos/verify-endpoints` | Probes EverOS endpoints under `http://everos:8888` and reports status and latency |
| `GET /api/everos/gateway-logs` | Lists recent EverOS gateway request/response events (SSE stream at `/api/everos/gateway-logs/stream`; clear with `DELETE`) |
| `POST /api/mcp/probe` | Probes HTTP/SSE MCP endpoints (JSON-RPC `initialize` for `/mcp`, stream check for `/sse`, with `/mcp` ↔ `/sse` fallback) |
| `POST /api/mcp/install-to-agent` | Adds or updates an MCP server entry on an agent (`mcpServerConfig` or legacy `server`), deduplicating by `id`/`name` |

### Agent & Contributor Conventions

For AI agents and contributors modifying this repository:

- **Express ↔ FastAPI parity:** Every non-wildcard API route registered in `server/routes*.ts` must have an identical route in `python_backend/routes_*.py`. Verified by `src/__tests__/backendParity.test.ts`.
- **Strict TypeScript hygiene:** Files in `src/hooks/` and `src/utils/api/` must not contain loose `any` types (e.g., use `catch (err: unknown)` and narrow with `instanceof Error`). Verified by `src/__tests__/execDryRunAndRefactor.test.tsx`.
- **Secrets & config safety:** Do not commit hardcoded API keys (`src/__tests__/noHardcodedSecrets.test.ts`). Keep server-side file writes confined to configured roots and mask secrets in API responses.
- **Relevant files (EverOS / MCP):**
  - Express backend: `server/everosToml.ts`, `server/routesEverOS.ts`, `server/routesMcp.ts`, `server/defaultNativeFiles.ts`
  - FastAPI backend: `python_backend/everos_toml.py`, `python_backend/routes_everos.py`, `python_backend/routes_mcp.py`
  - Frontend: `src/components/everos/EverOSTomlConfigCard.tsx`, `src/components/everos/EverOSSettingsView.tsx`, `src/components/MCPTab.tsx`, `src/components/mcp/MCPServerModals.tsx`, `src/hooks/usePresetsAndCatalog.ts`
- **Verification commands:**

  ```bash
  npm run lint
  npm run build
  npx vitest run
  python -m pytest -q python_backend
  ```

### Migrating the athena bot containers

The `bots` profile is opt-in. The service definitions are tailored to athena's
existing paths and require Docker Compose 2.30 or later for raw environment
files. They do not automatically migrate existing containers. The existing
host Compose file has local changes; review and merge those changes rather than
overwriting it. Back up the Compose files and bot data before proceeding.

1. Copy the private, git-ignored `.env.hermes`, `.env.zeroclaw`,
   `.env.openclaw` and `.env.picoclaw` files to the orchestrator directory on
   athena over a secure connection. Keep their permissions restrictive. The
   OpenClaw and ZeroClaw MCP files remain at `/opt/bots/openclaw/.env-mcp`
   and `/opt/bots/zeroclaw/.env-mcp`; they are mounted at runtime rather than
   baked into images.
2. With the old PicoClaw launcher stopped, manually copy its live data from
   `/opt/picaclaw/data` to `/home/picoclaw`, preserving ownership, permissions,
   and contents. Do not remove the original until the new launcher is verified.
3. Ensure the prepared Compose file and `docker/` Dockerfiles are in
   `/opt/bots/ClawDock-Agent-Orchestrator`. Set `CLAWDOCK_HOST_DIR` if using a
   different absolute host path, and `COMPOSE_PROJECT_NAME` if the project is
   not `clawdock-agent-orchestrator`. The project directory must be mounted at
   the same absolute path in the orchestrator container for Docker Compose.
   The socket and project mount grant the orchestrator powerful access to the
   host and sensitive configuration: only expose it to trusted users.
4. Run `docker compose --profile bots config --quiet` on the host. Build the
   custom images with `docker compose --profile bots build zeroclaw openclaw`.
   Before starting each replacement, stop and remove only its old container
   using its original Compose project. The old Hermes, ZeroClaw, and OpenClaw
   projects are `hermes`, `zeroclaw`, and `openclaw` respectively. The old
   PicoClaw launcher is in project `picaclaw`; its original Compose file is
   unavailable, so inspect it before removing that container. Do not remove
   volumes or the shared `claw-network`.
5. Start only the services you intend to run, for example
   `docker compose up -d hermes zeroclaw picoclaw-launcher`. OpenClaw was
   stopped/unhealthy in the inspected deployment; do not start it until its
   configuration has been reviewed. Verify each container, its mounts and
   logs before retiring the old setup. Service recreation interrupts agents.

The update workflow requires the official image reference and refuses a
service with a custom build; review any local Compose customizations first.

Hermes must start as root so its image can initialize s6 and remap its runtime
user. Do not set Docker Compose `user` for Hermes. Set `HERMES_UID` and
`HERMES_GID` in the Compose project environment to the host data owner's
numeric IDs; the supplied Compose file defaults both to `1000`. The image may
adjust ownership of its state directories during startup. After changing an
existing deployment, recreate the Hermes service (a restart alone keeps the
old container settings):

```bash
docker compose up -d --no-deps --force-recreate hermes
```

Once migration is verified and access to the orchestrator is restricted to
trusted users, export `CLAWDOCK_ENABLE_COMPOSE_UPDATES=true` on the host (or
add it to the private Compose `.env` file), then run
`docker compose up -d clawdock-orchestrator`. The update API can interrupt
agents, so it is disabled by default.

The Updates page targets the selected agent. It can update a migrated, running
Hermes or a migrated OpenClaw service using the official `latest` image, with
no custom build. OpenClaw is started if it was stopped; back up its data
before updating because the new version may migrate state. A pending OpenClaw
doctor review must be completed or cancelled first. Updates verify Compose
ownership and the running container image but do not check application health
or automatically roll back. Registry scans, other component updates, and
bulk updates are not implemented.

### Troubleshooting: `failed to read dockerfile: open Dockerfile: no such file or directory`
If you encounter this error, `docker-compose.yml` is attempting to build the `clawdock-orchestrator` service using `context: .` and `dockerfile: Dockerfile`, but the `Dockerfile` is missing from your working directory.

To fix:
1. Ensure `Dockerfile` is copied/saved in `/opt/bots/bot-admin-ui/Dockerfile`.
2. Or download the complete tarball from the web UI:
   ```bash
   curl -fsSL "http://<your-host>:3000/api/export/archive.tar.gz" | tar -xz
   ```
3. Re-run:
   ```bash
   docker compose build && docker compose up -d
   ```
