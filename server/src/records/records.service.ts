/**
 * Form sidebar for every record page (ERPNext-style):
 *  Assigned To · Attachments · created / last edited · Comments · Activity (every change, from → to).
 * Access follows the record: see it = read it, comment on it; assign = write on it.
 */
import { and, asc, desc, eq, inArray, isNull } from 'drizzle-orm';
import type { PgTable } from 'drizzle-orm/pg-core';
import { z } from 'zod';
import type { Access, Doctype } from '../auth/permissions.js';
import { can, canOnTicket, level, refuse } from '../auth/permissions.js';
import { checkAttachmentAccess } from '../attachments/attachments.service.js';
import { canOnCall } from '../calls/calls.service.js';
import type { Db } from '../db/client.js';
import {
  amcContracts,
  assets,
  attachments,
  contacts,
  customers,
  engineers,
  recordActivity,
  recordAssignments,
  recordComments,
  RECORD_KEYS,
  serviceCalls,
  slaPolicies,
  sites,
  ticketCategories,
  tickets,
  users,
  zones,
  type AttachmentModule,
  type RecordKey,
} from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { notify } from '../notifications/notifications.service.js';

type Viewer = { userId: number; access: Access };
type Row = Record<string, unknown>;

/** What each record kind is: table, permission, title, page link, files module. */
export const RECORDS: Record<RecordKey, { table: PgTable; doctype: Doctype; label: string; title: (r: Row) => string; link: (r: Row) => string; files: AttachmentModule; softDelete: boolean }> = {
  ticket: { table: tickets, doctype: 'Ticket', label: 'Ticket', title: (r) => `${r.ticketNo} ${r.subject}`, link: (r) => `/tickets/${r.id}`, files: 'Ticket', softDelete: true },
  call: { table: serviceCalls, doctype: 'Service Call', label: 'Service call', title: (r) => `${r.callNo} ${r.subject}`, link: (r) => `/calls/${r.id}`, files: 'Call', softDelete: true },
  customer: { table: customers, doctype: 'Customer', label: 'Customer', title: (r) => String(r.customerName), link: (r) => `/customers/${r.id}`, files: 'Customer', softDelete: true },
  site: { table: sites, doctype: 'Site', label: 'Site', title: (r) => `${r.siteName} (${r.siteCode})`, link: (r) => `/customers/${r.customerId}/sites/${r.id}/edit`, files: 'Site', softDelete: true },
  asset: { table: assets, doctype: 'Asset', label: 'Asset', title: (r) => `${r.assetCode} ${r.brand} ${r.modelNo}`, link: (r) => `/customers/${r.customerId}/assets/${r.id}/edit`, files: 'Asset', softDelete: true },
  amc: { table: amcContracts, doctype: 'AMC Contract', label: 'AMC contract', title: (r) => String(r.contractNo), link: (r) => `/customers/${r.customerId}/amc/${r.id}`, files: 'AMC', softDelete: true },
  engineer: { table: engineers, doctype: 'Engineer', label: 'Engineer', title: (r) => String(r.engineerName), link: (r) => `/engineers/${r.id}/edit`, files: 'Engineer', softDelete: true },
};

export const isRecordKey = (k: string): k is RecordKey => (RECORD_KEYS as readonly string[]).includes(k);

export async function loadRecord(db: Db, key: RecordKey, id: number): Promise<Row | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const t = RECORDS[key].table as typeof tickets;
  const [row] = await db.select().from(t).where(eq(t.id, id)).limit(1);
  return (row as Row | undefined) ?? null;
}

/** Can this person see (read) or change (write) the record? Hidden records look like "not found". */
export async function checkRecord(db: Db, key: RecordKey, id: number, viewer: Viewer, mode: 'read' | 'write') {
  const row = await loadRecord(db, key, id);
  const def = RECORDS[key];
  if (!row || (def.softDelete && row.deletedAt)) throw notFound(def.label);
  if (key === 'ticket') {
    const t = row as { agentId: number | null; createdBy: number | null };
    if (!canOnTicket(viewer.access, viewer.userId, t, 'read')) throw notFound('Ticket');
    if (mode === 'write' && !canOnTicket(viewer.access, viewer.userId, t, 'write')) refuse(viewer.access, 'Ticket', 'write');
  } else if (key === 'call') {
    const c = row as typeof serviceCalls.$inferSelect;
    if (!(await canOnCall(db, viewer, c, 'read'))) throw notFound('Service call');
    if (mode === 'write' && !(await canOnCall(db, viewer, c, 'write'))) refuse(viewer.access, 'Service Call', 'write');
  } else {
    if (!can(viewer.access, def.doctype, 'read')) throw notFound(def.label);
    if (mode === 'write' && !can(viewer.access, def.doctype, 'write')) refuse(viewer.access, def.doctype, 'write');
  }
  return row;
}

