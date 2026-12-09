/**
 * 1.2 Contact, a child of Customer.
 *
 * Rules applied on every write, whoever writes (screen or sync):
 *  - mobile / whatsapp stored as 10 digits when valid
 *  - whatsapp defaults to the mobile (when the mobile is valid)
 *  - only one primary contact per customer (also a database index)
 * Screen-only rules: mobile required and valid, no duplicate mobile per
 * customer, ERPNext contacts read-only, primary cannot be removed while
 * other contacts exist.
 */
import { and, eq, isNull, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Db } from '../db/client.js';
import { contacts, sites, type Contact } from '../db/schema.js';
import { HttpError, invalid, notFound } from '../lib/errors.js';
import { isValidMobile, normalizePhone } from '../lib/phone.js';
import { checkSiteForContact } from '../sites/sites.service.js';
import { getCustomer } from './customers.service.js';

type Tx = Parameters<Parameters<Db['transaction']>[0]>[0];
type Writer = Db | Tx;

export type ContactValues = {
  contactName: string;
  customerId: number;
  designation: string;
  mobile: string;
  whatsapp: string;
  email: string;
  isPrimary: boolean;
  siteId?: number | null;
  erpnextId?: string | null;
  lastSyncedAt?: Date | null;
  deletedAt?: Date | null;
  createdBy?: number | null;
  updatedBy?: number | null;
};

/** Normalise numbers/email and default WhatsApp to the mobile. */
export function cleanContactValues<T extends ContactValues>(values: T): T {
  const mobile = normalizePhone(values.mobile);
  return {
    ...values,
    mobile,
    whatsapp: normalizePhone(values.whatsapp) || (isValidMobile(mobile) ? mobile : ''),
    email: (values.email ?? '').trim().toLowerCase(),
  };
}

/**
 * Insert or update one contact. If it is primary, the customer's other
 * primary contact is unset first, in the same transaction.
 */
export async function writeContact(db: Writer, values: ContactValues, id?: number): Promise<Contact> {
  const clean = cleanContactValues(values);
  const run = async (tx: Writer) => {
    if (clean.isPrimary && !clean.deletedAt) {
      await tx
        .update(contacts)
        .set({ isPrimary: false })
        .where(
          and(
            eq(contacts.customerId, clean.customerId),
            eq(contacts.isPrimary, true),
            id ? ne(contacts.id, id) : sql`true`,
          ),
        );
    }
    if (id) {
      const [row] = await tx
        .update(contacts)
        .set({ ...clean, updatedAt: new Date() })
        .where(eq(contacts.id, id))
        .returning();
      return row!;
    }
    const [row] = await tx.insert(contacts).values(clean).returning();
    return row!;
  };
  return 'transaction' in db ? db.transaction(run) : run(db);
}

// ---- Screen input ------------------------------------------------------

export const contactInputSchema = z.object({
  contactName: z.string().default(''),
  designation: z.string().default(''),
  mobile: z.string().default(''),
  whatsapp: z.string().default(''),
  email: z.string().default(''),
  isPrimary: z.boolean().default(false),
  siteId: z.number().int().positive().nullable().optional(),
});
export type ContactInput = z.input<typeof contactInputSchema>;

const emailSchema = z.email();

