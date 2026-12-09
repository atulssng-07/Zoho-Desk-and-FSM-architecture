/**
 * 1.8 SLA Policy, Business Hours and Holidays.
 *
 * Policy rules:
 *  - name 2-80 characters, unique (any letter case)
 *  - exactly one row for each priority P1-P4
 *  - first response and resolution: more than 0, in quarter hours;
 *    resolution at least the response time, at most 2160 h (90 days)
 *  - business hours only: off = the clock runs 24x7 (usual for P1)
 *  - include Saturday: Saturday counts as a working day for this priority
 *  - escalate L1 (at breach) and L2 (at 150% of resolution): active login users
 *  - one default policy (used when no AMC applies); it must stay active.
 *    Making a policy default takes the mark off the old one.
 *  - never deleted; switch off instead (not allowed for the default, or while
 *    an AMC contract in force uses it)
 */
import { and, asc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { amcContracts, businessHours, holidays, PRIORITIES, slaPolicies, slaPolicyRules, users, type Priority, type SlaPolicy } from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { addSlaHours, type Calendar } from './clock.js';

// ---- Policies --------------------------------------------------------------

export async function listPolicies(db: Db) {
  const policies = await db
    .select({
      id: slaPolicies.id,
      policyName: slaPolicies.policyName,
      isDefault: slaPolicies.isDefault,
      isActive: slaPolicies.isActive,
      amcCount: sql<number>`(select count(*)::int from amc_contracts a where a.sla_policy_id = "sla_policies"."id" and a.deleted_at is null)`,
    })
    .from(slaPolicies)
    .where(isNull(slaPolicies.deletedAt))
    .orderBy(sql`${slaPolicies.isDefault} desc`, sql`lower(${slaPolicies.policyName})`);
  const rules = policies.length
    ? await db.select().from(slaPolicyRules).where(inArray(slaPolicyRules.policyId, policies.map((p) => p.id))).orderBy(asc(slaPolicyRules.priority))
    : [];
  return policies.map((p) => ({ ...p, rules: rules.filter((r) => r.policyId === p.id) }));
}

export async function getPolicy(db: Db, id: number): Promise<SlaPolicy> {
  const [row] = await db.select().from(slaPolicies).where(and(eq(slaPolicies.id, id), isNull(slaPolicies.deletedAt))).limit(1);
  if (!row) throw notFound('SLA policy');
  return row;
}

export async function getPolicyDetail(db: Db, id: number) {
  const policy = await getPolicy(db, id);
  const rules = await db.select().from(slaPolicyRules).where(eq(slaPolicyRules.policyId, id)).orderBy(asc(slaPolicyRules.priority));
  return { ...policy, rules };
}

const num = z.union([z.number(), z.string()]).nullable().optional();
const ruleSchema = z.object({
  priority: z.string(),
  responseHrs: num,
  resolutionHrs: num,
  businessHoursOnly: z.boolean().default(true),
  includeSaturday: z.boolean().default(false),
  escalateL1UserId: num,
  escalateL2UserId: num,
});
const policySchema = z.object({
  policyName: z.string().default(''),
  isDefault: z.boolean().default(false),
  isActive: z.boolean().default(true),
  notes: z.string().default(''),
  rules: z.array(ruleSchema).max(10).default([]),
});

const toNum = (v: unknown) => (v === undefined || v === null || (typeof v === 'string' && v.trim() === '') ? null : Number(v));
const quarter = (n: number) => Math.round(n * 4) === n * 4;

async function validate(db: Db, raw: unknown, current?: SlaPolicy) {
  const parsed = policySchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const fields: Record<string, string> = {};

  const policyName = i.policyName.trim().replace(/\s+/g, ' ');
  if (policyName.length < 2 || policyName.length > 80) fields.policyName = 'Policy name must be 2 to 80 characters.';
  else {
    const [dup] = await db
      .select({ id: slaPolicies.id })
      .from(slaPolicies)
      .where(and(sql`lower(${slaPolicies.policyName}) = lower(${policyName})`, isNull(slaPolicies.deletedAt), current ? ne(slaPolicies.id, current.id) : sql`true`))
      .limit(1);
    if (dup) fields.policyName = `Policy "${policyName}" already exists.`;
  }
  if (i.notes.length > 2000) fields.notes = 'Notes can be at most 2000 characters.';

  // Default / active
  if (i.isDefault && !i.isActive) fields.isActive = 'The default policy must stay active.';
  if (current?.isDefault && !i.isDefault) fields.isDefault = 'Make another policy the default instead; there must always be one.';
  if (current && current.isActive && !i.isActive) {
    const [inUse] = await db
      .select({ no: amcContracts.contractNo })
      .from(amcContracts)
      .where(and(eq(amcContracts.slaPolicyId, current.id), isNull(amcContracts.deletedAt), eq(amcContracts.isDraft, false), isNull(amcContracts.renewedById), sql`${amcContracts.endDate} >= current_date`))
      .limit(1);
    if (inUse) fields.isActive = `AMC ${inUse.no} still uses this policy. Change that contract first.`;
  }

  // Users who may receive escalations
  const userIds = [...new Set(i.rules.flatMap((r) => [toNum(r.escalateL1UserId), toNum(r.escalateL2UserId)]).filter((n): n is number => Number.isInteger(n) && n! > 0))];
  const activeUsers = new Set(
    userIds.length ? (await db.select({ id: users.id }).from(users).where(and(inArray(users.id, userIds), eq(users.isActive, true)))).map((u) => u.id) : [],
  );
  const oldUsers = new Set(
    current
      ? (await db.select().from(slaPolicyRules).where(eq(slaPolicyRules.policyId, current.id))).flatMap((r) => [r.escalateL1UserId, r.escalateL2UserId])
      : [],
  );
  const userOk = (id: number | null) => id !== null && Number.isInteger(id) && (activeUsers.has(id) || oldUsers.has(id));

  const rules: (typeof slaPolicyRules.$inferInsert)[] = [];
  for (const p of PRIORITIES) {
    const found = i.rules.filter((r) => r.priority === p);
    if (found.length !== 1) {
      fields[`rules.${p}`] = `Set the times for ${p}.`;
      continue;
    }
    const r = found[0]!;
    const resp = toNum(r.responseHrs);
    const resol = toNum(r.resolutionHrs);
    const l1 = toNum(r.escalateL1UserId);
    const l2 = toNum(r.escalateL2UserId);
    if (resp === null || Number.isNaN(resp) || resp <= 0 || resp > 720 || !quarter(resp)) {
      fields[`rules.${p}.responseHrs`] = 'More than 0, up to 720, in quarter hours.';
    }
    if (resol === null || Number.isNaN(resol) || resol <= 0 || resol > 2160 || !quarter(resol)) {
      fields[`rules.${p}.resolutionHrs`] = 'More than 0, up to 2160, in quarter hours.';
    } else if (resp !== null && !Number.isNaN(resp) && resol < resp) {
      fields[`rules.${p}.resolutionHrs`] = 'Cannot be less than the first response time.';
    }
    if (!userOk(l1)) fields[`rules.${p}.escalateL1UserId`] = 'Choose an active user.';
    if (!userOk(l2)) fields[`rules.${p}.escalateL2UserId`] = 'Choose an active user.';
    rules.push({
      policyId: 0,
      priority: p as Priority,
      responseHrs: resp ?? 0,
      resolutionHrs: resol ?? 0,
      businessHoursOnly: r.businessHoursOnly,
      includeSaturday: r.businessHoursOnly ? r.includeSaturday : false,
      escalateL1UserId: l1 ?? 0,
      escalateL2UserId: l2 ?? 0,
    });
  }
  if (i.rules.some((r) => !(PRIORITIES as readonly string[]).includes(r.priority))) fields.rules = 'Only P1, P2, P3 and P4 are allowed.';

  if (Object.keys(fields).length) throw invalid(fields);
  return { values: { policyName, isDefault: i.isDefault, isActive: i.isActive, notes: i.notes.trim() }, rules };
}

async function catchDuplicate<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (err) {
    const c = (err as { cause?: { constraint?: string } }).cause?.constraint;
    if (c === 'sla_policies_name_unique') throw invalid({ policyName: 'A policy with this name already exists.' });
    if (c === 'sla_policies_one_default') throw new HttpError(409, 'Someone else changed the default policy at the same moment. Please try again.');
    throw err;
  }
}

