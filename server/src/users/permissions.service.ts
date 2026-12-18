/**
 * Role Permissions Manager (ERPNext style), server side.
 *
 *  - Rules: role x document type x permission level -> ticked actions, Only If Creator, Enabled.
 *    Level 0 = the document and its actions. Levels 1-9 = groups of protected fields: Read / Write only.
 *  - Levels: a name per level; protected fields are put on a level per document type.
 *  - Restore Original Permissions: back to the setup saved at install (permission_defaults), for one document
 *    type or all. A full copy of the rules is kept first (snapshot), so any restore can be rolled back.
 *  - Every change is written to the permission audit log (who, when, before, after, IP).
 *  - Safeguards: Admin always has everything and can't be edited; only an Admin may change the rules for
 *    Role and User, change rules of a role they hold, restore or roll back.
 */
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { ADMIN_ROLE, docPermissions, permissionAuditLogs, permissionDefaults, permissionLevelFields, permissionLevels, permissionSnapshots, roles, users } from '../db/schema.js';
import { ACTION_LABELS, DOCTYPE_NAMES, DOCTYPES, LEVEL_FIELDS, MODULE_OF, NOT_YET, STANDARD_COLUMNS, type Access, type Doctype } from '../auth/permissions.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type PermCtx = { userId: number; access: Access; ip: string };

// ---- Audit ---------------------------------------------------------------------------

export async function audit(
  db: Db | Tx,
  ctx: Pick<PermCtx, 'userId' | 'ip'>,
  e: { action: string; targetType: string; target: string; doctype?: string | null; previous?: unknown; next?: unknown; remarks?: string },
) {
  await db.insert(permissionAuditLogs).values({
    changedBy: ctx.userId,
    action: e.action,
    targetType: e.targetType,
    target: e.target.slice(0, 200),
    doctype: e.doctype ?? null,
    previousValues: e.previous ?? null,
    newValues: e.next ?? null,
    remarks: (e.remarks ?? '').slice(0, 500),
    ip: ctx.ip.slice(0, 60),
  });
}

const auditSchema = z.object({ doctype: z.string().max(40).optional(), q: z.string().max(100).optional(), page: z.coerce.number().int().min(1).max(10_000).default(1) });
export async function auditLog(db: Db, raw: unknown) {
  const p = auditSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ filters: 'Check the filters.' });
  const conds = [];
  if (p.data.doctype) conds.push(eq(permissionAuditLogs.doctype, p.data.doctype));
  if (p.data.q) conds.push(sql`(${permissionAuditLogs.target} ilike ${`%${p.data.q}%`} or ${permissionAuditLogs.action} ilike ${`%${p.data.q}%`})`);
  const where = conds.length ? and(...conds) : sql`true`;
  const size = 50;
  const items = await db
    .select({ id: permissionAuditLogs.id, action: permissionAuditLogs.action, targetType: permissionAuditLogs.targetType, target: permissionAuditLogs.target, doctype: permissionAuditLogs.doctype, previous: permissionAuditLogs.previousValues, next: permissionAuditLogs.newValues, remarks: permissionAuditLogs.remarks, ip: permissionAuditLogs.ip, at: permissionAuditLogs.changedAt, by: users.fullName })
    .from(permissionAuditLogs)
    .leftJoin(users, eq(users.id, permissionAuditLogs.changedBy))
    .where(where)
    .orderBy(desc(permissionAuditLogs.changedAt), desc(permissionAuditLogs.id))
    .limit(size)
    .offset((p.data.page - 1) * size);
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(permissionAuditLogs).where(where);
  return { items, total: n, page: p.data.page, pages: Math.max(1, Math.ceil(n / size)) };
}

// ---- Meta: document types, columns, levels, fields -----------------------------------------------

