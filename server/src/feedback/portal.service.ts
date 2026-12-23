/**
 * Customer Feedback Portal.
 *
 * Flow: work order Resolved → feedback request with a unique link (automatic) → coordinator opens
 * WhatsApp with the message (click-to-chat; we never claim it was delivered) → customer opens
 * /feedback/<token> without login → 4 questions → thank-you page with the Google Review link
 * (shown to everyone, whatever the rating).
 *
 * Security
 *  - Token: 24 random bytes (base64url). Stored as SHA-256 (lookup) + AES-256-GCM (so staff can copy
 *    the same link again). The public side only ever gets what is needed to fill the form.
 *  - The server works out the work order, customer and engineer from the token; nothing the form
 *    sends can point it at another record. One answer per link (row lock in a transaction).
 *  - Links can expire (Settings → Customer Feedback); a replaced link stops working.
 *
 * The answer is also written on the work order (rating, comment, date), so closing rules, the
 * engineer ratings and the dashboards that already use those keep working:
 *   overall rating → tickets.feedback_rating; engineer behaviour → the engineer's 1–5 rating
 *   (Excellent 5, Good 4, Average 3, Poor 1 — the same words as the star scale).
 */
import { createCipheriv, createDecipheriv, createHash, randomBytes } from 'node:crypto';
import { and, desc, eq, inArray, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import {
  appSettings, callEngineers, communications, contacts, customers, docCounters, engineers, feedbackEvents, feedbackRequests, serviceCalls, serviceReports,
  ticketActivities, ticketEngineerRatings, tickets, users,
} from '../db/schema.js';
import { can, canOnTicket, type Access } from '../auth/permissions.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { isValidMobile, normalizePhone } from '../lib/phone.js';
import { notify } from '../notifications/notifications.service.js';
import { getCompany } from '../settings/company.service.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type DbOrTx = Db | Tx;
export type FbCtx = { userId: number; access: Access; secret: string; baseUrl: string; timezone: string };

/** Key for sealing link tokens; set once at start-up from SESSION_SECRET. */
let SECRET = '';
export function configureFeedback(secret: string) {
  SECRET = secret;
}
export const feedbackSecret = () => SECRET;

const DONE = ['Resolved', 'Closed'];
const BEHAVIOUR_SCORE: Record<string, number> = { Excellent: 5, Good: 4, Average: 3, Poor: 1 };
export const RESOLUTION_LABEL: Record<string, string> = { Yes: 'Yes, completely resolved', Partial: 'Partially resolved', No: 'No, still pending' };
export const DEFAULT_REVIEW_URL = 'https://g.page/r/CUKAqZJ1L3Z0EBM/review';

// ---- Token ---------------------------------------------------------------------------------

const hashToken = (t: string) => createHash('sha256').update(t, 'utf8').digest('hex');
const keyOf = (secret: string) => createHash('sha256').update(`${secret}:feedback-link`).digest();
function seal(token: string, secret: string) {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', keyOf(secret), iv);
  const ct = Buffer.concat([c.update(token, 'utf8'), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64url')).join('.');
}
function unseal(enc: string | null, secret: string): string | null {
  if (!enc) return null;
  try {
    const [iv, tag, ct] = enc.split('.').map((x) => Buffer.from(x, 'base64url'));
    const d = createDecipheriv('aes-256-gcm', keyOf(secret), iv!);
    d.setAuthTag(tag!);
    return Buffer.concat([d.update(ct!), d.final()]).toString('utf8');
  } catch {
    return null; // secret changed: staff make a new link
  }
}
const tokenShapeOk = (t: string) => /^[A-Za-z0-9_-]{20,64}$/.test(t);
export const linkFor = (baseUrl: string, token: string) => `${baseUrl}/feedback/${token}`;

// ---- Settings ------------------------------------------------------------------------------

export type FeedbackSettings = { googleReviewUrl: string; linkDays: number; autoGenerate: boolean };
const KEYS = { googleReviewUrl: 'feedback_google_review_url', linkDays: 'feedback_link_days', autoGenerate: 'feedback_auto_generate' } as const;

export async function feedbackSettings(db: DbOrTx): Promise<FeedbackSettings> {
  const rows = await db.select().from(appSettings).where(inArray(appSettings.key, Object.values(KEYS)));
  const v = (k: string) => rows.find((r) => r.key === k)?.value;
  const days = Number(v(KEYS.linkDays) ?? 30);
  return { googleReviewUrl: v(KEYS.googleReviewUrl) || DEFAULT_REVIEW_URL, linkDays: Number.isInteger(days) && days >= 0 ? days : 30, autoGenerate: (v(KEYS.autoGenerate) ?? 'true') === 'true' };
}

export async function saveFeedbackSettings(db: Db, raw: unknown, ctx: { userId: number; access: Access }) {
  if (!ctx.access.isAdmin && !can(ctx.access, 'Customer Feedback', 'settings')) throw new HttpError(403, 'Not permitted: Manage settings on Customer Feedback.');
  const p = z.object({ googleReviewUrl: z.string(), linkDays: z.union([z.number(), z.string()]), autoGenerate: z.boolean() }).safeParse(raw ?? {});
  if (!p.success) throw invalid({ form: 'Fill in every setting.' });
  const f: Record<string, string> = {};
  const url = p.data.googleReviewUrl.trim();
  let ok = false;
  try {
    ok = new URL(url).protocol === 'https:';
  } catch {
    ok = false;
  }
  if (!ok) f.googleReviewUrl = 'Enter the full https:// link of your Google review page.';
  const days = Number(p.data.linkDays);
  if (!Number.isInteger(days) || days < 0 || days > 365) f.linkDays = 'Enter 0 (never expires) to 365 days.';
  if (Object.keys(f).length) throw invalid(f);
  const put = (key: string, value: string) => db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  await put(KEYS.googleReviewUrl, url);
  await put(KEYS.linkDays, String(days));
  await put(KEYS.autoGenerate, String(p.data.autoGenerate));
  return feedbackSettings(db);
}

// ---- Creating a request --------------------------------------------------------------------

async function nextFeedbackNo(db: DbOrTx, now: Date) {
  const key = `FB-${now.toISOString().slice(2, 4)}${now.toISOString().slice(5, 7)}`;
  const [row] = await db
    .insert(docCounters)
    .values({ key, last: 1 })
    .onConflictDoUpdate({ target: docCounters.key, set: { last: sql`${docCounters.last} + 1` } })
    .returning({ last: docCounters.last });
  return `${key}-${String(row!.last).padStart(4, '0')}`;
}

/** Who did the work: the lead engineer of the latest completed visit (else of any visit), that visit and its report. */
async function workOf(db: DbOrTx, ticketId: number) {
  const [visit] = await db
    .select({ callId: serviceCalls.id, engineerId: callEngineers.engineerId })
    .from(serviceCalls)
    .innerJoin(callEngineers, eq(callEngineers.callId, serviceCalls.id))
    .where(and(eq(serviceCalls.ticketId, ticketId), isNull(serviceCalls.deletedAt), ne(serviceCalls.status, 'Cancelled')))
    .orderBy(sql`${serviceCalls.completedAt} desc nulls last`, desc(callEngineers.isLead), desc(serviceCalls.id))
    .limit(1);
  let reportId: number | null = null;
  if (visit) {
    const [r] = await db
      .select({ id: serviceReports.id })
      .from(serviceReports)
      .where(and(eq(serviceReports.callId, visit.callId), isNull(serviceReports.deletedAt), ne(serviceReports.status, 'Draft')))
      .orderBy(desc(serviceReports.id))
      .limit(1);
    reportId = r?.id ?? null;
  }
  return { callId: visit?.callId ?? null, engineerId: visit?.engineerId ?? null, reportId };
}

async function event(db: DbOrTx, requestId: number, ev: string, detail: string, userId: number | null) {
  await db.insert(feedbackEvents).values({ requestId, event: ev, detail, userId });
}

/** The open (not answered, not replaced) request of a work order. */
async function activeRequest(db: DbOrTx, ticketId: number) {
  const [r] = await db
    .select()
    .from(feedbackRequests)
    .where(and(eq(feedbackRequests.ticketId, ticketId), ne(feedbackRequests.status, 'Revoked'), isNull(feedbackRequests.submittedAt)))
    .limit(1);
  return r ?? null;
}

/**
 * Make the work order's feedback link if it has none open. Used automatically when a work order is
 * Resolved (inside that transaction) and by the Generate button. Never for a cancelled work order.
 */
export async function ensureRequest(db: DbOrTx, ticketId: number, opts: { userId: number | null; secret: string; reason?: string }) {
  const [t] = await db.select().from(tickets).where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt))).limit(1);
  if (!t) throw notFound('Work order');
  if (!DONE.includes(t.status)) throw new HttpError(409, 'A feedback link is made once the work order is Resolved or Closed.');
  const existing = await activeRequest(db, ticketId);
  if (existing) return { request: existing, token: unseal(existing.tokenEnc, opts.secret), created: false };
  if (t.feedbackAt) {
    // Answered already (e.g. taken by phone): no new link
    throw new HttpError(409, 'Feedback for this work order was already received.');
  }
  const [contact] = t.contactId ? await db.select({ name: contacts.contactName, mobile: contacts.mobile }).from(contacts).where(eq(contacts.id, t.contactId)).limit(1) : [];
  const mobile = [t.callerMobile, contact?.mobile].map((m) => normalizePhone(m)).find((m) => isValidMobile(m)) ?? '';
  const work = await workOf(db, t.id);
  const settings = await feedbackSettings(db);
  const now = new Date();
  const token = randomBytes(24).toString('base64url');
  const [row] = await db
    .insert(feedbackRequests)
    .values({
      feedbackNo: await nextFeedbackNo(db, now),
      ticketId: t.id,
      customerId: t.customerId,
      contactId: t.contactId,
      contactName: (contact?.name || t.callerName || '').slice(0, 140),
      contactMobile: mobile,
      engineerId: work.engineerId,
      callId: work.callId,
      reportId: work.reportId,
      completedAt: t.resolvedAt ?? now,
      tokenHash: hashToken(token),
      tokenEnc: seal(token, opts.secret),
      expiresAt: settings.linkDays ? new Date(now.getTime() + settings.linkDays * 86_400_000) : null,
      createdBy: opts.userId,
    })
    .returning();
  await event(db, row!.id, 'Link Generated', opts.reason ?? (opts.userId ? 'Generated by staff' : 'Generated automatically when the work order was resolved'), opts.userId);
  return { request: row!, token, created: true };
}

