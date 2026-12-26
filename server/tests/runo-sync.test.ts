import { describe, expect, it, vi } from 'vitest';
import { FixtureRunoSynchronizer, type FixtureCallSource } from '../src/runo/sync.js';
import { ControlledRunoSynchronizer } from '../src/runo/manual-sync.js';
import { validateCallPage } from '../src/runo/contract.js';
import { SharedRunoBudget } from '../src/runo/budget.js';
import { pool, makeContact, makeCustomer } from './helpers.js';
import { assertTestDatabase } from './test-db.js';

const record = (n: number) => ({ callId: `fixture-${n}`, callerId: 'unmapped', phoneNumber: '9876543210',
  startTime: 1798156800 + n, createdAt: 1798156800 + n, duration: 20, type: 'incoming', customerId: null, status: null, tag: null });
const envelope = (data: unknown[], total = data.length, page = 1) => ({ statusCode: 0, message: 'fixture', data: { metadata: [{ total, page }], data } });
const policy = { evidence: 'synthetic-fixture-only', keyFor: (call: { callId?: string }) => call.callId ?? null };
const fixture = (callLogs: FixtureCallSource['callLogs']): FixtureCallSource => ({ kind: 'synthetic-fixture', callLogs });

describe('Runo fixture synchronization on isolated PostgreSQL', () => {
  it('imports valid records, rejects malformed/missing IDs and preserves ambiguous matches', async () => {
    const a = await makeCustomer(); const b = await makeCustomer();
    await makeContact(a.id, { mobile: '9876543210' }); await makeContact(b.id, { mobile: '9876543210' });
    const source = fixture(async () => envelope([record(1), { ...record(2), duration: -1 }, { ...record(3), callId: undefined }]));
    const result = await new FixtureRunoSynchronizer(pool, source, policy).syncDate('2026-12-24');
    expect(result).toMatchObject({ imported: 1, rejected: 2, ambiguous: 1, unmappedEmployees: 1 });
    expect(result.rejectionReasons).toMatchObject({ 'duration:too_small': 1, 'callId:unverified': 1 });
    const rows = await pool.query('select customer_id, contact_id, engineer_id, contact_match_status from runo_call_logs');
    expect(rows.rows).toEqual([{ customer_id: null, contact_id: null, engineer_id: null, contact_match_status: 'ambiguous' }]);
  });

  it('recovers a page checkpoint after a source failure and is idempotent on replay', async () => {
    const first = Array.from({ length: 100 }, (_, n) => record(n));
    let fail = true;
    const source = fixture(async (_date, page) => {
      if (page === 2 && fail) { fail = false; throw new Error('secret source response'); }
      return page === 1 ? envelope(first, 101, 1) : envelope([record(100)], 101, 2);
    });
    const sync = new FixtureRunoSynchronizer(pool, source, policy);
    await expect(sync.syncDate('2026-12-24')).rejects.toMatchObject({ code: 'source' });
    const state = await pool.query('select current_page, last_error_code from runo_sync_state');
    expect(state.rows).toEqual([{ current_page: 2, last_error_code: 'source' }]);
    expect(await sync.syncDate('2026-12-24')).toMatchObject({ pages: 1, imported: 1 });
    expect(await sync.syncDate('2026-12-24')).toMatchObject({ pages: 0, imported: 0 });
    expect((await pool.query('select count(*)::int as count from runo_call_logs')).rows[0]?.count).toBe(101);
  });

  it('rolls back conflicting identities without advancing the checkpoint', async () => {
    const source = fixture(async () => envelope([record(1), { ...record(1), duration: 99 }]));
    await expect(new FixtureRunoSynchronizer(pool, source, policy).syncDate('2026-12-24')).rejects.toMatchObject({ code: 'conflict' });
    expect((await pool.query('select count(*)::int as count from runo_call_logs')).rows[0]?.count).toBe(0);
    expect((await pool.query('select current_page, last_error_code from runo_sync_state')).rows[0]).toMatchObject({ current_page: null, last_error_code: 'conflict' });
  });

  it('blocks concurrent synchronization for the same process', async () => {
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const source = fixture(async () => { started(); await gate; return envelope([record(1)]); });
    const first = new FixtureRunoSynchronizer(pool, source, policy).syncDate('2026-12-24');
    await ready;
    await expect(new FixtureRunoSynchronizer(pool, source, policy).syncDate('2026-12-24')).rejects.toMatchObject({ code: 'busy' });
    release(); await first;
  });

  it('keeps a missing identity gate closed outside an explicit fixture policy', async () => {
    const source = fixture(async () => envelope([record(1)]));
    await expect(new FixtureRunoSynchronizer(pool, source, { evidence: '', keyFor: () => 'invented' }).syncDate('2026-12-24'))
      .rejects.toMatchObject({ code: 'identity' });
  });

  it('rejects an invalid later page without discarding the completed first page', async () => {
    const first = Array.from({ length: 100 }, (_, n) => record(n));
    const source = fixture(async (_date, page) => page === 1 ? envelope(first, 101, 1) : envelope([record(100)], 101, 1));
    await expect(new FixtureRunoSynchronizer(pool, source, policy).syncDate('2026-12-24')).rejects.toMatchObject({ code: 'source' });
    expect((await pool.query('select count(*)::int as count from runo_call_logs')).rows[0]?.count).toBe(100);
    expect((await pool.query('select current_page from runo_sync_state')).rows[0]?.current_page).toBe(2);
  });

  it('detects identical source duplicates without adding another call', async () => {
    const source = fixture(async () => envelope([record(1), record(1)]));
    expect(await new FixtureRunoSynchronizer(pool, source, policy).syncDate('2026-12-24')).toMatchObject({ imported: 1, duplicates: 1 });
  });

  it('detects the same source identity repeated on a later page', async () => {
    const first = Array.from({ length: 100 }, (_, n) => record(n));
    const source = fixture(async (_date, page) => page === 1 ? envelope(first, 101, 1) : envelope([record(0)], 101, 2));
    expect(await new FixtureRunoSynchronizer(pool, source, policy).syncDate('2026-12-24')).toMatchObject({ pages: 2, imported: 100, duplicates: 1 });
    expect((await pool.query('select count(*)::int as count from runo_call_logs')).rows[0]?.count).toBe(100);
  });

  it('recovers an expired lease and completes synchronization', async () => {
    await pool.query(`INSERT INTO runo_sync_state (process_name, lease_token, lease_until)
      VALUES ('all', 'expired-owner', clock_timestamp() - interval '1 minute')`);
    const result = await new FixtureRunoSynchronizer(pool, fixture(async () => envelope([record(1)])), policy).syncDate('2026-12-24');
    expect(result).toMatchObject({ pages: 1, imported: 1 });
    const state = (await pool.query(`SELECT lease_token, lease_until, to_char(last_completed_date, 'YYYY-MM-DD') AS last_completed_date FROM runo_sync_state WHERE process_name='all'`)).rows[0];
    expect(state).toEqual({ lease_token: null, lease_until: null, last_completed_date: '2026-12-24' });
  });

  it('rejects a stale lease_token, rolls back page writes, and preserves the new owner lease', async () => {
    let release!: () => void;
    let started!: () => void;
    const gate = new Promise<void>((resolve) => { release = resolve; });
    const ready = new Promise<void>((resolve) => { started = resolve; });
    const source = fixture(async () => { started(); await gate; return envelope([record(1)]); });
    const sync = new FixtureRunoSynchronizer(pool, source, policy).syncDate('2026-12-24');
    await ready;
    await pool.query(`UPDATE runo_sync_state SET lease_token='new-owner', lease_until=clock_timestamp() + interval '5 minutes' WHERE process_name='all'`);
    release();
    await expect(sync).rejects.toMatchObject({ code: 'busy' });
    expect((await pool.query('SELECT count(*)::int AS count FROM runo_call_logs')).rows[0]?.count).toBe(0);
    const state = (await pool.query(`SELECT lease_token FROM runo_sync_state WHERE process_name='all'`)).rows[0];
    expect(state?.lease_token).toBe('new-owner');
  });

  it('links an unambiguous contact while preserving an unmapped employee', async () => {
    const customer = await makeCustomer(); const contact = await makeContact(customer.id, { mobile: '9876543210' });
    await new FixtureRunoSynchronizer(pool, fixture(async () => envelope([record(1)])), policy).syncDate('2026-12-24');
    const row = (await pool.query('select customer_id, contact_id, engineer_id, contact_match_status from runo_call_logs')).rows[0];
    expect(Number(row?.customer_id)).toBe(customer.id);
    expect(Number(row?.contact_id)).toBe(contact.id);
    expect(row).toMatchObject({ engineer_id: null, contact_match_status: 'matched' });
  });

  it('persists bounded controlled manual sync, replays idempotently, and releases its lease', async () => {
    const source = { callLogs: async (_date: string, page: number) => validateCallPage(envelope([record(1)], 1, page), page) };
    const sync = new ControlledRunoSynchronizer(source, policy, pool);
    const first = await sync.run({ enabled: true, date: '2026-12-24', maxPages: 1, maxRequests: 1, dryRun: false });
    expect(first).toMatchObject({ pages: 1, requestsUsed: 1, imported: 1, completedDate: true, dryRun: false });
    const replay = await sync.run({ enabled: true, date: '2026-12-24', maxPages: 1, maxRequests: 1, dryRun: false });
    expect(replay).toMatchObject({ pages: 0, requestsUsed: 0, imported: 0, completedDate: true });
    const state = (await pool.query(`SELECT lease_token, lease_until, to_char(last_completed_date, 'YYYY-MM-DD') AS last_completed_date FROM runo_sync_state WHERE process_name='all'`)).rows[0];
    expect(state).toEqual({ lease_token: null, lease_until: null, last_completed_date: '2026-12-24' });
  });
});

