/**
 * Global search (top bar): work orders, visits, customers, contacts, sites, assets, engineers, AMC.
 * Only the kinds the user can read in full are searched; at most 5 hits each.
 */
import { matchesTicketNumber } from '../tickets/number-search.js';
import { and, desc, eq, ilike, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { Access } from '../auth/permissions.js';
import { level } from '../auth/permissions.js';
import type { Db } from '../db/client.js';
import { amcContracts, assets, contacts, customers, engineers, serviceCalls, sites, tickets } from '../db/schema.js';

export type Hit = { kind: string; id: number; title: string; sub: string; to: string };
const LIMIT = 5;

export async function globalSearch(db: Db, access: Access, raw: string) {
  const q = raw.trim().slice(0, 80);
  if (q.length < 2) return { q, groups: [] as { kind: string; label: string; hits: Hit[] }[] };
  const like = `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;
  const digits = q.replace(/\D/g, '');
  const phone = (col: Parameters<typeof ilike>[0]): SQL | undefined => (digits.length >= 4 ? sql`regexp_replace(${col}, '\\D', '', 'g') like ${`%${digits}%`}` : undefined);
  const all = (doc: Parameters<typeof level>[1]) => access.isAdmin || level(access, doc, 'read') === 'all';
  const groups: { kind: string; label: string; hits: Hit[] }[] = [];
  const push = (kind: string, label: string, hits: Hit[]) => hits.length && groups.push({ kind, label, hits });

  const jobs: Promise<void>[] = [];
  if (all('Ticket'))
    jobs.push(
      db
        .select({ id: tickets.id, no: tickets.ticketNo, subject: tickets.subject, status: tickets.status, customer: customers.customerName })
        .from(tickets)
        .innerJoin(customers, eq(customers.id, tickets.customerId))
        .where(and(isNull(tickets.deletedAt), or(matchesTicketNumber(like), ilike(tickets.subject, like), ilike(tickets.callerName, like), phone(tickets.callerMobile))))
        .orderBy(desc(tickets.id))
        .limit(LIMIT)
        .then((r) => void push('workorder', 'Work Orders', r.map((x) => ({ kind: 'workorder', id: x.id, title: `${x.no} · ${x.subject}`, sub: `${x.customer} · ${x.status}`, to: `/tickets/${x.id}` })))),
    );
  if (all('Service Call'))
    jobs.push(
      db
        .select({ id: serviceCalls.id, no: serviceCalls.callNo, subject: serviceCalls.subject, status: serviceCalls.status, date: serviceCalls.scheduledDate })
        .from(serviceCalls)
        .where(and(isNull(serviceCalls.deletedAt), or(ilike(serviceCalls.callNo, like), ilike(serviceCalls.subject, like))))
        .orderBy(desc(serviceCalls.id))
        .limit(LIMIT)
        .then((r) => void push('visit', 'Service visits', r.map((x) => ({ kind: 'visit', id: x.id, title: `${x.no} · ${x.subject}`, sub: `${x.status}${x.date ? ` · ${x.date}` : ''}`, to: `/calls/${x.id}` })))),
    );
  if (all('Customer'))
    jobs.push(
      db
        .select({ id: customers.id, name: customers.customerName, erp: customers.erpnextId, status: customers.status })
        .from(customers)
        .where(and(isNull(customers.deletedAt), or(ilike(customers.customerName, like), ilike(customers.erpnextId, like), ilike(customers.gstin, like))))
        .orderBy(customers.customerName)
        .limit(LIMIT)
        .then((r) => void push('customer', 'Customers', r.map((x) => ({ kind: 'customer', id: x.id, title: x.name, sub: [x.erp, x.status !== 'Active' ? x.status : ''].filter(Boolean).join(' · '), to: `/customers/${x.id}` })))),
    );
  if (all('Contact'))
    jobs.push(
      db
        .select({ id: contacts.id, name: contacts.contactName, mobile: contacts.mobile, customerId: contacts.customerId, customer: customers.customerName })
        .from(contacts)
        .innerJoin(customers, eq(customers.id, contacts.customerId))
        .where(and(isNull(contacts.deletedAt), or(ilike(contacts.contactName, like), ilike(contacts.email, like), phone(contacts.mobile), phone(contacts.whatsapp))))
        .orderBy(contacts.contactName)
        .limit(LIMIT)
        .then((r) => void push('contact', 'Contacts', r.map((x) => ({ kind: 'contact', id: x.id, title: x.name, sub: `${x.customer}${x.mobile ? ` · ${x.mobile}` : ''}`, to: `/customers/${x.customerId}/contacts/${x.id}/edit` })))),
    );
  if (all('Site'))
    jobs.push(
      db
        .select({ id: sites.id, name: sites.siteName, code: sites.siteCode, city: sites.city, customerId: sites.customerId, customer: customers.customerName })
        .from(sites)
        .innerJoin(customers, eq(customers.id, sites.customerId))
        .where(and(isNull(sites.deletedAt), or(ilike(sites.siteName, like), ilike(sites.siteCode, like), ilike(sites.city, like), ilike(sites.address, like))))
        .orderBy(sites.siteName)
        .limit(LIMIT)
        .then((r) => void push('site', 'Sites', r.map((x) => ({ kind: 'site', id: x.id, title: `${x.name} (${x.city})`, sub: `${x.customer} · ${x.code}`, to: `/customers/${x.customerId}/sites/${x.id}/edit` })))),
    );
  if (all('Asset'))
    jobs.push(
      db
        .select({ id: assets.id, code: assets.assetCode, category: assets.category, brand: assets.brand, model: assets.modelNo, serial: assets.serialNo, customerId: sites.customerId, site: sites.siteName })
        .from(assets)
        .innerJoin(sites, eq(sites.id, assets.siteId))
        .where(and(isNull(assets.deletedAt), or(ilike(assets.assetCode, like), ilike(assets.serialNo, like), ilike(assets.modelNo, like), ilike(assets.ipAddress, like))))
        .orderBy(assets.assetCode)
        .limit(LIMIT)
        .then((r) => void push('asset', 'Assets', r.map((x) => ({ kind: 'asset', id: x.id, title: `${x.code} · ${[x.brand, x.model].filter(Boolean).join(' ') || x.category}`, sub: `${x.site}${x.serial ? ` · S/N ${x.serial}` : ''}`, to: `/customers/${x.customerId}/assets/${x.id}/edit` })))),
    );
  if (all('Engineer'))
    jobs.push(
      db
        .select({ id: engineers.id, name: engineers.engineerName, mobile: engineers.mobile, designation: engineers.designation, status: engineers.status })
        .from(engineers)
        .where(and(isNull(engineers.deletedAt), or(ilike(engineers.engineerName, like), ilike(engineers.erpnextEmployeeId, like), ilike(engineers.lystlocEmployeeId, like), phone(engineers.mobile))))
        .orderBy(engineers.engineerName)
        .limit(LIMIT)
        .then((r) => void push('engineer', 'Engineers', r.map((x) => ({ kind: 'engineer', id: x.id, title: x.name, sub: [x.designation, x.mobile, x.status !== 'Active' ? x.status : ''].filter(Boolean).join(' · '), to: `/engineers/${x.id}/edit` })))),
    );
  if (all('AMC Contract'))
    jobs.push(
      db
        .select({ id: amcContracts.id, no: amcContracts.contractNo, type: amcContracts.contractType, end: amcContracts.endDate, customerId: amcContracts.customerId, customer: customers.customerName })
        .from(amcContracts)
        .innerJoin(customers, eq(customers.id, amcContracts.customerId))
        .where(and(isNull(amcContracts.deletedAt), or(ilike(amcContracts.contractNo, like), ilike(amcContracts.erpnextSo, like), ilike(customers.customerName, like))))
        .orderBy(desc(amcContracts.id))
        .limit(LIMIT)
        .then((r) => void push('amc', 'AMC Contracts', r.map((x) => ({ kind: 'amc', id: x.id, title: `${x.no} · ${x.customer}`, sub: `${x.type}${x.end ? ` · till ${x.end}` : ''}`, to: `/customers/${x.customerId}/amc/${x.id}` })))),
    );
  await Promise.all(jobs);
  const order = ['workorder', 'visit', 'customer', 'contact', 'site', 'asset', 'engineer', 'amc'];
  groups.sort((a, b) => order.indexOf(a.kind) - order.indexOf(b.kind));
  return { q, groups };
}
