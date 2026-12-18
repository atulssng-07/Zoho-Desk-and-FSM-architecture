/**
 * 1.6 Engineer: field / service engineers who get jobs.
 *
 * Rules:
 *  - name, ERPNext Employee ID, mobile and base zone are required
 *  - ERPNext Employee ID unique (any letter case); Lystloc ID unique when filled
 *  - mobile: valid Indian mobile, unique across engineers; WhatsApp optional
 *    (if filled, also a valid mobile)
 *  - base zone: an active zone (an engineer may keep a zone switched off later)
 *  - max jobs per day 1-20, default 4
 *  - app user: an active login, linked to only one engineer
 *  - skills: no skill twice, level 1-4 (Beginner, Intermediate, Advanced, Expert), years of experience (optional),
 *    certified, active, remarks; only active skills can be added;
 *    an Active engineer needs at least one skill (dispatch matches on it)
 *  - remove = soft delete; usually mark "Left" instead so history stays
 */
import { and, asc, count, eq, ilike, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { ENGINEER_STATUSES, engineerSkills, engineers, skills, users, zones, type Engineer } from '../db/schema.js';
import { invalid, notFound } from '../lib/errors.js';
import { isValidMobile, normalizePhone } from '../lib/phone.js';
import { getZone } from '../zones/zones.service.js';
import { isOption } from '../options/options.service.js';
import { IN_INDIA, round6, toPoint } from '../maps/geo.js';

const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// ---- Lists -----------------------------------------------------------------

export type EngineerListQuery = {
  q?: string;
  zoneId?: number;
  status?: string;
  skillId?: number;
  canLead?: 'yes' | 'no';
  page: number;
  pageSize: number;
};

export async function listEngineers(db: Db, query: EngineerListQuery) {
  const conditions = [isNull(engineers.deletedAt)];
  const q = query.q?.trim();
  if (q) {
    const p = likePattern(q);
    conditions.push(
      or(
        ilike(engineers.engineerName, p),
        ilike(engineers.erpnextEmployeeId, p),
        ilike(engineers.lystlocEmployeeId, p),
        ilike(engineers.mobile, p),
        ilike(engineers.designation, p),
      )!,
    );
  }
  if (query.zoneId) conditions.push(eq(engineers.baseZoneId, query.zoneId));
  if (query.status) conditions.push(eq(engineers.status, query.status));
  if (query.canLead) conditions.push(eq(engineers.canLead, query.canLead === 'yes'));
  if (query.skillId) {
    conditions.push(
      sql`exists (select 1 from engineer_skills es where es.engineer_id = "engineers"."id" and es.skill_id = ${query.skillId})`,
    );
  }
  const where = and(...conditions);

  const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(engineers).where(where);

  const items = await db
    .select({
      id: engineers.id,
      engineerName: engineers.engineerName,
      erpnextEmployeeId: engineers.erpnextEmployeeId,
      designation: engineers.designation,
      mobile: engineers.mobile,
      zone: zones.name,
      canLead: engineers.canLead,
      maxJobsPerDay: engineers.maxJobsPerDay,
      status: engineers.status,
      skills: sql<string[]>`coalesce((select array_agg(s.name || ' (' || (array['Beginner','Intermediate','Advanced','Expert'])[es.level] || ')' order by es.level desc, s.name)
        from engineer_skills es join skills s on s.id = es.skill_id where es.engineer_id = "engineers"."id"), '{}')`,
    })
    .from(engineers)
    .innerJoin(zones, eq(zones.id, engineers.baseZoneId))
    .where(where)
    .orderBy(asc(engineers.engineerName), asc(engineers.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);

  return { items, page: query.page, pageSize: query.pageSize, total, pages: Math.max(1, Math.ceil(total / query.pageSize)) };
}

export async function getEngineer(db: Db, id: number): Promise<Engineer> {
  const [row] = await db.select().from(engineers).where(and(eq(engineers.id, id), isNull(engineers.deletedAt))).limit(1);
  if (!row) throw notFound('Engineer');
  return row;
}

async function skillsOf(db: Db, engineerId: number) {
  return db
    .select({ skillId: engineerSkills.skillId, level: engineerSkills.level, yearsExperience: engineerSkills.yearsExperience, isCertified: engineerSkills.isCertified, skillActive: engineerSkills.isActive, remarks: engineerSkills.remarks, name: skills.name, category: skills.category, isActive: skills.isActive })
    .from(engineerSkills)
    .innerJoin(skills, eq(skills.id, engineerSkills.skillId))
    .where(eq(engineerSkills.engineerId, engineerId))
    .orderBy(asc(skills.category), asc(skills.name));
}

export async function getEngineerDetail(db: Db, id: number) {
  const engineer = await getEngineer(db, id);
  return { ...engineer, skills: await skillsOf(db, id) };
}

/** Login users for the "App user" drop-down, with the engineer already using each. */
export async function userOptions(db: Db) {
  return db
    .select({
      id: users.id,
      username: users.username,
      fullName: users.fullName,
      isActive: users.isActive,
      engineerId: sql<number | null>`(select e.id::int from engineers e where e.user_id = "users"."id" and e.deleted_at is null limit 1)`,
    })
    .from(users)
    .orderBy(asc(users.fullName), asc(users.username));
}

// ---- Screen input ----------------------------------------------------------

const inputSchema = z.object({
  engineerName: z.string().default(''),
  erpnextEmployeeId: z.string().default(''),
  lystlocEmployeeId: z.string().default(''),
  mobile: z.string().default(''),
  whatsapp: z.string().default(''),
  designation: z.string().default(''),
  baseZoneId: z.union([z.number(), z.string()]).nullable().optional(),
  canLead: z.boolean().default(false),
  maxJobsPerDay: z.union([z.number(), z.string()]).optional(),
  userId: z.number().int().positive().nullable().optional(),
  status: z.string().default('Active'),
  // Travel allowance start point; blank = the office (Travel Settings)
  baseLabel: z.string().default(''),
  baseLatitude: z.union([z.number(), z.string()]).nullable().optional(),
  baseLongitude: z.union([z.number(), z.string()]).nullable().optional(),
  skills: z
    .array(
      z.object({
        skillId: z.union([z.number(), z.string()]).nullable().optional(),
        level: z.union([z.number(), z.string()]).optional(),
        yearsExperience: z.union([z.number(), z.string()]).nullable().optional(),
        isCertified: z.boolean().default(false),
        skillActive: z.boolean().default(true),
        remarks: z.string().default(''),
      }),
    )
    .max(50)
    .default([]),
});

const ID_RE = /^[A-Za-z0-9][A-Za-z0-9._\/-]*$/;

async function validate(db: Db, raw: unknown, current?: Engineer) {
  const parsed = inputSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const fields: Record<string, string> = {};
  const ownId = current?.id;

  const engineerName = i.engineerName.trim().replace(/\s+/g, ' ');
  const erpnextEmployeeId = i.erpnextEmployeeId.trim();
  const lystlocEmployeeId = i.lystlocEmployeeId.trim();
  const designation = i.designation.trim();
  const mobile = normalizePhone(i.mobile);
  const whatsapp = normalizePhone(i.whatsapp);

  if (!engineerName) fields.engineerName = 'Engineer name is required.';
  else if (engineerName.length > 140) fields.engineerName = 'Name can be at most 140 characters.';

  if (!erpnextEmployeeId) fields.erpnextEmployeeId = 'ERPNext Employee ID is required (e.g. HR-EMP-00012).';
  else if (erpnextEmployeeId.length > 140 || !ID_RE.test(erpnextEmployeeId)) {
    fields.erpnextEmployeeId = 'Use letters, numbers and - _ . / only, no spaces.';
  }
  if (lystlocEmployeeId && (lystlocEmployeeId.length > 60 || !ID_RE.test(lystlocEmployeeId))) {
    fields.lystlocEmployeeId = 'Use letters, numbers and - _ . / only, no spaces (max 60).';
  }

  if (!mobile) fields.mobile = 'Mobile is required.';
  else if (!isValidMobile(mobile)) fields.mobile = 'Enter a valid 10-digit Indian mobile number.';
  if (whatsapp && !isValidMobile(whatsapp)) fields.whatsapp = 'Enter a valid 10-digit Indian mobile number.';
  if (designation.length > 140) fields.designation = 'Designation can be at most 140 characters.';

  const zoneId = i.baseZoneId === null || i.baseZoneId === undefined || i.baseZoneId === '' ? null : Number(i.baseZoneId);
  const zone = zoneId && Number.isInteger(zoneId) ? await getZone(db, zoneId) : null;
  if (!zone || (!zone.isActive && zone.id !== current?.baseZoneId)) fields.baseZoneId = 'Choose a base zone from the list.';

  const maxRaw = i.maxJobsPerDay === undefined || i.maxJobsPerDay === '' ? 4 : Number(i.maxJobsPerDay);
  if (!Number.isInteger(maxRaw) || maxRaw < 1 || maxRaw > 20) fields.maxJobsPerDay = 'Max jobs per day must be a whole number from 1 to 20.';

  if (!(await isOption(db, 'engineerStatuses', i.status, current?.status))) fields.status = 'Choose a status from the list.';

  // Unique checks (the database also refuses duplicates)
  const notSelf = ownId ? ne(engineers.id, ownId) : sql`true`;
  const taken = async (cond: ReturnType<typeof sql>) => {
    const [row] = await db
      .select({ name: engineers.engineerName })
      .from(engineers)
      .where(and(cond, isNull(engineers.deletedAt), notSelf))
      .limit(1);
    return row?.name ?? null;
  };
  if (!fields.erpnextEmployeeId) {
    const who = await taken(sql`lower(${engineers.erpnextEmployeeId}) = lower(${erpnextEmployeeId})`);
    if (who) fields.erpnextEmployeeId = `Already used by ${who}.`;
  }
  if (lystlocEmployeeId && !fields.lystlocEmployeeId) {
    const who = await taken(sql`lower(${engineers.lystlocEmployeeId}) = lower(${lystlocEmployeeId})`);
    if (who) fields.lystlocEmployeeId = `Already used by ${who}.`;
  }
  if (!fields.mobile) {
    const who = await taken(sql`${engineers.mobile} = ${mobile}`);
    if (who) fields.mobile = `Already used by ${who}.`;
  }

  const userId = i.userId ?? null;
  if (userId) {
    const [u] = await db.select({ id: users.id, isActive: users.isActive }).from(users).where(eq(users.id, userId)).limit(1);
    if (!u || (!u.isActive && userId !== current?.userId)) fields.userId = 'Choose an active login user.';
    else {
      const who = await taken(sql`${engineers.userId} = ${userId}`);
      if (who) fields.userId = `This login is already linked to ${who}.`;
    }
  }

  // Skills child table
  const rows: { skillId: number; level: number; yearsExperience: number | null; isCertified: boolean; isActive: boolean; remarks: string }[] = [];
  const currentSkillIds = new Set(ownId ? (await skillsOf(db, ownId)).map((s) => s.skillId) : []);
  const wanted = i.skills.filter((r) => r.skillId !== null && r.skillId !== undefined && r.skillId !== '');
  const ids = wanted.map((r) => Number(r.skillId)).filter((n) => Number.isInteger(n) && n > 0);
  const found = ids.length
    ? await db
        .select({ id: skills.id, name: skills.name, isActive: skills.isActive })
        .from(skills)
        .where(and(inArray(skills.id, ids), isNull(skills.deletedAt)))
    : [];
  const byId = new Map(found.map((s) => [s.id, s]));
  const seen = new Set<number>();
  wanted.forEach((r, n) => {
    const skillId = Number(r.skillId);
    const level = Number(r.level ?? 1);
    const skill = byId.get(skillId);
    if (!skill) fields[`skills.${n}.skillId`] = 'Choose a skill from the list.';
    else if (!skill.isActive && !currentSkillIds.has(skillId)) fields[`skills.${n}.skillId`] = `"${skill.name}" is switched off.`;
    else if (seen.has(skillId)) fields[`skills.${n}.skillId`] = `"${skill.name}" is listed twice.`;
    if (![1, 2, 3, 4].includes(level)) fields[`skills.${n}.level`] = 'Choose Beginner, Intermediate, Advanced or Expert.';
    const yRaw = r.yearsExperience;
    const years = yRaw === null || yRaw === undefined || yRaw === '' ? null : Number(yRaw);
    if (years !== null && (!Number.isFinite(years) || years < 0 || years > 60)) fields[`skills.${n}.yearsExperience`] = 'Years: 0 to 60, or leave blank.';
    if (r.remarks.length > 300) fields[`skills.${n}.remarks`] = 'At most 300 characters.';
    seen.add(skillId);
    rows.push({ skillId, level, yearsExperience: years === null || Number.isNaN(years) ? null : Math.round(years * 10) / 10, isCertified: r.isCertified, isActive: r.skillActive, remarks: r.remarks.trim() });
  });
  if (i.status === 'Active' && rows.length === 0) fields.skills = 'Add at least one skill for an Active engineer.';

  const blank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');
  let base: { baseLabel: string; baseLatitude: number | null; baseLongitude: number | null } = { baseLabel: '', baseLatitude: null, baseLongitude: null };
  if (!(blank(i.baseLatitude) && blank(i.baseLongitude))) {
    const p = toPoint(i.baseLatitude, i.baseLongitude);
    const label = i.baseLabel.trim();
    if (!p || !IN_INDIA(p)) fields.baseLatitude = 'Place the base pin on the map (inside India), or leave it blank to use the office.';
    else if (!label || label.length > 140) fields.baseLabel = 'Name the base, e.g. "Home, Haridwar" (at most 140 characters).';
    else base = { baseLabel: label, baseLatitude: round6(p.lat), baseLongitude: round6(p.lng) };
  }

  if (Object.keys(fields).length) throw invalid(fields);

  return {
    values: {
      engineerName,
      erpnextEmployeeId,
      lystlocEmployeeId,
      mobile,
      whatsapp,
      designation,
      baseZoneId: zone!.id,
      canLead: i.canLead,
      maxJobsPerDay: maxRaw,
      userId,
      status: i.status,
      ...base,
    },
    rows,
  };
}

const UNIQUE_FIELDS: Record<string, string> = {
  engineers_erpnext_id_unique: 'erpnextEmployeeId',
  engineers_lystloc_id_unique: 'lystlocEmployeeId',
  engineers_mobile_unique: 'mobile',
  engineers_user_unique: 'userId',
};

/** Two people saving the same ID at the same moment: the database refuses one. */
async function catchDuplicate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const constraint = (err as { cause?: { constraint?: string } }).cause?.constraint;
    const field = constraint ? UNIQUE_FIELDS[constraint] : undefined;
    if (field) throw invalid({ [field]: 'Already used by another engineer.' });
    throw err;
  }
}

