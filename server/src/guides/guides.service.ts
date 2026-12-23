/**
 * Module guides (help boxes) and the record names shown in breadcrumbs.
 *
 * Guides: default text in code; administrator changes in module_guides; each user's
 * expanded / collapsed / dismissed choice in user_guide_prefs (per user, per guide).
 * A dismissed guide stays hidden until the administrator marks a change as important
 * (version goes up) or resets users' choices.
 */
import { eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { appSettings, moduleGuides, userGuidePrefs } from '../db/schema.js';
import { can, type Access } from '../auth/permissions.js';
import { scopeFor } from '../dashboards/common.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { DEFAULT_GUIDES, GUIDE_KEYS, type GuideContent } from './defaults.js';

type Ctx = { userId: number; access: Access };
const adminOnly = (a: Access) => {
  if (!a.isAdmin) throw new HttpError(403, 'Only an Admin can change module instructions.');
};

async function globalSettings(db: Db) {
  const rows = await db.select().from(appSettings).where(inArray(appSettings.key, ['guides_enabled', 'guides_default']));
  const v = (k: string) => rows.find((r) => r.key === k)?.value;
  return { enabled: (v('guides_enabled') ?? 'true') === 'true', defaultState: (v('guides_default') === 'collapsed' ? 'collapsed' : 'expanded') as 'expanded' | 'collapsed' };
}

/** Guides as users see them: defaults with the administrator's changes applied. */
async function allGuides(db: Db) {
  const rows = await db.select().from(moduleGuides);
  return GUIDE_KEYS.map((key) => {
    const d = DEFAULT_GUIDES[key]!;
    const o = rows.find((r) => r.key === key);
    return {
      key,
      module: d.module,
      title: o?.title ?? d.title,
      summary: o?.summary ?? d.summary,
      steps: o?.steps ?? d.steps,
      notes: o?.notes ?? d.notes,
      enabled: o?.enabled ?? true,
      version: o?.version ?? 1,
      customised: !!o && (o.title !== null || o.summary !== null || o.steps !== null || o.notes !== null),
    };
  });
}

/** Everything the app needs at start: one call per session, cached in the browser. */
export async function myGuides(db: Db, ctx: Ctx) {
  const settings = await globalSettings(db);
  const guides = await allGuides(db);
  const prefs = await db.select().from(userGuidePrefs).where(eq(userGuidePrefs.userId, ctx.userId));
  return {
    ...settings,
    guides: Object.fromEntries(guides.filter((g) => g.enabled).map((g) => [g.key, { title: g.title, summary: g.summary, steps: g.steps, notes: g.notes, version: g.version }])),
    prefs: Object.fromEntries(prefs.map((p) => [p.guideKey, { state: p.state, version: p.version }])),
  };
}

export async function savePref(db: Db, key: string, raw: unknown, ctx: Ctx) {
  if (!GUIDE_KEYS.includes(key)) throw notFound('Guide');
  const p = z.object({ state: z.enum(['expanded', 'collapsed', 'dismissed']) }).safeParse(raw ?? {});
  if (!p.success) throw invalid({ state: 'Choose expanded, collapsed or dismissed.' });
  const [g] = await db.select({ version: moduleGuides.version }).from(moduleGuides).where(eq(moduleGuides.key, key)).limit(1);
  const version = g?.version ?? 1;
  await db
    .insert(userGuidePrefs)
    .values({ userId: ctx.userId, guideKey: key, state: p.data.state, version })
    .onConflictDoUpdate({ target: [userGuidePrefs.userId, userGuidePrefs.guideKey], set: { state: p.data.state, version, updatedAt: new Date() } });
  return { key, state: p.data.state, version };
}

// ---- Administrator -------------------------------------------------------------------------

export async function adminGuides(db: Db, ctx: Ctx) {
  adminOnly(ctx.access);
  const counts = (await db.execute(sql`select guide_key as key, count(*) filter (where state = 'dismissed')::int as hidden, count(*)::int as n from user_guide_prefs group by 1`)).rows as { key: string; hidden: number; n: number }[];
  return {
    ...(await globalSettings(db)),
    guides: (await allGuides(db)).map((g) => ({ ...g, defaults: DEFAULT_GUIDES[g.key], hiddenBy: Number(counts.find((c) => c.key === g.key)?.hidden ?? 0) })),
  };
}

export async function saveGlobal(db: Db, raw: unknown, ctx: Ctx) {
  adminOnly(ctx.access);
  const p = z.object({ enabled: z.boolean(), defaultState: z.enum(['expanded', 'collapsed']) }).safeParse(raw ?? {});
  if (!p.success) throw invalid({ form: 'Choose the settings.' });
  for (const [key, value] of [['guides_enabled', String(p.data.enabled)], ['guides_default', p.data.defaultState]] as const) {
    await db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  }
  return adminGuides(db, ctx);
}

const lines = (max: number) => z.array(z.string()).max(max).transform((a) => a.map((s) => s.trim()).filter(Boolean));
const guideSchema = z.object({
  title: z.string().trim().min(3).max(120),
  summary: z.string().trim().min(5).max(600),
  steps: lines(12),
  notes: lines(8),
  enabled: z.boolean(),
  showAgain: z.boolean().default(false),
});

export async function saveGuide(db: Db, key: string, raw: unknown, ctx: Ctx) {
  adminOnly(ctx.access);
  if (!GUIDE_KEYS.includes(key)) throw notFound('Guide');
  const p = guideSchema.safeParse(raw ?? {});
  if (!p.success) {
    const f: Record<string, string> = {};
    for (const i of p.error.issues) f[String(i.path[0])] ??= i.path[0] === 'title' ? 'Write a title (3–120 characters).' : i.path[0] === 'summary' ? 'Write a short description (5–600 characters).' : 'Check this field.';
    throw invalid(f);
  }
  if (p.data.steps.some((s) => s.length > 300) || p.data.notes.some((s) => s.length > 300)) throw invalid({ steps: 'Keep each line under 300 characters.' });
  const d = DEFAULT_GUIDES[key] as GuideContent;
  const same = (a: string[], b: string[]) => a.length === b.length && a.every((x, i) => x === b[i]);
  const [cur] = await db.select().from(moduleGuides).where(eq(moduleGuides.key, key)).limit(1);
  const values = {
    title: p.data.title === d.title ? null : p.data.title,
    summary: p.data.summary === d.summary ? null : p.data.summary,
    steps: same(p.data.steps, d.steps) ? null : p.data.steps,
    notes: same(p.data.notes, d.notes) ? null : p.data.notes,
    enabled: p.data.enabled,
    version: (cur?.version ?? 1) + (p.data.showAgain ? 1 : 0),
    updatedBy: ctx.userId,
    updatedAt: new Date(),
  };
  await db.insert(moduleGuides).values({ key, ...values }).onConflictDoUpdate({ target: moduleGuides.key, set: values });
  return adminGuides(db, ctx);
}

/** Back to the built-in text (keeps on/off and version). */
export async function restoreGuide(db: Db, key: string, ctx: Ctx) {
  adminOnly(ctx.access);
  if (!GUIDE_KEYS.includes(key)) throw notFound('Guide');
  await db.update(moduleGuides).set({ title: null, summary: null, steps: null, notes: null, updatedBy: ctx.userId, updatedAt: new Date() }).where(eq(moduleGuides.key, key));
  return adminGuides(db, ctx);
}

/** Clear users' collapsed / hidden choices (one guide or all): everyone gets the default again. */
export async function resetPrefs(db: Db, raw: unknown, ctx: Ctx) {
  adminOnly(ctx.access);
  const key = z.object({ key: z.string().optional() }).parse(raw ?? {}).key;
  if (key && !GUIDE_KEYS.includes(key)) throw notFound('Guide');
  const r = key ? await db.delete(userGuidePrefs).where(eq(userGuidePrefs.guideKey, key)).returning() : await db.delete(userGuidePrefs).returning();
  return { cleared: r.length };
}

// ---- Breadcrumb names --------------------------------------------------------------------------

const KINDS = ['customer', 'contact', 'site', 'asset', 'amc', 'ticket', 'call', 'report', 'engineer', 'policy', 'category', 'project'] as const;

/**
 * Display names for the records in the current address (?ticket=3&customer=26 …).
 * A name is given only when the user may read that record; otherwise null (the breadcrumb shows a plain label).
 */
export async function navNames(db: Db, q: Record<string, unknown>, ctx: Ctx) {
  const a = ctx.access;
  const may = (doc: Parameters<typeof can>[1]) => a.isAdmin || can(a, doc, 'read');
  const scope = scopeFor({ userId: ctx.userId, access: a, timezone: 'Asia/Kolkata' });
  const out: Record<string, string | null> = {};
  const one = async (kind: (typeof KINDS)[number], id: number) => {
    const row = async (query: ReturnType<typeof sql>) => ((await db.execute(query)).rows[0]?.name as string | undefined) ?? null;
    switch (kind) {
      case 'customer':
        return may('Customer') ? row(sql`select customer_name as name from customers where id = ${id} and deleted_at is null`) : null;
      case 'contact':
        return may('Contact') ? row(sql`select contact_name as name from contacts where id = ${id} and deleted_at is null`) : null;
      case 'site':
        return may('Site') ? row(sql`select site_name as name from sites where id = ${id} and deleted_at is null`) : null;
      case 'asset':
        return may('Asset') ? row(sql`select coalesce(nullif(asset_code, ''), nullif(serial_no, ''), model_no) as name from assets where id = ${id} and deleted_at is null`) : null;
      case 'amc':
        return may('AMC Contract') ? row(sql`select contract_no as name from amc_contracts where id = ${id} and deleted_at is null`) : null;
      case 'ticket':
        return scope.tickets ? row(sql`select t.ticket_no as name from tickets t where t.id = ${id} and t.deleted_at is null and ${scope.tickets}`) : null;
      case 'call':
        return scope.calls ? row(sql`select c.call_no as name from service_calls c where c.id = ${id} and c.deleted_at is null and ${scope.calls}`) : null;
      case 'report':
        return scope.reports ? row(sql`select r.report_no as name from service_reports r where r.id = ${id} and r.deleted_at is null and ${scope.reports}`) : null;
      case 'engineer':
        // Engineers may see their own name
        return may('Engineer') ? row(sql`select engineer_name as name from engineers where id = ${id} and deleted_at is null`) : row(sql`select engineer_name as name from engineers where id = ${id} and user_id = ${ctx.userId} and deleted_at is null`);
      case 'policy':
        return may('SLA Policy') ? row(sql`select policy_name as name from sla_policies where id = ${id}`) : null;
      case 'project':
        return may('Project') ? row(sql`select project_name as name from erp_projects where id = ${id}`) : null;
      case 'category':
        return may('Ticket Category') ? row(sql`select category_name as name from ticket_categories where id = ${id}`) : null;
    }
  };
  for (const kind of KINDS) {
    const v = q[kind];
    if (typeof v === 'string' && /^\d{1,12}$/.test(v)) out[kind] = await one(kind, Number(v));
  }
  return out;
}
