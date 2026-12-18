/**
 * Smart Engineer Recommendation: one engine for every assignment screen (Work Order → Assign Engineer,
 * Call Planner / Service Visit → Schedule, reassign). Everything is worked out here, from the database.
 *
 * Skill match (category / sub-category → the Skill each is linked to in Work Order Categories):
 *   Exact     engineer has the sub-category's skill (active)
 *   Related   engineer has a skill an Admin marked as related to it (Skills → related skills)
 *   Category  engineer has the category's skill only (allowed or not by setting)
 *   None      no matching skill — not qualified; assigning needs an override
 *   Unknown   the category has no skill linked — nobody can be called qualified ("skill information missing")
 * Score (weights in Settings → Engineer Recommendation, scaled to 100):
 *   skill (Exact 100 % · Related 75 % · Category 37.5 %), level (of the matched skill, /4), experience (years on the
 *   skill record, or similar visits completed in HelpDesk Pro — never invented), availability, workload (jobs that day
 *   against Max Jobs per Day), zone (engineer base zone = site zone).
 * Availability: On Leave (engineer status), Not Available (absent in Lystloc today — only when recorded),
 *   Busy (overlapping time slot), Fully Assigned (at Max Jobs per Day), Limited Availability (one job short), Available.
 */
import { and, eq, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { appSettings, engineerSkills, engineers, lystlocAttendance, sites, skillRelations, skills, ticketCategories, zones } from '../db/schema.js';
import { invalid } from '../lib/errors.js';
import { loads } from './calls.service.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];

export const LEVEL_LABELS = ['', 'Beginner', 'Intermediate', 'Advanced', 'Expert'] as const;

// ---- Settings -------------------------------------------------------------------------------------

export type RecSettings = {
  enabled: boolean;
  weights: { skill: number; level: number; experience: number; availability: number; workload: number; zone: number };
  allowCategoryOnly: boolean;
  allowOverride: boolean;
  requireReason: boolean;
  minScore: number;
};
const KEYS = { enabled: 'rec_enabled', skill: 'rec_w_skill', level: 'rec_w_level', experience: 'rec_w_experience', availability: 'rec_w_availability', workload: 'rec_w_workload', zone: 'rec_w_zone', allowCategoryOnly: 'rec_allow_category_only', allowOverride: 'rec_allow_override', requireReason: 'rec_require_reason', minScore: 'rec_min_score' } as const;

export async function recSettings(db: Db | Tx): Promise<RecSettings> {
  const rows = await db.select().from(appSettings).where(sql`${appSettings.key} like 'rec\\_%'`);
  const v = (k: string, d: string) => rows.find((r) => r.key === k)?.value ?? d;
  const n = (k: string, d: number) => {
    const x = Number(v(k, String(d)));
    return Number.isFinite(x) && x >= 0 ? x : d;
  };
  return {
    enabled: v(KEYS.enabled, 'true') === 'true',
    weights: { skill: n(KEYS.skill, 40), level: n(KEYS.level, 20), experience: n(KEYS.experience, 10), availability: n(KEYS.availability, 10), workload: n(KEYS.workload, 10), zone: n(KEYS.zone, 10) },
    allowCategoryOnly: v(KEYS.allowCategoryOnly, 'true') === 'true',
    allowOverride: v(KEYS.allowOverride, 'true') === 'true',
    requireReason: v(KEYS.requireReason, 'true') === 'true',
    minScore: n(KEYS.minScore, 50),
  };
}

const w = z.coerce.number().int().min(0).max(100);
const settingsSchema = z.object({
  enabled: z.boolean(),
  weights: z.object({ skill: w, level: w, experience: w, availability: w, workload: w, zone: w }),
  allowCategoryOnly: z.boolean(),
  allowOverride: z.boolean(),
  requireReason: z.boolean(),
  minScore: z.coerce.number().int().min(0).max(100),
});
export async function saveRecSettings(db: Db, raw: unknown) {
  const p = settingsSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ weights: 'Each weight 0 to 100; minimum score 0 to 100.' });
  const s = p.data;
  const total = Object.values(s.weights).reduce((a, b) => a + b, 0);
  if (s.weights.skill <= 0) throw invalid({ weights: 'The skill match weight must be above 0: skills are what the recommendation is about.' });
  if (total !== 100) throw invalid({ weights: `The weights add up to ${total}. Make them add up to 100.` });
  const pairs: [string, string][] = [
    [KEYS.enabled, String(s.enabled)],
    [KEYS.skill, String(s.weights.skill)],
    [KEYS.level, String(s.weights.level)],
    [KEYS.experience, String(s.weights.experience)],
    [KEYS.availability, String(s.weights.availability)],
    [KEYS.workload, String(s.weights.workload)],
    [KEYS.zone, String(s.weights.zone)],
    [KEYS.allowCategoryOnly, String(s.allowCategoryOnly)],
    [KEYS.allowOverride, String(s.allowOverride)],
    [KEYS.requireReason, String(s.requireReason)],
    [KEYS.minScore, String(s.minScore)],
  ];
  for (const [key, value] of pairs) await db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } });
  return recSettings(db);
}

