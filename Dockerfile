# =============================================================================
# ClawDock Agent Orchestrator - Production Multi-Stage Dockerfile
# Stage 1: Build the Modern Sleek React Web UI (Vite + Tailwind CSS)
# Stage 2: Python 3.11 Runtime with Docker Engine CLI & Socket Bridge
# =============================================================================

# ------------------------------------------------------------------------------
# Stage 1: Frontend Builder
# ------------------------------------------------------------------------------
FROM node:24-bookworm-slim AS frontend-builder

# Install build dependencies: Python, compilers (build-essential), and utility tools (pkg-config)
RUN apt-get update && apt-get install -y python3 build-essential libssl-dev libffi-dev procps pkg-config libtool autotools-dev zlib1g-dev && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Copy package manifests
COPY package.json package-lock.json* ./

# Pre-install step: check for and remove any esbuild binary files using rm -f to prevent ETXTBSY errors
RUN (which esbuild >/dev/null 2>&1 && rm -f "$(which esbuild)" || true) \
    && rm -f /app/node_modules/esbuild/bin/esbuild \
    && rm -f /app/node_modules/@esbuild/*/bin/esbuild \
    && rm -f /app/node_modules/tsx/node_modules/esbuild/bin/esbuild \
    && rm -rf /app/node_modules/esbuild /app/node_modules/@esbuild /app/node_modules/tsx/node_modules/esbuild /tmp/* /root/.npm/_cacache 2>/dev/null || true

# Install frontend dependencies (This step now has Python/build-essential/pkg-config available)
RUN npm install --legacy-peer-deps

# Copy source code and build Vite bundle
COPY tsconfig.json vite.config.ts index.html server.ts ./
COPY hermes-schema.json picoclaw-schema.json openclaw-schema.json zeroclaw-schema.json ./
COPY src/ ./src/
RUN mkdir -p public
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
LABEL version="0.23.0"
LABEL org.opencontainers.image.source="https://github.com/angus/clawdock"

# 1. Declare the build argument passed from GitHub Actions
ARG APP_VERSION=dev

WORKDIR /app

# Install system dependencies, curl, ca-certificates, sqlite3, and Docker CLI
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    gnupg \
    git \
    procps \
    sqlite3 \
    libsqlite3-0 \
    && rm -rf /var/lib/apt/lists/*

# Install official Docker CLI & Docker Compose plugin to manage containers via /var/run/docker.sock
RUN install -m 0755 -d /etc/apt/keyrings && \
    curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg && \
    chmod a+r /etc/apt/keyrings/docker.gpg && \
    echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/debian \
$(. /etc/os-release && echo "$VERSION_CODENAME") stable" | tee /etc/apt/sources.list.d/docker.list > /dev/null && \
    apt-get update && apt-get install -y --no-install-recommends \
    docker-ce-cli \
    docker-compose-plugin \
    && rm -rf /var/lib/apt/lists/*

# Install Python requirements
COPY python_backend/requirements.txt ./
RUN pip install --upgrade pip --break-system-packages --index-url https://pypi.tuna.tsinghua.edu.cn/simple
RUN pip install --no-cache-dir --break-system-packages -r requirements.txt --index-url https://pypi.tuna.tsinghua.edu.cn/simple --verbose

# Copy package manifest as fallback version metadata when APP_VERSION is not provided
COPY package.json ./

# Copy Python backend files
COPY python_backend/ ./

# Copy built frontend assets from Stage 1 into /app/dist for FastAPI static serving
COPY --from=frontend-builder /app/dist /app/dist

# Set up runtime configuration and data directories
# 2. Persist APP_VERSION as a runtime environment variable
ENV PORT=3000 \
    APP_VERSION=$APP_VERSION \
    PYTHONUNBUFFERED=1 \
    CONFIG_STORE_DIR=/data/configs \
    DOCKER_SOCKET_PATH=/tmp/clawdock.sock \
    DOCKER_HOST=unix:///tmp/clawdock.sock

# Create standard persistent mount points owned by runtime UID/GID 1000:1000
RUN mkdir -p /var/run/clawdock /data/configs /data/sqlite /data/clawdock /data/everos/memories /workspace && \
    chown -R 1000:1000 /var/run/clawdock /data /workspace && \
    chmod 0775 /var/run/clawdock /data /data/configs /data/sqlite /data/clawdock /data/everos /data/everos/memories /workspace

# Declare volumes for scoped control socket communication and persistent storage
VOLUME ["/var/run/clawdock", "/data/configs", "/data/sqlite", "/data/clawdock", "/data/everos", "/workspace"]

# Healthcheck to verify the web service is responsive
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:3000/api/health || exit 1

# Expose Web UI & API Port
EXPOSE 3000

# Start Uvicorn ASGI Server serving both FastAPI REST API and React SPA
CMD ["uvicorn", "main:app", "--host", "0.0.0.0", "--port", "3000"]