describe('Shared company-wide PostgreSQL request budget', () => {
  it('atomically enforces a burst window across instances', async () => {
    const a = new SharedRunoBudget(pool, 'fixture-account', 100, 5, 2);
    const b = new SharedRunoBudget(pool, 'fixture-account', 100, 5, 2);
    const outcomes = await Promise.allSettled([a.acquire(), b.acquire(), a.acquire()]);
    expect(outcomes.filter((x) => x.status === 'fulfilled')).toHaveLength(2);
    expect(outcomes.filter((x) => x.status === 'rejected')).toHaveLength(1);
    expect((await pool.query('select count(*)::int as count from runo_api_reservations')).rows[0]?.count).toBe(2);
  });

  it('reserves daily headroom and shares 429 cooldown', async () => {
    const a = new SharedRunoBudget(pool, 'fixture-account', 3, 1);
    const b = new SharedRunoBudget(pool, 'fixture-account', 3, 1);
    await a.acquire(); await b.acquire();
    await expect(a.acquire()).rejects.toMatchObject({ kind: 'quota' });
    await b.noteRateLimit(30);
    await expect(a.acquire()).rejects.toMatchObject({ kind: 'quota' });
  });

  it('fails closed if the shared budget is unavailable', async () => {
    const bad = new SharedRunoBudget({ connect: vi.fn(async () => { throw new Error('secret database message'); }) } as unknown as typeof pool, 'fixture-account', 10, 1);
    await expect(bad.acquire()).rejects.toMatchObject({ kind: 'quota', message: 'Runo shared request budget is unavailable.' });
  });

  it('enforces a minimum 10 percent daily quota headroom even when configured headroom is zero', async () => {
    const budget = new SharedRunoBudget(pool, 'headroom-account', 10, 0, 10);
    for (let i = 0; i < 9; i++) await budget.acquire();
    await expect(budget.acquire()).rejects.toMatchObject({ kind: 'quota' });
    expect((await pool.query(`SELECT count(*)::int AS count FROM runo_api_reservations WHERE account_key='headroom-account'`)).rows[0]?.count).toBe(9);
  });

  it('rejects unconfigured account quotas and overlarge burst limits', () => {
    expect(() => new SharedRunoBudget(pool, 'fixture-account', 0, 0)).toThrow();
    expect(() => new SharedRunoBudget(pool, 'fixture-account', 10, 0, 11)).toThrow();
  });
});

describe('Generic test database guard', () => {
  it('accepts other restricted developers or CI database names, without accepting production names', () => {
    expect(assertTestDatabase('postgres://helpdesk_ci_test:placeholder@localhost:5432/helpdesk_ci_test').databaseName).toBe('helpdesk_ci_test');
    expect(() => assertTestDatabase('postgres://helpdesk:placeholder@localhost:5432/helpdesk')).toThrow();
    expect(() => assertTestDatabase('postgres://postgres:placeholder@localhost:5432/helpdesk_ci_test')).toThrow();
  });
});
