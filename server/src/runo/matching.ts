import { isValidMobile, normalizePhone } from '../lib/phone.js';
import { and, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import { contacts, runoUserMappings } from '../db/schema.js';

export type Candidate = {
  id: number;
  customerId: number;
  mobile: string;
  whatsapp?: string | null;
  deletedAt?: Date | null;
};

export type Match =
  | { kind: 'matched'; customerId: number; contactId: number | null; contactAmbiguous?: boolean; source?: string }
  | { kind: 'unmatched' | 'ambiguous' | 'internal'; customerId: null; contactId: null; contactAmbiguous?: boolean; source?: string };

/**
 * Runo-specific safe Indian mobile normalization wrapper.
 * Handles 0091 (14 digits), 91 (12 digits), 0 (11 digits), spaces, hyphens, and parentheses.
 * Does NOT alter global lib/phone.ts and NEVER strips the last 10 digits of international numbers.
 */
export function normalizeRunoPhone(value: unknown): string {
  if (value === null || value === undefined) return '';
  const text = String(value).trim();
  if (!text) return '';
  const digits = text.replace(/\D+/g, '');
  let candidate = digits;
  if (candidate.length === 14 && candidate.startsWith('0091')) candidate = candidate.slice(4);
  else if (candidate.length === 12 && candidate.startsWith('91')) candidate = candidate.slice(2);
  else if (candidate.length === 11 && candidate.startsWith('0')) candidate = candidate.slice(1);
  if (isValidMobile(candidate)) return candidate;
  // Preserve international / non-mobile values verbatim (max 20 chars) without unsafe truncation matching.
  return normalizePhone(text);
}

/** Match only supported Indian mobile formats. Never match by display name. */
export function matchContact(phone: string, candidateContacts: readonly Candidate[]): Match {
  const normalized = normalizeRunoPhone(phone);
  if (!isValidMobile(normalized)) return { kind: 'unmatched', customerId: null, contactId: null };

  const matchedRows: Array<{ contact: Candidate; source: 'contacts.mobile' | 'contacts.whatsapp' }> = [];
  for (const c of candidateContacts) {
    if (c.deletedAt) continue;
    const mob = normalizeRunoPhone(c.mobile);
    const wa = c.whatsapp ? normalizeRunoPhone(c.whatsapp) : '';
    if (mob === normalized) {
      matchedRows.push({ contact: c, source: 'contacts.mobile' });
    } else if (wa === normalized) {
      matchedRows.push({ contact: c, source: 'contacts.whatsapp' });
    }
  }

  if (!matchedRows.length) return { kind: 'unmatched', customerId: null, contactId: null };

  const distinctCustomers = new Set(matchedRows.map((m) => m.contact.customerId));
  if (distinctCustomers.size > 1) {
    return { kind: 'ambiguous', customerId: null, contactId: null, source: 'multiple_customers' };
  }

  const customerId = matchedRows[0]!.contact.customerId;
  const distinctContacts = new Set(matchedRows.map((m) => m.contact.id));
  const primarySource = matchedRows.some((m) => m.source === 'contacts.mobile') ? 'contacts.mobile' : 'contacts.whatsapp';

  if (distinctContacts.size > 1) {
    // Customer is uniquely identified, contact within that customer is ambiguous.
    return { kind: 'matched', customerId, contactId: null, contactAmbiguous: true, source: primarySource };
  }
  return { kind: 'matched', customerId, contactId: matchedRows[0]!.contact.id, contactAmbiguous: false, source: primarySource };
}

/**
 * Classify a call against CRM contacts AND verified internal Runo directory numbers.
 * Never overrides a valid customer match or distinct-customer ambiguity with 'internal'.
 */
export function classifyCallContact(
  phone: string,
  candidateContacts: readonly Candidate[],
  internalMobiles: ReadonlySet<string>,
): Match {
  const crmMatch = matchContact(phone, candidateContacts);
  if (crmMatch.kind === 'matched' || crmMatch.kind === 'ambiguous') {
    return crmMatch;
  }
  const normalized = normalizeRunoPhone(phone);
  if (isValidMobile(normalized) && internalMobiles.has(normalized)) {
    return { kind: 'internal', customerId: null, contactId: null, source: 'runo_user_directory' };
  }
  return crmMatch;
}

export function mappedEmployee(runoUserId: string | undefined, mappings: readonly { runoUserId: string; engineerId: number | null; reviewedAt: Date }[]): number | null {
  if (!runoUserId) return null;
  return mappings.find((m) => m.runoUserId === runoUserId && m.reviewedAt instanceof Date)?.engineerId ?? null;
}

export async function matchExistingContact(db: Db, phone: string): Promise<Match> {
  const normalized = normalizeRunoPhone(phone);
  if (!isValidMobile(normalized)) return { kind: 'unmatched', customerId: null, contactId: null };
  const rows = await db
    .select({ id: contacts.id, customerId: contacts.customerId, mobile: contacts.mobile, whatsapp: contacts.whatsapp })
    .from(contacts)
    .where(and(isNull(contacts.deletedAt)));
  return matchContact(phone, rows);
}

export async function reviewedEmployee(db: Db, runoUserId: string | undefined): Promise<number | null> {
  if (!runoUserId) return null;
  const rows = await db.select().from(runoUserMappings).where(eq(runoUserMappings.runoUserId, runoUserId)).limit(1);
  return mappedEmployee(runoUserId, rows);
}