export async function createPolicy(db: Db, raw: unknown, userId: number) {
  const { values, rules } = await validate(db, raw);
  // The first policy is always the default
  const [{ n } = { n: 0 }] = await db.select({ n: sql<number>`count(*)::int` }).from(slaPolicies).where(isNull(slaPolicies.deletedAt));
  if (n === 0) {
    values.isDefault = true;
    values.isActive = true;
  }
  return catchDuplicate(() =>
    db.transaction(async (tx) => {
      if (values.isDefault) await tx.update(slaPolicies).set({ isDefault: false }).where(eq(slaPolicies.isDefault, true));
      const [row] = await tx.insert(slaPolicies).values({ ...values, createdBy: userId, updatedBy: userId }).returning();
      await tx.insert(slaPolicyRules).values(rules.map((r) => ({ ...r, policyId: row!.id })));
      return row!;
    }),
  );
}

export async function updatePolicy(db: Db, id: number, raw: unknown, userId: number) {
  const current = await getPolicy(db, id);
  const { values, rules } = await validate(db, raw, current);
  return catchDuplicate(() =>
    db.transaction(async (tx) => {
      if (values.isDefault && !current.isDefault) {
        await tx.update(slaPolicies).set({ isDefault: false }).where(eq(slaPolicies.isDefault, true));
      }
      const [row] = await tx.update(slaPolicies).set({ ...values, updatedBy: userId, updatedAt: new Date() }).where(eq(slaPolicies.id, id)).returning();
      await tx.delete(slaPolicyRules).where(eq(slaPolicyRules.policyId, id));
      await tx.insert(slaPolicyRules).values(rules.map((r) => ({ ...r, policyId: id })));
      return row!;
    }),
  );
}

