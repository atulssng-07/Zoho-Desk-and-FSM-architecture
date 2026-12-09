#!/usr/bin/env bash
# Runs every time the Codespace starts: start the app on port 3000 in the
# background. Log: /tmp/helpdesk.log
cd "$(dirname "$0")/.."
pkill -f "dist/server/src/server.js" 2>/dev/null || true
nohup env NODE_ENV=production node dist/server/src/server.js > /tmp/helpdesk.log 2>&1 &
echo "HelpDesk Pro is starting on port 3000 (log: /tmp/helpdesk.log)"
