/**
 * Phase 9B — Auditable per-record manual customer associations & read-time enrichment
 * for read-only historical Runo snapshots.
 *
 * SECURITY:
 *   - Never modifies snapshot files on disk, runo_call_logs, or VerifiedIdentityPolicy.
 *   - Active employee + live reviewed runo_user_mappings verified on every request.
 *   - Transactional FOR SHARE lock on runo_user_mappings for all mutations.
 *   - Requires Customer: read permission when linking/updating customer associations.
 *   - Validates contact belongs to selected customer (active, non-deleted).
 *   - Append-only audit table (runo_snapshot_customer_link_audit) stores zero customer PII.
 *   - Rejects identity-conflict snapshot records with HTTP 409.
 */
import { and, desc, eq, isNull } from 'drizzle-orm';
import type { Db } from '../db/client.js';
import {
  contacts,
  customers,
  runoSnapshotCustomerLinkAudit,
  runoSnapshotCustomerLinks,
  runoUserDirectory,
  runoUserMappings,
  users,
} from '../db/schema.js';
import { HttpError } from '../lib/errors.js';
import { classifyCallContact, normalizeRunoPhone } from './matching.js';
import { loadMultiDateSnapshots, type MultiDateSnapshotResult } from './snapshots.js';

export type LinkViewer = {
  id: number;
  fullName?: string | null;
  username?: string | null;
};

type ServiceOpts = {
  snapshotDir?: string;
};

async function requireActiveMappedEmployee(tx: Pick<Db, 'select'>, userId: number, lock = false): Promise<string> {
  const [userRow] = await tx
    .select({ isActive: users.isActive })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  if (!userRow?.isActive) {
    throw new HttpError(403, 'Inactive user account cannot access Runo customer associations.');
  }
  const baseQuery = tx
    .select({ runoUserId: runoUserMappings.runoUserId })
    .from(runoUserMappings)
    .where(eq(runoUserMappings.userId, userId))
    .limit(1);
  const [mapping] = lock ? await baseQuery.for('share') : await baseQuery;
  if (!mapping?.runoUserId) {
    throw new HttpError(403, 'No reviewed Runo employee mapping exists for your account.');
  }
  return mapping.runoUserId;
}

/**
 * Read-time enrichment for GET /api/runo/snapshot:
 *   1. Deterministic CRM match (contacts.mobile + contacts.whatsapp + same-customer dedup)
 *   2. Internal colleague classification (runo_user_directory, never overrides valid customer match)
 *   3. Per-record manual customer association override (runo_snapshot_customer_links)
 * Zero mutation of snapshot files or immutable provider fields.
 */
const isUniqueViolation = (err: unknown): boolean => {
  const e = err as { code?: string; cause?: { code?: string } };
  return e?.code === '23505' || e?.cause?.code === '23505';
};

