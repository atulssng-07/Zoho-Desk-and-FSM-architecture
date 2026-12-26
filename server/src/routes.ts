import { recommendationFor, recSettings, relatedSkills, saveRecSettings, setRelatedSkills } from './calls/recommend.service.js';
import { addFloor, deleteFloor, listFloors, repeatRules, saveRepeatRules, updateFloor, workOrderHistory } from './tickets/history.service.js';
import { checkSerialForCustomer, listSerials, serialDetail, syncCustomerSerials } from './serials/serials.service.js';
import { fieldReadFilter, fieldWriteGuard } from './auth/fields.js';
import { addRule, audit, auditLog, deleteRule, listRules, listSnapshots, meta as permMeta, restoreDefaults, restorePreview, rollback, rollbackPreview, saveLevel, saveLevel0, setFieldLevel, takeSnapshot, updateRule, type PermCtx } from './users/permissions.service.js';
import { addPhoto, photoRules, savePhotoRules, approveReport, listReports, photoFile, rejectReport, removePhoto, reportDetail, reportForCall, saveReport, saveSignature as saveReportSignature, signatureFile, startReport, submitReport, type SrCtx } from './service-reports/reports.service.js';
import { makeReportPdf } from './service-reports/pdf.js';
import { ticketsWorkbook } from './tickets/export.js';
import { commandCentre } from './dashboard/command.service.js';
import { getBranding, getCompany, logoImage, saveCompany, saveLogo } from './settings/company.service.js';
import { globalSearch } from './search/search.service.js';
import { attendanceBoard, linkLystlocCustomerSite, linkStaff, listLystlocCustomers, lystlocCustomerContactList, lystlocStaff, refreshAttendance, saveAttendance, syncLiveTracking, syncLystlocCustomers } from './lystloc/lystloc.service.js';
import type { LystlocFetch } from './performance/lystloc-adapter.js';
import { Router, type Request } from 'express';
import { z } from 'zod';
import { checkCredentials, checkPassword, requireLogin, toPublicUser } from './auth/auth.js';
import { checkLock, checkReset, clearFails, doReset, recordFail, requestReset, resetAvailable } from './auth/recovery.js';
import { rateLimit } from './lib/rate-limit.js';
import { auditMiddleware } from './records/audit.js';
import { amcDashboard, callsDashboard, checkKey, dashboardsFor, engineersDashboard, homeDashboard, ticketsDashboard } from './dashboard/dashboard.service.js';
import { addComment, assign, assignableUsers, deleteComment, editComment, isRecordKey, sidebar, unassign } from './records/records.service.js';
import type { RoutingFetch } from './maps/routing.js';
import { parseLocationText, resolveMapLink, SHORT_MAP_LINK } from './maps/geo.js';
import { createLocationRequest, publicLocationRequest, saveLocationFromDevice, submitPublicLocation } from './maps/site-location.service.js';
import { apiKeyMatches, ingestPushedLocations, jobMap, liveBoard, publicTrack, recordMyLocations, resetTrackToken, routeBetween, trackShare, trail, tripAction } from './maps/tracking.service.js';
import { adjustClaim, claimsCsv, claimsForCompletedCall, decideClaims, getTravelSettings, listClaims, recalculateClaim, saveTravelSettings } from './maps/travel.service.js';
import { fieldReadable, loadAccess } from './auth/permissions.js';
import { can, canOnTicket, level, refuse, type Action, type Doctype } from './auth/permissions.js';
import { assertAdminLeft, changeOwnPassword, createUser, listUsers, resetPassword, updateUser } from './users/users.service.js';
import { createRole, deleteProfile, deleteRole, listProfiles, listRoles, saveProfile, updateRole } from './users/roles.service.js';
import type { Config } from './config.js';
import { customer360, customerTimeline } from './dashboards/customer360.js';
import { getTicket } from './tickets/tickets.service.js';
import { listProjects, projectCard, projectSettings, saveProjectSettings, searchProjects, syncProjectsNow } from './projects/projects.service.js';
import { project360, projectAnalysis, projectTimeline } from './projects/project360.js';
import { adminGuides, myGuides, navNames, resetPrefs, restoreGuide, saveGlobal, saveGuide, savePref } from './guides/guides.service.js';
import { createContact, makePrimary, removeContact, updateContact } from './customers/contacts.service.js';
import { getCustomerWithContacts, listCustomers } from './customers/customers.service.js';
import type { Db } from './db/client.js';
import { and, asc, eq, isNull, sql } from 'drizzle-orm';
import { appSettings, engineers, roles, selectOptions, userRoles, users } from './db/schema.js';
import { AMC_CONTRACT_TYPES, ASSET_CATEGORIES, ASSET_STATUSES, CUSTOMER_STATUSES, ENGINEER_STATUSES, PRIORITIES, SITE_STATUSES } from './db/schema.js';
import { syncHolidays } from './sla/holiday-sync.js';
import { loadMultiDateSnapshots } from './runo/snapshots.js';
import { createSnapshotFollowUp, listSnapshotFollowUps, updateSnapshotFollowUp } from './runo/snapshot-follow-ups.js';
import {
  enrichSnapshotWithMatchingAndLinks,
  listSnapshotCustomerLinkAudit,
  unlinkSnapshotCustomerLink,
  upsertSnapshotCustomerLink,
} from './runo/snapshot-customer-links.js';
import {
  addHoliday,
  createPolicy,
  dueTimes,
  getBusinessHours,
  getPolicyDetail,
  listHolidays,
  listPolicies,
  removeHoliday,
  saveBusinessHours,
  updatePolicy,
} from './sla/sla.service.js';
import {
  addActivity,
  changeStatus,
  coverageFor,
  createTicket,
  findCustomers,
  getTicketDetail,
  listTickets,
  updateTicket,
  bulkAssignAgent,
  TICKET_SORTS,
} from './tickets/tickets.service.js';
import { assignEngineers, assignView } from './calls/assign.service.js';
import { engineerAnalytics, performance, performanceCsv, performanceVisits } from './performance/metrics.service.js';
import { ingestPushedCheckins, linkEvent, rematch, reviewQueue, reviewVisit, syncErpnextCheckins, syncLystlocCheckins } from './performance/checkins.service.js';
import { getPerfSettings, savePerfSettings } from './performance/settings.js';

import { createTemplate, deleteTemplate, listTemplates, updateTemplate } from './communications/templates.service.js';
import { emailContext, history as commHistory, logContact, saveSignature, sendEmail } from './communications/comms.service.js';
import { logWhatsApp, recordFeedback, whatsappInfo } from './tickets/feedback.service.js';
import { configureFeedback, feedbackSettings, generateForTicket, logCopied, openWhatsApp, publicForm, publicSubmit, replaceLink, saveFeedbackSettings, ticketFeedback } from './feedback/portal.service.js';
import { feedbackList, feedbackSummary, feedbackCsv } from './feedback/report.service.js';
import { COVERAGES, RESOLUTION_TYPES, SLA_STATUSES, TICKET_SOURCES, TICKET_STATUSES } from './db/schema.js';
import { checkAttachmentAccess, getAttachment, listAttachments, parseRef, removeAttachment, saveAttachment, storedPath } from './attachments/attachments.service.js';
import express from 'express';
import {
  addCallNote,
  APPROVAL_METHODS,
  board,
  CALL_STATUSES,
  CALL_TYPES,
  changeCallStatus,
  CHARGE_LINE_TYPES,
  createCall,
  getCallDetail,
  INVOICE_STATUSES,
  listCalls,
  listRates,
  MATERIAL_STATUSES,
  PAYMENT_STATUSES,
  recordApproval,
  saveBilling,
  saveCharges,
  saveDefaultTaxRate,
  saveRate,
  scheduleCall,
  suggestEngineers,
  updateCall,
  canOnCall,
  getCall,
  leaveCall, rescheduleHistory } from './calls/calls.service.js';
import { listMine, markRead, myDevices, pushPublicKey, subscribe, unsubscribe, notify } from './notifications/notifications.service.js';
import { createCategory, getCategory, listCategories, updateCategory } from './ticket-categories/ticket-categories.service.js';
import { createEngineer, getEngineerDetail, listEngineers, removeEngineer, updateEngineer, userOptions } from './engineers/engineers.service.js';
import { createSkill, listSkills, updateSkill } from './engineers/skills.service.js';
import { assetsOfSite, createAsset, getAssetDetail, listAssets, removeAsset, todayIn, updateAsset } from './assets/assets.service.js';
import {
  contractsForAsset,
  createContract,
  getContractDetail,
  linkMatchingAssets,
  listContracts,
  removeContract,
  renewContract,
  updateContract,
} from './amc/amc.service.js';
import type { FetchFn } from './erpnext/client.js';
import { runoStatus } from './runo/status.js';
import fs from 'node:fs';
import path from 'node:path';
import { getRunoSummary, listRunoCalls, listRunoMappings, upsertRunoCallWorkflow } from './runo/queries.js';
import { getRunoDirectoryStats, listEligibleHelpdeskUsers, listRunoUserDirectory, syncRunoUserDirectory, upsertRunoUserMapping } from './runo/directory.js';
import { createDatabase } from './db/client.js';
import { SharedRunoBudget } from './runo/budget.js';
import { assertConnectedLiveBudgetDatabase, assertLiveBudgetDatabase, CANONICAL_RUNO_ACCOUNT_KEY } from './runo/budget-db.js';
import { createLiveRunoClient } from './runo/transport.js';
import { latestSyncLog, runErpnextSync } from './erpnext/sync.js';
import { listSyncLogs, syncSummary } from './erpnext/sync-log.js';
import { retrySync, runSync } from './erpnext/sync-runner.js';
import { getWoSettings, initialConfirm, initialPreview, initialPreviewCsv, prepareErpnext, prepareInfo, retryFailed, retryTicket, reviewConflict, runWoSync, saveWoSettings, ticketSyncInfo, woHealth, woLog } from './erpnext/wo-sync.js';
import { activeOptions, addOption, allOptions, deleteOption, listOptionSetup, reorderOptions, updateOption } from './options/options.service.js';
import { HttpError, invalid, notFound } from './lib/errors.js';
import { GEOFENCE_DEFAULT, INDIAN_STATES } from './sites/constants.js';
import { createZone, listZones, removeZone, updateZone } from './zones/zones.service.js';
import { createSite, getSite, listSites, removeSite, updateSite } from './sites/sites.service.js';

/** Route ids must be positive whole numbers; anything else is "not found". */
function id(req: Request, name: string, what: string): number {
  const value = req.params[name];
  if (typeof value !== 'string' || !/^\d{1,15}$/.test(value)) throw notFound(what);
  return Number(value);
}

const loginSchema = z.object({ username: z.string().trim().min(1).max(200), password: z.string().min(1).max(200), remember: z.boolean().optional() });

const listQuerySchema = z.object({
  q: z.string().max(100).optional(),
  status: z.enum(CUSTOMER_STATUSES).optional().or(z.literal('').transform(() => undefined)),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});

const siteListSchema = z.object({
  q: z.string().max(100).optional(),
  zoneId: z.coerce.number().int().positive().optional().or(z.literal('').transform(() => undefined)),
  status: z.enum(SITE_STATUSES).optional().or(z.literal('').transform(() => undefined)),
  customerId: z.coerce.number().int().positive().optional().or(z.literal('').transform(() => undefined)),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});

const optionalId = z.coerce.number().int().positive().optional().or(z.literal('').transform(() => undefined));

const assetListSchema = z.object({
  q: z.string().max(100).optional(),
  customerId: optionalId,
  siteId: optionalId,
  category: z.string().max(60).optional().or(z.literal('').transform(() => undefined)),
  status: z.string().max(60).optional().or(z.literal('').transform(() => undefined)),
  warranty: z.enum(['in', 'expired', 'none']).optional().or(z.literal('').transform(() => undefined)),
  amcId: optionalId,
  amc: z.enum(['yes', 'no']).optional().or(z.literal('').transform(() => undefined)),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});

const engineerListSchema = z.object({
  q: z.string().max(100).optional(),
  zoneId: optionalId,
  status: z.string().max(60).optional().or(z.literal('').transform(() => undefined)),
  skillId: optionalId,
  canLead: z.enum(['yes', 'no']).optional().or(z.literal('').transform(() => undefined)),
  page: z.coerce.number().int().min(1).max(100_000).default(1),
});

const badQuery = (error: z.ZodError) =>
  invalid(Object.fromEntries(error.issues.map((i) => [String(i.path[0]), 'Invalid value.'])));

