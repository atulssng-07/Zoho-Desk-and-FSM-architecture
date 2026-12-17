/**
 * Customer feedback and WhatsApp messages for a ticket.
 *
 * Feedback (one per ticket, once Resolved or Closed):
 *  - service quality 1-5 (tickets.feedback_rating), overall experience 1-5, a comment,
 *    and 1-5 for each engineer who worked on the ticket's visits
 *  - by the customer from a link (no login; once only) or entered by staff
 *  - closing a ticket still needs feedback first
 *
 * WhatsApp: the app opens WhatsApp (wa.me) with a ready message — ticket logged, status
 * update, or the feedback link — to the number used on the ticket or any other number.
 * Each one sent is written on the ticket's timeline.
 */
import { and, asc, eq, inArray, isNull, ne } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { callEngineers, communications, contacts, customers, engineers, serviceCalls, sites, ticketActivities, ticketEngineerRatings, tickets } from '../db/schema.js';
import { canOnTicket, canWorkOnTicket, type Access } from '../auth/permissions.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { isValidMobile, normalizePhone } from '../lib/phone.js';
import { notify } from '../notifications/notifications.service.js';
import { randomBytes } from 'node:crypto';

const newToken = () => randomBytes(24).toString('base64url');

type Viewer = { userId: number; access: Access };
const notPermitted = (action: string, access: Access) =>
  new HttpError(403, `Not permitted: ${action} on this Ticket. Your roles: ${access.roles.join(', ') || 'no role'}. Ask an Admin to change it in Role Permissions.`);
const FEEDBACK_OPEN = ['Resolved', 'Closed'];
const LABELS = ['Very poor', 'Poor', 'OK', 'Good', 'Excellent'];

async function loadTicket(db: Db, id: number) {
  const [t] = await db.select().from(tickets).where(and(eq(tickets.id, id), isNull(tickets.deletedAt))).limit(1);
  if (!t) throw notFound('Ticket');
  return t;
}

/** Engineers who worked on the ticket's visits (cancelled visits left out). */
export async function ticketEngineers(db: Db, ticketId: number) {
  return db
    .selectDistinct({ id: engineers.id, name: engineers.engineerName, designation: engineers.designation })
    .from(callEngineers)
    .innerJoin(serviceCalls, eq(serviceCalls.id, callEngineers.callId))
    .innerJoin(engineers, eq(engineers.id, callEngineers.engineerId))
    .where(and(eq(serviceCalls.ticketId, ticketId), ne(serviceCalls.status, 'Cancelled'), isNull(serviceCalls.deletedAt)))
    .orderBy(asc(engineers.engineerName));
}

/** Engineer ratings already given on a ticket. */
export async function engineerRatings(db: Db, ticketId: number) {
  return db
    .select({ engineerId: ticketEngineerRatings.engineerId, name: engineers.engineerName, rating: ticketEngineerRatings.rating })
    .from(ticketEngineerRatings)
    .innerJoin(engineers, eq(engineers.id, ticketEngineerRatings.engineerId))
    .where(eq(ticketEngineerRatings.ticketId, ticketId))
    .orderBy(asc(engineers.engineerName));
}

async function ensureFeedbackToken(db: Db, ticketId: number) {
  const t = await loadTicket(db, ticketId);
  if (t.feedbackToken) return t.feedbackToken;
  await db.update(tickets).set({ feedbackToken: newToken() }).where(and(eq(tickets.id, ticketId), isNull(tickets.feedbackToken)));
  return (await loadTicket(db, ticketId)).feedbackToken!;
}

// ---- Saving feedback (staff or customer) ------------------------------------------------

const rating = z.union([z.number(), z.string()]).nullable().optional();
const feedbackSchema = z.object({
  rating, // service quality (old name kept for the staff form)
  serviceRating: rating,
  experienceRating: rating,
  comment: z.string().default(''),
  name: z.string().default(''),
  engineers: z.array(z.object({ engineerId: z.union([z.number(), z.string()]), rating })).max(20).default([]),
});

const oneToFive = (v: unknown) => {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isInteger(n) && n >= 1 && n <= 5 ? n : NaN;
};

