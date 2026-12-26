/**
 * 1.13 Roles and permissions, ERPNext style.
 *
 *  - A user has one or more roles (directly, or through a Role Profile).
 *  - Role Permission Manager: for each document type and role, tick the actions
 *    (Read, Create, Write, Delete, ...) and "Only If Creator".
 *  - A user may do an action if ANY of their roles allows it. If every role that
 *    allows it has "Only If Creator", it is limited to their own records.
 *  - Admin is a system role: every permission, always.
 *
 * Everything is checked on the server; the screens only hide what you can't use.
 */
import { and, eq, inArray } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import type { Db } from '../db/client.js';
import { ADMIN_ROLE, docPermissions, permissionLevelFields, roleProfileRoles, roles, userRoles, type Ticket, type TicketStatus, type User } from '../db/schema.js';
type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
import { HttpError, shownName } from '../lib/errors.js';

export const ACTION_LABELS = {
  read: 'Read',
  create: 'Create',
  write: 'Write',
  delete: 'Delete',
  status: 'Change status',
  cancel: 'Cancel',
  close: 'Close',
  reopen: 'Reopen',
  sync: 'Sync from ERPNext',
  assign: 'Schedule / assign',
  overbook: 'Overbook engineer',
  override: 'Override skill recommendation',
  charges: 'Edit charges',
  approve: 'Record customer approval',
  billing: 'Invoice & payment',
  complete: 'Start / complete work',
  submit: 'Submit',
  print: 'Print / PDF',
  export: 'Export',
  report: 'Report (dashboards)',
  whatsapp: 'WhatsApp',
  email: 'Send email',
  call: 'Call (dial)',
  generate: 'Generate feedback link',
  send: 'Send feedback request',
  resend: 'Resend / replace link',
  settings: 'Manage settings',
} as const;
export type Action = keyof typeof ACTION_LABELS;

/** The standard columns of the permission grid (ERPNext order). A column shows a tick box only where the action works. */
export const STANDARD_COLUMNS = ['select', 'read', 'write', 'create', 'delete', 'submit', 'cancel', 'amend', 'print', 'email', 'report', 'import', 'export', 'share'] as const;
/** Grid columns HelpDesk Pro has no feature for yet (always shown as a dash). */
export const NOT_YET = { select: 'Coming with User Permissions', amend: 'No amend feature in HelpDesk Pro', import: 'No import feature in HelpDesk Pro', share: 'No record sharing in HelpDesk Pro' } as const;

