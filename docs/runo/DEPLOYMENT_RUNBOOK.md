# Runo Integration — Deployment Runbook (Phase 9C Feature Freeze)

> **Scope:** Portable code deployment and additive database migration runbook for HelpDesk Pro Runo Integration (`0041`–`0046`). Contains **placeholders only** — zero credentials, zero customer PII, zero snapshot data.

## 1. Prerequisites
- **PostgreSQL:** `18.x` (tested on PostgreSQL `18.6`).
- **Node.js:** `20+` LTS (with `npm`).
- **Existing app baseline:** HelpDesk Pro at migration `0040_erp_projects` (commit `0d8386d`).

## 2. Code Deployment vs. Customer Data Migration
- **Code deployment:** Merges application code, Drizzle schema, and additive migrations `0041`–`0046`. Safe to deploy with `RUNO_ENABLED=false` and `RUNO_AUTO_SYNC=false` (zero live Runo API calls on startup).
- **Customer data / snapshots:** Historical Runo snapshots are stored **outside** the Git repository (`RUNO_SNAPSHOT_DIR`). Transfer snapshots securely out-of-band (or re-retrieve manually under administrator approval). Never commit snapshot JSON files or `.dump` backups.

## 3. Pre-Migration Backup & Verification
```bash
# Example (replace placeholders; never commit dump files)
pg_dump --dbname="$DATABASE_URL" --format=custom --no-owner --no-privileges \
  --file="/secure/backups/helpdesk_pre_runo_$(date +%Y%m%d-%H%M%S).dump"
pg_restore --list "/secure/backups/helpdesk_pre_runo_<ts>.dump" | wc -l
sha256sum "/secure/backups/helpdesk_pre_runo_<ts>.dump"
```

## 4. Additive Database Migrations (`0041`–`0046`)
| Migration | Purpose | Type |
| --- | --- | --- |
| `0041_broad_silhouette.sql` | Core Runo tables (`runo_call_logs`, `runo_sync_state`, `runo_user_mappings`) | Additive |
| `0042_unique_gabe_jones.sql` | Persistent API budget tables (`runo_api_budget`, `runo_api_reservations`) | Additive |
| `0043_runo_call_followups.sql` | Production call-log follow-ups (`runo_call_follow_ups`) | Additive |
| `0044_runo_user_directory.sql` | Cached Runo user directory (`runo_user_directory`) | Additive |
| `0045_runo_snapshot_follow_ups.sql` | Local snapshot follow-ups (`runo_snapshot_follow_ups`, zero duplicated PII) | Additive |
| `0046_runo_snapshot_customer_links.sql` | Per-record manual customer links + append-only audit (`runo_snapshot_customer_links`, `runo_snapshot_customer_link_audit`) | Additive |

Run standard Drizzle migrations against the target application database:
```bash
npm run db:migrate
```
*(Application startup in `server/src/server.ts` never auto-applies migrations.)*

## 5. Separate Persistent Runo Budget Database
Provision a dedicated database separate from both the application DB and any test DB:
- Database: `helpdesk_runo_live_budget`
- NOLOGIN owner: `helpdesk_runo_budget_owner`
- Restricted LOGIN runtime role: `helpdesk_runo_budget_app`
- Install only `runo_api_budget` and `runo_api_reservations` with tamper-resistance triggers and IPv4/IPv6 `pg_hba.conf` isolation rules. See [PHASE_4B_BUDGET_ISOLATION_PLAN.md](PHASE_4B_BUDGET_ISOLATION_PLAN.md).

## 6. Environment Configuration (Placeholders Only)
```env
DATABASE_URL=postgres://<app_role>:<password>@<host>:5432/<app_db>
SESSION_SECRET=<32-byte-random-base64>
HOST=127.0.0.1
PORT=3001
NODE_ENV=production
COOKIE_SECURE=true

# Runo integration (defaults fail closed)
RUNO_ENABLED=false
RUNO_AUTO_SYNC=false
RUNO_API_BASE=https://api.runo.in/v1
RUNO_API_KEY=<provider-api-key>
RUNO_ACCOUNT_KEY=<canonical-company-account-key>
RUNO_DAILY_REQUEST_BUDGET=0
RUNO_QUOTA_HEADROOM=0
RUNO_BUDGET_DATABASE_URL=postgres://helpdesk_runo_budget_app:<url_encoded_password>@<host>:5432/helpdesk_runo_live_budget

# Portable snapshot storage (outside Git repo; restrictive ACLs required)
RUNO_SNAPSHOT_DIR=/secure/runo-snapshots
RUNO_SNAPSHOT_LEGACY_DIR=/secure/runo-snapshots-legacy

# Optional existing integrations
LYSTLOC_API_KEY=
ERPNEXT_API_KEY=
```
Restrict `RUNO_SNAPSHOT_DIR` permissions (`chmod 700` on Linux, or `icacls /inheritance:r` on Windows for service account, Administrators, and SYSTEM only). When missing or inaccessible, `GET /api/runo/snapshot` fails closed (`available: false, items: []`).

