/**
 * Service Report: the engineer's completion record for one visit (Zoho FSM-style).
 *
 * Flow: draft (engineer, on the job) → photos, materials, feedback, signatures → Final Submit
 * (server checklist; the visit is completed with the approved charge) → PDF → coordinator
 * verifies (optionally resolves the work order) or rejects with remarks → engineer revises
 * (tracked revision) → resubmits. One report per visit; repeat visits get their own report.
 * A work order with completed visits closes only with verified reports or a recorded exception.
 * Customer / site masters are never changed from here; charges are never changed by the engineer.
 */
import { randomUUID } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { and, asc, count, desc, eq, gte, ilike, inArray, isNull, lte, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Access } from '../auth/permissions.js';
import { level } from '../auth/permissions.js';
import type { Db } from '../db/client.js';
import {
  amcContracts,
  appSettings,
  assets,
  attachments,
  callEngineers,
  contacts,
  customers,
  docCounters,
  EQUIPMENT_STATUSES,
  engineers,
  serviceCalls,
  serviceReportApprovals,
  serviceReportMaterials,
  serviceReportPhotos,
  serviceReportRevisions,
  serviceReports,
  serviceReportSignatures,
  sites,
  SR_PHOTO_CATEGORIES,
  ticketActivities,
  ticketAssets,
  ticketCategories,
  tickets,
  users,
  zones,
} from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { changeCallStatus, engineerUserIds, log as callLog } from '../calls/calls.service.js';
import { notify } from '../notifications/notifications.service.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
export type SrCtx = { userId: number; access: Access; timezone: string; today: string; uploadDir: string; userAgent?: string };
type Report = typeof serviceReports.$inferSelect;
type Call = typeof serviceCalls.$inferSelect;

const DONE_STATUSES = ['Fully Operational', 'Partially Operational', 'Temporarily Restored'];
const FURTHER_VISIT = ['Not Resolved', 'Further Visit Required'];
const OPEN_CALL = ['In Progress', 'Awaiting Material', 'Awaiting Approval'];
const MAX_PHOTOS = 40;
const MAX_PHOTO_BYTES = 6 * 1024 * 1024;

// ---- Access --------------------------------------------------------------------------------

async function onTeam(db: Db | Tx, userId: number, callId: number) {
  return (await engineerUserIds(db, callId)).includes(userId);
}
async function engineerOfUser(db: Db | Tx, userId: number) {
  const [e] = await db.select({ id: engineers.id }).from(engineers).where(and(eq(engineers.userId, userId), isNull(engineers.deletedAt))).limit(1);
  return e?.id ?? null;
}
/** May the user do this on reports of this visit? Own = an engineer on the visit, or who started the report. */
async function allowed(db: Db | Tx, ctx: Pick<SrCtx, 'userId' | 'access'>, action: 'read' | 'write' | 'submit' | 'approve', callId: number, createdBy?: number | null) {
  if (ctx.access.isAdmin) return true;
  const l = level(ctx.access, 'Service Report', action);
  if (l === 'all') return true;
  if (l !== 'own') return false;
  return createdBy === ctx.userId || (await onTeam(db, ctx.userId, callId));
}
async function must(db: Db | Tx, ctx: Pick<SrCtx, 'userId' | 'access'>, action: 'read' | 'write' | 'submit' | 'approve', callId: number, createdBy?: number | null) {
  if (!(await allowed(db, ctx, 'read', callId, createdBy))) throw notFound('Service report');
  if (action !== 'read' && !(await allowed(db, ctx, action, callId, createdBy))) {
    throw new HttpError(403, `Not permitted: ${{ write: 'Write', submit: 'Submit', approve: 'Approve' }[action]} on this Service Report. Ask an Admin to change it in Role Permissions.`);
  }
}

async function getCall(db: Db | Tx, callId: number) {
  const [c] = await db.select().from(serviceCalls).where(and(eq(serviceCalls.id, callId), isNull(serviceCalls.deletedAt))).limit(1);
  if (!c) throw notFound('Service call');
  return c;
}
async function getReport(db: Db | Tx, id: number) {
  const [r] = await db.select().from(serviceReports).where(and(eq(serviceReports.id, id), isNull(serviceReports.deletedAt))).limit(1);
  if (!r) throw notFound('Service report');
  return r;
}
async function setting(db: Db | Tx, key: string, dflt: string) {
  const [s] = await db.select().from(appSettings).where(eq(appSettings.key, key)).limit(1);
  return s?.value ?? dflt;
}

/** The three photo categories engineers use now (old reports may also hold During / Additional). */
export const UPLOAD_CATEGORIES = ['Before', 'After', 'Equipment'] as const;
const PHOTO_LABEL: Record<string, string> = { Before: 'Before Service', After: 'After Service', Equipment: 'Equipment / Installation', During: 'During service', Additional: 'Additional evidence' };
const PHOTO_KEYS = { before: 'sr_photo_req_before', afterWhenDone: 'sr_photos_resolved', afterWhenChargeable: 'sr_photos_chargeable', equipment: 'sr_photo_req_equipment' } as const;
type PhotoRules = Record<keyof typeof PHOTO_KEYS, boolean>;

export async function photoRules(db: Db | Tx): Promise<PhotoRules> {
  const rows = await db.select().from(appSettings).where(inArray(appSettings.key, Object.values(PHOTO_KEYS)));
  const v = (k: keyof typeof PHOTO_KEYS, d: boolean) => {
    const row = rows.find((x) => x.key === PHOTO_KEYS[k]);
    return row ? row.value === 'true' : d;
  };
  return { before: v('before', false), afterWhenDone: v('afterWhenDone', true), afterWhenChargeable: v('afterWhenChargeable', true), equipment: v('equipment', false) };
}

export async function savePhotoRules(db: Db, raw: unknown, ctx: { access: { isAdmin: boolean } }) {
  if (!ctx.access.isAdmin) throw new HttpError(403, 'Only an Admin can change these settings.');
  const p = z.object({ before: z.boolean(), afterWhenDone: z.boolean(), afterWhenChargeable: z.boolean(), equipment: z.boolean() }).safeParse(raw ?? {});
  if (!p.success) throw invalid({ rules: 'Tick or untick each rule.' });
  for (const [k, key] of Object.entries(PHOTO_KEYS)) {
    const value = String(p.data[k as keyof PhotoRules]);
    await db.insert(appSettings).values({ key, value }).onConflictDoUpdate({ target: appSettings.key, set: { value } });
  }
  return photoRules(db);
}

// ---- Context (read-only work order facts) -----------------------------------------------------