/** Document types, the actions that mean something for each, and whether "Only If Creator" applies. */
export const DOCTYPES = {
  'Call Management': { actions: ['read', 'write'], owner: false, note: 'Runo telephone-call integration. Read = view authorized calls and summaries. Write = update follow-ups, call notes, and Work Order links for authorized calls.' },
  Ticket: { actions: ['read', 'create', 'write', 'status', 'cancel', 'close', 'reopen', 'print', 'export', 'report'], owner: true, note: 'Own = logged by or assigned to the user. Write = edit fields, notes, feedback. Change status = the normal moves.' },
  Attachment: { actions: ['create', 'delete'], owner: true, note: 'Own = files the user added. Also needs the right to work on the record the file belongs to.' },
  'Service Call': {
    actions: ['read', 'create', 'write', 'assign', 'overbook', 'override', 'charges', 'approve', 'billing', 'complete', 'cancel', 'report'],
    owner: true,
    note: 'Own = calls the user created or coordinates, or where the user is an assigned engineer. Overbook = assign beyond Max Jobs per Day.',
  },
  'Rate Card': { actions: ['read', 'write'], owner: false, note: 'Standard charges and the default GST rate.' },
  'Travel Allowance': {
    actions: ['read', 'write', 'approve'],
    owner: true,
    note: 'Road km base → site per visit. Own = the engineer\'s own claims. Write = correct km (with a reason). Approve here = approve / reject / mark paid. Travel settings: Admin.',
  },
  Project: {
    actions: ['read', 'sync', 'write', 'report', 'export'],
    owner: false,
    note: 'ERPNext Projects (read-only copy). Read = see projects and choose one on a new work order. Write = change the project of an existing work order. Sync = pull projects from ERPNext. Report = Project 360° Dashboard. Export = project reports.',
  },
  'Customer Feedback': {
    actions: ['read', 'generate', 'send', 'resend', 'export', 'settings'],
    owner: false,
    note: 'Feedback links sent after a work order is completed, and the answers. Send = open WhatsApp with the link. Resend = replace an unanswered link with a new one. Settings = Google Review link, link validity.',
  },
  'Live Location': { actions: ['read'], owner: false, note: 'Live map of engineers and their GPS trail.' },
  Attendance: { actions: ['read'], owner: true, note: 'Attendance history and status. Independent of Live Map.' },
  'Service Report': {
    actions: ['read', 'write', 'submit', 'approve', 'print'],
    owner: true,
    note: 'Engineer completion reports (one per visit). Own = reports of visits the user works on. Write = edit a draft. Submit = final submission (completes the visit). Approve here = verify or reject a submitted report.',
  },
  'Engineer Performance': {
    actions: ['read', 'write', 'export'],
    owner: true,
    note: 'Performance analytics and Lystloc visit checks. Own = the engineer linked to the user. Write = review flagged visits and link check-ins. Settings: Admin only.',
  },
  'Serial Number': {
    actions: ['read', 'sync', 'print', 'export'],
    owner: false,
    note: 'Serial Number & Warranty Verification (from ERPNext). Read = search and verify serial numbers and warranty. Sync = refresh from ERPNext (one serial or a whole customer). Level 1 Sales details = Sales Order, salesperson, quantity and Sales Invoice.',
  },
  Customer: { actions: ['read', 'sync'], owner: false, note: 'Customers come from ERPNext; Sync runs the ERPNext pull.' },
  Contact: { actions: ['read', 'create', 'write', 'delete'], owner: false, note: '' },
  Communication: {
    actions: ['read', 'whatsapp', 'email', 'call'],
    owner: false,
    note: 'WhatsApp / Email / Call icons on customers and work orders. Read = see the customer\'s communication history.',
  },
  Site: { actions: ['read', 'create', 'write', 'delete'], owner: false, note: '' },
  Zone: { actions: ['read', 'create', 'write', 'delete'], owner: false, note: 'Setup → Zones: zone name, state and the cities / areas it covers. Delete only when no site or engineer uses it.' },
  Asset: { actions: ['read', 'create', 'write', 'delete'], owner: false, note: '' },
  'AMC Contract': { actions: ['read', 'create', 'write', 'delete', 'report'], owner: false, note: 'Write includes renew and link assets.' },
  Engineer: { actions: ['read', 'create', 'write', 'delete', 'report'], owner: false, note: 'Report = the Engineers dashboard.' },
  Skill: { actions: ['read', 'create', 'write'], owner: false, note: '' },
  'Ticket Category': { actions: ['read', 'create', 'write'], owner: false, note: '' },
  'SLA Policy': { actions: ['read', 'create', 'write'], owner: false, note: '' },
  Holiday: { actions: ['read', 'create', 'write', 'delete', 'sync'], owner: false, note: 'Business hours and holidays. Sync reads the ERPNext Holiday List.' },
  'Sync Log': { actions: ['read', 'sync'], owner: false, note: 'ERPNext sync runs and failures. Sync = run a sync now or retry a failed run. Readers get an alert when a sync starts failing.' },
  'Dropdown Option': { actions: ['read', 'write'], owner: false, note: 'Setup → Dropdown Options: add, rename, hide, delete and order the values of drop-down lists. Keep it for Admin only.' },
  User: { actions: ['read', 'create', 'write'], owner: false, note: 'Users screen.' },
  Role: { actions: ['read', 'write'], owner: false, note: 'Roles, role profiles and this permission screen. Keep it for Admin only.' },
} as const satisfies Record<string, { actions: readonly Action[]; owner: boolean; note: string }>;
export type Doctype = keyof typeof DOCTYPES;
export const DOCTYPE_NAMES = Object.keys(DOCTYPES) as Doctype[];

/** Module of each document type (filter in the permission manager). */
export const MODULE_OF: Record<Doctype, string> = {
  'Call Management': 'Service',
  Ticket: 'Service', 'Service Call': 'Service', 'Serial Number': 'Service', 'Service Report': 'Service', 'Customer Feedback': 'Service', Project: 'Service', Attachment: 'Service', Communication: 'Service', 'Rate Card': 'Service',
  Customer: 'Customers', Contact: 'Customers', Site: 'Customers', Asset: 'Customers', 'AMC Contract': 'Customers',
  Engineer: 'Field', 'Engineer Performance': 'Field', 'Live Location': 'Field', Attendance: 'Field', 'Travel Allowance': 'Field', Skill: 'Field',
  Zone: 'Setup', 'Ticket Category': 'Setup', 'SLA Policy': 'Setup', Holiday: 'Setup', 'Dropdown Option': 'Setup', 'Sync Log': 'Setup',
  User: 'Administration', Role: 'Administration',
};

/**
 * Fields that can be put on a permission level above 0. Each is a group of keys as they appear in API answers.
 * `keys` are hidden in every answer (the names are unique to these figures); `pathKeys` only on matching addresses
 * (names like "lines" or "value" that mean other things elsewhere).
 */