/** Check an SLA policy chosen on an AMC contract: active, or the one it already has. */
export async function checkPolicyForAmc(db: Db, policyId: number | null, currentId?: number | null) {
  if (policyId === null) return null;
  const [p] = await db.select().from(slaPolicies).where(and(eq(slaPolicies.id, policyId), isNull(slaPolicies.deletedAt))).limit(1);
  if (!p) return 'Choose an SLA policy from the list.';
  if (!p.isActive && p.id !== currentId) return `"${p.policyName}" is switched off.`;
  return null;
}

// ---- Business hours and holidays --------------------------------------------

export async function getBusinessHours(db: Db) {
  return db.select().from(businessHours).orderBy(asc(businessHours.dayOfWeek));
}

const TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;
const hoursSchema = z.array(z.object({ dayOfWeek: z.number().int(), isWorking: z.boolean(), startTime: z.string(), endTime: z.string() }));

export async function saveBusinessHours(db: Db, raw: unknown, userId: number) {
  const parsed = hoursSchema.safeParse(raw);
  if (!parsed.success || parsed.data.length !== 7 || new Set(parsed.data.map((d) => d.dayOfWeek)).size !== 7 || parsed.data.some((d) => d.dayOfWeek < 0 || d.dayOfWeek > 6)) {
    throw invalid({ form: 'Send all 7 days.' });
  }
  const fields: Record<string, string> = {};
  for (const d of parsed.data) {
    if (!TIME_RE.test(d.startTime) || !TIME_RE.test(d.endTime)) fields[`day.${d.dayOfWeek}`] = 'Use HH:MM, e.g. 09:30.';
    else if (d.endTime <= d.startTime) fields[`day.${d.dayOfWeek}`] = 'Closing time must be after opening time.';
  }
  if (!parsed.data.some((d) => d.isWorking)) fields.form = 'At least one day must be a working day.';
  if (Object.keys(fields).length) throw invalid(fields);

  await db.transaction(async (tx) => {
    for (const d of parsed.data) {
      await tx
        .insert(businessHours)
        .values({ ...d, updatedBy: userId })
        .onConflictDoUpdate({ target: businessHours.dayOfWeek, set: { isWorking: d.isWorking, startTime: d.startTime, endTime: d.endTime, updatedBy: userId, updatedAt: new Date() } });
    }
  });
  return getBusinessHours(db);
}