export async function enrichSnapshotWithMatchingAndLinks(
  db: Db,
  viewer: LinkViewer,
  runoUserId: string,
  snap: MultiDateSnapshotResult,
  opts: { canReadCustomers?: boolean } = {},
): Promise<MultiDateSnapshotResult> {
  if (!snap.available || !snap.items.length) return snap;
  const canReadCustomers = opts.canReadCustomers ?? true;

  const [contactRows, dirRows, linkRows, custRows] = await Promise.all([
    db
      .select({
        id: contacts.id,
        customerId: contacts.customerId,
        mobile: contacts.mobile,
        whatsapp: contacts.whatsapp,
        contactName: contacts.contactName,
      })
      .from(contacts)
      .where(isNull(contacts.deletedAt)),
    db
      .select({
        phoneNumber: runoUserDirectory.phoneNumber,
      })
      .from(runoUserDirectory),
    db
      .select()
      .from(runoSnapshotCustomerLinks)
      .where(and(eq(runoSnapshotCustomerLinks.userId, viewer.id), eq(runoSnapshotCustomerLinks.runoUserId, runoUserId))),
    db
      .select({ id: customers.id, customerName: customers.customerName })
      .from(customers)
      .where(isNull(customers.deletedAt)),
  ]);

  const customerNameById = new Map(custRows.map((c) => [c.id, c.customerName]));
  const contactById = new Map(contactRows.map((c) => [c.id, c]));
  const manualByFp = new Map(linkRows.map((l) => [l.snapshotFingerprint, l]));

  const internalMobiles = new Set<string>();
  for (const r of dirRows) {
    const norm = normalizeRunoPhone(r.phoneNumber);
    if (/^[6-9]\d{9}$/.test(norm)) internalMobiles.add(norm);
  }

  const enrichedItems = snap.items.map((item) => {
    const manual = manualByFp.get(item.fingerprint);
    if (manual) {
      const custName = canReadCustomers ? (customerNameById.get(manual.customerId) ?? null) : null;
      const cont = canReadCustomers && manual.contactId ? contactById.get(manual.contactId) : undefined;
      return {
        ...item,
        contactMatchStatus: 'matched' as const,
        customerId: canReadCustomers ? manual.customerId : null,
        customerName: custName,
        contactId: canReadCustomers ? (manual.contactId ?? null) : null,
        contactName: cont?.contactName ?? null,
        contactAmbiguous: false,
        matchSource: 'manual',
        manualLink: true,
        manualReason: manual.reason,
      };
    }

    const classified = classifyCallContact(item.phoneNumber, contactRows, internalMobiles);
    if (classified.kind === 'matched') {
      const custName = canReadCustomers ? (customerNameById.get(classified.customerId) ?? null) : null;
      const cont = canReadCustomers && classified.contactId ? contactById.get(classified.contactId) : undefined;
      return {
        ...item,
        contactMatchStatus: 'matched' as const,
        customerId: canReadCustomers ? classified.customerId : null,
        customerName: custName,
        contactId: canReadCustomers ? classified.contactId : null,
        contactName: cont?.contactName ?? null,
        contactAmbiguous: Boolean(classified.contactAmbiguous),
        matchSource: classified.source ?? 'contacts.mobile',
        manualLink: false,
        manualReason: null,
      };
    }
    if (classified.kind === 'ambiguous') {
      return {
        ...item,
        contactMatchStatus: 'ambiguous' as const,
        customerId: null,
        customerName: null,
        contactId: null,
        contactName: null,
        contactAmbiguous: false,
        matchSource: classified.source ?? 'multiple_customers',
        manualLink: false,
        manualReason: null,
      };
    }
    if (classified.kind === 'internal') {
      return {
        ...item,
        contactMatchStatus: 'internal' as const,
        customerId: null,
        customerName: null,
        contactId: null,
        contactName: null,
        contactAmbiguous: false,
        matchSource: 'runo_user_directory',
        manualLink: false,
        manualReason: null,
      };
    }
    return {
      ...item,
      contactMatchStatus: 'unmatched' as const,
      customerId: null,
      customerName: null,
      contactId: null,
      contactName: null,
      contactAmbiguous: false,
      matchSource: 'no_match',
      manualLink: false,
      manualReason: null,
    };
  });

  const matched = enrichedItems.filter((x) => x.contactMatchStatus === 'matched').length;
  const ambiguous = enrichedItems.filter((x) => x.contactMatchStatus === 'ambiguous').length;
  const internal = enrichedItems.filter((x) => x.contactMatchStatus === 'internal').length;
  const unmatched = enrichedItems.filter((x) => x.contactMatchStatus === 'unmatched').length;

  return {
    ...snap,
    items: enrichedItems,
    summary: {
      ...snap.summary,
      matched,
      ambiguous,
      internal,
      unmatched,
    },
  };
}

