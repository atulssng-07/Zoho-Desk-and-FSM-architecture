#!/usr/bin/env bash
# Runs once when the Codespace is created: install, build, create tables,
# load demo data and a demo login.
set -euo pipefail

if [ ! -f .env ]; then
  cat > .env <<EOF
DATABASE_URL=postgres://helpdesk:helpdesk@localhost:5432/helpdesk
SESSION_SECRET=$(node -e "console.log(require('node:crypto').randomBytes(48).toString('base64url'))")
PORT=3000
APP_TIMEZONE=Asia/Kolkata
TEST_DATABASE_URL=postgres://helpdesk:helpdesk@localhost:5432/helpdesk_test
EOF
fi

npm ci

# Phone notification keys (made once; existing ones are kept)
if ! grep -q '^VAPID_PUBLIC_KEY=.\+' .env; then
  sed -i '/^VAPID_\(PUBLIC\|PRIVATE\)_KEY=/d' .env
  npm run --silent vapid | grep '^VAPID_' >> .env
fi

npm run build

# Wait for PostgreSQL to accept connections
for i in $(seq 1 30); do
  node -e "const {Client}=require('pg');const c=new Client({connectionString:'postgres://helpdesk:helpdesk@localhost:5432/helpdesk'});c.connect().then(()=>c.end()).then(()=>process.exit(0)).catch(()=>process.exit(1))" && break
  sleep 2
done

npm run db:migrate
npm run demo-data
HDP_PASSWORD=demo-pass-123 npm run create-user -- --username demo --name "Demo User" --admin

echo
echo "Ready. Log in with  demo / demo-pass-123"
