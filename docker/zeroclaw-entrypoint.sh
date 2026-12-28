#!/bin/sh
set -e

mkdir -p "${HOME:-/home/zeroclaw}" "${HOME:-/home/zeroclaw}/.zeroclaw" 2>/dev/null || true

if [ "$1" = "zeroclaw" ]; then
    exec "$@"
elif [ -n "$1" ]; then
    exec zeroclaw "$@"
else
    exec zeroclaw daemon
fi