/** Called from the work order status change (same transaction). Quietly skips when switched off. */
export async function autoGenerate(tx: Tx, ticketId: number, userId: number, secret = SECRET) {
  if (!(await feedbackSettings(tx)).autoGenerate) return;
  const [t] = await tx.select({ feedbackAt: tickets.feedbackAt }).from(tickets).where(eq(tickets.id, ticketId)).limit(1);
  if (t?.feedbackAt) return;
  await ensureRequest(tx, ticketId, { userId, secret, reason: 'Generated automatically when the work order was resolved' });
}

// ---- Staff side: the Customer Feedback section on a work order --------------------------------

function guard(access: Access, action: 'read' | 'generate' | 'send' | 'resend' | 'export') {
  if (!access.isAdmin && !can(access, 'Customer Feedback', action)) {
    const label = { read: 'View Feedback', generate: 'Generate Feedback Link', send: 'Send Feedback Request', resend: 'Resend Feedback Request', export: 'Export Feedback' }[action];
    throw new HttpError(403, `Not permitted: ${label} (Customer Feedback). Ask an Admin to change it in Role Permissions.`);
  }
}
const mayDo = (access: Access, action: 'generate' | 'send' | 'resend' | 'export' | 'settings') => access.isAdmin || can(access, 'Customer Feedback', action);

