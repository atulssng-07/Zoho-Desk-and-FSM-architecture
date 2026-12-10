/**
 * Dropdown Options: Admin-editable values for the lists in registry.ts.
 *  - Add: new value at the end (unique in its list, any letter case)
 *  - Rename: also changes every record that has the old value (one transaction)
 *  - Hide: not offered for new entries; records that have it keep it
 *  - Delete: only when no record uses it
 *  - Locked (system) values: no rename, hide or delete
 *  - A list always keeps at least one visible value
 */
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { selectOptions } from '../db/schema.js';
import { HttpError, invalid } from '../lib/errors.js';
import { EDITABLE_LISTS, FIXED_LISTS, isListKey, LIST_KEYS, type ListKey, type Usage } from './registry.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

/** Visible values of every editable list, in order (for forms). */
export async function activeOptions(db: Db | Tx): Promise<Record<ListKey, string[]>> {
  const rows = await db
    .select({ k: selectOptions.listKey, v: selectOptions.value })
    .from(selectOptions)
    .where(eq(selectOptions.isActive, true))
    .orderBy(asc(selectOptions.sortOrder), asc(selectOptions.id));
  const out = Object.fromEntries(LIST_KEYS.map((k) => [k, [] as string[]])) as Record<ListKey, string[]>;
  for (const r of rows) if (isListKey(r.k)) out[r.k].push(r.v);
  return out;
}

/** Every value, hidden ones too (lists and filters show old records' values). */
export async function allOptions(db: Db | Tx): Promise<Record<ListKey, string[]>> {
  const rows = await db
    .select({ k: selectOptions.listKey, v: selectOptions.value })
    .from(selectOptions)
    .orderBy(asc(selectOptions.sortOrder), asc(selectOptions.id));
  const out = Object.fromEntries(LIST_KEYS.map((k) => [k, [] as string[]])) as Record<ListKey, string[]>;
  for (const r of rows) if (isListKey(r.k)) out[r.k].push(r.v);
  return out;
}

/**
 * For validating a form: visible values, plus the value the record already has
 * (an old record keeps a value that was hidden later).
 */
export async function optionChecker(db: Db | Tx) {
  const active = await activeOptions(db);
  return (key: ListKey, value: unknown, current?: string | null) =>
    typeof value === 'string' && value !== '' && (active[key].includes(value) || (current != null && value === current));
}

export async function isOption(db: Db | Tx, key: ListKey, value: unknown, current?: string | null) {
  return (await optionChecker(db))(key, value, current);
}

// ---- Setup screen -----------------------------------------------------------

async function usedCount(db: Db | Tx, key: ListKey, value: string): Promise<number> {
  let total = 0;
  for (const u of EDITABLE_LISTS[key].usage as Usage[]) {
    const cond = u.array ? sql`${value} = any(${sql.identifier(u.column)})` : sql`${sql.identifier(u.column)} = ${value}`;
    const r = await db.execute<{ n: number }>(sql`select count(*)::int as n from ${sql.identifier(u.table)} where ${cond}`);
    total += Number(r.rows[0]?.n ?? 0);
  }
  return total;
}

export async function listOptionSetup(db: Db) {
  const rows = await db.select().from(selectOptions).orderBy(asc(selectOptions.sortOrder), asc(selectOptions.id));
  const lists = [];
  for (const key of LIST_KEYS) {
    const def = EDITABLE_LISTS[key];
    const values = [];
    for (const r of rows.filter((r) => r.listKey === key)) {
      values.push({
        id: r.id,
        value: r.value,
        isActive: r.isActive,
        isSystem: r.isSystem,
        lockedReason: r.isSystem ? ((def.locked as Record<string, string>)[r.value] ?? 'Used by program rules.') : null,
        usedCount: await usedCount(db, key, r.value),
      });
    }
    lists.push({ key, label: def.label, module: def.module, help: def.help, maxLength: def.maxLength, usedIn: def.usage.map((u) => u.label).join(', '), values });
  }
  const fixed = Object.entries(FIXED_LISTS).map(([key, f]) => ({ key, ...f, values: [...f.values] }));
  return { lists, fixed };
}

const valueSchema = z.object({ value: z.string() });

function cleanValue(key: ListKey, raw: unknown) {
  const parsed = valueSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ value: 'Enter a value.' });
  const value = parsed.data.value.trim().replace(/\s+/g, ' ');
  const max = EDITABLE_LISTS[key].maxLength;
  if (!value) throw invalid({ value: 'Enter a value.' });
  if (value.length > max) throw invalid({ value: `At most ${max} characters for ${EDITABLE_LISTS[key].label}.` });
  if (/[<>]/.test(value)) throw invalid({ value: 'Do not use < or >.' });
  return value;
}

async function assertUnique(db: Db | Tx, key: ListKey, value: string, ownId?: number) {
  const [dup] = await db
    .select({ id: selectOptions.id, value: selectOptions.value, isActive: selectOptions.isActive })
    .from(selectOptions)
    .where(and(eq(selectOptions.listKey, key), sql`lower(${selectOptions.value}) = lower(${value})`))
    .limit(1);
  if (dup && dup.id !== ownId) {
    throw invalid({ value: dup.isActive ? `"${dup.value}" is already in the list.` : `"${dup.value}" is already in the list but hidden. Show it instead.` });
  }
}