/** Everything the engineer must not type again: work order, customer, site, assets, team, times, charges. */
export async function reportContext(db: Db | Tx, c: Call) {
  const one = async <T>(q: Promise<T[]>) => (await q)[0] ?? null;
  const [customer, site, contact, category, ticket] = await Promise.all([
    one(db.select({ id: customers.id, name: customers.customerName, code: customers.erpnextId, gstin: customers.gstin, address: customers.billingAddress }).from(customers).where(eq(customers.id, c.customerId))),
    one(
      db
        .select({ id: sites.id, code: sites.siteCode, name: sites.siteName, address: sites.address, city: sites.city, state: sites.state, pincode: sites.pincode, zone: zones.name })
        .from(sites)
        .innerJoin(zones, eq(zones.id, sites.zoneId))
        .where(eq(sites.id, c.siteId)),
    ),
    c.contactId ? one(db.select({ name: contacts.contactName, mobile: contacts.mobile, email: contacts.email, designation: contacts.designation }).from(contacts).where(eq(contacts.id, c.contactId))) : null,
    one(db.select({ name: ticketCategories.categoryName }).from(ticketCategories).where(eq(ticketCategories.id, c.categoryId))),
    c.ticketId
      ? one(
          db
            .select({ id: tickets.id, no: tickets.ticketNo, subject: tickets.subject, description: tickets.description, createdAt: tickets.createdAt, status: tickets.status, amcId: tickets.amcId, subcategoryId: tickets.subcategoryId, callerName: tickets.callerName, callerMobile: tickets.callerMobile, projectId: tickets.projectId, projectName: sql<string | null>`(select ep.project_name from erp_projects ep where ep.name = ${tickets.projectId})`, projectKey: sql<number | null>`(select ep.id from erp_projects ep where ep.name = ${tickets.projectId})` })
            .from(tickets)
            .where(eq(tickets.id, c.ticketId)),
        )
      : null,
  ]);
  const sub = ticket?.subcategoryId ? await one(db.select({ name: ticketCategories.categoryName }).from(ticketCategories).where(eq(ticketCategories.id, ticket.subcategoryId))) : null;
  const amc = ticket?.amcId ? await one(db.select({ no: amcContracts.contractNo, endDate: amcContracts.endDate }).from(amcContracts).where(eq(amcContracts.id, ticket.amcId))) : null;
  const assetRows = ticket
    ? await db
        .select({ code: assets.assetCode, category: assets.category, brand: assets.brand, model: assets.modelNo, serial: assets.serialNo, location: assets.locationDetail, warrantyEnd: assets.warrantyEnd })
        .from(ticketAssets)
        .innerJoin(assets, eq(assets.id, ticketAssets.assetId))
        .where(eq(ticketAssets.ticketId, ticket.id))
    : [];
  const team = await db
    .select({ id: engineers.id, name: engineers.engineerName, isLead: callEngineers.isLead, onTheWayAt: callEngineers.onTheWayAt, reachedAt: callEngineers.reachedAt })
    .from(callEngineers)
    .innerJoin(engineers, eq(engineers.id, callEngineers.engineerId))
    .where(eq(callEngineers.callId, c.id))
    .orderBy(desc(callEngineers.isLead), asc(engineers.engineerName));
  const reached = team.map((t) => t.reachedAt).filter((x): x is Date => !!x).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  const onWay = team.map((t) => t.onTheWayAt).filter((x): x is Date => !!x).sort((a, b) => a.getTime() - b.getTime())[0] ?? null;
  return {
    call: { id: c.id, no: c.callNo, type: c.callType, subject: c.subject, description: c.description, priority: c.priority, coverage: c.coverage, status: c.status, scheduledDate: c.scheduledDate, slotStart: c.slotStart, slotEnd: c.slotEnd, startedAt: c.startedAt, completedAt: c.completedAt },
    workOrder: ticket ? { id: ticket.id, no: ticket.no, subject: ticket.subject, description: ticket.description, createdAt: ticket.createdAt, status: ticket.status, projectId: ticket.projectId, projectName: ticket.projectName, projectKey: ticket.projectKey === null ? null : Number(ticket.projectKey) } : null,
    customer,
    site,
    contact: contact ?? (ticket?.callerName ? { name: ticket.callerName, mobile: ticket.callerMobile, email: null, designation: '' } : null),
    category: category?.name ?? '',
    subcategory: sub?.name ?? '',
    amc,
    assets: assetRows,
    team,
    times: { onTheWayAt: onWay, reachedAt: reached, startedAt: c.startedAt },
    charges: {
      coverage: c.coverage,
      chargeType: c.chargeType,
      estimated: c.estimatedTotal,
      approved: c.approvedAmount,
      approvalStatus: c.approvalStatus,
      actual: c.actualCharge,
      taxRate: c.taxRate,
      invoiceStatus: c.invoiceStatus,
      paymentStatus: c.paymentStatus,
      kind: c.coverage === 'AMC' ? 'Free AMC service' : c.coverage === 'Warranty' ? 'Free warranty service' : c.chargeType === 'Quotation' ? 'Quotation-based service' : 'Chargeable service',
    },
  };
}

// ---- Checklist (same rules in the app and on submit) -----------------------------------------

type Photo = typeof serviceReportPhotos.$inferSelect;
type Sig = typeof serviceReportSignatures.$inferSelect;
type Mat = typeof serviceReportMaterials.$inferSelect;
export type CheckItem = { key: string; label: string; ok: boolean; note: string; exception?: boolean };