## 7. Roles, Employee Mapping & Startup
1. Grant `Call Management` permissions explicitly per role via **Admin → Roles & Permissions** (zero automatic grants occur during migrations).
2. Enable manual directory sync (`RUNO_ENABLED=true`, `RUNO_AUTO_SYNC=false`, approved `RUNO_DAILY_REQUEST_BUDGET`), run **Synchronize Runo Users** once as Admin, and map employees explicitly via **Call Management → User Mapping**.
3. Build and start:
   ```bash
   npm run build
   node --env-file=.env dist/server/src/server.js
   ```

## 8. Health Checks
- `GET /api/health` → HTTP `200`.
- Unauthenticated `GET /api/runo/snapshot` → HTTP `401`.
- Authenticated user without `Call Management: read` → HTTP `403`.
- Mapped employee `GET /api/runo/snapshot` → HTTP `200` with `Cache-Control: no-store`.
- Verify zero outbound requests during startup logs.

## 9. Rollback & Recovery
- **Code rollback:** Revert deployment commit and restart; additive tables `runo_*` are inert when `RUNO_ENABLED=false` and do not affect existing HelpDesk Pro modules.
- **Database recovery:** Restore the verified custom-format pre-migration `.dump` only under explicit administrator approval (`pg_restore --clean --if-exists --dbname=<target>`). Never drop tables or truncate data automatically.

## 10. Reconciling an Existing Pre-Renumbering Runo DB (`0041`–`0046` → `0043`–`0048`)
Databases created before upstream integration already contain Runo migrations under `0041`–`0046` (`47` total rows). Do **not** blindly run `npm run db:migrate` against them. Instead:
1. Take and verify a fresh custom-format backup (`pg_dump` + `pg_restore --list` + `sha256sum`).
2. Rehearse against a disposable restored copy first (`helpdesk_runo_reconcile_<date>`).
3. Run the transactional reconciliation script (`server/scripts/reconcile-runo-journal.ts`):
   - Verifies exact pre-reconciliation migration count (`47`), old Runo SHA-256 hashes, and all `10` `runo_*` tables.
   - Applies upstream `0041_erp_wo_sync.sql` and `0042_password_resets.sql` inside **one** PostgreSQL transaction.
   - Replaces only the 6 tail journal rows with exact upstream + renumbered `0043`–`0048` entries.
   - Verifies `migrate()` rerun is a clean idempotent no-op (`49` migrations, `10` Runo tables, zero data loss).
```powershell
$env:DATABASE_URL = '<target-db-url>'
$env:RUNO_EXPECTED_DB = '<target-db-name>'
$env:RECONCILE_RUNO_JOURNAL_CONFIRM = 'APPLY_RECONCILIATION'
node --import tsx server/scripts/reconcile-runo-journal.ts
```

## 11. Known Limitations & Disabled Functionality
- **Automatic Runo sync & persistent call-log import:** Disabled (`VerifiedIdentityPolicy` awaits provider guarantee of globally unique, immutable `callId`).
- **Live calling, call recording playback, webhooks:** Not available in Runo OpenAPI v1.10.0.
- **Manual customer-link audit immutability:** Append-only at the application layer (no `UPDATE`/`DELETE` routes); database-level immutability triggers are not yet installed.
- **Customer authorization:** Module-level `Customer: read` (no per-owner column exists on `customers`).
- **Pre-existing dependency audit findings:** `npm audit --omit=dev` reports 3 pre-existing findings (`1 moderate`, `2 high`, `0 critical`); none were introduced by Runo integration.
- **Local operational scripts (`migrate-*senior*.ts`, `rehearse-*.ts`, `provision-service-employee-role.ts`):** Contain hardcoded local DB identity guards (`helpdesk_pro_senior`) to prevent accidental misuse; keep out of portable deployment automation.
