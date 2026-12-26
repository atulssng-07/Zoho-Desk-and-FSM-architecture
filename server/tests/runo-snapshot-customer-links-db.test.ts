import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import {
  runoCallFollowUps,
  runoCallLogs,
  runoSnapshotCustomerLinkAudit,
  runoSnapshotCustomerLinks,
  runoUserDirectory,
  runoUserMappings,
} from '../src/db/schema.js';
import { computeSnapshotFingerprint, loadMultiDateSnapshots } from '../src/runo/snapshots.js';
import { createSnapshotFollowUp, listSnapshotFollowUps } from '../src/runo/snapshot-follow-ups.js';
import {
  enrichSnapshotWithMatchingAndLinks,
  listSnapshotCustomerLinkAudit,
  unlinkSnapshotCustomerLink,
  upsertSnapshotCustomerLink,
} from '../src/runo/snapshot-customer-links.js';
import { db, makeContact, makeCustomer, makeUser, pool } from './helpers.js';

function writeSnapshot(dir: string, userId: number, runoUserId: string, date: string, items: unknown[]) {
  fs.writeFileSync(
    path.join(dir, `user-${userId}-${date}.json`),
    JSON.stringify({
      isHistoricalSnapshot: true,
      readOnly: true,
      targetUserId: userId,
      targetRunoUserId: runoUserId,
      date,
      complete: true,
      nextPage: null,
      pagesFetched: 1,
      capturedAt: '2026-12-26T10:00:00.000Z',
      items,
    }),
    'utf8',
  );
}