export async function checklist(db: Db | Tx, r: Report, c: Call, photos: Photo[], sigs: Sig[], mats: Mat[]): Promise<CheckItem[]> {
  const items: CheckItem[] = [];
  const add = (key: string, label: string, ok: boolean, note: string, exception = false) => items.push({ key, label, ok, note, exception });
  add('customer', 'Customer details', true, 'From the work order');
  add('workorder', 'Work order details', true, c.callNo);
  const summaryOk = r.problemObserved.trim().length >= 3 && r.workPerformed.trim().length >= 10;
  add('summary', 'Work summary', summaryOk, summaryOk ? '' : 'Write the problem observed and the work performed (at least 10 characters).');
  let statusNote = '';
  if (!r.equipmentStatus) statusNote = 'Choose the final equipment status.';
  // Not fully operational: the pending issue / next action must be written (older drafts: the old reason field counts)
  else if (r.equipmentStatus !== 'Fully Operational' && (r.pendingIssues.trim() || r.statusReason.trim()).length < 5) statusNote = 'Write the pending issues / next action (status is not Fully Operational).';
  add('status', 'Final equipment status', !statusNote, statusNote || r.equipmentStatus);
  // Photos: which categories are required comes from Settings → Service Report Photos
  const rules = await photoRules(db);
  const need: string[] = [];
  if (rules.before) need.push('Before');
  if ((rules.afterWhenDone && DONE_STATUSES.includes(r.equipmentStatus)) || (rules.afterWhenChargeable && c.coverage === 'Chargeable')) need.push('After');
  if (rules.equipment) need.push('Equipment');
  const missingCats = need.filter((cat) => !photos.some((p) => p.category === cat));
  const exc = r.photoException.trim().length >= 10;
  const n = `${photos.length} photo${photos.length === 1 ? '' : 's'}`;
  add(
    'photos',
    'Photos',
    !missingCats.length || exc,
    !missingCats.length ? (need.length ? n : `${n} (optional)`) : exc ? 'Exception recorded — coordinator will check' : `Add ${missingCats.map((x) => PHOTO_LABEL[x]).join(', ')} photo (or say why it cannot be taken).`,
    missingCats.length > 0 && exc,
  );
  const badMat = mats.find((m) => !m.itemName.trim() || !(m.qty > 0));
  add('materials', 'Materials', !badMat, badMat ? 'Each material row needs a name and a quantity.' : mats.length ? `${mats.length} item${mats.length === 1 ? '' : 's'}` : 'None used');
  let visitNote = '';
  if (!r.arrivalAt || !r.workStartAt || !r.workEndAt) visitNote = 'Enter arrival, work start and work end times.';
  else if (r.workEndAt <= r.workStartAt) visitNote = 'Work end must be after work start.';
  else if (r.workStartAt < r.arrivalAt) visitNote = 'Work start cannot be before arrival.';
  add('visit', 'Visit times', !visitNote, visitNote || `${Math.round((r.workEndAt!.getTime() - r.workStartAt!.getTime()) / 60000)} min of work`);
  // Feedback
  let fbNote = '';
  let fbExc = false;
  if (r.customerNotAvailable) {
    if (r.notAvailableReason.trim().length < 5) fbNote = 'Write why the customer was not available.';
    else fbExc = true;
  } else if (!r.rating) fbNote = 'Record the customer rating (1–5 stars).';
  else if (r.issueResolved === null) fbNote = 'Record whether the customer says the issue is resolved.';
  add('feedback', 'Customer feedback', !fbNote, fbNote || (fbExc ? 'Customer not available — coordinator will follow up' : `${r.rating}★`), fbExc);
  // Signatures
  const cust = sigs.find((s) => s.signerType === 'Customer');
  const eng = sigs.find((s) => s.signerType === 'Engineer');
  let sigNote = '';
  let sigExc = false;
  if (r.customerNotAvailable) sigExc = true;
  else if (r.signatureRefused) {
    if (r.refusalReason.trim().length < 5) sigNote = 'Write why the customer refused to sign.';
    else sigExc = true;
  } else if (!cust) sigNote = 'Get the customer\'s signature (or record that they refused).';
  else if (!r.ackConfirmed) sigNote = 'The customer must tick the confirmation.';
  add('custsign', 'Customer signature', !sigNote, sigNote || (sigExc ? (r.customerNotAvailable ? 'Not available' : 'Refused — coordinator will check') : `Signed by ${cust!.signerName}`), sigExc);
  add('engsign', 'Engineer signature', !!eng, eng ? `Signed by ${eng.signerName}` : 'Sign as the engineer.');
  return items;
}

// ---- Draft --------------------------------------------------------------------------------------

async function nextReportNo(tx: Tx, today: string) {
  const key = `SR-${today.slice(0, 4)}-${today.slice(5, 7)}`;
  const [row] = await tx
    .insert(docCounters)
    .values({ key, last: 1 })
    .onConflictDoUpdate({ target: docCounters.key, set: { last: sql`${docCounters.last} + 1` } })
    .returning({ last: docCounters.last });
  return `${key}-${String(row!.last).padStart(5, '0')}`;
}

/** The visit's report (with photos, materials, signatures, checklist, history), and the work order facts. */
export async function reportForCall(db: Db, callId: number, ctx: SrCtx) {
  const c = await getCall(db, callId);
  const [r] = await db.select().from(serviceReports).where(and(eq(serviceReports.callId, callId), isNull(serviceReports.deletedAt))).limit(1);
  if (r) await must(db, ctx, 'read', callId, r.createdBy);
  else if (!(await allowed(db, ctx, 'read', callId))) throw notFound('Service call');
  const context = await reportContext(db, c);
  const canStart = !r && c.status !== 'Cancelled' && (await allowed(db, ctx, 'write', callId));
  return { context, report: r ? await full(db, r, c, ctx) : null, canStart };
}

async function full(db: Db | Tx, r: Report, c: Call, ctx: Pick<SrCtx, 'userId' | 'access'>) {
  const photos = await db.select().from(serviceReportPhotos).where(eq(serviceReportPhotos.reportId, r.id)).orderBy(asc(serviceReportPhotos.id));
  const mats = await db.select().from(serviceReportMaterials).where(eq(serviceReportMaterials.reportId, r.id)).orderBy(asc(serviceReportMaterials.sortOrder), asc(serviceReportMaterials.id));
  const sigs = await db.select().from(serviceReportSignatures).where(eq(serviceReportSignatures.reportId, r.id));
  const history = await db
    .select({ id: serviceReportApprovals.id, action: serviceReportApprovals.action, remarks: serviceReportApprovals.remarks, at: serviceReportApprovals.actionAt, by: users.fullName })
    .from(serviceReportApprovals)
    .leftJoin(users, eq(users.id, serviceReportApprovals.actionBy))
    .where(eq(serviceReportApprovals.reportId, r.id))
    .orderBy(asc(serviceReportApprovals.actionAt), asc(serviceReportApprovals.id));
  const revisions = await db
    .select({ revisionNo: serviceReportRevisions.revisionNo, reason: serviceReportRevisions.reason, at: serviceReportRevisions.revisedAt, by: users.fullName, previousData: serviceReportRevisions.previousData, updatedData: serviceReportRevisions.updatedData })
    .from(serviceReportRevisions)
    .leftJoin(users, eq(users.id, serviceReportRevisions.revisedBy))
    .where(eq(serviceReportRevisions.reportId, r.id))
    .orderBy(asc(serviceReportRevisions.revisionNo));
  const editable = (r.status === 'Draft' || r.status === 'Rejected') && (await allowed(db, ctx, 'write', c.id, r.createdBy));
  const items = await checklist(db, r, c, photos, sigs, mats);
  const [pdf] = r.pdfAttachmentId ? await db.select({ id: attachments.id, fileName: attachments.fileName, sizeBytes: attachments.sizeBytes, createdAt: attachments.createdAt }).from(attachments).where(eq(attachments.id, r.pdfAttachmentId)) : [];
  const [names] = await db
    .select({ submittedBy: sql<string | null>`(select full_name from users where id = ${r.submittedBy})`, verifiedBy: sql<string | null>`(select full_name from users where id = ${r.verifiedBy})`, engineer: sql<string | null>`(select engineer_name from engineers where id = ${r.engineerId})` })
    .from(sql`(select 1) x`);
  return {
    ...r,
    submitToken: undefined,
    engineerName: names?.engineer ?? null,
    submittedByName: names?.submittedBy ?? null,
    verifiedByName: names?.verifiedBy ?? null,
    photos: photos.map((p) => ({ id: p.id, category: p.category, caption: p.caption, width: p.width, height: p.height, sizeBytes: p.sizeBytes, uploadedAt: p.uploadedAt, uploadedBy: p.uploadedBy })),
    materials: mats,
    signatures: sigs.map((s) => ({ signerType: s.signerType, signerName: s.signerName, designation: s.designation, signedAt: s.signedAt })),
    checklist: items,
    ready: items.every((i) => i.ok),
    history,
    revisions,
    pdf: pdf ?? null,
    editable,
    canSubmit: editable && (await allowed(db, ctx, 'submit', c.id, r.createdBy)),
    canApprove: r.status === 'Submitted' && (await allowed(db, ctx, 'approve', c.id, r.createdBy)),
  };
}