// ---- Engine -----------------------------------------------------------------------------------------

export type Match = 'Exact' | 'Related' | 'Category' | 'None' | 'Unknown';
export type Availability = 'Available' | 'Limited Availability' | 'Busy' | 'Fully Assigned' | 'On Leave' | 'Not Available';
export type Recommendation = {
  id: number;
  name: string;
  status: string;
  zoneId: number;
  zone: string;
  maxJobsPerDay: number;
  canLead: boolean;
  designation: string;
  lystlocId: string;
  erpnextEmployeeId: string;
  /** For older screens: level of the matched skill (0 = none) */
  skillLevel: number;
  sameZone: boolean;
  jobs: number;
  full: boolean;
  available: boolean;
  slots: { callNo: string; start: string | null; end: string | null }[];
  match: Match;
  matchLabel: string;
  matchedSkill: { name: string; level: number; levelLabel: string; years: number | null; certified: boolean; remarks: string } | null;
  similarJobs: number;
  availability: Availability;
  conflict: string | null;
  points: { skill: number; level: number; experience: number; availability: number; workload: number; zone: number };
  score: number;
  qualified: boolean;
  eligible: boolean;
  recommended: boolean;
  rank: number;
  reasons: string[];
  cautions: string[];
};
export type RecInput = { siteId: number; categoryId: number; subcategoryId?: number | null; date: string; slotStart?: string | null; slotEnd?: string | null; exceptCallId?: number; today: string };

const overlaps = (a1: string | null | undefined, a2: string | null | undefined, b1: string | null, b2: string | null) => !!(a1 && a2 && b1 && b2 && a1 < b2 && b1 < a2);

