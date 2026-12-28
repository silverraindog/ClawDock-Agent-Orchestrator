#!/bin/sh
set -e

if [ "$1" = "zeroclaw" ]; then
    exec "$@"
elif [ -n "$1" ]; then
    exec zeroclaw "$@"
else
    exec zeroclaw daemon
fi
