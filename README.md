# HelpDesk Pro

Dreamzcraft's own service desk and field service platform, replacing Zoho Desk and Zoho FSM, linked to ERPNext.

Built phase by phase from the spec **HelpDesk Pro: Phase-wise Build Spec**. Stack: Laravel + MySQL in Docker.

## What is built so far

| Spec | Module | Table | In HelpDesk Pro |
| --- | --- | --- | --- |
| 1.1 | Customer (parent) | `customers` | Read-only. Synced from ERPNext every 15 min |
| 1.2 | Contact (child of Customer) | `contacts` | Synced from ERPNext + added here. ERPNext contacts are read-only |

Every table has `created_by`, `updated_by`, `created_at`, `updated_at` and `deleted_at` (soft delete: nothing is ever hard-deleted).

### Rules built in

**Customer**
- Matched to ERPNext on `erpnext_id` (the ERPNext Customer ID). No duplicates.
- Disabled in ERPNext → **Blocked** here, with a warning on the customer page.
- No add / edit / delete screens: customers change only in ERPNext.
- Search by name, ERPNext ID, GSTIN or any contact's mobile.

**Contact**
- Always opened inside its customer (`/customers/{id}/contacts/...`). A contact of another customer gives 404.
- Mobile is required and must be a valid 10-digit Indian mobile. `+91 98765 43210`, `098765 43210` are cleaned to `9876543210`.
- The same mobile cannot be added twice for one customer.
- WhatsApp number defaults to the mobile.
- Only one primary contact per customer. The primary contact cannot be removed while other contacts exist.
- Contacts from ERPNext cannot be edited or removed here (change them in ERPNext). A contact can still be marked primary here, but if the same customer has a primary contact in ERPNext, the next full sync can set ERPNext's choice back.

**Sync**
- `php artisan erpnext:sync` pulls customers first, then contacts.
- Only records changed since the last successful run are read (with 5 minutes overlap). `--full` re-reads everything.
- Every run is logged in `sync_logs` (counts + error message). A failed run never moves the start point, so nothing is missed.
- Network errors and ERPNext 5xx errors are retried 3 times; a wrong API key fails at once.
- Contacts whose customer isn't in HelpDesk Pro yet are skipped and listed in the sync log.

## Quick look on a Windows PC (no Docker)

For seeing the screens only. Uses a SQLite file instead of MySQL.

Needs PHP 8.3 (with `pdo_sqlite`, `sqlite3`, `mbstring`, `openssl`, `fileinfo`, `zip` enabled in `php.ini`) and [Composer](https://getcomposer.org/download/).

```bat
git clone https://github.com/atulssng-07/zoho-desk-and-fsm-architecture.git helpdesk-pro
cd helpdesk-pro
composer install
copy .env.example .env
php artisan key:generate
```

In `.env` change `DB_CONNECTION=mysql` to `DB_CONNECTION=sqlite` and delete the other `DB_` lines. Then:

```bat
type nul > database\database.sqlite
php artisan migrate
php artisan db:seed --class=DemoSeeder
php artisan serve --host=0.0.0.0 --port=8000
```

Open `http://localhost:8000`, or `http://<pc-ip>:8000` from another PC on the network.

## Install on the office server (Docker)

Needs Docker with the compose plugin.

1. Get the code:
   ```bash
   git clone https://github.com/atulssng-07/zoho-desk-and-fsm-architecture.git helpdesk-pro
   cd helpdesk-pro
   cp .env.example .env
   ```
2. Edit `.env`: set `DB_PASSWORD`, `DB_ROOT_PASSWORD`, and the 2 ERPNext keys (next section).
3. Build and create the app key:
   ```bash
   docker compose build
   docker compose run --rm app php artisan key:generate --show
   ```
   Copy the printed `base64:...` value into `APP_KEY=` in `.env`.
4. Start it:
   ```bash
   docker compose up -d
   ```
   Tables are created automatically on start.
5. First full sync:
   ```bash
   docker compose exec app php artisan erpnext:sync --full
   ```
6. Open `http://<server-ip>:8000` (port set by `APP_PORT` in `.env`).

After the first install, commit the generated `composer.lock`, so every server gets the same package versions:
```bash
docker compose cp app:/var/www/html/composer.lock ./composer.lock
```

### ERPNext API key

1. In ERPNext, create a user, e.g. `helpdesk-integration@dreamzcraft.net`, with a role that can **read** Customer and Contact (no write needed).
2. Open that user → **Settings → API Access → Generate Keys**.
3. Put the key and secret in `.env` as `ERPNEXT_API_KEY` and `ERPNEXT_API_SECRET`, then `docker compose up -d` again.

If contacts should live only in HelpDesk Pro (not ERPNext), set `ERPNEXT_SYNC_CONTACTS=false`.

## Run the tests

```bash
docker compose exec app php artisan test
```

Tests always run on an in-memory SQLite database and a fake ERPNext; they refuse to start against MySQL and never call the real ERPNext.

## Useful commands

```bash
docker compose exec app php artisan erpnext:sync                  # changed records only
docker compose exec app php artisan erpnext:sync --full           # everything
docker compose exec app php artisan erpnext:sync --only=contacts  # one entity
docker compose logs -f scheduler                                  # watch the 15-minute sync
```

## Not built yet

- **Login and roles** come with module 1.13. Until then, keep the app on the office network only.
- `contacts.site_id` exists; its link to Sites is added with module 1.3.