// ---- Activity: what changed, from → to ------------------------------------------------------

/** Fields never shown in the activity list (internal, secret or noisy). */
const SKIP = new Set([
  'id', 'createdAt', 'updatedAt', 'createdBy', 'updatedBy', 'deletedAt', 'passwordHash', 'trackToken', 'searchText',
  'lastLatitude', 'lastLongitude', 'lastAccuracyM', 'lastSpeedKmh', 'lastSeenAt', 'lastSource', 'syncedAt', 'erpnextModified',
  // Worked out by the system (SLA clock, counters, sync stamps), not edited by people
  'slaStatus', 'slaPausedMinutes', 'holdStartedAt', 'responseDueAt', 'resolutionDueAt', 'firstResponseAt', 'reopenCount', 'fsmWoId',
  'startedAt', 'completedAt', 'resolvedAt', 'closedAt', 'feedbackAt', 'locationSetAt', 'lastSyncedAt', 'erpnextVisitRef',
]);

/** Names for linked records instead of bare numbers. */
const LINKS: Record<string, { table: PgTable; col: string }> = {
  agentId: { table: users, col: 'fullName' },
  coordinatorId: { table: users, col: 'fullName' },
  userId: { table: users, col: 'fullName' },
  zoneId: { table: zones, col: 'name' },
  baseZoneId: { table: zones, col: 'name' },
  siteId: { table: sites, col: 'siteName' },
  contactId: { table: contacts, col: 'contactName' },
  categoryId: { table: ticketCategories, col: 'categoryName' },
  subcategoryId: { table: ticketCategories, col: 'categoryName' },
  slaPolicyId: { table: slaPolicies, col: 'name' },
  customerId: { table: customers, col: 'customerName' },
  amcContractId: { table: amcContracts, col: 'contractNo' },
  amcId: { table: amcContracts, col: 'contractNo' },
  ticketId: { table: tickets, col: 'ticketNo' },
};

/** "scheduledDate" → "Scheduled Date", "slaPolicyId" → "SLA Policy". */
export function fieldLabel(field: string) {
  const words = field
    .replace(/Id$/, '')
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .split(' ')
    .map((w) => (['sla', 'amc', 'gst', 'gstin', 'erpnext', 'ip', 'pin'].includes(w.toLowerCase()) ? w.toUpperCase() : w.charAt(0).toUpperCase() + w.slice(1)));
  return words.join(' ').replace('ERPNEXT', 'ERPNext').replace(/ M$/, ' (m)');
}

const asText = (v: unknown): string => {
  if (v === null || v === undefined || v === '') return '';
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return v.join(', ');
  if (typeof v === 'object') return JSON.stringify(v);
  return String(v);
};

async function linkName(db: Db, field: string, v: unknown) {
  const link = LINKS[field];
  if (!link || v === null || v === undefined || v === '') return asText(v);
  const t = link.table as typeof users;
  const col = (t as unknown as Record<string, unknown>)[link.col] as typeof users.fullName;
  const [r] = await db.select({ n: col }).from(t).where(eq(t.id, Number(v))).limit(1);
  return r ? String(r.n) : `#${v}`;
}

/** Field-by-field differences, with names for linked records. */
export async function diffRows(db: Db, before: Row, after: Row) {
  const out: { field: string; label: string; from: string; to: string }[] = [];
  for (const field of Object.keys(after)) {
    if (SKIP.has(field)) continue;
    const a = asText(before[field]);
    const b = asText(after[field]);
    if (a === b) continue;
    out.push({ field, label: fieldLabel(field), from: (await linkName(db, field, before[field])).slice(0, 300), to: (await linkName(db, field, after[field])).slice(0, 300) });
  }
  return out;
}

export async function logActivity(db: Db, key: RecordKey, recordId: number, userId: number | null, action: string, message = '', changes: { field: string; label: string; from: string; to: string }[] = []) {
  await db.insert(recordActivity).values({ recordKey: key, recordId, userId, action, message, changes });
}

// ---- Sidebar data ---------------------------------------------------------------------------