export async function recommend(db: Db | Tx, p: RecInput) {
  const settings = await recSettings(db);
  const [site] = await db.select({ zoneId: sites.zoneId, zone: zones.name }).from(sites).leftJoin(zones, eq(zones.id, sites.zoneId)).where(eq(sites.id, p.siteId)).limit(1);
  const cats = await db
    .select({ id: ticketCategories.id, name: ticketCategories.categoryName, skillId: ticketCategories.skillId, skillName: skills.name })
    .from(ticketCategories)
    .leftJoin(skills, eq(skills.id, ticketCategories.skillId))
    .where(inArray(ticketCategories.id, [p.categoryId, p.subcategoryId ?? 0]));
  const cat = cats.find((c) => c.id === p.categoryId) ?? null;
  const sub = p.subcategoryId ? (cats.find((c) => c.id === p.subcategoryId) ?? null) : null;
  const subSkill = sub?.skillId ?? null;
  const catSkill = cat?.skillId ?? null;
  // Related skills (both directions)
  const relRows = subSkill ? await db.select().from(skillRelations).where(or(eq(skillRelations.skillId, subSkill), eq(skillRelations.relatedSkillId, subSkill))) : [];
  const related = [...new Set(relRows.map((r) => (r.skillId === subSkill ? r.relatedSkillId : r.skillId)))];
  const wanted = [...new Set([subSkill, catSkill, ...related].filter((x): x is number => !!x))];

  const list = await db
    .select({ id: engineers.id, name: engineers.engineerName, status: engineers.status, zoneId: engineers.baseZoneId, zone: zones.name, maxJobsPerDay: engineers.maxJobsPerDay, canLead: engineers.canLead, designation: engineers.designation, lystlocId: engineers.lystlocEmployeeId, erpnextEmployeeId: engineers.erpnextEmployeeId })
    .from(engineers)
    .innerJoin(zones, eq(zones.id, engineers.baseZoneId))
    .where(and(isNull(engineers.deletedAt), ne(engineers.status, 'Left')));
  const ids = list.map((e) => e.id);
  const [skillRows, load, done, attendance] = await Promise.all([
    wanted.length && ids.length
      ? db.select({ engineerId: engineerSkills.engineerId, skillId: engineerSkills.skillId, level: engineerSkills.level, years: engineerSkills.yearsExperience, certified: engineerSkills.isCertified, active: engineerSkills.isActive, remarks: engineerSkills.remarks, name: skills.name, skillActive: skills.isActive }).from(engineerSkills).innerJoin(skills, eq(skills.id, engineerSkills.skillId)).where(and(inArray(engineerSkills.skillId, wanted), inArray(engineerSkills.engineerId, ids)))
      : Promise.resolve([]),
    loads(db, p.date, ids, p.exceptCallId),
    // Similar visits completed (same sub-category, else same category): real experience from HelpDesk Pro
    ids.length
      ? db.execute(sql`select ce.engineer_id as id, count(*)::int as n from call_engineers ce join service_calls c on c.id = ce.call_id join tickets t on t.id = c.ticket_id
          where c.status = 'Completed' and c.deleted_at is null and ${p.subcategoryId ? sql`t.subcategory_id = ${p.subcategoryId}` : sql`t.category_id = ${p.categoryId}`} ${p.exceptCallId ? sql`and c.id <> ${p.exceptCallId}` : sql``}
          group by ce.engineer_id`)
      : Promise.resolve({ rows: [] }),
    p.date === p.today && ids.length ? db.select({ engineerId: lystlocAttendance.engineerId, status: lystlocAttendance.status }).from(lystlocAttendance).where(and(eq(lystlocAttendance.day, p.date), inArray(lystlocAttendance.engineerId, ids))) : Promise.resolve([]),
  ]);
  const doneBy = new Map((done.rows as { id: string | number; n: number }[]).map((r) => [Number(r.id), r.n]));
  const W = settings.weights;
  const totalW = Object.values(W).reduce((a, b) => a + b, 0) || 1;
  const subName = sub?.name ?? null;

  const out: Recommendation[] = list.map((e) => {
    const reasons: string[] = [];
    const cautions: string[] = [];
    const has = (sid: number | null, includeInactive = false) => (sid ? skillRows.find((s) => s.engineerId === e.id && s.skillId === sid && (includeInactive || (s.active && s.skillActive))) ?? null : null);
    // Skill match
    let match: Match;
    let skill: (typeof skillRows)[number] | null = null;
    if (!catSkill && !subSkill) match = 'Unknown';
    else if (subSkill && (skill = has(subSkill))) match = 'Exact';
    else if ((skill = related.map((r) => has(r)).find(Boolean) ?? null)) match = 'Related';
    else if (catSkill && (skill = has(catSkill))) match = 'Category';
    else match = 'None';
    if (subSkill && !has(subSkill) && has(subSkill, true)) cautions.push(`Skill record for ${sub?.skillName} is inactive.`);
    const label = { Exact: 'Exact skill', Related: 'Related skill', Category: 'Category only', None: 'No skill match', Unknown: 'Skill information missing' }[match];
    if (match === 'Exact') reasons.push(`Exact sub-category skill: ${skill!.name}.`);
    if (match === 'Related') reasons.push(`Related skill: ${skill!.name} (marked related to ${sub?.skillName}).`);
    if (match === 'Category') cautions.push(`Category skill (${skill!.name}) only${subSkill ? `: no ${sub?.skillName} skill configured` : subName ? `: sub-category ${subName} has no skill linked` : ''}.`);
    if (match === 'None') cautions.push(`No ${sub?.skillName ?? cat?.skillName ?? 'matching'} skill on this engineer's profile.`);
    if (match === 'Unknown') cautions.push(`No skill is linked to ${cat?.name ?? 'this category'}${subName ? ` / ${subName}` : ''} (Settings → Work Order Categories), so skills can't be checked.`);
    const qualified = match === 'Exact' || match === 'Related' || (match === 'Category' && settings.allowCategoryOnly);
    if (match === 'Category' && !settings.allowCategoryOnly) cautions.push('Category-only matches are not accepted (setting).');

    // Availability and workload for the date
    const l = load.get(e.id) ?? { n: 0, slots: [] };
    const jobs = l.n;
    const max = e.maxJobsPerDay;
    const absent = attendance.find((a) => a.engineerId === e.id && /^(a|absent)$/i.test(a.status));
    const clash = l.slots.find((s) => overlaps(p.slotStart, p.slotEnd, s.start, s.end));
    let availability: Availability;
    if (e.status === 'On leave') availability = 'On Leave';
    else if (e.status !== 'Active' || absent) availability = 'Not Available';
    else if (clash) availability = 'Busy';
    else if (jobs >= max) availability = 'Fully Assigned';
    else if (max > 1 && jobs >= max - 1) availability = 'Limited Availability';
    else availability = 'Available';
    if (availability === 'On Leave') cautions.push('Engineer is on leave.');
    if (availability === 'Not Available') cautions.push(absent ? 'Marked absent in Lystloc today.' : `Engineer status: ${e.status}.`);
    if (clash) cautions.push(`Time clash with ${clash.callNo} (${clash.start}–${clash.end}).`);
    if (availability === 'Fully Assigned') cautions.push(`Fully assigned: ${jobs} of ${max} jobs that day.`);
    if (availability === 'Available' || availability === 'Limited Availability') reasons.push(`${jobs} of ${max} jobs that day${availability === 'Limited Availability' ? ' (one slot left)' : ''}.`);

    // Points
    const lvl = skill?.level ?? 0;
    const years = skill?.years ?? null;
    const similar = doneBy.get(e.id) ?? 0;
    const expShare = Math.max(years != null ? Math.min(years / 10, 1) : 0, Math.min(similar / 10, 1));
    const freeNow = availability === 'Available' || availability === 'Limited Availability';
    const pts = {
      skill: W.skill * (match === 'Exact' ? 1 : match === 'Related' ? 0.75 : match === 'Category' && settings.allowCategoryOnly ? 0.375 : 0),
      level: match === 'None' || match === 'Unknown' ? 0 : (W.level * lvl) / 4,
      experience: match === 'None' || match === 'Unknown' ? 0 : W.experience * expShare,
      availability: availability === 'Available' ? W.availability : availability === 'Limited Availability' ? W.availability / 2 : 0,
      workload: freeNow ? W.workload * Math.max(0, 1 - jobs / max) : 0,
      zone: site && e.zoneId === site.zoneId ? W.zone : 0,
    };
    if (lvl && W.level) reasons.push(`${LEVEL_LABELS[lvl]} level${skill?.certified ? ', certified' : ''}.`);
    if (years != null && W.experience) reasons.push(`${years} year${years === 1 ? '' : 's'} experience (skill record).`);
    if (similar) reasons.push(`${similar} similar visit${similar === 1 ? '' : 's'} completed in HelpDesk Pro.`);
    if (W.zone) {
      if (site && e.zoneId === site.zoneId) reasons.push(`Based in the site's zone (${e.zone}).`);
      else cautions.push(`Outside the site's zone (based in ${e.zone}${site?.zone ? `, site in ${site.zone}` : ''}).`);
    }
    const raw = Object.values(pts).reduce((a, b) => a + b, 0);
    const score = Math.round((raw / totalW) * 100);
    const eligible = qualified && freeNow;
    return {
      ...e,
      designation: e.designation ?? '',
      lystlocId: e.lystlocId ?? '',
      erpnextEmployeeId: e.erpnextEmployeeId ?? '',
      skillLevel: lvl,
      sameZone: !!site && e.zoneId === site.zoneId,
      jobs,
      full: jobs >= max,
      available: e.status === 'Active' && !absent,
      slots: l.slots,
      match,
      matchLabel: label,
      matchedSkill: skill ? { name: skill.name, level: lvl, levelLabel: LEVEL_LABELS[lvl] ?? '', years, certified: skill.certified, remarks: skill.remarks } : null,
      similarJobs: similar,
      availability,
      conflict: clash ? clash.callNo : null,
      points: Object.fromEntries(Object.entries(pts).map(([k, v]) => [k, Math.round(v * 10) / 10])) as Recommendation['points'],
      score,
      qualified,
      eligible,
      recommended: settings.enabled && eligible && score >= settings.minScore,
      rank: 0,
      reasons,
      cautions,
    };
  });
  // Exact before related before category-only before none; then score; then name
  const order: Record<Match, number> = { Exact: 0, Related: 1, Category: 2, Unknown: 3, None: 4 };
  out.sort((a, b) => Number(b.eligible) - Number(a.eligible) || order[a.match] - order[b.match] || b.score - a.score || a.name.localeCompare(b.name));
  out.forEach((r, i) => (r.rank = i + 1));
  return {
    enabled: settings.enabled,
    settings,
    required: {
      category: cat?.name ?? '',
      subcategory: subName,
      categorySkill: cat?.skillName ?? null,
      subSkill: sub?.skillName ?? null,
      related: related.length ? (await db.select({ name: skills.name }).from(skills).where(inArray(skills.id, related))).map((r) => r.name) : [],
      missing: !catSkill && !subSkill,
      siteZone: site?.zone ?? null,
    },
    engineers: out,
  };
}

