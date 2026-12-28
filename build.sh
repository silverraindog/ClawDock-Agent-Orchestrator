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

mkdir -p \
  /opt/bots/home/everos/data \
  /opt/bots/home/hermes-agent/.hermes \
  /opt/bots/home/zeroclaw/.zeroclaw \
  /opt/bots/home/openclaw/.openclaw \
  /opt/bots/home/picoclaw/.picoclaw

if [ -d "/opt/bots/home/everos/data/everos.toml" ]; then
  echo "Fixing /opt/bots/home/everos/data/everos.toml (was a directory, converting to file)..."
  rm -rf "/opt/bots/home/everos/data/everos.toml"
fi
[ -f "/opt/bots/home/everos/data/everos.toml" ] || touch /opt/bots/home/everos/data/everos.toml

for bot_env in .env.hermes .env.zeroclaw .env.openclaw .env.picoclaw; do
  [ -f "$bot_env" ] || touch "$bot_env"
done

chown -R 1000:1000 /opt/bots/home 2>/dev/null || true

echo "Starting services..."
docker compose up -d
echo "Tail logs..."
docker compose logs -f
