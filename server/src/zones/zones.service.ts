/**
 * Service zones (Setup → Zones): a zone belongs to a state and lists the
 * cities / districts / areas it covers. Sites and engineers point to a zone;
 * the site form picks the zone from the site's state and city.
 */
import { and, asc, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { engineers, sites, zones, type Zone } from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { isOption } from '../options/options.service.js';

export async function listZones(db: Db, { activeOnly = false } = {}) {
  return db
    .select({
      id: zones.id,
      name: zones.name,
      state: zones.state,
      locations: zones.locations,
      notes: zones.notes,
      isActive: zones.isActive,
      siteCount: sql<number>`(select count(*)::int from sites s where s.zone_id = "zones"."id" and s.deleted_at is null)`,
      engineerCount: sql<number>`(select count(*)::int from engineers e where e.base_zone_id = "zones"."id" and e.deleted_at is null)`,
    })
    .from(zones)
    .where(and(isNull(zones.deletedAt), activeOnly ? eq(zones.isActive, true) : sql`true`))
    .orderBy(asc(zones.name));
}

export async function getZone(db: Db, id: number): Promise<Zone | null> {
  const [row] = await db.select().from(zones).where(and(eq(zones.id, id), isNull(zones.deletedAt))).limit(1);
  return row ?? null;
}

const inputSchema = z.object({
  name: z.string().default(''),
  state: z.string().default(''),
  locations: z.union([z.array(z.string()), z.string()]).default([]),
  notes: z.string().default(''),
  isActive: z.boolean().optional(),
});

const NAME_RE = /^[\p{L}\p{N} .,&()'/-]+$/u;
const clean = (s: string) => s.trim().replace(/\s+/g, ' ');

/** "Dehradun, Mussoorie; Vikasnagar" or a list → unique, tidy names. */
function cleanLocations(raw: string[] | string) {
  const parts = (Array.isArray(raw) ? raw : raw.split(/[,;\n]/)).map(clean).filter(Boolean);
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of parts) {
    if (seen.has(p.toLowerCase())) continue;
    seen.add(p.toLowerCase());
    out.push(p);
  }
  return out;
}

async function validate(db: Db, raw: unknown, current?: Zone) {
  const parsed = inputSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ name: 'The form data is not valid.' });
  const i = parsed.data;
  const f: Record<string, string> = {};
  const name = clean(i.name);
  if (name.length < 2 || name.length > 60) f.name = 'Zone name must be 2 to 60 characters.';
  else if (!NAME_RE.test(name)) f.name = 'Use letters, numbers, spaces and - & ( ) . , / only.';
  else {
    const [dup] = await db
      .select({ id: zones.id })
      .from(zones)
      .where(and(sql`lower(${zones.name}) = lower(${name})`, isNull(zones.deletedAt), current ? ne(zones.id, current.id) : sql`true`))
      .limit(1);
    if (dup) f.name = `Zone "${name}" already exists.`;
  }

  const state = clean(i.state);
  if (state && !(await isOption(db, 'states', state, current?.state))) f.state = 'Choose a state from the list, or leave it blank for a zone across states.';

  const locations = cleanLocations(i.locations);
  if (locations.length > 200) f.locations = 'At most 200 locations in one zone.';
  const bad = locations.find((l) => l.length < 2 || l.length > 60 || !NAME_RE.test(l));
  if (bad) f.locations = `"${bad}" is not a valid place name (2 to 60 letters, numbers, - & ( ) . , /).`;
  if (!f.locations && locations.length) {
    // A city in two zones of the same state would make the automatic choice ambiguous
    const others = await db
      .select({ name: zones.name, state: zones.state, locations: zones.locations })
      .from(zones)
      .where(and(isNull(zones.deletedAt), eq(zones.isActive, true), current ? ne(zones.id, current.id) : sql`true`));
    for (const o of others) {
      if (o.state !== state) continue;
      const clash = locations.find((l) => o.locations.some((x) => x.toLowerCase() === l.toLowerCase()));
      if (clash) {
        f.locations = `"${clash}" is already in zone "${o.name}"${state ? ` (${state})` : ''}. Remove it there first.`;
        break;
      }
    }
  }
  const notes = i.notes.trim();
  if (notes.length > 500) f.notes = 'Notes can be at most 500 characters.';
  if (Object.keys(f).length) throw invalid(f);
  return { name, state, locations, notes, isActive: i.isActive ?? current?.isActive ?? true };
}

const catchDup = async <T>(name: string, run: () => Promise<T>) => {
  try {
    return await run();
  } catch (err) {
    // Two people adding the same zone at the same moment
    if ((err as { cause?: { constraint?: string } }).cause?.constraint === 'zones_name_unique') throw invalid({ name: `Zone "${name}" already exists.` });
    throw err;
  }
};

/** Add a zone: name (unique), state, the cities / areas it covers. */
export async function createZone(db: Db, raw: unknown, userId: number) {
  const v = await validate(db, raw);
  return catchDup(v.name, async () => {
    const [row] = await db.insert(zones).values({ ...v, isActive: true, createdBy: userId, updatedBy: userId }).returning();
    return row!;
  });
}

/** Edit a zone. Switching it off keeps it on existing sites and engineers; new ones can't choose it. */
export async function updateZone(db: Db, id: number, raw: unknown, userId: number) {
  const current = await getZone(db, id);
  if (!current) throw notFound('Zone');
  const v = await validate(db, raw, current);
  return catchDup(v.name, async () => {
    const [row] = await db.update(zones).set({ ...v, updatedBy: userId, updatedAt: new Date() }).where(eq(zones.id, id)).returning();
    return row!;
  });
}

/** Remove a zone nobody uses. Used zones are switched off instead. */
export async function removeZone(db: Db, id: number, userId: number) {
  const current = await getZone(db, id);
  if (!current) throw notFound('Zone');
  const [{ n: siteCount }] = (await db.select({ n: sql<number>`count(*)::int` }).from(sites).where(and(eq(sites.zoneId, id), isNull(sites.deletedAt)))) as [{ n: number }];
  const [{ n: engCount }] = (await db.select({ n: sql<number>`count(*)::int` }).from(engineers).where(and(eq(engineers.baseZoneId, id), isNull(engineers.deletedAt)))) as [{ n: number }];
  if (siteCount || engCount) {
    throw new HttpError(409, `Zone "${current.name}" is used by ${[siteCount ? `${siteCount} site${siteCount === 1 ? '' : 's'}` : '', engCount ? `${engCount} engineer${engCount === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ')}. Switch it off instead, or move them first.`);
  }
  await db.update(zones).set({ deletedAt: new Date(), updatedBy: userId, updatedAt: new Date() }).where(eq(zones.id, id));
}