describe('Phase 9B matcher hardening and auditable manual customer linking (isolated test DB only)', () => {
  it('supports manual link/update/unlink with append-only audit, contact validation, internal classification, follow-up compatibility, and strict isolation', async () => {
    const dbCheck = await pool.query(`SELECT current_database() AS db`);
    expect(dbCheck.rows[0]?.db).toBe('helpdesk_runo_phase2_test');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runo-link-test-'));
    try {
      const emp1 = await makeUser('cl_emp_1');
      const emp2 = await makeUser('cl_emp_2');
      const reviewer = await makeUser('cl_admin', 'Administrator');
      const runo1 = 'runo-cl-1';
      const runo2 = 'runo-cl-2';

      await db.insert(runoUserMappings).values([
        { userId: emp1.id, runoUserId: runo1, reviewedBy: reviewer.id, reviewedAt: new Date() },
        { userId: emp2.id, runoUserId: runo2, reviewedBy: reviewer.id, reviewedAt: new Date() },
      ]);

      const custA = await makeCustomer({ customerName: 'Alpha Systems' });
      const custB = await makeCustomer({ customerName: 'Beta Corp' });
      const contA = await makeContact(custA.id, { mobile: '9876500001' });
      const contB = await makeContact(custB.id, { mobile: '9876500002' });

      // Internal colleague number in directory
      await db.insert(runoUserDirectory).values({
        runoUserId: 'colleague-99',
        displayName: 'Internal Colleague',
        phoneNumber: '+919876599999',
      });

      const unmatchedFp = computeSnapshotFingerprint({
        sourceDate: '2026-12-24',
        externalCallId: 'call-unmatched',
        startedAt: '2026-12-24T09:00:00.000Z',
        durationSeconds: 0,
        direction: 'missed',
        phoneNumber: '+919876588888',
        normalizedPhone: '9876588888',
        runoUserId: runo1,
      });

      writeSnapshot(tmp, emp1.id, runo1, '2026-12-24', [
        {
          id: 'call-unmatched',
          sourceDate: '2026-12-24',
          direction: 'missed',
          phoneNumber: '+919876588888',
          normalizedPhone: '9876588888',
          startedAt: '2026-12-24T09:00:00.000Z',
          durationSeconds: 0,
          contactMatchStatus: 'unmatched',
        },
        {
          id: 'call-internal',
          sourceDate: '2026-12-24',
          direction: 'outgoing',
          phoneNumber: '+919876599999',
          normalizedPhone: '9876599999',
          startedAt: '2026-12-24T10:00:00.000Z',
          durationSeconds: 30,
          contactMatchStatus: 'unmatched',
        },
      ]);

      // 1. Before manual link: internal call is classified 'internal', missed call is 'unmatched'
      const rawSnap = loadMultiDateSnapshots({ dir: tmp, userId: emp1.id, runoUserId: runo1, employeeName: 'Emp One' });
      const enrichedBefore = await enrichSnapshotWithMatchingAndLinks(db, { id: emp1.id }, runo1, rawSnap);
      expect(enrichedBefore.summary.internal).toBe(1);
      expect(enrichedBefore.summary.unmatched).toBe(1);
      expect(enrichedBefore.summary.matched).toBe(0);

      // 2. Schedule a follow-up on the missed call (must remain connected through link/update/unlink!)
      const fu = await createSnapshotFollowUp(
        db,
        { id: emp1.id, fullName: emp1.fullName, username: emp1.username },
        { snapshotFingerprint: unmatchedFp, followUpAt: '2026-12-27T06:00:00.000Z', priority: 'high', note: 'Follow up' },
        { snapshotDir: tmp },
      );

      // 3. Mismatched contact rejected with 400
      await expect(
        upsertSnapshotCustomerLink(
          db,
          { id: emp1.id },
          { snapshotFingerprint: unmatchedFp, customerId: custA.id, contactId: contB.id, reason: 'Bad contact' },
          { snapshotDir: tmp },
        ),
      ).rejects.toMatchObject({ status: 400 });

      // 4. Link -> Update -> Verify enrichment & follow-up continuity
      const linked = await upsertSnapshotCustomerLink(
        db,
        { id: emp1.id },
        { snapshotFingerprint: unmatchedFp, customerId: custA.id, contactId: contA.id, reason: 'Verified via invoice' },
        { snapshotDir: tmp },
      );
      expect(linked.action).toBe('link');

      const updated = await upsertSnapshotCustomerLink(
        db,
        { id: emp1.id },
        { snapshotFingerprint: unmatchedFp, customerId: custB.id, contactId: contB.id, reason: 'Corrected branch' },
        { snapshotDir: tmp },
      );
      expect(updated.action).toBe('update');

      const enrichedAfter = await enrichSnapshotWithMatchingAndLinks(db, { id: emp1.id }, runo1, rawSnap);
      const linkedItem = enrichedAfter.items.find((i) => i.fingerprint === unmatchedFp)!;
      expect(linkedItem.contactMatchStatus).toBe('matched');
      expect(linkedItem.manualLink).toBe(true);
      expect(linkedItem.customerId).toBe(custB.id);

      const fuAfterLink = await listSnapshotFollowUps(db, { id: emp1.id }, { snapshotDir: tmp });
      expect(fuAfterLink.items[0]!.id).toBe(fu.id);
      expect(fuAfterLink.items[0]!.customerId).toBe(custB.id);

      // 5. Cross-employee audit & unlink denial
      const emp2Audit = await listSnapshotCustomerLinkAudit(db, { id: emp2.id });
      expect(emp2Audit.items).toHaveLength(0);
      await expect(
        unlinkSnapshotCustomerLink(db, { id: emp2.id }, unmatchedFp, 'Unauthorized unlink'),
      ).rejects.toMatchObject({ status: 404 });

      // 6. Unlink & verify append-only audit trail (link -> update -> unlink = 3 rows)
      await unlinkSnapshotCustomerLink(db, { id: emp1.id }, unmatchedFp, 'No longer applicable');
      const audit = await listSnapshotCustomerLinkAudit(db, { id: emp1.id }, unmatchedFp);
      expect(audit.items.map((a) => a.action)).toEqual(['unlink', 'update', 'link']);
      expect(await db.select().from(runoSnapshotCustomerLinks)).toHaveLength(0);

      // 7. Follow-up still exists after unlink
      const fuAfterUnlink = await listSnapshotFollowUps(db, { id: emp1.id }, { snapshotDir: tmp });
      expect(fuAfterUnlink.items).toHaveLength(1);
      expect(fuAfterUnlink.items[0]!.customerId).toBeNull();

      // 8. Mapping revocation blocks audit visibility
      await db.delete(runoUserMappings).where(eq(runoUserMappings.userId, emp1.id));
      const revokedAudit = await listSnapshotCustomerLinkAudit(db, { id: emp1.id });
      expect(revokedAudit.items).toHaveLength(0);

      // 9. Zero writes to production call-log tables
      expect(await db.select().from(runoCallLogs)).toHaveLength(0);
      expect(await db.select().from(runoCallFollowUps)).toHaveLength(0);
      expect(await db.select().from(runoSnapshotCustomerLinkAudit)).toHaveLength(3);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
