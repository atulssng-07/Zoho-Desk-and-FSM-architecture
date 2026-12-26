/**
 * Controlled Phase 4B two-request read-only Runo verification script.
 * DO NOT RUN without explicit approval, confirmed account daily quota, and a persistent non-test budget DB.
 *
 * Scope:
 *   1. GET https://api.runo.in/v1/user
 *   2. Wait >= 10 seconds, then GET https://api.runo.in/v1/call/logs?date=<YYYY-MM-DD>&pageNo=1&processName=all&isLatestOnly=false
 *
 * Safety guarantees:
 *   - Uses createLiveRunoClient (HTTPS-only, origin-pinned, redirect: 'error', JSON content-type, 5 MB streamed byte cap, maxAttempts: 1).
 *   - Uses Auth-Key header verbatim per official OpenAPI v1.10.0.
 *   - Stops immediately if GET /user fails (request 2 is never sent).
 *   - Logs only sanitized counts and allowlisted rejection reason codes.
 *
 * IMPORTANT:
 *   Uses RUNO_BUDGET_DATABASE_URL (helpdesk_runo_live_budget), a dedicated persistent
 *   non-test, non-production budget store. Never uses TEST_DATABASE_URL or DATABASE_URL.
 */
import { pathToFileURL } from 'node:url';
import { createDatabase } from '../src/db/client.js';
import type { Config } from '../src/config.js';
import { SharedRunoBudget } from '../src/runo/budget.js';
import {
  assertConnectedLiveBudgetDatabase,
  assertLiveBudgetDatabase,
  CANONICAL_RUNO_ACCOUNT_KEY,
} from '../src/runo/budget-db.js';
import { RunoError, type RunoClient } from '../src/runo/client.js';
import { ControlledRunoSynchronizer } from '../src/runo/manual-sync.js';
import { createLiveRunoClient } from '../src/runo/transport.js';

const defaultSleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export function assertPastIsoDate(date: string, now = new Date()): void {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
    throw new Error('RUNO_VERIFY_DATE must be an explicitly approved past date (YYYY-MM-DD).');
  }
  const todayUtc = now.toISOString().slice(0, 10);
  if (date >= todayUtc) {
    throw new Error('RUNO_VERIFY_DATE must be strictly in the past (OpenAPI /call/logs rejects current/future dates).');
  }
}

export type LiveVerifySummary = {
  users: { step: 'GET /user'; ok: true; userCount: number };
  callLogs: {
    step: 'GET /call/logs';
    ok: true;
    date: string;
    pages: number;
    requestsUsed: number;
    duplicates: number;
    rejected: number;
    rejectionReasons: Record<string, number>;
    stoppedAtPageLimit: boolean;
    completedDate: boolean;
    persisted: false;
  };
};

/** Orchestrate exactly two read-only requests: GET /user, wait >= 10s, then GET /call/logs (dryRun). */
export async function executeTwoGetDryRun(
  client: Pick<RunoClient, 'users' | 'callLogs'>,
  date: string,
  options: { sleep?: (ms: number) => Promise<void>; now?: () => number; today?: Date } = {},
): Promise<LiveVerifySummary> {
  assertPastIsoDate(date, options.today);
  const sleep = options.sleep ?? defaultSleep;
  const now = options.now ?? Date.now;

  const startedFirst = now();
  const users = await client.users();

  const elapsed = now() - startedFirst;
  if (elapsed < 10_000) await sleep(10_000 - elapsed);

  const sync = new ControlledRunoSynchronizer(
    client,
    { evidence: 'phase-4b-dry-run-only', keyFor: (call) => call.callId ?? null },
  );
  const result = await sync.run({
    enabled: true,
    date,
    processName: 'all',
    maxPages: 1,
    maxRequests: 1,
    dryRun: true,
  });

  return {
    users: { step: 'GET /user', ok: true, userCount: users.length },
    callLogs: {
      step: 'GET /call/logs',
      ok: true,
      date: result.date,
      pages: result.pages,
      requestsUsed: result.requestsUsed,
      duplicates: result.duplicates,
      rejected: result.rejected,
      rejectionReasons: result.rejectionReasons,
      stoppedAtPageLimit: result.stoppedAtPageLimit,
      completedDate: result.completedDate,
      persisted: false,
    },
  };
}

export type StandaloneRunoVerifyConfig = {
  date: string;
  budgetDbUrl: string;
  runo: Config['runo'];
};

/**
 * Dedicated strictly-validated configuration for the standalone two-GET verifier.
 * Deliberately decoupled from application loadConfig() so business DATABASE_URL
 * and unrelated app secrets are never required or accessed.
 */