/** Start the report for a visit (or return the one that exists). */
export async function startReport(db: Db, callId: number, ctx: SrCtx) {
  const c = await getCall(db, callId);
  if (c.status === 'Cancelled') throw new HttpError(409, 'This visit is cancelled.');
  await must(db, ctx, 'write', callId);
  const existing = await db.select().from(serviceReports).where(eq(serviceReports.callId, callId)).limit(1);
  if (existing[0]) return full(db, existing[0], c, ctx);
  const ctxEng = await engineerOfUser(db, ctx.userId);
  const lead = await db.select({ id: callEngineers.engineerId }).from(callEngineers).where(and(eq(callEngineers.callId, callId), eq(callEngineers.isLead, true))).limit(1);
  const context = await reportContext(db, c);
  const r = await db.transaction(async (tx) => {
    const [row] = await tx
      .insert(serviceReports)
      .values({
        reportNo: await nextReportNo(tx, ctx.today),
        callId,
        ticketId: c.ticketId,
        customerId: c.customerId,
        siteId: c.siteId,
        engineerId: ctxEng ?? lead[0]?.id ?? null,
        problemObserved: context.workOrder?.description ?? c.description ?? '',
        arrivalAt: context.times.reachedAt,
        workStartAt: c.startedAt,
        technicians: Math.max(1, context.team.length),
        travelMinutes: context.times.onTheWayAt && context.times.reachedAt ? Math.max(0, Math.round((context.times.reachedAt.getTime() - context.times.onTheWayAt.getTime()) / 60000)) : null,
        createdBy: ctx.userId,
        updatedBy: ctx.userId,
      })
      .onConflictDoNothing({ target: serviceReports.callId })
      .returning();
    if (row) await callLog(tx, c, 'Service report', `Service report ${row.reportNo} started.`, ctx.userId);
    return row ?? (await tx.select().from(serviceReports).where(eq(serviceReports.callId, callId)))[0]!;
  });
  return full(db, r, c, ctx);
}

const t = z.string().trim().max(5000).optional();
const ts = z
  .string()
  .datetime({ offset: true })
  .nullable()
  .optional()
  .transform((v) => (v === undefined ? undefined : v === null ? null : new Date(v)));
const saveSchema = z.object({
  altContactName: z.string().trim().max(140).optional(),
  altContactMobile: z.string().trim().max(20).optional(),
  altContactDesignation: z.string().trim().max(100).optional(),
  technicalNotes: t,
  problemObserved: t,
  initialInspection: t,
  diagnosis: t,
  workPerformed: t,
  rectification: t,
  testing: t,
  equipmentStatus: z.union([z.enum(EQUIPMENT_STATUSES), z.literal('')]).optional(),
  statusReason: t,
  pendingIssues: t,
  recommendations: t,
  followUpRequired: z.boolean().optional(),
  followUpNote: t,
  remarks: t,
  photoException: t,
  arrivalAt: ts,
  workStartAt: ts,
  workEndAt: ts,
  checkoutAt: ts,
  labourHours: z.number().min(0).max(500).nullable().optional(),
  travelMinutes: z.number().int().min(0).max(24 * 60).nullable().optional(),
  technicians: z.number().int().min(1).max(50).optional(),
  additionalWorkNote: t,
  rating: z.number().int().min(1).max(5).nullable().optional(),
  feedback: t,
  customerRemarks: t,
  issueResolved: z.boolean().nullable().optional(),
  equipmentWorking: z.boolean().nullable().optional(),
  anotherVisit: z.boolean().nullable().optional(),
  wouldRecommend: z.boolean().nullable().optional(),
  feedbackName: z.string().trim().max(140).optional(),
  feedbackDesignation: z.string().trim().max(100).optional(),
  customerNotAvailable: z.boolean().optional(),
  notAvailableReason: t,
  ackConfirmed: z.boolean().optional(),
  signatureRefused: z.boolean().optional(),
  refusalReason: t,
  materials: z
    .array(
      z.object({
        itemCode: z.string().trim().max(140).default(''),
        itemName: z.string().trim().max(200),
        description: z.string().trim().max(1000).default(''),
        qty: z.number().positive().max(1_000_000),
        uom: z.string().trim().max(20).default('Nos'),
        serialNo: z.string().trim().max(140).default(''),
        remarks: z.string().trim().max(1000).default(''),
        estCost: z.number().min(0).max(100_000_000).nullable().optional(),
      }),
    )
    .max(100)
    .optional(),
});

/** Save draft fields (auto-save). Only drafts and rejected reports change. */
export async function saveReport(db: Db, id: number, raw: unknown, ctx: SrCtx) {
  const r = await getReport(db, id);
  const c = await getCall(db, r.callId);
  await must(db, ctx, 'write', r.callId, r.createdBy);
  if (r.status !== 'Draft' && r.status !== 'Rejected') throw new HttpError(409, `This report is ${r.status} and locked. ${r.status === 'Submitted' ? 'Ask the coordinator to reject it if it needs a change.' : ''}`.trim());
  const p = saveSchema.safeParse(raw ?? {});
  if (!p.success) {
    const f: Record<string, string> = {};
    for (const i of p.error.issues) f[String(i.path[0] ?? 'form')] ??= i.path[0] === 'materials' ? 'Each material needs a name and a quantity above 0.' : 'Check this value.';
    throw invalid(f);
  }
  const { materials, ...v } = p.data;
  const set: Partial<typeof serviceReports.$inferInsert> = { updatedAt: new Date(), updatedBy: ctx.userId };
  for (const [k, val] of Object.entries(v)) if (val !== undefined) (set as Record<string, unknown>)[k] = val;
  if (v.rating !== undefined || v.issueResolved !== undefined) set.feedbackAt = new Date();
  if (v.ackConfirmed === true && !r.ackConfirmed) {
    set.ackAt = new Date();
    set.ackDevice = (ctx.userAgent ?? '').slice(0, 300);
  }
  if (v.ackConfirmed === false) set.ackAt = null;
  await db.transaction(async (tx) => {
    await tx.update(serviceReports).set(set).where(eq(serviceReports.id, id));
    if (materials) {
      await tx.delete(serviceReportMaterials).where(eq(serviceReportMaterials.reportId, id));
      if (materials.length) await tx.insert(serviceReportMaterials).values(materials.map((m, i) => ({ ...m, estCost: m.estCost ?? null, reportId: id, sortOrder: i })));
    }
  });
  return full(db, await getReport(db, id), c, ctx);
}

