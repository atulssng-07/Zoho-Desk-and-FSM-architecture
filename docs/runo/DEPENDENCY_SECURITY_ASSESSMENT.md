# Dependency Security Assessment (Read-Only)

**Date:** 2026-12-25
**Worktree:** `C:\projects\helpdesk-pro.worktrees\runo-integration-phase-2-safe-foundation-impleme`
**Base Commit Comparison:** `git diff 0d8386d -- package.json package-lock.json` returned empty output (`DIFF_EXIT=0`). All findings predate the Runo integration.
**Modifications Applied:** **None** (`package.json` and `package-lock.json` unchanged; `npm audit fix --force` was not run).

---

## 1. Unique Advisories vs. `npm audit` Package Counts

`npm audit` counts **7 vulnerable package nodes** (3 production, 4 development) across **3 unique upstream security advisories**:

| Metric | Full (`npm audit`) | Production-Only (`npm audit --omit=dev`) |
|---|---|---|
| Unique advisories | **3** | **2** |
| Reported vulnerable package entries | **7** (2 high, 5 moderate, 0 critical) | **3** (2 high, 1 moderate, 0 critical) |

- **Unique advisory count = 3:** `GHSA-2756-j7rr-9464` (`unzipper`), `GHSA-w5hq-g745-h8pq` (`uuid`), `GHSA-67mh-4wv8-2f99` (`esbuild`).
- The remaining 4 npm audit entries are wrapper/parent propagation nodes (`exceljs`, `drizzle-kit`, `@esbuild-kit/esm-loader`, `@esbuild-kit/core-utils`).

---

## 2. Installed Dependency Trees (`npm ls`)

```text
helpdesk-pro@0.1.0
├─┬ drizzle-kit@0.31.11
│ ├─┬ @esbuild-kit/esm-loader@2.6.5
│ │ └─┬ @esbuild-kit/core-utils@3.3.2
│ │   └── esbuild@0.18.20       <-- affected by GHSA-67mh-4wv8-2f99 (<= 0.24.2)
│ └── esbuild@0.25.12           <-- NOT affected (> 0.24.2)
├─┬ exceljs@4.4.0
│ ├── unzipper@0.10.14          <-- affected by GHSA-2756-j7rr-9464 (<= 0.12.4)
│ └── uuid@8.3.2                <-- affected by GHSA-w5hq-g745-h8pq (< 11.1.1)
├─┬ tsx@4.23.15
│ └── esbuild@0.28.2            <-- NOT affected (> 0.24.2)
└─┬ vite@8.4.2
  └── esbuild@0.28.2 deduped    <-- NOT affected (> 0.24.2)
```

---

## 3. Detailed Advisory Analysis

### A. `GHSA-2756-j7rr-9464` — `unzipper` (High, CVSS 8.1, CWE-22)
- **Affected package / version:** `unzipper@0.10.14` (range `<= 0.12.4`)
- **Parent node:** `exceljs@4.4.0` (direct production dependency; also flagged High by propagation)
- **Exposure:** Production dependency tree (`--omit=dev`)
- **Vulnerable functionality:** Zip Slip arbitrary file write via sibling-prefix path validation bypass during archive extraction.
- **Actual repository usage (evidence):**
  - `server/src/tickets/export.ts:2,8-69` — constructs `new ExcelJS.Workbook()`, populates rows, returns `Buffer.from(await wb.xlsx.writeBuffer())`. **Write-only.**
  - `server/src/routes.ts:1441-1456` (`/serials/export.xlsx`) — constructs `new ExcelJS.Workbook()`, populates rows, returns `Buffer.from(await wb.xlsx.writeBuffer())`. **Write-only.**
  - `server/tests/permission-manager.test.ts:111-112` and `server/tests/workorders.test.ts:2,64` — test-only code.
  - Zero references to `unzipper` or `xlsx.read` anywhere in `server/src/` or `web/src/`.