export async function listHolidays(db: Db, year: number) {
  return db
    .select()
    .from(holidays)
    .where(sql`extract(year from ${holidays.holidayDate}) = ${year}`)
    .orderBy(asc(holidays.holidayDate));
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (s: string) => DATE_RE.test(s) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`)) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);

export async function addHoliday(db: Db, raw: unknown, userId: number) {
  const parsed = z.object({ holidayDate: z.string().default(''), description: z.string().default('') }).safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const { holidayDate } = parsed.data;
  const description = parsed.data.description.trim();
  const fields: Record<string, string> = {};
  if (!validDate(holidayDate)) fields.holidayDate = 'Choose a date.';
  if (!description) fields.description = 'Write what the holiday is, e.g. Diwali.';
  else if (description.length > 140) fields.description = 'At most 140 characters.';
  if (!fields.holidayDate) {
    const [dup] = await db.select().from(holidays).where(eq(holidays.holidayDate, holidayDate)).limit(1);
    if (dup) fields.holidayDate = `Already a holiday: ${dup.description}.`;
  }
  if (Object.keys(fields).length) throw invalid(fields);
  const [row] = await db.insert(holidays).values({ holidayDate, description, source: 'manual', createdBy: userId }).returning();
  return row!;
}

export async function removeHoliday(db: Db, id: number) {
  const [row] = await db.delete(holidays).where(eq(holidays.id, id)).returning();
  if (!row) throw notFound('Holiday');
}

/** Upsert holidays read from ERPNext. Returns how many were added and updated. */
export async function saveErpnextHolidays(db: Db, rows: { date: string; description: string }[]) {
  let added = 0;
  let updated = 0;
  for (const r of rows) {
    if (!validDate(r.date)) continue;
    const description = r.description.replace(/<[^>]*>/g, '').trim().slice(0, 140) || 'Holiday';
    const [existing] = await db.select().from(holidays).where(eq(holidays.holidayDate, r.date)).limit(1);
    if (!existing) {
      await db.insert(holidays).values({ holidayDate: r.date, description, source: 'erpnext' });
      added++;
    } else if (existing.source === 'erpnext' && existing.description !== description) {
      await db.update(holidays).set({ description, updatedAt: new Date() }).where(eq(holidays.id, existing.id));
      updated++;
    }
  }
  return { added, updated };
}

// ---- Due times -------------------------------------------------------------

export async function loadCalendar(db: Db, timezone: string): Promise<Calendar> {
  const days = await getBusinessHours(db);
  const hols = await db.select({ d: holidays.holidayDate }).from(holidays);
  return { days, holidays: new Set(hols.map((h) => h.d)), timezone };
}

/** The default policy, or a specific one: rule for the priority and its due times. */
export async function dueTimes(db: Db, timezone: string, input: { policyId?: number | null; priority: string; start: Date }) {
  if (!(PRIORITIES as readonly string[]).includes(input.priority)) throw invalid({ priority: 'Choose P1, P2, P3 or P4.' });
  const [policy] = await db
    .select()
    .from(slaPolicies)
    .where(and(isNull(slaPolicies.deletedAt), input.policyId ? eq(slaPolicies.id, input.policyId) : eq(slaPolicies.isDefault, true)))
    .limit(1);
  if (!policy) throw new HttpError(input.policyId ? 404 : 409, input.policyId ? 'SLA policy not found.' : 'No default SLA policy yet. Add one first.');
  const [rule] = await db
    .select()
    .from(slaPolicyRules)
    .where(and(eq(slaPolicyRules.policyId, policy.id), eq(slaPolicyRules.priority, input.priority as Priority)))
    .limit(1);
  if (!rule) throw new HttpError(409, `${policy.policyName} has no ${input.priority} times.`);
  const cal = await loadCalendar(db, timezone);
  try {
    return {
      policyId: policy.id,
      policyName: policy.policyName,
      rule,
      responseDue: addSlaHours(input.start, rule.responseHrs, rule, cal),
      resolutionDue: addSlaHours(input.start, rule.resolutionHrs, rule, cal),
      escalateL2At: addSlaHours(input.start, rule.resolutionHrs * 1.5, rule, cal),
    };
  } catch (err) {
    throw new HttpError(409, (err as Error).message);
  }
}
