/**
 * Assign Engineer: the step after a ticket is logged.
 *
 * One screen to send a ticket to one or more engineers ("+ Assign"): it plans the site visit
 * (a service call) if the ticket has no open one, then gives it the date, time and team.
 * The first engineer leads; the others help. Every engineer on the team gets the job on
 * their phone, and any one of them can complete it with the work done.
 */
import { recommend } from './recommend.service.js';
import { and, desc, eq, inArray, isNull, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { callEngineers, customers, engineers, serviceCalls, sites, ticketCategories, tickets, zones } from '../db/schema.js';
import { level, type Access } from '../auth/permissions.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { isOption } from '../options/options.service.js';
import { addCallNote, createCall, scheduleCall, type CallCtx } from './calls.service.js';

const CLOSED_TICKET = ['Resolved', 'Closed', 'Cancelled'];
const DONE_CALL = ['Completed', 'Cancelled'];

function mayAssign(access: Access | undefined) {
  if (!access) return true;
  return level(access, 'Service Call', 'assign') === 'all' && !!level(access, 'Service Call', 'create');
}
const refuse = (access: Access | undefined) =>
  new HttpError(403, `Not permitted: Assign engineers. Your roles: ${access?.roles.join(', ') || 'no role'}. Ask an Admin to allow Service Call → Create and Assign in Role Permissions.`);

async function loadTicket(db: Db, ticketId: number, access?: Access) {
  if (access && !level(access, 'Ticket', 'read')) throw notFound('Ticket');
  const [t] = await db.select().from(tickets).where(and(eq(tickets.id, ticketId), isNull(tickets.deletedAt))).limit(1);
  if (!t) throw notFound('Ticket');
  return t;
}

/** The ticket's open visit (latest), if any. */
async function openCallOf(db: Db, ticketId: number) {
  const [c] = await db
    .select()
    .from(serviceCalls)
    .where(and(eq(serviceCalls.ticketId, ticketId), isNull(serviceCalls.deletedAt), notInArray(serviceCalls.status, DONE_CALL as never)))
    .orderBy(desc(serviceCalls.createdAt))
    .limit(1);
  return c ?? null;
}

/** What the Assign Engineer screen shows: the ticket, its open visit and ranked engineers for the date. */
export async function assignView(db: Db, ticketId: number, date: string, ctx: CallCtx, slot: { slotStart?: string | null; slotEnd?: string | null } = {}) {
  if (!mayAssign(ctx.access)) throw refuse(ctx.access);
  const t = await loadTicket(db, ticketId, ctx.access);
  const [site] = await db
    .select({ siteId: sites.id, customerId: sites.customerId, siteName: sites.siteName, city: sites.city, address: sites.address, zoneName: zones.name, latitude: sites.latitude, longitude: sites.longitude, geofenceM: sites.geofenceM, erpnextAddressId: sites.erpnextAddressId })
    .from(sites)
    .leftJoin(zones, eq(zones.id, sites.zoneId))
    .where(eq(sites.id, t.siteId))
    .limit(1);
  const [customer] = await db.select({ name: customers.customerName }).from(customers).where(eq(customers.id, t.customerId)).limit(1);
  const [cat] = await db.select({ name: ticketCategories.categoryName }).from(ticketCategories).where(eq(ticketCategories.id, t.categoryId)).limit(1);
  const [sub] = t.subcategoryId ? await db.select({ name: ticketCategories.categoryName }).from(ticketCategories).where(eq(ticketCategories.id, t.subcategoryId)).limit(1) : [];
  const call = await openCallOf(db, ticketId);
  const team = call
    ? await db
        .select({ id: engineers.id, name: engineers.engineerName, isLead: callEngineers.isLead })
        .from(callEngineers)
        .innerJoin(engineers, eq(engineers.id, callEngineers.engineerId))
        .where(eq(callEngineers.callId, call.id))
        .orderBy(desc(callEngineers.isLead))
    : [];
  const day = /^\d{4}-\d{2}-\d{2}$/.test(date) ? date : call?.scheduledDate ?? ctx.today;
  return {
    ticket: {
      id: t.id,
      ticketNo: t.ticketNo,
      subject: t.subject,
      description: t.description,
      priority: t.priority,
      status: t.status,
      coverage: t.coverage,
      customerName: customer?.name ?? '',
      siteName: site?.siteName ?? '',
      city: site?.city ?? '',
      address: site?.address ?? '',
      zoneName: site?.zoneName ?? '',
      siteId: site?.siteId ?? null,
      siteCustomerId: site?.customerId ?? null,
      hasLocation: site?.latitude != null,
      geofenceM: site?.geofenceM ?? 200,
      fromErpnext: !!site?.erpnextAddressId,
      category: [cat?.name, sub?.name].filter(Boolean).join(' › '),
    },
    closed: CLOSED_TICKET.includes(t.status),
    call: call ? { id: call.id, callNo: call.callNo, status: call.status, callType: call.callType, scheduledDate: call.scheduledDate, slotStart: call.slotStart, slotEnd: call.slotEnd, engineers: team } : null,
    date: day,
    ...(await (async () => {
      const r = await recommend(db, { siteId: t.siteId, categoryId: t.categoryId, subcategoryId: t.subcategoryId, date: day, exceptCallId: call?.id, today: ctx.today, slotStart: slot.slotStart, slotEnd: slot.slotEnd });
      return { engineers: r.engineers, recommendation: { enabled: r.enabled, required: r.required, settings: { minScore: r.settings.minScore, allowOverride: r.settings.allowOverride, requireReason: r.settings.requireReason, allowCategoryOnly: r.settings.allowCategoryOnly } } };
    })()),
  };
}

const assignSchema = z.object({
  engineerIds: z.array(z.union([z.number(), z.string()])).max(11).default([]),
  leadEngineerId: z.union([z.number(), z.string()]).nullable().optional(),
  scheduledDate: z.string().default(''),
  slotStart: z.string().nullable().optional(),
  slotEnd: z.string().nullable().optional(),
  callType: z.string().default('Complaint'),
  note: z.string().max(5000).default(''),
  overbookReason: z.string().default(''),
  skillOverrideReason: z.string().default(''),
  confirmWarnings: z.boolean().default(false),
  requestedBy: z.string().default(''),
  reason: z.string().default(''),
});

/** Send the ticket to the chosen engineers. Errors from scheduling (busy day, holiday, overbook) come back as they are. */
export async function assignEngineers(db: Db, ticketId: number, raw: unknown, ctx: CallCtx) {
  if (!mayAssign(ctx.access)) throw refuse(ctx.access);
  const t = await loadTicket(db, ticketId, ctx.access);
  if (CLOSED_TICKET.includes(t.status)) throw new HttpError(409, `${t.ticketNo} is ${t.status}. Reopen it to assign engineers.`);
  const p = assignSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ form: 'The form data is not valid.' });
  const i = p.data;
  const ids = [...new Set(i.engineerIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  const f: Record<string, string> = {};
  if (!ids.length) f.engineerIds = 'Assign at least one engineer.';
  const leadId = Number(i.leadEngineerId ?? ids[0]);
  if (ids.length && !ids.includes(leadId)) f.leadEngineerId = 'The lead must be one of the assigned engineers.';
  if (ids.length) {
    const found = await db.select({ id: engineers.id }).from(engineers).where(and(inArray(engineers.id, ids), isNull(engineers.deletedAt)));
    if (found.length !== ids.length) f.engineerIds = 'Choose engineers from the list.';
  }
  if (!i.scheduledDate) f.scheduledDate = 'Choose the visit date.';

  let call = await openCallOf(db, ticketId);
  if (!call && !(await isOption(db, 'callTypes', i.callType))) f.callType = 'Choose the visit type.';
  if (Object.keys(f).length) throw invalid(f);

  const created = !call;
  if (!call) call = await createCall(db, { ticketId, callType: i.callType }, ctx);
  try {
    await scheduleCall(
      db,
      call.id,
      {
        scheduledDate: i.scheduledDate,
        slotStart: i.slotStart || null,
        slotEnd: i.slotEnd || null,
        leadEngineerId: leadId,
        helperIds: ids.filter((x) => x !== leadId),
        overbookReason: i.overbookReason,
        skillOverrideReason: i.skillOverrideReason,
        confirmWarnings: i.confirmWarnings,
        requestedBy: i.requestedBy,
        reason: i.reason,
      },
      ctx,
    );
  } catch (err) {
    // The visit stays (Pending Assignment) so a retry assigns it; tell the screen which call it is
    if (err instanceof HttpError) throw new HttpError(err.status, err.message, err.fields, { ...(err.data ?? {}), callId: call.id, callNo: call.callNo, created });
    throw err;
  }
  if (i.note.trim()) await addCallNote(db, call.id, { message: i.note.trim() }, ctx);
  const [row] = await db.select().from(serviceCalls).where(eq(serviceCalls.id, call.id)).limit(1);
  return { call: row!, created };
}
