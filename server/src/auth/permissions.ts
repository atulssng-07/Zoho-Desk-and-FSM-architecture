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
import { ADMIN_ROLE, docPermissions, roleProfileRoles, roles, userRoles, type Ticket, type TicketStatus, type User } from '../db/schema.js';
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
  charges: 'Edit charges',
  approve: 'Record customer approval',
  billing: 'Invoice & payment',
  complete: 'Start / complete work',
  submit: 'Submit',
  whatsapp: 'WhatsApp',
  email: 'Send email',
  call: 'Call (dial)',
} as const;
export type Action = keyof typeof ACTION_LABELS;

/** Document types, the actions that mean something for each, and whether "Only If Creator" applies. */
export const DOCTYPES = {
  Ticket: { actions: ['read', 'create', 'write', 'status', 'cancel', 'close', 'reopen'], owner: true, note: 'Own = logged by or assigned to the user. Write = edit fields, notes, feedback. Change status = the normal moves.' },
  Attachment: { actions: ['create', 'delete'], owner: true, note: 'Own = files the user added. Also needs the right to work on the record the file belongs to.' },
  'Service Call': {
    actions: ['read', 'create', 'write', 'assign', 'overbook', 'charges', 'approve', 'billing', 'complete', 'cancel'],
    owner: true,
    note: 'Own = calls the user created or coordinates, or where the user is an assigned engineer. Overbook = assign beyond Max Jobs per Day.',
  },
  'Rate Card': { actions: ['read', 'write'], owner: false, note: 'Standard charges and the default GST rate.' },
  'Travel Allowance': {
    actions: ['read', 'write', 'approve'],
    owner: true,
    note: 'Road km base → site per visit. Own = the engineer\'s own claims. Write = correct km (with a reason). Approve here = approve / reject / mark paid. Travel settings: Admin.',
  },
  'Live Location': { actions: ['read'], owner: false, note: 'Live map of engineers and their GPS trail.' },
  'Service Report': {
    actions: ['read', 'write', 'submit', 'approve'],
    owner: true,
    note: 'Engineer completion reports (one per visit). Own = reports of visits the user works on. Write = edit a draft. Submit = final submission (completes the visit). Approve here = verify or reject a submitted report.',
  },
  'Engineer Performance': {
    actions: ['read', 'write'],
    owner: true,
    note: 'Performance analytics and Lystloc visit checks. Own = the engineer linked to the user. Write = review flagged visits and link check-ins. Settings: Admin only.',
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
  'AMC Contract': { actions: ['read', 'create', 'write', 'delete'], owner: false, note: 'Write includes renew and link assets.' },
  Engineer: { actions: ['read', 'create', 'write', 'delete'], owner: false, note: '' },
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

/** 'all' = any record, 'own' = only own records. */
export type Level = 'all' | 'own';
export type Perms = Partial<Record<Doctype, Partial<Record<Action, Level>>>>;
export type Access = { roles: string[]; isAdmin: boolean; perms: Perms };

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
  if (names.includes(ADMIN_ROLE)) return { roles: names, isAdmin: true, perms: everything() };

  const rows = all.size ? await db.select().from(docPermissions).where(inArray(docPermissions.roleId, [...all.keys()])) : [];
  const perms: Perms = {};
  for (const row of rows) {
    const d = row.doctype as Doctype;
    if (!DOCTYPES[d]) continue;
    const valid = DOCTYPES[d].actions as readonly string[];
    const level: Level = row.onlyIfOwner && DOCTYPES[d].owner ? 'own' : 'all';
    const entry = (perms[d] ??= {});
    for (const a of row.actions) {
      if (!valid.includes(a)) continue;
      if (entry[a as Action] !== 'all') entry[a as Action] = level;
    }
  }
  return { roles: names, isAdmin: false, perms };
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