export async function meta(db: Db) {
  const levels = await db.select().from(permissionLevels).orderBy(asc(permissionLevels.doctype), asc(permissionLevels.level));
  const fields = await db.select().from(permissionLevelFields);
  return {
    columns: STANDARD_COLUMNS.map((c) => ({ key: c, label: c === 'report' ? 'Report' : c === 'print' ? 'Print' : c[0]!.toUpperCase() + c.slice(1), notYet: (NOT_YET as Record<string, string>)[c] ?? null })),
    doctypes: DOCTYPE_NAMES.map((name) => {
      const acts = DOCTYPES[name].actions as readonly string[];
      return {
        name,
        module: MODULE_OF[name],
        owner: DOCTYPES[name].owner,
        note: DOCTYPES[name].note,
        standard: STANDARD_COLUMNS.filter((c) => acts.includes(c)),
        workflow: acts.filter((a) => !(STANDARD_COLUMNS as readonly string[]).includes(a)).map((a) => ({ key: a, label: ACTION_LABELS[a as keyof typeof ACTION_LABELS] })),
        levels: levels.filter((l) => l.doctype === name).map((l) => ({ level: l.level, name: l.name, description: l.description })),
        fields: (LEVEL_FIELDS[name] ?? []).map((f) => ({ key: f.key, label: f.label, level: fields.find((x) => x.doctype === name && x.fieldName === f.key)?.permlevel ?? 0 })),
      };
    }),
    modules: [...new Set(Object.values(MODULE_OF))],
  };
}

// ---- Rules --------------------------------------------------------------------------------

const ruleCols = {
  id: docPermissions.id,
  roleId: docPermissions.roleId,
  roleName: roles.name,
  doctype: docPermissions.doctype,
  permlevel: docPermissions.permlevel,
  actions: docPermissions.actions,
  onlyIfOwner: docPermissions.onlyIfOwner,
  isEnabled: docPermissions.isEnabled,
  isCustom: docPermissions.isCustom,
  updatedAt: docPermissions.updatedAt,
  updatedByName: sql<string | null>`(select coalesce(nullif(u.full_name, ''), u.username) from users u where u.id = ${docPermissions.updatedBy})`,
};

export async function listRules(db: Db, f: { doctype?: string; roleId?: number; module?: string }) {
  const conds = [];
  if (f.doctype) conds.push(eq(docPermissions.doctype, f.doctype));
  if (f.roleId) conds.push(eq(docPermissions.roleId, f.roleId));
  if (f.module) {
    const types = DOCTYPE_NAMES.filter((d) => MODULE_OF[d] === f.module);
    conds.push(inArray(docPermissions.doctype, types.length ? types : ['-']));
  }
  return db
    .select(ruleCols)
    .from(docPermissions)
    .innerJoin(roles, eq(roles.id, docPermissions.roleId))
    .where(conds.length ? and(...conds) : sql`true`)
    .orderBy(asc(docPermissions.doctype), asc(roles.name), asc(docPermissions.permlevel));
}

async function getRule(db: Db | Tx, id: number) {
  const [r] = await db.select(ruleCols).from(docPermissions).innerJoin(roles, eq(roles.id, docPermissions.roleId)).where(eq(docPermissions.id, id)).limit(1);
  if (!r) throw notFound('Permission rule');
  return r;
}

const ruleSchema = z.object({
  roleId: z.number().int(),
  doctype: z.string(),
  permlevel: z.number().int().min(0).max(9).default(0),
  actions: z.array(z.string()).max(30).default([]),
  onlyIfOwner: z.boolean().default(false),
  isEnabled: z.boolean().default(true),
  remarks: z.string().max(500).default(''),
});

/** Checks and cleans one rule; refuses changes the user has no authority for. */
async function cleanRule(db: Db | Tx, raw: z.infer<typeof ruleSchema>, ctx: PermCtx) {
  const [role] = await db.select().from(roles).where(eq(roles.id, raw.roleId)).limit(1);
  if (!role) throw invalid({ roleId: 'Choose a role from the list.' });
  if (role.name === ADMIN_ROLE) throw new HttpError(409, 'Admin always has every permission; there is nothing to change.');
  const def = DOCTYPES[raw.doctype as Doctype];
  if (!def) throw invalid({ doctype: 'Choose a document type from the list.' });
  if (!ctx.access.isAdmin) {
    if (raw.doctype === 'Role' || raw.doctype === 'User') throw new HttpError(403, 'Only an Admin can change who manages users, roles and permissions.');
    if (ctx.access.roles.includes(role.name)) throw new HttpError(403, `You have the ${role.name} role yourself. Ask an Admin to change its permissions.`);
  }
  const valid = raw.permlevel === 0 ? (def.actions as readonly string[]) : ['read', 'write'];
  const notYet = raw.actions.find((a) => (NOT_YET as Record<string, string>)[a]);
  if (notYet) throw invalid({ actions: `${notYet[0]!.toUpperCase()}${notYet.slice(1)}: ${(NOT_YET as Record<string, string>)[notYet]}.` });
  const bad = raw.actions.filter((a) => !valid.includes(a));
  if (bad.length) throw invalid({ actions: raw.permlevel === 0 ? `${raw.doctype} has no action "${bad[0]}".` : 'Levels above 0 have only Read and Write.' });
  if (raw.permlevel > 0 && !(LEVEL_FIELDS[raw.doctype as Doctype] ?? []).length) throw invalid({ permlevel: `${raw.doctype} has no protected fields, so only level 0 applies.` });
  const actions = [...new Set(raw.actions)];
  // Changing a record without seeing it makes no sense: Read comes with them
  if (actions.length && !actions.includes('read') && valid.includes('read')) actions.unshift('read');
  return { roleName: role.name, actions: valid.filter((a) => actions.includes(a)), onlyIfOwner: raw.permlevel === 0 && def.owner ? raw.onlyIfOwner : false };
}