export function loadStandaloneRunoVerifyConfig(
  env: NodeJS.ProcessEnv,
  options: { today?: Date } = {},
): StandaloneRunoVerifyConfig {
  if (env.RUNO_LIVE_VERIFY_CONFIRM !== 'TWO_GET_DRY_RUN') {
    throw new Error('Missing explicit confirmation flag RUNO_LIVE_VERIFY_CONFIRM=TWO_GET_DRY_RUN.');
  }
  const date = (env.RUNO_VERIFY_DATE ?? '').trim();
  assertPastIsoDate(date, options.today);

  const budgetDbUrl = (env.RUNO_BUDGET_DATABASE_URL ?? '').trim();
  assertLiveBudgetDatabase(budgetDbUrl);

  const enabled = (env.RUNO_ENABLED ?? 'false').trim().toLowerCase() === 'true';
  if (!enabled) throw new Error('RUNO_ENABLED must be true (process-scoped only).');

  const autoSync = (env.RUNO_AUTO_SYNC ?? 'false').trim().toLowerCase() === 'true';
  if (autoSync) throw new Error('RUNO_AUTO_SYNC must remain false.');

  const apiBase = (env.RUNO_API_BASE ?? '').trim();
  if (!apiBase) throw new Error('RUNO_API_BASE is required (canonical: https://api.runo.in/v1).');
  if (apiBase !== 'https://api.runo.in/v1') {
    throw new Error('RUNO_API_BASE must match the pinned origin https://api.runo.in/v1.');
  }

  const apiKey = (env.RUNO_API_KEY ?? '').trim();
  if (!apiKey) throw new Error('RUNO_API_KEY is required.');

  const accountKey = (env.RUNO_ACCOUNT_KEY ?? '').trim();
  if (accountKey !== CANONICAL_RUNO_ACCOUNT_KEY) {
    throw new Error(`RUNO_ACCOUNT_KEY must match the canonical identifier "${CANONICAL_RUNO_ACCOUNT_KEY}".`);
  }

  const rawDaily = (env.RUNO_DAILY_REQUEST_BUDGET ?? '').trim();
  if (!/^\d+$/.test(rawDaily)) {
    throw new Error('RUNO_DAILY_REQUEST_BUDGET must be an explicitly confirmed positive integer.');
  }
  const dailyBudget = Number(rawDaily);
  if (!Number.isSafeInteger(dailyBudget) || dailyBudget <= 0) {
    throw new Error('RUNO_DAILY_REQUEST_BUDGET must be explicitly confirmed (> 0).');
  }

  const rawTimeout = (env.RUNO_TIMEOUT_SECONDS ?? '15').trim();
  const parsedTimeout = /^\d+$/.test(rawTimeout) ? Number(rawTimeout) : 15;
  const timeoutSeconds = Math.max(1, Math.min(parsedTimeout || 15, 15));

  const rawBurst = (env.RUNO_BURST_REQUEST_BUDGET ?? '10').trim();
  const parsedBurst = /^\d+$/.test(rawBurst) ? Number(rawBurst) : 10;
  const burstBudget = Math.max(1, Math.min(parsedBurst || 10, 10));

  const rawHeadroom = (env.RUNO_QUOTA_HEADROOM ?? '0').trim();
  if (!/^\d+$/.test(rawHeadroom)) {
    throw new Error('RUNO_QUOTA_HEADROOM must be a non-negative integer request count (e.g. 0; minimum 10% headroom is enforced automatically).');
  }
  const quotaHeadroom = Number(rawHeadroom);
  if (!Number.isSafeInteger(quotaHeadroom) || quotaHeadroom < 0 || quotaHeadroom >= dailyBudget) {
    throw new Error('RUNO_QUOTA_HEADROOM must be an integer >= 0 and strictly less than RUNO_DAILY_REQUEST_BUDGET.');
  }

  const usableDailyQuota = dailyBudget - Math.max(quotaHeadroom, Math.ceil(dailyBudget * 0.1));
  if (usableDailyQuota < 2) {
    throw new Error(`Insufficient usable daily allowance (${usableDailyQuota}) for a 2-GET dry run after headroom reserve.`);
  }

  return {
    date,
    budgetDbUrl,
    runo: {
      enabled: true,
      autoSync: false,
      base: apiBase.replace(/\/+$/, ''),
      apiKey,
      accountKey,
      dailyBudget,
      quotaHeadroom,
      burstBudget,
      timeoutSeconds,
      historyStartDate: '',
      overlapDays: 2,
    },
  };
}

async function main() {
  const { date, budgetDbUrl, runo } = loadStandaloneRunoVerifyConfig(process.env);

  const { pool } = createDatabase(budgetDbUrl);
  try {
    await assertConnectedLiveBudgetDatabase(pool, budgetDbUrl);
    const budget = new SharedRunoBudget(
      pool,
      runo.accountKey,
      runo.dailyBudget,
      runo.quotaHeadroom,
      runo.burstBudget,
    );
    const client = createLiveRunoClient(
      runo,
      budget,
      { authHeaderName: 'Auth-Key', maxAttempts: 1 },
    );

    const summary = await executeTwoGetDryRun(client, date);
    console.log(JSON.stringify(summary.users));
    console.log(JSON.stringify(summary.callLogs));
  } finally {
    await pool.end();
  }
}

const isDirectRun = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isDirectRun) {
  main().catch((error) => {
    if (error instanceof RunoError) {
      console.error(`Runo verification aborted (${error.kind}): ${error.message}`);
    } else {
      console.error(`Runo verification aborted: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
    process.exitCode = 1;
  });
}
