# HelpDesk Pro

Dreamzcraft's own service desk and field service platform, replacing Zoho Desk and Zoho FSM, linked to ERPNext.

Built phase by phase from the spec **HelpDesk Pro: Phase-wise Build Spec**.

**Stack:** Node.js 22 · Express 5 · TypeScript · PostgreSQL 16 · Drizzle ORM · Zod · React 19 (Vite) · Vitest + Supertest · Docker

## What is built so far

| Spec | Module | Table | In HelpDesk Pro |
| --- | --- | --- | --- |
| 1.1 | Customer (parent) | `customers` | Read-only. Synced from ERPNext every 15 min |
| 1.2 | Contact (child of Customer) | `contacts` | Synced from ERPNext + added here. ERPNext contacts are read-only |
| 1.3 | Site (child of Customer) | `sites` | Added and edited here |
| – | Zone | `zones` | Saved list; users add zones from the site form |
| 1.4 | Asset (equipment at a site) | `assets` | Added and edited here |
| 1.5 | AMC Contract | `amc_contracts`, `amc_contract_sites` | Added and edited here |
| 1.7 | Ticket Category | `ticket_categories` | Added and edited here (top menu → Categories) |
| 1.13 | User and Role | `users`, `roles`, `user_roles`, `role_profiles`, `doc_permissions` | Users and Roles screens (ERPNext-style permissions); My account for everyone |
| 1.12 | Attachment | `attachments` + files in `UPLOAD_DIR` | Added on ticket, asset, AMC and site pages |
| 1.9 | Ticket (+ 1.11 timeline) | `tickets`, `ticket_assets`, `ticket_activities` | Logged and worked here (top menu → Tickets; also each customer's Tickets tab) |
| 1.8 | SLA Policy | `sla_policies`, `sla_policy_rules`, `business_hours`, `holidays` | Added and edited here (top menu → SLA) |
| 1.6 | Engineer + Skill | `engineers`, `engineer_skills`, `skills` | Added and edited here (top menu → Engineers) |

**Everything is organised by customer.** Open a customer to see tabs: **Details & Contacts**, **Sites**, **Assets**, **AMC Contracts**, each showing only that customer's records. "All Sites" and "All Assets" in the top menu search across every customer.
| – | Login users | `users` | Username + password (roles come with module 1.13) |
| – | Sync log | `sync_logs` | One row per ERPNext sync run |

Every business table has `created_by`, `updated_by`, `created_at`, `updated_at` and `deleted_at`. Nothing is ever hard-deleted: "Remove" sets `deleted_at`.

### Rules built in

**Customer**
- Matched to ERPNext on `erpnext_id` (the ERPNext Customer ID). No duplicates.
- Disabled in ERPNext → **Blocked** here, with a warning on the customer page.
- No API or screen to add, edit or delete customers: they change only in ERPNext.
- Search by name, ERPNext ID, GSTIN or any contact's mobile. List sorted A–Z, 25 per page.

**Contact**
- Always inside its customer (`/api/customers/:id/contacts/...`). A contact of another customer gives 404.
- Mobile is required and must be a valid 10-digit Indian mobile. `+91 98765 43210` and `098765 43210` are saved as `9876543210`.
- The same mobile cannot be added twice for one customer.
- WhatsApp number defaults to the mobile.
- Only one primary contact per customer, enforced by the database too. The primary contact cannot be removed while other contacts exist.
- Contacts from ERPNext cannot be edited or removed here (change them in ERPNext). "Make primary" works on them, but a later sync of that customer's contacts can set ERPNext's primary back.

**Site**
- Code `SITE-0001`, `SITE-0002`… given by the database; a number is never reused, even after a site is removed.
- Required: name, address, city, state, PIN, zone, GPS. PIN = 6 digits not starting with 0. GPS must be inside India.
- Paste "30.3165, 78.0322" from Google Maps into Latitude and both boxes fill; a link checks the point on the map.
- Geo-fence radius 50–2000 m (default 200), used later to match engineers' Lystloc check-ins.
- No two sites with the same name for one customer (any letter case).
- Site contact must be one of the same customer's contacts. Removing that contact clears it from the site.
- A contact can be linked to one of its customer's Active sites.
- Removing a site is a soft delete, refused while contacts are linked to it (mark it Inactive instead).
- Zone is chosen from a saved list (`zones` table). Anyone logged in can add a zone with **+ Add zone** on the site form; it is saved for everyone. Starting list: Dehradun, Rishikesh-Haridwar, Kumaon, Delhi NCR, Mumbai, Gujarat, Other. Zone names are unique (any letter case). A zone used by a site cannot be deleted.

**Asset**
- Code `AST-00001`, `AST-00002`… given by the database; never reused.
- Site must be an Active site of the same customer. Category from the fixed list (CCTV, Fire Alarm, Network, Access Control, PA, AV, Server/IT, Other — spec question 6). Brand and model required.
- Serial number unique per brand across all customers (any letter case); the message says where it is already registered.
- Parent asset (e.g. a camera's NVR) must be on the same site, and can't be the asset itself or one of its own children.
- IP address checked (IPv4 or IPv6). Installation date can't be in the future; warranty end can't be before installation.
- Warranty status (In warranty / Expired) is worked out from warranty end and today's date in India.
- An asset with child assets can't move site or be removed. A site with assets can't be removed.
- Assets page: search code, serial, brand, model, IP, location; filter by category, status, warranty, site.
- AMC Contract: only contracts in force that cover the asset's site and category can be chosen. An asset keeps its contract after it expires.

**AMC Contract** (inside the customer → AMC Contracts tab)
- Number `AMC-2026-001`, `AMC-2026-002`… restarting each year, never reused, safe when two people save at once.
- Fields: contract type (Comprehensive / Non-comprehensive / Labour only), start and end date, value (₹ excl. GST), sites covered, categories covered, PM visits per year, parts covered, ERPNext SO, renewal alert days, notes.
- Status is worked out, never typed: **Draft**, **Upcoming**, **Active**, **Expiring** (within renewal-alert days of the end), **Expired**, **Renewed**. Days left shown.
- Checks: at least one site and category; end on or after start, at most 5 years; Labour only can't cover parts; two contracts in force can't cover the same site + category for overlapping dates (the message names the other contract).
- Save as **Draft** or **Save & make active**. A contract in force can't go back to Draft; only Drafts can be removed.
- **Renew** makes a Draft copy starting the day after the old one ends. When it's made active, the old one becomes Renewed and its assets move to the new one.
- **Link matching assets** links every in-use asset at the covered sites, in the covered categories, that has no AMC yet.
- Sites or categories can't be removed from a contract while linked assets need them.
- `sla_policy_id` is ready for module 1.8; signed-contract upload comes with module 1.12 (Attachments).

**Engineer and Skill** (top menu → Engineers)
- Fields: name, ERPNext Employee ID, Lystloc Employee ID, mobile, WhatsApp, designation, base zone, can lead a job, max jobs per day (default 4), app user (login), status (Active / On leave / Left), and the skills table (skill + level 1–3).
- Required: name, ERPNext Employee ID, mobile, base zone. An **Active** engineer needs at least one skill.
- ERPNext Employee ID, Lystloc ID (when filled), mobile and app user are each unique across engineers; the message names who already uses it.
- Mobile and WhatsApp: valid 10-digit Indian mobiles, stored as 10 digits.
- Max jobs per day 1–20. Base zone must be active (an engineer keeps a zone switched off later).
- Skills: no skill twice, level 1 basic / 2 independent / 3 expert. Switched-off skills can't be newly given.
- Remove = soft delete and frees the login; normally set status **Left** instead.
- List: search name, employee ID, mobile; filter by zone, skill, status, can lead.
- **Skills list**: add, rename, change category, switch off. Category = asset category, so jobs can be matched to engineers. 11 starting skills come with the migration.

**Ticket Category** (top menu → Categories)
- Two levels: category › sub-category (e.g. CCTV › NVR not recording). Fields: name, parent, default priority (P1–P4), skill needed, estimated time (hours).
- Name 2–80 characters, unique at its level (any letter case); the same sub-category name can sit under different categories.
- Only two levels: a sub-category's parent must be a top-level category, and a category with sub-categories stays top level.
- Estimated time: more than 0, up to 200 hours, in quarter hours. Skill must be an active skill.
- Never deleted: switch off instead. Switching off a category switches off its sub-categories; a sub-category can't be switched on while its parent is off.
- A new sub-category starts with its parent's priority, skill and time.
- 8 categories and 16 sub-categories come with the migration as a starting list. Diagnostic questions per category come with module 1.10.

**SLA Policy** (top menu → SLA)
- A policy has one row per priority P1–P4: first response hours, resolution hours, office hours only (off = 24x7), include Saturday, escalate L1 to (at breach), escalate L2 to (at 150% of resolution).
- Hours: more than 0, in quarter hours; resolution at least the response time, at most 2160 h. Escalation users must be active logins.
- One **default** policy, used when a ticket has no AMC. The first policy becomes default; making another default moves the mark. The default can't be switched off.
- Policies are never deleted; switch off instead (refused while an AMC contract in force uses it). Each AMC contract can pick its SLA policy (blank = default).
- **Saturday**: off in Business Hours by default. Tick "Sat" on a priority to count Saturday for that priority (e.g. urgent P2). Engineers can still be sent on Saturdays whenever needed.
- **Business hours & holidays**: working days and opening/closing times per weekday (Mon–Fri 09:30–18:00 to start). Holidays are added here, or read from the ERPNext Holiday List named in `ERPNEXT_HOLIDAY_LISTS` (weekly offs skipped; holidays added here are never overwritten).
- **SLA clock** (`server/src/sla/clock.ts`): counts only working time on working days, skipping holidays; 24x7 priorities count every hour. "Check due times" on a policy shows the response, resolution and L2 times for any start time.

**Ticket** (top menu → Tickets)
- Number `TKT-YYMM-####` (e.g. TKT-2612-0001), serial restarts each month, safe when two people save at once.
- New ticket: find the customer by name, contact mobile or site name; then site (only this customer's active sites), contact, caller, affected assets (only this site's), category › sub-category (fills the default priority), subject (max 120), issue details.
- **Coverage** is worked out: an affected asset in warranty → Warranty / Free (Warranty); else an AMC in force at the site that covers the category → AMC / Free (AMC); else Chargeable, which needs Visit charge or Quoted plus the Service Charge. Changing coverage by hand needs a reason, written to the timeline.
- **SLA**: policy from the AMC, else the default. Response and resolution due times come from the creation time. Priority change (or an AMC change that changes the policy) recalculates them and is logged. The clock pauses only in On Hold: Customer. SLA status (On track / At risk at 75% / Breached / Met) is worked out live. Telegram alerts come in a later step.
- **Duplicate warning**: an open ticket at the same site and category in the last 48 hours is shown; the agent can still log a new one.
- **Status moves**: New → Acknowledged / In Progress / Visit Required / Resolved / Cancelled (leaving New sets First Responded At). Working statuses move between each other. Resolved needs resolution type and notes. Closed needs customer feedback first. Resolved, or Closed within 7 days, can be reopened (reason needed, Reopen Count +1); after 7 days log a new ticket with Related Ticket. Cancel needs a reason. Closed and Cancelled tickets can't be edited.
- **Timeline** (1.11): ticket logged, status changes, assignments, coverage overrides, priority changes, charges, feedback, and notes / calls / WhatsApp / emails added by hand.
- Blocked customers get a warning; tickets are still allowed.
- Coming next: diagnostic questions (1.10), attachments (1.12), roles (1.13: who may close/cancel).

**Attachments** ("Files & photos" on the ticket, asset, AMC contract and site pages)
- Files are kept on the server in `UPLOAD_DIR` (default `uploads/`, a Docker volume in production). Back this folder up together with the database.
- Max `MAX_UPLOAD_MB` (25 MB) each. Photos: jpg, png, webp, heic. Videos: mp4, mov, m4v, 3gp, webm, mkv. Documents: pdf, doc(x), xls(x), ppt(x), csv, txt.
- The first bytes must match the extension (a renamed .exe is refused). File names are cleaned; files are stored under random names.
- Files are served only to logged-in users, with `nosniff` and a sandbox policy.
- A Closed or Cancelled ticket takes no new files. Only the uploader or an admin can remove a file. Ticket uploads and removals go to the timeline.

**Users, roles and permissions (ERPNext style)** (top menu → Users, Roles)
- **Roles**: add your own roles (e.g. Store Keeper). *Admin* is a system role: every permission, always; it can't be renamed, switched off or deleted. A role can be deleted only when no user or profile has it; otherwise switch it off.
- **Role Profiles**: a named set of roles (e.g. Business Developer = Support Agent + Store Keeper). A user with the profile gets all its roles.
- **Users**: full name, email (the login), mobile, Telegram Chat ID, role profile and/or role tick boxes (Select All / Unselect All), linked engineer, active. A user gets the roles ticked **plus** the profile's roles; with several roles the rights add up.
- **Role Permission Manager**: pick a Document Type (or a Role) and tick, per role: Read, Create, Write, Delete, and the special actions (Ticket: Change status, Cancel, Close, Reopen; Customer / Holiday: Sync from ERPNext), plus **Only If Creator** (Ticket: logged by or assigned to the user; Attachment: added by the user). Ticks save at once and apply on the user's next click. Ticking Create/Write/Delete also ticks Read.
- Document types: Ticket, Attachment, Customer, Contact, Site, Zone, Asset, AMC Contract, Engineer, Skill, Ticket Category, SLA Policy, Holiday (business hours and holidays), User, Role.
- Everything is checked on the server for each request; the screens only hide buttons the user can't use. Error messages say which permission is missing and the user's roles.
- Starting setup (same rights as before): Service Coordinator and Manager: everything except User and Role. Support Agent: Ticket with Only If Creator (no Cancel / Close), read-only masters. Engineer: own tickets, Read + Change status; read customers, contacts, sites, assets. Director: Read everywhere.
- A login with no role can't log in. There is always at least one active Admin; you can't switch yourself off or remove your own Admin.
- Command line: `npm run create-user -- --username nitin --name "Nitin Jain" --admin` or `--role "Support Agent"`.


## Look & layout (phase 1 of the redesign)

- **Left sidebar** (collapsible, remembers your choice, icons + tooltips when collapsed, drawer on phones). Modules show only when your role can read them. **Settings** (admin and masters) is one entry: `/settings`.
- **Top bar:** breadcrumb, **global search** (press `/`; work orders, visits, customers, contacts incl. mobile number, sites, assets, engineers, AMC — only what your role can read in full), **+ New** (work order, service visit, engineer — by permission), notifications, user menu.
- **Company & Branding** (`/settings/company`, Admin only): company name, short name, app name, GSTIN, CIN, phone, email, website, address, brand colour (live preview), logo for light backgrounds and a logo for the dark menu (PNG/JPG/WebP/SVG, under 400 KB; SVGs with scripts are refused). Used on the sidebar, login page and customer pages. Public: `GET /api/public/branding`, `GET /api/public/branding/logo/:kind`.
- **Work Orders:** tickets are called Work Orders on every screen, message, notification and customer text. Numbers (TKT-…), web addresses, data and API names are unchanged.
- Inter font, one set of colours, cards and tables; pages load on first open (code-split).

### Home command centre (phase 2)
`/home` → *Command centre* (the other dashboards stay in the picker). `GET /api/dashboard-command?from&to&customerId&engineerId&priority&status&callType`.
- Welcome + quick actions; date presets (today, week, month, 30/90 days) or a range; customer, engineer, priority, status and service-type filters.
- 12 cards, each opens the list behind it with the same filters: total / new / open / overdue / SLA breached / chargeable work orders; scheduled, in progress, completed today, overdue visits, awaiting approval, completed-not-invoiced.
- Logged vs resolved (daily 14 days, weekly 8, monthly 6), open work orders by status and priority, engineers now (available, on site, travelling, on leave, jobs today, finished today).
- Service charges in ₹ for the range: estimated, approved, invoiced, **collected = visits marked Paid only** (part-paid counted separately, never as collected), completed not invoiced.
- Upcoming visits, overdue visits, recent work orders, pending approvals, recently updated records, my notifications. Refreshes every minute.
- New list filters behind the cards: work orders `from`, `to`, `coverage`, `overdue=1`; visits `invoice`, `completedOn`, `overdue=1`.

### Work Orders list (phase 3)
- Status bar with live counts (Open, each status, All); search; priority, SLA, coverage, category (incl. sub-categories), engineer, agent, logged date range, overdue.
- Columns: work order, customer, site, contact, subject, category, priority, coverage, service charge (₹), engineer, visit date, status, SLA, agent, last updated. Click a heading to sort (server side); drag a heading edge to resize; **Columns** shows/hides; **Views** saves filters + sort (kept on this computer, per user).
- Server-side paging (25/50/100/200). SLA is worked out only for the rows on the page, unless you filter or sort by SLA.
- Select rows → **assign to a person** (closed ones and ones you can't change are skipped and listed) or export just those.
- **Export:** Excel `.xlsx` (all matching rows, up to 10,000, company name and filters on top, ₹ format) via `GET /api/tickets/export.xlsx` (same filters, or `ids=`); **PDF** = print view with logo (browser "Save as PDF", up to 200 rows).
- Phones get cards instead of the wide table. API: `GET /api/tickets?sort&dir&pageSize&withCounts&categoryId&engineerId…`, `POST /api/tickets/bulk-assign {ids, agentId|null}`.

### Call Planner views (phase 4)
Tabs: **List · Day · Week by engineer · Month · Kanban · Map · Reschedules**.
- **Day:** engineers × hours (08:00–20:00). Drag a waiting or planned visit onto an engineer at a time (to the half hour; length = the visit's estimate, old slot, or 2 h) or onto *All day*. Same checks as the week board: skill/zone/leave warnings, overbook (with permission and reason), reschedule needs who asked + why. Overlapping visits for one engineer get a red outline; a line shows the current time; per-engineer load bar (jobs and hours).
- **Week by engineer** (dispatch board): load bar per engineer for the week and per day, jobs-per-day totals vs engineer capacity.
- **Map:** one day's visits on the map (site pins) plus, for today, engineers' live positions; list beside it; sites without a location are flagged.
- **Reschedules:** every date change with from → to, who asked (Customer / Engineer / Office), reason, who did it; counts by who asked. `GET /api/calls/reschedules?from&to&requestedBy&page`.
- Overdue alert above the views (visits past their date and not done → list).
- Visit rows now include `siteLat`, `siteLng`, `estHours`; `status=all` is accepted by the lists.

## Phase 2: Call Planner

**Service calls** (top menu → Call Planner). A service call is one planned site visit. A ticket can have several (first visit, follow-ups); AMC visits, installations, inspections and PM visits can be made without a ticket.
- Number `CALL-YYMM-####`. Types: Complaint (needs an open ticket), AMC Visit, Warranty, Installation, Inspection, Preventive Maintenance.
- **Plan a visit** on a ticket copies customer, site, contact, category, subject, priority, coverage and AMC; the ticket moves to Visit Required. Every scheduling step is written to the call timeline and the ticket timeline.
- **Statuses**: Pending Assignment → Scheduled → In Progress → Completed, plus Awaiting Material, Awaiting Approval and Cancelled. Completed needs work-done notes (and the actual charge if chargeable); Cancel needs a reason; a Completed call can be reopened within 7 days, after that plan a follow-up visit.

**Dispatch** (Schedule & Engineers tab, or drag and drop on the Dispatch Board)
- Date (today or later), optional time slot, one lead engineer and any helpers. Only Active engineers; with helpers, the lead must have "Can lead a job".
- **Max Jobs per Day**: a full day is refused unless the user has the *Overbook engineer* permission and gives a reason (logged).
- Clashing time slots, holidays and non-working days are shown and must be confirmed.
- Engineer suggestions are ranked by: available, skill level for the category's skill, same zone as the site, fewest jobs that day.

**Views**: List (search + filters: status, type, priority, coverage, engineer, zone, material, approval, date range, not scheduled), Dispatch Board (engineers × week, waiting queue, drag to schedule or move), Calendar (month), Kanban (drag between statuses; moves needing details open the call).

**Service charges** (Charges & Approval tab)
- Coverage and charge type follow the ticket rules (Warranty / AMC = free; Chargeable = Visit charge or Quoted). Overriding coverage needs a reason (logged).
- Charge lines: Visit charge, Special service, Labour, Travel, Transportation, Material, Additional visit, Discount; qty × rate; GST % per call (default from the Rate Card). Totals: charges − discount = taxable, + GST = total estimate.
- **Rate Card** (Call Planner → Rate Card): standard rates and the default GST %, all configurable; nothing is hardcoded.
- **Customer approval**: a chargeable call can't start (In Progress) until the customer's approval is recorded (who, how, amount; attach proof under Files). Changing an approved estimate asks for approval again.
- **Billing** tab: estimated, approved and actual amounts; invoice status with the ERPNext Sales Invoice number; payment status. Invoice only after the call is Completed. Completing a call never creates an invoice by itself. The estimate is locked once invoiced.

**Permissions** (Role Permission Manager → Service Call): Read, Create, Write, Schedule / assign, Overbook engineer, Edit charges, Record customer approval, Invoice & payment, Start / complete work, Cancel, and Only If Creator (own = created or coordinates the call, or an engineer on it). New role **Accounts Team**: reads calls and handles invoice & payment.

Coming next in Phase 2/3: notifications to engineers (Telegram/WhatsApp), Map view, saved filters, ERPNext Maintenance Visit and Sales Invoice sync.

## Engineer Performance & Lystloc visit checks

**Where:** Home → Engineers dashboard → **Engineer Performance** tab; each engineer → **Performance Analytics** tab (engineers see their own from My Jobs → *My performance*); Setup → **Performance & Lystloc** (settings, Admin).

**Figures** (worked out on the server; medians, never averages; each shows its sample size; under the minimum → *Insufficient data*):

| Figure | How |
|---|---|
| Travel time | Reached − On the way (engineer's latest trip on the visit); valid 1 min–12 h |
| Response time | Reached − first assigned to the visit (kept across reschedules); valid 1 min–30 days |
| Time on site | Each left-pending day (Reached → Left) + last day (start → Completed). Last day starts at the team's Reached after the last left-pending day, or "Started" when there were none. A session without times → the visit is left out |
| First-time fix | Completed with no left-pending day, no engineer-asked reschedule, no follow-up visit (made from it, or a later visit on the same ticket). Customer/office reschedules don't count against the engineer |
| Km | Travel-allowance claims (one per engineer per visit day) — never raw GPS points |
| Jobs per working day | Completed ÷ working days: Business Hours working days minus holidays up to today (or, by setting, the days the engineer worked a visit). Leave is not known to HelpDesk Pro |

Filters: period (this/last month, month + year, date range), engineer, category, job type, visit status, verification. Cards compare with the previous period of the same length. Table by engineer × category (never mixes categories), sort, search, pages, **Export CSV**, click a row for the visits behind it (with why a visit was left out of a figure). Informational only — no ranking or targets built in.

**Visit check (Lystloc):** each engineer on each visit is **VERIFIED** (check-in within the site's geofence, default 200 m), **FLAGGED** (outside), **UNVERIFIED** (no check-in, no GPS on it, or no site pin) or **NEEDS REVIEW** (several visits that day and the location can't tell which). Matching: engineer (Lystloc ID or ERPNext Employee ID) → that day's visits (planned date, left-pending day, or in progress) → within the slot ± window (3 h) → distance. A check-out follows its check-in. One check-in → at most one visit.
- A verified check-in can fill a missing **Reached** (shown as "arrival from Lystloc"; stored separately with the reason; the engineer's own times are never changed). Check-ins never count as work started or completed.
- **Review visits** tab (Engineer Performance → Write): mark Verified / Flagged with a reason, or back to automatic; link unmatched check-ins to a visit or mark "not a visit". Every decision is written on the visit's timeline. An admin's decision is kept when matching runs again.

**Getting check-ins in** (Setup → Performance & Lystloc → source):
1. **Push** (default): `POST /api/integrations/lystloc/events`, header `X-Api-Key: <LOCATION_API_KEY>`:
   ```json
   { "events": [ { "id": "lystloc-event-id", "employeeId": "LY-17", "type": "check_in", "time": "2026-12-16T10:02:00+05:30", "latitude": 30.3165, "longitude": 78.0322, "accuracyM": 12 } ] }
   ```
   `type`: check_in / check_out (IN/OUT also accepted). Same `id` again is ignored (no duplicates).
2. **ERPNext Employee Checkin** (where Lystloc is already synced): read every 15 min; IN/OUT, time (ERPNext local time), latitude/longitude if your HRMS has them. Optional *Device ID contains* filter to leave out biometric punches. Rows without IN/OUT are skipped, never guessed.
3. **Lystloc API directly** (recommended): set `LYSTLOC_API_KEY` in server `.env` (never in git), choose source *Lystloc API*. Every 15 min HelpDesk Pro calls `POST <LYSTLOC_API_BASE>/v1.1/checkins/day` with `{api_key, timezone, date}` for yesterday + today (JSON first, then form data — whichever Lystloc accepts). Only **site visits** (`logins[].checkins[]`) are used; the day login/logout is attendance and is ignored. `emp_id` must match the engineer's Lystloc ID or ERPNext Employee ID. *Read from Lystloc now* (up to 7 days) for back-fill.

Use one source only (Lystloc API **or** ERPNext): both at once would count the same check-in twice. If you stay on ERPNext, set *Device ID contains* = `Site Visit` so the day login is left out.

**ERPNext → sites → visit check (how the systems fit).** ERPNext is the master for customers, contacts and **sites**; HelpDesk Pro does assignment and GPS verification; Lystloc only gives engineer check-ins/positions. Nothing is created in Lystloc and nothing is written to ERPNext.
- **Sites from ERPNext Addresses** (Sync Log → *Sites (ERPNext Addresses)*, also in every scheduled sync; `ERPNEXT_SYNC_SITES=false` turns it off). One site per customer + Address (`erpnext_address_id`). Address, city, state, PIN and Active/Inactive follow ERPNext. Pin, geo-fence, zone, contact and access notes are kept as set in HelpDesk Pro. If the Address has `latitude`/`longitude` fields, they fill only a site that has no pin. A site added here earlier with the same name is linked, not duplicated. Zone = the zone whose places include the city, else the state's only zone; otherwise the address is skipped with a note in the Sync Log (add the city to a zone and sync again). PIN codes that are not 6 digits are skipped with a note.
- **Coordinator:** ticket site list shows 📍 / "no location" and the address; Assign Engineer shows the site's GPS status and each engineer's Lystloc ID (or "no Lystloc ID"); the visit page shows each engineer's **VERIFIED / FLAGGED / UNVERIFIED / NEEDS REVIEW** with distance once check-ins arrive. GPS confirms the place, never completes work.
- **Lystloc API, checked against the docs and live answers:** check-ins and day attendance work (`v1.1/checkins/day`). Live position (`v1.0/get/lt_record`) and customers (`v1.1/get/customer_details`) are refused for the current key (run `npm run lystloc:check -- <emp_id>`; separate keys can go in `LYSTLOC_LIVE_API_KEY` / `LYSTLOC_CUSTOMER_API_KEY`). The docs list no endpoint to create customers or geofences; `v1.0/task/create` (a task with location + radius for one employee) exists but is not used.

**Lystloc field attendance** (Live Map → *Attendance & site visits*, permission Live Location → Read). Needs `LYSTLOC_API_KEY`.
- Each engineer for a day: 🟢 **Present** after the day check-in, 🔴 **Checked out** after check-out, ⚪ **Absent** with neither (an old day left open shows "No check-out").
- Every **site visit**: check-in time + place → working time → check-out time + place (map link), Lystloc customer, meeting notes, and the HelpDesk visit it matched (with Verified / Flagged and distance). An open visit keeps counting ("Working").
- Read from `v1.1/checkins/day` every 5 min (today) and on *Refresh from Lystloc* (any past day).
- **Live tracking:** `v1.0/get/lt_record` every 2 min (setting *Lystloc live position every*, 0 = off) → Live Map position + address and the GPS trail. The dot next to each name is the attendance status.
- **Lystloc customers** (`v1.1/get/customer_details`, daily + *Refresh*): name, code, address, pin, who added it. Contacts (`v1.1/get/customer_contact_details`) are read when opened. Link a Lystloc customer to a HelpDesk site; optionally copy its pin to a site that has none.
- **Staff link:** Lystloc staff seen by the API, the engineer each is linked to (Lystloc ID or ERPNext Employee ID), a name suggestion and a Link button.

Check-ins are kept 400 days (setting); visits keep their check status after that. Permission: Role Permissions → **Engineer Performance** (read; write = review; own = the engineer linked to the user). Settings: Admin only.

## Map not loading ("Access blocked" tiles)

OpenStreetMap's free tile servers need the site address (Referer) with every map picture. The app now sends it (`Referrer-Policy: strict-origin-when-cross-origin`). If a map still shows "Access blocked":
- Turn off ad/tracker blockers or "privacy" extensions for the site (they strip the Referer), or try another browser.
- OpenStreetMap's servers are for light use; temporary dev addresses (Codespaces) can be blocked. On the hosted address it usually works.
- Reliable option: a tile provider with your own key in `.env` — `MAP_TILE_URL=https://api.maptiler.com/maps/streets-v2/256/{z}/{x}/{y}.png?key=YOUR_KEY` and `MAP_TILE_ATTRIBUTION=&copy; MapTiler &copy; OpenStreetMap contributors` — then restart. (MapTiler's free plan is non-commercial; Flex allows commercial use.)

## Assign Engineer (step after a ticket is logged)

Log ticket → **Assign engineer** → tell the customer on WhatsApp.
- Opens by itself after a new ticket is saved (if you may assign), or from the ticket's **+ Assign engineer** button.
- **+ Assign** one or more engineers from the list (best first: free, skill, same zone, light day; shows jobs that day). ★ = lead (first one by default); the rest are helpers. A lead must be "Can lead a job" when there are helpers.
- Visit date (Today / next days), time (whole day, morning, afternoon or set a time), visit type, a note to the engineers.
- Makes the site visit (service call) if the ticket has none, else updates its open visit. Busy day / holiday / overbook / reschedule checks are the same as the Call Planner.
- Every assigned engineer gets the job on their phone; **any one of them can start and complete it** — the visit shows *Completed … by* whoever finished it.
- Permission: Service Call → Create + Assign. *Skip for now* leaves the ticket unassigned.

## WhatsApp / Email / Call on the customer page

Icons at the top of every customer, and small ones on each contact row:
- **WhatsApp** – choose the contact (WhatsApp number, else mobile) or another number, write the text, *Open WhatsApp*.
- **Call** – opens the phone dialer with the number (`tel:`); on a computer, the calling app if any.
- **Email** – email box like ERPNext: From, To (contacts suggested), CC/BCC (▾), Subject, rich text (styles, bold/italic/underline/strike, colours, quote, code, link, picture, lists, align, indent, table), **Add Signature** (set in My Account), **Send me a copy** (BCC to your user email), **Send Read Receipt**, **Attach Document Print** (Customer Summary PDF), **Select Attachments** / **+ Add Attachment** (customer, site and ticket files; new files also kept in the customer's Attachments). Limit 20 MB.
- Everything is kept in the customer's **Communication** tab. Ticket WhatsApp messages show there too.

**Email templates** – *Template* dropdown in the email box: pick one and the subject + message are filled in (still editable). *+ New template…*, *Edit*, *Save as template*. Fields like `{{customer_name}}`, `{{contact_name}}`, `{{site_name}}`, `{{ticket_no}}`, `{{ticket_subject}}`, `{{visit_date}}`, `{{my_name}}`, `{{today}}` are filled from the customer / ticket. Shared (standard) or only for me. Five standard templates to start (visit scheduled, ticket resolved, AMC renewal, quotation follow-up, payment reminder) — Admin changes those; others change their own.

**Permission** – Setup → Roles & Permissions → **Communication**: `WhatsApp`, `Send email`, `Call (dial)`, `Read` (history). Starting rights: Manager / Service Coordinator / Support Agent all; Accounts Team email + call; Director read; Engineer call. Admin always all.

**Email setup – Microsoft 365 (it.helpdesk@dreamzcraft.net)** – sent through Microsoft Graph with an app login (no mailbox password; basic SMTP login is being switched off by Microsoft). A copy lands in the mailbox's Sent Items.
1. entra.microsoft.com → App registrations → **New registration** → name `HelpDesk Pro Mail`, single tenant → Register. Copy **Application (client) ID** and **Directory (tenant) ID**.
2. **API permissions** → Add → Microsoft Graph → **Application permissions** → `Mail.Send` → Add → **Grant admin consent**.
3. **Certificates & secrets** → New client secret (24 months) → copy the **Value** (shown once). Put a reminder to renew it.
4. Recommended: limit the app to this one mailbox (Exchange Online PowerShell, Application Access Policy / RBAC for Applications) — otherwise Mail.Send can send as any mailbox.
5. `.env`:
```
MS_TENANT_ID=<directory id>
MS_CLIENT_ID=<application id>
MS_CLIENT_SECRET=<secret value>
MAIL_FROM=Dreamzcraft IT Helpdesk <it.helpdesk@dreamzcraft.net>
```
Restart. Attachments up to 20 MB (big files go by upload session). Plain SMTP still works if the MS_* lines are empty (`SMTP_HOST`, `SMTP_USER`, `SMTP_PASS`).

## WhatsApp and customer feedback

**WhatsApp button** on every ticket (and it opens by itself right after a ticket is logged, and after Resolve):
- Message: *Ticket logged*, *Status update* (with the next visit date), *Feedback link* (once Resolved). Text can be changed before sending.
- Send to: the caller's number used on the ticket, the ticket contact, other contacts of the customer, or **Another number**.
- Opens WhatsApp (app or WhatsApp Web) with the text ready (wa.me link — no WhatsApp Business API needed). Each send is written on the ticket timeline.

**Feedback** (needed before a ticket can be Closed):
- Customer link `/f/<token>` (no login, works on any phone, once only): Service ★1-5, Overall experience ★1-5, each engineer who visited ★1-5, comment, name.
- Or staff enter what the customer said on the phone (same form on the ticket page).
- The ticket's agent gets a notification (⚠ when 2 stars or less). Reopening a ticket clears its feedback.
- Engineers dashboard "Rating" = average of that engineer's own ratings.
- The link uses `PUBLIC_URL` (e.g. `https://service.dreamzcraft.com`) — customers can open it only once the app is hosted on a public address.

## Adding values from a dropdown

Some dropdowns end with **+ Add …** so a new value can be added without leaving the form; it is selected straight away.

| Dropdown | Where | Who sees "+ Add" | Saved to |
|---|---|---|---|
| Category | New/edit ticket, new call | Ticket Category: create (Admin, Manager, Service Coordinator) | Setup → Ticket Categories |
| Sub-category | New/edit ticket (under the chosen category; takes its priority and skill) | same | Setup → Ticket Categories |
| Charge Type | Ticket (chargeable), call Charges tab | Dropdown Option: write (Admin) | Setup → Dropdown Options → Charge Type |
| Charge line type | Call Charges tab, each line | same | Setup → Dropdown Options → Charge Line Type |

Charge Type is now an editable list (migration 0023). *Free (AMC)* and *Free (Warranty)* are still set by coverage; *Visit charge* is locked (copied to the visit as its charge line).

## Home dashboards

Menu **Home** (the landing page after login; engineers still land on My Jobs). Choose a dashboard top-right (remembered on this computer); a month picker where it applies. Refreshes every minute.

| Dashboard | What it shows |
|---|---|
| **Home** (default) | Cards: total calls in the month, completed work orders, open calls, waiting for a date, visits today, new / open tickets, SLA breached. Calls by month (6 months, logged vs completed). Calls completed by each engineer. **Open calls & tickets by status** with customer, site, contact (tap to call), subject, assigned, visit date — filter chips + search. |
| **Service Calls** | Status cards, next 7 days, open by status; lists: today's visits (on the way / at site), waiting for a date, overdue, awaiting material/approval. |
| **Tickets** | Month totals (logged, resolved, SLA breached, rating), open by status / priority, top categories, by source, SLA at-risk/breached list. |
| **AMC** | Active / expiring / expired / upcoming, value of live contracts; **customer-wise AMC** table: contract, type, period, days left, value, covers, assets, PM visits done/per year, tickets (open), status — filter + search. |
| **Engineers** | Per engineer: jobs today vs limit, open, completed in month, days left pending, travel km & allowance, rating, last seen. |

Each dashboard shows only to roles that can read its records; "own" readers see only their own numbers.

## Form sidebar, comments and activity (every record page)

Ticket, Service Call, Customer, Site, Asset, AMC contract and Engineer pages have an ERPNext-style sidebar on the left (on a phone: **☰** slides it in):
- **Assigned To (+)** — assign one or more people with a note; they get a notification (bell + phone). × removes. Needs write on the record.
- **Attachments (+)** — the only place for photos, videos and documents now (the old *Files & photos* boxes and the call's *Files* tab are gone). Photo thumbnails, × to remove (same rules as before: not on a closed ticket; "own" removes only your files).
- **Comments** — the comment box sits in the sidebar under Attachments, with the latest comments below it.
- **Last edited / created** — who and when.

Comments: anyone who can open the record can write a remark (Ctrl + Enter). Edit / delete your own; Admin can delete any. People assigned get a notification.

At the bottom of the page:
- **Activity** — every change, live (refreshes every 15 s and right after any save): created, *field: old → new* (with names, not ids), assigned, files added/removed, contacts changed, customer sent the site location.

The Live Map's engineer list is now a slide panel (☰ Engineers / ✕ Hide list).

## Reschedule and multi-day visits

- **Leave for today (work pending)** — on the call page, once the work has started (In Progress) or the team pressed *Reached site*. The engineer writes why (More time needed / Customer not available / Material needed / Site not ready / Other), what was done and what is still to do. The call moves to **Reschedule Required**, the coordinator gets a notification, and the day is kept in the **Visit history**. Travel claims for that day stay.
- **📅 Reschedule** — call page, the ticket's *Site visits* list, or drag on the Dispatch Board. Moving a planned visit to another date/time (or giving a date to a *Reschedule Required* call) needs **Asked by** (Customer / Engineer / Office) and a **Reason**. No limit; every move is logged (call + ticket timeline, Visit history "Rescheduled N×"). Engineers get "Job rescheduled" with the reason.
- *Reschedule Required* calls wait in the board's **Waiting for a date** queue. Each visit day gets its own travel claim. The customer tracking page shows "Work continues on another day".

## Adding assets by hand

Assets live only in HelpDesk Pro (nothing is sent to ERPNext). Customer → **Assets → Add asset**. If the customer has no site yet, a **New site** box opens inside the asset form (name, address, city, state, PIN; zone picked from the city); save it and carry on with the asset. **+ New site…** is also in the Site list of the form.

## Zones (Setup → Zones)

- A zone has a **name**, a **state** (blank = across states, e.g. Delhi NCR) and the **cities / districts / areas** it covers.
- Site form: type the City → the zone that lists it is picked automatically (same state first). The Zone list is grouped by state, the site's state on top. **+ Add zone** there saves the new zone with the site's state and city.
- A city can be in only one zone of a state. Switch a zone off to stop new sites / engineers choosing it (existing ones keep it). **Remove** only when no site or engineer uses it.
- Permission **Zone**: Coordinator can add; Manager can add, edit and remove (Admin always).

## Maps, live tracking and travel allowance

Maps are OpenStreetMap (free, no key). Road distance comes from an OSRM server (`ROUTING_URL`); if it can't be reached, straight line × `ROAD_FACTOR` is used and marked **Estimated**. Turn-by-turn navigation opens in the Google Maps app.

**1. Site location — saved once per site**
- A site may be saved without a location. On the site page: **📨 Ask the customer for the location** makes a link (7 days, one use) with a WhatsApp button and a ready message.
- The customer opens it on the phone: **Use my current location** or **place the pin on the map** → saved on the site (source *Customer link*), the coordinator gets a notification.
- Other ways: drop/drag the pin on the site form, **My current location**, or paste a Google Maps link (short `maps.app.goo.gl` links too) or `lat, lng`.
- An engineer at the site (with a job there) can **save where they stand** (accuracy ± 150 m or better), or fix a wrong pin.

**2. Engineer trip (job page on the phone)**
- Map with the site pin, own position and the road route; distance and time; **🧭 Navigate** (Google Maps).
- **🚗 On the way** → the phone sends its position every 30 s (or 100 m), queues it without network, keeps the screen on. Coordinator gets a notification.
- **✅ Reached site** → checks the geo-fence; outside it asks "Reached anyway?" and records the distance from the pin.
- ⚠️ A web app cannot send location in the background: the engineer keeps the job page open while travelling. Lystloc covers the rest (below).

**3. Live Map (coordinators)** — every engineer's last position (App or Lystloc), state (On the way / At site / Live / Older / No signal), today's job sites, the current job and km left; click an engineer for today's jobs and the GPS **trail** of any day. Refreshes every 20 s. Permission: **Live Location** (Read).

**4. Lystloc → HelpDesk Pro** (for the developer doing the Lystloc sync)
```
POST /api/integrations/locations
X-Api-Key: <LOCATION_API_KEY>
{ "points": [ { "employeeId": "<Lystloc ID or ERPNext Employee ID>", "latitude": 30.31, "longitude": 78.03,
                "recordedAt": "2026-12-10T10:15:00+05:30", "accuracyM": 12, "speedKmh": 35 } ] }
→ { "saved": 1, "unknownEmployeeIds": [] }
```
Up to 5000 points per call; points older than 24 h or in the future are skipped; an older point never moves the marker back. Fill **Lystloc Employee ID** on each engineer.

**5. Customer tracking link** — made with every call. Call page → **📲 Customer tracking link** → WhatsApp / copy. The customer sees the visit steps (Scheduled → On the way → Reached → Work in progress → Completed), the engineer on the map **only while on the way**, ETA and road km, and a *Call Dreamzcraft* button. **Make a new link** stops the old one. The link stops 24 h after the visit ends.

**6. Travel allowance** (menu **Travel**)
- Rule: **road km from the engineer's base to the site, round trip × ₹ per km**. Base = the engineer's own base (Engineer form → *Travel base*), else the office.
- A claim is made when the engineer presses **Reached site**, and for everyone on the call when it is **Completed** (shown as *No GPS check-in* if Reached was not pressed).
- Pending claims: **Correct km** (with a reason) or **Recalculate**. Then **Approve / Reject / Mark paid** (one or many). **Download CSV** for payroll.
- **Settings** (Admin): rate per km, office name and pin, office phone. A new rate updates Pending claims.
- Permission **Travel Allowance**: Manager read/write/approve; Coordinator read/write; Accounts read/approve; Director read; Engineer reads own claims (menu *My Travel*).

GPS points are kept `LOCATION_KEEP_DAYS` (90) days.

## Dropdown Options (Admin)

**Setup → Dropdown Options** lets Admin change the choices in drop-down lists without a developer.

| Can change | Lists |
|---|---|
| Tickets | Ticket Source, Resolution Type |
| Call Planner | Call Type, Charge Type, Approval Method, Rate Unit |
| Assets / AMC | Asset Category (also skills and AMC), Asset Status, AMC Contract Type |
| Engineers / Sites | Engineer Status, State |

- **Add** a value (unique in its list, any letter case). **↑ ↓** sets the order shown in forms.
- **Rename** also changes every saved record that has the old value.
- **Hide**: new entries cannot pick it; old records keep it (and filters still find them).
- **Delete**: only when no record uses it. A list always keeps at least one visible value.
- 🔒 **Locked** values are used by program rules (e.g. Call Type *Complaint* must come from a ticket, Charge Type *Discount* is subtracted, Engineer Status *Left* is hidden from dispatch). They cannot be renamed, hidden or deleted; new values can still be added next to them.
- **Fixed lists** (shown read-only): Priority, Ticket Status, Coverage, Service Charge, SLA Status, Call Status, Material / Approval / Invoice / Payment Status, Customer Status, Site Status. These drive the workflow, so they change only with a program change.
- Permission: **Dropdown Option** (Read / Write) in Roles. No role has it by default: only Admin.
- The top bar now has a **Setup ▾** menu: Ticket Categories, SLA Policies, Rate Card, Dropdown Options, ERPNext Sync Log, Users, Roles & Permissions.

## ERPNext Sync Log

**Sync Log** in the menu shows every sync with ERPNext: Customers, Contacts and Holidays.

- **Cards** at the top: last run, last success, and "Failing for the last N runs". **Sync now** runs one of them.
- **Table**: every run with what came in (new / updated / skipped), how it started (Automatic = `npm run sync -- --every 15`, Manual = a button, Retry), who started it and how long it took. **Why?** shows the error; **Notes** shows skipped records (e.g. a contact with no valid mobile).
- **Retry**: on the newest failed run of each kind. A retry reads everything since the last good run, so older failures are covered too. A run is retried once; the old row shows "Retried: #N success".
- **One at a time**: a second run of the same kind while one is running is refused. A run stuck as Running for 30 minutes (server restart) is closed as failed so it can be retried.
- **Alerts**: when a sync starts failing, everyone with Sync Log access gets a bell / phone notification, once (not every 15 minutes). Another one when it works again.
- **Permissions** (Roles → Sync Log): Read = see the log and get alerts; Sync = Sync now and Retry. Default: Manager read + sync; Coordinator, Director, Accounts read. Admin always.
- The cron script can also sync holidays: `npm run sync -- --only holidays`.

## Notifications (in the app and on the phone)

- **Bell** (top bar): unread count and the latest notifications; tap one to open the job / ticket. **Notifications** page: all of them, mark read, and phone setup.
- **Phone pop-ups** (Web Push): HelpDesk Pro can be installed on the phone like an app (PWA). Pop-ups arrive even when the app is closed.
  - Android: open the app's https address in Chrome → ⋮ → *Install app* / *Add to Home screen* → log in → bell → *All notifications & phone setup* → **Turn on phone notifications** → *Send a test*.
  - iPhone (iOS 16.4+): Safari → Share → *Add to Home Screen* → open HelpDesk Pro from the home screen → log in → same steps.
  - Needs HTTPS (Codespaces is). A local office server needs an HTTPS certificate for phones.
  - Server keys: `npm run vapid` once, copy the two lines into `.env`, restart. Codespaces makes them automatically.
- **Who gets what** (never the person who did it):
  - Engineers on a call (the login linked to the engineer): **New job** (with date, time, place, lead / helper), **Job rescheduled**, **Job removed**, **Job updated** (priority, material, details, contact), **Note on …**, **Job cancelled** (with reason), status changes, customer approval ("work can start").
  - The call's coordinator: status changes made by others (e.g. the engineer starts or completes the work), notes, approval.
  - Ticket agent: **Ticket assigned**.
- Every notification keeps its delivery result (sent / failed / no phone). Phones that no longer exist are removed automatically.
- **My Jobs** (engineers): today's, upcoming and still-open visits on a phone-friendly page; engineers land here after login.
- Engineers get notifications only if their login is linked to the engineer (Users → Linked Engineer, or Engineer → App user).

**Sync** (`npm run sync`)
- Customers first, then contacts.
- Only records changed since the last successful run are read (with 5 minutes overlap). `--full` re-reads everything. The first run is always full.
- Every run is logged in `sync_logs` with counts and the error, if any. A failed run never moves the start point, so nothing is missed.
- Network errors and ERPNext 5xx errors are retried 3 times; a wrong API key (401/403) fails at once with a clear message.
- Contacts whose customer isn't in HelpDesk Pro yet are skipped and listed in the sync log.

**Security**
- Every API call except login and `/api/health` needs a logged-in user. Sessions are stored in PostgreSQL and last one working day (8 hours).
- Passwords are stored as bcrypt hashes. A wrong username and a wrong password get the same answer.
- Every change must carry the `X-Requested-With: HelpDeskPro` header, which another website cannot send, so cross-site requests are blocked.

## See it running from GitHub (Codespaces)

1. On this repo's GitHub page: **Code → Codespaces → Create codespace on main**.
2. Wait 3–5 minutes for the first setup (it installs, builds and loads demo data).
3. A terminal named **server** shows `HelpDesk Pro listening ... 3000`. Then open the **Ports** tab → port 3000 → globe icon.
   If you see HTTP 502, the app isn't running: open a terminal and run `npm start`.
4. Log in with **demo / demo-pass-123**.

To start it again later: GitHub → your avatar → **Your codespaces** → open it. Run tests inside it with `npm test`.

## Install on the office server (Docker)

Needs Docker with the compose plugin.

1. Get the code and settings file:
   ```bash
   git clone https://github.com/atulssng-07/zoho-desk-and-fsm-architecture.git helpdesk-pro
   cd helpdesk-pro
   cp .env.example .env
   ```
2. Edit `.env`:
   - `SESSION_SECRET`: any random text of 32+ characters (e.g. from `openssl rand -base64 48`)
   - `DB_PASSWORD`: any strong password
   - `ERPNEXT_API_KEY` and `ERPNEXT_API_SECRET` (next section)
3. Start it (database tables are created automatically):
   ```bash
   docker compose up -d --build
   ```
4. Create the first login (it asks for a password):
   ```bash
   docker compose exec web node dist/server/src/scripts/create-user.js --username nitin --name "Nitin Jain" --admin
   ```
5. First full sync:
   ```bash
   docker compose exec web node dist/server/src/scripts/sync-erpnext.js --full
   ```
6. Open `http://<server-ip>:8000` (port set by `APP_PORT`).

To see sample data before ERPNext is connected:
`docker compose exec web node dist/server/src/scripts/demo-data.js` (remove with `--remove`).

### ERPNext API key

1. In ERPNext, create a user, e.g. `helpdesk-integration@dreamzcraft.net`, with a role that can **read** Customer and Contact (no write needed).
2. Open that user → **Settings → API Access → Generate Keys**.
3. Put the key and secret in `.env`, then `docker compose up -d` again.

If contacts should live only in HelpDesk Pro (not ERPNext), set `ERPNEXT_SYNC_CONTACTS=false`.

## Developing

Needs Node.js 22+ and a PostgreSQL 16 database.

```bash
npm install
cp .env.example .env          # set DATABASE_URL and SESSION_SECRET (npm run secret)
npm run db:migrate
npm run create-user -- --username nitin --admin
npm run demo-data             # optional sample customers
npm run dev                   # API on http://localhost:3000
npm run dev:web               # screens on http://localhost:5173 (calls the API on 3000)
```

**Changing the database:** edit `server/src/db/schema.ts`, run `npm run db:generate` (writes a new SQL file in `drizzle/`), commit it, and run `npm run db:migrate`. Never edit an old migration file.

### Tests

```bash
createdb helpdesk_test        # once
TEST_DATABASE_URL=postgres://user:pass@localhost:5432/helpdesk_test npm test
```

119 tests cover login, the customer screens' API, every contact, site, zone, asset and AMC rule, and the sync, with a fake ERPNext. They run on a real PostgreSQL database, rebuilt from the migrations before every run. They refuse to run on any database whose name doesn't end in `_test`, so real data is never touched.

`npm run typecheck` checks all TypeScript.

## Project layout

```
server/src/
  config.ts              settings from .env (checked at start)
  app.ts, routes.ts      Express app and API routes
  auth/                  login, sessions, password hashing
  customers/             1.1 Customer, 1.2 Contact: rules and queries
  sites/                 1.3 Site: rules, queries, states
  zones/                 saved zone list
  assets/                1.4 Asset: rules, queries, warranty
  amc/                   1.5 AMC Contract: rules, status, renewal
  engineers/             1.6 Engineer and Skill master
  ticket-categories/     1.7 Ticket Category
  sla/                   1.8 SLA Policy, business hours, holidays, SLA clock
  tickets/               1.9 Ticket and 1.11 timeline: rules, coverage, SLA, status moves
  attachments/           1.12 Attachments: type checks, storage, download
  calls/                 Phase 2 Call Planner: calls, dispatch, charges, approval, billing, rate card
  notifications/         in-app notifications and phone push (Web Push)
  users/                 1.13 Users, roles, role profiles; auth/permissions.ts = document types, actions, checks
  erpnext/               ERPNext API client and sync
  db/schema.ts           all tables (Drizzle)
  lib/phone.ts           Indian mobile number rules
  scripts/               migrate, create-user, demo-data, sync-erpnext
server/tests/            Vitest + Supertest
drizzle/                 SQL migrations (generated, committed)
web/src/                 React screens (Vite); web/src/pages/customer/ = the customer tabs
```

## API

| Method | Path | What |
| --- | --- | --- |
| POST | `/api/auth/login` | `{username, password}` |
| POST | `/api/auth/logout` | |
| GET | `/api/auth/me` | logged-in user |
| GET | `/api/customers?q=&status=&page=` | list, 25 per page |
| GET | `/api/customers/:id` | customer + contacts + sites + counts for the tabs |
| POST | `/api/customers/:id/contacts` | add contact (422 with `fields` on errors) |
| PUT | `/api/customers/:id/contacts/:contactId` | edit contact (409 if from ERPNext) |
| DELETE | `/api/customers/:id/contacts/:contactId` | remove (soft delete) |
| POST | `/api/customers/:id/contacts/:contactId/primary` | make primary |
| GET | `/api/sites?q=&zoneId=&status=&customerId=&page=` | all sites, 25 per page |
| GET | `/api/zones` | saved zones, A–Z |
| POST | `/api/zones` | add a zone `{name}` |
| GET | `/api/customers/:id/sites/:siteId` | one site |
| POST | `/api/customers/:id/sites` | add site |
| PUT | `/api/customers/:id/sites/:siteId` | edit site |
| DELETE | `/api/customers/:id/sites/:siteId` | remove (soft delete; 409 if contacts linked) |
| GET | `/api/assets?q=&customerId=&siteId=&category=&status=&warranty=in\|expired\|none&page=` | all assets, 25 per page |
| GET | `/api/customers/:id/assets/:assetId` | one asset + warranty status, parent, children |
| POST | `/api/customers/:id/assets` | add asset |
| PUT | `/api/customers/:id/assets/:assetId` | edit asset |
| DELETE | `/api/customers/:id/assets/:assetId` | remove (soft delete; 409 if child assets) |
| GET | `/api/customers/:id/sites/:siteId/assets` | a site's assets (parent choices) |
| GET | `/api/customers/:id/amc` | the customer's AMC contracts with status |
| GET | `/api/customers/:id/amc/:amcId` | one contract + sites + covered assets |
| POST | `/api/customers/:id/amc` | add contract (`isDraft` true/false) |
| PUT | `/api/customers/:id/amc/:amcId` | edit / make active |
| DELETE | `/api/customers/:id/amc/:amcId` | remove (Drafts only) |
| POST | `/api/customers/:id/amc/:amcId/renew` | create the Draft renewal |
| POST | `/api/customers/:id/amc/:amcId/link-assets` | link matching unlinked assets |
| GET | `/api/customers/:id/amc-options` | contracts an asset can be linked to |
| GET | `/api/engineers` | list (`q`, `zoneId`, `skillId`, `status`, `canLead`, `page`) |
| GET | `/api/engineers/:id` | one engineer + skills |
| POST | `/api/engineers` | add engineer with `skills: [{skillId, level}]` |
| PUT | `/api/engineers/:id` | edit (skills list is replaced) |
| DELETE | `/api/engineers/:id` | remove (soft delete) |
| GET | `/api/skills` | skill master with engineer counts |
| POST | `/api/skills` · PUT `/api/skills/:id` | add / edit skill |
| GET | `/api/user-options` | logins for the "App user" drop-down |
| GET | `/api/ticket-categories` | all categories, each followed by its sub-categories |
| GET | `/api/ticket-categories/:id` | one category |
| POST | `/api/ticket-categories` · PUT `/api/ticket-categories/:id` | add / edit (`parentId` null = top level) |
| GET | `/api/sla-policies` | policies with their P1–P4 rows |
| GET | `/api/sla-policies/:id` | one policy |
| POST | `/api/sla-policies` · PUT `/api/sla-policies/:id` | add / edit (`rules` = 4 rows) |
| GET | `/api/sla/due` | due times: `priority`, `start` (India time), `policyId` (blank = default) |
| GET · PUT | `/api/business-hours` | the 7 weekdays |
| GET | `/api/holidays?year=2026` | holidays of a year |
| POST · DELETE | `/api/holidays`, `/api/holidays/:id` | add / remove a holiday |
| POST | `/api/holidays/sync-erpnext` | read the ERPNext Holiday List(s) |
| GET | `/api/tickets` | list (`q`, `status` = a status / open / closed, `priority`, `sla`, `customerId`, `siteId`, `agentId`, `page`) |
| GET | `/api/tickets/find-customer?q=` | customers by name, contact mobile or site |
| POST | `/api/tickets/coverage` | coverage, AMC options and warranty assets for the form |
| GET | `/api/tickets/:id` | ticket with assets, SLA, timeline, allowed moves |
| POST | `/api/tickets` | log a ticket (409 with `duplicates` unless `confirmDuplicate`) |
| PUT | `/api/tickets/:id` | edit an open / resolved ticket |
| POST | `/api/tickets/:id/status` | move status (`status`, `note`, `resolutionType`, `resolutionNotes`) |
| POST | `/api/tickets/:id/feedback` | customer feedback (`rating` 1–5, `comment`) |
| POST | `/api/tickets/:id/activities` | add a note / call / WhatsApp / email to the timeline |
| GET | `/api/attachments?refModule=Ticket&refId=1` | files of a record |
| POST | `/api/attachments?refModule=…&refId=…` | upload: file as the body, `X-File-Name` and `X-Caption` headers (URL-encoded) |
| GET | `/api/attachments/:id/file` | view / download |
| DELETE | `/api/attachments/:id` | remove (uploader or admin) |
| GET · POST | `/api/users` | users (Admin) |
| PUT | `/api/users/:id` | edit user, role, linked engineer (Admin) |
| POST | `/api/users/:id/password` | set a new password (Admin) |
| POST | `/api/auth/password` | change my own password |
| GET · POST · PUT · DELETE | `/api/roles`, `/api/role-profiles` | roles and role profiles |
| GET | `/api/permissions?doctype=Ticket` or `?roleId=3` | Role Permission Manager rows |
| PUT | `/api/permissions` | save one row: `roleId`, `doctype`, `actions`, `onlyIfOwner` |
| GET | `/api/permissions/doctypes` | document types and their actions |
| GET | `/api/calls` | Call Planner list (filters as on screen, `page`, `pageSize`) |
| GET | `/api/calls/board?from=&to=&zoneId=` | Dispatch Board: engineers, calls, waiting queue |
| GET | `/api/calls/:id` | call with engineers, charges, timeline, allowed moves |
| GET | `/api/calls/:id/suggest?date=` | engineers ranked for the call |
| POST · PUT | `/api/calls`, `/api/calls/:id` | create (`ticketId` or customer/site/category), edit details |
| PUT | `/api/calls/:id/schedule` | date, slot, lead, helpers (`overbookReason`, `confirmWarnings`) |
| POST | `/api/calls/:id/status` | move status (`workDone`, `actualCharge`, `note`) |
| PUT | `/api/calls/:id/charges` | charge lines, GST, coverage override |
| POST | `/api/calls/:id/approval` | customer approval (who, method, amount) |
| PUT | `/api/calls/:id/billing` | actual charge, invoice and payment status |
| GET · POST · PUT | `/api/rate-card`, `/api/rate-card/:id`, `/api/rate-card/tax` | rate card and default GST |
| POST | `/api/customers/:id/sites/:siteId/location-request` | link for the customer to send the site location |
| GET/POST | `/api/public/site-location/:token` | customer page (no login): read / send the location |
| POST | `/api/sites/:siteId/location/device` | engineer saves the phone position as the site location |
| POST | `/api/maps/parse` | `{ text }` Google Maps link or "lat, lng" → `{ lat, lng }` |
| GET | `/api/maps/route?fromLat=&fromLng=&toLat=&toLng=` | road km, minutes and line |
| GET | `/api/calls/:id/job-map` | engineer's job map: site, base, allowance, trip |
| GET | `/api/customers/:id/communications?channel=` | communication history |
| GET/POST | `/api/customers/:id/email` | email box data / send |
| POST | `/api/customers/:id/contact-log` | note a WhatsApp or call |
| GET/POST/PUT/DELETE | `/api/email-templates[/:id]` | email templates |
| GET/PUT | `/api/my/signature` | my email signature |
| GET | `/api/performance?from&to&engineerId&categoryId&callType&status&verification` | performance cards + table |
| GET | `/api/performance/visits`, `/api/performance/export.csv`, `/api/performance/engineers/:id?month=` | drill-down, CSV, engineer 6-month trends |
| GET/PUT | `/api/performance/settings` | settings (PUT: Admin) |
| GET / PUT | `/api/performance/review`, `/api/performance/verifications/:callId/:engineerId`, `/api/performance/events/:id/link` | review queue, set check, link check-in |
| GET / POST | `/api/lystloc/attendance?date=`, `/api/lystloc/attendance/refresh` | Lystloc day attendance + site visits |
| POST | `/api/lystloc/live/refresh` | read live positions now |
| GET / PUT | `/api/lystloc/staff`, `/api/lystloc/staff/:empId` | Lystloc staff ↔ engineer link |
| GET / POST / PUT | `/api/lystloc/customers`, `/api/lystloc/customers/refresh`, `/api/lystloc/customers/:id/contacts`, `/api/lystloc/customers/:id/site` | Lystloc customers, contacts, link to site |
| POST | `/api/performance/sync-erpnext`, `/api/performance/sync-lystloc`, `/api/performance/rematch` | read ERPNext / Lystloc check-ins now (`{from, to}`), match again |
| POST | `/api/integrations/lystloc/events` | Lystloc check-ins pushed in (X-Api-Key) |
| GET/POST | `/api/tickets/:id/assign?date=` | Assign Engineer screen / send to engineers |
| GET/POST | `/api/tickets/:id/whatsapp` | numbers + ready messages / note a send on the timeline |
| GET/POST | `/api/public/feedback/:token` | customer feedback form (no login) |
| GET | `/api/dashboard`, `/api/dashboard/:key?month=YYYY-MM` | key = home, calls, tickets, amc, engineers |
| GET | `/api/records/:kind/:id/sidebar` | kind = ticket, call, customer, site, asset, amc, engineer: assigned, files, comments, activity |
| POST / DELETE | `/api/records/:kind/:id/assign`, `/assign/:userId` | `{ userIds, note }` |
| POST / PUT / DELETE | `/api/records/:kind/:id/comments`, `/comments/:commentId` | `{ body }` |
| POST | `/api/calls/:id/leave` | `{ reason, workDone, pendingWork, note }` → Reschedule Required |
| POST | `/api/calls/:id/trip` | `{ action: start \| reached \| cancel, latitude, longitude, accuracyM, confirm? }` |
| POST | `/api/my/locations` | engineer phone: `{ points: [...], callId? }` |
| POST | `/api/integrations/locations` | Lystloc push (X-Api-Key) |
| GET | `/api/live/engineers`, `/api/live/engineers/:id/trail?date=` | live map, GPS trail |
| GET / POST | `/api/calls/:id/track-link`, `/track-link/reset` | customer tracking link |
| GET | `/api/public/track/:token` | customer tracking page (no login) |
| GET/PUT | `/api/travel/settings` | rate, office, phone (PUT: Admin) |
| GET | `/api/travel/claims?from=&to=&engineerId=&status=&format=csv` | claims, totals per engineer |
| PUT | `/api/travel/claims/:id` | correct km `{ oneWayKm, reason }` |
| POST | `/api/travel/claims/:id/recalculate`, `/api/travel/claims/decide` | road km again; `{ ids, status, note }` |
| GET / POST | `/api/zones` | zones with state, locations, site and engineer counts; add `{ name, state, locations, notes }` |
| PUT / DELETE | `/api/zones/:id` | edit (also `isActive`); remove an unused zone |
| GET | `/api/options` | Dropdown Options: editable lists (with use counts) and fixed lists |
| POST | `/api/options/:listKey` | add `{ value }` |
| PUT | `/api/options/:listKey/order` | `{ ids: [...] }` in the new order |
| PUT | `/api/options/values/:id` | rename `{ value }` and/or hide/show `{ isActive }` |
| DELETE | `/api/options/values/:id` | delete an unused value |
| GET | `/api/sync/summary` | one card per sync: latest run, last success, failing runs |
| GET | `/api/sync/logs?entity=&status=&page=` | sync runs, newest first |
| POST | `/api/sync/run` | `{ entity: customers \| contacts \| holidays, full? }` |
| POST | `/api/sync/logs/:id/retry` | retry the newest failed run |
| GET | `/api/notifications?unread=1&limit=30` | my notifications and unread count |
| POST | `/api/notifications/read` | mark read: `{ ids: [...] }` or `{ all: true }` |
| GET | `/api/push/devices` | push public key and my phones |
| POST | `/api/push/subscribe`, `/api/push/unsubscribe`, `/api/push/test` | phone notifications on / off / test |
| GET | `/api/meta` | states, statuses, asset categories, AMC types, today's date |
| POST | `/api/sync/erpnext` | "Sync now" |
| GET | `/api/sync/erpnext/latest` | last sync per entity |
| GET | `/api/health` | open; checks the database |

## Next

- Module 1.10 Diagnostic Questions (by the in-house developer), then Phase 2 (Call Planner).