export async function sidebar(db: Db, key: RecordKey, id: number, viewer: Viewer) {
  const row = await checkRecord(db, key, id, viewer, 'read');
  const assigned = await db
    .select({ id: recordAssignments.id, userId: recordAssignments.userId, name: users.fullName, note: recordAssignments.note, createdAt: recordAssignments.createdAt, assignedBy: recordAssignments.assignedBy })
    .from(recordAssignments)
    .innerJoin(users, eq(users.id, recordAssignments.userId))
    .where(and(eq(recordAssignments.recordKey, key), eq(recordAssignments.recordId, id)))
    .orderBy(asc(recordAssignments.id));
  const files = await db
    .select({ id: attachments.id, fileName: attachments.fileName, fileType: attachments.fileType, sizeBytes: attachments.sizeBytes, caption: attachments.caption, createdAt: attachments.createdAt, uploadedBy: attachments.uploadedBy, uploadedByName: users.fullName })
    .from(attachments)
    .leftJoin(users, eq(users.id, attachments.uploadedBy))
    .where(and(eq(attachments.refModule, RECORDS[key].files), eq(attachments.refId, id)))
    .orderBy(desc(attachments.createdAt))
    .limit(300);
  const comments = await db
    .select({ id: recordComments.id, userId: recordComments.userId, name: users.fullName, body: recordComments.body, createdAt: recordComments.createdAt, editedAt: recordComments.editedAt })
    .from(recordComments)
    .leftJoin(users, eq(users.id, recordComments.userId))
    .where(and(eq(recordComments.recordKey, key), eq(recordComments.recordId, id), isNull(recordComments.deletedAt)))
    .orderBy(desc(recordComments.createdAt))
    .limit(300);
  const activity = await db
    .select({ id: recordActivity.id, userId: recordActivity.userId, name: users.fullName, action: recordActivity.action, changes: recordActivity.changes, message: recordActivity.message, createdAt: recordActivity.createdAt })
    .from(recordActivity)
    .leftJoin(users, eq(users.id, recordActivity.userId))
    .where(and(eq(recordActivity.recordKey, key), eq(recordActivity.recordId, id)))
    .orderBy(desc(recordActivity.createdAt), desc(recordActivity.id))
    .limit(300);
  const who = async (uid: unknown) => {
    if (!uid) return null;
    const [u] = await db.select({ n: users.fullName }).from(users).where(eq(users.id, Number(uid))).limit(1);
    return u?.n ?? null;
  };
  // Last edit: newest activity of anyone, else the record's own updated time
  const lastChange = activity.find((a) => a.action !== 'assigned' && a.action !== 'unassigned');
  return {
    title: RECORDS[key].title(row),
    assigned,
    files,
    filesModule: RECORDS[key].files,
    comments,
    activity,
    created: { by: (await who(row.createdBy)) ?? activity.at(-1)?.name ?? null, at: (row.createdAt as Date | undefined) ?? null },
    edited: { by: lastChange?.name ?? (await who(row.updatedBy)), at: lastChange?.createdAt ?? (row.updatedAt as Date | undefined) ?? null },
    can: {
      assign: await checkRecord(db, key, id, viewer, 'write').then(() => true, () => false),
      comment: true,
      // Same rules as the upload / remove calls (e.g. no new files on a closed ticket)
      files: await fileRight(db, key, id, viewer, 'create', row),
      deleteFiles: (await fileRight(db, key, id, viewer, 'delete', row)) ? (level(viewer.access, 'Attachment', 'delete') === 'own' ? 'own' : 'all') : false,
    },
  };
}

async function fileRight(db: Db, key: RecordKey, id: number, viewer: Viewer, mode: 'create' | 'delete', row: Row) {
  if (key === 'ticket' && ['Closed', 'Cancelled'].includes(String(row.status))) return false;
  if (key === 'call' && row.status === 'Cancelled') return false;
  return checkAttachmentAccess(db, RECORDS[key].files, id, viewer, mode).then(() => true, () => false);
}

/** People who can be assigned (active users). */
export async function assignableUsers(db: Db) {
  return db
    .select({ id: users.id, name: users.fullName, username: users.username })
    .from(users)
    .where(eq(users.isActive, true))
    .orderBy(asc(users.fullName));
}

const assignSchema = z.object({ userIds: z.array(z.number().int().positive()).min(1).max(20), note: z.string().max(300).default('') });

