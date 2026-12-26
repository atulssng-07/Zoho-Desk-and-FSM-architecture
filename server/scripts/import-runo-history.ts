/**
 * Phase 8C — Isolated Read-Only Historical Runo Snapshot Script (Manual Only).
 *
 * SAFETY:
 *   - NEVER writes to runo_call_logs, runo_call_follow_ups, or any business table.
 *   - Does NOT bypass VerifiedIdentityPolicy (production persistence remains disabled).
 *   - Requires RUNO_SNAPSHOT_CONFIRM=SNAPSHOT_ONLY_NO_PRODUCTION_WRITE.
 *   - Enforces SharedRunoBudget on helpdesk_runo_live_budget (zero resets/bypasses).
 *   - Reads actual rolling 24h usage & cooldown before making any outbound request.
 *   - Filters locally to ONLY the target user's reviewed runo_user_id from runo_user_mappings.
 *   - Matches customers read-only via local PostgreSQL (852 customers / 762 contacts).
 *   - Writes isolated JSON snapshot OUTSIDE the Git repo (C:\projects\backups\runo-snapshots\).
 *   - Prints sanitized aggregate counts only (zero phone numbers, names, or secrets).
 */
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { and, eq } from 'drizzle-orm';
import { createDatabase } from '../src/db/client.js';
import { contacts, customers, runoUserMappings, users } from '../src/db/schema.js';
import { normalizePhone } from '../src/lib/phone.js';
import { SharedRunoBudget } from '../src/runo/budget.js';
import {
  assertConnectedLiveBudgetDatabase,
  assertLiveBudgetDatabase,
  CANONICAL_RUNO_ACCOUNT_KEY,
} from '../src/runo/budget-db.js';
import { RunoError } from '../src/runo/client.js';
import { matchExistingContact } from '../src/runo/matching.js';
import { computeSnapshotFingerprint, mergeResumedSnapshotItems, resolveSnapshotDir } from '../src/runo/snapshots.js';
import { createLiveRunoClient } from '../src/runo/transport.js';

const EXPECTED_CONFIRM = 'SNAPSHOT_ONLY_NO_PRODUCTION_WRITE';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export function mapRunoDirection(rawType: string | undefined): 'incoming' | 'outgoing' | 'missed' {
  const t = (rawType ?? '').trim().toLowerCase();
  if (t.includes('miss')) return 'missed';
  if (t.includes('out')) return 'outgoing';
  return 'incoming';
}