const show = (r: { actions: string[]; onlyIfOwner: boolean; isEnabled?: boolean }) => ({ actions: r.actions, onlyIfOwner: r.onlyIfOwner, isEnabled: r.isEnabled ?? true });

export async function addRule(db: Db, raw: unknown, ctx: PermCtx) {
  const p = ruleSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ form: 'The form data is not valid.' });
  const c = await cleanRule(db, p.data, ctx);
  if (!c.actions.length) throw invalid({ actions: 'Tick at least one permission.' });
  const [dup] = await db.select({ id: docPermissions.id }).from(docPermissions).where(and(eq(docPermissions.roleId, p.data.roleId), eq(docPermissions.doctype, p.data.doctype), eq(docPermissions.permlevel, p.data.permlevel))).limit(1);
  if (dup) throw invalid({ permlevel: `${c.roleName} already has a rule for ${p.data.doctype} at level ${p.data.permlevel}. Edit that rule instead.` });
  return db.transaction(async (tx) => {
    const [row] = await tx
      .insert(docPermissions)
      .values({ roleId: p.data.roleId, doctype: p.data.doctype, permlevel: p.data.permlevel, actions: c.actions, onlyIfOwner: c.onlyIfOwner, isEnabled: p.data.isEnabled, isCustom: true, createdBy: ctx.userId, updatedBy: ctx.userId })
      .returning();
    await audit(tx, ctx, { action: 'Rule created', targetType: 'Role', target: `${c.roleName} · ${p.data.doctype} · level ${p.data.permlevel}`, doctype: p.data.doctype, next: show({ ...c, isEnabled: p.data.isEnabled }), remarks: p.data.remarks });
    return getRule(tx, row!.id);
  });
}

export async function updateRule(db: Db, id: number, raw: unknown, ctx: PermCtx) {
  const cur = await getRule(db, id);
  const p = ruleSchema.partial({ roleId: true, doctype: true }).safeParse(raw ?? {});
  if (!p.success) throw invalid({ form: 'The form data is not valid.' });
  const merged = { ...p.data, roleId: cur.roleId, doctype: cur.doctype, permlevel: cur.permlevel };
  const c = await cleanRule(db, merged, ctx);
  if (!c.actions.length) throw invalid({ actions: 'Tick at least one permission, or delete the rule.' });
  return db.transaction(async (tx) => {
    await tx.update(docPermissions).set({ actions: c.actions, onlyIfOwner: c.onlyIfOwner, isEnabled: merged.isEnabled, updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(docPermissions.id, id));
    await audit(tx, ctx, { action: 'Rule modified', targetType: 'Role', target: `${cur.roleName} · ${cur.doctype} · level ${cur.permlevel}`, doctype: cur.doctype, previous: show(cur), next: show({ ...c, isEnabled: merged.isEnabled }), remarks: merged.remarks });
    return getRule(tx, id);
  });
}

export async function deleteRule(db: Db, id: number, raw: unknown, ctx: PermCtx) {
  const cur = await getRule(db, id);
  await cleanRule(db, { roleId: cur.roleId, doctype: cur.doctype, permlevel: cur.permlevel, actions: [], onlyIfOwner: false, isEnabled: true, remarks: '' }, ctx);
  const remarks = z.object({ remarks: z.string().max(500).default('') }).safeParse(raw ?? {}).data?.remarks ?? '';
  await db.transaction(async (tx) => {
    await tx.delete(docPermissions).where(eq(docPermissions.id, id));
    await audit(tx, ctx, { action: 'Rule deleted', targetType: 'Role', target: `${cur.roleName} · ${cur.doctype} · level ${cur.permlevel}`, doctype: cur.doctype, previous: show(cur), remarks });
  });
}

/** Old screen's call: set the level 0 ticks of role x document type (no ticks = remove). */
const legacySchema = z.object({ roleId: z.number().int(), doctype: z.string(), actions: z.array(z.string()).max(30).default([]), onlyIfOwner: z.boolean().default(false) });
export async function saveLevel0(db: Db, raw: unknown, ctx: PermCtx) {
  const p = legacySchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ form: 'The form data is not valid.' });
  const c = await cleanRule(db, { ...p.data, permlevel: 0, isEnabled: true, remarks: '' }, ctx);
  const [cur] = await db.select().from(docPermissions).where(and(eq(docPermissions.roleId, p.data.roleId), eq(docPermissions.doctype, p.data.doctype), eq(docPermissions.permlevel, 0))).limit(1);
  if (!c.actions.length) {
    if (cur) await deleteRule(db, cur.id, {}, ctx);
    return { roleId: p.data.roleId, doctype: p.data.doctype, actions: [], onlyIfOwner: false };
  }
  if (cur) await updateRule(db, cur.id, { actions: c.actions, onlyIfOwner: c.onlyIfOwner, isEnabled: true }, ctx);
  else await addRule(db, { roleId: p.data.roleId, doctype: p.data.doctype, permlevel: 0, actions: c.actions, onlyIfOwner: c.onlyIfOwner }, ctx);
  return { roleId: p.data.roleId, doctype: p.data.doctype, actions: c.actions, onlyIfOwner: c.onlyIfOwner };
}