export async function assign(db: Db, key: RecordKey, id: number, raw: unknown, viewer: Viewer) {
  const row = await checkRecord(db, key, id, viewer, 'write');
  const parsed = assignSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ userIds: 'Choose who to assign.' });
  const people = await db.select({ id: users.id, name: users.fullName }).from(users).where(and(inArray(users.id, parsed.data.userIds), eq(users.isActive, true)));
  if (people.length !== new Set(parsed.data.userIds).size) throw invalid({ userIds: 'Choose active users.' });
  const added = await db
    .insert(recordAssignments)
    .values(people.map((p) => ({ recordKey: key, recordId: id, userId: p.id, note: parsed.data.note.trim(), assignedBy: viewer.userId })))
    .onConflictDoNothing()
    .returning({ userId: recordAssignments.userId });
  const names = people.filter((p) => added.some((a) => a.userId === p.id)).map((p) => p.name);
  if (names.length) {
    await logActivity(db, key, id, viewer.userId, 'assigned', `Assigned to ${names.join(', ')}${parsed.data.note.trim() ? `: ${parsed.data.note.trim()}` : ''}`);
    const def = RECORDS[key];
    await notify(db, added.map((a) => a.userId), {
      kind: 'record.assigned',
      title: `Assigned to you: ${def.label} ${def.title(row)}`.slice(0, 200),
      body: parsed.data.note.trim() || 'Open it to see the details.',
      link: def.link(row),
      refModule: def.label,
      refId: id,
    }, viewer.userId);
  }
  return { added: names.length };
}

export async function unassign(db: Db, key: RecordKey, id: number, userId: number, viewer: Viewer) {
  await checkRecord(db, key, id, viewer, 'write');
  const gone = await db
    .delete(recordAssignments)
    .where(and(eq(recordAssignments.recordKey, key), eq(recordAssignments.recordId, id), eq(recordAssignments.userId, userId)))
    .returning();
  if (!gone.length) throw notFound('Assignment');
  const [u] = await db.select({ n: users.fullName }).from(users).where(eq(users.id, userId)).limit(1);
  await logActivity(db, key, id, viewer.userId, 'unassigned', `Removed ${u?.n ?? 'user'} from Assigned To`);
}

const commentSchema = z.object({ body: z.string() });

export async function addComment(db: Db, key: RecordKey, id: number, raw: unknown, viewer: Viewer) {
  const row = await checkRecord(db, key, id, viewer, 'read');
  const parsed = commentSchema.safeParse(raw ?? {});
  const body = parsed.success ? parsed.data.body.trim() : '';
  if (!body) throw invalid({ body: 'Write a comment.' });
  if (body.length > 5000) throw invalid({ body: 'A comment can be at most 5000 characters.' });
  const [c] = await db.insert(recordComments).values({ recordKey: key, recordId: id, userId: viewer.userId, body }).returning();
  // Tell the people assigned to the record
  const assigned = await db.select({ u: recordAssignments.userId }).from(recordAssignments).where(and(eq(recordAssignments.recordKey, key), eq(recordAssignments.recordId, id)));
  const [me] = await db.select({ n: users.fullName }).from(users).where(eq(users.id, viewer.userId)).limit(1);
  const def = RECORDS[key];
  await notify(db, assigned.map((a) => a.u), {
    kind: 'record.comment',
    title: `${me?.n ?? 'Someone'} commented: ${def.title(row)}`.slice(0, 200),
    body: body.slice(0, 200),
    link: def.link(row),
    refModule: def.label,
    refId: id,
  }, viewer.userId);
  return c!;
}

async function ownComment(db: Db, key: RecordKey, id: number, commentId: number, viewer: Viewer) {
  await checkRecord(db, key, id, viewer, 'read');
  const [c] = await db
    .select()
    .from(recordComments)
    .where(and(eq(recordComments.id, commentId), eq(recordComments.recordKey, key), eq(recordComments.recordId, id), isNull(recordComments.deletedAt)))
    .limit(1);
  if (!c) throw notFound('Comment');
  return c;
}

export async function editComment(db: Db, key: RecordKey, id: number, commentId: number, raw: unknown, viewer: Viewer) {
  const c = await ownComment(db, key, id, commentId, viewer);
  if (c.userId !== viewer.userId) throw new HttpError(403, 'You can edit only your own comments.');
  const body = String((raw as { body?: unknown } | undefined)?.body ?? '').trim();
  if (!body) throw invalid({ body: 'Write a comment.' });
  if (body.length > 5000) throw invalid({ body: 'A comment can be at most 5000 characters.' });
  const [row] = await db.update(recordComments).set({ body, editedAt: new Date() }).where(eq(recordComments.id, commentId)).returning();
  return row!;
}

export async function deleteComment(db: Db, key: RecordKey, id: number, commentId: number, viewer: Viewer) {
  const c = await ownComment(db, key, id, commentId, viewer);
  if (c.userId !== viewer.userId && !viewer.access.isAdmin) throw new HttpError(403, 'You can delete only your own comments.');
  await db.update(recordComments).set({ deletedAt: new Date() }).where(eq(recordComments.id, commentId));
}
