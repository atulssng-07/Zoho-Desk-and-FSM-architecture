# HelpDesk Pro

Dreamzcraft's own service desk and field service platform, replacing Zoho Desk and Zoho FSM, linked to ERPNext.

Built phase by phase from the spec **HelpDesk Pro: Phase-wise Build Spec**.
Stack: **Python 3.13 · Django 6 · PostgreSQL 16 · Docker**.

## What is built so far

| Spec | Module | Table | In HelpDesk Pro |
| --- | --- | --- | --- |
| 1.1 | Customer (parent) | `customers` | Read-only. Synced from ERPNext every 15 min |
| 1.2 | Contact (child of Customer) | `contacts` | Synced from ERPNext + added here. ERPNext contacts are read-only |
| – | Sync log | `sync_logs` | One row per ERPNext sync run |

Every table has `created_by`, `updated_by`, `created_at`, `updated_at` and `deleted_at`. Nothing is ever hard-deleted: "Remove" sets `deleted_at`.

All pages need a login (Django users). Roles come with module 1.13.

### Rules built in

**Customer**
- Matched to ERPNext on `erpnext_id` (the ERPNext Customer ID). No duplicates.
- Disabled in ERPNext → **Blocked** here, with a warning on the customer page.
- No add / edit / delete screens: customers change only in ERPNext.
- Search by name, ERPNext ID, GSTIN or any contact's mobile.

**Contact**
- Always opened inside its customer (`/customers/<id>/contacts/...`). A contact of another customer gives 404.
- Mobile is required and must be a valid 10-digit Indian mobile. `+91 98765 43210` and `098765 43210` are saved as `9876543210`.
- The same mobile cannot be added twice for one customer.
- WhatsApp number defaults to the mobile.
- Only one primary contact per customer, enforced by the database too. The primary contact cannot be removed while other contacts exist.
- Contacts from ERPNext cannot be edited or removed here (change them in ERPNext). "Make primary" works on them, but a later sync of that customer's contacts can set ERPNext's primary back.

**Sync** (`python manage.py erpnext_sync`)
- Customers first, then contacts.
- Only records changed since the last successful run are read (with 5 minutes overlap). `--full` re-reads everything. The first run is always full.
- Every run is logged in `sync_logs` (Admin → Sync logs) with counts and the error, if any. A failed run never moves the start point, so nothing is missed.
- Network errors and ERPNext 5xx errors are retried 3 times; a wrong API key (401/403) fails at once with a clear message.
- Contacts whose customer isn't in HelpDesk Pro yet are skipped and listed in the sync log.

## Quick look on a Windows PC

Needs Python 3.12 or newer from python.org (tick "Add python.exe to PATH" when installing).

```bat
git clone https://github.com/atulssng-07/zoho-desk-and-fsm-architecture.git helpdesk-pro
cd helpdesk-pro
python -m venv .venv
.venv\Scripts\activate
pip install -r requirements.txt
set DJANGO_DEBUG=true
python manage.py migrate
python manage.py load_demo_data
python manage.py createsuperuser
python manage.py runserver 0.0.0.0:8000
```

Open `http://localhost:8000` and log in with the user you just created. This uses a local SQLite file, not PostgreSQL. Remove the sample data with `python manage.py load_demo_data --remove`.

## Install on the office server (Docker)

Needs Docker with the compose plugin.

1. Get the code and settings file:
   ```bash
   git clone https://github.com/atulssng-07/zoho-desk-and-fsm-architecture.git helpdesk-pro
   cd helpdesk-pro
   cp .env.example .env
   ```
2. Edit `.env`:
   - `DJANGO_SECRET_KEY`: paste the output of `python3 -c "import secrets; print(secrets.token_urlsafe(50))"`
   - `DB_PASSWORD`: any strong password
   - `DJANGO_ALLOWED_HOSTS` and `DJANGO_CSRF_TRUSTED_ORIGINS`: the server's IP
   - `ERPNEXT_API_KEY` and `ERPNEXT_API_SECRET` (next section)
3. Start it (tables are created automatically):
   ```bash
   docker compose up -d --build
   ```
4. Create the first login:
   ```bash
   docker compose exec web python manage.py createsuperuser
   ```
5. First full sync:
   ```bash
   docker compose exec web python manage.py erpnext_sync --full
   ```
6. Open `http://<server-ip>:8000` (port set by `APP_PORT`).

### ERPNext API key

1. In ERPNext, create a user, e.g. `helpdesk-integration@dreamzcraft.net`, with a role that can **read** Customer and Contact (no write needed).
2. Open that user → **Settings → API Access → Generate Keys**.
3. Put the key and secret in `.env`, then `docker compose up -d` again.

If contacts should live only in HelpDesk Pro (not ERPNext), set `ERPNEXT_SYNC_CONTACTS=false`.

## Tests

```bash
docker compose exec web python manage.py test        # on the server
python manage.py test                                # on a PC (with DJANGO_DEBUG=true)
```

48 tests cover the screens, every contact rule and the sync (with a fake ERPNext). Django runs them in a separate temporary test database, so real data is never touched.

## Useful commands

```bash
docker compose exec web python manage.py erpnext_sync                    # changed records only
docker compose exec web python manage.py erpnext_sync --full             # everything
docker compose exec web python manage.py erpnext_sync --only contacts    # one entity
docker compose logs -f scheduler                                         # watch the automatic sync
```

## Project layout

```
helpdesk/    settings and URLs
core/        shared base model (audit + soft delete), phone number rules
customers/   1.1 Customer, 1.2 Contact: models, screens, tests
erpnext/     ERPNext API client, sync, sync log, erpnext_sync command
templates/   base page and login
static/      stylesheet
```

## Next

- `contacts.site_id` exists; it becomes a link to Site with module 1.3.