async function ticketFor(db: Db, ticketId: number, ctx: FbCtx) {
  const [t] = await db.select().from(tickets).where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt))).limit(1);
  if (!t || !canOnTicket(ctx.access, ctx.userId, t, 'read')) throw notFound('Ticket');
  return t;
}

function message(p: { contact: string; ticketNo: string; customer: string; link: string; company: string }) {
  const first = p.contact.trim();
  return [
    `Hello${first ? ` ${first}` : ''},`,
    '',
    `Thank you for choosing ${p.company.replace(/\.+$/, '')}.`,
    '',
    `Our service team has completed Work Order ${p.ticketNo} for ${p.customer}.`,
    '',
    'We would appreciate it if you could take a moment to share your feedback about our service and engineer experience.',
    '',
    'Please submit your feedback here:',
    p.link,
    '',
    'Your feedback helps us improve our service quality.',
    '',
    'Thank you,',
    `Team ${p.company}`,
  ].join('\n');
}

async function companyName(db: Db) {
  return (await getCompany(db)).companyName || 'Dreamzcraft Infomatics Pvt Ltd';
}

const shape = (r: typeof feedbackRequests.$inferSelect) => ({
  id: r.id,
  feedbackNo: r.feedbackNo,
  status: r.status,
  contactName: r.contactName,
  createdAt: r.createdAt,
  expiresAt: r.expiresAt,
  expired: !!r.expiresAt && r.expiresAt.getTime() < Date.now() && !r.submittedAt,
  openedAt: r.openedAt,
  whatsappOpenedAt: r.whatsappOpenedAt,
  submittedAt: r.submittedAt,
  source: r.source,
  overallRating: r.overallRating,
  behaviour: r.behaviour,
  resolution: r.resolution,
  resolutionLabel: r.resolution ? RESOLUTION_LABEL[r.resolution] : null,
  comment: r.comment,
  revokedAt: r.revokedAt,
  revokedReason: r.revokedReason,
});