export type FieldDef = { key: string; label: string; keys: string[]; pathKeys?: [RegExp, string[]][] };
export const LEVEL_FIELDS: Partial<Record<Doctype, FieldDef[]>> = {
  Ticket: [{ key: 'serviceCharge', label: 'Service charge', keys: ['serviceCharge'] }],
  'Serial Number': [
    {
      key: 'salesDetails',
      label: 'Sales Order, quantity and Sales Invoice',
      keys: [],
      pathKeys: [
        [/^\/serials/, ['salesOrder', 'salesOrderDate', 'salesOrderStatus', 'salesOrderQty', 'salesInvoice', 'invoiceDate']],
        [/^\/tickets/, ['salesOrder']],
      ],
    },
    { key: 'salesperson', label: 'Salesperson', keys: ['salesperson'] },
  ],
  'Service Call': [
    {
      key: 'estimate',
      label: 'Estimate (charge lines, GST, total)',
      keys: ['estimatedTotal'],
      pathKeys: [
        [/^\/calls\/\d+$/, ['lines', 'totals']],
        [/^\/(service-reports(\/\d+)?|calls\/\d+\/service-report)$/, ['charges']],
      ],
    },
    { key: 'approvalAmount', label: 'Customer approved amount', keys: ['approvedAmount'] },
    { key: 'billing', label: 'Actual charge, invoice and payment', keys: ['actualCharge', 'invoiceRef', 'invoiceStatus', 'paymentStatus'] },
  ],
  'AMC Contract': [{ key: 'contractValue', label: 'Contract value', keys: ['contractValue'], pathKeys: [[/^\/dashboard\/amc$/, ['value']]] }],
};

/** 'all' = any record, 'own' = only own records. */
export type Level = 'all' | 'own';
export type Perms = Partial<Record<Doctype, Partial<Record<Action, Level>>>>;
/** Field levels the user may read / write per document type (always includes 0 when the document can be read). */
export type FieldAccess = Partial<Record<Doctype, { read: number[]; write: number[] }>>;
export type Access = {
  roles: string[];
  isAdmin: boolean;
  perms: Perms;
  levels: FieldAccess;
  /** Field groups the user may not read / may not write, per document type (keys of LEVEL_FIELDS). */
  noRead: Partial<Record<Doctype, string[]>>;
  noWrite: Partial<Record<Doctype, string[]>>;
};

/** Every permission (for Admin). */
function everything(): Perms {
  const p: Perms = {};
  for (const d of DOCTYPE_NAMES) p[d] = Object.fromEntries(DOCTYPES[d].actions.map((a) => [a, 'all' as Level]));
  return p;
}

/** The user's roles (own + role profile) and what they allow. */
export async function loadAccess(db: Db, user: Pick<User, 'id' | 'roleProfileId'>): Promise<Access> {
  const direct = await db.select({ id: roles.id, name: roles.name }).from(userRoles).innerJoin(roles, eq(roles.id, userRoles.roleId)).where(and(eq(userRoles.userId, user.id), eq(roles.isActive, true)));
  const fromProfile = user.roleProfileId
    ? await db.select({ id: roles.id, name: roles.name }).from(roleProfileRoles).innerJoin(roles, eq(roles.id, roleProfileRoles.roleId)).where(and(eq(roleProfileRoles.profileId, user.roleProfileId), eq(roles.isActive, true)))
    : [];
  const all = new Map([...direct, ...fromProfile].map((r) => [r.id, r.name]));
  const names = [...all.values()].sort();
  if (names.includes(ADMIN_ROLE)) return { roles: names, isAdmin: true, perms: everything(), levels: {}, noRead: {}, noWrite: {} };
  const rows = all.size ? await db.select().from(docPermissions).where(and(inArray(docPermissions.roleId, [...all.keys()]), eq(docPermissions.isEnabled, true))) : [];
  return buildAccess(names, rows, await fieldLevels(db));
}

/** Field group -> level, per document type (fields not listed are level 0). */
export async function fieldLevels(db: Db | Tx) {
  const out: Partial<Record<Doctype, Record<string, number>>> = {};
  for (const f of await db.select().from(permissionLevelFields)) (out[f.doctype as Doctype] ??= {})[f.fieldName] = f.permlevel;
  return out;
}

