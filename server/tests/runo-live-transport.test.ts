import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { LocalRunoBudget, RunoError } from '../src/runo/client.js';
import { validateCallPage } from '../src/runo/contract.js';
import { ControlledRunoSynchronizer } from '../src/runo/manual-sync.js';
import { assertSafeRunoUrl, createLiveRunoClient, createRunoAuthAdapter, createRunoTransport, MAX_RUNO_RESPONSE_BYTES } from '../src/runo/transport.js';
import { assertPastIsoDate, executeTwoGetDryRun, loadStandaloneRunoVerifyConfig } from '../scripts/verify-runo-live.js';
import { SharedRunoBudget } from '../src/runo/budget.js';
import { syncRunoUserDirectory } from '../src/runo/directory.js';
import { mapRunoDirection } from '../scripts/import-runo-history.js';
import { assertReservationsForeignKey } from '../scripts/verify-runo-budget-db.js';
import {
  assertConnectedLiveBudgetDatabase,
  assertLiveBudgetDatabase,
  CANONICAL_RUNO_ACCOUNT_KEY,
} from '../src/runo/budget-db.js';
import { assertTestDatabase } from './test-db.js';

const baseSettings = (env: Record<string, string> = {}) =>
  loadConfig({
    NODE_ENV: 'test',
    DATABASE_URL: 'postgres://example:example@localhost/test_test',
    RUNO_ENABLED: 'true',
    RUNO_API_KEY: 'super-secret-fixture-key',
    RUNO_ACCOUNT_KEY: 'company-fixture',
    RUNO_DAILY_REQUEST_BUDGET: '10',
    ...env,
  }).runo;

const jsonResponse = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });

const validCall = (n = 1) => ({
  callId: `call-${n}`,
  callerId: 'user-1',
  phoneNumber: '9876543210',
  startTime: 1798156800 + n,
  createdAt: 1798156800 + n,
  duration: 30,
  type: 'incoming',
  customerId: null,
  status: 'Done',
  tag: null,
});

const callPageBody = (records: unknown[], total = records.length, page = 1) => ({
  statusCode: 0,
  message: 'ok',
  data: { metadata: [{ total, page }], data: records },
});

const policy = { evidence: 'synthetic-phase4b-test', keyFor: (call: { callId?: string }) => call.callId ?? null };