- **Reachability assessment:** **Not reachable** in current production endpoints based on static search and direct inspection of both `exceljs` call sites.
- **Limitations:** Static analysis cannot rule out indirect internal calls inside `exceljs` if future code introduces `.xlsx` import/upload (`wb.xlsx.read` / `wb.xlsx.load`).
- **Compatible remediation options:**
  1. Wait for upstream `exceljs` to upgrade `unzipper` past `0.12.4`.
  2. Replace `exceljs` with a write-only `.xlsx` generator in a separate approved task.
  - Do **not** run `npm audit fix --force` (proposes breaking downgrade to `exceljs@1.7.0`).
- **Recommended mitigation:** Keep write-only usage; prohibit untrusted `.xlsx` / `.zip` ingestion with `exceljs`; schedule replacement evaluation separately.

### B. `GHSA-w5hq-g745-h8pq` — `uuid` (Moderate, CVSS 7.5, CWE-787 / CWE-1285)
- **Affected package / version:** `uuid@8.3.2` (range `< 11.1.1`)
- **Parent node:** `exceljs@4.4.0` (direct production dependency)
- **Exposure:** Production dependency tree (`--omit=dev`)
- **Vulnerable functionality:** Missing buffer bounds check in `uuid.v3` / `v5` / `v6` when a caller supplies an output `buf` argument.
- **Actual repository usage (evidence):**
  - Zero direct imports of `uuid` (`from 'uuid'` / `require('uuid')`) or calls to `.v3(`, `.v5(`, `.v6(` in `server/` or `web/`.
  - Application code uses Node's built-in `node:crypto` (`randomUUID`) where UUIDs are needed (e.g., `server/src/runo/sync.ts:1`).
- **Reachability assessment:** **Not reachable from application code**; internal `exceljs` calls during `writeBuffer()` were not dynamically traced.
- **Limitations:** Without auditing `exceljs@4.4.0`'s internal `uuid` invocation sites, internal reachability during `writeBuffer()` cannot be ruled out with 100% certainty, though no untrusted buffer/offset is passed from app code to `uuid`.
- **Compatible remediation options:**
  1. Wait for upstream `exceljs` upgrade removing `uuid@8.x`.
  2. Replace `exceljs` in a separate approved task.
- **Recommended mitigation:** Accept risk temporarily pending `exceljs` replacement or upstream fix.

### C. `GHSA-67mh-4wv8-2f99` — `esbuild` (Moderate, CVSS 5.3, CWE-346)
- **Affected package / version:** `esbuild@0.18.20` (range `<= 0.24.2`)
- **Parent nodes:** `drizzle-kit@0.31.11` -> `@esbuild-kit/esm-loader@2.6.5` -> `@esbuild-kit/core-utils@3.3.2` (direct dev dependency and two transitive wrappers)
- **Exposure:** **Development-only** (absent from `npm audit --omit=dev` and not bundled in `dist/`).
- **Note:** `drizzle-kit`'s direct `esbuild@0.25.12`, `tsx`'s `esbuild@0.28.2`, and `vite`'s `esbuild@0.28.2` are **not** affected.
- **Vulnerable functionality:** `esbuild` dev server allows any website to send requests and read responses.
- **Actual repository usage (evidence):** `drizzle-kit` is invoked only via `npm run db:generate` (`package.json:17`), which does not run an `esbuild` HTTP dev server.
- **Reachability assessment:** **Not reachable** in production or during `db:generate`.
- **Limitations:** Local developer environments running untrusted scripts via `@esbuild-kit` could still expose the old binary if invoked in serve mode.
- **Compatible remediation options:** Upgrade `drizzle-kit` when an upstream release drops `@esbuild-kit/*`. Do **not** run `npm audit fix --force` (proposes breaking downgrade to `drizzle-kit@0.18.1`).
- **Recommended mitigation:** Track upstream `drizzle-kit` release; dev-only risk acceptance pending upgrade.

---

## 4. Security Risk Acceptance Status

- **Dependency security audit:** **FAIL — pre-existing findings** (3 unique advisories / 7 audit entries; all pre-existing in `0d8386d`)
- **Development-only risk acceptance:** **ACCEPTED WITH LIMITATIONS** (strictly for local development and isolated fixture-based testing)
- **Production security acceptance:** **PENDING**
- **Production deployment approval:** **NOT GRANTED**
