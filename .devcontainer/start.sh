#!/usr/bin/env bash
# Runs each time the Codespace opens, in its own terminal ("server").
# The app runs in the foreground there, so Codespaces keeps it alive.
cd "$(dirname "$0")/.."
pkill -f "dist/server/src/server.js" 2>/dev/null || true

# First-time setup not finished (or failed)? Do it now.
if [ ! -f dist/server/src/server.js ] || [ ! -f .env ]; then
  bash .devcontainer/setup.sh
fi

echo "Starting HelpDesk Pro on port 3000. Log in with demo / demo-pass-123"
exec node dist/server/src/server.js
