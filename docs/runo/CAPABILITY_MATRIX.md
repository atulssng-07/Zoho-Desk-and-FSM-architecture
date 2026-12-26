# Runo Capability-to-Endpoint Matrix (Official OpenAPI v1.10.0)

**Source verified:** `https://docs.runo.in/openapi.yaml` (3,848 lines, version `v1.10.0`)
**Base URL:** `https://api.runo.in/v1`
**Authentication:** `Auth-Key: <RUNO_API_KEY>` (header, raw key, no prefix)
**Company-wide rate limits:** `10 req / 10s` burst + daily quota `base + (licenses × per-license) + (Volume Packs × 5,000)` -> HTTP `429`, `statusCode: -5`.

| Capability | Official OpenAPI v1.10.0 Endpoint | HTTP Method | Status in HelpDesk Pro | Notes / Blockers |
|---|---|---|---|---|
| **Call history (historical)** | `/call/logs` | `GET` | **Foundation implemented (disabled)** | Past dates only (`YYYY-MM-DD`), max `100`/page, `isLatestOnly=false` default. Live sync disabled pending Phase 4B.3. |
| **Employee & user list** | `/user`, `/user/ids`, `/user/login/log` | `GET` | **Client implemented (disabled)** | Used for reviewed mapping into `runo_user_mappings`. Never auto-creates employees. |
| **Customer / contact list** | `/customer/list` | `GET` | **Read-only reference** | ERPNext remains authoritative master data; HelpDesk never auto-creates customer masters from Runo. |
| **Process list** | `/process` | `GET` | **Documented** | Returns configured Runo processes for scoped `processName` filtering. |
| **CRM notes / interactions / follow-ups** | `/crm/interactions`, `/crm/interaction` | `GET` / `POST` | **Write API NOT enabled** | Plan-limited endpoint (HTTP `402` / `statusCode: -6`). Requires explicit authorization & schema contract check before any write integration. |
| **CRM allocations** | `/crm/allocations`, `/crm/allocation` | `GET` / `POST` | **Not enabled** | Write endpoints excluded from read-only foundation. |
| **CRM custom fields** | `/crm/fields`, `/crm/field`, `/crm/field/{id}` | `GET` / `POST` / `PATCH` | **Not enabled** | Plan-limited endpoint (HTTP `402`). |
| **Call AI analysis** | `/call/analysis/initiate`, `/call/analysis/result/{id}` | `POST` / `GET` | **Not enabled** | Paid credits (1 credit/min). Accepts caller-supplied signed S3 `recordingUrl`; does **not** retrieve Runo recordings. |
| **WhatsApp CRM logs** | `/crm/whatsapp` | `GET` | **Not enabled** | Out of current Phase 5B scope. |
| **Outgoing click-to-call** | **NONE in OpenAPI v1.10.0** | — | **BLOCKED (no official contract)** | Cannot implement live click-to-call without official provider endpoint documentation. |
| **Call recording retrieval / playback** | **NONE in OpenAPI v1.10.0** | — | **BLOCKED (no official contract)** | `/call/analysis/initiate` consumes an external signed URL; no Runo recording-download/URL endpoint is published in v1.10.0. |
| **Real-time incoming calls / webhooks / streaming** | **NONE in OpenAPI v1.10.0** | — | **BLOCKED (no official contract)** | No webhook registration, signature verification, or real-time ringing API is published in v1.10.0. Only historical `/call/logs` (past dates) exists. |
| **Integration status & budget monitoring** | Internal `GET /api/runo/status` | `GET` | **Implemented & verified** | Gated by `Call Management: read`. Returns `{ state, configured, connected, automaticSync, lastVerifiedAt }`. |
| **Call logs / summary / mappings (local DB)** | Internal `GET /api/runo/calls`, `/api/runo/summary`, `/api/runo/mappings` | `GET` | **Implemented (read-only)** | Backend row-level isolation via `runo_user_mappings.user_id`. Admin sees all; mapped employee sees own calls only; unmapped sees empty set. |
