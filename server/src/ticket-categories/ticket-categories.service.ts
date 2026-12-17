/**
 * 1.7 Ticket Category: what a ticket is about, in two levels
 * (e.g. CCTV > NVR not recording).
 *
 * Rules:
 *  - name 2-80 characters, unique at its level (any letter case)
 *  - sub-category: its parent must be an active top-level category
 *    (only two levels; a category that has sub-categories can't become one)
 *  - default priority P1-P4 required
 *  - skill needed: optional, an active skill (a category may keep a skill switched off later)
 *  - estimated time: optional, more than 0 and at most 200 hours, in quarter hours
 *  - never deleted; switch off instead. Switching off a top-level category
 *    switches off its sub-categories too; a sub-category can't be switched on
 *    while its parent is off.
 */
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { PRIORITIES, skills, ticketCategories, type TicketCategory } from '../db/schema.js';
import { invalid, notFound } from '../lib/errors.js';

/** All categories, top level first then each one's sub-categories, with skill name. */
export async function listCategories(db: Db) {
  const rows = await db
    .select({
      id: ticketCategories.id,
      categoryName: ticketCategories.categoryName,
      parentId: ticketCategories.parentId,
      defaultPriority: ticketCategories.defaultPriority,
      skillId: ticketCategories.skillId,
      skillName: skills.name,
      estHours: ticketCategories.estHours,
      isActive: ticketCategories.isActive,
    })
    .from(ticketCategories)
    .leftJoin(skills, eq(skills.id, ticketCategories.skillId))
    .where(isNull(ticketCategories.deletedAt))
    .orderBy(sql`lower(${ticketCategories.categoryName})`, asc(ticketCategories.id));

  const tops = rows.filter((r) => r.parentId === null);
  return tops.flatMap((t) => [t, ...rows.filter((r) => r.parentId === t.id)]);
}

export async function getCategory(db: Db, id: number): Promise<TicketCategory> {
  const [row] = await db
    .select()
    .from(ticketCategories)
    .where(and(eq(ticketCategories.id, id), isNull(ticketCategories.deletedAt)))
    .limit(1);
  if (!row) throw notFound('Work Order category');
  return row;
}

const inputSchema = z.object({
  categoryName: z.string().default(''),
  parentId: z.union([z.number(), z.string()]).nullable().optional(),
  defaultPriority: z.string().default(''),
  skillId: z.union([z.number(), z.string()]).nullable().optional(),
  estHours: z.union([z.number(), z.string()]).nullable().optional(),
  isActive: z.boolean().default(true),
});

const blankToNull = (v: unknown) => (v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ? null : Number(v));

async function validate(db: Db, raw: unknown, current?: TicketCategory) {
  const parsed = inputSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const fields: Record<string, string> = {};

  const categoryName = i.categoryName.trim().replace(/\s+/g, ' ');
  if (categoryName.length < 2 || categoryName.length > 80) fields.categoryName = 'Name must be 2 to 80 characters.';

  // Parent (sub-category)
  const parentId = blankToNull(i.parentId);
  let parent: TicketCategory | null = null;
  if (parentId !== null) {
    parent = Number.isInteger(parentId) ? await getCategory(db, parentId).catch(() => null) : null;
    if (!parent || parent.parentId !== null) fields.parentId = 'Choose a top-level category.';
    else if (current && parent.id === current.id) fields.parentId = 'A category cannot sit under itself.';
    else if (!parent.isActive && parent.id !== current?.parentId) fields.parentId = `"${parent.categoryName}" is switched off.`;
    else if (current && current.parentId === null) {
      const [child] = await db
        .select({ id: ticketCategories.id })
        .from(ticketCategories)
        .where(and(eq(ticketCategories.parentId, current.id), isNull(ticketCategories.deletedAt)))
        .limit(1);
      if (child) fields.parentId = 'This category has sub-categories, so it must stay top level.';
    }
  }

  if (!(PRIORITIES as readonly string[]).includes(i.defaultPriority)) fields.defaultPriority = 'Choose P1, P2, P3 or P4.';

  const skillId = blankToNull(i.skillId);
  if (skillId !== null) {
    const [skill] = Number.isInteger(skillId)
      ? await db.select().from(skills).where(and(eq(skills.id, skillId), isNull(skills.deletedAt))).limit(1)
      : [];
    if (!skill) fields.skillId = 'Choose a skill from the list.';
    else if (!skill.isActive && skill.id !== current?.skillId) fields.skillId = `"${skill.name}" is switched off.`;
  }

  const estHours = blankToNull(i.estHours);
  if (estHours !== null && (Number.isNaN(estHours) || estHours <= 0 || estHours > 200 || Math.round(estHours * 4) !== estHours * 4)) {
    fields.estHours = 'Enter hours more than 0 and up to 200, in quarter hours (e.g. 1.5 or 2.25).';
  }

  if (i.isActive && parent && !parent.isActive) fields.isActive = `Switch on "${parent.categoryName}" first.`;

  if (!fields.categoryName && !fields.parentId) {
    const [dup] = await db
      .select({ id: ticketCategories.id })
      .from(ticketCategories)
      .where(
        and(
          sql`coalesce(${ticketCategories.parentId}, 0) = ${parentId ?? 0}`,
          sql`lower(${ticketCategories.categoryName}) = lower(${categoryName})`,
          isNull(ticketCategories.deletedAt),
          current ? ne(ticketCategories.id, current.id) : sql`true`,
        ),
      )
      .limit(1);
    if (dup) fields.categoryName = parent ? `"${parent.categoryName}" already has "${categoryName}".` : `Category "${categoryName}" already exists.`;
  }

  if (Object.keys(fields).length) throw invalid(fields);
  return {
    categoryName,
    parentId,
    defaultPriority: i.defaultPriority as (typeof PRIORITIES)[number],
    skillId,
    estHours,
    isActive: i.isActive,
  };
}

async function catchDuplicate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if ((err as { cause?: { constraint?: string } }).cause?.constraint === 'ticket_categories_name_unique') {
      throw invalid({ categoryName: 'A category with this name already exists at this level.' });
    }
    throw err;
  }
}

export async function createCategory(db: Db, raw: unknown, userId: number) {
  const values = await validate(db, raw);
  return catchDuplicate(async () => {
    const [row] = await db.insert(ticketCategories).values({ ...values, createdBy: userId, updatedBy: userId }).returning();
    return row!;
  });
}

export async function updateCategory(db: Db, id: number, raw: unknown, userId: number) {
  const current = await getCategory(db, id);
  const values = await validate(db, raw, current);
  return catchDuplicate(() =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .update(ticketCategories)
        .set({ ...values, updatedBy: userId, updatedAt: new Date() })
        .where(eq(ticketCategories.id, id))
        .returning();
      // Switching off a top-level category switches off its sub-categories
      if (!values.isActive && values.parentId === null) {
        await tx
          .update(ticketCategories)
          .set({ isActive: false, updatedBy: userId, updatedAt: new Date() })
          .where(and(eq(ticketCategories.parentId, id), eq(ticketCategories.isActive, true)));
      }
      return row!;
    }),
  );
}