// ---- Photos and signatures (files on disk, rows point to them) -----------------------------

const isJpeg = (b: Buffer) => b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff;
const isPng = (b: Buffer) => b.length > 8 && b.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'));
function imageSize(b: Buffer): { w: number; h: number } | null {
  if (isPng(b)) return { w: b.readUInt32BE(16), h: b.readUInt32BE(20) };
  if (isJpeg(b)) {
    let i = 2;
    while (i < b.length - 9) {
      if (b[i] !== 0xff) return null;
      const marker = b[i + 1]!;
      const len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) return { h: b.readUInt16BE(i + 5), w: b.readUInt16BE(i + 7) };
      i += 2 + len;
    }
  }
  return null;
}
async function storeFile(uploadDir: string, body: Buffer, ext: string, folder: string) {
  const now = new Date();
  const rel = path.posix.join(folder, String(now.getFullYear()), String(now.getMonth() + 1).padStart(2, '0'), `${randomUUID()}.${ext}`);
  const fullPath = path.join(path.resolve(uploadDir), rel);
  await mkdir(path.dirname(fullPath), { recursive: true });
  await writeFile(fullPath, body, { flag: 'wx' });
  return { rel, fullPath };
}

export async function addPhoto(db: Db, id: number, input: { body: Buffer; category: string; caption: string }, ctx: SrCtx) {
  const r = await getReport(db, id);
  await must(db, ctx, 'write', r.callId, r.createdBy);
  if (r.status !== 'Draft' && r.status !== 'Rejected') throw new HttpError(409, 'This report is locked.');
  const f: Record<string, string> = {};
  if (!(UPLOAD_CATEGORIES as readonly string[]).includes(input.category)) f.category = 'Choose Before Service, After Service or Equipment / Installation.';
  if (!input.body.length) f.file = 'The photo is empty.';
  else if (input.body.length > MAX_PHOTO_BYTES) f.file = 'The photo is larger than 6 MB.';
  else if (!isJpeg(input.body) && !isPng(input.body)) f.file = 'Use a JPEG or PNG photo.';
  if (input.caption.length > 300) f.caption = 'Caption can be at most 300 characters.';
  if (Object.keys(f).length) throw invalid(f);
  const [{ n } = { n: 0 }] = await db.select({ n: count() }).from(serviceReportPhotos).where(eq(serviceReportPhotos.reportId, id));
  if (n >= MAX_PHOTOS) throw invalid({ file: `At most ${MAX_PHOTOS} photos per report.` });
  const png = isPng(input.body);
  const { rel, fullPath } = await storeFile(ctx.uploadDir, input.body, png ? 'png' : 'jpg', 'service-reports');
  const size = imageSize(input.body);
  try {
    const [row] = await db
      .insert(serviceReportPhotos)
      .values({ reportId: id, category: input.category, filePath: rel, mimeType: png ? 'image/png' : 'image/jpeg', sizeBytes: input.body.length, width: size?.w ?? null, height: size?.h ?? null, caption: input.caption.trim(), uploadedBy: ctx.userId })
      .returning();
    return { id: row!.id, category: row!.category, caption: row!.caption, width: row!.width, height: row!.height, sizeBytes: row!.sizeBytes, uploadedAt: row!.uploadedAt, uploadedBy: row!.uploadedBy };
  } catch (err) {
    await unlink(fullPath).catch(() => undefined);
    throw err;
  }
}

export async function removePhoto(db: Db, id: number, photoId: number, ctx: SrCtx) {
  const r = await getReport(db, id);
  await must(db, ctx, 'write', r.callId, r.createdBy);
  if (r.status !== 'Draft' && r.status !== 'Rejected') throw new HttpError(409, 'This report is locked; photos can no longer be removed.');
  const [p] = await db.delete(serviceReportPhotos).where(and(eq(serviceReportPhotos.id, photoId), eq(serviceReportPhotos.reportId, id))).returning();
  if (!p) throw notFound('Photo');
  await unlink(path.join(path.resolve(ctx.uploadDir), p.filePath)).catch(() => undefined);
  return { ok: true };
}

export async function photoFile(db: Db, id: number, photoId: number, ctx: SrCtx) {
  const r = await getReport(db, id);
  await must(db, ctx, 'read', r.callId, r.createdBy);
  const [p] = await db.select().from(serviceReportPhotos).where(and(eq(serviceReportPhotos.id, photoId), eq(serviceReportPhotos.reportId, id))).limit(1);
  if (!p) throw notFound('Photo');
  return p;
}

const sigSchema = z.object({ dataUrl: z.string().max(600_000), name: z.string().trim().min(2).max(140), designation: z.string().trim().max(100).default('') });

export async function saveSignature(db: Db, id: number, signer: string, raw: unknown, ctx: SrCtx) {
  if (signer !== 'Customer' && signer !== 'Engineer') throw notFound('Signature');
  const r = await getReport(db, id);
  await must(db, ctx, 'write', r.callId, r.createdBy);
  if (r.status !== 'Draft' && r.status !== 'Rejected') throw new HttpError(409, 'This report is locked.');
  const p = sigSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ signature: 'Sign in the box and write the name.' });
  const m = p.data.dataUrl.match(/^data:image\/png;base64,([A-Za-z0-9+/=]+)$/);
  const body = m ? Buffer.from(m[1]!, 'base64') : Buffer.alloc(0);
  if (!isPng(body) || body.length < 200) throw invalid({ signature: 'The signature is empty. Sign in the box.' });
  const { rel } = await storeFile(ctx.uploadDir, body, 'png', 'service-reports/signatures');
  const old = await db.select().from(serviceReportSignatures).where(and(eq(serviceReportSignatures.reportId, id), eq(serviceReportSignatures.signerType, signer))).limit(1);
  await db
    .insert(serviceReportSignatures)
    .values({ reportId: id, signerType: signer, signerName: p.data.name, designation: p.data.designation, filePath: rel, signedAt: new Date(), device: (ctx.userAgent ?? '').slice(0, 300), userId: ctx.userId })
    .onConflictDoUpdate({ target: [serviceReportSignatures.reportId, serviceReportSignatures.signerType], set: { signerName: p.data.name, designation: p.data.designation, filePath: rel, signedAt: new Date(), device: (ctx.userAgent ?? '').slice(0, 300), userId: ctx.userId } });
  if (old[0]) await unlink(path.join(path.resolve(ctx.uploadDir), old[0].filePath)).catch(() => undefined);
  if (signer === 'Customer' && r.signatureRefused) await db.update(serviceReports).set({ signatureRefused: false, refusalReason: '' }).where(eq(serviceReports.id, id));
  return { ok: true, signerType: signer, signerName: p.data.name, designation: p.data.designation };
}