/** Everything the work order's Customer Feedback section shows. */
export async function ticketFeedback(db: Db, ticketId: number, ctx: FbCtx) {
  guard(ctx.access, 'read');
  const t = await ticketFor(db, ticketId, ctx);
  const all = await db.select().from(feedbackRequests).where(eq(feedbackRequests.ticketId, t.id)).orderBy(desc(feedbackRequests.id));
  const current = all.find((r) => r.status !== 'Revoked') ?? null;
  const showNumbers = ctx.access.isAdmin || can(ctx.access, 'Communication', 'read') || can(ctx.access, 'Communication', 'whatsapp');
  const [eng] = current?.engineerId ? await db.select({ name: engineers.engineerName }).from(engineers).where(eq(engineers.id, current.engineerId)).limit(1) : [];
  const [cust] = await db.select({ name: customers.customerName }).from(customers).where(eq(customers.id, t.customerId)).limit(1);
  const token = current && !current.submittedAt ? unseal(current.tokenEnc, ctx.secret) : null;
  const canCopy = mayDo(ctx.access, 'generate') || mayDo(ctx.access, 'send');
  const link = token && canCopy ? linkFor(ctx.baseUrl, token) : null;
  const events = current
    ? await db
        .select({ event: feedbackEvents.event, detail: feedbackEvents.detail, at: feedbackEvents.createdAt, by: users.fullName })
        .from(feedbackEvents)
        .leftJoin(users, eq(users.id, feedbackEvents.userId))
        .where(inArray(feedbackEvents.requestId, all.map((r) => r.id)))
        .orderBy(desc(feedbackEvents.createdAt), desc(feedbackEvents.id))
        .limit(40)
    : [];
  const ready = DONE.includes(t.status);
  return {
    eligible: ready,
    ticketStatus: t.status,
    status: current ? (current.submittedAt ? 'Received' : current.status) : 'Not Sent',
    current: current ? { ...shape(current), engineerName: eng?.name ?? null, whatsappTo: showNumbers ? current.contactMobile : current.contactMobile ? `•••••• ${current.contactMobile.slice(-4)}` : '' } : null,
    link,
    linkMissing: !!current && !current.submittedAt && !token, // old link: the plain token is not kept
    message: link && current ? message({ contact: current.contactName.split(' ')[0] ?? '', ticketNo: t.ticketNo, customer: cust?.name ?? '', link, company: await companyName(db) }) : null,
    history: all.filter((r) => r.id !== current?.id).map(shape),
    events,
    can: {
      generate: ready && !current && !t.feedbackAt && mayDo(ctx.access, 'generate'),
      send: !!link && mayDo(ctx.access, 'send') && (ctx.access.isAdmin || can(ctx.access, 'Communication', 'whatsapp')),
      resend: ready && !!current && !current.submittedAt && mayDo(ctx.access, 'resend'),
    },
  };
}

