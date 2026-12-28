#!/bin/sh
set -e

if [ $# -gt 0 ] && command -v "$1" >/dev/null 2>&1; then
    exec "$@"
elif [ -x "/entrypoint.sh" ]; then
    exec /entrypoint.sh "$@"
elif command -v picoclaw-launcher >/dev/null 2>&1; then
    exec picoclaw-launcher "$@"
elif command -v picoclaw >/dev/null 2>&1; then
    exec picoclaw "$@"
elif [ $# -gt 0 ]; then
    exec "$@"
else
    exec /bin/sh
fi
