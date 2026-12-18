/**
 * Skill master (module 1.6). A saved list users add to and edit.
 *
 * Rules:
 *  - name 2-80 characters, unique (any letter case)
 *  - category is one of the asset categories, so jobs can be matched later
 *  - a skill is never deleted; switch it off (inactive) instead.
 *    Inactive skills cannot be given to engineers, but engineers who
 *    already have one keep it.
 */
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { ASSET_CATEGORIES, skills, type Skill } from '../db/schema.js';
import { invalid, notFound } from '../lib/errors.js';
import { isOption } from '../options/options.service.js';

export async function listSkills(db: Db) {
  return db
    .select({
      id: skills.id,
      name: skills.name,
      category: skills.category,
      isActive: skills.isActive,
      engineersCount: sql<number>`(select count(*)::int from engineer_skills es join engineers e on e.id = es.engineer_id
        where es.skill_id = "skills"."id" and e.deleted_at is null)`,
      relatedIds: sql<number[]>`coalesce((select array_agg(case when r.skill_id = "skills"."id" then r.related_skill_id else r.skill_id end)
        from skill_relations r where r.skill_id = "skills"."id" or r.related_skill_id = "skills"."id"), '{}')`,
    })
    .from(skills)
    .where(isNull(skills.deletedAt))
    .orderBy(asc(skills.category), asc(skills.name));
}

export async function getSkill(db: Db, id: number): Promise<Skill> {
  const [row] = await db.select().from(skills).where(and(eq(skills.id, id), isNull(skills.deletedAt))).limit(1);
  if (!row) throw notFound('Skill');
  return row;
}

const inputSchema = z.object({
  name: z.string().default(''),
  category: z.string().default(''),
  isActive: z.boolean().default(true),
});

async function validate(db: Db, raw: unknown, ownId?: number) {
  const parsed = inputSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const name = parsed.data.name.trim().replace(/\s+/g, ' ');
  const fields: Record<string, string> = {};

  if (name.length < 2 || name.length > 80) fields.name = 'Skill name must be 2 to 80 characters.';
  else if (!/^[\p{L}\p{N} .,&()'/+-]+$/u.test(name)) fields.name = 'Use letters, numbers, spaces and - & ( ) . , / + only.';
  let currentCategory: string | null = null;
  if (ownId) [{ c: currentCategory = null } = { c: null }] = await db.select({ c: skills.category }).from(skills).where(eq(skills.id, ownId)).limit(1);
  if (!(await isOption(db, 'assetCategories', parsed.data.category, currentCategory))) fields.category = 'Choose a category from the list.';

  if (!fields.name) {
    const [dup] = await db
      .select({ id: skills.id })
      .from(skills)
      .where(and(sql`lower(${skills.name}) = lower(${name})`, isNull(skills.deletedAt), ownId ? ne(skills.id, ownId) : sql`true`))
      .limit(1);
    if (dup) fields.name = `Skill "${name}" already exists.`;
  }
  if (Object.keys(fields).length) throw invalid(fields);
  return { name, category: parsed.data.category, isActive: parsed.data.isActive };
}

async function catchDuplicate<T>(name: string, run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    if ((err as { cause?: { constraint?: string } }).cause?.constraint === 'skills_name_unique') {
      throw invalid({ name: `Skill "${name}" already exists.` });
    }
    throw err;
  }
}

export async function createSkill(db: Db, raw: unknown, userId: number) {
  const values = await validate(db, raw);
  return catchDuplicate(values.name, async () => {
    const [row] = await db.insert(skills).values({ ...values, createdBy: userId, updatedBy: userId }).returning();
    return row!;
  });
}

export async function updateSkill(db: Db, id: number, raw: unknown, userId: number) {
  await getSkill(db, id);
  const values = await validate(db, raw, id);
  return catchDuplicate(values.name, async () => {
    const [row] = await db
      .update(skills)
      .set({ ...values, updatedBy: userId, updatedAt: new Date() })
      .where(eq(skills.id, id))
      .returning();
    return row!;
  });
}