/** Check a contact typed in on the screen; returns clean values or throws 422. */
async function validateInput(db: Db, customerId: number, raw: unknown, ownId?: number, currentSiteId?: number | null) {
  const parsed = contactInputSchema.safeParse(raw ?? {});
  if (!parsed.success) throw invalid({ form: 'The form data is not valid.' });
  const input = parsed.data;

  const fields: Record<string, string> = {};
  const contactName = input.contactName.trim();
  const designation = input.designation.trim();
  const mobile = normalizePhone(input.mobile);
  const whatsapp = normalizePhone(input.whatsapp);
  const email = input.email.trim().toLowerCase();

  if (!contactName) fields.contactName = 'Contact name is required.';
  else if (contactName.length > 140) fields.contactName = 'Contact name can be at most 140 characters.';
  if (designation.length > 140) fields.designation = 'Designation can be at most 140 characters.';

  if (!isValidMobile(mobile)) {
    fields.mobile = 'Enter a valid 10-digit Indian mobile number.';
  } else {
    const [duplicate] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(
        and(
          eq(contacts.customerId, customerId),
          eq(contacts.mobile, mobile),
          isNull(contacts.deletedAt),
          ownId ? ne(contacts.id, ownId) : sql`true`,
        ),
      )
      .limit(1);
    if (duplicate) fields.mobile = 'This customer already has a contact with this mobile number.';
  }

  if (whatsapp && !isValidMobile(whatsapp)) {
    fields.whatsapp = 'Enter a valid 10-digit WhatsApp number, or leave it empty to use the mobile.';
  }
  if (email && (email.length > 140 || !emailSchema.safeParse(email).success)) {
    fields.email = 'Enter a valid email address.';
  }

  const siteId = input.siteId ?? null;
  const siteProblem = await checkSiteForContact(db, customerId, siteId, currentSiteId);
  if (siteProblem) fields.siteId = siteProblem;

  if (Object.keys(fields).length) throw invalid(fields);
  return { contactName, designation, mobile, whatsapp, email, isPrimary: input.isPrimary, siteId };
}

/** A contact of this customer (404 if it belongs to another customer). */
export async function getContact(db: Db, customerId: number, id: number): Promise<Contact> {
  const [row] = await db
    .select()
    .from(contacts)
    .where(and(eq(contacts.id, id), eq(contacts.customerId, customerId), isNull(contacts.deletedAt)))
    .limit(1);
  if (!row) throw notFound('Contact');
  return row;
}

function refuseIfFromErpnext(contact: Contact) {
  if (contact.erpnextId) {
    throw new HttpError(
      409,
      `${contact.contactName} comes from ERPNext. Change it in ERPNext; it updates here on the next sync.`,
    );
  }
}

export async function createContact(db: Db, customerId: number, raw: unknown, userId: number) {
  await getCustomer(db, customerId);
  const input = await validateInput(db, customerId, raw);
  return writeContact(db, { ...input, customerId, erpnextId: null, createdBy: userId, updatedBy: userId });
}

export async function updateContact(db: Db, customerId: number, id: number, raw: unknown, userId: number) {
  const contact = await getContact(db, customerId, id);
  refuseIfFromErpnext(contact);
  const input = await validateInput(db, customerId, raw, id, contact.siteId);
  return writeContact(db, { ...input, customerId, updatedBy: userId }, id);
}

/** Soft delete: the row stays, with deleted_at set. */
export async function removeContact(db: Db, customerId: number, id: number, userId: number) {
  const contact = await getContact(db, customerId, id);
  refuseIfFromErpnext(contact);

  if (contact.isPrimary) {
    const [other] = await db
      .select({ id: contacts.id })
      .from(contacts)
      .where(and(eq(contacts.customerId, customerId), ne(contacts.id, id), isNull(contacts.deletedAt)))
      .limit(1);
    if (other) throw new HttpError(409, 'Make another contact primary before removing the primary contact.');
  }

  await db.transaction(async (tx) => {
    await tx
      .update(contacts)
      .set({ deletedAt: new Date(), isPrimary: false, updatedBy: userId, updatedAt: new Date() })
      .where(eq(contacts.id, id));
    // A removed contact can no longer be a site's contact
    await tx.update(sites).set({ contactId: null, updatedAt: new Date() }).where(eq(sites.contactId, id));
  });
}

/** Allowed for ERPNext contacts too: it only changes the primary flag. */
export async function makePrimary(db: Db, customerId: number, id: number, userId: number) {
  const contact = await getContact(db, customerId, id);
  return writeContact(
    db,
    {
      contactName: contact.contactName,
      customerId,
      designation: contact.designation,
      mobile: contact.mobile,
      whatsapp: contact.whatsapp,
      email: contact.email,
      isPrimary: true,
      updatedBy: userId,
    },
    id,
  );
}