export async function generateForTicket(db: Db, ticketId: number, ctx: FbCtx) {
  guard(ctx.access, 'generate');
  const t = await ticketFor(db, ticketId, ctx);
  if (t.status === 'Cancelled') throw new HttpError(409, 'No feedback request for a cancelled work order.');
  await db.transaction((tx) => ensureRequest(tx, t.id, { userId: ctx.userId, secret: ctx.secret }));
  return ticketFeedback(db, ticketId, ctx);
}

/** Replace the open link with a new one (old one stops working). Answers already received are never replaced. */
export async function replaceLink(db: Db, ticketId: number, raw: unknown, ctx: FbCtx) {
  guard(ctx.access, 'resend');
  const t = await ticketFor(db, ticketId, ctx);
  const reason = z.object({ reason: z.string().default('') }).parse(raw ?? {}).reason.trim();
  if (reason.length < 5) throw invalid({ reason: 'Write why the link is replaced (e.g. expired, sent to the wrong number).' });
  await db.transaction(async (tx) => {
    const cur = await activeRequest(tx, t.id);
    if (!cur) throw new HttpError(409, t.feedbackAt ? 'Feedback was already received; it is kept as it is.' : 'There is no open link to replace. Generate one.');
    await tx.update(feedbackRequests).set({ status: 'Revoked', revokedAt: new Date(), revokedBy: ctx.userId, revokedReason: reason, updatedAt: new Date() }).where(eq(feedbackRequests.id, cur.id));
    await event(tx, cur.id, 'Link Replaced', reason, ctx.userId);
    await ensureRequest(tx, t.id, { userId: ctx.userId, secret: ctx.secret, reason: `New link (replaces ${cur.feedbackNo}): ${reason}` });
  });
  return ticketFeedback(db, ticketId, ctx);
}

/**
 * Coordinator clicked "Send via WhatsApp": we open WhatsApp with the message (click-to-chat).
 * That is recorded as "WhatsApp Opened" — not "Sent": without the WhatsApp Business API no one can confirm delivery.
 */
