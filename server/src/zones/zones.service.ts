/**
 * Service zones: a saved list that users add to from the screens.
 * Used by sites now, and by engineers and dispatch later.
 */
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { zones, type Zone } from '../db/schema.js';
import { invalid } from '../lib/errors.js';

export async function listZones(db: Db, { activeOnly = false } = {}) {
  return db
    .select({ id: zones.id, name: zones.name, isActive: zones.isActive })
    .from(zones)
    .where(and(isNull(zones.deletedAt), activeOnly ? eq(zones.isActive, true) : sql`true`))
    .orderBy(asc(zones.name));
}

export async function getZone(db: Db, id: number): Promise<Zone | null> {
  const [row] = await db.select().from(zones).where(and(eq(zones.id, id), isNull(zones.deletedAt))).limit(1);
  return row ?? null;
}

const nameSchema = z.object({ name: z.string().default('') });

/** Add a zone. Name: 2-60 characters, not already used (any letter case). */
export async function createZone(db: Db, raw: unknown, userId: number) {
  const parsed = nameSchema.safeParse(raw ?? {});
  const name = (parsed.success ? parsed.data.name : '').trim().replace(/\s+/g, ' ');

  if (name.length < 2 || name.length > 60) throw invalid({ name: 'Zone name must be 2 to 60 characters.' });
  if (!/^[\p{L}\p{N} .,&()'/-]+$/u.test(name)) {
    throw invalid({ name: 'Use letters, numbers, spaces and - & ( ) . , / only.' });
  }

  const [existing] = await db
    .select({ id: zones.id })
    .from(zones)
    .where(and(sql`lower(${zones.name}) = lower(${name})`, isNull(zones.deletedAt)))
    .limit(1);
  if (existing) throw invalid({ name: `Zone "${name}" already exists.` });

  try {
    const [row] = await db.insert(zones).values({ name, createdBy: userId, updatedBy: userId }).returning();
    return row!;
  } catch (err) {
    // Two people adding the same zone at the same moment
    if ((err as { cause?: { constraint?: string } }).cause?.constraint === 'zones_name_unique') {
      throw invalid({ name: `Zone "${name}" already exists.` });
    }
    throw err;
  }
}
