#!/usr/bin/env bash
# Runs each time the Codespace opens, in its own terminal ("server").
# The app runs in the foreground there, so Codespaces keeps it alive.
cd "$(dirname "$0")/.."
pkill -f "dist/server/src/server.js" 2>/dev/null || true

# First-time setup not finished (or failed)? Do it now.
if [ ! -f dist/server/src/server.js ] || [ ! -f .env ]; then
  bash .devcontainer/setup.sh
fi

# Phone notification keys, for Codespaces made before notifications existed
if [ -f .env ] && ! grep -q '^VAPID_PUBLIC_KEY=.\+' .env; then
  sed -i '/^VAPID_\(PUBLIC\|PRIVATE\)_KEY=/d' .env
  npm run --silent vapid | grep '^VAPID_' >> .env
fi

echo "Starting HelpDesk Pro on port 3000. Log in with demo / demo-pass-123"
exec node dist/server/src/server.js
