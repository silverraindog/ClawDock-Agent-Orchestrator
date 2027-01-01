# syntax=docker/dockerfile:1
# ==============================================================================
# ClawDock Python Backend Standalone Dockerfile
# Lightweight Python 3.11 Runtime for API and Docker Engine Orchestration
# ==============================================================================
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

COPY requirements.txt ./
RUN --mount=type=cache,target=/root/.cache/pip \
    python -m venv /opt/venv \
    && /opt/venv/bin/pip install --upgrade pip \
    && /opt/venv/bin/pip install --prefer-binary -r requirements.txt \
    && /opt/venv/bin/python -c "import fastapi, uvicorn, pydantic, docker, yaml, httpx, jinja2, tomlkit"

FROM python:3.11-slim AS runtime

LABEL maintainer="ClawDock Maintainers <support@clawdock.io>"
LABEL description="Python FastAPI Orchestrator for Hermes, ZeroClaw, OpenClaw & PicoClaw"

WORKDIR /app

# Install system dependencies, curl, ca-certificates, and Docker CLI
RUN apt-get update && apt-get install -y --no-install-recommends \
    curl \
    ca-certificates \
    gnupg \
    procps \
    sqlite3 \
    libsqlite3-0 \
    && install -m 0755 -d /etc/apt/keyrings \
    && curl -fsSL https://download.docker.com/linux/debian/gpg | gpg --dearmor -o /etc/apt/keyrings/docker.gpg \
    && chmod a+r /etc/apt/keyrings/docker.gpg \
    && echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/debian \
    $(. /etc/os-release && echo "$VERSION_CODENAME") stable" | tee /etc/apt/sources.list.d/docker.list > /dev/null \
    && apt-get update && apt-get install -y --no-install-recommends \
    docker-ce-cli \
    && rm -rf /var/lib/apt/lists/*

COPY --from=python-builder /opt/venv /opt/venv
RUN /opt/venv/bin/python -c "import fastapi, uvicorn, pydantic, docker, yaml, httpx, jinja2, tomlkit, sqlite3, ssl, ctypes"

COPY . ./

ENV PATH="/opt/venv/bin:${PATH}" \
    PORT=3000 \
    PYTHONUNBUFFERED=1 \
    CONFIG_STORE_DIR=/data/configs \
    DOCKER_SOCKET_PATH=/tmp/clawdock.sock \
    DOCKER_HOST=unix:///tmp/clawdock.sock

RUN mkdir -p /var/run/clawdock /data/configs /workspace \
    /app/data/bots-home/hermes-agent \
    /app/data/bots-home/zeroclaw \
    /app/data/bots-home/openclaw \
    /app/data/bots-home/picoclaw \
    && chown -R 1000:1000 /app/data/bots-home \
    && chmod 0750 /app/data/bots-home/*

VOLUME ["/var/run/clawdock", "/data/configs", "/workspace"]

EXPOSE 3000

CMD ["sh", "-c", "python init_bot_env.py --best-effort && exec uvicorn main:app --host 0.0.0.0 --port ${PORT:-3000}"]
