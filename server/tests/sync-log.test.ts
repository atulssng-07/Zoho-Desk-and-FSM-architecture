/** Sync Log: every run logged, failures alert once, retry, one run at a time, permissions. */
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { notifications, syncLogs } from '../src/db/schema.js';
import { STALE_MESSAGE } from '../src/erpnext/sync-log.js';
import { db, loggedIn, makeUser, testApp } from './helpers.js';

const cust = (name: string) => ({ name, customer_name: name, customer_group: 'Education', gstin: null, primary_address: null, disabled: 0, modified: '2026-12-01 10:00:00' });

async function setup(env: Record<string, string> = {}) {
  const t = testApp(env);
  await makeUser('nitin', 'test-pass-123', true, 'Admin');
  const admin = await loggedIn(t.app, 'nitin');
  await makeUser('manager', 'test-pass-123', true, 'Manager');
  const manager = await loggedIn(t.app, 'manager');
  return { ...t, admin, manager };
}

const alerts = (userId: number) => db.select().from(notifications).where(eq(notifications.userId, userId));

describe('sync log', () => {
  it('logs a failed run, alerts once, and a retry that works says so', async () => {
    const { erp, admin, manager } = await setup();
    erp.state.status = 500;

    const first = (await manager.post('/api/sync/run', { entity: 'customers' }).expect(200)).body;
    expect(first).toMatchObject({ entity: 'customers', status: 'failed', trigger: 'manual', triggeredBy: manager.user.id });
    expect(first.message).not.toBe('');
    // Failing again does not alert again
    const second = (await manager.post('/api/sync/run', { entity: 'customers' }).expect(200)).body;
    const failAlerts = (await alerts(admin.user.id)).filter((n) => n.kind === 'sync.failed');
    expect(failAlerts).toHaveLength(1);
    expect(failAlerts[0]!.title).toBe('ERPNext sync failed: Customers');
    // The manager started the run: no alert to themselves
    expect(await alerts(manager.user.id)).toHaveLength(0);

    const summary = (await admin.get('/api/sync/summary').expect(200)).body.entities;
    expect(summary.find((e: { entity: string }) => e.entity === 'customers')).toMatchObject({ failingRuns: 2, lastSuccessAt: null });

    erp.state.status = 200;
    erp.state.customers = [cust('CUST-0001')];
    const retry = (await manager.post(`/api/sync/logs/${second.id}/retry`).expect(200)).body;
    expect(retry).toMatchObject({ status: 'success', trigger: 'retry', retryOfId: second.id, createdCount: 1, mode: 'full' });
    // A run can be retried only once, and only when failed
    expect((await manager.post(`/api/sync/logs/${second.id}/retry`).expect(409)).body.error).toMatch(/already retried/);
    expect((await manager.post(`/api/sync/logs/${retry.id}/retry`).expect(409)).body.error).toMatch(/Only a failed run/);
    await manager.post('/api/sync/logs/999/retry').expect(404);

    expect((await alerts(admin.user.id)).map((n) => n.kind)).toEqual(expect.arrayContaining(['sync.failed', 'sync.recovered']));

    const list = (await admin.get('/api/sync/logs?entity=customers').expect(200)).body;
    expect(list.total).toBe(3);
    const firstRow = list.items.find((r: { id: number }) => r.id === second.id);
    expect(firstRow).toMatchObject({ retriedAs: { id: retry.id, status: 'success' }, triggeredByName: 'Test Coordinator', label: 'Customers' });
    expect((await admin.get('/api/sync/logs?status=failed').expect(200)).body.total).toBe(2);
  });

  it('runs one sync per entity at a time; a stuck run is closed after 30 minutes', async () => {
    const { manager } = await setup();
    await db.insert(syncLogs).values({ entity: 'customers', mode: 'full', status: 'running', startedAt: new Date() });
    expect((await manager.post('/api/sync/run', { entity: 'customers' }).expect(409)).body.error).toMatch(/already running/);

    await db.update(syncLogs).set({ startedAt: new Date(Date.now() - 31 * 60_000) });
    const res = (await manager.post('/api/sync/run', { entity: 'customers' }).expect(200)).body;
    expect(res.status).toBe('success');
    const [stuck] = await db.select().from(syncLogs).where(eq(syncLogs.id, 1));
    expect(stuck).toMatchObject({ status: 'failed', message: STALE_MESSAGE });
  });

  it('logs holiday syncs too, and a failed one can be retried', async () => {
    const { erp, manager } = await setup({ ERPNEXT_HOLIDAY_LISTS: 'Dreamzcraft 2026' });
    const failed = (await manager.post('/api/sync/run', { entity: 'holidays' }).expect(200)).body;
    expect(failed).toMatchObject({ entity: 'holidays', status: 'failed' });
    expect(failed.message).toMatch(/Dreamzcraft 2026/);

    erp.state.holidayLists['Dreamzcraft 2026'] = [{ holiday_date: '2026-01-26', description: 'Republic Day', weekly_off: 0 }];
    const ok = (await manager.post(`/api/sync/logs/${failed.id}/retry`).expect(200)).body;
    expect(ok).toMatchObject({ status: 'success', createdCount: 1, retryOfId: failed.id });

    // The Holidays screen button also writes a log
    await manager.post('/api/holidays/sync-erpnext').expect(200);
    expect((await manager.get('/api/sync/logs?entity=holidays').expect(200)).body.total).toBe(3);
  });

  it('checks permissions and input', async () => {
    const { app, manager } = await setup();
    await manager.post('/api/sync/run', { entity: 'everything' }).expect(422);
    await makeUser('coord', 'test-pass-123', true, 'Service Coordinator');
    const coord = await loggedIn(app, 'coord');
    await coord.get('/api/sync/logs').expect(200);
    await coord.post('/api/sync/run', { entity: 'customers' }).expect(403);
    await makeUser('agent', 'test-pass-123', true, 'Support Agent');
    const agent = await loggedIn(app, 'agent');
    await agent.get('/api/sync/logs').expect(403);
  });
});

describe('sync log retry rules', () => {
  it('retries only the newest failed run of an entity', async () => {
    const { erp, admin, manager } = await setup();
    erp.state.status = 500;
    const older = (await manager.post('/api/sync/run', { entity: 'customers' }).expect(200)).body;
    const newer = (await manager.post('/api/sync/run', { entity: 'customers' }).expect(200)).body;
    expect((await manager.post(`/api/sync/logs/${older.id}/retry`).expect(409)).body.error).toMatch(new RegExp(`#${newer.id}`));
    const items = (await admin.get('/api/sync/logs').expect(200)).body.items;
    expect(items.map((r: { id: number; canRetry: boolean }) => [r.id, r.canRetry])).toEqual([[newer.id, true], [older.id, false]]);
  });
});