type Rule = { doctype: string; permlevel: number; actions: string[]; onlyIfOwner: boolean };
/** What a set of rules allows (used for logins and for "Test Permissions"). */
export function buildAccess(names: string[], rows: Rule[], fields: Partial<Record<Doctype, Record<string, number>>>): Access {
  const perms: Perms = {};
  const levels: FieldAccess = {};
  for (const row of rows) {
    const d = row.doctype as Doctype;
    if (!DOCTYPES[d]) continue;
    if (row.permlevel > 0) {
      const l = (levels[d] ??= { read: [], write: [] });
      if (row.actions.includes('read') || row.actions.includes('write')) l.read.push(row.permlevel);
      if (row.actions.includes('write')) l.write.push(row.permlevel);
      continue;
    }
    const valid = DOCTYPES[d].actions as readonly string[];
    const level: Level = row.onlyIfOwner && DOCTYPES[d].owner ? 'own' : 'all';
    const entry = (perms[d] ??= {});
    for (const a of row.actions) {
      if (!valid.includes(a)) continue;
      if (entry[a as Action] !== 'all') entry[a as Action] = level;
    }
  }
  const noRead: Access['noRead'] = {};
  const noWrite: Access['noWrite'] = {};
  for (const d of DOCTYPE_NAMES) {
    const canRead = !!perms[d]?.read;
    const l = levels[d] ?? { read: [], write: [] };
    if (canRead) l.read.unshift(0);
    // Level 0 fields are written with the document's own Write / Create rights
    if (perms[d]?.write || perms[d]?.create) l.write.unshift(0);
    if (l.read.length || l.write.length) levels[d] = { read: [...new Set(l.read)], write: [...new Set(l.write)] };
    for (const f of LEVEL_FIELDS[d] ?? []) {
      const at = fields[d]?.[f.key] ?? 0;
      // Higher levels need Read on the document itself (ERPNext rule)
      if (!(canRead && l.read.includes(at))) (noRead[d] ??= []).push(f.key);
      if (!(canRead && l.write.includes(at))) (noWrite[d] ??= []).push(f.key);
    }
  }
  return { roles: names, isAdmin: false, perms, levels, noRead, noWrite };
}

export const fieldReadable = (access: Access, doctype: Doctype, field: string) => access.isAdmin || !access.noRead[doctype]?.includes(field);
export const fieldWritable = (access: Access, doctype: Doctype, field: string) => access.isAdmin || !access.noWrite[doctype]?.includes(field);
/** "Not permitted" for a protected field. */
export function refuseField(doctype: Doctype, field: string, how: 'read' | 'write'): never {
  const label = LEVEL_FIELDS[doctype]?.find((f) => f.key === field)?.label ?? field;
  throw new HttpError(403, `Not permitted: ${how === 'write' ? 'change' : 'see'} "${label}" on ${shownName(doctype)}. It is on a restricted permission level. Ask an Admin.`);
}

/** 'all', 'own' or false. */
export const level = (access: Access, doctype: Doctype, action: Action): Level | false => access.perms[doctype]?.[action] ?? false;
export const can = (access: Access, doctype: Doctype, action: Action) => level(access, doctype, action) !== false;

const roleText = (access: Access) => (access.roles.length ? access.roles.join(', ') : 'no role');
export function refuse(access: Access, doctype: Doctype, action: Action): never {
  throw new HttpError(403, `Not permitted: ${ACTION_LABELS[action]} on ${shownName(doctype)}. Your roles: ${roleText(access)}. Ask an Admin to change it in Role Permissions.`);
}

/** Route guard: needs the action on the doctype (any level). */
export function requirePerm(doctype: Doctype, action: Action) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!can(req.access!, doctype, action)) refuse(req.access!, doctype, action);
    next();
  };
}

// ---- Tickets --------------------------------------------------------------------

type TicketOwner = Pick<Ticket, 'agentId' | 'createdBy'>;
const owns = (userId: number, t: TicketOwner) => t.agentId === userId || t.createdBy === userId;

/** Can the user do this action on this ticket (all tickets, or own and it is theirs)? */
export function canOnTicket(access: Access, userId: number, t: TicketOwner, action: Action) {
  const l = level(access, 'Ticket', action);
  return l === 'all' || (l === 'own' && owns(userId, t));
}

/** Notes, files: write or change-status rights on the ticket. */
export const canWorkOnTicket = (access: Access, userId: number, t: TicketOwner) =>
  canOnTicket(access, userId, t, 'write') || canOnTicket(access, userId, t, 'status');

/** The action a status move needs. */
export function actionForMove(from: TicketStatus, to: TicketStatus): Action {
  if (to === 'Cancelled') return 'cancel';
  if (to === 'Closed') return 'close';
  if ((from === 'Resolved' || from === 'Closed') && to === 'In Progress') return 'reopen';
  return 'status';
}

/** Ticket list filter: null = all tickets, or "own" tickets only, or none. */
export function ticketScope(access: Access): 'all' | 'own' | 'none' {
  const l = level(access, 'Ticket', 'read');
  return l === 'all' ? 'all' : l === 'own' ? 'own' : 'none';
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      access?: Access;
    }
  }
}
