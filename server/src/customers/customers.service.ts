/**
 * 1.1 Customer: read-only. Rows are written only by the ERPNext sync.
 */
import { and, asc, count, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { amcContracts, assets, contacts, customers, type CustomerStatus } from '../db/schema.js';
import { notFound } from '../lib/errors.js';
import { assetCountsBySite } from '../assets/assets.service.js';
import { sitesOfCustomer } from '../sites/sites.service.js';

export type CustomerListQuery = { q?: string; status?: CustomerStatus; page: number; pageSize: number };

/** Escape % and _ so a search for "50%" means the text 50%. */
const likePattern = (text: string) => `%${text.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

// Inside the sub-queries below, the customer's id is written out in full
// ("customers"."id"): a bare "id" would mean the contact's own id.
export async function listCustomers(db: Db, query: CustomerListQuery) {
  const conditions = [isNull(customers.deletedAt)];

  const q = query.q?.trim();
  if (q) {
    const pattern = likePattern(q);
    // Search by name, ERPNext ID, GSTIN or any (not removed) contact's mobile
    const byMobile = db
      .select({ id: contacts.customerId })
      .from(contacts)
      .where(and(ilike(contacts.mobile, pattern), isNull(contacts.deletedAt)));
    conditions.push(
      or(
        ilike(customers.customerName, pattern),
        ilike(customers.erpnextId, pattern),
        ilike(customers.gstin, pattern),
        inArray(customers.id, byMobile),
      )!,
    );
  }
  if (query.status) conditions.push(eq(customers.status, query.status));

  const where = and(...conditions);

  const [{ total } = { total: 0 }] = await db.select({ total: count() }).from(customers).where(where);

  const items = await db
    .select({
      id: customers.id,
      customerName: customers.customerName,
      erpnextId: customers.erpnextId,
      customerGroup: customers.customerGroup,
      status: customers.status,
      contactsCount: sql<number>`(select count(*)::int from contacts c where c.customer_id = "customers"."id" and c.deleted_at is null)`,
      primaryContactName: sql<string | null>`(select c.contact_name from contacts c where c.customer_id = "customers"."id" and c.is_primary and c.deleted_at is null limit 1)`,
      primaryContactMobile: sql<string | null>`(select c.mobile from contacts c where c.customer_id = "customers"."id" and c.is_primary and c.deleted_at is null limit 1)`,
    })
    .from(customers)
    .where(where)
    .orderBy(asc(customers.customerName), asc(customers.id))
    .limit(query.pageSize)
    .offset((query.page - 1) * query.pageSize);

  return {
    items: items.map((c) => ({
      ...c,
      primaryContact: c.primaryContactName ? { name: c.primaryContactName, mobile: c.primaryContactMobile ?? '' } : null,
      primaryContactName: undefined,
      primaryContactMobile: undefined,
    })),
    page: query.page,
    pageSize: query.pageSize,
    total,
    pages: Math.max(1, Math.ceil(total / query.pageSize)),
  };
}

export async function getCustomer(db: Db, id: number) {
  const [customer] = await db
    .select()
    .from(customers)
    .where(and(eq(customers.id, id), isNull(customers.deletedAt)))
    .limit(1);
  if (!customer) throw notFound('Customer');
  return customer;
}

export async function getCustomerWithContacts(db: Db, id: number) {
  const customer = await getCustomer(db, id);
  const rows = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.customerId, id), isNull(contacts.deletedAt)))
    .orderBy(desc(contacts.isPrimary), asc(contacts.contactName), asc(contacts.id));
  const siteRows = await sitesOfCustomer(db, id);
  const counts = await assetCountsBySite(db, siteRows.map((s) => s.id));
  const [{ assetsTotal } = { assetsTotal: 0 }] = await db
    .select({ assetsTotal: count() })
    .from(assets)
    .where(and(eq(assets.customerId, id), isNull(assets.deletedAt)));
  const [{ amcTotal } = { amcTotal: 0 }] = await db
    .select({ amcTotal: count() })
    .from(amcContracts)
    .where(and(eq(amcContracts.customerId, id), isNull(amcContracts.deletedAt)));
  const [{ openTickets } = { openTickets: 0 }] = (
    await db.execute<{ openTickets: number }>(sql`select count(*)::int as "openTickets" from tickets where customer_id = ${id} and deleted_at is null
      and status in ('New', 'Acknowledged', 'In Progress', 'Visit Required', 'On Hold: Customer', 'On Hold: Material')`)
  ).rows;
  return {
    customer,
    contacts: rows,
    sites: siteRows.map((s) => ({ ...s, assetsCount: counts.get(s.id) ?? 0 })),
    counts: { contacts: rows.length, sites: siteRows.length, assets: assetsTotal, amc: amcTotal, openTickets },
  };
}
