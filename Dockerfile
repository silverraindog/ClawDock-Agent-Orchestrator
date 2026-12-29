# =============================================================================
# ClawDock Agent Orchestrator - Production Multi-Stage Dockerfile
# Stage 1: Build the Modern Sleek React Web UI (Vite + Tailwind CSS)
# Stage 2: Python 3.11 Runtime with Docker Engine CLI & Socket Bridge
# =============================================================================

# ------------------------------------------------------------------------------
# Stage 1: Frontend Builder
# ------------------------------------------------------------------------------
FROM node:24-bookworm-slim AS frontend-builder

WORKDIR /app

# Install build tools and python3 for optional native modules (Rollup linux-x64-gnu, etc.)
RUN apt-get update && apt-get install -y --no-install-recommends \
    python3 \
    make \
    g++ \
    && rm -rf /var/lib/apt/lists/*

# Copy package manifests first for clean dependency layer caching
COPY package.json package-lock.json* ./

# Install frontend build dependencies reproducibly and clear npm cache
RUN set -eu; \
    if [ -f package-lock.json ]; then \
        if npm ci --include=optional --legacy-peer-deps >/tmp/npm-ci.log 2>&1; then \
            cat /tmp/npm-ci.log; \
        elif grep -qE 'code EUSAGE|must be in sync|are in sync|from lock file' /tmp/npm-ci.log; then \
            cat /tmp/npm-ci.log >&2; \
            echo "WARNING: package-lock.json is out of sync with npm $(npm -v); falling back to npm install"; \
            npm install --include=optional --legacy-peer-deps; \
        else \
            cat /tmp/npm-ci.log >&2; \
            exit 1; \
        fi; \
        rm -f /tmp/npm-ci.log; \
    else \
        npm install --include=optional --legacy-peer-deps; \
    fi; \
    npm cache clean --force

# Copy frontend source and schema assets required by Vite build
COPY tsconfig.json vite.config.ts index.html ./
COPY hermes-schema.json picoclaw-schema.json openclaw-schema.json zeroclaw-schema.json ./
COPY src/ ./src/
COPY public/ ./public/

# Declare the build argument passed from GitHub Actions and expose it to Vite
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

# Compile production SPA into /app/dist
RUN npx vite build

# ------------------------------------------------------------------------------
# Stage 2: Python Backend & Docker Orchestration Runtime
# ------------------------------------------------------------------------------
FROM python:3.11-slim AS runtime

LABEL maintainer="ClawDock Maintainers <support@clawdock.io>"
LABEL description="Python Web Orchestrator for Hermes-Agent, ZeroClaw, OpenClaw & PicoClaw in Docker"
LABEL version="0.27.0"
LABEL org.opencontainers.image.source="https://github.com/silverraindog/ClawDock-Agent-Orchestrator"

ARG APP_VERSION=dev

WORKDIR /app

# Install runtime utilities and official Docker CLI + Compose plugin in minimal layers
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    gnupg \
    git \
    procps \
    sqlite3 \
    libsqlite3-0 \
    && install -m 0755 -d /etc/apt/keyrings \
    && curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg \
    && chmod a+r /etc/apt/keyrings/docker.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/debian \
$(. /etc/os-release && echo "$VERSION_CODENAME") stable" > /etc/apt/sources.list.d/docker.list \
    && apt-get update && apt-get install -y --no-install-recommends \
    docker-ce-cli \
    docker-compose-plugin \
    && rm -rf /var/lib/apt/lists/*

# Install Python requirements from standard PyPI
COPY python_backend/requirements.txt ./
RUN pip install --no-cache-dir --break-system-packages -r requirements.txt

# Copy package manifest as fallback version metadata when APP_VERSION is not provided
COPY package.json ./

# Copy Python backend files
COPY python_backend/ ./

# Copy built frontend assets from Stage 1 into /app/dist for FastAPI static serving
COPY --from=frontend-builder /app/dist /app/dist

# Set up runtime configuration and data directories
ENV PORT=3000 \
    APP_VERSION=$APP_VERSION \
    PYTHONUNBUFFERED=1 \
    CONFIG_STORE_DIR=/data/configs \
    DOCKER_SOCKET_PATH=/tmp/clawdock.sock \
    DOCKER_HOST=unix:///tmp/clawdock.sock

# Create persistent and agent mount points owned by runtime UID/GID 1000:1000
RUN mkdir -p \
        /var/run/clawdock \
        /data/configs \
        /data/sqlite \
        /data/clawdock \
        /data/everos/memories \
        /workspace \
        /home/hermes-agent \
        /home/zeroclaw \
        /home/openclaw \
        /home/picoclaw \
        /opt/bots/home/everos/data \
    && chown -R 1000:1000 \
        /var/run/clawdock \
        /data \
        /workspace \
        /home/hermes-agent \
        /home/zeroclaw \
        /home/openclaw \
        /home/picoclaw \
        /opt/bots \
    && chmod 0775 /var/run/clawdock /data /data/configs /data/sqlite /data/clawdock /data/everos /data/everos/memories /workspace

# Declare volumes for scoped control socket communication and persistent storage
VOLUME ["/var/run/clawdock", "/data/configs", "/data/sqlite", "/data/clawdock", "/data/everos", "/workspace"]

# Healthcheck to verify the web service is responsive
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -f http://127.0.0.1:3000/api/health || exit 1

# Expose Web UI & API Port
EXPOSE 3000

# Start Uvicorn ASGI Server serving both FastAPI REST API and React SPA
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "3000"]