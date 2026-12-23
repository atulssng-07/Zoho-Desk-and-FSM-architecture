/**
 * Sync Log: every ERPNext sync run writes one row (success or failure).
 *  - only one run per entity at a time; a run stuck as "running" for
 *    30 minutes (server restart, crash) is closed as failed
 *  - when an entity starts failing, people with Sync Log access get a
 *    notification; another one when it works again (no repeat spam)
 */
import { and, desc, eq, inArray, lt, ne, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { ADMIN_ROLE, docPermissions, roles, syncLogs, userRoles, users, type SyncLog } from '../db/schema.js';
import { HttpError } from '../lib/errors.js';
import { notify } from '../notifications/notifications.service.js';

export const SYNC_ENTITIES = ['customers', 'contacts', 'sites', 'projects', 'holidays'] as const;
export type SyncEntity = (typeof SYNC_ENTITIES)[number];
export const ENTITY_LABELS: Record<SyncEntity, string> = { customers: 'Customers', contacts: 'Contacts', sites: 'Sites (ERPNext Addresses)', projects: 'Projects', holidays: 'Holidays' };

export type SyncTrigger = 'schedule' | 'manual' | 'retry';
export type RunMeta = { trigger?: SyncTrigger; by?: number | null; retryOf?: number | null };
export type Counts = { created: number; updated: number; skipped: number; notes: string[] };

export const STALE_MINUTES = 30;
export const STALE_MESSAGE = 'Stopped before finishing (server restarted or timed out). Retry to run it again.';

/** Close runs left "running" by a crash or restart. */
export async function closeStaleRuns(db: Db) {
  const before = new Date(Date.now() - STALE_MINUTES * 60_000);
  await db
    .update(syncLogs)
    .set({ status: 'failed', message: STALE_MESSAGE, finishedAt: new Date() })
    .where(and(eq(syncLogs.status, 'running'), lt(syncLogs.startedAt, before)));
}

export class SyncBusyError extends HttpError {
  constructor(entity: string) {
    super(409, `${ENTITY_LABELS[entity as SyncEntity] ?? entity} sync is already running. Wait for it to finish.`);
  }
}

/**
 * Runs `process` with a log row around it. Never throws for a sync error:
 * the failure is saved in the log and returned.
 */
export async function withSyncLog(
  db: Db,
  entity: SyncEntity,
  mode: 'incremental' | 'full',
  meta: RunMeta,
  process: (counts: Counts) => Promise<void>,
): Promise<SyncLog> {
  await closeStaleRuns(db);
  // One run per entity: the insert happens only if nothing is running (atomic in one statement)
  const inserted = await db.execute<{ id: number }>(sql`
    insert into sync_logs (source, entity, direction, mode, status, trigger, triggered_by, retry_of_id, started_at)
    select 'erpnext', ${entity}, 'in', ${mode}, 'running', ${meta.trigger ?? 'schedule'}, ${meta.by ?? null}, ${meta.retryOf ?? null}, now()
    where not exists (select 1 from sync_logs where source = 'erpnext' and entity = ${entity} and status = 'running')
    returning id`);
  const id = Number(inserted.rows[0]?.id);
  if (!id) throw new SyncBusyError(entity);

  const counts: Counts = { created: 0, updated: 0, skipped: 0, notes: [] };
  let status = 'success';
  let message = '';
  try {
    await process(counts);
    message = counts.notes.join('\n');
  } catch (err) {
    status = 'failed';
    message = (err as Error).message || 'Unknown error';
    console.error(`ERPNext ${entity} sync failed:`, err);
  }

  const [done] = await db
    .update(syncLogs)
    .set({
      status,
      message: message.slice(0, 4000),
      createdCount: counts.created,
      updatedCount: counts.updated,
      skippedCount: counts.skipped,
      finishedAt: new Date(),
    })
    .where(eq(syncLogs.id, id))
    .returning();
  await alertOnChange(db, done!).catch((err) => console.error('Sync alert failed:', err));
  return done!;
}

/** Active users who may see the Sync Log (Admin always). */
export async function syncWatchers(db: Db): Promise<number[]> {
  const rows = await db
    .selectDistinct({ id: users.id })
    .from(users)
    .innerJoin(userRoles, eq(userRoles.userId, users.id))
    .innerJoin(roles, eq(roles.id, userRoles.roleId))
    .leftJoin(docPermissions, and(eq(docPermissions.roleId, roles.id), eq(docPermissions.doctype, 'Sync Log'), eq(docPermissions.permlevel, 0), eq(docPermissions.isEnabled, true)))
    .where(
      and(
        eq(users.isActive, true),
        sql`(${roles.name} = ${ADMIN_ROLE} or 'read' = any(${docPermissions.actions}))`,
      ),
    );
  return rows.map((r) => r.id);
}

/** Notify on the change only: first failure, and the first success after failures. Not the person who ran it (they see it on screen). */
async function alertOnChange(db: Db, log: SyncLog) {
  const [previous] = await db
    .select({ status: syncLogs.status })
    .from(syncLogs)
    .where(and(eq(syncLogs.source, log.source), eq(syncLogs.entity, log.entity), ne(syncLogs.id, log.id), ne(syncLogs.status, 'running')))
    .orderBy(desc(syncLogs.startedAt), desc(syncLogs.id))
    .limit(1);
  const label = ENTITY_LABELS[log.entity as SyncEntity] ?? log.entity;
  const wasFailing = previous?.status === 'failed';

  if (log.status === 'failed' && !wasFailing) {
    await notify(db, await syncWatchers(db), {
      kind: 'sync.failed',
      title: `ERPNext sync failed: ${label}`,
      body: log.message.split('\n')[0]!.slice(0, 200),
      link: `/sync-log?entity=${log.entity}`,
      refModule: 'Sync Log',
      refId: log.id,
    }, log.triggeredBy ?? null);
  } else if (log.status === 'success' && wasFailing) {
    await notify(db, await syncWatchers(db), {
      kind: 'sync.recovered',
      title: `ERPNext sync working again: ${label}`,
      body: `New ${log.createdCount}, updated ${log.updatedCount}, skipped ${log.skippedCount}.`,
      link: `/sync-log?entity=${log.entity}`,
      refModule: 'Sync Log',
      refId: log.id,
    }, log.triggeredBy ?? null);
  }
}

// ---- Screen -----------------------------------------------------------------

export async function listSyncLogs(db: Db, q: { entity?: string; status?: string; page?: number; pageSize?: number }) {
  await closeStaleRuns(db);
  const pageSize = Math.min(Math.max(q.pageSize ?? 50, 1), 200);
  const page = Math.max(q.page ?? 1, 1);
  const where = and(
    eq(syncLogs.source, 'erpnext'),
    q.entity ? eq(syncLogs.entity, q.entity) : undefined,
    q.status ? eq(syncLogs.status, q.status) : undefined,
  );
  const [{ total }] = (await db.select({ total: sql<number>`count(*)::int` }).from(syncLogs).where(where)) as [{ total: number }];
  const rows = await db
    .select()
    .from(syncLogs)
    .where(where)
    .orderBy(desc(syncLogs.startedAt), desc(syncLogs.id))
    .limit(pageSize)
    .offset((page - 1) * pageSize);

  // Who started it, and which later run retried it
  const userIds = [...new Set(rows.map((r) => r.triggeredBy).filter((v): v is number => !!v))];
  const names = userIds.length
    ? new Map((await db.select({ id: users.id, n: users.fullName }).from(users).where(inArray(users.id, userIds))).map((u) => [u.id, u.n]))
    : new Map<number, string>();
  const ids = rows.map((r) => r.id);
  const retries = ids.length
    ? await db.select({ id: syncLogs.id, of: syncLogs.retryOfId, status: syncLogs.status }).from(syncLogs).where(inArray(syncLogs.retryOfId, ids))
    : [];
  const retriedBy = new Map(retries.map((r) => [r.of!, { id: r.id, status: r.status }]));
  // Retry only the newest run of each entity: a retry reads everything since the last success anyway
  const newest = new Map<string, number>();
  for (const e of new Set(rows.map((r) => r.entity))) newest.set(e, await newestRunId(db, e));

  return {
    total,
    page,
    pageSize,
    items: rows.map((r) => ({
      ...r,
      label: ENTITY_LABELS[r.entity as SyncEntity] ?? r.entity,
      triggeredByName: r.triggeredBy ? (names.get(r.triggeredBy) ?? 'Removed user') : null,
      seconds: r.finishedAt ? Math.max(0, Math.round((r.finishedAt.getTime() - r.startedAt.getTime()) / 1000)) : null,
      retriedAs: retriedBy.get(r.id) ?? null,
      canRetry: r.status === 'failed' && !retriedBy.has(r.id) && newest.get(r.entity) === r.id,
    })),
  };
}

/** One card per entity: latest run, last success, failures in a row. */
export async function syncSummary(db: Db) {
  await closeStaleRuns(db);
  const out = [];
  for (const entity of SYNC_ENTITIES) {
    const recent = await db
      .select()
      .from(syncLogs)
      .where(and(eq(syncLogs.source, 'erpnext'), eq(syncLogs.entity, entity)))
      .orderBy(desc(syncLogs.startedAt), desc(syncLogs.id))
      .limit(50);
    const finished = recent.filter((r) => r.status !== 'running');
    let failingRuns = 0;
    for (const r of finished) {
      if (r.status !== 'failed') break;
      failingRuns++;
    }
    const [lastSuccess] = await db
      .select({ at: syncLogs.finishedAt })
      .from(syncLogs)
      .where(and(eq(syncLogs.source, 'erpnext'), eq(syncLogs.entity, entity), eq(syncLogs.status, 'success')))
      .orderBy(desc(syncLogs.startedAt))
      .limit(1);
    out.push({
      entity,
      label: ENTITY_LABELS[entity],
      latest: recent[0] ?? null,
      running: recent[0]?.status === 'running',
      lastSuccessAt: lastSuccess?.at ?? null,
      failingRuns,
    });
  }
  return out;
}

export async function getSyncLog(db: Db, id: number) {
  const [row] = await db.select().from(syncLogs).where(eq(syncLogs.id, id)).limit(1);
  if (!row) throw new HttpError(404, 'Sync run not found.');
  return row;
}

async function newestRunId(db: Db, entity: string) {
  const [row] = await db
    .select({ id: syncLogs.id })
    .from(syncLogs)
    .where(and(eq(syncLogs.source, 'erpnext'), eq(syncLogs.entity, entity)))
    .orderBy(desc(syncLogs.startedAt), desc(syncLogs.id))
    .limit(1);
  return row?.id ?? 0;
}

/** Only the newest run, only when failed, only once. */
export async function assertRetryable(db: Db, log: SyncLog) {
  if (log.status !== 'failed') throw new HttpError(409, 'Only a failed run can be retried.');
  const [again] = await db.select({ id: syncLogs.id }).from(syncLogs).where(eq(syncLogs.retryOfId, log.id)).limit(1);
  if (again) throw new HttpError(409, `This run was already retried (run #${again.id}).`);
  const newest = await newestRunId(db, log.entity);
  if (newest !== log.id) throw new HttpError(409, `A newer ${log.entity} run (#${newest}) exists. Retry that one, or use Sync now.`);
  if (!(SYNC_ENTITIES as readonly string[]).includes(log.entity)) throw new HttpError(409, 'This kind of run cannot be retried here.');
}
