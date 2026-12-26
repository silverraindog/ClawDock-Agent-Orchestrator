#!/bin/sh
set -e

is_mcp_running() {
    if command -v pgrep >/dev/null 2>&1; then
        pgrep -f "everos-mcp|everos_mcp" >/dev/null 2>&1
    else
        ps -ef 2>/dev/null | grep -E "everos-mcp|everos_mcp" | grep -v grep >/dev/null 2>&1
    fi
}

if ! is_mcp_running; then
    echo "[hermes-entrypoint] Starting everos-mcp in background on port ${EVEROS_MCP_PORT:-8765}..."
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
    if [ "$1" = "gateway" ]; then
        if command -v gateway >/dev/null 2>&1; then
            exec "$@"
        elif command -v hermes >/dev/null 2>&1; then
            exec hermes "$@"
        elif [ -x "/opt/hermes/gateway" ]; then
            exec /opt/hermes/gateway "$@"
        elif python3 -c "import hermes" >/dev/null 2>&1; then
            exec python3 -m hermes "$@"
        else
            exec "$@"
        fi
    else
        exec "$@"
    fi
else
    if command -v gateway >/dev/null 2>&1; then
        exec gateway run
    elif command -v hermes >/dev/null 2>&1; then
        exec hermes gateway run
    elif [ -x "/opt/hermes/gateway" ]; then
        exec /opt/hermes/gateway run
    elif python3 -c "import hermes" >/dev/null 2>&1; then
        exec python3 -m hermes gateway run
    else
        exec gateway run
    fi
fi