// ---- Levels and fields --------------------------------------------------------------------

const levelSchema = z.object({ doctype: z.string(), level: z.number().int().min(1).max(9), name: z.string().trim().min(2).max(60), description: z.string().trim().max(300).default('') });
export async function saveLevel(db: Db, raw: unknown, ctx: PermCtx) {
  const p = levelSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ name: 'Level 1-9 and a name of 2 to 60 characters.' });
  if (!ctx.access.isAdmin) throw new HttpError(403, 'Only an Admin can change permission levels.');
  if (!(LEVEL_FIELDS[p.data.doctype as Doctype] ?? []).length) throw invalid({ doctype: `${p.data.doctype} has no protected fields.` });
  const [cur] = await db.select().from(permissionLevels).where(and(eq(permissionLevels.doctype, p.data.doctype), eq(permissionLevels.level, p.data.level))).limit(1);
  await db.transaction(async (tx) => {
    await tx.insert(permissionLevels).values(p.data).onConflictDoUpdate({ target: [permissionLevels.doctype, permissionLevels.level], set: { name: p.data.name, description: p.data.description } });
    await audit(tx, ctx, { action: cur ? 'Level renamed' : 'Level created', targetType: 'Level', target: `${p.data.doctype} · level ${p.data.level}`, doctype: p.data.doctype, previous: cur ? { name: cur.name, description: cur.description } : null, next: { name: p.data.name, description: p.data.description } });
  });
  return meta(db);
}

const fieldSchema = z.object({ doctype: z.string(), field: z.string(), level: z.number().int().min(0).max(9), remarks: z.string().max(500).default('') });
export async function setFieldLevel(db: Db, raw: unknown, ctx: PermCtx) {
  const p = fieldSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ level: 'Choose a level from 0 to 9.' });
  if (!ctx.access.isAdmin) throw new HttpError(403, 'Only an Admin can move fields between permission levels.');
  const def = (LEVEL_FIELDS[p.data.doctype as Doctype] ?? []).find((f) => f.key === p.data.field);
  if (!def) throw invalid({ field: 'Choose a protected field from the list.' });
  if (p.data.level > 0) {
    const [named] = await db.select().from(permissionLevels).where(and(eq(permissionLevels.doctype, p.data.doctype), eq(permissionLevels.level, p.data.level))).limit(1);
    if (!named) throw invalid({ level: `Name level ${p.data.level} of ${p.data.doctype} first.` });
  }
  const [cur] = await db.select().from(permissionLevelFields).where(and(eq(permissionLevelFields.doctype, p.data.doctype), eq(permissionLevelFields.fieldName, p.data.field))).limit(1);
  await db.transaction(async (tx) => {
    if (p.data.level === 0) await tx.delete(permissionLevelFields).where(and(eq(permissionLevelFields.doctype, p.data.doctype), eq(permissionLevelFields.fieldName, p.data.field)));
    else
      await tx
        .insert(permissionLevelFields)
        .values({ doctype: p.data.doctype, fieldName: p.data.field, permlevel: p.data.level })
        .onConflictDoUpdate({ target: [permissionLevelFields.doctype, permissionLevelFields.fieldName], set: { permlevel: p.data.level } });
    await audit(tx, ctx, { action: 'Field level changed', targetType: 'Field', target: `${p.data.doctype} · ${def.label}`, doctype: p.data.doctype, previous: { level: cur?.permlevel ?? 0 }, next: { level: p.data.level }, remarks: p.data.remarks });
  });
  return meta(db);
}

