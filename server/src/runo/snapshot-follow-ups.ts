/**
 * Phase 9A — Employee-scoped local follow-ups for verified read-only historical Runo snapshots.
 *
 * SECURITY:
 *   - Never writes to runo_call_logs or runo_call_follow_ups (preserves VerifiedIdentityPolicy).
 *   - Validates active employee status + current reviewed runo_user_mappings on every operation.
 *   - Scopes strictly by (user_id, runo_user_id, snapshot_fingerprint).
 *   - Rejects identity-conflict snapshot records with HTTP 409.
 *   - Stores zero duplicated customer PII (phone/customer/contact enriched live from verified snapshot).
 */
import { and, asc, eq } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { runoSnapshotFollowUps, runoUserMappings, users } from '../db/schema.js';
import { HttpError } from '../lib/errors.js';
import { loadMultiDateSnapshots, type SnapshotCallItem } from './snapshots.js';
import { enrichSnapshotWithMatchingAndLinks } from './snapshot-customer-links.js';

export type SnapshotFollowUpPriority = 'low' | 'medium' | 'high' | 'urgent';
export type SnapshotFollowUpStatus = 'pending' | 'completed';
export type SnapshotFollowUpDisplayStatus = 'pending' | 'overdue' | 'completed';

export type SnapshotFollowUpViewer = {
  id: number;
  fullName?: string | null;
  username?: string | null;
};

type ServiceOpts = {
  snapshotDir?: string;
  now?: Date;
};

const isUniqueViolation = (err: unknown): boolean => {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
};

async function requireActiveMappedEmployee(tx: Pick<Db, 'select'>, userId: number, lock = false): Promise<string> {
  const [userRow] = await tx
    .select({ isActive: users.isActive })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!userRow?.isActive) {
    throw new HttpError(403, 'Inactive user account cannot access Runo follow-ups.');
  }

  const baseQuery = tx
    .select({ runoUserId: runoUserMappings.runoUserId })
    .from(runoUserMappings)
    .where(eq(runoUserMappings.userId, userId))
    .limit(1);
  const [mapping] = lock ? await baseQuery.for('share') : await baseQuery;
  if (!mapping?.runoUserId) {
    throw new HttpError(403, 'No reviewed Runo employee mapping exists for your account.');
  }
  return mapping.runoUserId;
}

export function computeDisplayStatus(
  status: SnapshotFollowUpStatus,
  followUpAt: Date,
  now: Date = new Date(),
): SnapshotFollowUpDisplayStatus {
  if (status === 'completed') return 'completed';
  return followUpAt.getTime() < now.getTime() ? 'overdue' : 'pending';
}

