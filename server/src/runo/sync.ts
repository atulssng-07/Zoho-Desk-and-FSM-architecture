import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { normalizePhone } from '../lib/phone.js';
import { matchContact, mappedEmployee, type Candidate } from './matching.js';
import { requireStableCallId, validateCallPage, type RunoCall, type VerifiedIdentityPolicy } from './contract.js';

export type FixtureCallSource = { readonly kind: 'synthetic-fixture'; callLogs(date: string, page: number, process: string): Promise<unknown> };
export type SyncReport = { pages: number; imported: number; duplicates: number; rejected: number; rejectionReasons: Record<string, number>; unmatched: number; ambiguous: number; unmappedEmployees: number };
export class RunoSyncError extends Error {
  constructor(readonly code: 'disabled' | 'busy' | 'source' | 'identity' | 'conflict' | 'checkpoint', message: string) { super(message); }
}

/** Deliberately fixture-only. This service cannot be invoked by the application or a live transport. */
export class FixtureRunoSynchronizer {
  constructor(private readonly pool: pg.Pool, private readonly source: FixtureCallSource,
    private readonly policy: VerifiedIdentityPolicy) {}

  async syncDate(date: string, process = 'all'): Promise<SyncReport> {
    if (globalThis.process.env.NODE_ENV !== 'test' || this.source.kind !== 'synthetic-fixture') throw new RunoSyncError('disabled', 'Runo import is disabled outside synthetic tests.');
    if (!this.policy.evidence || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !process || process.length > 140) {
      throw new RunoSyncError('identity', 'Fixture identity policy or historical date is invalid.');
    }
    const token = randomUUID();
    await this.pool.query(`INSERT INTO runo_sync_state (process_name) VALUES ($1) ON CONFLICT (process_name) DO NOTHING`, [process]);
    const acquired = await this.pool.query(`UPDATE runo_sync_state SET lease_token=$2, lease_until=clock_timestamp()+interval '5 minutes', updated_at=clock_timestamp()
      WHERE process_name=$1 AND (lease_until IS NULL OR lease_until < clock_timestamp()) RETURNING to_char("current_date", 'YYYY-MM-DD') AS current_date, current_page, to_char(last_completed_date, 'YYYY-MM-DD') AS last_completed_date`, [process, token]);
    if (!acquired.rowCount) throw new RunoSyncError('busy', 'Runo fixture synchronization is already running.');
    const report: SyncReport = { pages: 0, imported: 0, duplicates: 0, rejected: 0, rejectionReasons: {}, unmatched: 0, ambiguous: 0, unmappedEmployees: 0 };
    try {
      const state = acquired.rows[0];
      if (state.current_date && state.current_date !== date) throw new RunoSyncError('checkpoint', 'Another historical date is pending recovery.');
      if (state.last_completed_date === date && !state.current_date) return report;
      let page = state.current_date === date ? state.current_page ?? 1 : 1;
      if (!Number.isInteger(page) || page < 1) throw new RunoSyncError('checkpoint', 'Invalid Runo fixture checkpoint.');
      while (true) {
        let parsed: ReturnType<typeof validateCallPage>;
        try { parsed = validateCallPage(await this.source.callLogs(date, page, process), page); }
        catch { throw new RunoSyncError('source', 'Runo fixture page retrieval or envelope validation failed.'); }
        if (parsed.metadata.total > page * 100 && parsed.valid.length + parsed.rejected.length !== 100) {
          throw new RunoSyncError('source', 'Runo fixture pagination is incomplete.');
        }
        const next = parsed.metadata.total > page * 100;
        const connection = await this.pool.connect();
        const delta: SyncReport = { pages: 1, imported: 0, duplicates: 0, rejected: 0, rejectionReasons: {}, unmatched: 0, ambiguous: 0, unmappedEmployees: 0 };
        try {
          await connection.query('BEGIN');
          const renewed = await connection.query(`UPDATE runo_sync_state SET lease_until=clock_timestamp()+interval '5 minutes'
            WHERE process_name=$1 AND lease_token=$2 AND lease_until > clock_timestamp() RETURNING id`, [process, token]);
          if (!renewed.rowCount) throw new RunoSyncError('busy', 'Runo fixture synchronization lease expired.');
          for (const item of parsed.rejected) {
            delta.rejected++;
            for (const reason of item.reasons) delta.rejectionReasons[reason] = (delta.rejectionReasons[reason] ?? 0) + 1;
          }
          const seen = new Map<string, string>();
          for (const { call } of parsed.valid) {
            let key: string;
            try { key = requireStableCallId(call, this.policy); }
            catch { delta.rejected++; delta.rejectionReasons['callId:unverified'] = (delta.rejectionReasons['callId:unverified'] ?? 0) + 1; continue; }
            const fingerprint = sourceFingerprint(call);
            const previous = seen.get(key);
            if (previous) {
              if (previous !== fingerprint) throw new RunoSyncError('conflict', 'Conflicting fixture call identities; page rolled back.');
              delta.duplicates++; continue;
            }
            seen.set(key, fingerprint);
            const existing = await connection.query(`SELECT source_fingerprint
              FROM runo_call_logs WHERE external_call_id=$1`, [key]);
            if (existing.rowCount) {
              if (existing.rows[0]?.source_fingerprint !== fingerprint) throw new RunoSyncError('conflict', 'Conflicting fixture call identities; page rolled back.');
              delta.duplicates++; continue;
            }
            const candidateRows = await connection.query(`SELECT id, customer_id AS "customerId", mobile FROM contacts WHERE deleted_at IS NULL AND mobile=$1`, [normalizePhone(call.phoneNumber)]);
            const match = matchContact(call.phoneNumber, candidateRows.rows.map((row: { id: string; customerId: string; mobile: string }) =>
              ({ id: Number(row.id), customerId: Number(row.customerId), mobile: row.mobile })) as Candidate[]);
            const mappingRows = call.callerId ? await connection.query(`SELECT runo_user_id AS "runoUserId", engineer_id AS "engineerId", reviewed_at AS "reviewedAt"
              FROM runo_user_mappings WHERE runo_user_id=$1`, [call.callerId]) : { rows: [] };
            const engineerId = mappedEmployee(call.callerId, mappingRows.rows.map((row: { runoUserId: string; engineerId: string | null; reviewedAt: Date }) =>
              ({ ...row, engineerId: row.engineerId === null ? null : Number(row.engineerId) })));
            if (match.kind === 'unmatched') delta.unmatched++;
            if (match.kind === 'ambiguous') delta.ambiguous++;
            if (engineerId === null) delta.unmappedEmployees++;
            await connection.query(`INSERT INTO runo_call_logs
              (external_call_id, source_fingerprint, source_date, process_name, runo_user_id, runo_customer_id, phone_number, normalized_phone,
               contact_match_status, started_at, duration_seconds, direction, source_status, source_tag, customer_id, contact_id, engineer_id)
              VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
            [key, fingerprint, date, process, call.callerId ?? null, call.customerId ?? null, call.phoneNumber, normalizePhone(call.phoneNumber),
              match.kind, new Date(call.startTime * 1000), call.duration, call.type, call.status ?? null, call.tag ?? null,
              match.customerId, match.contactId, engineerId]);
            delta.imported++;
          }
          await connection.query(`UPDATE runo_sync_state SET "current_date"=$3, current_page=$4, last_completed_date=$5,
            last_success_at=clock_timestamp(), last_error_code=NULL, updated_at=clock_timestamp()
            WHERE process_name=$1 AND lease_token=$2`, [process, token, next ? date : null, next ? page + 1 : null, next ? null : date]);
          await connection.query('COMMIT');
        } catch (error) {
          await connection.query('ROLLBACK').catch(() => {});
          if (error instanceof RunoSyncError) throw error;
          const state = (error as { code?: string }).code;
          const position = (error as { position?: string }).position;
          throw new RunoSyncError('source', `Runo fixture persistence failed${state && /^[A-Z0-9]{5}$/.test(state) ? ` (SQLSTATE ${state}, position ${/^\d+$/.test(position ?? '') ? position : 'unknown'})` : ''}.`);
        } finally { connection.release(); }
        report.pages += delta.pages; report.imported += delta.imported; report.duplicates += delta.duplicates;
        report.rejected += delta.rejected; report.unmatched += delta.unmatched; report.ambiguous += delta.ambiguous;
        report.unmappedEmployees += delta.unmappedEmployees;
        for (const [reason, count] of Object.entries(delta.rejectionReasons)) report.rejectionReasons[reason] = (report.rejectionReasons[reason] ?? 0) + count;
        if (!next) return report;
        page++;
      }
    } catch (error) {
      const code = error instanceof RunoSyncError ? error.code : 'source';
      await this.pool.query(`UPDATE runo_sync_state SET last_error_code=$3, updated_at=clock_timestamp() WHERE process_name=$1 AND lease_token=$2`, [process, token, code]).catch(() => {});
      if (error instanceof RunoSyncError) throw error;
      throw new RunoSyncError('source', 'Runo fixture synchronization failed.');
    } finally {
      await this.pool.query(`UPDATE runo_sync_state SET lease_token=NULL, lease_until=NULL WHERE process_name=$1 AND lease_token=$2`, [process, token]).catch(() => {});
    }
  }
}

function sourceFingerprint(call: RunoCall): string {
  return createHash('sha256').update(JSON.stringify(call)).digest('hex');
}