// ---- Restore Original Permissions, snapshots ------------------------------------------------------

type Snap = { roleName: string; doctype: string; permlevel: number; actions: string[]; onlyIfOwner: boolean; isEnabled: boolean; isCustom: boolean };
async function currentRules(db: Db | Tx, doctype?: string): Promise<Snap[]> {
  return db
    .select({ roleName: roles.name, doctype: docPermissions.doctype, permlevel: docPermissions.permlevel, actions: docPermissions.actions, onlyIfOwner: docPermissions.onlyIfOwner, isEnabled: docPermissions.isEnabled, isCustom: docPermissions.isCustom })
    .from(docPermissions)
    .innerJoin(roles, eq(roles.id, docPermissions.roleId))
    .where(doctype ? eq(docPermissions.doctype, doctype) : sql`true`);
}
const keyOf = (r: { roleName: string; doctype: string; permlevel: number }) => `${r.roleName.toLowerCase()}|${r.doctype}|${r.permlevel}`;
const sameRule = (a: Snap, b: Omit<Snap, 'isCustom'>) => a.onlyIfOwner === b.onlyIfOwner && a.isEnabled === b.isEnabled && [...a.actions].sort().join() === [...b.actions].sort().join();

export type Change = { kind: 'add' | 'remove' | 'change'; role: string; doctype: string; permlevel: number; from: string[] | null; to: string[] | null; custom: boolean; roleMissing?: boolean };

/** What a restore (or roll-back) would change: target rules vs. today. */
async function diff(db: Db | Tx, target: Omit<Snap, 'isCustom'>[], doctype?: string): Promise<Change[]> {
  const now = await currentRules(db, doctype);
  const existing = new Set((await db.select({ name: roles.name }).from(roles)).map((r) => r.name.toLowerCase()));
  const want = new Map(target.filter((t) => !doctype || t.doctype === doctype).map((t) => [keyOf(t), t]));
  const have = new Map(now.map((n) => [keyOf(n), n]));
  const out: Change[] = [];
  for (const [k, n] of have) {
    const t = want.get(k);
    if (!t) out.push({ kind: 'remove', role: n.roleName, doctype: n.doctype, permlevel: n.permlevel, from: n.actions, to: null, custom: n.isCustom });
    else if (!sameRule(n, t)) out.push({ kind: 'change', role: n.roleName, doctype: n.doctype, permlevel: n.permlevel, from: n.actions, to: t.actions, custom: n.isCustom });
  }
  for (const [k, t] of want) if (!have.has(k)) out.push({ kind: 'add', role: t.roleName, doctype: t.doctype, permlevel: t.permlevel, from: null, to: t.actions, custom: false, roleMissing: !existing.has(t.roleName.toLowerCase()) });
  return out.sort((a, b) => a.doctype.localeCompare(b.doctype) || a.role.localeCompare(b.role) || a.permlevel - b.permlevel);
}

const defaults = async (db: Db | Tx) => (await db.select().from(permissionDefaults)).map((d) => ({ roleName: d.roleName, doctype: d.doctype, permlevel: d.permlevel, actions: d.actions, onlyIfOwner: d.onlyIfOwner, isEnabled: true }));

const restoreSchema = z.object({ doctype: z.string().optional(), confirm: z.boolean().default(false), remarks: z.string().max(500).default('') });

export async function restorePreview(db: Db, raw: unknown) {
  const p = restoreSchema.safeParse(raw ?? {});
  if (!p.success || (p.data.doctype && !DOCTYPES[p.data.doctype as Doctype])) throw invalid({ doctype: 'Choose a document type, or leave it empty for all.' });
  const changes = await diff(db, await defaults(db), p.data.doctype || undefined);
  return { doctype: p.data.doctype || null, changes, customRemoved: changes.filter((c) => c.kind === 'remove' && c.custom).length };
}

