#!/bin/bash
# ClawDock Build & Deploy Utility
# To use as a git-build alias: alias git-build="./build.sh"

echo "Pulling latest changes..."
git pull
echo "Stopping containers..."
docker compose down
echo "Building fresh images..."
docker compose build --no-cache
echo "Preparing host bind mounts & data directories..."
mkdir -p ./data/clawdock ./data/configs ./data/sqlite ./workspace
chmod -R 0775 ./data ./workspace 2>/dev/null || true
mkdir -p /opt/bots/home/everos/data
if [ -d "/opt/bots/home/everos/everos.toml" ]; then
  echo "Fixing /opt/bots/home/everos/everos.toml (was a directory, converting to file)..."
  rm -rf "/opt/bots/home/everos/everos.toml"
fi
[ -f "/opt/bots/home/everos/everos.toml" ] || touch /opt/bots/home/everos/everos.toml

echo "Starting services..."
docker compose up -d
echo "Tail logs..."
docker compose logs -f