describe('Runo Phase 4B live read-only transport', () => {
  it('allows only HTTPS requests to https://api.runo.in/v1/ without credentials or fragments', () => {
    expect(assertSafeRunoUrl('https://api.runo.in/v1/user').pathname).toBe('/v1/user');
    expect(() => assertSafeRunoUrl('http://api.runo.in/v1/user')).toThrow(RunoError);
    expect(() => assertSafeRunoUrl('https://evil.example/v1/user')).toThrow(RunoError);
    expect(() => assertSafeRunoUrl('https://api.runo.in/v2/user')).toThrow(RunoError);
    expect(() => assertSafeRunoUrl('https://user:pass@api.runo.in/v1/user')).toThrow(RunoError);
    expect(() => assertSafeRunoUrl('https://api.runo.in/v1/user#frag')).toThrow(RunoError);
  });

  it('rejects non-GET methods', async () => {
    const fetchMock = vi.fn(async () => jsonResponse({}));
    const transport = createRunoTransport({ fetchImpl: fetchMock as unknown as typeof fetch });
    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) {
      await expect(transport('https://api.runo.in/v1/user', { method })).rejects.toMatchObject({ kind: 'verification' });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('sets redirect: error and rejects unexpected 3xx responses', async () => {
    const fetchMock = vi.fn(async () => new Response(null, { status: 302, headers: { location: 'https://evil.example' } }));
    const transport = createRunoTransport({ fetchImpl: fetchMock as unknown as typeof fetch });
    await expect(transport('https://api.runo.in/v1/user', { method: 'GET' })).rejects.toMatchObject({
      kind: 'contract',
      message: 'Runo returned an unexpected redirect.',
    });
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error', method: 'GET' });
  });

  it('rejects non-JSON content types on 2xx responses', async () => {
    const fetchMock = vi.fn(async () => new Response('<html>error</html>', { status: 200, headers: { 'content-type': 'text/html' } }));
    const transport = createRunoTransport({ fetchImpl: fetchMock as unknown as typeof fetch });
    await expect(transport('https://api.runo.in/v1/user', { method: 'GET' })).rejects.toMatchObject({
      kind: 'contract',
      message: 'Runo returned a non-JSON content type.',
    });
  });

  it('sanitizes timeouts and network failures without leaking secrets', async () => {
    const fetchMock = vi.fn(async () => {
      throw new Error('ECONNRESET super-secret-fixture-key +919876543210');
    });
    const transport = createRunoTransport({ fetchImpl: fetchMock as unknown as typeof fetch, timeoutMs: 1_000 });
    await expect(transport('https://api.runo.in/v1/user', { method: 'GET' })).rejects.toMatchObject({
      kind: 'transient',
      message: 'Runo request failed or timed out.',
    });
  });

  it('validates explicit auth header adapter and rejects empty credentials or header injection', () => {
    expect(() => createRunoAuthAdapter('')).toThrow(RunoError);
    expect(() => createRunoAuthAdapter('Bad Header!')).toThrow(RunoError);
    const auth = createRunoAuthAdapter('X-Runo-Key');
    expect(auth('fixture-token')).toEqual({ 'X-Runo-Key': 'fixture-token' });
    expect(() => auth('')).toThrow(RunoError);
    expect(() => auth('token\r\nX-Injected: evil')).toThrow(RunoError);
  });

  it('rejects oversized content-length responses on live transport', async () => {
    const fetchMock = vi.fn(async () => new Response('{}', {
      status: 200,
      headers: { 'content-type': 'application/json', 'content-length': '6000000' },
    }));
    const transport = createRunoTransport({ fetchImpl: fetchMock as unknown as typeof fetch });
    await expect(transport('https://api.runo.in/v1/user', { method: 'GET' })).rejects.toMatchObject({
      kind: 'contract',
      message: 'Runo response exceeded maximum allowed size.',
    });
  });

  it('rejects oversized streamed responses when Content-Length is missing or misleading', async () => {
    const makeStream = (bytes: number) => {
      const chunk = new Uint8Array(1_000_000);
      let sent = 0;
      return new ReadableStream<Uint8Array>({
        pull(controller) {
          if (sent >= bytes) { controller.close(); return; }
          const size = Math.min(chunk.byteLength, bytes - sent);
          controller.enqueue(size === chunk.byteLength ? chunk : chunk.subarray(0, size));
          sent += size;
        },
      });
    };
    const missingHeader = vi.fn(async () => new Response(makeStream(MAX_RUNO_RESPONSE_BYTES + 1), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    const transportA = createRunoTransport({ fetchImpl: missingHeader as unknown as typeof fetch });
    await expect(transportA('https://api.runo.in/v1/user', { method: 'GET' })).rejects.toMatchObject({
      kind: 'contract',
      message: 'Runo response exceeded maximum allowed size.',
    });

    const misleadingHeader = vi.fn(async () => new Response(makeStream(MAX_RUNO_RESPONSE_BYTES + 1), {
      status: 200,
      headers: { 'content-type': 'application/json', 'content-length': '100' },
    }));
    const transportB = createRunoTransport({ fetchImpl: misleadingHeader as unknown as typeof fetch });
    await expect(transportB('https://api.runo.in/v1/user', { method: 'GET' })).rejects.toMatchObject({
      kind: 'contract',
      message: 'Runo response exceeded maximum allowed size.',
    });
  });

  it('reads valid streamed JSON within the byte limit', async () => {
    const payload = new TextEncoder().encode(JSON.stringify({ statusCode: 0, message: 'ok', data: [] }));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(payload.subarray(0, 12));
        controller.enqueue(payload.subarray(12));
        controller.close();
      },
    });
    const fetchMock = vi.fn(async () => new Response(stream, {
      status: 200,
      headers: { 'content-type': 'application/json' },
    }));
    const transport = createRunoTransport({ fetchImpl: fetchMock as unknown as typeof fetch });
    const res = await transport('https://api.runo.in/v1/user', { method: 'GET' });
    expect(await res.json()).toEqual({ statusCode: 0, message: 'ok', data: [] });
  });

  it('enforces budget reservation during ControlledRunoSynchronizer dryRun via live client', async () => {
    const events: string[] = [];
    const budget = { acquire: vi.fn(async () => { events.push('budget'); }) };
    const fetchMock = vi.fn(async () => {
      events.push('fetch');
      return jsonResponse(callPageBody([validCall(1)]));
    });
    const client = createLiveRunoClient(baseSettings(), budget, {
      authHeaderName: 'X-Runo-Key',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const result = await new ControlledRunoSynchronizer(client, policy).run({
      enabled: true,
      date: '2026-12-24',
      maxPages: 1,
      maxRequests: 1,
      dryRun: true,
    });
    expect(events).toEqual(['budget', 'fetch']);
    expect(result).toMatchObject({ dryRun: true, pages: 1, requestsUsed: 1, imported: 0, completedDate: true });
  });

  it('fails closed when disabled, budget missing, zero budget, accountKey missing, or base URL mismatched', () => {
    const budget = new LocalRunoBudget(10, 5);
    expect(() => createLiveRunoClient(baseSettings({ RUNO_ENABLED: 'false' }), budget, { authHeaderName: 'X-Runo-Key' })).toThrow(/disabled/i);
    expect(() => createLiveRunoClient(baseSettings(), undefined, { authHeaderName: 'X-Runo-Key' })).toThrow(/shared budget/i);
    expect(() => createLiveRunoClient(baseSettings({ RUNO_DAILY_REQUEST_BUDGET: '0' }), budget, { authHeaderName: 'X-Runo-Key' })).toThrow(/zero/i);
    expect(() => createLiveRunoClient(baseSettings({ RUNO_ACCOUNT_KEY: '' }), budget, { authHeaderName: 'X-Runo-Key' })).toThrow(/account key/i);
    expect(() => createLiveRunoClient(baseSettings({ RUNO_API_BASE: 'https://other.example/v1' }), budget, { authHeaderName: 'X-Runo-Key' })).toThrow(/base/i);
  });

  it('reserves budget before calling fetch and defaults to maxAttempts=1 (no retries)', async () => {
    const events: string[] = [];
    const budget = {
      acquire: vi.fn(async () => { events.push('budget'); }),
      noteRateLimit: vi.fn(async () => { events.push('cooldown'); }),
    };
    const fetchMock = vi.fn(async () => {
      events.push('fetch');
      return jsonResponse({ secret: 'nope' }, 503);
    });
    const client = createLiveRunoClient(baseSettings(), budget, {
      authHeaderName: 'X-Runo-Key',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.users()).rejects.toMatchObject({ kind: 'transient' });
    expect(events).toEqual(['budget', 'fetch']);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    [401, 'auth'],
    [402, 'plan'],
    [403, 'auth'],
    [429, 'quota'],
  ] as const)('classifies HTTP %i as %s without leaking response body', async (status, kind) => {
    const budget = { acquire: vi.fn(async () => {}), noteRateLimit: vi.fn(async () => {}) };
    const fetchMock = vi.fn(async () => jsonResponse({ secret: 'do-not-leak' }, status, status === 429 ? { 'Retry-After': '45' } : {}));
    const client = createLiveRunoClient(baseSettings(), budget, {
      authHeaderName: 'X-Runo-Key',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.callLogs('2026-12-24', 1)).rejects.toMatchObject({ kind });
    if (status === 429) expect(budget.noteRateLimit).toHaveBeenCalledWith(45);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('handles malformed JSON cleanly without leaking raw body', async () => {
    const budget = { acquire: vi.fn(async () => {}) };
    const fetchMock = vi.fn(async () => new Response('not-json super-secret', { status: 200, headers: { 'content-type': 'application/json' } }));
    const client = createLiveRunoClient(baseSettings(), budget, {
      authHeaderName: 'X-Runo-Key',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    await expect(client.users()).rejects.toMatchObject({ kind: 'contract', message: 'Runo returned malformed JSON.' });
  });
});

describe('Runo Phase 4B controlled manual synchronizer (dry-run / mocked)', () => {
  it('stays disabled unless explicitly enabled', async () => {
    const source = { callLogs: vi.fn(async () => validateCallPage(callPageBody([validCall(1)]), 1)) };
    await expect(new ControlledRunoSynchronizer(source, policy).run({ enabled: false, date: '2026-12-24', dryRun: true })).rejects.toMatchObject({ code: 'disabled' });
    expect(source.callLogs).not.toHaveBeenCalled();
  });

  it('validates pages in memory in dryRun mode with zero database access and enforces maxPages', async () => {
    const firstHundred = Array.from({ length: 100 }, (_, n) => validCall(n + 1));
    const source = {
      callLogs: vi.fn(async (_date: string, page: number) =>
        page === 1
          ? validateCallPage(callPageBody(firstHundred, 120, 1), 1)
          : validateCallPage(callPageBody([validCall(101)], 120, 2), 2),
      ),
    };
    const result = await new ControlledRunoSynchronizer(source, policy).run({
      enabled: true,
      date: '2026-12-24',
      maxPages: 1,
      maxRequests: 1,
      dryRun: true,
    });
    expect(result).toMatchObject({
      dryRun: true,
      pages: 1,
      requestsUsed: 1,
      rejected: 0,
      stoppedAtPageLimit: true,
      completedDate: false,
      checkpointBlockedByInvalidRecords: false,
    });
    expect(source.callLogs).toHaveBeenCalledTimes(1);
  });

  it('flags invalid records and blocks checkpoint advancement in dryRun mode', async () => {
    const source = {
      callLogs: vi.fn(async () => validateCallPage(callPageBody([validCall(1), { ...validCall(2), duration: -5 }]), 1)),
    };
    const result = await new ControlledRunoSynchronizer(source, policy).run({
      enabled: true,
      date: '2026-12-24',
      maxPages: 1,
      maxRequests: 1,
      dryRun: true,
    });
    expect(result.rejected).toBe(1);
    expect(result.rejectionReasons).toEqual({ 'duration:too_small': 1 });
    expect(result.checkpointBlockedByInvalidRecords).toBe(true);
  });

  it('rejects conflicting identities in dryRun mode', async () => {
    const source = {
      callLogs: vi.fn(async () => validateCallPage(callPageBody([validCall(1), { ...validCall(1), duration: 99 }]), 1)),
    };
    await expect(new ControlledRunoSynchronizer(source, policy).run({
      enabled: true,
      date: '2026-12-24',
      maxPages: 1,
      maxRequests: 1,
      dryRun: true,
    })).rejects.toMatchObject({ code: 'conflict' });
  });

  it('rejects out-of-bounds maxPages and maxRequests', async () => {
    const source = { callLogs: vi.fn(async () => validateCallPage(callPageBody([]), 1)) };
    const sync = new ControlledRunoSynchronizer(source, policy);
    await expect(sync.run({ enabled: true, date: '2026-12-24', maxPages: 11, dryRun: true })).rejects.toMatchObject({ code: 'source' });
    await expect(sync.run({ enabled: true, date: '2026-12-24', maxRequests: 21, dryRun: true })).rejects.toMatchObject({ code: 'source' });
  });
});

describe('Runo Phase 4B two-GET live verifier orchestration', () => {
  it('rejects invalid, today, and future dates before any outbound call', async () => {
    const fixedToday = new Date('2026-12-25T12:00:00Z');
    expect(() => assertPastIsoDate('not-a-date', fixedToday)).toThrow(/YYYY-MM-DD/);
    expect(() => assertPastIsoDate('2026-12-25', fixedToday)).toThrow(/strictly in the past/);
    expect(() => assertPastIsoDate('2026-12-26', fixedToday)).toThrow(/strictly in the past/);
    expect(() => assertPastIsoDate('2026-12-24', fixedToday)).not.toThrow();
  });

  it('prevents the second request if GET /user fails', async () => {
    const client = {
      users: vi.fn(async () => { throw new RunoError('auth', 'Runo rejected the credential or permission.'); }),
      callLogs: vi.fn(async () => validateCallPage(callPageBody([validCall(1)]), 1)),
    };
    const sleep = vi.fn(async () => {});
    await expect(executeTwoGetDryRun(client, '2026-12-24', { sleep, today: new Date('2026-12-25T12:00:00Z') }))
      .rejects.toMatchObject({ kind: 'auth' });
    expect(client.users).toHaveBeenCalledTimes(1);
    expect(client.callLogs).not.toHaveBeenCalled();
    expect(sleep).not.toHaveBeenCalled();
  });

  it('enforces >= 10s spacing, max 2 outbound requests, and sanitized non-persisted summary', async () => {
    const events: string[] = [];
    const budget = { acquire: vi.fn(async () => { events.push('budget'); }) };
    const fetchMock = vi.fn(async (url: string) => {
      events.push(`fetch:${new URL(url).pathname}`);
      return new URL(url).pathname.endsWith('/user')
        ? jsonResponse({ statusCode: 0, message: 'ok', data: [{ userId: 'u-1', name: 'Private Name', phoneNumber: '+919876543210' }] })
        : jsonResponse(callPageBody([validCall(1)]));
    });
    const client = createLiveRunoClient(baseSettings(), budget, {
      authHeaderName: 'Auth-Key',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    const sleep = vi.fn(async () => { events.push('sleep'); });
    const summary = await executeTwoGetDryRun(client, '2026-12-24', {
      sleep,
      now: () => 100_000,
      today: new Date('2026-12-25T12:00:00Z'),
    });
    expect(events).toEqual(['budget', 'fetch:/v1/user', 'sleep', 'budget', 'fetch:/v1/call/logs']);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(sleep).toHaveBeenCalledWith(10_000);
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('Private Name');
    expect(serialized).not.toContain('9876543210');
    expect(serialized).not.toContain('super-secret-fixture-key');
    expect(summary.callLogs.persisted).toBe(false);
  });
});

describe('Runo Phase 4B.1 persistent live budget database isolation', () => {
  it('accepts only helpdesk_runo_live_budget with a dedicated least-privilege runtime role', () => {
    const target = assertLiveBudgetDatabase('postgres://helpdesk_runo_budget_app:placeholder@127.0.0.1:5432/helpdesk_runo_live_budget');
    expect(target).toEqual({
      databaseName: 'helpdesk_runo_live_budget',
      roleName: 'helpdesk_runo_budget_app',
      host: '127.0.0.1',
      port: 5432,
    });
    expect(CANONICAL_RUNO_ACCOUNT_KEY).toBe('dreamzcraft-runo-company');
  });

  it('rejects missing, test, production, and privileged budget database URLs', () => {
    expect(() => assertLiveBudgetDatabase('')).toThrow(/required/);
    expect(() => assertLiveBudgetDatabase('postgres://helpdesk_runo_phase2_test:placeholder@127.0.0.1:5432/helpdesk_runo_phase2_test')).toThrow(/test database/);
    expect(() => assertLiveBudgetDatabase('postgres://helpdesk_runo_budget_app:placeholder@127.0.0.1:5432/helpdesk')).toThrow(/helpdesk_runo_live_budget/);
    expect(() => assertLiveBudgetDatabase('postgres://postgres:placeholder@127.0.0.1:5432/helpdesk_runo_live_budget')).toThrow(/least-privilege/);
    expect(() => assertLiveBudgetDatabase('postgres://helpdesk_runo_live_budget:placeholder@127.0.0.1:5432/helpdesk_runo_live_budget')).toThrow(/least-privilege/);
  });

  it('ensures automated test guard refuses to target helpdesk_runo_live_budget', () => {
    expect(() => assertTestDatabase('postgres://helpdesk_runo_budget_app:placeholder@127.0.0.1:5432/helpdesk_runo_live_budget')).toThrow();
    expect(() => assertTestDatabase('postgres://helpdesk_runo_live_budget:placeholder@127.0.0.1:5432/helpdesk_runo_live_budget')).toThrow();
  });

  it('rejects connected budget databases with elevated privileges or business tables', async () => {
    const url = 'postgres://helpdesk_runo_budget_app:placeholder@127.0.0.1:5432/helpdesk_runo_live_budget';
    const elevatedPool = {
      query: vi.fn(async () => ({
        rows: [{
          database_name: 'helpdesk_runo_live_budget',
          role_name: 'helpdesk_runo_budget_app',
          server_port: 5432,
          rolsuper: true, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false,
        }],
      })),
    };
    await expect(assertConnectedLiveBudgetDatabase(elevatedPool as never, url)).rejects.toThrow(/verification failed/);

    const extraTablePool = {
      query: vi.fn()
        .mockResolvedValueOnce({
          rows: [{
            database_name: 'helpdesk_runo_live_budget',
            role_name: 'helpdesk_runo_budget_app',
            server_port: 5432,
            rolsuper: false, rolcreatedb: false, rolcreaterole: false, rolreplication: false, rolbypassrls: false,
          }],
        })
        .mockResolvedValueOnce({
          rows: [{ tablename: 'customers' }, { tablename: 'runo_api_budget' }, { tablename: 'runo_api_reservations' }],
        }),
    };
    await expect(assertConnectedLiveBudgetDatabase(extraTablePool as never, url)).rejects.toThrow(/only runo_api_budget and runo_api_reservations/);
  });

  it('verifies reservations foreign key semantically using scalar boolean EXISTS result', async () => {
    await expect(assertReservationsForeignKey({ query: vi.fn(async () => ({ rows: [{ fk_valid: true }] })) } as never)).resolves.toBeUndefined();
    await expect(assertReservationsForeignKey({ query: vi.fn(async () => ({ rows: [{ fk_valid: false }] })) } as never)).rejects.toThrow(/ON DELETE CASCADE FK/);
    await expect(assertReservationsForeignKey({ query: vi.fn(async () => ({ rows: [] })) } as never)).rejects.toThrow(/ON DELETE CASCADE FK/);
    await expect(assertReservationsForeignKey({ query: vi.fn(async () => ({ rows: [{ fk_valid: 'true' }] })) } as never)).rejects.toThrow(/ON DELETE CASCADE FK/);
    await expect(assertReservationsForeignKey({ query: vi.fn(async () => ({ rows: [{ fk_valid: true }, { fk_valid: true }] })) } as never)).rejects.toThrow(/ON DELETE CASCADE FK/);
  });

  it('loads standalone two-GET verifier config without requiring business DATABASE_URL', async () => {
    const validEnv: NodeJS.ProcessEnv = {
      RUNO_LIVE_VERIFY_CONFIRM: 'TWO_GET_DRY_RUN',
      RUNO_VERIFY_DATE: '2026-12-25',
      RUNO_BUDGET_DATABASE_URL: 'postgresql://helpdesk_runo_budget_app:placeholder@127.0.0.1:5432/helpdesk_runo_live_budget',
      RUNO_ENABLED: 'true',
      RUNO_AUTO_SYNC: 'false',
      RUNO_API_BASE: 'https://api.runo.in/v1',
      RUNO_API_KEY: 'fixture-key-not-live',
      RUNO_ACCOUNT_KEY: CANONICAL_RUNO_ACCOUNT_KEY,
      RUNO_DAILY_REQUEST_BUDGET: '3',
      RUNO_QUOTA_HEADROOM: '0',
      RUNO_BURST_REQUEST_BUDGET: '2',
      RUNO_TIMEOUT_SECONDS: '15',
    };
    const today = new Date('2026-12-26T00:00:00Z');
    const cfg = loadStandaloneRunoVerifyConfig(validEnv, { today });
    expect(cfg.date).toBe('2026-12-25');
    expect(cfg.runo).toMatchObject({
      enabled: true,
      autoSync: false,
      base: 'https://api.runo.in/v1',
      accountKey: CANONICAL_RUNO_ACCOUNT_KEY,
      dailyBudget: 3,
      quotaHeadroom: 0,
      burstBudget: 2,
      timeoutSeconds: 15,
    });

    // Reject fractional headroom (the exact Phase 6 bug) and report sanitized field diagnostics
    expect(() => loadStandaloneRunoVerifyConfig({ ...validEnv, RUNO_QUOTA_HEADROOM: '0.1' }, { today })).toThrow(/integer request count/);
    expect(() => new SharedRunoBudget({} as never, CANONICAL_RUNO_ACCOUNT_KEY, 3, 0.1, 2)).toThrow(/headroom/);
    expect(() => loadStandaloneRunoVerifyConfig({ ...validEnv, RUNO_DAILY_REQUEST_BUDGET: '2', RUNO_QUOTA_HEADROOM: '0' }, { today })).toThrow(/Insufficient usable daily allowance/);

    // Complete offline end-to-end execution: config -> SharedRunoBudget -> createLiveRunoClient -> executeTwoGetDryRun
    let dailyCount = 0;
    let burstCount = 0;
    const mockClient = {
      query: vi.fn(async (sqlText: string) => {
        if (sqlText.includes('AS daily')) {
          return { rows: [{ now: new Date('2026-12-26T07:00:00Z'), cooldown_until: null, burst: burstCount, daily: dailyCount }] };
        }
        if (sqlText.includes('INSERT INTO runo_api_reservations')) {
          dailyCount += 1;
          burstCount += 1;
        }
        return { rows: [], rowCount: 1 };
      }),
      release: vi.fn(),
    };
    const mockPool = { connect: vi.fn(async () => mockClient), query: mockClient.query };
    const requestedUrls: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL) => {
      requestedUrls.push(String(url));
      if (String(url).includes('/user')) {
        return jsonResponse({ statusCode: 0, message: 'Success', data: [{ userId: 'u-1', name: 'Synthetic Agent', phoneNumber: '9876543210' }] });
      }
      return jsonResponse({
        statusCode: 0,
        message: 'Success',
        data: { data: [{ callId: 'c-1', callerId: 'u-1', phoneNumber: '9876543210', startTime: 1766640000, duration: 120, type: 'incoming' }], metadata: [{ total: 1, page: 1 }] },
      });
    });

    const budget = new SharedRunoBudget(mockPool as never, cfg.runo.accountKey, cfg.runo.dailyBudget, cfg.runo.quotaHeadroom, cfg.runo.burstBudget);
    const liveClient = createLiveRunoClient(cfg.runo, budget, { authHeaderName: 'Auth-Key', maxAttempts: 1, fetchImpl: mockFetch as unknown as typeof fetch });
    const summary = await executeTwoGetDryRun(liveClient, cfg.date, { sleep: async () => {}, today });

    expect(requestedUrls).toEqual([
      'https://api.runo.in/v1/user',
      'https://api.runo.in/v1/call/logs?date=2026-12-25&pageNo=1&processName=all&isLatestOnly=false',
    ]);
    expect(dailyCount).toBe(2);
    expect(summary.users).toEqual({ step: 'GET /user', ok: true, userCount: 1 });
    expect(summary.callLogs.requestsUsed).toBe(1);
    expect(summary.callLogs.persisted).toBe(false);

    // Remaining safety rejects
    expect(() => loadStandaloneRunoVerifyConfig({ ...validEnv, RUNO_LIVE_VERIFY_CONFIRM: '' }, { today })).toThrow(/TWO_GET_DRY_RUN/);
    expect(() => loadStandaloneRunoVerifyConfig({ ...validEnv, RUNO_AUTO_SYNC: 'true' }, { today })).toThrow(/RUNO_AUTO_SYNC/);
    expect(() => loadStandaloneRunoVerifyConfig({ ...validEnv, RUNO_API_BASE: 'https://evil.example/v1' }, { today })).toThrow(/pinned origin/);
    expect(() => loadStandaloneRunoVerifyConfig({ ...validEnv, RUNO_API_KEY: '' }, { today })).toThrow(/RUNO_API_KEY/);
    expect(() => loadStandaloneRunoVerifyConfig({ ...validEnv, RUNO_ACCOUNT_KEY: 'wrong-key' }, { today })).toThrow(/canonical/);
    expect(() => loadStandaloneRunoVerifyConfig({ ...validEnv, RUNO_DAILY_REQUEST_BUDGET: '0' }, { today })).toThrow(/RUNO_DAILY_REQUEST_BUDGET/);
    expect(() => loadStandaloneRunoVerifyConfig({ ...validEnv, RUNO_BUDGET_DATABASE_URL: '' }, { today })).toThrow(/required/);
  });

  it('syncs Runo user directory via exactly one GET /v1/user with budget reservation and transactional rollback', async () => {
    let reservations = 0;
    const mockBudgetClient = {
      query: vi.fn(async (sqlText: string) => {
        if (sqlText.includes('AS daily')) {
          return { rows: [{ now: new Date('2026-12-26T08:00:00Z'), cooldown_until: null, burst: 0, daily: reservations }] };
        }
        if (sqlText.includes('INSERT INTO runo_api_reservations')) reservations += 1;
        return { rows: [], rowCount: 1 };
      }),
      release: vi.fn(),
    };
    const mockBudgetPool = { connect: vi.fn(async () => mockBudgetClient), query: mockBudgetClient.query };
    const calls: string[] = [];
    const mockFetch = vi.fn(async (url: string | URL) => {
      calls.push(String(url));
      return jsonResponse({
        statusCode: 0,
        message: 'Success',
        data: [
          { userId: 'u-1', name: 'Agent One', phoneNumber: '9800000001' },
          { userId: 'u-2', name: 'Agent Two', phoneNumber: '9800000002' },
        ],
      });
    });

    const budget = new SharedRunoBudget(mockBudgetPool as never, CANONICAL_RUNO_ACCOUNT_KEY, 4, 0, 2);
    const client = createLiveRunoClient(
      baseSettings({ RUNO_API_BASE: 'https://api.runo.in/v1', RUNO_ACCOUNT_KEY: CANONICAL_RUNO_ACCOUNT_KEY, RUNO_DAILY_REQUEST_BUDGET: '4', RUNO_QUOTA_HEADROOM: '0', RUNO_BURST_REQUEST_BUDGET: '2' }),
      budget,
      { authHeaderName: 'Auth-Key', maxAttempts: 1, fetchImpl: mockFetch as unknown as typeof fetch },
    );

    const directory = await client.users();
    expect(calls).toEqual(['https://api.runo.in/v1/user']);
    expect(reservations).toBe(1);
    expect(directory).toHaveLength(2);

    // Transactional persistence & rollback verification
    const inserted: string[] = [];
    const failingDb = {
      transaction: async (fn: (tx: unknown) => Promise<void>) => {
        const staged: string[] = [];
        const tx = {
          insert: () => ({
            values: (v: { runoUserId: string }) => ({
              onConflictDoUpdate: async () => {
                if (v.runoUserId === 'u-2') throw new Error('simulated db error');
                staged.push(v.runoUserId);
              },
            }),
          }),
        };
        await fn(tx);
        inserted.push(...staged);
      },
    };
    await expect(syncRunoUserDirectory(failingDb as never, directory)).rejects.toThrow(/simulated db error/);
    expect(inserted).toEqual([]); // rolled back cleanly — zero partial rows committed
  });

  it('maps Runo call directions accurately for isolated read-only snapshot mode', () => {
    expect(mapRunoDirection('incoming')).toBe('incoming');
    expect(mapRunoDirection('Incoming Call')).toBe('incoming');
    expect(mapRunoDirection('outgoing')).toBe('outgoing');
    expect(mapRunoDirection('missed')).toBe('missed');
    expect(mapRunoDirection('Missed Call')).toBe('missed');
    expect(mapRunoDirection(undefined)).toBe('incoming');
  });
});