function listKeyOf(raw: string): ListKey {
  if (!isListKey(raw)) throw new HttpError(404, 'Dropdown list not found.');
  return raw;
}

async function getOption(db: Db | Tx, id: number) {
  const [row] = await db.select().from(selectOptions).where(eq(selectOptions.id, id)).limit(1);
  if (!row || !isListKey(row.listKey)) throw new HttpError(404, 'Option not found.');
  return { ...row, listKey: row.listKey as ListKey };
}

export async function addOption(db: Db, rawKey: string, raw: unknown, userId: number) {
  const key = listKeyOf(rawKey);
  const value = cleanValue(key, raw);
  await assertUnique(db, key, value);
  const [{ max }] = (await db
    .select({ max: sql<number>`coalesce(max(${selectOptions.sortOrder}), 0)::int` })
    .from(selectOptions)
    .where(eq(selectOptions.listKey, key))) as [{ max: number }];
  try {
    const [row] = await db.insert(selectOptions).values({ listKey: key, value, sortOrder: max + 10, updatedBy: userId }).returning();
    return row!;
  } catch (err) {
    if ((err as { code?: string }).code === '23505') throw invalid({ value: `"${value}" is already in the list.` });
    throw err;
  }
}

const updateSchema = z.object({ value: z.string().optional(), isActive: z.boolean().optional() });

export async function updateOption(db: Db, id: number, raw: unknown, userId: number) {
  const parsed = updateSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  return db.transaction(async (tx) => {
    const opt = await getOption(tx, id);
    const def = EDITABLE_LISTS[opt.listKey];
    const set: Partial<typeof selectOptions.$inferInsert> = { updatedBy: userId, updatedAt: new Date() };
    let renamed = 0;

    if (parsed.data.value !== undefined) {
      const value = cleanValue(opt.listKey, { value: parsed.data.value });
      if (value !== opt.value) {
        if (opt.isSystem) throw new HttpError(409, `"${opt.value}" is used by program rules and cannot be renamed.`);
        await assertUnique(tx, opt.listKey, value, opt.id);
        // Records keep pointing at the right option: change them too
        for (const u of def.usage as Usage[]) {
          const t = sql.identifier(u.table);
          const c = sql.identifier(u.column);
          const r = u.array
            ? await tx.execute(sql`update ${t} set ${c} = array_replace(${c}, ${opt.value}, ${value}) where ${opt.value} = any(${c})`)
            : await tx.execute(sql`update ${t} set ${c} = ${value} where ${c} = ${opt.value}`);
          renamed += r.rowCount ?? 0;
        }
        set.value = value;
      }
    }

    if (parsed.data.isActive !== undefined && parsed.data.isActive !== opt.isActive) {
      if (opt.isSystem) throw new HttpError(409, `"${opt.value}" is used by program rules and cannot be hidden.`);
      if (!parsed.data.isActive) await assertOneLeft(tx, opt.listKey, opt.id);
      set.isActive = parsed.data.isActive;
    }

    const [row] = await tx.update(selectOptions).set(set).where(eq(selectOptions.id, id)).returning();
    return { ...row!, renamedRecords: renamed };
  });
}

async function assertOneLeft(db: Db | Tx, key: ListKey, leavingId: number) {
  const [{ n }] = (await db
    .select({ n: sql<number>`count(*)::int` })
    .from(selectOptions)
    .where(and(eq(selectOptions.listKey, key), eq(selectOptions.isActive, true), sql`${selectOptions.id} <> ${leavingId}`))) as [{ n: number }];
  if (n < 1) throw new HttpError(409, `${EDITABLE_LISTS[key].label} needs at least one value.`);
}

export async function deleteOption(db: Db, id: number) {
  return db.transaction(async (tx) => {
    const opt = await getOption(tx, id);
    if (opt.isSystem) throw new HttpError(409, `"${opt.value}" is used by program rules and cannot be deleted.`);
    const used = await usedCount(tx, opt.listKey, opt.value);
    if (used > 0) {
      throw new HttpError(409, `"${opt.value}" is used in ${used} record${used === 1 ? '' : 's'}. Hide it instead: old records keep it, new ones cannot pick it.`, undefined, { usedCount: used });
    }
    if (opt.isActive) await assertOneLeft(tx, opt.listKey, opt.id);
    await tx.delete(selectOptions).where(eq(selectOptions.id, id));
  });
}

const orderSchema = z.object({ ids: z.array(z.number().int()).max(500) });

/** Save the order shown on screen: ids in the new order. */
export async function reorderOptions(db: Db, rawKey: string, raw: unknown, userId: number) {
  const key = listKeyOf(rawKey);
  const parsed = orderSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  return db.transaction(async (tx) => {
    const rows = await tx.select({ id: selectOptions.id }).from(selectOptions).where(eq(selectOptions.listKey, key));
    const have = new Set(rows.map((r) => r.id));
    const ids = parsed.data.ids;
    if (ids.length !== have.size || new Set(ids).size !== ids.length || ids.some((i) => !have.has(i))) {
      throw new HttpError(409, 'The list changed meanwhile. Reload and try again.');
    }
    for (const [n, optId] of ids.entries()) {
      await tx.update(selectOptions).set({ sortOrder: (n + 1) * 10, updatedBy: userId, updatedAt: new Date() }).where(eq(selectOptions.id, optId));
    }
    return { ok: true };
  });
}