async function saveFeedback(db: Db, ticketId: number, raw: unknown, source: 'Staff' | 'Customer link', userId: number | null, staffName = '') {
  const parsed = feedbackSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const i = parsed.data;
  const f: Record<string, string> = {};
  const service = oneToFive(i.serviceRating ?? i.rating);
  const experience = oneToFive(i.experienceRating);
  if (service === null || Number.isNaN(service)) f.serviceRating = 'Choose a rating from 1 to 5.';
  if (Number.isNaN(experience)) f.experienceRating = 'Choose a rating from 1 to 5.';
  if (source === 'Customer link' && experience === null) f.experienceRating = 'Choose a rating from 1 to 5.';
  const comment = i.comment.trim().slice(0, 2000);
  const name = i.name.trim().replace(/\s+/g, ' ').slice(0, 140);
  if (/[<>]/.test(name)) f.name = 'Do not use < or >.';

  const team = await ticketEngineers(db, ticketId);
  const byEngineer: { engineerId: number; rating: number; name: string }[] = [];
  for (const e of i.engineers) {
    const eng = team.find((x) => x.id === Number(e.engineerId));
    const r = oneToFive(e.rating);
    if (!eng || r === null) continue; // not on this ticket, or left blank
    if (Number.isNaN(r)) f[`engineer.${eng.id}`] = 'Choose a rating from 1 to 5.';
    else byEngineer.push({ engineerId: eng.id, rating: r, name: eng.name });
  }
  if (Object.keys(f).length) throw invalid(f);

  const now = new Date();
  return db.transaction(async (tx) => {
    const [row] = await tx
      .update(tickets)
      .set({
        feedbackRating: service!,
        feedbackExperience: experience,
        feedbackComment: comment,
        feedbackAt: now,
        feedbackSource: source,
        feedbackBy: source === 'Staff' ? staffName : name,
        ...(userId ? { updatedBy: userId, updatedAt: now } : {}),
      })
      .where(eq(tickets.id, ticketId))
      .returning();
    await tx.delete(ticketEngineerRatings).where(eq(ticketEngineerRatings.ticketId, ticketId));
    if (byEngineer.length) await tx.insert(ticketEngineerRatings).values(byEngineer.map((e) => ({ ticketId, engineerId: e.engineerId, rating: e.rating })));
    const parts = [
      `Service ${service}/5`,
      experience ? `Experience ${experience}/5` : '',
      ...byEngineer.map((e) => `${e.name} ${e.rating}/5`),
    ].filter(Boolean);
    const who = source === 'Customer link' ? `Customer feedback (from link${name ? `, ${name}` : ''})` : 'Feedback';
    await tx.insert(ticketActivities).values({ ticketId, activityType: 'System', message: `${who}: ${parts.join(' · ')}${comment ? ` – ${comment}` : ''}`, isPublic: false, userId });
    return row!;
  });
}

/** Staff enter feedback the customer gave by phone (ticket Resolved). */
export async function recordFeedback(db: Db, ticketId: number, raw: unknown, ctx: { userId: number; access?: Access; userName?: string }) {
  const t = await loadTicket(db, ticketId);
  if (ctx.access && !canOnTicket(ctx.access, ctx.userId, t, 'read')) throw notFound('Ticket');
  if (ctx.access && !canOnTicket(ctx.access, ctx.userId, t, 'write')) throw notPermitted('Write', ctx.access);
  if (t.status !== 'Resolved') throw new HttpError(409, 'Feedback is taken once the work order is Resolved.');
  try {
    return await saveFeedback(db, ticketId, raw, 'Staff', ctx.userId, ctx.userName ?? '');
  } catch (err) {
    // The staff form's single rating field is called "rating"
    if (err instanceof HttpError && err.fields?.serviceRating) throw invalid({ ...err.fields, rating: err.fields.serviceRating });
    throw err;
  }
}

// ---- Customer link ---------------------------------------------------------------------

const tokenOk = (token: string) => /^[A-Za-z0-9_-]{20,64}$/.test(token);

async function ticketByToken(db: Db, token: string) {
  if (!tokenOk(token)) throw notFound('Link');
  const [t] = await db.select().from(tickets).where(and(eq(tickets.feedbackToken, token), isNull(tickets.deletedAt))).limit(1);
  if (!t) throw notFound('Link');
  return t;
}

