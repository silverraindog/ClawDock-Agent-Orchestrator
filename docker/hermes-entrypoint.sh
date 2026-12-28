#!/bin/sh
set -e

mkdir -p "${HOME:-/home/hermes-agent}/.hermes" 2>/dev/null || true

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
