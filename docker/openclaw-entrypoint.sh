#!/bin/sh
set -e

export OPENCLAW_GATEWAY_TOKEN="${OPENCLAW_GATEWAY_TOKEN:-clawdock-dev-token}"

is_mcp_running() {
    if command -v pgrep >/dev/null 2>&1; then
        pgrep -f "everos-mcp|everos_mcp" >/dev/null 2>&1
    else
        ps -ef 2>/dev/null | grep -E "everos-mcp|everos_mcp" | grep -v grep >/dev/null 2>&1
    fi
}

if ! is_mcp_running; then
    echo "[openclaw-entrypoint] Starting everos-mcp in background on port ${EVEROS_MCP_PORT:-8765}..."
    (
        if command -v everos-mcp >/dev/null 2>&1; then
            exec everos-mcp
        elif python3 -m everos_mcp --help >/dev/null 2>&1; then
            exec python3 -m everos_mcp
        elif command -v uv >/dev/null 2>&1; then
            exec uv run --no-project everos-mcp
        fi
    ) >/tmp/everos-mcp.log 2>&1 &
fi

if [ $# -gt 0 ]; then
    exec "$@"
elif command -v openclaw >/dev/null 2>&1; then
    exec openclaw gateway --allow-unconfigured
elif [ -f "/app/openclaw.mjs" ]; then
    exec node /app/openclaw.mjs gateway
elif [ -f "openclaw.mjs" ]; then
    exec node openclaw.mjs gateway
else
    exec node -e "require('./openclaw.mjs')" gateway
fi