/** Replace the rules (of one document type, or all) with `target`, after taking a snapshot. */
async function apply(db: Db, target: Omit<Snap, 'isCustom'>[], doctype: string | undefined, ctx: PermCtx, label: string, remarks: string) {
  const changes = await diff(db, target, doctype);
  return db.transaction(async (tx) => {
    const [snap] = await tx.insert(permissionSnapshots).values({ reason: `Before ${label}${doctype ? ` (${doctype})` : ''}`, data: await currentRules(tx), takenBy: ctx.userId }).returning({ id: permissionSnapshots.id });
    const roleIds = new Map((await tx.select({ id: roles.id, name: roles.name }).from(roles)).map((r) => [r.name.toLowerCase(), r.id]));
    await tx.delete(docPermissions).where(and(doctype ? eq(docPermissions.doctype, doctype) : sql`true`, sql`${docPermissions.roleId} in (select id from roles where name <> ${ADMIN_ROLE})`));
    const rows = target
      .filter((t) => (!doctype || t.doctype === doctype) && roleIds.has(t.roleName.toLowerCase()) && DOCTYPES[t.doctype as Doctype] && t.actions.length)
      .map((t) => ({ roleId: roleIds.get(t.roleName.toLowerCase())!, doctype: t.doctype, permlevel: t.permlevel, actions: t.actions, onlyIfOwner: t.onlyIfOwner, isEnabled: t.isEnabled, isCustom: 'isCustom' in t ? Boolean((t as Snap).isCustom) : false, createdBy: ctx.userId, updatedBy: ctx.userId }));
    if (rows.length) await tx.insert(docPermissions).values(rows);
    await audit(tx, ctx, { action: label, targetType: 'Permissions', target: doctype ?? 'All document types', doctype: doctype ?? null, previous: { snapshotId: snap!.id }, next: { added: changes.filter((c) => c.kind === 'add').length, removed: changes.filter((c) => c.kind === 'remove').length, changed: changes.filter((c) => c.kind === 'change').length }, remarks });
    return { snapshotId: snap!.id, changes };
  });
}

export async function restoreDefaults(db: Db, raw: unknown, ctx: PermCtx) {
  if (!ctx.access.isAdmin) throw new HttpError(403, 'Only an Admin can restore the original permissions.');
  const p = restoreSchema.safeParse(raw ?? {});
  if (!p.success || (p.data.doctype && !DOCTYPES[p.data.doctype as Doctype])) throw invalid({ doctype: 'Choose a document type, or leave it empty for all.' });
  if (!p.data.confirm) throw invalid({ confirm: 'Look at the preview and confirm the restore.' });
  return apply(db, await defaults(db), p.data.doctype || undefined, ctx, 'Original permissions restored', p.data.remarks);
}

export async function listSnapshots(db: Db) {
  return db
    .select({ id: permissionSnapshots.id, reason: permissionSnapshots.reason, takenAt: permissionSnapshots.takenAt, by: users.fullName, rules: sql<number>`jsonb_array_length(${permissionSnapshots.data})` })
    .from(permissionSnapshots)
    .leftJoin(users, eq(users.id, permissionSnapshots.takenBy))
    .orderBy(desc(permissionSnapshots.takenAt))
    .limit(50);
}

export async function takeSnapshot(db: Db, raw: unknown, ctx: PermCtx) {
  const reason = z.object({ reason: z.string().trim().max(300).default('') }).safeParse(raw ?? {}).data?.reason || 'Saved by hand';
  const [s] = await db.insert(permissionSnapshots).values({ reason, data: await currentRules(db), takenBy: ctx.userId }).returning();
  await audit(db, ctx, { action: 'Snapshot saved', targetType: 'Permissions', target: reason, next: { snapshotId: s!.id } });
  return { id: s!.id };
}

async function snapshot(db: Db, id: number) {
  const [s] = await db.select().from(permissionSnapshots).where(eq(permissionSnapshots.id, id)).limit(1);
  if (!s) throw notFound('Snapshot');
  return s;
}
export async function rollbackPreview(db: Db, id: number) {
  const s = await snapshot(db, id);
  return { snapshotId: id, changes: await diff(db, s.data) };
}
export async function rollback(db: Db, id: number, raw: unknown, ctx: PermCtx) {
  if (!ctx.access.isAdmin) throw new HttpError(403, 'Only an Admin can roll permissions back.');
  const s = await snapshot(db, id);
  const p = restoreSchema.safeParse(raw ?? {});
  if (!p.data?.confirm) throw invalid({ confirm: 'Look at the preview and confirm the roll-back.' });
  return apply(db, s.data, undefined, ctx, `Rolled back to snapshot #${id}`, p.data.remarks);
}