export function apiRoutes(
  db: Db,
  config: Config,
  erpnextFetch?: FetchFn,
  erpnextSleep?: (ms: number) => Promise<void>,
  routingFetch?: RoutingFetch,
  lystlocFetch?: LystlocFetch,
) {
  const api = Router();
  configureFeedback(config.sessionSecret);
  const mapsDeps = { db, config, routingFetch };
  // Links sent to customers: PUBLIC_URL, else the address this request came to
  const baseUrl = (req: Request) => config.maps.publicUrl || `${req.protocol}://${req.get('host')}`;

  // --- Public links (no login): customer shares site location / tracks the engineer ---------
  const publicLimit = rateLimit(120, 10 * 60_000);
  api.get('/public/site-location/:token', publicLimit, async (req, res) => {
    res.json(await publicLocationRequest(db, String(req.params.token)));
  });
  api.post('/public/site-location/:token', rateLimit(10, 60 * 60_000), async (req, res) => {
    res.json(await submitPublicLocation(db, String(req.params.token), req.body));
  });
  // Customer feedback form (link sent on WhatsApp once the ticket is resolved)
  api.get('/public/feedback/:token', publicLimit, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Robots-Tag', 'noindex');
    res.json(await publicForm(db, String(req.params.token)));
  });
  api.post('/public/feedback/:token', rateLimit(10, 60 * 60_000), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await publicSubmit(db, String(req.params.token), req.body));
  });
  // Map tile settings (also for the customer pages, so no login)
  // Company name, colour and logo: also for the login page
  api.get('/public/branding', publicLimit, async (_req, res) => {
    res.setHeader('Cache-Control', 'no-cache');
    res.json(await getBranding(db));
  });
  api.get('/public/branding/logo/:kind', async (req, res) => {
    const img = await logoImage(db, String(req.params.kind));
    if (!img) throw notFound('Logo');
    res.setHeader('Content-Type', img.type);
    res.setHeader('Cache-Control', 'public, max-age=31536000, immutable'); // the URL changes with the logo
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; style-src 'unsafe-inline'; sandbox");
    res.send(img.bytes);
  });
  api.get('/public/map-config', (_req, res) => {
    res.setHeader('Cache-Control', 'public, max-age=300');
    res.json(config.tiles);
  });
  api.get('/public/track/:token', publicLimit, async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await publicTrack(mapsDeps, String(req.params.token)));
  });

  // --- Lystloc (or another tracker) pushes engineer positions with an API key -------------
  api.post('/integrations/locations', rateLimit(600, 60 * 60_000), async (req, res) => {
    if (!config.maps.locationApiKey) throw new HttpError(404, 'Not found.');
    if (!apiKeyMatches(req.get('X-Api-Key'), config.maps.locationApiKey)) throw new HttpError(401, 'Wrong or missing X-Api-Key.');
    res.json(await ingestPushedLocations(db, req.body));
  });

  // --- Lystloc check-ins pushed in (same API key as locations) -------------------------
  api.post('/integrations/lystloc/events', rateLimit(600, 60 * 60_000), async (req, res) => {
    if (!config.maps.locationApiKey) throw new HttpError(404, 'Not found.');
    if (!apiKeyMatches(req.get('X-Api-Key'), config.maps.locationApiKey)) throw new HttpError(401, 'Wrong or missing X-Api-Key.');
    res.json(await ingestPushedCheckins(db, req.body, config.timezone));
  });

  // --- Login (open) -------------------------------------------------------
  // What the login screen may offer (only what the server really supports)
  api.get('/auth/options', publicLimit, (_req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ passwordReset: resetAvailable(config.maps.publicUrl), signup: false, providers: [] as string[] });
  });

  api.post('/auth/login', rateLimit(40, 15 * 60_000), async (req, res) => {
    const parsed = loginSchema.safeParse(req.body);
    if (!parsed.success) throw new HttpError(400, 'Enter your username or email and your password.');
    const { username, password, remember } = parsed.data;
    checkLock(username);

    const result = await checkCredentials(db, username, password);
    if (result.status === 'bad') {
      recordFail(username);
      throw new HttpError(401, 'Username or password is wrong.');
    }
    clearFails(username);
    if (result.status !== 'ok') throw new HttpError(403, 'This account is disabled. Contact your administrator.', undefined, { reason: 'disabled' });
    const user = result.user;
    const access = await loadAccess(db, user);
    if (!access.roles.length) throw new HttpError(403, 'Your account is waiting for access: no role has been given yet. Ask an Admin to give you a role.', undefined, { reason: 'pending' });

    // New session id on login, so an old cookie can never be reused
    await new Promise<void>((resolve, reject) => req.session.regenerate((err) => (err ? reject(err) : resolve())));
    req.session.userId = user.id;
    // Remember me: stay signed in on this device for 30 days of inactivity (otherwise 8 hours)
    if (remember) req.session.cookie.maxAge = 30 * 24 * 60 * 60 * 1000;
    const [eng] = await db.select({ id: engineers.id }).from(engineers).where(and(eq(engineers.userId, user.id), isNull(engineers.deletedAt))).limit(1);
    res.json({ user: { ...toPublicUser(user, access), engineerId: eng?.id ?? null } });
  });

  // Forgot / reset password (open, rate-limited; the answer never tells whether an email exists)
  api.post('/auth/forgot', rateLimit(10, 15 * 60_000), async (req, res) => {
    const b = await getBranding(db);
    await requestReset(db, (req.body as { email?: unknown } | undefined)?.email, config.maps.publicUrl, { appName: b.appName, companyName: b.companyName }, req.ip ?? '');
    res.json({ ok: true, message: 'If that email belongs to an active login, a reset link is on its way. It works for 30 minutes.' });
  });
  api.post('/auth/reset/check', rateLimit(30, 15 * 60_000), async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await checkReset(db, (req.body as { token?: unknown } | undefined)?.token));
  });
  api.post('/auth/reset', rateLimit(10, 15 * 60_000), async (req, res) => {
    const b = (req.body ?? {}) as { token?: unknown; password?: unknown; confirm?: unknown };
    res.json(await doReset(db, b.token, b.password, b.confirm));
  });

  api.post('/auth/logout', (req, res) => {
    req.session.destroy(() => {
      res.clearCookie('hdp.sid', { httpOnly: true, sameSite: 'lax', secure: config.cookieSecure, path: '/' });
      res.json({ ok: true });
    });
  });

  // --- Everything below needs a login ------------------------------------
  api.use(requireLogin(db));

  api.get('/auth/me', async (req, res) => {
    const [eng] = await db.select({ id: engineers.id }).from(engineers).where(and(eq(engineers.userId, req.user!.id), isNull(engineers.deletedAt))).limit(1);
    res.json({ user: { ...toPublicUser(req.user!, req.access!), engineerId: eng?.id ?? null } });
  });

  api.post('/auth/password', async (req, res) => {
    await changeOwnPassword(db, req.user!, req.body, checkPassword);
    res.json({ ok: true });
  });

  const serialDeps = () => ({ erp: config.erpnext, fetchFn: erpnextFetch, sleep: erpnextSleep, today: today() });

  // 1.13 Permissions: every route maps to a document type and an action (Role Permission Manager).
  // Ticket and file rules that depend on the record (own / assigned) are checked in the services.
  const W = { POST: 'create', PUT: 'write', DELETE: 'delete' } as const;
  const RULES: [RegExp, Doctype, Partial<Record<string, Action>>][] = [
    [/^\/runo(\/|$)/, 'Call Management', { GET: 'read', PUT: 'write', POST: 'write', PATCH: 'write', DELETE: 'write' }],
    [/^\/sync\/(logs|summary|run)/, 'Sync Log', { GET: 'read', POST: 'sync' }],
    [/^\/erp-wo-sync(\/|$)/, 'Sync Log', { GET: 'read', POST: 'sync', PUT: 'sync' }],
    [/^\/serials/, 'Serial Number', { GET: 'read', POST: 'sync' }], // export / print / refresh: checked below
    [/^\/sync\//, 'Customer', { GET: 'read', POST: 'sync' }],
    [/^\/holidays\/sync-erpnext$/, 'Holiday', { POST: 'sync' }],
    [/^\/customers\/\d+\/contacts\/\d+\/primary$/, 'Contact', { POST: 'write' }],
    [/^\/customers\/\d+\/contacts/, 'Contact', { GET: 'read', ...W }],
    [/^\/customers\/\d+\/sites\/\d+\/assets$/, 'Asset', { GET: 'read' }],
    [/^\/customers\/\d+\/sites\/\d+\/location-request$/, 'Site', { POST: 'write' }],
    [/^\/customers\/\d+\/sites\/\d+\/floors/, 'Site', { GET: 'read', POST: 'write', PUT: 'write', DELETE: 'write' }],
    [/^\/projects\/sync$/, 'Project', { POST: 'sync' }],
    [/^\/projects\/\d+\/(dashboard|analysis)/, 'Project', { GET: 'report' }],
    [/^\/projects(\/|$)/, 'Project', { GET: 'read' }],
    [/^\/feedback\/export/, 'Customer Feedback', { GET: 'export' }],
    [/^\/feedback(\/|$)/, 'Customer Feedback', { GET: 'read' }],
    [/^\/settings\/feedback$/, 'Customer Feedback', { GET: 'read' }], // PUT: settings, checked in the service
    [/^\/settings\/repeat-rules$/, 'Ticket', { GET: 'read' }], // PUT: Admin, checked below
    [/^\/customers\/\d+\/(sites|sites\/\d+)$/, 'Site', { GET: 'read', ...W }],
    [/^\/customers\/\d+\/assets/, 'Asset', { GET: 'read', ...W }],
    [/^\/customers\/\d+\/amc\/\d+\/(renew|link-assets)$/, 'AMC Contract', { POST: 'write' }],
    [/^\/customers\/\d+\/(amc|amc-options)/, 'AMC Contract', { GET: 'read', ...W }],
    [/^\/customers/, 'Customer', { GET: 'read' }],
    [/^\/sites/, 'Site', { GET: 'read' }],
    [/^\/assets/, 'Asset', { GET: 'read' }],
    [/^\/zones/, 'Zone', { GET: 'read', ...W }],
    [/^\/engineers/, 'Engineer', { GET: 'read', ...W }],
    [/^\/skills/, 'Skill', { GET: 'read', ...W }],
    [/^\/ticket-categories/, 'Ticket Category', { GET: 'read', ...W }],
    [/^\/(sla-policies|sla\/)/, 'SLA Policy', { GET: 'read', ...W }],
    [/^\/(business-hours|holidays)/, 'Holiday', { GET: 'read', ...W, PUT: 'write' }],
    [/^\/tickets\/(find-customer|coverage)$/, 'Ticket', { GET: 'create', POST: 'create' }],
    [/^\/tickets\/history$/, 'Ticket', { GET: 'read' }],
    [/^\/recommendations\/engineers$/, 'Service Call', { GET: 'assign' }],
    [/^\/settings\/recommendation$/, 'Service Call', { GET: 'assign' }], // PUT: Admin, checked below
    [/^\/tickets$/, 'Ticket', { GET: 'read', POST: 'create' }],
    [/^\/tickets\/\d+/, 'Ticket', { GET: 'read' }], // record rules in the service
    [/^\/calls$/, 'Service Call', { GET: 'read', POST: 'create' }],
    [/^\/calls\//, 'Service Call', { GET: 'read' }], // record rules in the service
    [/^\/rate-card/, 'Rate Card', { GET: 'read', POST: 'write', PUT: 'write' }],
    [/^\/travel\/claims\/decide$/, 'Travel Allowance', { POST: 'approve' }],
    [/^\/travel\/claims/, 'Travel Allowance', { GET: 'read', POST: 'write', PUT: 'write' }],
    [/^\/travel\/settings/, 'Travel Allowance', { GET: 'read' }], // PUT: Admin, checked below
    [/^\/live\//, 'Live Location', { GET: 'read' }],
    [/^\/lystloc\/attendance/, 'Attendance', { GET: 'read', POST: 'read' }],
    [/^\/lystloc\/live/, 'Live Location', { GET: 'read', POST: 'read' }],
    [/^\/lystloc\/customers/, 'Customer', { GET: 'read' }], // link to site / refresh: checked below
    [/^\/lystloc\/staff/, 'Engineer', { GET: 'read', PUT: 'write' }],
    [/^\/users/, 'User', { GET: 'read', POST: 'write', PUT: 'write' }],
    [/^\/options/, 'Dropdown Option', { GET: 'read', POST: 'write', PUT: 'write', DELETE: 'write' }],
    [/^\/(roles|role-profiles|permissions)/, 'Role', { GET: 'read', POST: 'write', PUT: 'write', DELETE: 'write' }],
  ];
  api.use((req, _res, next) => {
    if (req.path === '/auth/password' || req.path === '/auth/me' || req.path === '/meta' || req.path === '/user-options') return next();
    const rule = RULES.find(([re]) => re.test(req.path));
    if (!rule) return next(); // attachments: checked in the service
    const [, doctype, actions] = rule;
    const action = actions[req.method];
    if (!action) return next();
    if (req.path === '/users' && req.method === 'POST') {
      if (!can(req.access!, 'User', 'create')) refuse(req.access!, 'User', 'create');
      return next();
    }
    if (!can(req.access!, doctype, action)) refuse(req.access!, doctype, action);
    next();
  });

  // Permission levels: blank protected fields in answers, refuse changes to them
  api.use(fieldReadFilter());
  api.use(fieldWriteGuard(db));

  // Activity log (form sidebar): every successful change to a record, field by field
  api.use(auditMiddleware(db));

  api.get('/runo/status', async (req, res) => {
    if (!req.access!.isAdmin) { res.status(403).json({ error: 'Administrator access required.' }); return; }
    res.setHeader('Cache-Control', 'no-store');
    const base = runoStatus(config.runo);
    const stats = await getRunoDirectoryStats(db);
    const budgetDbUrl = (process.env.RUNO_BUDGET_DATABASE_URL ?? '').trim();
    const budgetConfigured = Boolean(budgetDbUrl);
    const reservedHeadroom = Math.max(config.runo.quotaHeadroom, Math.ceil(config.runo.dailyBudget * 0.1));
    const usableDailyQuota = Math.max(0, config.runo.dailyBudget - reservedHeadroom);

    let consumedLast24h: number | null = null;
    let remainingUsable: number | null = null;
    let activeCooldownUntil: string | null = null;
    let budgetTelemetryAvailable = false;

    if (budgetConfigured && config.runo.accountKey === CANONICAL_RUNO_ACCOUNT_KEY) {
      let bPool: ReturnType<typeof createDatabase>['pool'] | undefined;
      try {
        assertLiveBudgetDatabase(budgetDbUrl);
        bPool = createDatabase(budgetDbUrl).pool;
        const bRes = await bPool.query(
          `SELECT
             (SELECT count(*)::int FROM public.runo_api_reservations WHERE account_key = $1 AND reserved_at > clock_timestamp() - interval '24 hours') AS daily_used,
             (SELECT cooldown_until FROM public.runo_api_budget WHERE account_key = $1) AS cooldown_until,
             clock_timestamp() AS db_now`,
          [config.runo.accountKey],
        );
        const row = bRes.rows[0] as { daily_used?: number; cooldown_until?: Date | string | null; db_now?: Date | string } | undefined;
        consumedLast24h = Number(row?.daily_used ?? 0);
        remainingUsable = Math.max(0, usableDailyQuota - consumedLast24h);
        if (row?.cooldown_until && row?.db_now && new Date(row.cooldown_until) > new Date(row.db_now)) {
          activeCooldownUntil = new Date(row.cooldown_until).toISOString();
        }
        budgetTelemetryAvailable = true;
      } catch {
        budgetTelemetryAvailable = false;
      } finally {
        if (bPool) await bPool.end().catch(() => {});
      }
    }

    res.json({
      ...base,
      directorySyncEnabled: config.runo.enabled && budgetConfigured && config.runo.dailyBudget > 0,
      callLogImportEnabled: false,
      budgetConfigured,
      budgetTelemetryAvailable,
      dailyBudget: config.runo.dailyBudget,
      quotaHeadroom: config.runo.quotaHeadroom,
      reservedHeadroom,
      usableDailyQuota,
      consumedLast24h,
      remainingUsable,
      activeCooldownUntil,
      ...stats,
    });
  });

  api.get('/runo/calls', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const q = req.query as Record<string, string | undefined>;
    res.json(
      await listRunoCalls(db, { id: req.user!.id, isAdmin: req.access!.isAdmin, access: req.access! }, {
        search: q.search,
        direction: q.direction,
        matchStatus: q.matchStatus,
        followUpStatus: q.followUpStatus,
        runoUserId: q.runoUserId,
        fromDate: q.fromDate,
        toDate: q.toDate,
        page: q.page ? Number(q.page) : undefined,
        pageSize: q.pageSize ? Number(q.pageSize) : undefined,
      }),
    );
  });

  const runoWorkflowSchema = z.object({
    followUpStatus: z.enum(['none', 'pending', 'completed']).optional(),
    followUpAt: z.string().nullable().optional(),
    note: z.string().max(2000).optional(),
    linkedTicketId: z.number().int().positive().nullable().optional(),
    replaceLink: z.boolean().optional(),
  });

  api.put('/runo/calls/:callId/workflow', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const callId = Number(req.params.callId);
    const parsed = runoWorkflowSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid call workflow payload.');
    }
    if (parsed.data.linkedTicketId !== undefined && parsed.data.linkedTicketId !== null && !req.access!.isAdmin) {
      if (!can(req.access!, 'Ticket', 'read') && !can(req.access!, 'Ticket', 'create')) {
        throw new HttpError(403, 'You do not have permission to link Work Orders.');
      }
    }
    res.json(await upsertRunoCallWorkflow(db, { id: req.user!.id, isAdmin: req.access!.isAdmin, access: req.access! }, callId, parsed.data));
  });

  api.get('/runo/summary', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await getRunoSummary(db, { id: req.user!.id, isAdmin: req.access!.isAdmin }));
  });

  /** Strictly read-only isolated multi-date historical snapshots for the authenticated employee (zero DB writes, zero WO/follow-up links). */
  api.get('/runo/snapshot', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    // Verify current reviewed mapping exists in PostgreSQL (prevents stale snapshot access after revocation)
    const mapRes = await db.execute(
      sql`SELECT runo_user_id FROM runo_user_mappings WHERE user_id = ${req.user!.id} LIMIT 1`,
    );
    const mappedRow = mapRes.rows[0] as { runo_user_id?: string } | undefined;
    if (!mappedRow?.runo_user_id) {
      res.json({ available: false, isHistoricalSnapshot: true, items: [] });
      return;
    }

    const fromDate = typeof req.query.fromDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.fromDate) ? req.query.fromDate : undefined;
    const toDate = typeof req.query.toDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.toDate) ? req.query.toDate : undefined;
    const employeeName = req.user!.fullName || req.user!.username;

    const rawSnap = loadMultiDateSnapshots({
      userId: req.user!.id,
      runoUserId: mappedRow.runo_user_id,
      employeeName,
      fromDate,
      toDate,
    });
    res.json(
      await enrichSnapshotWithMatchingAndLinks(
        db,
        { id: req.user!.id, fullName: req.user!.fullName, username: req.user!.username },
        mappedRow.runo_user_id,
        rawSnap,
        { canReadCustomers: req.access!.isAdmin || can(req.access!, 'Customer', 'read') },
      ),
    );
  });

  // ---- Phase 9B: Auditable per-record manual customer associations for snapshots ----
  const snapshotLinkSchema = z.object({
    snapshotFingerprint: z.string().regex(/^[a-f0-9]{16,64}$/, 'Invalid snapshot reference.'),
    customerId: z.number().int().positive(),
    contactId: z.number().int().positive().nullable().optional(),
    reason: z.string().trim().min(1, 'Association reason is required.').max(500),
  });

  const snapshotUnlinkSchema = z.object({
    reason: z.string().trim().min(1, 'Unlink reason is required.').max(500),
  });

  api.put('/runo/snapshot-customer-links', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    if (!req.access!.isAdmin && !can(req.access!, 'Customer', 'read')) {
      throw new HttpError(403, 'Customer read permission is required to link customers.');
    }
    const parsed = snapshotLinkSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid customer association payload.');
    }
    res.json(
      await upsertSnapshotCustomerLink(
        db,
        { id: req.user!.id, fullName: req.user!.fullName, username: req.user!.username },
        parsed.data,
      ),
    );
  });

  api.delete('/runo/snapshot-customer-links/:fingerprint', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const fp = String(req.params.fingerprint ?? '');
    if (!/^[a-f0-9]{16,64}$/.test(fp)) {
      throw new HttpError(400, 'Invalid snapshot reference.');
    }
    const parsed = snapshotUnlinkSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Unlink reason is required.');
    }
    res.json(
      await unlinkSnapshotCustomerLink(
        db,
        { id: req.user!.id, fullName: req.user!.fullName, username: req.user!.username },
        fp,
        parsed.data.reason,
      ),
    );
  });

  api.get('/runo/snapshot-customer-links/audit', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const fp = typeof req.query.fingerprint === 'string' && /^[a-f0-9]{16,64}$/.test(req.query.fingerprint)
      ? req.query.fingerprint
      : undefined;
    res.json(
      await listSnapshotCustomerLinkAudit(
        db,
        { id: req.user!.id, fullName: req.user!.fullName, username: req.user!.username },
        fp,
      ),
    );
  });

  // ---- Phase 9A: Employee-scoped follow-ups for verified read-only historical snapshots ----
  const snapshotFollowUpCreateSchema = z.object({
    snapshotFingerprint: z.string().regex(/^[a-f0-9]{16,64}$/, 'Invalid snapshot reference.'),
    followUpAt: z.string().min(1),
    priority: z.enum(['low', 'medium', 'high', 'urgent']).default('medium'),
    note: z.string().max(2000).optional(),
  });

  const snapshotFollowUpPatchSchema = z.object({
    followUpStatus: z.enum(['pending', 'completed']).optional(),
    followUpAt: z.string().min(1).optional(),
    priority: z.enum(['low', 'medium', 'high', 'urgent']).optional(),
    note: z.string().max(2000).optional(),
  });

  api.get('/runo/snapshot-follow-ups', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await listSnapshotFollowUps(db, { id: req.user!.id, fullName: req.user!.fullName, username: req.user!.username }));
  });

  api.post('/runo/snapshot-follow-ups', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const parsed = snapshotFollowUpCreateSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid snapshot follow-up payload.');
    }
    const created = await createSnapshotFollowUp(
      db,
      { id: req.user!.id, fullName: req.user!.fullName, username: req.user!.username },
      parsed.data,
    );
    res.status(201).json(created);
  });

  api.patch('/runo/snapshot-follow-ups/:id', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const followUpId = id(req, 'id', 'Follow-up');
    const parsed = snapshotFollowUpPatchSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid follow-up update payload.');
    }
    res.json(
      await updateSnapshotFollowUp(
        db,
        { id: req.user!.id, fullName: req.user!.fullName, username: req.user!.username },
        followUpId,
        parsed.data,
      ),
    );
  });

  api.get('/runo/mappings', async (req, res) => {
    if (!req.access!.isAdmin) { res.status(403).json({ error: 'Administrator access required.' }); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ items: await listRunoMappings(db, { id: req.user!.id, isAdmin: req.access!.isAdmin }) });
  });

  api.get('/runo/directory', async (req, res) => {
    if (!req.access!.isAdmin) { res.status(403).json({ error: 'Administrator access required.' }); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ items: await listRunoUserDirectory(db) });
  });

  api.get('/runo/directory/candidates', async (req, res) => {
    if (!req.access!.isAdmin) { res.status(403).json({ error: 'Administrator access required.' }); return; }
    res.setHeader('Cache-Control', 'no-store');
    res.json({ items: await listEligibleHelpdeskUsers(db) });
  });

  let directorySyncInFlight = false;
  api.post('/runo/directory/sync', async (req, res) => {
    if (!req.access!.isAdmin) { res.status(403).json({ error: 'Administrator access required.' }); return; }
    res.setHeader('Cache-Control', 'no-store');
    if (directorySyncInFlight) {
      res.status(409).json({ error: 'Runo directory synchronization is already in progress.' });
      return;
    }
    if (!config.runo.enabled) {
      res.status(409).json({ error: 'Runo integration is disabled (RUNO_ENABLED=false). No external request was made.' });
      return;
    }
    const budgetDbUrl = (process.env.RUNO_BUDGET_DATABASE_URL ?? '').trim();
    if (!budgetDbUrl) {
      res.status(503).json({ error: 'RUNO_BUDGET_DATABASE_URL is not configured for this session. No external request was made.' });
      return;
    }
    directorySyncInFlight = true;
    let budgetPool: ReturnType<typeof createDatabase>['pool'] | undefined;
    try {
      assertLiveBudgetDatabase(budgetDbUrl);
      if (config.runo.accountKey !== CANONICAL_RUNO_ACCOUNT_KEY) {
        res.status(400).json({ error: `RUNO_ACCOUNT_KEY must match "${CANONICAL_RUNO_ACCOUNT_KEY}".` });
        return;
      }
      if (config.runo.dailyBudget <= 0) {
        res.status(409).json({ error: 'RUNO_DAILY_REQUEST_BUDGET is 0; no external request was made.' });
        return;
      }
      budgetPool = createDatabase(budgetDbUrl).pool;
      await assertConnectedLiveBudgetDatabase(budgetPool, budgetDbUrl);
      const budget = new SharedRunoBudget(
        budgetPool,
        config.runo.accountKey,
        config.runo.dailyBudget,
        config.runo.quotaHeadroom,
        Math.min(config.runo.burstBudget, 10),
      );
      const client = createLiveRunoClient(
        { ...config.runo, timeoutSeconds: Math.min(config.runo.timeoutSeconds, 15) },
        budget,
        { authHeaderName: 'Auth-Key', maxAttempts: 1 },
      );
      const directory = await client.users();
      const result = await syncRunoUserDirectory(db, directory);
      res.json({ ok: true, requestsUsed: 1, upserted: result.upserted, syncedAt: result.syncedAt });
    } catch (err) {
      res.status(502).json({ error: err instanceof Error ? err.message : 'Runo directory synchronization failed.' });
    } finally {
      if (budgetPool) await budgetPool.end().catch(() => {});
      directorySyncInFlight = false;
    }
  });

  const runoMappingSchema = z.object({
    userId: z.number().int().positive().nullable().optional(),
    engineerId: z.number().int().positive().nullable().optional(),
    overwrite: z.boolean().optional(),
  });

  api.put('/runo/mappings/:runoUserId', async (req, res) => {
    if (!req.access!.isAdmin) { res.status(403).json({ error: 'Administrator access required.' }); return; }
    res.setHeader('Cache-Control', 'no-store');
    const parsed = runoMappingSchema.safeParse(req.body ?? {});
    if (!parsed.success) {
      throw new HttpError(400, parsed.error.issues[0]?.message ?? 'Invalid mapping payload.');
    }
    res.json(await upsertRunoUserMapping(db, String(req.params.runoUserId), parsed.data, req.user!.id));
  });

  // Form sidebar on every record page: Assigned To, files, comments, activity
  const recKey = (req: Request) => {
    const k = String(req.params.recordKey);
    if (!isRecordKey(k)) throw new HttpError(404, 'Not found.');
    return k;
  };
  const recViewer = (req: Request) => ({ userId: req.user!.id, access: req.access! });
  api.get('/records/assignable-users', async (_req, res) => {
    res.json(await assignableUsers(db));
  });
  api.get('/records/:recordKey/:recordId/sidebar', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await sidebar(db, recKey(req), Number(req.params.recordId), recViewer(req)));
  });
  api.post('/records/:recordKey/:recordId/assign', async (req, res) => {
    res.json(await assign(db, recKey(req), Number(req.params.recordId), req.body, recViewer(req)));
  });
  api.delete('/records/:recordKey/:recordId/assign/:userId', async (req, res) => {
    await unassign(db, recKey(req), Number(req.params.recordId), Number(req.params.userId), recViewer(req));
    res.status(204).end();
  });
  api.post('/records/:recordKey/:recordId/comments', async (req, res) => {
    res.status(201).json(await addComment(db, recKey(req), Number(req.params.recordId), req.body, recViewer(req)));
  });
  api.put('/records/:recordKey/:recordId/comments/:commentId', async (req, res) => {
    res.json(await editComment(db, recKey(req), Number(req.params.recordId), Number(req.params.commentId), req.body, recViewer(req)));
  });
  api.delete('/records/:recordKey/:recordId/comments/:commentId', async (req, res) => {
    await deleteComment(db, recKey(req), Number(req.params.recordId), Number(req.params.commentId), recViewer(req));
    res.status(204).end();
  });

  // Module guides (help box) and breadcrumb names: any logged-in user; editing: Admin (checked in the service)
  const gctx = (req: Request) => ({ userId: req.user!.id, access: req.access! });
  api.get('/guides', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await myGuides(db, gctx(req)));
  });
  api.put('/guides/prefs/:key', async (req, res) => {
    res.json(await savePref(db, String(req.params.key), req.body, gctx(req)));
  });
  api.get('/nav-names', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await navNames(db, req.query as Record<string, unknown>, gctx(req)));
  });
  api.get('/settings/guides', async (req, res) => {
    res.json(await adminGuides(db, gctx(req)));
  });
  api.put('/settings/guides', async (req, res) => {
    res.json(await saveGlobal(db, req.body, gctx(req)));
  });
  api.put('/settings/guides/:key', async (req, res) => {
    res.json(await saveGuide(db, String(req.params.key), req.body, gctx(req)));
  });
  api.post('/settings/guides/:key/restore', async (req, res) => {
    res.json(await restoreGuide(db, String(req.params.key), gctx(req)));
  });
  api.post('/settings/guides/reset-prefs', async (req, res) => {
    res.json(await resetPrefs(db, req.body, gctx(req)));
  });

  // ERPNext Projects (read-only copy) and the Project 360° dashboard
  const d360 = (req: Request) => ({ userId: req.user!.id, access: req.access!, timezone: config.timezone, erpUrl: config.erpnext.url });
  const projCtx = (req: Request) => ({ userId: req.user!.id, access: req.access!, timezone: config.timezone });
  api.get('/projects', async (req, res) => {
    res.json(await listProjects(db, req.query as Record<string, unknown>, projCtx(req)));
  });
  api.get('/projects/search', async (req, res) => {
    res.json(await searchProjects(db, req.query as Record<string, unknown>, projCtx(req), { config, fetchFn: erpnextFetch }));
  });
  api.post('/projects/sync', async (req, res) => {
    res.json(await syncProjectsNow(db, config, projCtx(req), erpnextFetch));
  });
  api.get('/projects/:projectId/dashboard', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await project360(db, Number(req.params.projectId), req.query as Record<string, unknown>, d360(req)));
  });
  api.get('/projects/:projectId/dashboard/timeline', async (req, res) => {
    res.json(await projectTimeline(db, Number(req.params.projectId), req.query as Record<string, unknown>, d360(req)));
  });
  api.get('/projects/:projectId/analysis', async (req, res) => {
    res.json(await projectAnalysis(db, Number(req.params.projectId), req.query as Record<string, unknown>, d360(req)));
  });
  api.get('/settings/projects', async (_req, res) => {
    res.json(await projectSettings(db));
  });
  api.put('/settings/projects', async (req, res) => {
    res.json(await saveProjectSettings(db, req.body, { access: req.access! }));
  });

  // 360° dashboards (Customer; Engineer and User follow)
  api.get('/customers/:customerId/dashboard', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await customer360(db, Number(req.params.customerId), req.query as Record<string, unknown>, d360(req)));
  });
  api.get('/customers/:customerId/dashboard/timeline', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await customerTimeline(db, Number(req.params.customerId), req.query as Record<string, unknown>, d360(req)));
  });

  // Home dashboards
  const dashCtx = (req: Request) => ({ userId: req.user!.id, access: req.access!, timezone: config.timezone });
  api.get('/dashboard', async (req, res) => {
    res.json({ dashboards: dashboardsFor(req.access!) });
  });
  // Home command centre (filters: from, to, customerId, engineerId, priority, status, callType)
  api.get('/dashboard-command', async (req, res) => {
    if (!dashboardsFor(req.access!).some((d) => d.key === 'home')) throw new HttpError(403, 'No access.');
    res.setHeader('Cache-Control', 'no-store');
    res.json(await commandCentre(db, dashCtx(req), req.query as Record<string, unknown>));
  });
  api.get('/dashboard/:key', async (req, res) => {
    const key = String(req.params.key);
    checkKey(key);
    const month = typeof req.query.month === 'string' ? req.query.month : undefined;
    res.setHeader('Cache-Control', 'no-store');
    if (key === 'home') {
      if (!dashboardsFor(req.access!).some((d) => d.key === 'home')) throw new HttpError(403, 'No access.');
      return res.json(await homeDashboard(db, dashCtx(req), month));
    }
    if (key === 'calls') return res.json(await callsDashboard(db, dashCtx(req)));
    if (key === 'tickets') return res.json(await ticketsDashboard(db, dashCtx(req), month));
    if (key === 'amc') return res.json(await amcDashboard(db, dashCtx(req)));
    return res.json(await engineersDashboard(db, dashCtx(req), month));
  });

  // 1.13 Users (Admin only)
  api.get('/users', async (_req, res) => {
    res.json(await listUsers(db));
  });
  api.post('/users', async (req, res) => {
    const u = await createUser(db, req.body, req.user!);
    await audit(db, pctx(req), { action: 'User access changed', targetType: 'User', target: u.username, previous: null, next: { roles: await roleNames(u.id), isActive: u.isActive } });
    res.status(201).json(u);
  });
  api.put('/users/:userId', async (req, res) => {
    const uid = id(req, 'userId', 'User');
    const [b] = await db.select({ isActive: users.isActive, profile: users.roleProfileId }).from(users).where(eq(users.id, uid)).limit(1);
    const before = { roles: await roleNames(uid), isActive: b?.isActive, roleProfileId: b?.profile ?? null };
    const u = await updateUser(db, uid, req.body, req.user!);
    const [a] = await db.select({ isActive: users.isActive, profile: users.roleProfileId }).from(users).where(eq(users.id, uid)).limit(1);
    const after = { roles: await roleNames(uid), isActive: a?.isActive, roleProfileId: a?.profile ?? null };
    if (JSON.stringify(before) !== JSON.stringify(after)) await audit(db, pctx(req), { action: 'User access changed', targetType: 'User', target: u.username, previous: before, next: after });
    res.json(u);
  });
  // Roles, role profiles, Role Permission Manager (changes go to the permission audit log)
  const pctx = (req: Request): PermCtx => ({ userId: req.user!.id, access: req.access!, ip: req.ip ?? '' });
  const roleNames = async (userId: number) =>
    (await db.select({ n: roles.name }).from(userRoles).innerJoin(roles, eq(roles.id, userRoles.roleId)).where(eq(userRoles.userId, userId))).map((r) => r.n).sort();
  api.get('/roles', async (_req, res) => {
    res.json(await listRoles(db));
  });
  api.post('/roles', async (req, res) => {
    const r = await createRole(db, req.body);
    await audit(db, pctx(req), { action: 'Role created', targetType: 'Role', target: r.name, next: { name: r.name, description: r.description, isActive: r.isActive } });
    res.status(201).json(r);
  });
  api.put('/roles/:roleId', async (req, res) => {
    const before = (await listRoles(db)).find((r) => r.id === id(req, 'roleId', 'Role'));
    const r = await updateRole(db, id(req, 'roleId', 'Role'), req.body);
    await audit(db, pctx(req), { action: 'Role modified', targetType: 'Role', target: r.name, previous: before ? { name: before.name, description: before.description, isActive: before.isActive } : null, next: { name: r.name, description: r.description, isActive: r.isActive } });
    res.json(r);
  });
  api.delete('/roles/:roleId', async (req, res) => {
    const before = (await listRoles(db)).find((r) => r.id === id(req, 'roleId', 'Role'));
    await deleteRole(db, id(req, 'roleId', 'Role'));
    await audit(db, pctx(req), { action: 'Role deleted', targetType: 'Role', target: before?.name ?? '', previous: before ? { name: before.name } : null });
    res.status(204).end();
  });
  api.get('/role-profiles', async (_req, res) => {
    res.json(await listProfiles(db));
  });
  api.post('/role-profiles', async (req, res) => {
    const p = await saveProfile(db, req.body);
    await audit(db, pctx(req), { action: 'Role profile created', targetType: 'Role profile', target: p.name, next: { roleIds: p.roleIds } });
    res.status(201).json(p);
  });
  api.put('/role-profiles/:profileId', async (req, res) => {
    const before = (await listProfiles(db)).find((p) => p.id === id(req, 'profileId', 'Role profile'));
    // Editing a profile must not leave the app without an Admin
    const p = await saveProfile(db, req.body, id(req, 'profileId', 'Role profile'), () => assertAdminLeft(db));
    await audit(db, pctx(req), { action: 'Role profile modified', targetType: 'Role profile', target: p.name, previous: before ? { roleIds: before.roleIds } : null, next: { roleIds: p.roleIds } });
    res.json(p);
  });
  api.delete('/role-profiles/:profileId', async (req, res) => {
    await deleteProfile(db, id(req, 'profileId', 'Role profile'));
    await audit(db, pctx(req), { action: 'Role profile deleted', targetType: 'Role profile', target: String(req.params.profileId) });
    res.status(204).end();
  });
  api.get('/permissions/doctypes', async (_req, res) => {
    res.json((await permMeta(db)).doctypes.map((d) => ({ name: d.name, actions: [...d.standard.map((k) => ({ key: k })), ...d.workflow], owner: d.owner, note: d.note })));
  });
  api.get('/permissions/meta', async (_req, res) => {
    res.json(await permMeta(db));
  });
  api.get('/permissions/audit', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await auditLog(db, req.query));
  });
  api.get('/permissions/restore-preview', async (req, res) => {
    res.json(await restorePreview(db, req.query));
  });
  api.post('/permissions/restore', async (req, res) => {
    res.json(await restoreDefaults(db, req.body, pctx(req)));
  });
  api.get('/permissions/snapshots', async (_req, res) => {
    res.json(await listSnapshots(db));
  });
  api.post('/permissions/snapshots', async (req, res) => {
    res.status(201).json(await takeSnapshot(db, req.body, pctx(req)));
  });
  api.get('/permissions/snapshots/:snapshotId/preview', async (req, res) => {
    res.json(await rollbackPreview(db, id(req, 'snapshotId', 'Snapshot')));
  });
  api.post('/permissions/snapshots/:snapshotId/rollback', async (req, res) => {
    res.json(await rollback(db, id(req, 'snapshotId', 'Snapshot'), req.body, pctx(req)));
  });
  api.put('/permissions/levels', async (req, res) => {
    res.json(await saveLevel(db, req.body, pctx(req)));
  });
  api.put('/permissions/fields', async (req, res) => {
    res.json(await setFieldLevel(db, req.body, pctx(req)));
  });
  api.get('/permissions', async (req, res) => {
    const roleId = req.query.roleId ? Number(req.query.roleId) : undefined;
    const str = (k: string) => (typeof req.query[k] === 'string' && req.query[k] ? String(req.query[k]) : undefined);
    res.json(await listRules(db, { doctype: str('doctype'), module: str('module'), roleId: Number.isInteger(roleId) ? roleId : undefined }));
  });
  api.put('/permissions', async (req, res) => {
    res.json(await saveLevel0(db, req.body, pctx(req)));
  });
  api.post('/permissions/rules', async (req, res) => {
    res.status(201).json(await addRule(db, req.body, pctx(req)));
  });
  api.put('/permissions/rules/:ruleId', async (req, res) => {
    res.json(await updateRule(db, id(req, 'ruleId', 'Permission rule'), req.body, pctx(req)));
  });
  api.delete('/permissions/rules/:ruleId', async (req, res) => {
    await deleteRule(db, id(req, 'ruleId', 'Permission rule'), req.body, pctx(req));
    res.status(204).end();
  });

  api.post('/users/:userId/password', async (req, res) => {
    await resetPassword(db, id(req, 'userId', 'User'), req.body);
    res.json({ ok: true });
  });

  // 1.1 Customer (parent): read-only
  api.get('/customers', async (req, res) => {
    const parsed = listQuerySchema.safeParse(req.query);
    if (!parsed.success) throw badQuery(parsed.error);
    res.json(await listCustomers(db, { ...parsed.data, pageSize: 25 }));
  });

  api.get('/customers/:customerId', async (req, res) => {
    res.json(await getCustomerWithContacts(db, id(req, 'customerId', 'Customer')));
  });

  api.post('/sync/erpnext', async (req, res) => {
    const result = await runErpnextSync(db, config.erpnext, { trigger: 'manual', by: req.user!.id }, erpnextFetch, erpnextSleep);
    if (!result.configured) {
      throw new HttpError(400, 'ERPNext is not configured. Add ERPNEXT_API_KEY and ERPNEXT_API_SECRET to .env.');
    }
    res.json(result);
  });

  // Sync Log: every ERPNext run, what failed, retry
  const syncDeps = { db, config, fetchFn: erpnextFetch, sleep: erpnextSleep };
  api.get('/sync/summary', async (_req, res) => {
    res.json({ entities: await syncSummary(db) });
  });
  api.get('/sync/logs', async (req, res) => {
    const q = req.query as Record<string, string | undefined>;
    res.json(await listSyncLogs(db, {
      entity: q.entity || undefined,
      status: ['running', 'success', 'failed'].includes(q.status ?? '') ? q.status : undefined,
      page: Number(q.page) || 1,
      pageSize: Number(q.pageSize) || 50,
    }));
  });
  api.post('/sync/run', async (req, res) => {
    res.json(await runSync(syncDeps, req.body, { trigger: 'manual', by: req.user!.id }));
  });
  api.post('/sync/logs/:logId/retry', async (req, res) => {
    res.json(await retrySync(syncDeps, id(req, 'logId', 'Sync run'), req.user!.id));
  });

  api.get('/sync/erpnext/latest', async (_req, res) => {
    res.json({ customers: await latestSyncLog(db, 'customers'), contacts: await latestSyncLog(db, 'contacts') });
  });

  // 1.2 Contact (child): always inside its customer
  api.post('/customers/:customerId/contacts', async (req, res) => {
    const contact = await createContact(db, id(req, 'customerId', 'Customer'), req.body, req.user!.id);
    res.status(201).json(contact);
  });

  api.put('/customers/:customerId/contacts/:contactId', async (req, res) => {
    const contact = await updateContact(
      db,
      id(req, 'customerId', 'Customer'),
      id(req, 'contactId', 'Contact'),
      req.body,
      req.user!.id,
    );
    res.json(contact);
  });

  api.delete('/customers/:customerId/contacts/:contactId', async (req, res) => {
    await removeContact(db, id(req, 'customerId', 'Customer'), id(req, 'contactId', 'Contact'), req.user!.id);
    res.status(204).end();
  });

  api.post('/customers/:customerId/contacts/:contactId/primary', async (req, res) => {
    res.json(await makePrimary(db, id(req, 'customerId', 'Customer'), id(req, 'contactId', 'Contact'), req.user!.id));
  });

  // Lists the screens need for drop-downs
  // --- Company & branding (Admin), global search ----------------------------------------
  const adminOnly = (req: Request) => {
    if (!req.access!.isAdmin) throw new HttpError(403, 'Only an Admin can change company settings.');
  };
  api.get('/settings/company', async (req, res) => {
    adminOnly(req);
    res.json(await getCompany(db));
  });
  api.put('/settings/company', async (req, res) => {
    adminOnly(req);
    res.json(await saveCompany(db, req.body));
  });
  api.put('/settings/company/logo/:kind', async (req, res) => {
    adminOnly(req);
    res.json(await saveLogo(db, String(req.params.kind), req.body));
  });
  api.get('/search', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await globalSearch(db, req.access!, typeof req.query.q === 'string' ? req.query.q : ''));
  });

  api.get('/meta', async (_req, res) => {
    const active = await activeOptions(db);
    res.json({
      // Admin-editable lists (Setup → Dropdown Options): visible values for new entries
      ...active,
      // Every value, hidden ones too: for filters and old records
      optionsAll: await allOptions(db),
      siteStatuses: SITE_STATUSES,
      geofenceDefault: GEOFENCE_DEFAULT,
      priorities: PRIORITIES,
      ticketStatuses: TICKET_STATUSES,
      coverages: COVERAGES,
      slaStatuses: SLA_STATUSES,
      callStatuses: CALL_STATUSES,
      materialStatuses: MATERIAL_STATUSES,
      invoiceStatuses: INVOICE_STATUSES,
      paymentStatuses: PAYMENT_STATUSES,
      today: todayIn(config.timezone),
    });
  });

  // Setup → Dropdown Options (Admin; permission 'Dropdown Option')
  api.get('/options', async (_req, res) => {
    res.json(await listOptionSetup(db));
  });
  api.post('/options/:listKey', async (req, res) => {
    res.status(201).json(await addOption(db, String(req.params.listKey), req.body, req.user!.id));
  });
  api.put('/options/:listKey/order', async (req, res) => {
    res.json(await reorderOptions(db, String(req.params.listKey), req.body, req.user!.id));
  });
  api.put('/options/values/:optionId', async (req, res) => {
    res.json(await updateOption(db, id(req, 'optionId', 'Option'), req.body, req.user!.id));
  });
  api.delete('/options/values/:optionId', async (req, res) => {
    await deleteOption(db, id(req, 'optionId', 'Option'));
    res.status(204).end();
  });

  // 1.4 Asset: all assets (search/filter) and per customer
  const today = () => todayIn(config.timezone);

  api.get('/assets', async (req, res) => {
    const parsed = assetListSchema.safeParse(req.query);
    if (!parsed.success) throw badQuery(parsed.error);
    res.json(await listAssets(db, { ...parsed.data, pageSize: 25 }, today()));
  });

  api.get('/customers/:customerId/sites/:siteId/assets', async (req, res) => {
    res.json(await assetsOfSite(db, id(req, 'customerId', 'Customer'), id(req, 'siteId', 'Site')));
  });

  api.get('/customers/:customerId/assets/:assetId', async (req, res) => {
    res.json(await getAssetDetail(db, id(req, 'customerId', 'Customer'), id(req, 'assetId', 'Asset'), today()));
  });

  api.post('/customers/:customerId/assets', async (req, res) => {
    res.status(201).json(await createAsset(db, id(req, 'customerId', 'Customer'), req.body, req.user!.id, today()));
  });

  api.put('/customers/:customerId/assets/:assetId', async (req, res) => {
    res.json(await updateAsset(db, id(req, 'customerId', 'Customer'), id(req, 'assetId', 'Asset'), req.body, req.user!.id, today()));
  });

  api.delete('/customers/:customerId/assets/:assetId', async (req, res) => {
    await removeAsset(db, id(req, 'customerId', 'Customer'), id(req, 'assetId', 'Asset'), req.user!.id);
    res.status(204).end();
  });

  // 1.5 AMC Contract: always inside its customer
  const amcBase = '/customers/:customerId/amc';
  const cid = (req: Request) => id(req, 'customerId', 'Customer');
  const amcId = (req: Request) => id(req, 'amcId', 'AMC contract');

  api.get(amcBase, async (req, res) => {
    res.json(await listContracts(db, cid(req), today()));
  });

  // Contracts an asset can be linked to (in force, with their sites and categories)
  api.get('/customers/:customerId/amc-options', async (req, res) => {
    res.json(await contractsForAsset(db, cid(req), today()));
  });

  api.get(`${amcBase}/:amcId`, async (req, res) => {
    res.json(await getContractDetail(db, cid(req), amcId(req), today()));
  });

  api.post(amcBase, async (req, res) => {
    res.status(201).json(await createContract(db, cid(req), req.body, req.user!.id, today()));
  });

  api.put(`${amcBase}/:amcId`, async (req, res) => {
    res.json(await updateContract(db, cid(req), amcId(req), req.body, req.user!.id, today()));
  });

  api.delete(`${amcBase}/:amcId`, async (req, res) => {
    await removeContract(db, cid(req), amcId(req), req.user!.id);
    res.status(204).end();
  });

  api.post(`${amcBase}/:amcId/renew`, async (req, res) => {
    res.status(201).json(await renewContract(db, cid(req), amcId(req), req.user!.id, today()));
  });

  api.post(`${amcBase}/:amcId/link-assets`, async (req, res) => {
    res.json(await linkMatchingAssets(db, cid(req), amcId(req), req.user!.id, today()));
  });

  // Zones: a saved list any logged-in user can add to
  api.get('/zones', async (_req, res) => {
    res.json(await listZones(db));
  });

  api.post('/zones', async (req, res) => {
    res.status(201).json(await createZone(db, req.body, req.user!.id));
  });
  api.put('/zones/:zoneId', async (req, res) => {
    res.json(await updateZone(db, Number(req.params.zoneId), req.body, req.user!.id));
  });
  api.delete('/zones/:zoneId', async (req, res) => {
    await removeZone(db, Number(req.params.zoneId), req.user!.id);
    res.status(204).end();
  });

  // 1.3 Site: all sites (for search and, later, dispatch) and per customer
  api.get('/sites', async (req, res) => {
    const parsed = siteListSchema.safeParse(req.query);
    if (!parsed.success) throw badQuery(parsed.error);
    res.json(await listSites(db, { ...parsed.data, pageSize: 25 }));
  });

  api.get('/customers/:customerId/sites/:siteId', async (req, res) => {
    res.json(await getSite(db, id(req, 'customerId', 'Customer'), id(req, 'siteId', 'Site')));
  });

  api.post('/customers/:customerId/sites', async (req, res) => {
    res.status(201).json(await createSite(db, id(req, 'customerId', 'Customer'), req.body, req.user!.id));
  });

  api.put('/customers/:customerId/sites/:siteId', async (req, res) => {
    res.json(await updateSite(db, id(req, 'customerId', 'Customer'), id(req, 'siteId', 'Site'), req.body, req.user!.id));
  });

  api.delete('/customers/:customerId/sites/:siteId', async (req, res) => {
    await removeSite(db, id(req, 'customerId', 'Customer'), id(req, 'siteId', 'Site'), req.user!.id);
    res.status(204).end();
  });

  // 1.6 Engineer and Skill master
  api.get('/engineers', async (req, res) => {
    const parsed = engineerListSchema.safeParse(req.query);
    if (!parsed.success) throw badQuery(parsed.error);
    res.json(await listEngineers(db, { ...parsed.data, pageSize: 25 }));
  });

  api.get('/engineers/:engineerId', async (req, res) => {
    res.json(await getEngineerDetail(db, id(req, 'engineerId', 'Engineer')));
  });

  api.post('/engineers', async (req, res) => {
    res.status(201).json(await createEngineer(db, req.body, req.user!.id));
  });

  api.put('/engineers/:engineerId', async (req, res) => {
    res.json(await updateEngineer(db, id(req, 'engineerId', 'Engineer'), req.body, req.user!.id));
  });

  api.delete('/engineers/:engineerId', async (req, res) => {
    await removeEngineer(db, id(req, 'engineerId', 'Engineer'), req.user!.id);
    res.status(204).end();
  });

  api.get('/user-options', async (_req, res) => {
    res.json(await userOptions(db));
  });

  api.get('/skills', async (_req, res) => {
    res.json(await listSkills(db));
  });

  api.post('/skills', async (req, res) => {
    res.status(201).json(await createSkill(db, req.body, req.user!.id));
  });

  api.put('/skills/:skillId', async (req, res) => {
    res.json(await updateSkill(db, id(req, 'skillId', 'Skill'), req.body, req.user!.id));
  });

  // 1.7 Ticket Category
  api.get('/ticket-categories', async (_req, res) => {
    res.json(await listCategories(db));
  });

  api.get('/ticket-categories/:categoryId', async (req, res) => {
    res.json(await getCategory(db, id(req, 'categoryId', 'Work Order category')));
  });

  api.post('/ticket-categories', async (req, res) => {
    res.status(201).json(await createCategory(db, req.body, req.user!.id));
  });

  api.put('/ticket-categories/:categoryId', async (req, res) => {
    res.json(await updateCategory(db, id(req, 'categoryId', 'Work Order category'), req.body, req.user!.id));
  });

  // 1.8 SLA Policy, Business Hours, Holidays
  api.get('/sla-policies', async (_req, res) => {
    res.json(await listPolicies(db));
  });

  api.get('/sla-policies/:policyId', async (req, res) => {
    res.json(await getPolicyDetail(db, id(req, 'policyId', 'SLA policy')));
  });

  api.post('/sla-policies', async (req, res) => {
    res.status(201).json(await createPolicy(db, req.body, req.user!.id));
  });

  api.put('/sla-policies/:policyId', async (req, res) => {
    res.json(await updatePolicy(db, id(req, 'policyId', 'SLA policy'), req.body, req.user!.id));
  });

  // Check due times: ?priority=P2&start=2026-12-11T17:00&policyId=
  api.get('/sla/due', async (req, res) => {
    const parsed = z
      .object({ priority: z.string().default(''), start: z.string().optional(), policyId: optionalId })
      .safeParse(req.query);
    if (!parsed.success) throw badQuery(parsed.error);
    const startText = parsed.data.start;
    // A start without a zone is India time
    const start = startText ? new Date(/[zZ]|[+-]\d\d:\d\d$/.test(startText) ? startText : `${startText}+05:30`) : new Date();
    if (Number.isNaN(start.getTime())) throw invalid({ start: 'Enter a valid date and time.' });
    res.json(await dueTimes(db, config.timezone, { ...parsed.data, start }));
  });

  api.get('/business-hours', async (_req, res) => {
    res.json(await getBusinessHours(db));
  });

  api.put('/business-hours', async (req, res) => {
    res.json(await saveBusinessHours(db, req.body, req.user!.id));
  });

  api.get('/holidays', async (req, res) => {
    const year = Number(req.query.year ?? todayIn(config.timezone).slice(0, 4));
    if (!Number.isInteger(year) || year < 2000 || year > 2100) throw badQuery(new z.ZodError([]));
    res.json({ year, holidayLists: config.erpnext.holidayLists, items: await listHolidays(db, year) });
  });

  api.post('/holidays', async (req, res) => {
    res.status(201).json(await addHoliday(db, req.body, req.user!.id));
  });

  api.delete('/holidays/:holidayId', async (req, res) => {
    await removeHoliday(db, id(req, 'holidayId', 'Holiday'));
    res.status(204).end();
  });

  api.post('/holidays/sync-erpnext', async (req, res) => {
    res.json(await syncHolidays(db, config.erpnext, erpnextFetch, erpnextSleep, { trigger: 'manual', by: req.user!.id }));
  });

  // 1.9 Ticket (+ 1.11 timeline)
  const ticketListSchema = z.object({
    q: z.string().max(100).optional(),
    status: z.union([z.enum(TICKET_STATUSES), z.literal('open'), z.literal('closed')]).optional().or(z.literal('').transform(() => undefined)).or(z.literal('all').transform(() => undefined)),
    priority: z.enum(PRIORITIES).optional().or(z.literal('').transform(() => undefined)),
    sla: z.enum(SLA_STATUSES).optional().or(z.literal('').transform(() => undefined)),
    customerId: optionalId,
    siteId: optionalId,
    agentId: optionalId,
    coverage: z.enum(['Warranty', 'AMC', 'Chargeable']).optional().or(z.literal('').transform(() => undefined)),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('').transform(() => undefined)),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('').transform(() => undefined)),
    overdue: z.enum(['1', 'true']).optional().transform((v) => !!v),
    categoryId: optionalId,
    engineerId: optionalId,
    projectId: z.string().max(140).optional().or(z.literal('').transform(() => undefined)),
    sort: z.enum(TICKET_SORTS).optional().or(z.literal('').transform(() => undefined)),
    dir: z.enum(['asc', 'desc']).optional().or(z.literal('').transform(() => undefined)),
    withCounts: z.enum(['1', 'true']).optional().transform((v) => !!v),
    ids: z
      .string()
      .regex(/^\d+(,\d+){0,499}$/)
      .optional()
      .transform((v) => (v ? v.split(',').map(Number) : undefined)),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(10).max(200).default(25),
  });
  const ctx = (req: Request) => ({ userId: req.user!.id, access: req.access!, timezone: config.timezone, today: today(), serial: serialDeps() });
  const slotQ = (req: Request) => ({ slotStart: typeof req.query.slotStart === 'string' && /^\d{2}:\d{2}$/.test(req.query.slotStart) ? req.query.slotStart : null, slotEnd: typeof req.query.slotEnd === 'string' && /^\d{2}:\d{2}$/.test(req.query.slotEnd) ? req.query.slotEnd : null });
  const viewer = (req: Request) => ({ userId: req.user!.id, access: req.access! });
  const tid = (req: Request) => id(req, 'ticketId', 'Ticket');

  api.get('/tickets', async (req, res) => {
    // The list's "PDF (print)" asks with print=1
    if (req.query.print && !can(req.access!, 'Ticket', 'print')) refuse(req.access!, 'Ticket', 'print');
    const parsed = ticketListSchema.safeParse(req.query);
    if (!parsed.success) throw badQuery(parsed.error);
    res.json(await listTickets(db, parsed.data, config.timezone, viewer(req)));
  });
  // Excel export: same filters and sort as the list, or ?ids= for selected rows (max 10,000)
  api.get('/tickets/export.xlsx', async (req, res) => {
    if (!can(req.access!, 'Ticket', 'export')) refuse(req.access!, 'Ticket', 'export');
    const parsed = ticketListSchema.safeParse(req.query);
    if (!parsed.success) throw badQuery(parsed.error);
    const { items, total } = await listTickets(db, { ...parsed.data, page: 1, pageSize: 10_000, withCounts: false }, config.timezone, viewer(req));
    const company = (await getCompany(db)).companyName;
    const f = parsed.data;
    const filters = [f.q && `search "${f.q}"`, f.status && `status ${f.status}`, f.priority, f.sla && `SLA ${f.sla}`, f.coverage, f.from && `from ${f.from}`, f.to && `to ${f.to}`, f.overdue && 'overdue', f.projectId && `project ${f.projectId}`, f.ids && `${f.ids.length} selected`].filter(Boolean).join(', ');
    const buf = await ticketsWorkbook(items, { hideCharge: !fieldReadable(req.access!, 'Ticket', 'serviceCharge'), company, by: req.user!.fullName || req.user!.username, filters: total > items.length ? `${filters} (first ${items.length} of ${total})` : String(filters), timezone: config.timezone });
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="work-orders-${today()}.xlsx"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(buf);
  });
  api.post('/tickets/bulk-assign', async (req, res) => {
    if (!can(req.access!, 'Ticket', 'write')) refuse(req.access!, 'Ticket', 'write');
    res.json(await bulkAssignAgent(db, req.body, { ...ctx(req) }));
  });

  api.get('/tickets/find-customer', async (req, res) => {
    res.json(await findCustomers(db, String(req.query.q ?? '').slice(0, 100)));
  });

  // What coverage, AMC and charge a new ticket would get (shown while filling the form)
  // Previous Work Order History (Create / Edit Work Order side panel)
  api.get('/tickets/history', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await workOrderHistory(db, req.query, viewer(req), today(), config.timezone));
  });
  // Service report photo rules: everyone may read them (the report form shows what is required); Admin changes them
  api.get('/settings/report-photos', async (_req, res) => {
    res.json(await photoRules(db));
  });
  api.put('/settings/report-photos', async (req, res) => {
    res.json(await savePhotoRules(db, req.body, { access: req.access! }));
  });
  api.get('/settings/repeat-rules', async (_req, res) => {
    res.json(await repeatRules(db));
  });
  api.put('/settings/repeat-rules', async (req, res) => {
    if (!req.access!.isAdmin) throw new HttpError(403, 'Only an Admin can change the repeat complaint rules.');
    res.json(await saveRepeatRules(db, req.body));
  });
  // Floors of a site
  const floorArgs = (req: Request) => [id(req, 'customerId', 'Customer'), id(req, 'siteId', 'Site')] as const;
  api.get('/customers/:customerId/sites/:siteId/floors', async (req, res) => {
    res.json(await listFloors(db, ...floorArgs(req)));
  });
  api.post('/customers/:customerId/sites/:siteId/floors', async (req, res) => {
    res.status(201).json(await addFloor(db, ...floorArgs(req), req.body, req.user!.id));
  });
  api.put('/customers/:customerId/sites/:siteId/floors/:floorId', async (req, res) => {
    res.json(await updateFloor(db, ...floorArgs(req), id(req, 'floorId', 'Floor'), req.body));
  });
  api.delete('/customers/:customerId/sites/:siteId/floors/:floorId', async (req, res) => {
    await deleteFloor(db, ...floorArgs(req), id(req, 'floorId', 'Floor'));
    res.status(204).end();
  });
  api.post('/tickets/coverage', async (req, res) => {
    const b = z
      .object({ customerId: z.number().int().positive(), siteId: z.number().int().positive(), categoryId: z.number().int().positive(), assetIds: z.array(z.number().int().positive()).max(200).default([]), amcId: z.number().int().positive().nullable().optional() })
      .safeParse(req.body);
    if (!b.success) throw invalid({ form: 'Choose customer, site and category first.' });
    res.json(await coverageFor(db, b.data, today()));
  });

  api.get('/tickets/:ticketId', async (req, res) => {
    res.json(await getTicketDetail(db, tid(req), config.timezone, viewer(req)));
  });

  api.post('/tickets', async (req, res) => {
    res.status(201).json(await createTicket(db, req.body, ctx(req)));
  });

  api.put('/tickets/:ticketId', async (req, res) => {
    res.json(await updateTicket(db, tid(req), req.body, ctx(req)));
  });

  api.post('/tickets/:ticketId/status', async (req, res) => {
    res.json(await changeStatus(db, tid(req), req.body, ctx(req)));
  });

  // ERPNext Project on a work order (card with totals)
  api.get('/tickets/:ticketId/project', async (req, res) => {
    const t = await getTicket(db, Number(req.params.ticketId));
    if (!canOnTicket(req.access!, req.user!.id, t, 'read')) throw notFound('Ticket');
    res.json(await projectCard(db, t.projectId, { userId: req.user!.id, access: req.access!, timezone: config.timezone }));
  });
  // ERPNext two-way work order sync (Phase 1: HelpDesk Pro → ERPNext Maintenance Visit)
  const woDeps = () => ({ db, erp: config.erpnext, tz: config.timezone, fetchFn: erpnextFetch, sleep: erpnextSleep });
  const woAdmin = (req: Request, what: string) => {
    if (!req.access!.isAdmin) throw new HttpError(403, `Only an Admin can ${what}.`);
  };
  api.get('/tickets/:ticketId/erp-sync', async (req, res) => {
    const t = await getTicket(db, Number(req.params.ticketId));
    if (!canOnTicket(req.access!, req.user!.id, t, 'read')) throw notFound('Ticket');
    const info = await ticketSyncInfo(db, t.id, config.erpnext.url);
    res.json({ ...info, canRetry: can(req.access!, 'Sync Log', 'sync') });
  });
  api.get('/erp-wo-sync', async (_req, res) => {
    res.json({ ...(await woHealth(db)), configured: !!(config.erpnext.url && config.erpnext.apiKey && config.erpnext.apiSecret), erpUrl: config.erpnext.url });
  });
  api.get('/erp-wo-sync/log', async (req, res) => {
    res.json(await woLog(db, req.query as Record<string, unknown>));
  });
  api.put('/erp-wo-sync/settings', async (req, res) => {
    woAdmin(req, 'change the ERPNext work order sync');
    res.json(await saveWoSettings(db, (req.body ?? {}) as Record<string, unknown>));
  });
  api.get('/erp-wo-sync/prepare', async (req, res) => {
    woAdmin(req, 'prepare ERPNext');
    res.json(await prepareInfo(woDeps()));
  });
  api.post('/erp-wo-sync/prepare', async (req, res) => {
    woAdmin(req, 'prepare ERPNext');
    res.json(await prepareErpnext(woDeps(), req.user!.id));
  });
  api.post('/erp-wo-sync/run', async (_req, res) => {
    if (!(await getWoSettings(db)).enabled) throw new HttpError(400, 'The work order sync is switched off.');
    res.json(await runWoSync(woDeps()));
  });
  api.post('/erp-wo-sync/retry-failed', async (_req, res) => {
    if (!(await getWoSettings(db)).enabled) throw new HttpError(400, 'The work order sync is switched off.');
    res.json(await retryFailed(woDeps()));
  });
  api.post('/erp-wo-sync/tickets/:ticketId/retry', async (req, res) => {
    if (!(await getWoSettings(db)).enabled) throw new HttpError(400, 'The work order sync is switched off.');
    const t = await getTicket(db, Number(req.params.ticketId));
    const result = await retryTicket(woDeps(), t.id, !!(req.body as { recreate?: boolean } | undefined)?.recreate);
    res.json({ result, ...(await ticketSyncInfo(db, t.id, config.erpnext.url)) });
  });
  api.post('/erp-wo-sync/log/:logId/review', async (req, res) => {
    res.json(await reviewConflict(db, Number(req.params.logId), req.user!.id));
  });
  api.get('/erp-wo-sync/initial/preview', async (req, res) => {
    woAdmin(req, 'run the initial sync');
    const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : undefined;
    res.json(await initialPreview(woDeps(), from));
  });
  api.get('/erp-wo-sync/initial/preview.csv', async (req, res) => {
    woAdmin(req, 'run the initial sync');
    const from = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : undefined;
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="erpnext-initial-sync-preview-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send('\ufeff' + (await initialPreviewCsv(woDeps(), from)));
  });
  api.post('/erp-wo-sync/initial/confirm', async (req, res) => {
    woAdmin(req, 'run the initial sync');
    const raw = (req.body as { from?: unknown } | undefined)?.from;
    const from = typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw) ? raw : undefined;
    res.json(await initialConfirm(woDeps(), req.user!.id, from));
  });
  // Customer Feedback portal: the work order's feedback request
  const fb = (req: Request) => ({ userId: req.user!.id, access: req.access!, secret: config.sessionSecret, baseUrl: baseUrl(req), timezone: config.timezone });
  api.get('/tickets/:ticketId/feedback-request', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await ticketFeedback(db, Number(req.params.ticketId), fb(req)));
  });
  api.post('/tickets/:ticketId/feedback-request', async (req, res) => {
    res.json(await generateForTicket(db, Number(req.params.ticketId), fb(req)));
  });
  api.post('/tickets/:ticketId/feedback-request/replace', async (req, res) => {
    res.json(await replaceLink(db, Number(req.params.ticketId), req.body, fb(req)));
  });
  api.post('/tickets/:ticketId/feedback-request/whatsapp', async (req, res) => {
    res.json(await openWhatsApp(db, Number(req.params.ticketId), req.body, fb(req)));
  });
  api.post('/tickets/:ticketId/feedback-request/copied', async (req, res) => {
    res.json(await logCopied(db, Number(req.params.ticketId), fb(req)));
  });
  // Customer Feedback module (list, analytics, export) and its settings
  api.get('/feedback', async (req, res) => {
    res.json(await feedbackList(db, req.query as Record<string, unknown>, fb(req)));
  });
  api.get('/feedback/summary', async (req, res) => {
    res.json(await feedbackSummary(db, req.query as Record<string, unknown>, fb(req)));
  });
  api.get('/feedback/export.csv', async (req, res) => {
    const csv = await feedbackCsv(db, req.query as Record<string, unknown>, fb(req));
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="customer-feedback-${new Date().toISOString().slice(0, 10)}.csv"`);
    res.send(csv);
  });
  api.get('/settings/feedback', async (_req, res) => {
    res.json(await feedbackSettings(db));
  });
  api.put('/settings/feedback', async (req, res) => {
    res.json(await saveFeedbackSettings(db, req.body, { userId: req.user!.id, access: req.access! }));
  });
  api.post('/tickets/:ticketId/feedback', async (req, res) => {
    res.json(await recordFeedback(db, tid(req), req.body, { ...ctx(req), userName: req.user!.fullName || req.user!.username }));
  });

  // Customer page: WhatsApp / Email / Call (Role Permissions → Communication; checked in the service)
  api.get('/customers/:customerId/communications', async (req, res) => {
    res.json(await commHistory(db, id(req, 'customerId', 'Customer'), viewer(req), { channel: typeof req.query.channel === 'string' ? req.query.channel : undefined }));
  });
  api.get('/customers/:customerId/email', async (req, res) => {
    const t = Number(req.query.ticketId);
    res.json(await emailContext(db, id(req, 'customerId', 'Customer'), viewer(req), Number.isInteger(t) && t > 0 ? t : undefined));
  });
  api.post('/customers/:customerId/email', async (req, res) => {
    res.status(201).json(await sendEmail(db, config.uploadDir, id(req, 'customerId', 'Customer'), req.body, viewer(req)));
  });
  api.post('/customers/:customerId/contact-log', async (req, res) => {
    res.status(201).json(await logContact(db, id(req, 'customerId', 'Customer'), req.body, viewer(req)));
  });
  // Email templates (permission: Communication → Send email; owner or Admin changes)
  api.get('/email-templates', async (req, res) => {
    res.json(await listTemplates(db, viewer(req)));
  });
  api.post('/email-templates', async (req, res) => {
    res.status(201).json(await createTemplate(db, req.body, viewer(req)));
  });
  api.put('/email-templates/:templateId', async (req, res) => {
    res.json(await updateTemplate(db, id(req, 'templateId', 'Template'), req.body, viewer(req)));
  });
  api.delete('/email-templates/:templateId', async (req, res) => {
    res.json(await deleteTemplate(db, id(req, 'templateId', 'Template'), viewer(req)));
  });
  api.get('/my/signature', async (req, res) => {
    const [u] = await db.select({ signature: users.emailSignature }).from(users).where(eq(users.id, req.user!.id)).limit(1);
    res.json({ signature: u?.signature ?? '' });
  });
  api.put('/my/signature', async (req, res) => {
    res.json(await saveSignature(db, req.user!.id, req.body));
  });

  // WhatsApp: numbers + ready messages; and a timeline line once sent
  api.get('/tickets/:ticketId/whatsapp', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await whatsappInfo(db, tid(req), baseUrl(req), viewer(req)));
  });
  api.post('/tickets/:ticketId/whatsapp', async (req, res) => {
    res.status(201).json(await logWhatsApp(db, tid(req), req.body, viewer(req)));
  });

  api.post('/tickets/:ticketId/activities', async (req, res) => {
    res.status(201).json(await addActivity(db, tid(req), req.body, ctx(req)));
  });

  // 1.12 Attachments: the file is the request body; name and caption in headers
  api.get('/attachments', async (req, res) => {
    const { module, refId } = parseRef(req.query.refModule, req.query.refId);
    res.json(await listAttachments(db, module, refId, viewer(req)));
  });

  api.post('/attachments', express.raw({ type: () => true, limit: config.maxUploadBytes }), async (req, res) => {
    const { module, refId } = parseRef(req.query.refModule, req.query.refId);
    const decode = (v: string | undefined) => {
      try {
        return decodeURIComponent(v ?? '');
      } catch {
        return '';
      }
    };
    const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
    const row = await saveAttachment(db, config.uploadDir, config.maxUploadBytes, {
      module, refId, fileName: decode(req.get('X-File-Name')), caption: decode(req.get('X-Caption')), body, userId: req.user!.id, viewer: viewer(req),
    });
    res.status(201).json(row);
  });

  api.get('/attachments/:attachmentId/file', async (req, res) => {
    const row = await getAttachment(db, id(req, 'attachmentId', 'File'));
    await checkAttachmentAccess(db, row.refModule, row.refId, viewer(req), 'see');
    const inline = row.fileType !== 'Document' || row.mimeType === 'application/pdf';
    res.attachment(row.fileName);
    res.setHeader('Content-Type', row.mimeType);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; style-src 'unsafe-inline'; sandbox");
    res.setHeader('Cache-Control', 'private, max-age=3600');
    if (inline) res.setHeader('Content-Disposition', `inline; filename*=UTF-8''${encodeURIComponent(row.fileName)}`);
    res.sendFile(storedPath(config.uploadDir, row.filePath), (err) => {
      if (err && !res.headersSent) res.status(404).json({ error: 'The file is missing on the server.' });
    });
  });

  api.delete('/attachments/:attachmentId', async (req, res) => {
    await removeAttachment(db, config.uploadDir, id(req, 'attachmentId', 'File'), viewer(req));
    res.status(204).end();
  });

  // Phase 2: Call Planner
  const callListSchema = z.object({
    q: z.string().max(100).optional(),
    status: z.union([z.enum(CALL_STATUSES), z.literal('open'), z.literal('closed')]).optional().or(z.literal('').transform(() => undefined)).or(z.literal('all').transform(() => undefined)),
    callType: z.string().max(60).optional().or(z.literal('').transform(() => undefined)),
    priority: z.enum(PRIORITIES).optional().or(z.literal('').transform(() => undefined)),
    coverage: z.enum(['Warranty', 'AMC', 'Chargeable']).optional().or(z.literal('').transform(() => undefined)),
    engineerId: optionalId,
    zoneId: optionalId,
    customerId: optionalId,
    siteId: optionalId,
    ticketId: optionalId,
    projectId: z.string().max(140).optional().or(z.literal('').transform(() => undefined)),
    from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('').transform(() => undefined)),
    to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('').transform(() => undefined)),
    unscheduled: z.enum(['1', 'true']).optional().transform((v) => !!v),
    material: z.enum(MATERIAL_STATUSES).optional().or(z.literal('').transform(() => undefined)),
    approval: z.enum(['Not needed', 'Pending', 'Approved', 'Rejected']).optional().or(z.literal('').transform(() => undefined)),
    invoice: z.enum(INVOICE_STATUSES).optional().or(z.literal('').transform(() => undefined)),
    completedOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('').transform(() => undefined)),
    overdue: z.enum(['1', 'true']).optional().transform((v) => !!v),
    sort: z.enum(['scheduled', 'created']).optional(),
    page: z.coerce.number().int().min(1).max(100_000).default(1),
    pageSize: z.coerce.number().int().min(10).max(500).default(25),
  });
  const callIdOf = (req: Request) => id(req, 'callId', 'Service call');

  api.get('/calls', async (req, res) => {
    const parsed = callListSchema.safeParse(req.query);
    if (!parsed.success) throw badQuery(parsed.error);
    res.json(await listCalls(db, { ...parsed.data, today: today(), tz: config.timezone }, config.timezone, viewer(req)));
  });
  api.get('/calls/reschedules', async (req, res) => {
    const p = z
      .object({
        from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('').transform(() => undefined)),
        to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().or(z.literal('').transform(() => undefined)),
        requestedBy: z.enum(['Customer', 'Engineer', 'Office']).optional().or(z.literal('').transform(() => undefined)),
        page: z.coerce.number().int().min(1).max(10_000).default(1),
      })
      .safeParse(req.query);
    if (!p.success) throw badQuery(p.error);
    res.json(await rescheduleHistory(db, p.data, config.timezone, viewer(req)));
  });
  api.get('/calls/board', async (req, res) => {
    const zoneId = req.query.zoneId ? Number(req.query.zoneId) : undefined;
    res.json(await board(db, { from: String(req.query.from ?? ''), to: String(req.query.to ?? ''), zoneId: Number.isInteger(zoneId) ? zoneId : undefined }, config.timezone, viewer(req)));
  });
  api.get('/calls/:callId', async (req, res) => {
    res.json(await getCallDetail(db, callIdOf(req), ctx(req)));
  });
  // Service reports (engineer completion report per visit)
  const srCtx = (req: Request): SrCtx => ({ userId: req.user!.id, access: req.access!, timezone: config.timezone, today: today(), uploadDir: config.uploadDir, userAgent: req.get('User-Agent') ?? '' });
  const srId = (req: Request) => id(req, 'reportId', 'Service report');
  const pdfFor = (reportId: number) => makeReportPdf(db, reportId, config.uploadDir, config.timezone).then(() => undefined);
  api.get('/calls/:callId/service-report', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await reportForCall(db, callIdOf(req), srCtx(req)));
  });
  api.post('/calls/:callId/service-report', async (req, res) => {
    res.status(201).json(await startReport(db, callIdOf(req), srCtx(req)));
  });
  api.get('/service-reports', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await listReports(db, req.query, srCtx(req)));
  });
  api.get('/service-reports/:reportId', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await reportDetail(db, srId(req), srCtx(req)));
  });
  api.put('/service-reports/:reportId', async (req, res) => {
    res.json(await saveReport(db, srId(req), req.body, srCtx(req)));
  });
  api.post('/service-reports/:reportId/photos', express.raw({ type: () => true, limit: 7 * 1024 * 1024 }), async (req, res) => {
    const dec = (v: string | undefined) => {
      try {
        return decodeURIComponent(v ?? '');
      } catch {
        return '';
      }
    };
    res.status(201).json(await addPhoto(db, srId(req), { body: Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0), category: dec(req.get('X-Category')), caption: dec(req.get('X-Caption')) }, srCtx(req)));
  });
  api.get('/service-reports/:reportId/photos/:photoId', async (req, res) => {
    const p = await photoFile(db, srId(req), id(req, 'photoId', 'Photo'), srCtx(req));
    res.setHeader('Content-Type', p.mimeType);
    res.setHeader('Cache-Control', 'private, max-age=86400');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.sendFile(storedPath(config.uploadDir, p.filePath));
  });
  api.delete('/service-reports/:reportId/photos/:photoId', async (req, res) => {
    res.json(await removePhoto(db, srId(req), id(req, 'photoId', 'Photo'), srCtx(req)));
  });
  api.put('/service-reports/:reportId/signatures/:signer', async (req, res) => {
    res.json(await saveReportSignature(db, srId(req), String(req.params.signer), req.body, srCtx(req)));
  });
  api.get('/service-reports/:reportId/signatures/:signer', async (req, res) => {
    const s = await signatureFile(db, srId(req), String(req.params.signer), srCtx(req));
    res.setHeader('Content-Type', 'image/png');
    res.setHeader('Cache-Control', 'private, no-cache');
    res.sendFile(storedPath(config.uploadDir, s.filePath));
  });
  api.post('/service-reports/:reportId/submit', async (req, res) => {
    res.json(await submitReport(db, srId(req), req.body, srCtx(req), pdfFor));
  });
  api.post('/service-reports/:reportId/approve', async (req, res) => {
    const ctxT = ctx(req);
    const resolve = async (ticketId: number, notes: string, type: string) => {
      const types = await db.select({ value: selectOptions.value }).from(selectOptions).where(eq(selectOptions.listKey, 'resolutionTypes')).orderBy(asc(selectOptions.sortOrder));
      const pick = types.find((t) => t.value === type)?.value ?? types[0]?.value ?? type;
      await changeStatus(db, ticketId, { status: 'Resolved', resolutionType: pick, resolutionNotes: notes }, ctxT);
    };
    const out = await approveReport(db, srId(req), req.body, srCtx(req), resolve);
    await pdfFor(out.id).catch(() => undefined); // the PDF now shows "Verified"
    res.json(out);
  });
  api.post('/service-reports/:reportId/reject', async (req, res) => {
    res.json(await rejectReport(db, srId(req), req.body, srCtx(req)));
  });
  const mayPrint = (req: Request) => {
    if (!can(req.access!, 'Service Report', 'print')) refuse(req.access!, 'Service Report', 'print');
  };
  // Charges on the PDF only for users who may see them (others get a copy made without them)
  const pdfCharges = (req: Request) => ['estimate', 'approvalAmount', 'billing'].every((f) => fieldReadable(req.access!, 'Service Call', f));
  api.post('/service-reports/:reportId/pdf', async (req, res) => {
    mayPrint(req);
    const d = await reportDetail(db, srId(req), srCtx(req));
    if (d.report.status === 'Draft') throw new HttpError(409, 'Submit the report first; the PDF is made on submission.');
    await pdfFor(d.report.id);
    res.json((await reportDetail(db, srId(req), srCtx(req))).report);
  });
  api.get('/service-reports/:reportId/pdf', async (req, res) => {
    mayPrint(req);
    const d = await reportDetail(db, srId(req), srCtx(req));
    if (!d.report.pdf) throw notFound('PDF');
    const a = await getAttachment(db, d.report.pdf.id);
    if (!pdfCharges(req)) {
      const buf = await makeReportPdf(db, d.report.id, config.uploadDir, config.timezone, { charges: false, store: false });
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${a.fileName}"`);
      res.setHeader('Cache-Control', 'private, no-store');
      return void res.send(buf);
    }
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `${req.query.download ? 'attachment' : 'inline'}; filename="${a.fileName}"`);
    res.setHeader('Cache-Control', 'private, no-cache');
    res.sendFile(storedPath(config.uploadDir, a.filePath));
  });

  // Serial Number & Warranty Verification (ERPNext, same API key, backend only)
  const seeSales = (req: Request) => fieldReadable(req.access!, 'Serial Number', 'salesDetails');
  /** Without the Sales details level: no Sales Order / Invoice documents or names anywhere in the answer. */
  const redact = <T extends { serial?: { evidence: { doctype: string }[]; issues: string[] } | null }>(req: Request, d: T): T => {
    if (seeSales(req) || !d.serial) return d;
    return { ...d, serial: { ...d.serial, evidence: d.serial.evidence.filter((e) => e.doctype !== 'Sales Order' && e.doctype !== 'Sales Invoice'), issues: d.serial.issues.map((i) => (/Sales Order|Sales Invoice/.test(i) ? 'Sales document details are restricted for your role.' : i)) } };
  };
  api.get('/serials', async (req, res) => {
    if (req.query.print && !can(req.access!, 'Serial Number', 'print')) refuse(req.access!, 'Serial Number', 'print');
    res.setHeader('Cache-Control', 'no-store');
    res.json(await listSerials(db, req.query, today()));
  });
  api.get('/serials/lookup', async (req, res) => {
    const refresh = req.query.refresh === '1';
    if (refresh && !can(req.access!, 'Serial Number', 'sync')) refuse(req.access!, 'Serial Number', 'sync');
    res.setHeader('Cache-Control', 'no-store');
    res.json(redact(req, await serialDetail(db, req.query.serial, serialDeps(), { refresh })));
  });
  api.get('/serials/check', async (req, res) => {
    const customerId = Number(req.query.customerId);
    if (!Number.isInteger(customerId) || customerId <= 0) throw invalid({ customerId: 'Choose the customer first.' });
    let amcCovers = false;
    const siteId = Number(req.query.siteId);
    const categoryId = Number(req.query.categoryId);
    if (siteId > 0 && categoryId > 0) amcCovers = !!(await coverageFor(db, { customerId, siteId, categoryId, assetIds: [] }, today())).amcOptions.find((c) => c.covers);
    res.setHeader('Cache-Control', 'no-store');
    res.json(redact(req, await checkSerialForCustomer(db, { serial: req.query.serial, customerId, amcCovers }, serialDeps())));
  });
  api.post('/serials/customers/:customerId/sync', async (req, res) => {
    res.json(await syncCustomerSerials(db, id(req, 'customerId', 'Customer'), serialDeps(), req.user!.id));
  });
  const serialExport = async (req: Request) => {
    if (!can(req.access!, 'Serial Number', 'export')) refuse(req.access!, 'Serial Number', 'export');
    const data = await listSerials(db, { ...req.query, page: 1, pageSize: 10_000 }, today());
    const sales = seeSales(req);
    const cols: [string, (r: (typeof data.items)[number]) => string | number | null][] = [
      ['Customer', (r) => r.customerName ?? ''],
      ['Item Code', (r) => r.itemCode],
      ['Item Name', (r) => r.itemName],
      ['Serial Number', (r) => r.serialNo],
      ...(sales ? ([['Sales Order', (r) => r.salesOrder ?? ''], ['Sales Order Date', (r) => r.salesOrderDate ?? '']] as typeof cols) : []),
      ['Delivery Note', (r) => r.deliveryNote ?? ''],
      ['Delivery Date', (r) => r.deliveryDate ?? ''],
      ['Warranty Start', (r) => r.warrantyStart ?? ''],
      ['Warranty Expiry', (r) => r.warrantyExpiry ?? ''],
      ['Warranty Status', (r) => r.warrantyStatus],
      ['Remaining Warranty Days', (r) => r.remainingDays],
      ['AMC Status', (r) => r.amcStatus],
      ['Ownership', (r) => r.ownershipWarning || r.ownership],
      ['Trace', (r) => r.traceStatus],
    ];
    return { data, cols };
  };
  api.get('/serials/export.csv', async (req, res) => {
    const { cols, data } = await serialExport(req);
    const cell = (v: string | number | null) => (v === null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : String(v));
    const csv = [cols.map((c) => c[0]).join(','), ...data.items.map((r) => cols.map((c) => cell(c[1](r))).join(','))].join('\r\n');
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="serial-number-register-${today()}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send('\uFEFF' + csv);
  });
  api.get('/serials/export.xlsx', async (req, res) => {
    const { cols, data } = await serialExport(req);
    const { default: ExcelJS } = await import('exceljs');
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Serial Number Register');
    ws.addRow([`${(await getCompany(db)).companyName} — Customer-wise Serial Number Register`]).font = { bold: true, size: 14 };
    ws.addRow([`${data.total} serial number${data.total === 1 ? '' : 's'} · exported ${today()} by ${req.user!.fullName || req.user!.username} · warranty status as of today`]);
    ws.addRow([]);
    const head = ws.addRow(cols.map((c) => c[0]));
    head.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    head.eachCell((c) => (c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF14213D' } }));
    for (const r of data.items) ws.addRow(cols.map((c) => c[1](r)));
    ws.columns.forEach((c, i) => (c.width = Math.max(12, Math.min(40, cols[i]![0].length + 6))));
    ws.autoFilter = { from: { row: 4, column: 1 }, to: { row: 4, column: cols.length } };
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="serial-number-register-${today()}.xlsx"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(Buffer.from(await wb.xlsx.writeBuffer()));
  });

  // Engineer Performance (permission: Engineer Performance; settings Admin only)
  const pq = (req: Request) => req.query as Record<string, unknown>;
  api.get('/performance', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await performance(db, pq(req), viewer(req), config.timezone));
  });
  api.get('/performance/visits', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await performanceVisits(db, pq(req), viewer(req), config.timezone));
  });
  api.get('/performance/export.csv', async (req, res) => {
    if (!can(req.access!, 'Engineer Performance', 'export')) refuse(req.access!, 'Engineer Performance', 'export');
    const csv = await performanceCsv(db, pq(req), viewer(req), config.timezone);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="${csv.filename}"`);
    res.setHeader('Cache-Control', 'no-store');
    res.send(csv.body);
  });
  api.get('/performance/engineers/:engineerId', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await engineerAnalytics(db, id(req, 'engineerId', 'Engineer'), pq(req), viewer(req), config.timezone));
  });
  const perfAdmin = (req: Request) => {
    if (!req.access!.isAdmin) throw new HttpError(403, 'Only an Admin can change Engineer Performance settings.');
  };
  const perfReview = (req: Request) => {
    if (!req.access!.isAdmin && level(req.access!, 'Engineer Performance', 'write') !== 'all') throw new HttpError(403, 'Not permitted: Engineer Performance → Write.');
  };
  api.get('/performance/settings', async (req, res) => {
    perfReview(req);
    const [last] = await db.select().from(appSettings).where(eq(appSettings.key, 'perf_last_checkin_sync')).limit(1);
    res.json({
      settings: await getPerfSettings(db),
      pushUrl: `${baseUrl(req)}/api/integrations/lystloc/events`,
      pushKeySet: !!config.maps.locationApiKey,
      erpnextConfigured: !!(config.erpnext.url && config.erpnext.apiKey),
      lastSync: last ? JSON.parse(last.value) : null,
      lystlocApi: { configured: !!config.lystloc.apiKey, url: config.lystloc.base },
      canEdit: req.access!.isAdmin,
    });
  });
  api.put('/performance/settings', async (req, res) => {
    perfAdmin(req);
    res.json(await savePerfSettings(db, req.body));
  });
  api.post('/performance/sync-erpnext', async (req, res) => {
    perfReview(req);
    const sinceDay = typeof req.body?.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.body.from) ? req.body.from : undefined;
    const result = await syncErpnextCheckins(db, config.erpnext, erpnextFetch, erpnextSleep, config.timezone, sinceDay);
    const value = JSON.stringify({ at: new Date().toISOString(), by: req.user!.id, ...result });
    await db.insert(appSettings).values({ key: 'perf_last_checkin_sync', value }).onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } });
    res.json(result);
  });
  api.post('/performance/sync-lystloc', async (req, res) => {
    perfReview(req);
    const b = (req.body ?? {}) as { from?: string; to?: string };
    const ok = (d?: string) => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined);
    const result = await syncLystlocCheckins(db, config.lystloc, lystlocFetch, config.timezone, { from: ok(b.from), to: ok(b.to) }, (list, day) => saveAttendance(db, list, day, config.timezone));
    const value = JSON.stringify({ at: new Date().toISOString(), by: req.user!.id, source: 'lystloc', ...result });
    await db.insert(appSettings).values({ key: 'perf_last_checkin_sync', value }).onConflictDoUpdate({ target: appSettings.key, set: { value, updatedAt: new Date() } });
    res.json(result);
  });
  // --- Lystloc: attendance day, live tracking, staff, customers ----------------------------
  const lyLimit = rateLimit(60, 60 * 60_000);
  api.get('/lystloc/attendance', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...(await attendanceBoard(db, typeof req.query.date === 'string' && req.query.date ? req.query.date : todayIn(config.timezone), config.timezone, req.access!.isAdmin)), configured: !!config.lystloc.apiKey });
  });
  api.post('/lystloc/attendance/refresh', lyLimit, async (req, res) => {
    res.json(await refreshAttendance(db, config.lystloc, lystlocFetch, config.timezone, typeof req.body?.date === 'string' ? req.body.date : undefined));
  });
  api.post('/lystloc/live/refresh', lyLimit, async (_req, res) => {
    res.json(await syncLiveTracking(db, config.lystloc, lystlocFetch));
  });
  api.get('/lystloc/staff', async (_req, res) => {
    res.json(await lystlocStaff(db));
  });
  api.put('/lystloc/staff/:empId', async (req, res) => {
    res.json(await linkStaff(db, String(req.params.empId), req.body));
  });
  api.get('/lystloc/customers', async (req, res) => {
    res.json({
      ...(await listLystlocCustomers(db, { search: typeof req.query.search === 'string' ? req.query.search : '', linked: typeof req.query.linked === 'string' ? req.query.linked : '', page: Number(req.query.page) || 1 })),
      configured: !!config.lystloc.apiKey,
      canRefresh: can(req.access!, 'Customer', 'sync'),
      canLink: can(req.access!, 'Site', 'write'),
    });
  });
  api.post('/lystloc/customers/refresh', lyLimit, async (req, res) => {
    if (!can(req.access!, 'Customer', 'sync')) refuse(req.access!, 'Customer', 'sync');
    res.json(await syncLystlocCustomers(db, config.lystloc, lystlocFetch));
  });
  api.get('/lystloc/customers/:id/contacts', async (req, res) => {
    res.json(await lystlocCustomerContactList(db, config.lystloc, lystlocFetch, id(req, 'id', 'Lystloc customer'), req.query.refresh === '1'));
  });
  api.put('/lystloc/customers/:id/site', async (req, res) => {
    if (!can(req.access!, 'Site', 'write')) refuse(req.access!, 'Site', 'write');
    res.json(await linkLystlocCustomerSite(db, id(req, 'id', 'Lystloc customer'), req.body));
  });

  api.post('/performance/rematch', async (req, res) => {
    perfReview(req);
    const b = (req.body ?? {}) as { from?: string; to?: string };
    const ok = (d?: string) => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(d) ? d : undefined);
    res.json(await rematch(db, config.timezone, { from: ok(b.from), to: ok(b.to), days: 7 }));
  });
  api.get('/performance/review', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await reviewQueue(db, viewer(req), config.timezone));
  });
  api.put('/performance/verifications/:callId/:engineerId', async (req, res) => {
    res.json(await reviewVisit(db, id(req, 'callId', 'Service call'), id(req, 'engineerId', 'Engineer'), req.body, viewer(req)));
  });
  api.put('/performance/events/:eventId/link', async (req, res) => {
    res.json(await linkEvent(db, id(req, 'eventId', 'Check-in'), req.body, viewer(req)));
  });

  // Assign Engineer (after a ticket is logged): one or more engineers, any of them can complete
  api.get('/tickets/:ticketId/assign', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await assignView(db, tid(req), String(req.query.date ?? ''), ctx(req), slotQ(req)));
  });
  api.post('/tickets/:ticketId/assign', async (req, res) => {
    res.json(await assignEngineers(db, tid(req), req.body, ctx(req)));
  });
  api.get('/calls/:callId/suggest', async (req, res) => {
    res.json(await suggestEngineers(db, callIdOf(req), String(req.query.date ?? ''), ctx(req), slotQ(req)));
  });
  // Smart Engineer Recommendation: the full answer (required skills, settings, ranked engineers with reasons)
  api.get('/recommendations/engineers', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.json(await recommendationFor(db, req.query, ctx(req)));
  });
  api.get('/settings/recommendation', async (_req, res) => {
    res.json(await recSettings(db));
  });
  api.put('/settings/recommendation', async (req, res) => {
    if (!req.access!.isAdmin) throw new HttpError(403, 'Only an Admin can change the recommendation settings.');
    res.json(await saveRecSettings(db, req.body));
  });
  api.get('/skills/:skillId/related', async (req, res) => {
    res.json(await relatedSkills(db, id(req, 'skillId', 'Skill')));
  });
  api.put('/skills/:skillId/related', async (req, res) => {
    res.json(await setRelatedSkills(db, id(req, 'skillId', 'Skill'), req.body));
  });
  api.post('/calls', async (req, res) => {
    res.status(201).json(await createCall(db, req.body, ctx(req)));
  });
  api.put('/calls/:callId', async (req, res) => {
    res.json(await updateCall(db, callIdOf(req), req.body, ctx(req)));
  });
  api.put('/calls/:callId/schedule', async (req, res) => {
    res.json(await scheduleCall(db, callIdOf(req), req.body, ctx(req)));
  });
  api.post('/calls/:callId/status', async (req, res) => {
    const row = await changeCallStatus(db, callIdOf(req), req.body, ctx(req));
    // Travel allowance for everyone on the visit (never blocks the status change)
    if (row.status === 'Completed') await claimsForCompletedCall(mapsDeps, row.id);
    res.json(row);
  });

  // Work not finished today: record it, wait for a new date
  api.post('/calls/:callId/leave', async (req, res) => {
    const row = await leaveCall(db, callIdOf(req), req.body, ctx(req));
    await claimsForCompletedCall(mapsDeps, row.id);
    res.json(row);
  });

  // --- Maps: trip, job map, customer tracking link --------------------------------------
  api.post('/calls/:callId/trip', async (req, res) => {
    res.json(await tripAction(mapsDeps, callIdOf(req), req.body, { userId: req.user!.id }));
  });
  api.get('/calls/:callId/job-map', async (req, res) => {
    res.json(await jobMap(mapsDeps, callIdOf(req), { userId: req.user!.id }));
  });
  api.get('/calls/:callId/track-link', async (req, res) => {
    const c = await getCall(db, callIdOf(req));
    if (!(await canOnCall(db, ctx(req), c, 'read'))) throw new HttpError(404, 'Service call not found.');
    res.json(await trackShare(db, c.id, baseUrl(req)));
  });
  api.post('/calls/:callId/track-link/reset', async (req, res) => {
    const c = await getCall(db, callIdOf(req));
    if (!(await canOnCall(db, ctx(req), c, 'write'))) refuse(req.access!, 'Service Call', 'write');
    await resetTrackToken(db, c.id);
    res.json(await trackShare(db, c.id, baseUrl(req)));
  });
  api.post('/my/locations', rateLimit(240, 60 * 60_000, (req) => `u${req.user!.id}`), async (req, res) => {
    res.json(await recordMyLocations(db, req.body, { userId: req.user!.id }));
  });
  api.get('/maps/route', async (req, res) => {
    res.json(await routeBetween(mapsDeps, req.query));
  });
  // Read a pin from pasted text or a Google Maps link (short links are opened on the server)
  api.post('/maps/parse', async (req, res) => {
    const text = String((req.body as { text?: unknown } | undefined)?.text ?? '').trim().slice(0, 2000);
    let point = parseLocationText(text);
    if (!point && SHORT_MAP_LINK.test(text)) point = await resolveMapLink(text).catch(() => null);
    if (!point) throw invalid({ text: 'No location found. Paste a Google Maps link or "latitude, longitude".' });
    res.json(point);
  });
  api.post('/customers/:customerId/sites/:siteId/location-request', async (req, res) => {
    res.json(await createLocationRequest(db, Number(req.params.customerId), Number(req.params.siteId), req.user!.id, baseUrl(req)));
  });
  api.post('/sites/:siteId/location/device', async (req, res) => {
    res.json(await saveLocationFromDevice(db, Number(req.params.siteId), req.body, { userId: req.user!.id, access: req.access! }));
  });

  // Live map (coordinator)
  api.get('/live/engineers', async (req, res) => {
    const zoneId = Number(req.query.zoneId) || undefined;
    res.json(await liveBoard(db, config.timezone, zoneId));
  });
  api.get('/live/engineers/:engineerId/trail', async (req, res) => {
    res.json(await trail(db, Number(req.params.engineerId), String(req.query.date ?? today()), config.timezone));
  });

  // Travel allowance
  api.get('/travel/settings', async (_req, res) => {
    res.json(await getTravelSettings(db));
  });
  api.put('/travel/settings', async (req, res) => {
    if (!req.access!.isAdmin) throw new HttpError(403, 'Only Admin can change Travel Settings.');
    res.json(await saveTravelSettings(db, req.body));
  });
  api.get('/travel/claims', async (req, res) => {
    const list = await listClaims(db, req.query, { userId: req.user!.id, access: req.access! });
    if (req.query.format === 'csv') {
      res.setHeader('Content-Type', 'text/csv; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="travel-allowance-${req.query.from ?? 'all'}-to-${req.query.to ?? 'all'}.csv"`);
      res.send(claimsCsv(list));
      return;
    }
    res.json(list);
  });
  api.put('/travel/claims/:claimId', async (req, res) => {
    res.json(await adjustClaim(db, Number(req.params.claimId), req.body));
  });
  api.post('/travel/claims/:claimId/recalculate', async (req, res) => {
    res.json(await recalculateClaim(mapsDeps, Number(req.params.claimId)));
  });
  api.post('/travel/claims/decide', async (req, res) => {
    res.json(await decideClaims(db, req.body, req.user!.id));
  });
  api.put('/calls/:callId/charges', async (req, res) => {
    res.json(await saveCharges(db, callIdOf(req), req.body, ctx(req)));
  });
  api.post('/calls/:callId/approval', async (req, res) => {
    res.json(await recordApproval(db, callIdOf(req), req.body, ctx(req)));
  });
  api.put('/calls/:callId/billing', async (req, res) => {
    res.json(await saveBilling(db, callIdOf(req), req.body, ctx(req)));
  });
  api.post('/calls/:callId/activities', async (req, res) => {
    res.status(201).json(await addCallNote(db, callIdOf(req), req.body, ctx(req)));
  });

  // Rate card
  api.get('/rate-card', async (_req, res) => {
    res.json(await listRates(db));
  });
  api.post('/rate-card', async (req, res) => {
    res.status(201).json(await saveRate(db, req.body));
  });
  api.put('/rate-card/tax', async (req, res) => {
    res.json(await saveDefaultTaxRate(db, req.body));
  });
  api.put('/rate-card/:rateId', async (req, res) => {
    res.json(await saveRate(db, req.body, id(req, 'rateId', 'Rate')));
  });

  // Notifications: everyone sees only their own
  api.get('/notifications', async (req, res) => {
    res.json(await listMine(db, req.user!.id, { unreadOnly: req.query.unread === '1', limit: Number(req.query.limit) || 30 }));
  });
  api.post('/notifications/read', async (req, res) => {
    res.json(await markRead(db, req.user!.id, req.body));
  });
  api.get('/push/devices', async (req, res) => {
    res.json({ publicKey: pushPublicKey(), devices: await myDevices(db, req.user!.id) });
  });
  api.post('/push/subscribe', async (req, res) => {
    if (!pushPublicKey()) throw new HttpError(409, 'Phone notifications are not set up on the server yet (VAPID keys missing). Ask the admin to run: npm run vapid');
    res.json(await subscribe(db, req.user!.id, req.body));
  });
  api.post('/push/unsubscribe', async (req, res) => {
    res.json(await unsubscribe(db, req.user!.id, req.body));
  });
  api.post('/push/test', async (req, res) => {
    await notify(db, [req.user!.id], { kind: 'test', title: 'Test notification', body: 'HelpDesk Pro notifications are working on this device.', link: '/notifications' }, null);
    res.json({ ok: true });
  });

  return api;
}
