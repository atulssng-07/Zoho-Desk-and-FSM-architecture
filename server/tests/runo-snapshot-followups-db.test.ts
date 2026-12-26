import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { eq } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { runoCallFollowUps, runoCallLogs, runoSnapshotFollowUps, runoUserMappings } from '../src/db/schema.js';
import { computeSnapshotFingerprint } from '../src/runo/snapshots.js';
import {
  createSnapshotFollowUp,
  listSnapshotFollowUps,
  updateSnapshotFollowUp,
} from '../src/runo/snapshot-follow-ups.js';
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

describe('Phase 9A snapshot follow-ups (isolated test DB only)', () => {
  it('supports create, concurrent duplicate prevention, status transitions, revocation, reassignment, cross-employee denial, customer-match stability, and identity-conflict rejection with zero call-log writes', async () => {
    const dbCheck = await pool.query(`SELECT current_database() AS db`);
    expect(dbCheck.rows[0]?.db).toBe('helpdesk_runo_phase2_test');

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runo-fu-test-'));
    try {
      const emp1 = await makeUser('fu_emp_1');
      const emp2 = await makeUser('fu_emp_2');
      const reviewer = await makeUser('fu_admin', 'Administrator');
      const runo1 = 'runo-emp-1-id';
      const runo2 = 'runo-emp-2-id';

      await db.insert(runoUserMappings).values([
        { userId: emp1.id, runoUserId: runo1, reviewedBy: reviewer.id, reviewedAt: new Date() },
        { userId: emp2.id, runoUserId: runo2, reviewedBy: reviewer.id, reviewedAt: new Date() },
      ]);

      const fp1 = computeSnapshotFingerprint({
        sourceDate: '2026-12-24',
        externalCallId: 'missed-1',
        startedAt: '2026-12-24T09:00:00.000Z',
        durationSeconds: 0,
        direction: 'missed',
        phoneNumber: '+919876543210',
        normalizedPhone: '9876543210',
        runoUserId: runo1,
      });

      writeSnapshot(tmp, emp1.id, runo1, '2026-12-24', [
        {
          id: 'missed-1',
          sourceDate: '2026-12-24',
          direction: 'missed',
          phoneNumber: '+919876543210',
          normalizedPhone: '9876543210',
          startedAt: '2026-12-24T09:00:00.000Z',
          durationSeconds: 0,
          contactMatchStatus: 'unmatched',
          customerId: null,
          customerName: null,
          contactName: null,
        },
        // Conflicting externalCallId records (both preserved & flagged identityConflict)
        {
          id: 'conflict-1',
          sourceDate: '2026-12-24',
          direction: 'missed',
          phoneNumber: '+919811111111',
          normalizedPhone: '9811111111',
          startedAt: '2026-12-24T10:00:00.000Z',
          durationSeconds: 0,
          contactMatchStatus: 'unmatched',
        },
        {
          id: 'conflict-1',
          sourceDate: '2026-12-24',
          direction: 'outgoing',
          phoneNumber: '+919811111111',
          normalizedPhone: '9811111111',
          startedAt: '2026-12-24T10:00:00.000Z',
          durationSeconds: 45,
          contactMatchStatus: 'unmatched',
        },
      ]);

      const now = new Date('2026-12-26T12:00:00.000Z');
      const futureIso = '2026-12-27T06:00:00.000Z';
      const pastIso = '2026-12-25T06:00:00.000Z';

      // 1. Concurrent duplicate creation -> exactly one succeeds, one returns 409
      const results = await Promise.allSettled([
        createSnapshotFollowUp(
          db,
          { id: emp1.id, fullName: emp1.fullName, username: emp1.username },
          { snapshotFingerprint: fp1, followUpAt: futureIso, priority: 'high', note: 'Callback customer' },
          { snapshotDir: tmp, now },
        ),
        createSnapshotFollowUp(
          db,
          { id: emp1.id, fullName: emp1.fullName, username: emp1.username },
          { snapshotFingerprint: fp1, followUpAt: futureIso, priority: 'high', note: 'Duplicate attempt' },
          { snapshotDir: tmp, now },
        ),
      ]);
      const fulfilled = results.filter((r): r is PromiseFulfilledResult<Awaited<ReturnType<typeof createSnapshotFollowUp>>> => r.status === 'fulfilled');
      const rejected = results.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0]!.reason as { status?: number }).status).toBe(409);

      const created = fulfilled[0]!.value;
      expect(created.displayStatus).toBe('pending');
      expect(created.priority).toBe('high');
      expect(['Callback customer', 'Duplicate attempt']).toContain(created.note);

      // 2. Identity-conflict record rejected with 409
      const conflictFp = computeSnapshotFingerprint({
        sourceDate: '2026-12-24',
        externalCallId: 'conflict-1',
        startedAt: '2026-12-24T10:00:00.000Z',
        durationSeconds: 0,
        direction: 'missed',
        phoneNumber: '+919811111111',
        normalizedPhone: '9811111111',
        runoUserId: runo1,
      });
      await expect(
        createSnapshotFollowUp(
          db,
          { id: emp1.id, fullName: emp1.fullName, username: emp1.username },
          { snapshotFingerprint: conflictFp, followUpAt: futureIso, priority: 'medium' },
          { snapshotDir: tmp, now },
        ),
      ).rejects.toMatchObject({ status: 409 });

      // 3. Cross-employee GET returns empty & PATCH throws 404
      const emp2List = await listSnapshotFollowUps(db, { id: emp2.id }, { snapshotDir: tmp, now });
      expect(emp2List.items).toHaveLength(0);
      await expect(
        updateSnapshotFollowUp(db, { id: emp2.id }, created.id, { note: 'hijack' }, { snapshotDir: tmp, now }),
      ).rejects.toMatchObject({ status: 404 });

      // 4. Reschedule to past -> Overdue; Complete -> Completed; Reopen -> Overdue/Pending
      const overdue = await updateSnapshotFollowUp(
        db,
        { id: emp1.id },
        created.id,
        { followUpAt: pastIso, priority: 'urgent', note: 'Updated note' },
        { snapshotDir: tmp, now },
      );
      expect(overdue.displayStatus).toBe('overdue');
      expect(overdue.priority).toBe('urgent');
      expect(overdue.note).toBe('Updated note');

      const completed = await updateSnapshotFollowUp(
        db,
        { id: emp1.id },
        created.id,
        { followUpStatus: 'completed' },
        { snapshotDir: tmp, now },
      );
      expect(completed.displayStatus).toBe('completed');

      const reopened = await updateSnapshotFollowUp(
        db,
        { id: emp1.id },
        created.id,
        { followUpStatus: 'pending', followUpAt: futureIso },
        { snapshotDir: tmp, now },
      );
      expect(reopened.displayStatus).toBe('pending');

      // 5. Stable reference after real CRM customer/contact matching improves in PostgreSQL (zero duplicated PII in DB)
      const matchedCust = await makeCustomer({ customerName: 'Acme Corp Updated' });
      await makeContact(matchedCust.id, { mobile: '9876543210' });
      const refreshedList = await listSnapshotFollowUps(db, { id: emp1.id }, { snapshotDir: tmp, now });
      expect(refreshedList.items).toHaveLength(1);
      expect(refreshedList.items[0]!.customerName).toBe('Acme Corp Updated');
      expect(refreshedList.items[0]!.snapshotFingerprint).toBe(fp1);

      // 6. Mapping reassignment hides old rows (zero leakage)
      await db.update(runoUserMappings).set({ runoUserId: 'runo-reassigned-id' }).where(eq(runoUserMappings.userId, emp1.id));
      const reassignedList = await listSnapshotFollowUps(db, { id: emp1.id }, { snapshotDir: tmp, now });
      expect(reassignedList.items).toHaveLength(0);
      await expect(
        updateSnapshotFollowUp(db, { id: emp1.id }, created.id, { note: 'stale' }, { snapshotDir: tmp, now }),
      ).rejects.toMatchObject({ status: 404 });

      // 7. Mapping revocation hides rows & blocks mutations with 403
      await db.delete(runoUserMappings).where(eq(runoUserMappings.userId, emp1.id));
      const revokedList = await listSnapshotFollowUps(db, { id: emp1.id }, { snapshotDir: tmp, now });
      expect(revokedList.mapped).toBe(false);
      expect(revokedList.items).toHaveLength(0);
      await expect(
        updateSnapshotFollowUp(db, { id: emp1.id }, created.id, { note: 'revoked' }, { snapshotDir: tmp, now }),
      ).rejects.toMatchObject({ status: 403 });

      // 8. Zero writes to production call-log tables
      expect(await db.select().from(runoCallLogs)).toHaveLength(0);
      expect(await db.select().from(runoCallFollowUps)).toHaveLength(0);
      expect(await db.select().from(runoSnapshotFollowUps)).toHaveLength(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});