/** What the customer sees when they open the feedback link. */
export async function publicFeedback(db: Db, token: string) {
  const t = await ticketByToken(db, token);
  const [site] = await db.select({ siteName: sites.siteName, city: sites.city }).from(sites).where(eq(sites.id, t.siteId)).limit(1);
  const [customer] = await db.select({ name: customers.customerName }).from(customers).where(eq(customers.id, t.customerId)).limit(1);
  const status = t.feedbackAt ? 'done' : FEEDBACK_OPEN.includes(t.status) ? 'open' : 'not-ready';
  return {
    status,
    ticketNo: t.ticketNo,
    subject: t.subject,
    customerName: customer?.name ?? '',
    siteName: site?.siteName ?? '',
    city: site?.city ?? '',
    resolvedAt: t.resolvedAt,
    engineers: status === 'open' ? (await ticketEngineers(db, t.id)).map((e) => ({ id: e.id, name: e.name, designation: e.designation })) : [],
    labels: LABELS,
  };
}

/** Customer sends the form (once). The ticket's agent is told. */
export async function submitPublicFeedback(db: Db, token: string, raw: unknown) {
  const t = await ticketByToken(db, token);
  if (t.feedbackAt) throw new HttpError(409, 'Thank you — feedback for this work order was already received.');
  if (!FEEDBACK_OPEN.includes(t.status)) throw new HttpError(409, 'This work order is not finished yet. Please use the link once the work is done.');
  const row = await saveFeedback(db, t.id, raw, 'Customer link', null);
  const low = (row.feedbackRating ?? 5) <= 2 || (row.feedbackExperience ?? 5) <= 2;
  await notify(
    db,
    [t.agentId],
    {
      kind: 'ticket.feedback',
      title: `${low ? '⚠ Low feedback' : 'Customer feedback'}: ${t.ticketNo}`,
      body: `Service ${row.feedbackRating}/5${row.feedbackExperience ? ` · Experience ${row.feedbackExperience}/5` : ''}${row.feedbackComment ? ` – ${row.feedbackComment}` : ''}`,
      link: `/tickets/${t.id}`,
      refModule: 'Ticket',
      refId: t.id,
    },
    null,
  );
  return { ok: true };
}

// ---- WhatsApp -------------------------------------------------------------------------

export type WaKind = 'created' | 'update' | 'feedback';