export async function signatureFile(db: Db, id: number, signer: string, ctx: SrCtx) {
  const r = await getReport(db, id);
  await must(db, ctx, 'read', r.callId, r.createdBy);
  const [s] = await db.select().from(serviceReportSignatures).where(and(eq(serviceReportSignatures.reportId, id), eq(serviceReportSignatures.signerType, signer))).limit(1);
  if (!s) throw notFound('Signature');
  return s;
}

// ---- Submit / approve / reject ----------------------------------------------------------------

const REPORT_FIELDS = ['problemObserved', 'initialInspection', 'diagnosis', 'workPerformed', 'rectification', 'testing', 'equipmentStatus', 'statusReason', 'pendingIssues', 'recommendations', 'followUpRequired', 'followUpNote', 'remarks', 'rating', 'issueResolved', 'customerNotAvailable', 'signatureRefused'] as const;
const snapshot = (r: Report, mats: Mat[]) => ({ ...Object.fromEntries(REPORT_FIELDS.map((k) => [k, r[k]])), materials: mats.map((m) => ({ itemName: m.itemName, qty: m.qty, uom: m.uom })) });

/** Who reviews a report: the visit's coordinator, the work order's agent, else the users who may approve. */
async function reviewers(db: Db | Tx, c: Call) {
  const ids = [c.coordinatorId, c.createdBy];
  if (c.ticketId) {
    const [t] = await db.select({ agentId: tickets.agentId }).from(tickets).where(eq(tickets.id, c.ticketId));
    ids.push(t?.agentId ?? null);
  }
  return ids.filter((x): x is number => !!x);
}

export async function submitReport(db: Db, id: number, raw: unknown, ctx: SrCtx, makePdf: (reportId: number) => Promise<void>) {
  const token = z.object({ token: z.string().min(8).max(64) }).safeParse(raw ?? {});
  if (!token.success) throw invalid({ token: 'Missing submission token. Reload and try again.' });
  const r = await getReport(db, id);
  const c = await getCall(db, r.callId);
  await must(db, ctx, 'submit', r.callId, r.createdBy);
  // Same tap twice (slow network): answer the first submission, do nothing again
  if (r.status === 'Submitted' && r.submitToken === token.data.token) return full(db, r, c, ctx);
  if (r.status !== 'Draft' && r.status !== 'Rejected') throw new HttpError(409, `This report is already ${r.status}.`);
  if (!ctx.access.isAdmin && !(await onTeam(db, ctx.userId, c.id))) throw new HttpError(403, 'Only an engineer on this visit can submit its report.');
  if (c.status === 'Cancelled') throw new HttpError(409, 'This visit is cancelled.');
  if (!OPEN_CALL.includes(c.status) && c.status !== 'Completed') throw new HttpError(409, 'Start the job first (On the way → Reached → Start work), then submit the report.');

  const photos = await db.select().from(serviceReportPhotos).where(eq(serviceReportPhotos.reportId, id));
  const sigs = await db.select().from(serviceReportSignatures).where(eq(serviceReportSignatures.reportId, id));
  const mats = await db.select().from(serviceReportMaterials).where(eq(serviceReportMaterials.reportId, id));
  const items = await checklist(db, r, c, photos, sigs, mats);
  const missing = items.filter((i) => !i.ok);
  if (missing.length) throw new HttpError(422, `Not ready to submit: ${missing.map((m) => m.label).join(', ')}.`, Object.fromEntries(missing.map((m) => [m.key, m.note])));

  // Visit status from the equipment status (the engineer never changes charges)
  let to: 'Completed' | 'Awaiting Material' | 'Awaiting Approval' | null = null;
  if (c.status !== 'Completed') {
    if (r.equipmentStatus === 'Awaiting Material') to = c.status === 'Awaiting Material' ? null : 'Awaiting Material';
    else if (r.equipmentStatus === 'Awaiting Customer Approval') to = c.status === 'Awaiting Approval' ? null : 'Awaiting Approval';
    else to = 'Completed';
  }
  if (to) {
    // Uses the normal visit rules (permissions, approval of chargeable work, timeline, notifications)
    const charge = c.actualCharge ?? c.approvedAmount ?? c.estimatedTotal ?? 0;
    try {
      await changeCallStatus(db, c.id, { status: to, workDone: r.workPerformed.trim(), actualCharge: c.coverage === 'Chargeable' ? charge : undefined, note: to === 'Completed' ? '' : `Service report ${r.reportNo}: ${r.pendingIssues.trim() || r.statusReason.trim() || r.equipmentStatus}` }, { userId: ctx.userId, access: ctx.access, timezone: ctx.timezone, today: ctx.today });
    } catch (err) {
      if (err instanceof HttpError) throw new HttpError(err.status, `The visit could not be closed: ${err.message}`, (err as HttpError & { fields?: Record<string, string> }).fields);
      throw err;
    }
  }

  const now = new Date();
  const updated = await db.transaction(async (tx) => {
    const [cur] = await tx.select().from(serviceReports).where(eq(serviceReports.id, id)).for('update');
    if (cur!.status !== 'Draft' && cur!.status !== 'Rejected') throw new HttpError(409, `This report is already ${cur!.status}.`);
    const revisionNo = cur!.revision + 1;
    const [prev] = await tx.select().from(serviceReportRevisions).where(eq(serviceReportRevisions.reportId, id)).orderBy(desc(serviceReportRevisions.revisionNo)).limit(1);
    await tx.insert(serviceReportRevisions).values({ reportId: id, revisionNo, previousData: prev?.updatedData ?? null, updatedData: snapshot(cur!, mats), reason: revisionNo === 1 ? 'First submission' : 'Corrected after rejection', revisedBy: ctx.userId });
    const [row] = await tx
      .update(serviceReports)
      .set({
        // A further visit is needed: the pending issues become the follow-up note (no separate tick any more)
        ...(FURTHER_VISIT.includes(cur!.equipmentStatus) ? { followUpRequired: true, followUpNote: cur!.followUpNote.trim() || cur!.pendingIssues.trim() } : {}),
        status: 'Submitted', revision: revisionNo, submittedAt: now, submittedBy: ctx.userId, submitToken: token.data.token, workEndAt: cur!.workEndAt ?? now, checkoutAt: cur!.checkoutAt ?? now, updatedAt: now, updatedBy: ctx.userId })
      .where(eq(serviceReports.id, id))
      .returning();
    await tx.insert(serviceReportApprovals).values({ reportId: id, action: 'Submitted', actionBy: ctx.userId, remarks: revisionNo > 1 ? `Revision ${revisionNo}` : '' });
    const exceptions = items.filter((i) => i.exception).map((i) => i.label);
    await callLog(tx, c, 'Service report', `Service report ${row!.reportNo} submitted${revisionNo > 1 ? ` (revision ${revisionNo})` : ''}. Equipment: ${row!.equipmentStatus}.${row!.rating ? ` Customer rating ${row!.rating}★.` : ''}${exceptions.length ? ` Exceptions: ${exceptions.join(', ')}.` : ''}`, ctx.userId, true);
    return row!;
  });

  // PDF (failure is reported, never blocks the submission)
  try {
    await makePdf(id);
  } catch (err) {
    await db.update(serviceReports).set({ pdfError: String(err instanceof Error ? err.message : err).slice(0, 500) }).where(eq(serviceReports.id, id));
    await notify(db, await reviewers(db, c), { kind: 'report.pdf_failed', title: `PDF failed: ${updated.reportNo}`, body: 'The service report was saved; the PDF can be made again from the report page.', link: `/service-reports/${id}`, refModule: 'Call', refId: c.id }, ctx.userId);
  }

  const who = (await db.select({ n: users.fullName }).from(users).where(eq(users.id, ctx.userId)))[0]?.n ?? 'Engineer';
  const flags = [
    updated.rating && updated.rating < 3 ? `low rating ${updated.rating}★` : '',
    updated.followUpRequired ? 'further visit required' : '',
    updated.customerNotAvailable ? 'customer not available' : updated.signatureRefused ? 'customer refused to sign' : '',
    updated.photoException ? 'no completion photo' : '',
  ].filter(Boolean);
  await notify(db, await reviewers(db, c), { kind: 'report.submitted', title: `Service report to verify: ${updated.reportNo} (${c.callNo})`, body: `${who} submitted it. Equipment: ${updated.equipmentStatus}.${flags.length ? ` ⚠ ${flags.join(', ')}.` : ''}`, link: `/service-reports/${id}`, refModule: 'Call', refId: c.id }, ctx.userId);
  return full(db, await getReport(db, id), await getCall(db, c.id), ctx);
}

