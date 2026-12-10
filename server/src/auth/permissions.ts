/**
 * 1.13 Roles: who may do what. Checked on the server for every request.
 *
 *  Admin               everything, including users
 *  Service Coordinator all tickets, planner, masters (sites, assets, AMC, engineers, categories, SLA)
 *  Manager             all tickets, reports, approvals; same rights as the coordinator
 *  Support Agent       creates tickets; works on own tickets (assigned to or logged by them);
 *                      reads masters; cannot cancel, close or put on hold for material
 *  Engineer            own tickets only (assigned to them): notes, photos, In Progress / Visit Required / Resolved
 *  Director            reads everything, changes nothing
 */
import type { NextFunction, Request, Response } from 'express';
import type { Role, Ticket, TicketStatus, User } from '../db/schema.js';
import { HttpError } from '../lib/errors.js';

const ALL: Role[] = ['Admin', 'Service Coordinator', 'Support Agent', 'Engineer', 'Manager', 'Director'];
const MANAGERS: Role[] = ['Admin', 'Service Coordinator', 'Manager'];

export const PERMISSIONS = {
  manageUsers: ['Admin'],
  editMasters: MANAGERS, // contacts, sites, assets, AMC, engineers, skills, categories, SLA, zones, holidays
  syncErpnext: MANAGERS,
  createTicket: ['Admin', 'Service Coordinator', 'Manager', 'Support Agent'],
  seeAllTickets: ['Admin', 'Service Coordinator', 'Manager', 'Director'],
  read: ALL,
} satisfies Record<string, Role[]>;

export type Permission = keyof typeof PERMISSIONS;

export const can = (user: Pick<User, 'role'>, permission: Permission) => (PERMISSIONS[permission] as Role[]).includes(user.role);
export const isAdmin = (user: Pick<User, 'role'>) => user.role === 'Admin';

/** Route guard. */
export function requirePermission(permission: Permission) {
  return (req: Request, _res: Response, next: NextFunction) => {
    if (!req.user || !can(req.user, permission)) throw new HttpError(403, `Your role (${req.user?.role ?? 'none'}) cannot do this.`);
    next();
  };
}

/** Is this ticket the user's own? Agents: assigned or logged by them. Engineers: assigned. */
export function ownsTicket(user: Pick<User, 'id' | 'role'>, t: Pick<Ticket, 'agentId' | 'createdBy'>) {
  if (user.role === 'Engineer') return t.agentId === user.id;
  return t.agentId === user.id || t.createdBy === user.id;
}

export function canSeeTicket(user: Pick<User, 'id' | 'role'>, t: Pick<Ticket, 'agentId' | 'createdBy'>) {
  return can(user, 'seeAllTickets') || ownsTicket(user, t);
}

/** Can change the ticket at all (edit, notes, files, feedback). Directors never. */
export function canWorkOnTicket(user: Pick<User, 'id' | 'role'>, t: Pick<Ticket, 'agentId' | 'createdBy'>) {
  if (user.role === 'Director') return false;
  return MANAGERS.includes(user.role) || ownsTicket(user, t);
}

/** Edit ticket fields (not engineers: they only report work). */
export function canEditTicket(user: Pick<User, 'id' | 'role'>, t: Pick<Ticket, 'agentId' | 'createdBy'>) {
  return user.role !== 'Engineer' && canWorkOnTicket(user, t);
}

/** Status moves by role (spec "Who moves it here"); the allowed-move list still applies on top. */
export function canMoveTo(user: Pick<User, 'id' | 'role'>, t: Pick<Ticket, 'agentId' | 'createdBy' | 'status'>, to: TicketStatus) {
  if (!canWorkOnTicket(user, t)) return false;
  if (MANAGERS.includes(user.role)) return true;
  const reopen = (t.status === 'Resolved' || t.status === 'Closed') && to === 'In Progress';
  if (user.role === 'Engineer') return !reopen && ['In Progress', 'Visit Required', 'Resolved'].includes(to);
  // Support Agent
  return !['Cancelled', 'Closed', 'On Hold: Material'].includes(to);
}

/** Who a ticket move is reserved for, for the error message. */
export function moveRefusal(to: TicketStatus) {
  if (to === 'Cancelled') return 'Only a Service Coordinator or Manager can cancel a ticket.';
  if (to === 'Closed') return 'Only a Service Coordinator or Manager can close a ticket.';
  if (to === 'On Hold: Material') return 'Only a Service Coordinator or Manager can put a ticket on hold for material.';
  return `Your role cannot move this ticket to ${to}.`;
}