export async function openWhatsApp(db: Db, ticketId: number, raw: unknown, ctx: FbCtx) {
  guard(ctx.access, 'send');
  if (!ctx.access.isAdmin && !can(ctx.access, 'Communication', 'whatsapp')) throw new HttpError(403, 'Not permitted: WhatsApp (Communication).');
  const t = await ticketFor(db, ticketId, ctx);
  const p = z.object({ mobile: z.string().default(''), message: z.string().max(3000).default('') }).safeParse(raw ?? {});
  if (!p.success) throw invalid({ form: 'The form data is not valid.' });
  const cur = await activeRequest(db, t.id);
  if (!cur) throw new HttpError(409, 'Generate the feedback link first.');
  const token = unseal(cur.tokenEnc, ctx.secret);
  if (!token) throw new HttpError(409, 'This older link cannot be copied. Replace it with a new link first.');
  const mobile = normalizePhone(p.data.mobile || cur.contactMobile);
  if (!isValidMobile(mobile)) throw invalid({ mobile: 'Enter the customer\'s 10-digit WhatsApp number.' });
  const link = linkFor(ctx.baseUrl, token);
  const [cust] = await db.select({ name: customers.customerName }).from(customers).where(eq(customers.id, t.customerId)).limit(1);
  let text = p.data.message.trim() || message({ contact: cur.contactName.split(' ')[0] ?? '', ticketNo: t.ticketNo, customer: cust?.name ?? '', link, company: await companyName(db) });
  if (!text.includes(link)) text = `${text}\n\n${link}`; // the link must always be in the message
  const now = new Date();
  await db.transaction(async (tx) => {
    await tx.update(feedbackRequests).set({ status: cur.status === 'Link Generated' ? 'WhatsApp Opened' : cur.status, whatsappOpenedAt: now, whatsappTo: mobile, updatedAt: now }).where(eq(feedbackRequests.id, cur.id));
    await event(tx, cur.id, 'WhatsApp Opened', `To ${mobile} (delivery not confirmed: click-to-chat)`, ctx.userId);
    await tx.insert(ticketActivities).values({ ticketId: t.id, activityType: 'WhatsApp', message: `WhatsApp opened with the feedback link (${cur.feedbackNo}) for ${mobile}.`, isPublic: false, userId: ctx.userId });
    await tx.insert(communications).values({ channel: 'WhatsApp', customerId: t.customerId, ticketId: t.id, toAddress: mobile, body: `${t.ticketNo}: feedback request ${cur.feedbackNo}`, status: 'Opened', userId: ctx.userId });
  });
  const digits = mobile.replace(/\D/g, '');
  return { url: `https://wa.me/${digits.length === 10 ? `91${digits}` : digits}?text=${encodeURIComponent(text)}`, mobile };
}

/** The open link of a work order, if it can be shown again (for the WhatsApp templates). */
export async function openFeedbackLink(db: Db, ticketId: number, baseUrl: string) {
  const cur = await activeRequest(db, ticketId);
  const token = cur ? unseal(cur.tokenEnc, SECRET) : null;
  return token ? linkFor(baseUrl, token) : null;
}

/** The general WhatsApp dialog sent the feedback message: same tracking as the Send button. */
export async function markWhatsAppOpened(db: Db, ticketId: number, mobile: string, userId: number) {
  const cur = await activeRequest(db, ticketId);
  if (!cur) return;
  const now = new Date();
  await db.update(feedbackRequests).set({ status: cur.status === 'Link Generated' ? 'WhatsApp Opened' : cur.status, whatsappOpenedAt: now, whatsappTo: mobile, updatedAt: now }).where(eq(feedbackRequests.id, cur.id));
  await event(db, cur.id, 'WhatsApp Opened', `To ${mobile} (delivery not confirmed: click-to-chat)`, userId);
}

/** The ready WhatsApp text for a work order's open link (Hello <name> …). */
export async function feedbackMessage(db: Db, ticketId: number, link: string, contact: string) {
  const [t] = await db.select({ ticketNo: tickets.ticketNo, customerId: tickets.customerId }).from(tickets).where(eq(tickets.id, ticketId)).limit(1);
  const [cust] = t ? await db.select({ name: customers.customerName }).from(customers).where(eq(customers.id, t.customerId)).limit(1) : [];
  return message({ contact, ticketNo: t?.ticketNo ?? '', customer: cust?.name ?? '', link, company: await companyName(db) });
}