const reviewSchema = z.object({ remarks: z.string().trim().max(2000).default(''), resolveWorkOrder: z.boolean().optional().default(false), resolutionType: z.string().trim().max(60).optional() });

export async function approveReport(db: Db, id: number, raw: unknown, ctx: SrCtx, resolve: (ticketId: number, notes: string, type: string) => Promise<void>) {
  const p = reviewSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ remarks: 'Check the remarks.' });
  const r = await getReport(db, id);
  const c = await getCall(db, r.callId);
  await must(db, ctx, 'approve', r.callId, r.createdBy);
  if (r.status !== 'Submitted') throw new HttpError(409, `Only a submitted report can be verified (this one is ${r.status}).`);
  if (!ctx.access.isAdmin && r.submittedBy === ctx.userId) throw new HttpError(403, 'You submitted this report; someone else must verify it.');
  await db.transaction(async (tx) => {
    const [row] = await tx.update(serviceReports).set({ status: 'Verified', verifiedAt: new Date(), verifiedBy: ctx.userId, reviewRemarks: p.data.remarks, updatedAt: new Date(), updatedBy: ctx.userId }).where(and(eq(serviceReports.id, id), eq(serviceReports.status, 'Submitted'))).returning();
    if (!row) throw new HttpError(409, 'This report was changed meanwhile. Reload.');
    await tx.insert(serviceReportApprovals).values({ reportId: id, action: 'Approved', actionBy: ctx.userId, remarks: p.data.remarks });
    await callLog(tx, c, 'Service report', `Service report ${r.reportNo} verified.${p.data.remarks ? ` ${p.data.remarks}` : ''}`, ctx.userId, true);
  });
  // Optionally move the work order on (normal work order rules apply)
  let resolveError = '';
  if (p.data.resolveWorkOrder && r.ticketId) {
    try {
      await resolve(r.ticketId, `${r.workPerformed.trim()} (service report ${r.reportNo})`.slice(0, 2000), p.data.resolutionType ?? '');
    } catch (err) {
      resolveError = err instanceof HttpError ? (Object.values(err.fields ?? {})[0] ?? err.message) : 'The work order could not be resolved.';
    }
  }
  await notify(db, [r.submittedBy, r.createdBy, ...(await engineerUserIds(db, c.id))], { kind: 'report.approved', title: `Service report verified: ${r.reportNo}`, body: `${c.callNo}${p.data.remarks ? ` · ${p.data.remarks}` : ''}`, link: `/calls/${c.id}/report`, refModule: 'Call', refId: c.id }, ctx.userId);
  return { ...(await full(db, await getReport(db, id), await getCall(db, c.id), ctx)), resolveError };
}

export async function rejectReport(db: Db, id: number, raw: unknown, ctx: SrCtx) {
  const p = reviewSchema.safeParse(raw ?? {});
  if (!p.success || p.data.remarks.length < 5) throw invalid({ remarks: 'Write what must be corrected.' });
  const r = await getReport(db, id);
  const c = await getCall(db, r.callId);
  await must(db, ctx, 'approve', r.callId, r.createdBy);
  if (r.status !== 'Submitted') throw new HttpError(409, `Only a submitted report can be rejected (this one is ${r.status}).`);
  await db.transaction(async (tx) => {
    await tx.update(serviceReports).set({ status: 'Rejected', reviewRemarks: p.data.remarks, updatedAt: new Date(), updatedBy: ctx.userId }).where(eq(serviceReports.id, id));
    await tx.insert(serviceReportApprovals).values({ reportId: id, action: 'Rejected', actionBy: ctx.userId, remarks: p.data.remarks });
    await callLog(tx, c, 'Service report', `Service report ${r.reportNo} returned for correction: ${p.data.remarks}`, ctx.userId, true);
  });
  await notify(db, [r.submittedBy, r.createdBy, ...(await engineerUserIds(db, c.id))], { kind: 'report.rejected', title: `Correct your service report: ${r.reportNo}`, body: p.data.remarks, link: `/calls/${c.id}/report`, refModule: 'Call', refId: c.id }, ctx.userId);
  return full(db, await getReport(db, id), c, ctx);
}

// ---- List and detail ------------------------------------------------------------------------------

