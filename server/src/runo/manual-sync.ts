import { createHash, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { normalizePhone } from '../lib/phone.js';
import { RunoError } from './client.js';
import { requireStableCallId, type RunoCall, type ValidatedCallPage, type VerifiedIdentityPolicy } from './contract.js';
import { mappedEmployee, matchContact, type Candidate } from './matching.js';
import { RunoSyncError, type SyncReport } from './sync.js';

export type CallLogPageSource = {
  callLogs(date: string, pageNo: number, processName?: string): Promise<ValidatedCallPage>;
};

export type ControlledSyncOptions = {
  enabled: boolean;
  date: string;
  processName?: string;
  maxPages?: number;
  maxRequests?: number;
  /** When true, validates pages in memory only without any database reads or writes. */
  dryRun?: boolean;
};

export type ControlledSyncResult = SyncReport & {
  date: string;
  processName: string;
  requestsUsed: number;
  dryRun: boolean;
  stoppedAtPageLimit: boolean;
  completedDate: boolean;
  /** Invalid records are tracked by allowlisted reason codes; never silently discarded. */
  checkpointBlockedByInvalidRecords: boolean;
};

/**
 * Controlled, bounded, manual-only synchronization workflow for Phase 4B.
 * - Never wired into application startup or automatic scheduling.
 * - Reuses existing runo_sync_state lease/checkpoint tables and contact/employee matchers.
 * - Supports dryRun=true for in-memory live contract verification with zero DB writes.
 */
export class ControlledRunoSynchronizer {
  constructor(
    private readonly source: CallLogPageSource,
    private readonly policy: VerifiedIdentityPolicy,
    private readonly pool?: pg.Pool,
  ) {}

  async run(options: ControlledSyncOptions): Promise<ControlledSyncResult> {
    if (!options.enabled) {
      throw new RunoSyncError('disabled', 'Runo controlled synchronization is disabled.');
    }
    const date = options.date;
    const processName = (options.processName ?? 'all').trim();
    const maxPages = options.maxPages ?? 1;
    const maxRequests = options.maxRequests ?? 1;
    const dryRun = options.dryRun === true;

    if (!this.policy.evidence || !/^\d{4}-\d{2}-\d{2}$/.test(date) || !processName || processName.length > 140) {
      throw new RunoSyncError('identity', 'Identity policy, historical date, or process name is invalid.');
    }
    if (!Number.isInteger(maxPages) || maxPages < 1 || maxPages > 10) {
      throw new RunoSyncError('source', 'Controlled sync maxPages must be an integer between 1 and 10.');
    }
    if (!Number.isInteger(maxRequests) || maxRequests < 1 || maxRequests > 20) {
      throw new RunoSyncError('source', 'Controlled sync maxRequests must be an integer between 1 and 20.');
    }

    const report: ControlledSyncResult = {
      date,
      processName,
      dryRun,
      pages: 0,
      requestsUsed: 0,
      imported: 0,
      duplicates: 0,
      rejected: 0,
      rejectionReasons: {},
      unmatched: 0,
      ambiguous: 0,
      unmappedEmployees: 0,
      stoppedAtPageLimit: false,
      completedDate: false,
      checkpointBlockedByInvalidRecords: false,
    };

    if (dryRun) {
      let page = 1;
      while (report.pages < maxPages && report.requestsUsed < maxRequests) {
        report.requestsUsed++;
        let parsed: ValidatedCallPage;
        try {
          parsed = await this.source.callLogs(date, page, processName);
        } catch (err) {
          if (err instanceof RunoError) throw err;
          throw new RunoSyncError('source', 'Runo page retrieval or validation failed.');
        }
        report.pages++;
        for (const item of parsed.rejected) {
          report.rejected++;
          for (const reason of item.reasons) {
            report.rejectionReasons[reason] = (report.rejectionReasons[reason] ?? 0) + 1;
          }
        }
        const seen = new Map<string, string>();
        for (const { call } of parsed.valid) {
          let key: string;
          try {
            key = requireStableCallId(call, this.policy);
          } catch {
            report.rejected++;
            report.rejectionReasons['callId:unverified'] = (report.rejectionReasons['callId:unverified'] ?? 0) + 1;
            continue;
          }
          const fp = sourceFingerprint(call);
          const prev = seen.get(key);
          if (prev) {
            if (prev !== fp) throw new RunoSyncError('conflict', 'Conflicting call identities in dry-run page.');
            report.duplicates++;
            continue;
          }
          seen.set(key, fp);
        }
        const hasMore = parsed.metadata.total > page * 100;
        if (!hasMore) {
          report.completedDate = true;
          break;
        }
        if (parsed.valid.length + parsed.rejected.length !== 100) {
          throw new RunoSyncError('source', 'Runo pagination is incomplete.');
        }
        if (report.pages >= maxPages || report.requestsUsed >= maxRequests) {
          report.stoppedAtPageLimit = true;
          break;
        }
        page++;
      }
      report.checkpointBlockedByInvalidRecords = report.rejected > 0;
      return report;
    }

    if (!this.pool) {
      throw new RunoSyncError('source', 'PostgreSQL pool is required when dryRun is false.');
    }

    const token = randomUUID();
    await this.pool.query(
      `INSERT INTO runo_sync_state (process_name) VALUES ($1) ON CONFLICT (process_name) DO NOTHING`,
      [processName],
    );
    const acquired = await this.pool.query(
      `UPDATE runo_sync_state SET lease_token=$2, lease_until=clock_timestamp()+interval '5 minutes', updated_at=clock_timestamp()
       WHERE process_name=$1 AND (lease_until IS NULL OR lease_until < clock_timestamp())
       RETURNING to_char("current_date", 'YYYY-MM-DD') AS current_date, current_page, to_char(last_completed_date, 'YYYY-MM-DD') AS last_completed_date`,
      [processName, token],
    );
    if (!acquired.rowCount) {
      throw new RunoSyncError('busy', 'Runo controlled synchronization is already running.');
    }

    try {
      const state = acquired.rows[0];
      if (state.current_date && state.current_date !== date) {
        throw new RunoSyncError('checkpoint', 'Another historical date is pending recovery.');
      }
      if (state.last_completed_date === date && !state.current_date) {
        report.completedDate = true;
        return report;
      }
      let page = state.current_date === date ? state.current_page ?? 1 : 1;
      if (!Number.isInteger(page) || page < 1) {
        throw new RunoSyncError('checkpoint', 'Invalid Runo checkpoint.');
      }

      while (report.pages < maxPages && report.requestsUsed < maxRequests) {
        report.requestsUsed++;
        let parsed: ValidatedCallPage;
        try {
          parsed = await this.source.callLogs(date, page, processName);
        } catch (err) {
          if (err instanceof RunoError) throw err;
          throw new RunoSyncError('source', 'Runo page retrieval or validation failed.');
        }
        const hasMore = parsed.metadata.total > page * 100;
        if (hasMore && parsed.valid.length + parsed.rejected.length !== 100) {
          throw new RunoSyncError('source', 'Runo pagination is incomplete.');
        }

        const connection = await this.pool.connect();
        const delta: SyncReport = {
          pages: 1,
          imported: 0,
          duplicates: 0,
          rejected: 0,
          rejectionReasons: {},
          unmatched: 0,
          ambiguous: 0,
          unmappedEmployees: 0,
        };
        try {
          await connection.query('BEGIN');
          const renewed = await connection.query(
            `UPDATE runo_sync_state SET lease_until=clock_timestamp()+interval '5 minutes'
             WHERE process_name=$1 AND lease_token=$2 AND lease_until > clock_timestamp() RETURNING id`,
            [processName, token],
          );
          if (!renewed.rowCount) {
            throw new RunoSyncError('busy', 'Runo controlled synchronization lease expired.');
          }

          for (const item of parsed.rejected) {
            delta.rejected++;
            for (const reason of item.reasons) {
              delta.rejectionReasons[reason] = (delta.rejectionReasons[reason] ?? 0) + 1;
            }
          }

          const seen = new Map<string, string>();
          for (const { call } of parsed.valid) {
            let key: string;
            try {
              key = requireStableCallId(call, this.policy);
            } catch {
              delta.rejected++;
              delta.rejectionReasons['callId:unverified'] = (delta.rejectionReasons['callId:unverified'] ?? 0) + 1;
              continue;
            }
            const fingerprint = sourceFingerprint(call);
            const previous = seen.get(key);
            if (previous) {
              if (previous !== fingerprint) {
                throw new RunoSyncError('conflict', 'Conflicting call identities; page rolled back.');
              }
              delta.duplicates++;
              continue;
            }
            seen.set(key, fingerprint);

            const existing = await connection.query(
              `SELECT source_fingerprint FROM runo_call_logs WHERE external_call_id=$1`,
              [key],
            );
            if (existing.rowCount) {
              if (existing.rows[0]?.source_fingerprint !== fingerprint) {
                throw new RunoSyncError('conflict', 'Conflicting call identities; page rolled back.');
              }
              delta.duplicates++;
              continue;
            }

            const candidateRows = await connection.query(
              `SELECT id, customer_id AS "customerId", mobile FROM contacts WHERE deleted_at IS NULL AND mobile=$1`,
              [normalizePhone(call.phoneNumber)],
            );
            const match = matchContact(
              call.phoneNumber,
              candidateRows.rows.map((row: { id: string; customerId: string; mobile: string }) => ({
                id: Number(row.id),
                customerId: Number(row.customerId),
                mobile: row.mobile,
              })) as Candidate[],
            );
            const mappingRows = call.callerId
              ? await connection.query(
                  `SELECT runo_user_id AS "runoUserId", engineer_id AS "engineerId", reviewed_at AS "reviewedAt"
                   FROM runo_user_mappings WHERE runo_user_id=$1`,
                  [call.callerId],
                )
              : { rows: [] };
            const engineerId = mappedEmployee(
              call.callerId,
              mappingRows.rows.map((row: { runoUserId: string; engineerId: string | null; reviewedAt: Date }) => ({
                ...row,
                engineerId: row.engineerId === null ? null : Number(row.engineerId),
              })),
            );
            if (match.kind === 'unmatched') delta.unmatched++;
            if (match.kind === 'ambiguous') delta.ambiguous++;
            if (engineerId === null) delta.unmappedEmployees++;

            await connection.query(
              `INSERT INTO runo_call_logs
               (external_call_id, source_fingerprint, source_date, process_name, runo_user_id, runo_customer_id, phone_number, normalized_phone,
                contact_match_status, started_at, duration_seconds, direction, source_status, source_tag, customer_id, contact_id, engineer_id)
               VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17)`,
              [
                key,
                fingerprint,
                date,
                processName,
                call.callerId ?? null,
                call.customerId ?? null,
                call.phoneNumber,
                normalizePhone(call.phoneNumber),
                match.kind,
                new Date(call.startTime * 1000),
                call.duration,
                call.type,
                call.status ?? null,
                call.tag ?? null,
                match.customerId,
                match.contactId,
                engineerId,
              ],
            );
            delta.imported++;
          }

          await connection.query(
            `UPDATE runo_sync_state SET "current_date"=$3, current_page=$4, last_completed_date=$5,
             last_success_at=clock_timestamp(), last_error_code=NULL, updated_at=clock_timestamp()
             WHERE process_name=$1 AND lease_token=$2`,
            [processName, token, hasMore ? date : null, hasMore ? page + 1 : null, hasMore ? null : date],
          );
          await connection.query('COMMIT');
        } catch (error) {
          await connection.query('ROLLBACK').catch(() => {});
          if (error instanceof RunoSyncError) throw error;
          const code = (error as { code?: string }).code;
          throw new RunoSyncError(
            'source',
            `Runo controlled persistence failed${code && /^[A-Z0-9]{5}$/.test(code) ? ` (SQLSTATE ${code})` : ''}.`,
          );
        } finally {
          connection.release();
        }

        report.pages += delta.pages;
        report.imported += delta.imported;
        report.duplicates += delta.duplicates;
        report.rejected += delta.rejected;
        report.unmatched += delta.unmatched;
        report.ambiguous += delta.ambiguous;
        report.unmappedEmployees += delta.unmappedEmployees;
        for (const [reason, count] of Object.entries(delta.rejectionReasons)) {
          report.rejectionReasons[reason] = (report.rejectionReasons[reason] ?? 0) + count;
        }
        if (delta.rejected > 0) report.checkpointBlockedByInvalidRecords = true;
        if (!hasMore) {
          report.completedDate = true;
          break;
        }
        if (report.pages >= maxPages || report.requestsUsed >= maxRequests) {
          report.stoppedAtPageLimit = true;
          break;
        }
        page++;
      }
      return report;
    } catch (error) {
      const code = error instanceof RunoSyncError ? error.code : error instanceof RunoError ? error.kind : 'source';
      await this.pool
        .query(
          `UPDATE runo_sync_state SET last_error_code=$3, updated_at=clock_timestamp() WHERE process_name=$1 AND lease_token=$2`,
          [processName, token, code],
        )
        .catch(() => {});
      if (error instanceof RunoSyncError || error instanceof RunoError) throw error;
      throw new RunoSyncError('source', 'Runo controlled synchronization failed.');
    } finally {
      await this.pool
        .query(`UPDATE runo_sync_state SET lease_token=NULL, lease_until=NULL WHERE process_name=$1 AND lease_token=$2`, [
          processName,
          token,
        ])
        .catch(() => {});
    }
  }
}

function sourceFingerprint(call: RunoCall): string {
  return createHash('sha256').update(JSON.stringify(call)).digest('hex');
}