async function main() {
  const SNAPSHOT_DIR = resolveSnapshotDir();
  if (!SNAPSHOT_DIR) {
    throw new Error('RUNO_SNAPSHOT_DIR must be explicitly configured (outside the Git repository).');
  }
  const LEGACY_BACKUP_DIR = (process.env.RUNO_SNAPSHOT_LEGACY_DIR ?? '').trim() || `${SNAPSHOT_DIR}-legacy`;
  if (process.env.RUNO_SNAPSHOT_CONFIRM !== EXPECTED_CONFIRM) {
    throw new Error(`Missing confirmation: RUNO_SNAPSHOT_CONFIRM=${EXPECTED_CONFIRM}`);
  }
  const dbUrl = (process.env.DATABASE_URL ?? '').trim();
  const budgetDbUrl = (process.env.RUNO_BUDGET_DATABASE_URL ?? '').trim();
  if (!dbUrl) throw new Error('DATABASE_URL is required (read-only customer matching & mapping check).');
  assertLiveBudgetDatabase(budgetDbUrl);

  const apiBase = (process.env.RUNO_API_BASE ?? '').trim().replace(/\/+$/, '');
  const apiKey = (process.env.RUNO_API_KEY ?? '').trim();
  const accountKey = (process.env.RUNO_ACCOUNT_KEY ?? '').trim();
  if (apiBase !== 'https://api.runo.in/v1') throw new Error('RUNO_API_BASE must be https://api.runo.in/v1.');
  if (!apiKey) throw new Error('RUNO_API_KEY is required.');
  if (accountKey !== CANONICAL_RUNO_ACCOUNT_KEY) throw new Error(`RUNO_ACCOUNT_KEY must match "${CANONICAL_RUNO_ACCOUNT_KEY}".`);
  if ((process.env.RUNO_ENABLED ?? 'false').toLowerCase() !== 'true') throw new Error('RUNO_ENABLED must be true (process-scoped).');
  if ((process.env.RUNO_AUTO_SYNC ?? 'false').toLowerCase() === 'true') throw new Error('RUNO_AUTO_SYNC must remain false.');

  const dailyBudget = Number((process.env.RUNO_DAILY_REQUEST_BUDGET ?? '').trim());
  const quotaHeadroom = Number((process.env.RUNO_QUOTA_HEADROOM ?? '0').trim());
  const burstBudget = Number((process.env.RUNO_BURST_REQUEST_BUDGET ?? '2').trim());
  const timeoutSeconds = Number((process.env.RUNO_TIMEOUT_SECONDS ?? '15').trim());
  const maxRequests = Number((process.env.RUNO_HISTORY_MAX_REQUESTS ?? '2').trim());
  const targetUserId = Number((process.env.RUNO_TARGET_USER_ID ?? '').trim());
  const overwrite = (process.env.RUNO_SNAPSHOT_OVERWRITE ?? 'false').toLowerCase() === 'true';
  const replaceLegacy = (process.env.RUNO_SNAPSHOT_REPLACE_LEGACY ?? 'false').toLowerCase() === 'true';
  const rawDates = (process.env.RUNO_SNAPSHOT_DATES ?? process.env.RUNO_SNAPSHOT_DATE ?? '').trim();
  const today = new Date().toISOString().slice(0, 10);
  const dates = Array.from(new Set(rawDates.split(',').map((s) => s.trim()).filter(Boolean))).sort();
  if (!dates.length || dates.some((d) => !/^\d{4}-\d{2}-\d{2}$/.test(d) || d >= today)) {
    throw new Error('RUNO_SNAPSHOT_DATE or RUNO_SNAPSHOT_DATES must contain strictly past YYYY-MM-DD dates.');
  }
  if (!Number.isInteger(dailyBudget) || dailyBudget <= 0) throw new Error('RUNO_DAILY_REQUEST_BUDGET must be a positive integer.');
  if (!Number.isInteger(quotaHeadroom) || quotaHeadroom < 0 || quotaHeadroom >= dailyBudget) throw new Error('RUNO_QUOTA_HEADROOM must be a non-negative integer less than daily budget.');
  if (!Number.isInteger(burstBudget) || burstBudget < 1 || burstBudget > 10) throw new Error('RUNO_BURST_REQUEST_BUDGET must be between 1 and 10.');
  if (!Number.isInteger(timeoutSeconds) || timeoutSeconds < 5 || timeoutSeconds > 60) throw new Error('RUNO_TIMEOUT_SECONDS must be between 5 and 60.');
  if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 14) throw new Error('RUNO_HISTORY_MAX_REQUESTS must be between 1 and 14.');
  if (!Number.isInteger(targetUserId) || targetUserId <= 0) throw new Error('RUNO_TARGET_USER_ID must be a valid positive HelpDesk user ID.');

  const { db, pool } = createDatabase(dbUrl);
  const { pool: budgetPool } = createDatabase(budgetDbUrl);
  try {
    const expectedDb = (process.env.RUNO_EXPECTED_DB ?? '').trim();
    if (!expectedDb) {
      throw new Error('RUNO_EXPECTED_DB must be explicitly configured to match the target database.');
    }
    const dbCheck = await pool.query(`SELECT current_database() AS db`);
    if (String(dbCheck.rows[0]?.db) !== expectedDb) {
      throw new Error(`Refusing target database "${dbCheck.rows[0]?.db}". Expected ${expectedDb}.`);
    }
    await assertConnectedLiveBudgetDatabase(budgetPool, budgetDbUrl);

    const [targetUser] = await db
      .select({ id: users.id, isActive: users.isActive })
      .from(users)
      .where(and(eq(users.id, targetUserId), eq(users.isActive, true)))
      .limit(1);
    if (!targetUser) throw new Error(`Target HelpDesk user ID ${targetUserId} is missing or inactive.`);

    const mappingRows = await db
      .select({ runoUserId: runoUserMappings.runoUserId })
      .from(runoUserMappings)
      .where(eq(runoUserMappings.userId, targetUserId));
    if (mappingRows.length !== 1) {
      throw new Error(`Expected exactly 1 reviewed Runo mapping for user ID ${targetUserId}, found ${mappingRows.length}.`);
    }
    const targetRunoUserId = mappingRows[0]!.runoUserId;

    const reservedHeadroom = quotaHeadroom > 0 ? quotaHeadroom : Math.ceil(dailyBudget * 0.1);
    const usableDailyQuota = Math.max(0, dailyBudget - reservedHeadroom);
    const bRes = await budgetPool.query(
      `SELECT
         (SELECT count(*)::int FROM public.runo_api_reservations WHERE account_key = $1 AND reserved_at > clock_timestamp() - interval '24 hours') AS daily_used,
         (SELECT cooldown_until FROM public.runo_api_budget WHERE account_key = $1) AS cooldown_until,
         clock_timestamp() AS db_now`,
      [accountKey],
    );
    const bRow = bRes.rows[0] as { daily_used?: number; cooldown_until?: Date | string | null; db_now?: Date | string } | undefined;
    const consumedLast24h = Number(bRow?.daily_used ?? 0);
    const remainingUsable = Math.max(0, usableDailyQuota - consumedLast24h);
    const activeCooldown = bRow?.cooldown_until && bRow?.db_now && new Date(bRow.cooldown_until) > new Date(bRow.db_now);
    console.log(JSON.stringify({ step: 'budget_preflight', dailyBudget, quotaHeadroom, reservedHeadroom, usableDailyQuota, consumedLast24h, remainingUsable, activeCooldown: Boolean(activeCooldown) }));
    if (activeCooldown) throw new Error('Active Runo budget cooldown detected; aborting before any request.');
    if (remainingUsable < 1) throw new Error(`No remaining usable Runo budget (${consumedLast24h}/${usableDailyQuota} used).`);

    const budget = new SharedRunoBudget(budgetPool, accountKey, dailyBudget, quotaHeadroom, burstBudget);
    const client = createLiveRunoClient(
      { enabled: true, autoSync: false, base: apiBase, apiKey, accountKey, dailyBudget, quotaHeadroom, burstBudget, timeoutSeconds, historyStartDate: '', overlapDays: 2 },
      budget,
      { authHeaderName: 'Auth-Key', maxAttempts: 1 },
    );

    fs.mkdirSync(SNAPSHOT_DIR, { recursive: true });
    let totalRequestsUsed = 0;
    let lastRequestAt = 0;

    for (const date of dates) {
      const outPath = path.join(SNAPSHOT_DIR, `user-${targetUserId}-${date}.json`);
      type SnapshotRecord = {
        id: string;
        fingerprint: string;
        callerId: string;
        sourceDate: string;
        direction: 'incoming' | 'outgoing' | 'missed';
        phoneNumber: string;
        normalizedPhone: string | null;
        startedAt: string;
        durationSeconds: number;
        contactMatchStatus: 'matched' | 'ambiguous' | 'unmatched';
        customerId: number | null;
        customerName: string | null;
        contactName: string | null;
        sourceStatus: string | null;
        sourceTag: string | null;
      };

      const existingItems: SnapshotRecord[] = [];
      const items: SnapshotRecord[] = [];
      let startPage = 1;
      let priorPagesFetched = 0;
      let replacingLegacyFile = false;

      if (fs.existsSync(outPath) && !overwrite) {
        const existing = JSON.parse(fs.readFileSync(outPath, 'utf8')) as {
          targetRunoUserId?: string;
          complete?: boolean;
          nextPage?: number | null;
          pagesFetched?: number;
          items?: SnapshotRecord[];
        };
        const hasVerifiedIdentity = typeof existing.targetRunoUserId === 'string' && existing.targetRunoUserId.trim().length > 0;
        if (!hasVerifiedIdentity && replaceLegacy) {
          replacingLegacyFile = true;
          console.log(JSON.stringify({ step: 'snapshot_replacing_legacy', date, reason: 'missing_target_runo_user_id' }));
        } else if (existing.complete === false && typeof existing.nextPage === 'number' && existing.nextPage > 1) {
          if (!hasVerifiedIdentity || existing.targetRunoUserId !== targetRunoUserId) {
            throw new Error(`Existing incomplete snapshot for ${date} lacks matching Runo identity; refusing to resume.`);
          }
          startPage = existing.nextPage;
          priorPagesFetched = existing.pagesFetched ?? startPage - 1;
          existingItems.push(...(existing.items ?? []));
          console.log(JSON.stringify({ step: 'snapshot_resuming', date, startPage, existingRecords: existingItems.length }));
        } else {
          const reason = hasVerifiedIdentity ? 'already_complete' : 'already_present_legacy_unverified';
          console.log(JSON.stringify({ step: 'snapshot_skipped_exists', date, reason }));
          continue;
        }
      }
      if (totalRequestsUsed >= maxRequests) {
        console.log(JSON.stringify({ step: 'snapshot_stopped_budget', date, totalRequestsUsed, maxRequests }));
        break;
      }

      let dateRequestsUsed = 0;
      let skippedOtherEmployees = 0;
      let rejected = 0;
      let duplicatesRemoved = 0;
      let pageNo = startPage;
      let hasMore = true;

      while (hasMore && dateRequestsUsed < 2 && totalRequestsUsed < maxRequests) {
        const waitMs = 10_000 - (Date.now() - lastRequestAt);
        if (lastRequestAt > 0 && waitMs > 0) await sleep(waitMs);
        lastRequestAt = Date.now();
        dateRequestsUsed += 1;
        totalRequestsUsed += 1;

        const page = await client.callLogs(date, pageNo, 'all');
        rejected += page.rejected.length;
        const total = page.metadata?.total ?? 0;

        for (let i = 0; i < page.valid.length; i += 1) {
          const { call } = page.valid[i]!;
          if (call.callerId !== targetRunoUserId) {
            skippedOtherEmployees += 1;
            continue;
          }
          const startedMs = call.startTime > 1e12 ? call.startTime : call.startTime * 1000;
          const startedAt = new Date(startedMs).toISOString();
          const durationSeconds = Math.max(0, Math.round(call.duration ?? 0));
          const direction = mapRunoDirection(call.type);
          const normalized = normalizePhone(call.phoneNumber) || null;
          const extId = call.callId ?? `snap-${date}-${pageNo}-${i}`;
          const fingerprint = computeSnapshotFingerprint({
            sourceDate: date,
            externalCallId: extId,
            startedAt,
            durationSeconds,
            direction,
            phoneNumber: call.phoneNumber,
            normalizedPhone: normalized,
            runoUserId: targetRunoUserId,
          });

          const match = await matchExistingContact(db, call.phoneNumber);
          let customerName: string | null = null;
          let contactName: string | null = null;
          if (match.kind === 'matched') {
            const [cu] = await db.select({ name: customers.customerName }).from(customers).where(eq(customers.id, match.customerId)).limit(1);
            const [co] = await db.select({ name: contacts.contactName }).from(contacts).where(eq(contacts.id, match.contactId)).limit(1);
            customerName = cu?.name ?? null;
            contactName = co?.name ?? null;
          }
          items.push({
            id: extId,
            fingerprint,
            callerId: targetRunoUserId,
            sourceDate: date,
            direction,
            phoneNumber: call.phoneNumber,
            normalizedPhone: normalized,
            startedAt,
            durationSeconds,
            contactMatchStatus: match.kind,
            customerId: match.kind === 'matched' ? match.customerId : null,
            customerName,
            contactName,
            sourceStatus: call.status ?? null,
            sourceTag: call.tag ?? null,
          });
        }

        hasMore = pageNo * 100 < total;
        pageNo += 1;
      }

      const merged = mergeResumedSnapshotItems(existingItems, items, targetRunoUserId);
      const finalItems = merged.items;
      duplicatesRemoved += merged.duplicatesRemoved;
      const identityConflicts = merged.identityConflicts;

      const incoming = finalItems.filter((x) => x.direction === 'incoming').length;
      const outgoing = finalItems.filter((x) => x.direction === 'outgoing').length;
      const missed = finalItems.filter((x) => x.direction === 'missed').length;
      const totalDurationSeconds = finalItems.reduce((s, x) => s + x.durationSeconds, 0);
      const matched = finalItems.filter((x) => x.contactMatchStatus === 'matched').length;
      const ambiguous = finalItems.filter((x) => x.contactMatchStatus === 'ambiguous').length;
      const unmatched = finalItems.filter((x) => x.contactMatchStatus === 'unmatched').length;

      const complete = !hasMore;
      const pagesFetched = priorPagesFetched + dateRequestsUsed;
      const tmpPath = `${outPath}.tmp-${process.pid}-${Date.now()}`;
      fs.writeFileSync(
        tmpPath,
        JSON.stringify({
          isHistoricalSnapshot: true,
          readOnly: true,
          targetUserId,
          targetRunoUserId,
          date,
          complete,
          nextPage: complete ? null : pageNo,
          pagesFetched,
          capturedAt: new Date().toISOString(),
          duplicatesRemoved,
          identityConflicts,
          summary: { total: finalItems.length, incoming, outgoing, missed, totalDurationSeconds, matched, ambiguous, unmatched },
          items: finalItems,
        }, null, 2),
        { encoding: 'utf8', mode: 0o600 },
      );
      if (replacingLegacyFile && fs.existsSync(outPath)) {
        fs.mkdirSync(LEGACY_BACKUP_DIR, { recursive: true });
        const stamp = new Date().toISOString().replace(/[:.]/g, '-');
        const backupPath = path.join(LEGACY_BACKUP_DIR, `user-${targetUserId}-${date}-legacy-${stamp}.json`);
        fs.copyFileSync(outPath, backupPath);
      }
      fs.renameSync(tmpPath, outPath);

      console.log(JSON.stringify({
        step: 'snapshot_saved',
        date,
        complete,
        nextPage: complete ? null : pageNo,
        pagesFetched,
        requestsUsed: dateRequestsUsed,
        totalRequestsUsed,
        persistedToProductionDb: false,
        snapshotRecords: finalItems.length,
        incoming,
        outgoing,
        missed,
        totalDurationSeconds,
        matched,
        ambiguous,
        unmatched,
        duplicatesRemoved,
        identityConflicts,
        skippedOtherEmployees,
        rejected,
        stoppedEarly: hasMore,
      }));
    }
  } finally {
    await budgetPool.end().catch(() => {});
    await pool.end().catch(() => {});
  }
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  main().catch((err) => {
    if (err instanceof RunoError) {
      console.error(`SNAPSHOT_ABORTED (${err.kind}): ${err.message}`);
    } else {
      console.error(`SNAPSHOT_ABORTED: ${err instanceof Error ? err.message : 'unknown'}`);
    }
    process.exitCode = 1;
  });
}