export async function logCopied(db: Db, ticketId: number, ctx: FbCtx) {
  if (!mayDo(ctx.access, 'generate') && !mayDo(ctx.access, 'send')) guard(ctx.access, 'send');
  const t = await ticketFor(db, ticketId, ctx);
  const cur = await activeRequest(db, t.id);
  if (cur) await event(db, cur.id, 'Link Copied', '', ctx.userId);
  return { ok: true };
}

/** Staff entered the feedback by phone: the open link is closed with it (one answer per work order). */
export async function closeWithStaffFeedback(tx: Tx, ticketId: number, rating: number, comment: string, userId: number) {
  const cur = await activeRequest(tx, ticketId);
  if (!cur) return;
  await tx.update(feedbackRequests).set({ status: 'Received', submittedAt: new Date(), source: 'Staff', overallRating: rating, comment, updatedAt: new Date() }).where(eq(feedbackRequests.id, cur.id));
  await event(tx, cur.id, 'Received', 'Entered by staff (taken by phone)', userId);
}

/** Work order reopened: an unanswered link stays (same link, works again once resolved); answers stay as history. */
// (Nothing to do: the active request is reused; ensureRequest makes a new one only after an answer.)

// ---- Public side ---------------------------------------------------------------------------

async function byToken(db: DbOrTx, token: string, lock = false) {
  if (!tokenShapeOk(token)) throw notFound('Link');
  const q = db.select().from(feedbackRequests).where(eq(feedbackRequests.tokenHash, hashToken(token))).limit(1);
  const [r] = lock ? await q.for('update') : await q;
  if (!r) throw notFound('Link');
  return r;
}

/** What the customer's phone gets: only the details shown on the form. */
export async function publicForm(db: Db, token: string) {
  const r = await byToken(db, token);
  const [t] = await db.select({ ticketNo: tickets.ticketNo, status: tickets.status, deletedAt: tickets.deletedAt }).from(tickets).where(eq(tickets.id, r.ticketId)).limit(1);
  const [cust] = await db.select({ name: customers.customerName }).from(customers).where(eq(customers.id, r.customerId)).limit(1);
  const [eng] = r.engineerId ? await db.select({ name: engineers.engineerName }).from(engineers).where(eq(engineers.id, r.engineerId)).limit(1) : [];
  const settings = await feedbackSettings(db);
  let state: 'open' | 'done' | 'expired' | 'replaced' | 'not-ready' = 'open';
  if (r.submittedAt) state = 'done';
  else if (r.status === 'Revoked') state = 'replaced';
  else if (r.expiresAt && r.expiresAt.getTime() < Date.now()) state = 'expired';
  else if (!t || t.deletedAt || !DONE.includes(t.status)) state = 'not-ready';
  if (state === 'open' && !r.openedAt) {
    await db.update(feedbackRequests).set({ openedAt: new Date() }).where(eq(feedbackRequests.id, r.id));
    await event(db, r.id, 'Customer Opened', '', null);
  }
  return {
    state,
    company: await companyName(db),
    ticketNo: t?.ticketNo ?? '',
    customerName: cust?.name ?? '',
    contactName: r.contactName,
    engineerName: eng?.name ?? '',
    completedOn: r.completedAt,
    submittedAt: r.submittedAt,
    googleReviewUrl: settings.googleReviewUrl,
  };
}

const answerSchema = z.object({
  overallRating: z.union([z.number(), z.string()]).optional(),
  behaviour: z.string().optional().nullable(),
  resolution: z.string().optional(),
  comment: z.string().max(5000).default(''),
});

