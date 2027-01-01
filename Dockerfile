# syntax=docker/dockerfile:1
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

# Copy package manifests first for clean dependency layer caching
COPY package.json package-lock.json* ./

# Prevent lifecycle scripts and native node-gyp compilation (e.g. macOS/iOS-only appium-ios-tuntap
# pulled in via devDependency agent-qa) while preserving optional prebuilt Rollup/esbuild binaries.
ENV npm_config_ignore_scripts=true \
    npm_config_build_from_source=false

# Install production/build frontend dependencies reproducibly (omitting devDependencies like agent-qa)
RUN --mount=type=cache,target=/root/.npm \
    set -eu; \
    if [ -f package-lock.json ]; then \
        if npm ci --omit=dev --include=optional --legacy-peer-deps --ignore-scripts >/tmp/npm-ci.log 2>&1; then \
            cat /tmp/npm-ci.log; \
        elif grep -qE 'code EUSAGE|must be in sync|are in sync|from lock file' /tmp/npm-ci.log; then \
            cat /tmp/npm-ci.log >&2; \
            echo "WARNING: package-lock.json is out of sync with npm $(npm -v); falling back to npm install"; \
            npm install --omit=dev --include=optional --legacy-peer-deps --ignore-scripts; \
        else \
            cat /tmp/npm-ci.log >&2; \
            exit 1; \
        fi; \
        rm -f /tmp/npm-ci.log; \
    else \
        npm install --omit=dev --include=optional --legacy-peer-deps --ignore-scripts; \
    fi

# Copy frontend source and schema assets required by Vite build
COPY tsconfig.json vite.config.ts index.html ./
COPY hermes-schema.json picoclaw-schema.json openclaw-schema.json zeroclaw-schema.json ./
COPY src/ ./src/
COPY public/ ./public/

# Declare the build argument passed from GitHub Actions and expose it to Vite
ARG APP_VERSION=dev
ENV APP_VERSION=$APP_VERSION

# Compile production SPA into /app/dist
RUN npx vite build && test -f /app/dist/index.html

# ------------------------------------------------------------------------------
# Stage 2: Python Dependency Builder (resolves pkg-config & C headers cleanly)
# ------------------------------------------------------------------------------
FROM python:3.11-slim AS python-builder

WORKDIR /build

ENV PKG_CONFIG_PATH="/usr/lib/pkgconfig:/usr/lib/x86_64-linux-gnu/pkgconfig:/usr/lib/aarch64-linux-gnu/pkgconfig:/usr/share/pkgconfig" \
    PIP_PREFER_BINARY=1 \
    PIP_DISABLE_PIP_VERSION_CHECK=1

RUN apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    pkg-config \
    python3-dev \
    libffi-dev \
    libssl-dev \
    && pkg-config --version \
    && rm -rf /var/lib/apt/lists/*

COPY python_backend/requirements.txt ./
RUN --mount=type=cache,target=/root/.cache/pip \
    python -m venv /opt/venv \
    && /opt/venv/bin/pip install --upgrade pip \
    && /opt/venv/bin/pip install --prefer-binary -r requirements.txt \
    && /opt/venv/bin/python -c "import fastapi, uvicorn, pydantic, docker, yaml, httpx, jinja2, tomlkit"

# ------------------------------------------------------------------------------
# Stage 3: Python Backend & Docker Orchestration Runtime
# ------------------------------------------------------------------------------
FROM python:3.11-slim AS runtime

LABEL maintainer="ClawDock Maintainers <support@clawdock.io>"
LABEL description="Python Web Orchestrator for Hermes-Agent, ZeroClaw, OpenClaw & PicoClaw in Docker"
LABEL version="0.32.2"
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

# Copy prebuilt Python virtual environment from python-builder stage and verify runtime ABI bindings
COPY --from=python-builder /opt/venv /opt/venv
RUN /opt/venv/bin/python -c "import fastapi, uvicorn, pydantic, docker, yaml, httpx, jinja2, tomlkit, sqlite3, ssl, ctypes"

# Copy package manifest as fallback version metadata when APP_VERSION is not provided
COPY package.json ./

# Copy Python backend files
COPY python_backend/ ./

# Copy built frontend assets from Stage 1 into /app/dist for FastAPI static serving
COPY --from=frontend-builder /app/dist /app/dist

# Set up runtime configuration and data directories
ENV PATH="/opt/venv/bin:${PATH}" \
    PORT=3000 \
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
        /app/data/bots-home/hermes-agent \
        /app/data/bots-home/zeroclaw \
        /app/data/bots-home/openclaw \
        /app/data/bots-home/picoclaw \
    && chown -R 1000:1000 \
        /var/run/clawdock \
        /data \
        /workspace \
        /home/hermes-agent \
        /home/zeroclaw \
        /home/openclaw \
        /home/picoclaw \
        /opt/bots \
        /app/data/bots-home \
    && chmod 0775 /var/run/clawdock /data /data/configs /data/sqlite /data/clawdock /data/everos /data/everos/memories /workspace \
    && chmod 0750 /app/data/bots-home/*

# Declare volumes for scoped control socket communication and persistent storage
VOLUME ["/var/run/clawdock", "/data/configs", "/data/sqlite", "/data/clawdock", "/data/everos", "/workspace"]

# Healthcheck to verify the web service is responsive
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD curl -f http://127.0.0.1:3000/api/health || exit 1

# Expose Web UI & API Port
EXPOSE 3000

# Initialize missing bot .env files and start Uvicorn ASGI Server
CMD ["sh", "-c", "python init_bot_env.py --best-effort && exec uvicorn main:app --host 0.0.0.0 --port 3000"]