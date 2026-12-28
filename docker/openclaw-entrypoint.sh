#!/bin/sh
set -e

mkdir -p "${HOME:-/home/openclaw}/.openclaw" 2>/dev/null || true
export OPENCLAW_GATEWAY_TOKEN="${OPENCLAW_GATEWAY_TOKEN:-clawdock-dev-token}"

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