// ---- Endpoint helpers ---------------------------------------------------------------------------------

const optId = z.preprocess((v) => (v === '' || v === undefined || v === null ? undefined : v), z.coerce.number().int().positive().optional());
const recQuery = z.object({
  ticketId: optId,
  callId: optId,
  siteId: optId,
  categoryId: optId,
  subcategoryId: optId,
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  slotStart: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
  slotEnd: z.string().regex(/^\d{2}:\d{2}$/).optional().or(z.literal('')),
});

/** GET /recommendations/engineers: from a work order or visit (its site and category), or from what a form has chosen. */
export async function recommendationFor(db: Db, raw: unknown, ctx: { today: string }) {
  const p = recQuery.safeParse(raw ?? {});
  if (!p.success) throw invalid({ filters: 'Check the date, time and ids.' });
  const q = p.data;
  let siteId = q.siteId;
  let categoryId = q.categoryId;
  let subcategoryId = q.subcategoryId ?? null;
  let exceptCallId: number | undefined;
  if (q.callId) {
    const [c] = await db.execute(sql`select c.site_id, c.category_id, t.subcategory_id from service_calls c left join tickets t on t.id = c.ticket_id where c.id = ${q.callId} and c.deleted_at is null`).then((r) => r.rows as { site_id: number; category_id: number; subcategory_id: number | null }[]);
    if (!c) throw invalid({ callId: 'Visit not found.' });
    siteId ??= Number(c.site_id);
    categoryId ??= Number(c.category_id);
    if (q.subcategoryId === undefined && c.subcategory_id) subcategoryId = Number(c.subcategory_id);
    exceptCallId = q.callId;
  } else if (q.ticketId) {
    const [t] = await db.execute(sql`select site_id, category_id, subcategory_id from tickets where id = ${q.ticketId} and deleted_at is null`).then((r) => r.rows as { site_id: number; category_id: number; subcategory_id: number | null }[]);
    if (!t) throw invalid({ ticketId: 'Work order not found.' });
    siteId ??= Number(t.site_id);
    categoryId ??= Number(t.category_id);
    if (q.subcategoryId === undefined && t.subcategory_id) subcategoryId = Number(t.subcategory_id);
  }
  if (!siteId || !categoryId) return { ready: false as const, message: 'Select a Category and Sub-category to receive engineer recommendations.' };
  const date = q.date ?? ctx.today;
  const r = await recommend(db, { siteId, categoryId, subcategoryId, date, slotStart: q.slotStart || null, slotEnd: q.slotEnd || null, exceptCallId, today: ctx.today });
  return { ready: true as const, date, dateVerified: !!q.date, ...r };
}

