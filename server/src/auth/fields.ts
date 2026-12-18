/**
 * Field-level security (permission levels above 0), enforced for every API answer and every change:
 *
 *  - Reading: fields on a level the user can't read are blanked (null) in every JSON answer, however deep.
 *    The screens get the list of restricted fields from /auth/me so they can hide them.
 *  - Writing: a change to a field on a level the user can't write is refused (403). When the user can't even
 *    read the field, the blank the screen sends back means "unchanged": the stored value is kept.
 *  - Sorting by a hidden field is refused (the order would give the figures away).
 * Exports and PDFs use fieldReadable() themselves.
 */
import { and, eq, isNull } from 'drizzle-orm';
import type { NextFunction, Request, Response } from 'express';
import type { Db } from '../db/client.js';
import { amcContracts, serviceCalls, tickets } from '../db/schema.js';
import { HttpError } from '../lib/errors.js';
import { fieldReadable, fieldWritable, LEVEL_FIELDS, refuseField, type Access, type Doctype } from './permissions.js';

/** Keys to blank for this user on this address. */
export function hiddenKeys(access: Access, path: string): Set<string> {
  const out = new Set<string>();
  if (access.isAdmin) return out;
  for (const [d, groups] of Object.entries(access.noRead) as [Doctype, string[]][]) {
    for (const g of groups) {
      const def = LEVEL_FIELDS[d]?.find((f) => f.key === g);
      if (!def) continue;
      def.keys.forEach((k) => out.add(k));
      for (const [re, keys] of def.pathKeys ?? []) if (re.test(path)) keys.forEach((k) => out.add(k));
    }
  }
  return out;
}

function blank(v: unknown, keys: Set<string>, depth = 0): unknown {
  if (depth > 12 || v === null || typeof v !== 'object') return v;
  if (v instanceof Date) return v;
  if (Array.isArray(v)) return v.map((x) => blank(x, keys, depth + 1));
  const o: Record<string, unknown> = {};
  for (const [k, x] of Object.entries(v as Record<string, unknown>)) o[k] = keys.has(k) ? null : blank(x, keys, depth + 1);
  return o;
}

/** Blank restricted fields in every JSON answer. */
export function fieldReadFilter() {
  return (req: Request, res: Response, next: NextFunction) => {
    const access = req.access;
    if (!access || access.isAdmin) return next();
    const keys = hiddenKeys(access, req.path);
    if (!keys.size) return next();
    if (req.method === 'GET' && typeof req.query.sort === 'string' && keys.has(req.query.sort)) {
      throw new HttpError(403, 'Not permitted: sorting by a restricted field.');
    }
    const json = res.json.bind(res);
    res.json = (body: unknown) => json(blank(body, keys));
    next();
  };
}

type Num = number | null;
const asNum = (v: unknown): Num | undefined => (v === undefined ? undefined : v === null || v === '' ? null : Number(v));
const same = (a: Num | undefined, b: Num) => (a ?? null) === (b ?? null) || (a != null && b != null && Math.abs(a - b) < 0.005);

/**
 * A body field that belongs to a protected field group. When the user can't write it:
 * absent, unchanged, or a blank from a user who can't read it = keep the stored value; anything else = 403.
 */
function guardKey(access: Access, doctype: Doctype, group: string, body: Record<string, unknown>, key: string, current: Num | undefined) {
  if (fieldWritable(access, doctype, group) || !(key in body)) return;
  const v = asNum(body[key]);
  if (current === undefined) {
    // New record: only an empty value is accepted
    if (v === null || v === undefined || (typeof v === 'number' && Number.isNaN(v))) return void delete body[key];
    refuseField(doctype, group, 'write');
  }
  if (same(v, current ?? null) || (v === null && !fieldReadable(access, doctype, group))) {
    body[key] = current ?? null;
    return;
  }
  refuseField(doctype, group, 'write');
}

/** Refuse changes to protected fields the user may not write (runs before the route). */
export function fieldWriteGuard(db: Db) {
  return async (req: Request, _res: Response, next: NextFunction) => {
    const access = req.access;
    if (!access || access.isAdmin || req.method === 'GET' || !req.body || typeof req.body !== 'object' || Buffer.isBuffer(req.body)) return next();
    const body = req.body as Record<string, unknown>;
    const p = req.path;
    let m: RegExpMatchArray | null;
    if (req.method === 'POST' && p === '/tickets') guardKey(access, 'Ticket', 'serviceCharge', body, 'serviceCharge', undefined);
    else if (req.method === 'PUT' && (m = p.match(/^\/tickets\/(\d+)$/))) {
      const [t] = await db.select({ v: tickets.serviceCharge }).from(tickets).where(eq(tickets.id, Number(m[1]))).limit(1);
      if (t) guardKey(access, 'Ticket', 'serviceCharge', body, 'serviceCharge', t.v);
    } else if ((m = p.match(/^\/calls\/(\d+)\/(charges|approval|billing|status)$/))) {
      const group = { charges: 'estimate', approval: 'approvalAmount', billing: 'billing', status: 'billing' }[m[2] as 'charges'];
      if (m[2] === 'status') {
        const [c] = await db.select({ v: serviceCalls.actualCharge }).from(serviceCalls).where(and(eq(serviceCalls.id, Number(m[1])), isNull(serviceCalls.deletedAt))).limit(1);
        if (c && body.actualCharge !== undefined && body.actualCharge !== null && body.actualCharge !== '') guardKey(access, 'Service Call', group, body, 'actualCharge', c.v);
      } else if (!fieldWritable(access, 'Service Call', group)) refuseField('Service Call', group, 'write');
    } else if (req.method === 'POST' && /^\/customers\/\d+\/amc$/.test(p)) guardKey(access, 'AMC Contract', 'contractValue', body, 'contractValue', undefined);
    else if (req.method === 'PUT' && (m = p.match(/^\/customers\/\d+\/amc\/(\d+)$/))) {
      const [a] = await db.select({ v: amcContracts.contractValue }).from(amcContracts).where(eq(amcContracts.id, Number(m[1]))).limit(1);
      if (a) guardKey(access, 'AMC Contract', 'contractValue', body, 'contractValue', a.v);
    }
    next();
  };
}