export async function publicSubmit(db: Db, token: string, raw: unknown) {
  const p = answerSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ form: 'Please check the form.' });
  const f: Record<string, string> = {};
  const rating = Number(p.data.overallRating);
  if (!Number.isInteger(rating) || rating < 1 || rating > 5) f.overallRating = 'Please choose 1 to 5 stars.';
  const behaviour = p.data.behaviour || null;
  if (behaviour && !(behaviour in BEHAVIOUR_SCORE)) f.behaviour = 'Choose Excellent, Good, Average or Poor.';
  const resolution = p.data.resolution ?? '';
  if (!(resolution in RESOLUTION_LABEL)) f.resolution = 'Please tell us whether your issue was resolved.';
  const comment = p.data.comment.trim().slice(0, 2000);
  if (Object.keys(f).length) throw invalid(f);

  const done = await db.transaction(async (tx) => {
    const r = await byToken(tx, token, true); // row lock: two taps on Submit cannot both save
    if (r.submittedAt) throw new HttpError(409, 'Thank you — your feedback for this work order was already received.');
    if (r.status === 'Revoked') throw new HttpError(410, 'This feedback link was replaced. Please use the latest link we sent you.');
    if (r.expiresAt && r.expiresAt.getTime() < Date.now()) throw new HttpError(410, 'This feedback link has expired. Please ask us for a new one.');
    const [t] = await tx.select().from(tickets).where(eq(tickets.id, r.ticketId)).limit(1).for('update');
    if (!t || t.deletedAt || !DONE.includes(t.status)) throw new HttpError(409, 'This work order is not finished yet. Please use the link once the work is done.');
    if (t.feedbackAt) throw new HttpError(409, 'Thank you — feedback for this work order was already received.');
    const now = new Date();
    await tx.update(feedbackRequests).set({ status: 'Received', submittedAt: now, source: 'Customer link', overallRating: rating, behaviour, resolution, comment, updatedAt: now }).where(eq(feedbackRequests.id, r.id));
    await event(tx, r.id, 'Received', `${rating}★ · resolved: ${resolution}${behaviour ? ` · engineer: ${behaviour}` : ''}`, null);
    // Same answer on the work order (closing rules, reports and dashboards use it)
    await tx.update(tickets).set({ feedbackRating: rating, feedbackExperience: null, feedbackComment: comment, feedbackAt: now, feedbackSource: 'Customer link', feedbackBy: r.contactName }).where(eq(tickets.id, t.id));
    await tx.delete(ticketEngineerRatings).where(eq(ticketEngineerRatings.ticketId, t.id));
    if (behaviour && r.engineerId) await tx.insert(ticketEngineerRatings).values({ ticketId: t.id, engineerId: r.engineerId, rating: BEHAVIOUR_SCORE[behaviour]! });
    await tx.insert(ticketActivities).values({
      ticketId: t.id,
      activityType: 'System',
      message: `Customer feedback ${r.feedbackNo} (from link${r.contactName ? `, ${r.contactName}` : ''}): ${rating}★ · Issue resolved: ${RESOLUTION_LABEL[resolution]}${behaviour ? ` · Engineer: ${behaviour}` : ''}${comment ? ` – ${comment}` : ''}`,
      isPublic: false,
      userId: null,
    });
    return { r, t };
  });

  const low = rating <= 2 || resolution === 'No';
  await notify(
    db,
    [done.t.agentId],
    {
      kind: 'ticket.feedback',
      title: `${low ? '⚠ ' : ''}Customer feedback: ${done.t.ticketNo}${resolution === 'No' ? ' – issue still pending' : ''}`,
      body: `${rating}★ · ${RESOLUTION_LABEL[resolution]}${behaviour ? ` · Engineer ${behaviour}` : ''}${comment ? ` – ${comment}` : ''}`,
      link: `/tickets/${done.t.id}`,
      refModule: 'Ticket',
      refId: done.t.id,
    },
    null,
  );
  const settings = await feedbackSettings(db);
  return { ok: true, ticketNo: done.t.ticketNo, googleReviewUrl: settings.googleReviewUrl };
}