export async function createEngineer(db: Db, raw: unknown, userId: number) {
  const { values, rows } = await validate(db, raw);
  return catchDuplicate(() =>
    db.transaction(async (tx) => {
      const [row] = await tx.insert(engineers).values({ ...values, createdBy: userId, updatedBy: userId }).returning();
      if (rows.length) await tx.insert(engineerSkills).values(rows.map((r) => ({ ...r, engineerId: row!.id })));
      return row!;
    }),
  );
}

export async function updateEngineer(db: Db, id: number, raw: unknown, userId: number) {
  const current = await getEngineer(db, id);
  const { values, rows } = await validate(db, raw, current);
  return catchDuplicate(() =>
    db.transaction(async (tx) => {
      const [row] = await tx
        .update(engineers)
        .set({ ...values, updatedBy: userId, updatedAt: new Date() })
        .where(eq(engineers.id, id))
        .returning();
      await tx.delete(engineerSkills).where(eq(engineerSkills.engineerId, id));
      if (rows.length) await tx.insert(engineerSkills).values(rows.map((r) => ({ ...r, engineerId: id })));
      return row!;
    }),
  );
}

/** Soft delete. The app-user link is released so the login can be reused. */
export async function removeEngineer(db: Db, id: number, userId: number) {
  await getEngineer(db, id);
  await db
    .update(engineers)
    .set({ deletedAt: new Date(), userId: null, updatedBy: userId, updatedAt: new Date() })
    .where(eq(engineers.id, id));
}