const listSchema = z.object({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['Draft', 'Submitted', 'Verified', 'Rejected', '', 'all']).optional().transform((v) => (v === 'all' ? '' : v)),
  from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
  to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('')),
  customerId: z.coerce.number().int().positive().optional().or(z.literal('').transform(() => undefined)),
  projectId: z.string().max(140).optional().or(z.literal('').transform(() => undefined)),
  engineerId: z.coerce.number().int().positive().optional().or(z.literal('').transform(() => undefined)),
  categoryId: z.coerce.number().int().positive().optional().or(z.literal('').transform(() => undefined)),
  rating: z.coerce.number().int().min(1).max(5).optional().or(z.literal('').transform(() => undefined)),
  ticketId: z.coerce.number().int().positive().optional().or(z.literal('').transform(() => undefined)),
  page: z.coerce.number().int().min(1).max(10_000).default(1),
});

export async function listReports(db: Db, raw: unknown, ctx: SrCtx) {
  const p = listSchema.safeParse(raw ?? {});
  if (!p.success) throw invalid({ filters: 'Check the filters.' });
  const q = p.data;
  const l = ctx.access.isAdmin ? 'all' : level(ctx.access, 'Service Report', 'read');
  if (!l) throw new HttpError(403, 'Not permitted: Read on Service Report.');
  const conds: SQL[] = [isNull(serviceReports.deletedAt)];
  if (l === 'own') conds.push(or(eq(serviceReports.createdBy, ctx.userId), sql`exists (select 1 from call_engineers ce join engineers e on e.id = ce.engineer_id where ce.call_id = ${serviceReports.callId} and e.user_id = ${ctx.userId})`)!);
  if (q.q) {
    const like = `%${q.q.replace(/[\\%_]/g, (x) => `\\${x}`)}%`;
    conds.push(or(ilike(serviceReports.reportNo, like), ilike(serviceCalls.callNo, like), ilike(customers.customerName, like), ilike(sites.siteName, like), sql`exists (select 1 from tickets t where t.id = ${serviceReports.ticketId} and t.ticket_no ilike ${like})`)!);
  }
  if (q.from) conds.push(gte(serviceCalls.scheduledDate, q.from));
  if (q.to) conds.push(lte(serviceCalls.scheduledDate, q.to));
  if (q.customerId) conds.push(eq(serviceReports.customerId, q.customerId));
  if (q.projectId) conds.push(sql`exists (select 1 from tickets pt where pt.id = ${serviceReports.ticketId} and pt.project_id = ${q.projectId})`);
  if (q.engineerId) conds.push(sql`exists (select 1 from call_engineers ce where ce.call_id = ${serviceReports.callId} and ce.engineer_id = ${q.engineerId})`);
  if (q.categoryId) conds.push(eq(serviceCalls.categoryId, q.categoryId));
  if (q.rating) conds.push(eq(serviceReports.rating, q.rating));
  if (q.ticketId) conds.push(eq(serviceReports.ticketId, q.ticketId));
  const where = and(...conds, q.status ? eq(serviceReports.status, q.status) : undefined);
  const size = 25;
  const from = () =>
    db
      .select({
        id: serviceReports.id,
        reportNo: serviceReports.reportNo,
        status: serviceReports.status,
        callId: serviceReports.callId,
        callNo: serviceCalls.callNo,
        ticketId: serviceReports.ticketId,
        ticketNo: sql<string | null>`(select ticket_no from tickets where id = ${serviceReports.ticketId})`,
        customerName: customers.customerName,
        siteName: sites.siteName,
        engineerName: sql<string | null>`(select string_agg(e.engineer_name, ', ' order by ce.is_lead desc) from call_engineers ce join engineers e on e.id = ce.engineer_id where ce.call_id = ${serviceReports.callId})`,
        visitDate: serviceCalls.scheduledDate,
        submittedAt: serviceReports.submittedAt,
        rating: serviceReports.rating,
        equipmentStatus: serviceReports.equipmentStatus,
        followUpRequired: serviceReports.followUpRequired,
        pdfAttachmentId: serviceReports.pdfAttachmentId,
        exceptions: sql<boolean>`(${serviceReports.customerNotAvailable} or ${serviceReports.signatureRefused} or ${serviceReports.photoException} <> '')`,
      })
      .from(serviceReports)
      .innerJoin(serviceCalls, eq(serviceCalls.id, serviceReports.callId))
      .innerJoin(customers, eq(customers.id, serviceReports.customerId))
      .innerJoin(sites, eq(sites.id, serviceReports.siteId));
  const [{ total } = { total: 0 }] = await db
    .select({ total: count() })
    .from(serviceReports)
    .innerJoin(serviceCalls, eq(serviceCalls.id, serviceReports.callId))
    .innerJoin(customers, eq(customers.id, serviceReports.customerId))
    .innerJoin(sites, eq(sites.id, serviceReports.siteId))
    .where(where);
  const items = await from()
    .where(where)
    .orderBy(sql`case ${serviceReports.status} when 'Submitted' then 0 when 'Rejected' then 1 when 'Draft' then 2 else 3 end`, desc(serviceReports.submittedAt), desc(serviceReports.id))
    .limit(size)
    .offset((q.page - 1) * size);
  const counts = await db
    .select({ status: serviceReports.status, n: count() })
    .from(serviceReports)
    .innerJoin(serviceCalls, eq(serviceCalls.id, serviceReports.callId))
    .innerJoin(customers, eq(customers.id, serviceReports.customerId))
    .innerJoin(sites, eq(sites.id, serviceReports.siteId))
    .where(and(...conds)) // every status, so the tabs can show their counts
    .groupBy(serviceReports.status);
  return { items, total, page: q.page, pages: Math.max(1, Math.ceil(total / size)), counts };
}

export async function reportDetail(db: Db, id: number, ctx: SrCtx) {
  const r = await getReport(db, id);
  await must(db, ctx, 'read', r.callId, r.createdBy);
  const c = await getCall(db, r.callId);
  return { context: await reportContext(db, c), report: await full(db, r, c, ctx) };
}

// ---- Work order close guard -----------------------------------------------------------------------

/**
 * A work order closes only when every completed visit has a verified report, unless a user who may
 * close records an exception (kept on the timeline). Reports still waiting for review always block.
 */
export async function closeCheck(db: Db | Tx, ticketId: number) {
  const visits = await db
    .select({ id: serviceCalls.id, no: serviceCalls.callNo, report: serviceReports.status })
    .from(serviceCalls)
    .leftJoin(serviceReports, and(eq(serviceReports.callId, serviceCalls.id), isNull(serviceReports.deletedAt)))
    .where(and(eq(serviceCalls.ticketId, ticketId), isNull(serviceCalls.deletedAt), eq(serviceCalls.status, 'Completed')));
  const waiting = visits.filter((v) => v.report === 'Submitted' || v.report === 'Rejected');
  const unverified = visits.filter((v) => v.report !== 'Verified');
  return { waiting, unverified };
}

export async function logTicket(tx: Db | Tx, ticketId: number, message: string, userId: number) {
  await tx.insert(ticketActivities).values({ ticketId, activityType: 'System', message, userId });
}