export async function upsertSnapshotCustomerLink(
  db: Db,
  viewer: LinkViewer,
  input: {
    snapshotFingerprint: string;
    customerId: number;
    contactId?: number | null;
    reason: string;
  },
  opts: ServiceOpts = {},
) {
  const reason = input.reason.trim();
  if (!reason) {
    throw new HttpError(400, 'An explicit association reason is required.');
  }

  const runoUserId = await requireActiveMappedEmployee(db, viewer.id);
  const employeeName = viewer.fullName || viewer.username || `User #${viewer.id}`;
  const snaps = loadMultiDateSnapshots({
    dir: opts.snapshotDir,
    userId: viewer.id,
    runoUserId,
    employeeName,
  });
  const target = snaps.items.find((it) => it.fingerprint === input.snapshotFingerprint);
  if (!target) {
    throw new HttpError(404, 'Authorized snapshot call record not found.');
  }
  if (target.identityConflict) {
    throw new HttpError(409, 'Cannot associate a customer to a call with an identity conflict.');
  }

  const [customer] = await db
    .select({ id: customers.id, customerName: customers.customerName, status: customers.status })
    .from(customers)
    .where(and(eq(customers.id, input.customerId), isNull(customers.deletedAt), eq(customers.status, 'Active')))
    .limit(1);
  if (!customer) {
    throw new HttpError(404, 'Selected customer not found, blocked, or inactive.');
  }

  let validatedContactId: number | null = null;
  if (input.contactId !== undefined && input.contactId !== null) {
    const [contact] = await db
      .select({ id: contacts.id, customerId: contacts.customerId })
      .from(contacts)
      .where(and(eq(contacts.id, input.contactId), isNull(contacts.deletedAt)))
      .limit(1);
    if (!contact || contact.customerId !== customer.id) {
      throw new HttpError(400, 'Selected contact does not belong to the chosen customer.');
    }
    validatedContactId = contact.id;
  }

  try {
    return await db.transaction(async (tx) => {
      const lockedRunoUserId = await requireActiveMappedEmployee(tx, viewer.id, true);
      if (lockedRunoUserId !== runoUserId) {
        throw new HttpError(409, 'Runo employee mapping changed during customer linking; please retry.');
      }

      const [existing] = await tx
        .select()
        .from(runoSnapshotCustomerLinks)
        .where(
          and(
            eq(runoSnapshotCustomerLinks.userId, viewer.id),
            eq(runoSnapshotCustomerLinks.runoUserId, lockedRunoUserId),
            eq(runoSnapshotCustomerLinks.snapshotFingerprint, target.fingerprint),
          ),
        )
        .limit(1)
        .for('update');

    const action: 'link' | 'update' = existing ? 'update' : 'link';
    const [saved] = existing
      ? await tx
          .update(runoSnapshotCustomerLinks)
          .set({
            customerId: customer.id,
            contactId: validatedContactId,
            reason,
            updatedBy: viewer.id,
            updatedAt: new Date(),
          })
          .where(eq(runoSnapshotCustomerLinks.id, existing.id))
          .returning()
      : await tx
          .insert(runoSnapshotCustomerLinks)
          .values({
            userId: viewer.id,
            runoUserId: lockedRunoUserId,
            snapshotFingerprint: target.fingerprint,
            customerId: customer.id,
            contactId: validatedContactId,
            reason,
            linkedBy: viewer.id,
            updatedBy: viewer.id,
          })
          .returning();

    await tx.insert(runoSnapshotCustomerLinkAudit).values({
      userId: viewer.id,
      runoUserId: lockedRunoUserId,
      snapshotFingerprint: target.fingerprint,
      action,
      prevCustomerId: existing?.customerId ?? null,
      prevContactId: existing?.contactId ?? null,
      newCustomerId: customer.id,
      newContactId: validatedContactId,
      reason,
      actorUserId: viewer.id,
    });

    return {
      action,
      id: saved!.id,
      snapshotFingerprint: saved!.snapshotFingerprint,
      customerId: saved!.customerId,
      customerName: customer.customerName,
      contactId: saved!.contactId,
      reason: saved!.reason,
    };
    });
  } catch (err) {
    if (isUniqueViolation(err)) {
      throw new HttpError(409, 'Concurrent customer association conflict; please retry.');
    }
    throw err;
  }
}

export async function unlinkSnapshotCustomerLink(
  db: Db,
  viewer: LinkViewer,
  snapshotFingerprint: string,
  reasonInput: string,
) {
  const reason = reasonInput.trim();
  if (!reason) {
    throw new HttpError(400, 'An explicit unlink reason is required.');
  }

  return db.transaction(async (tx) => {
    const lockedRunoUserId = await requireActiveMappedEmployee(tx, viewer.id, true);
    const [existing] = await tx
      .select()
      .from(runoSnapshotCustomerLinks)
      .where(
        and(
          eq(runoSnapshotCustomerLinks.userId, viewer.id),
          eq(runoSnapshotCustomerLinks.runoUserId, lockedRunoUserId),
          eq(runoSnapshotCustomerLinks.snapshotFingerprint, snapshotFingerprint),
        ),
      )
      .limit(1)
      .for('update');

    if (!existing) {
      throw new HttpError(404, 'Manual customer association not found.');
    }

    await tx
      .delete(runoSnapshotCustomerLinks)
      .where(eq(runoSnapshotCustomerLinks.id, existing.id));

    await tx.insert(runoSnapshotCustomerLinkAudit).values({
      userId: viewer.id,
      runoUserId: lockedRunoUserId,
      snapshotFingerprint,
      action: 'unlink',
      prevCustomerId: existing.customerId,
      prevContactId: existing.contactId,
      newCustomerId: null,
      newContactId: null,
      reason,
      actorUserId: viewer.id,
    });

    return { unlinked: true, snapshotFingerprint };
  });
}

export async function listSnapshotCustomerLinkAudit(
  db: Db,
  viewer: LinkViewer,
  snapshotFingerprint?: string,
) {
  let runoUserId: string;
  try {
    runoUserId = await requireActiveMappedEmployee(db, viewer.id);
  } catch {
    return { items: [] };
  }

  const where = snapshotFingerprint
    ? and(
        eq(runoSnapshotCustomerLinkAudit.userId, viewer.id),
        eq(runoSnapshotCustomerLinkAudit.runoUserId, runoUserId),
        eq(runoSnapshotCustomerLinkAudit.snapshotFingerprint, snapshotFingerprint),
      )
    : and(
        eq(runoSnapshotCustomerLinkAudit.userId, viewer.id),
        eq(runoSnapshotCustomerLinkAudit.runoUserId, runoUserId),
      );

  const items = await db
    .select()
    .from(runoSnapshotCustomerLinkAudit)
    .where(where)
    .orderBy(desc(runoSnapshotCustomerLinkAudit.createdAt), desc(runoSnapshotCustomerLinkAudit.id))
    .limit(100);

  return { items };
}