export async function relatedSkills(db: Db, skillId: number) {
  const rows = await db.select().from(skillRelations).where(or(eq(skillRelations.skillId, skillId), eq(skillRelations.relatedSkillId, skillId)));
  const ids = [...new Set(rows.map((r) => (r.skillId === skillId ? r.relatedSkillId : r.skillId)))];
  return ids.length ? db.select({ id: skills.id, name: skills.name, category: skills.category }).from(skills).where(inArray(skills.id, ids)) : [];
}

/** Replace the skills related to this one (stored once per pair, read both ways). */
export async function setRelatedSkills(db: Db, skillId: number, raw: unknown) {
  const p = z.object({ relatedIds: z.array(z.coerce.number().int().positive()).max(50) }).safeParse(raw ?? {});
  if (!p.success) throw invalid({ relatedIds: 'Choose skills from the list.' });
  const ids = [...new Set(p.data.relatedIds.filter((x) => x !== skillId))];
  const found = ids.length ? await db.select({ id: skills.id }).from(skills).where(and(inArray(skills.id, ids), isNull(skills.deletedAt))) : [];
  if (found.length !== ids.length) throw invalid({ relatedIds: 'Choose skills from the list.' });
  const [self] = await db.select({ id: skills.id }).from(skills).where(eq(skills.id, skillId)).limit(1);
  if (!self) throw invalid({ skillId: 'Skill not found.' });
  await db.transaction(async (tx) => {
    await tx.delete(skillRelations).where(or(eq(skillRelations.skillId, skillId), eq(skillRelations.relatedSkillId, skillId)));
    if (ids.length) await tx.insert(skillRelations).values(ids.map((r) => ({ skillId: Math.min(skillId, r), relatedSkillId: Math.max(skillId, r) }))).onConflictDoNothing();
  });
  return relatedSkills(db, skillId);
}