function enrichRow(
  row: typeof runoSnapshotFollowUps.$inferSelect,
  byFingerprint: Map<string, SnapshotCallItem>,
  now: Date,
) {
  const snap = byFingerprint.get(row.snapshotFingerprint);
  const status = row.followUpStatus as SnapshotFollowUpStatus;
  return {
    id: row.id,
    source: 'snapshot' as const,
    snapshotFingerprint: row.snapshotFingerprint,
    sourceDate: row.sourceDate,
    externalCallId: row.externalCallId,
    direction: row.direction as 'incoming' | 'outgoing' | 'missed',
    startedAt: row.startedAt.toISOString(),
    followUpStatus: status,
    displayStatus: computeDisplayStatus(status, row.followUpAt, now),
    priority: row.priority as SnapshotFollowUpPriority,
    followUpAt: row.followUpAt.toISOString(),
    note: row.note,
    phoneNumber: snap?.phoneNumber ?? null,
    customerId: snap?.customerId ?? null,
    customerName: snap?.customerName ?? null,
    contactName: snap?.contactName ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export async function listSnapshotFollowUps(
  db: Db,
  viewer: SnapshotFollowUpViewer,
  opts: ServiceOpts = {},
) {
  const now = opts.now ?? new Date();
  let runoUserId: string;
  try {
    runoUserId = await requireActiveMappedEmployee(db, viewer.id);
  } catch {
    return {
      mapped: false,
      items: [] as ReturnType<typeof enrichRow>[],
      counts: { total: 0, pending: 0, overdue: 0, completed: 0 },
    };
  }

  const rows = await db
    .select()
    .from(runoSnapshotFollowUps)
    .where(and(eq(runoSnapshotFollowUps.userId, viewer.id), eq(runoSnapshotFollowUps.runoUserId, runoUserId)))
    .orderBy(asc(runoSnapshotFollowUps.followUpAt), asc(runoSnapshotFollowUps.id));

  const employeeName = viewer.fullName || viewer.username || `User #${viewer.id}`;
  const snaps = await enrichSnapshotWithMatchingAndLinks(
    db,
    viewer,
    runoUserId,
    loadMultiDateSnapshots({
      dir: opts.snapshotDir,
      userId: viewer.id,
      runoUserId,
      employeeName,
    }),
  );
  const byFingerprint = new Map(snaps.items.map((it) => [it.fingerprint, it]));
  const items = rows.map((r) => enrichRow(r, byFingerprint, now));

  let pending = 0;
  let overdue = 0;
  let completed = 0;
  for (const it of items) {
    if (it.displayStatus === 'completed') completed += 1;
    else if (it.displayStatus === 'overdue') overdue += 1;
    else pending += 1;
  }

  return {
    mapped: true,
    items,
    counts: { total: items.length, pending, overdue, completed },
  };
}

export async function createSnapshotFollowUp(
  db: Db,
  viewer: SnapshotFollowUpViewer,
  input: {
    snapshotFingerprint: string;
    followUpAt: string;
    priority: SnapshotFollowUpPriority;
    note?: string;
  },
  opts: ServiceOpts = {},
) {
  const now = opts.now ?? new Date();
  const runoUserId = await requireActiveMappedEmployee(db, viewer.id);

  const due = new Date(input.followUpAt);
  if (Number.isNaN(due.getTime())) {
    throw new HttpError(400, 'Invalid follow-up date/time.');
  }

  const employeeName = viewer.fullName || viewer.username || `User #${viewer.id}`;
  const snaps = await enrichSnapshotWithMatchingAndLinks(
    db,
    viewer,
    runoUserId,
    loadMultiDateSnapshots({
      dir: opts.snapshotDir,
      userId: viewer.id,
      runoUserId,
      employeeName,
    }),
  );
  const target = snaps.items.find((it) => it.fingerprint === input.snapshotFingerprint);
  if (!target) {
    throw new HttpError(404, 'Authorized snapshot call record not found.');
  }
  if (target.identityConflict) {
    throw new HttpError(409, 'Cannot schedule a follow-up for a call with an identity conflict.');
  }

  const startedAt = new Date(target.startedAt);
  if (Number.isNaN(startedAt.getTime())) {
    throw new HttpError(400, 'Snapshot record has an invalid start timestamp.');
  }

  try {
    return await db.transaction(async (tx) => {
      const lockedRunoUserId = await requireActiveMappedEmployee(tx, viewer.id, true);
      if (lockedRunoUserId !== runoUserId) {
        throw new HttpError(409, 'Runo employee mapping changed during follow-up creation; please retry.');
      }
      const [inserted] = await tx
        .insert(runoSnapshotFollowUps)
        .values({
          userId: viewer.id,
          runoUserId: lockedRunoUserId,
          snapshotFingerprint: target.fingerprint,
          sourceDate: target.sourceDate,
          externalCallId: target.externalCallId,
          direction: target.direction,
          startedAt,
          followUpStatus: 'pending',
          priority: input.priority,
          followUpAt: due,
          note: (input.note ?? '').trim(),
          createdBy: viewer.id,
          updatedBy: viewer.id,
        })
        .returning();

      return enrichRow(inserted!, new Map([[target.fingerprint, target]]), now);
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new HttpError(409, 'A follow-up is already scheduled for this snapshot call.');
    }
    throw err;
  }
}

export async function updateSnapshotFollowUp(
  db: Db,
  viewer: SnapshotFollowUpViewer,
  followUpId: number,
  patch: {
    followUpStatus?: SnapshotFollowUpStatus;
    followUpAt?: string;
    priority?: SnapshotFollowUpPriority;
    note?: string;
  },
  opts: ServiceOpts = {},
) {
  const now = opts.now ?? new Date();
  const runoUserId = await requireActiveMappedEmployee(db, viewer.id);

  const updates: Partial<typeof runoSnapshotFollowUps.$inferInsert> = {
    updatedBy: viewer.id,
    updatedAt: now,
  };
  if (patch.followUpStatus !== undefined) {
    updates.followUpStatus = patch.followUpStatus;
  }
  if (patch.priority !== undefined) {
    updates.priority = patch.priority;
  }
  if (patch.note !== undefined) {
    updates.note = patch.note.trim();
  }
  if (patch.followUpAt !== undefined) {
    const due = new Date(patch.followUpAt);
    if (Number.isNaN(due.getTime())) {
      throw new HttpError(400, 'Invalid follow-up date/time.');
    }
    updates.followUpAt = due;
  }

  const updated = await db.transaction(async (tx) => {
    const lockedRunoUserId = await requireActiveMappedEmployee(tx, viewer.id, true);
    if (lockedRunoUserId !== runoUserId) {
      throw new HttpError(409, 'Runo employee mapping changed during update; please retry.');
    }
    const [row] = await tx
      .update(runoSnapshotFollowUps)
      .set(updates)
      .where(
        and(
          eq(runoSnapshotFollowUps.id, followUpId),
          eq(runoSnapshotFollowUps.userId, viewer.id),
          eq(runoSnapshotFollowUps.runoUserId, lockedRunoUserId),
        ),
      )
      .returning();
    return row;
  });

  if (!updated) {
    throw new HttpError(404, 'Follow-up not found.');
  }

  const employeeName = viewer.fullName || viewer.username || `User #${viewer.id}`;
  const snaps = await enrichSnapshotWithMatchingAndLinks(
    db,
    viewer,
    runoUserId,
    loadMultiDateSnapshots({
      dir: opts.snapshotDir,
      userId: viewer.id,
      runoUserId,
      employeeName,
    }),
  );
  return enrichRow(updated, new Map(snaps.items.map((it) => [it.fingerprint, it])), now);
}