/** Numbers to choose from and the ready messages for a ticket. */
export async function whatsappInfo(db: Db, ticketId: number, baseUrl: string, viewer?: Viewer) {
  const t = await loadTicket(db, ticketId);
  if (viewer && !canOnTicket(viewer.access, viewer.userId, t, 'read')) throw notFound('Ticket');
  const [site] = await db.select({ siteName: sites.siteName, city: sites.city }).from(sites).where(eq(sites.id, t.siteId)).limit(1);
  const [contact] = await db.select({ name: contacts.contactName, mobile: contacts.mobile }).from(contacts).where(eq(contacts.id, t.contactId)).limit(1);
  const others = await db
    .select({ name: contacts.contactName, mobile: contacts.mobile, designation: contacts.designation })
    .from(contacts)
    .where(and(eq(contacts.customerId, t.customerId), isNull(contacts.deletedAt), ne(contacts.id, t.contactId)))
    .orderBy(asc(contacts.contactName))
    .limit(15);

  // The number used on the ticket first (caller, then contact), then other contacts
  const numbers: { label: string; name: string; mobile: string }[] = [];
  const add = (label: string, name: string, mobile: string | null | undefined) => {
    const m = normalizePhone(mobile);
    if (isValidMobile(m) && !numbers.some((n) => n.mobile === m)) numbers.push({ label, name, mobile: m });
  };
  add('Caller on this work order', t.callerName || contact?.name || '', t.callerMobile);
  add('Contact on this work order', contact?.name ?? '', contact?.mobile);
  for (const o of others) add(o.designation ? `Contact · ${o.designation}` : 'Contact', o.name, o.mobile);

  // Next planned visit, for the update message
  const [visit] = await db
    .select({ callNo: serviceCalls.callNo, date: serviceCalls.scheduledDate, slotStart: serviceCalls.slotStart, status: serviceCalls.status })
    .from(serviceCalls)
    .where(and(eq(serviceCalls.ticketId, t.id), isNull(serviceCalls.deletedAt), inArray(serviceCalls.status, ['Scheduled', 'In Progress'])))
    .orderBy(asc(serviceCalls.scheduledDate))
    .limit(1);

  const greet = (name: string) => `Namaste${name ? ` ${name.split(' ')[0]}` : ''},`;
  const where = site ? ` at ${site.siteName}${site.city ? `, ${site.city}` : ''}` : '';
  const feedbackReady = FEEDBACK_OPEN.includes(t.status);
  const feedbackUrl = feedbackReady && !t.feedbackAt ? `${baseUrl}/f/${await ensureFeedbackToken(db, t.id)}` : null;
  const when = (d: string | null, s: string | null) => (d ? `${new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' })}${s ? ` at ${s.slice(0, 5)}` : ''}` : '');

  const templates: { kind: WaKind; label: string; text: (name: string) => string }[] = [
    {
      kind: 'created',
      label: 'Work Order logged',
      text: (n) =>
        `${greet(n)} your service request has been registered with Dreamzcraft.\n\nWork Order No: *${t.ticketNo}*\nIssue: ${t.subject}${where ? `\nSite: ${where.slice(4)}` : ''}\nPriority: ${t.priority}${visit?.date ? `\nEngineer visit: ${when(visit.date, visit.slotStart)}` : ''}\n\nOur team will contact you shortly. Please quote the work order number for any follow-up.\n– Team Dreamzcraft`,
    },
    {
      kind: 'update',
      label: 'Status update',
      text: (n) =>
        `${greet(n)} update on your ticket *${t.ticketNo}* (${t.subject}): status is now *${t.status}*.${visit?.date ? `\nEngineer visit (${visit.callNo}) planned for ${when(visit.date, visit.slotStart)}.` : ''}\n– Team Dreamzcraft`,
    },
  ];
  if (feedbackUrl)
    templates.push({
      kind: 'feedback',
      label: 'Feedback link',
      text: (n) =>
        `${greet(n)} your work order *${t.ticketNo}* (${t.subject}) has been resolved.\n\nPlease rate our service and engineer — it takes 30 seconds:\n${feedbackUrl}\n\nThank you for choosing Dreamzcraft.`,
    });

  const defaultKind: WaKind = feedbackUrl ? 'feedback' : t.status === 'New' ? 'created' : 'update';
  return {
    ticketNo: t.ticketNo,
    status: t.status,
    numbers,
    templates: templates.map((x) => ({ kind: x.kind, label: x.label, message: x.text('{name}') })),
    defaultKind,
    feedbackUrl,
    feedbackDone: !!t.feedbackAt,
  };
}

/** Write on the timeline that a WhatsApp was sent. */
export async function logWhatsApp(db: Db, ticketId: number, raw: unknown, viewer: Viewer) {
  const t = await loadTicket(db, ticketId);
  if (!canOnTicket(viewer.access, viewer.userId, t, 'read')) throw notFound('Ticket');
  if (!canWorkOnTicket(viewer.access, viewer.userId, t)) throw notPermitted('Write', viewer.access);
  if (!viewer.access.isAdmin && !viewer.access.perms.Communication?.whatsapp) throw notPermitted('WhatsApp (Communication)', viewer.access);
  const p = z.object({ kind: z.enum(['created', 'update', 'feedback', 'custom']).default('custom'), mobile: z.string().default(''), name: z.string().default('') }).safeParse(raw ?? {});
  if (!p.success) throw invalid({ form: 'The form data is not valid.' });
  const mobile = normalizePhone(p.data.mobile);
  if (!isValidMobile(mobile)) throw invalid({ mobile: 'Enter a 10-digit mobile number.' });
  const what = { created: 'work order logged', update: 'status update', feedback: 'feedback link', custom: 'message' }[p.data.kind];
  const name = p.data.name.trim().slice(0, 140);
  await db.insert(ticketActivities).values({ ticketId, activityType: 'WhatsApp', message: `WhatsApp (${what}) sent to ${name ? `${name} ` : ''}${mobile}`, isPublic: false, userId: viewer.userId });
  // Also in the customer's communication history
  await db.insert(communications).values({ channel: 'WhatsApp', customerId: t.customerId, ticketId, toAddress: mobile, body: `${t.ticketNo}: ${what}${name ? ` to ${name}` : ''}`, userId: viewer.userId });
  return { ok: true };
}
