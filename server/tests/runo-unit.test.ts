import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig } from '../src/config.js';
import { RunoClient, RunoError, LocalRunoBudget, type RunoTransport } from '../src/runo/client.js';
import { callPage, prepareCallBatch, requireStableCallId, runoUsers, validateCallPage } from '../src/runo/contract.js';
import { classifyCallContact, mappedEmployee, matchContact, normalizeRunoPhone } from '../src/runo/matching.js';
import { loadMultiDateSnapshots, mergeResumedSnapshotItems } from '../src/runo/snapshots.js';
import { runoStatus } from '../src/runo/status.js';
import { computeRunoSummary, filterRunoCalls, formatSnapshotRange, type UnifiedRunoCall } from '../../web/src/pages/runo/useRunoCallData.js';

const settings = (env: Record<string, string> = {}) => loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'postgres://example:example@localhost/test_test', RUNO_ENABLED: 'true', RUNO_API_KEY: 'fixture-key', ...env }).runo;
const call = { callId: 'call-1', callerId: 'user-1', calledBy: 'Agent', name: 'Client', customerId: 'remote-1', phoneNumber: '+919876543210', startTime: 1600486640, duration: 132, type: 'outgoing', status: 'Done', tag: null, createdAt: 1600486640 };
const page = (records: unknown[] = [call], total = records.length, number = 1) => ({ statusCode: 0, message: 'ok', data: { metadata: [{ total, page: number }], data: records } });
const response = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
const policy = { evidence: 'synthetic-fixture-identity-only', keyFor: (record: typeof call) => record.callId ?? null };
const client = (fetch: RunoTransport, env: Record<string, string> = {}, sleep = vi.fn(async () => {})) => new RunoClient(settings(env), fetch, () => ({ 'X-Fixture-Auth': 'fixture' }), new LocalRunoBudget(100, 10), sleep);

describe('Runo fixture contract and client', () => {
  it('accepts documented page and user envelopes', () => {
    expect(callPage.parse(page()).data.data).toHaveLength(1);
    expect(runoUsers.parse({ statusCode: 0, message: 'ok', data: [{ userId: 'u1', name: 'Agent', phoneNumber: '+919876543210' }] }).data[0]?.userId).toBe('u1');
  });
  it('rejects malformed pages and users', () => {
    expect(validateCallPage(page([{ ...call, duration: -1 }]), 1).rejected).toEqual([{ index: 0, reasons: ['duration:too_small'] }]);
    expect(callPage.safeParse(page(Array(101).fill(call))).success).toBe(false);
    expect(runoUsers.safeParse({ statusCode: 0, message: 'ok', data: [{ name: 'Agent' }] }).success).toBe(false);
  });
  it('rejects missing callId and conflicting duplicates, collapses identical duplicates', () => {
    expect(() => requireStableCallId(call)).toThrow(/not verified/);
    expect(() => requireStableCallId({ ...call, callId: undefined }, policy)).toThrow(/stable identity/);
    expect(prepareCallBatch([call, { ...call }], policy)).toHaveLength(1);
    expect(() => prepareCallBatch([call, { ...call, duration: 3 }], policy)).toThrow(/Conflicting/);
  });
  it('parses pages with explicit historical parameters', async () => {
    const transport = vi.fn(async () => response(page([call], 101, 2)));
    expect((await client(transport).callLogs('2020-09-19', 2)).metadata.total).toBe(101);
    const url = new URL(transport.mock.calls[0]![0]);
    expect(url.pathname).toBe('/v1/call/logs');
    expect(url.searchParams.get('pageNo')).toBe('2');
    expect(url.searchParams.get('isLatestOnly')).toBe('false');
  });
  it('rejects wrong page number and invalid dates', async () => {
    await expect(client(async () => response(page([call], 1, 1))).callLogs('2020-09-19', 2)).rejects.toMatchObject({ kind: 'contract' });
    await expect(client(async () => response(page())).callLogs('today', 1)).rejects.toThrow(/Invalid historical/);
  });
  it.each([[401, 'auth'], [402, 'plan'], [403, 'auth'], [429, 'quota'] as const])('classifies HTTP %i as %s without leaking response body', async (code, kind) => {
    await expect(client(async () => response({ secret: 'private' }, code)).users()).rejects.toMatchObject({ kind });
    await expect(client(async () => response({ secret: 'private' }, code)).callLogs('2026-12-24', 1)).rejects.toMatchObject({ kind });
  });
  it('classifies malformed JSON as contract error without leaking response body', async () => {
    const res = () => new Response('not-json secret-payload', { status: 200 });
    await expect(client(async () => res()).users()).rejects.toMatchObject({ kind: 'contract', message: 'Runo returned malformed JSON.' });
    await expect(client(async () => res()).callLogs('2026-12-24', 1)).rejects.toMatchObject({ kind: 'contract', message: 'Runo returned malformed JSON.' });
  });
  it('retries 5xx and transport failures at most three times', async () => {
    const fetch = vi.fn(async () => response({}, 503));
    await expect(client(fetch).users()).rejects.toMatchObject({ kind: 'transient' });
    expect(fetch).toHaveBeenCalledTimes(3);
    const failed = vi.fn(async () => { throw Error('secret phone +919876543210'); });
    await expect(client(failed).users()).rejects.toThrow('Runo request failed or timed out.');
    expect(failed).toHaveBeenCalledTimes(3);
  });
  it('blocks disabled and unverified live configurations before transport', async () => {
    await expect(new RunoClient(settings({ RUNO_ENABLED: 'false' })).users()).rejects.toMatchObject({ kind: 'disabled' });
    await expect(new RunoClient(settings()).users()).rejects.toMatchObject({ kind: 'verification' });
  });
  it('enforces local burst and daily ceilings', async () => {
    let now = Date.UTC(2026, 0, 1);
    const budget = new LocalRunoBudget(2, 1, () => now);
    await budget.acquire();
    await expect(budget.acquire()).rejects.toMatchObject({ kind: 'quota' });
    now += 11_000;
    await budget.acquire();
    now += 11_000;
    await expect(budget.acquire()).rejects.toMatchObject({ kind: 'quota' });
  });
  it('records a shared cooldown on 429 and makes no retry', async () => {
    const budget = { acquire: vi.fn(async () => {}), noteRateLimit: vi.fn(async () => {}) };
    const transport = vi.fn(async () => new Response('{}', { status: 429, headers: { 'Retry-After': '30' } }));
    await expect(new RunoClient(settings(), transport, () => ({ 'X-Fixture-Auth': 'fixture' }), budget).users()).rejects.toMatchObject({ kind: 'quota' });
    expect(budget.noteRateLimit).toHaveBeenCalledWith(30);
    expect(transport).toHaveBeenCalledTimes(1);
  });
});

describe('Runo mixed-page hardening', () => {
  it('keeps valid records while rejecting invalid type, duration, timestamp and missing fields', () => {
    const parsed = validateCallPage(page([call, { ...call, callId: '2', type: 'unknown' },
      { ...call, callId: '3', duration: '0' }, { ...call, callId: '4', startTime: 1600486640000 },
      { ...call, callId: '5', phoneNumber: undefined }]), 1);
    expect(parsed.valid).toHaveLength(1);
    expect(parsed.rejected).toHaveLength(4);
    expect(parsed.rejected.map((r) => r.reasons[0])).toEqual(['type:invalid_value', 'duration:invalid_type', 'startTime:too_big', 'phoneNumber:invalid_type']);
  });
  it('accepts incoming, outgoing, missed, nullable and omitted customer/status/tag and strips unknown fields', () => {
    const records = ['incoming', 'outgoing', 'missed'].map((type, n) => ({ ...call, callId: `call-${n}`, type,
      customerId: n === 0 ? null : undefined, status: n === 0 ? null : undefined, tag: n === 0 ? null : undefined, unexpected: 'discard' }));
    const parsed = validateCallPage(page(records), 1);
    expect(parsed.valid).toHaveLength(3);
    expect(parsed.rejected).toHaveLength(0);
    expect(parsed.valid[0]?.call).not.toHaveProperty('unexpected');
    expect(parsed.valid[1]?.call.customerId).toBeUndefined();
  });
  it('rejects bad metadata without exposing source payload', () => {
    expect(() => validateCallPage(page([call], 1, 2), 1)).toThrow('Unexpected Runo call-log page envelope.');
  });
  it('rejects records that cannot fit in persistence columns without losing good peers', () => {
    const parsed = validateCallPage(page([call, { ...call, callId: 'oversize', duration: 2_147_483_648 },
      { ...call, callId: 'long-id', customerId: 'x'.repeat(141) }]), 1);
    expect(parsed.valid).toHaveLength(1);
    expect(parsed.rejected).toHaveLength(2);
  });
});

describe('Runo safe linking and status', () => {
  it('matches exactly one active contact after Indian mobile normalization', () => {
    expect(matchContact('+91 98765 43210', [{ id: 7, customerId: 3, mobile: '9876543210' }])).toEqual({
      kind: 'matched',
      customerId: 3,
      contactId: 7,
      contactAmbiguous: false,
      source: 'contacts.mobile',
    });
  });
  it('handles 0091 prefix, whatsapp matches, same-customer dedup, contact ambiguity, and internal colleague classification', () => {
    expect(normalizeRunoPhone('0091-98765-43210')).toBe('9876543210');
    expect(normalizeRunoPhone('+12125550000')).toBe('+12125550000');

    // Match via whatsapp
    expect(matchContact('0091 98765 43210', [{ id: 1, customerId: 10, mobile: '', whatsapp: '9876543210' }])).toEqual({
      kind: 'matched',
      customerId: 10,
      contactId: 1,
      contactAmbiguous: false,
      source: 'contacts.whatsapp',
    });

    // Multiple contacts belonging to the SAME customer -> customer matched, contactAmbiguous=true
    const sameCust = [
      { id: 1, customerId: 10, mobile: '9876543210' },
      { id: 2, customerId: 10, mobile: '9876543210' },
    ];
    expect(matchContact('9876543210', sameCust)).toEqual({
      kind: 'matched',
      customerId: 10,
      contactId: null,
      contactAmbiguous: true,
      source: 'contacts.mobile',
    });

    // Internal directory classification never overrides a valid customer match
    const internalSet = new Set(['9876543210', '9811111111']);
    expect(classifyCallContact('9876543210', sameCust, internalSet).kind).toBe('matched');
    expect(classifyCallContact('9811111111', sameCust, internalSet)).toEqual({
      kind: 'internal',
      customerId: null,
      contactId: null,
      source: 'runo_user_directory',
    });
    expect(classifyCallContact('+12125550000', sameCust, internalSet).kind).toBe('unmatched');
  });
  it('preserves ambiguous, unsupported, and unmatched numbers', () => {
    const list = [{ id: 7, customerId: 3, mobile: '9876543210' }, { id: 8, customerId: 4, mobile: '9876543210' }];
    expect(matchContact('9876543210', list).kind).toBe('ambiguous');
    expect(matchContact('+12125550000', list).kind).toBe('unmatched');
    expect(matchContact('9000000000', list).kind).toBe('unmatched');
  });
  it('links only explicitly reviewed employee mappings', () => {
    expect(mappedEmployee('remote-1', [])).toBeNull();
    expect(mappedEmployee('remote-1', [{ runoUserId: 'remote-1', engineerId: 8, reviewedAt: new Date() }])).toBe(8);
  });
  it('defaults to disabled, no auto-sync, and zero daily allowance', () => {
    const defaults = loadConfig({ NODE_ENV: 'test', DATABASE_URL: 'postgres://example:example@localhost/test_test' }).runo;
    expect(defaults.enabled).toBe(false);
    expect(defaults.autoSync).toBe(false);
    expect(defaults.dailyBudget).toBe(0);
  });
  it('never claims connection, and distinguishes disabled/unconfigured/awaiting verification', () => {
    expect(runoStatus(settings({ RUNO_ENABLED: 'false' })).state).toBe('disabled');
    expect(runoStatus(settings({ RUNO_API_KEY: '' })).state).toBe('unconfigured');
    expect(runoStatus(settings()).state).toBe('awaiting_provider_verification');
    expect(runoStatus(settings()).connected).toBe(false);
  });
});

describe('filterRunoCalls shared helper', () => {
  const mk = (over: Partial<UnifiedRunoCall>): UnifiedRunoCall => ({
    id: 1,
    externalCallId: 'snap-1',
    sourceDate: '2026-12-25',
    processName: 'Historical Snapshot',
    runoUserId: 'runo-riya',
    phoneNumber: '+919876543210',
    normalizedPhone: '9876543210',
    contactMatchStatus: 'matched',
    startedAt: '2026-12-25T10:00:00.000Z',
    durationSeconds: 60,
    direction: 'incoming',
    sourceStatus: 'Done',
    sourceTag: null,
    customerId: 10,
    customerName: 'Acme Corp',
    contactId: null,
    contactName: 'Priya',
    engineerId: null,
    engineerName: 'Riya Raj',
    followUpStatus: 'none',
    followUpAt: null,
    note: '',
    linkedTicketId: null,
    linkedTicketNo: null,
    linkedTicketStatus: null,
    isSnapshot: true,
    ...over,
  });

  const rows: UnifiedRunoCall[] = [
    mk({ id: 1, externalCallId: 'c1', direction: 'incoming', contactMatchStatus: 'matched', customerName: 'Acme Corp', phoneNumber: '+919876543210', startedAt: '2026-12-25T12:00:00.000Z' }),
    mk({ id: 2, externalCallId: 'c2', direction: 'outgoing', contactMatchStatus: 'unmatched', customerName: null, contactName: null, phoneNumber: '+919811111111', startedAt: '2026-12-25T09:00:00.000Z' }),
    mk({ id: 3, externalCallId: 'c3', direction: 'outgoing', contactMatchStatus: 'matched', customerName: 'Beta Ltd', phoneNumber: '+919822222222', sourceDate: '2026-12-24', runoUserId: 'runo-other', engineerName: 'Other Agent' }),
  ];

  it('filters by direction, matchStatus, runoUserId, date range, and search', () => {
    expect(filterRunoCalls(rows, { direction: 'incoming' }).map((r) => r.externalCallId)).toEqual(['c1']);
    expect(filterRunoCalls(rows, { direction: 'missed' })).toEqual([]);
    expect(filterRunoCalls(rows, { matchStatus: 'unmatched' }).map((r) => r.externalCallId)).toEqual(['c2']);
    expect(filterRunoCalls(rows, { runoUserId: 'runo-riya' }).map((r) => r.externalCallId)).toEqual(['c1', 'c2']);
    expect(filterRunoCalls(rows, { fromDate: '2026-12-25', toDate: '2026-12-25' }).map((r) => r.externalCallId)).toEqual(['c1', 'c2']);
    expect(filterRunoCalls(rows, { search: 'acme' }).map((r) => r.externalCallId)).toEqual(['c1']);
    expect(filterRunoCalls(rows, { search: '9811111' }).map((r) => r.externalCallId)).toEqual(['c2']);
    expect(filterRunoCalls(rows, { search: 'non-existent' })).toEqual([]);
  });

  it('returns all items when filters are unset or all', () => {
    expect(filterRunoCalls(rows, {})).toHaveLength(3);
    expect(filterRunoCalls(rows, { direction: 'all', matchStatus: 'all', runoUserId: 'all' })).toHaveLength(3);
  });

  it('computes summary and formats single vs multi-date snapshot labels', () => {
    const s = computeRunoSummary(rows, true);
    expect(s.total).toBe(3);
    expect(s.incoming).toBe(1);
    expect(s.outgoing).toBe(2);
    expect(s.missed).toBe(0);
    expect(s.matched).toBe(2);
    expect(s.unmatched).toBe(1);
    expect(formatSnapshotRange({ date: '2026-12-25', capturedAt: '' })).toBe('2026-12-25');
    expect(
      formatSnapshotRange({
        date: '2026-12-19 to 2026-12-25',
        dateFrom: '2026-12-19',
        dateTo: '2026-12-25',
        dates: ['2026-12-19', '2026-12-25'],
        capturedAt: '',
      }),
    ).toBe('2026-12-19 to 2026-12-25 (2 snapshot dates)');
  });
});

describe('loadMultiDateSnapshots', () => {
  it('merges multiple dates, collapses exact duplicates, and flags conflicting call IDs', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runo-snap-'));
    try {
      const write = (name: string, body: unknown) => fs.writeFileSync(path.join(tmp, name), JSON.stringify(body), 'utf8');
      write('user-4-2026-12-24.json', {
        targetUserId: 4,
        targetRunoUserId: 'runo-riya',
        date: '2026-12-24',
        capturedAt: '2026-12-26T09:00:00.000Z',
        items: [
          { id: 'dup-id', sourceDate: '2026-12-24', direction: 'missed', phoneNumber: '+919876543210', startedAt: '2026-12-24T08:00:00.000Z', durationSeconds: 0, contactMatchStatus: 'unmatched' },
          { id: 'shared-id', sourceDate: '2026-12-24', direction: 'incoming', phoneNumber: '+919811111111', startedAt: '2026-12-24T09:00:00.000Z', durationSeconds: 30, contactMatchStatus: 'matched' },
          // Exact duplicate of first row
          { id: 'dup-id', sourceDate: '2026-12-24', direction: 'missed', phoneNumber: '+919876543210', startedAt: '2026-12-24T08:00:00.000Z', durationSeconds: 0, contactMatchStatus: 'unmatched' },
        ],
      });
      write('user-4-2026-12-25.json', {
        targetUserId: 4,
        targetRunoUserId: 'runo-riya',
        date: '2026-12-25',
        capturedAt: '2026-12-26T10:00:00.000Z',
        items: [
          // Same externalCallId, different date & duration -> conflict must be preserved & flagged
          { id: 'shared-id', sourceDate: '2026-12-25', direction: 'outgoing', phoneNumber: '+919822222222', startedAt: '2026-12-25T10:00:00.000Z', durationSeconds: 120, contactMatchStatus: 'matched' },
        ],
      });
      // Another user's file must be ignored
      write('user-9-2026-12-25.json', {
        targetUserId: 9,
        targetRunoUserId: 'runo-other',
        date: '2026-12-25',
        capturedAt: '2026-12-26T10:00:00.000Z',
        items: [{ id: 'other-user', sourceDate: '2026-12-25', direction: 'incoming', phoneNumber: '+919833333333', startedAt: '2026-12-25T11:00:00.000Z', durationSeconds: 10, contactMatchStatus: 'unmatched' }],
      });

      const res = loadMultiDateSnapshots({ dir: tmp, userId: 4, runoUserId: 'runo-riya', employeeName: 'Riya Raj' });
      expect(res.available).toBe(true);
      expect(res.fileCount).toBe(2);
      expect(res.dates).toEqual(['2026-12-24', '2026-12-25']);
      expect(res.duplicatesRemoved).toBe(1);
      expect(res.identityConflicts).toBe(1);
      expect(res.summary.total).toBe(3);
      expect(res.summary.missed).toBe(1);
      expect(res.summary.incoming).toBe(1);
      expect(res.summary.outgoing).toBe(1);
      expect(res.items.filter((i) => i.identityConflict)).toHaveLength(2);
      expect(res.perDate.map((d) => d.date)).toEqual(['2026-12-25', '2026-12-24']);

      // Date-range filter restricts cleanly
      const only24 = loadMultiDateSnapshots({ dir: tmp, userId: 4, runoUserId: 'runo-riya', employeeName: 'Riya Raj', fromDate: '2026-12-24', toDate: '2026-12-24' });
      expect(only24.fileCount).toBe(1);
      expect(only24.summary.total).toBe(2);
      expect(only24.summary.missed).toBe(1);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('fails closed on legacy files missing targetRunoUserId, rejects reassigned mappings, and flags incomplete pagination', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'runo-snap-sec-'));
    try {
      const write = (name: string, body: unknown) => fs.writeFileSync(path.join(tmp, name), JSON.stringify(body), 'utf8');
      // Reassigned mapping file — must be skipped, never relabeled
      write('user-4-2026-12-22.json', {
        targetUserId: 4,
        targetRunoUserId: 'old-runo-id',
        date: '2026-12-22',
        complete: true,
        items: [{ id: 'stale-1', sourceDate: '2026-12-22', direction: 'incoming', phoneNumber: '+919800000001', startedAt: '2026-12-22T09:00:00.000Z', durationSeconds: 20, contactMatchStatus: 'unmatched' }],
      });
      // Incomplete pagination file with valid identity — must load and flag incomplete
      write('user-4-2026-12-23.json', {
        targetUserId: 4,
        targetRunoUserId: 'current-runo-id',
        date: '2026-12-23',
        complete: false,
        nextPage: 3,
        items: [{ id: 'inc-1', sourceDate: '2026-12-23', direction: 'outgoing', phoneNumber: '+919800000002', startedAt: '2026-12-23T09:00:00.000Z', durationSeconds: 45, contactMatchStatus: 'unmatched' }],
      });
      // Legacy file missing targetRunoUserId — must FAIL CLOSED (skipped, never accepted by targetUserId alone)
      write('user-4-2026-12-25.json', {
        targetUserId: 4,
        date: '2026-12-25',
        items: [{ id: 'leg-1', sourceDate: '2026-12-25', direction: 'incoming', phoneNumber: '+919800000003', startedAt: '2026-12-25T09:00:00.000Z', durationSeconds: 60, contactMatchStatus: 'matched' }],
      });

      const res = loadMultiDateSnapshots({ dir: tmp, userId: 4, runoUserId: 'current-runo-id', employeeName: 'Riya Raj' });
      expect(res.skippedIdentityMismatchFiles).toBe(2);
      expect(res.fileCount).toBe(1);
      expect(res.dates).toEqual(['2026-12-23']);
      expect(res.complete).toBe(false);
      expect(res.incompleteDates).toEqual(['2026-12-23']);
      expect(res.summary.total).toBe(1);

      // Mapping revocation / no matching files returns available=false
      const revoked = loadMultiDateSnapshots({ dir: tmp, userId: 4, runoUserId: 'completely-different-id', employeeName: 'Riya Raj' });
      expect(revoked.available).toBe(false);
      expect(revoked.summary.total).toBe(0);
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it('recovers incomplete pagination by merging resumed pages without duplicates or dropping conflicts', () => {
    const page1 = [
      { id: 'c1', sourceDate: '2026-12-23', startedAt: '2026-12-23T09:00:00.000Z', durationSeconds: 30, direction: 'incoming', phoneNumber: '+919876543210', normalizedPhone: '9876543210' },
      { id: 'c2', sourceDate: '2026-12-23', startedAt: '2026-12-23T10:00:00.000Z', durationSeconds: 10, direction: 'missed', phoneNumber: '+919811111111', normalizedPhone: '9811111111' },
    ];
    const page2 = [
      // Exact duplicate of c1 (collapsed)
      { id: 'c1', sourceDate: '2026-12-23', startedAt: '2026-12-23T09:00:00.000Z', durationSeconds: 30, direction: 'incoming', phoneNumber: '+919876543210', normalizedPhone: '9876543210' },
      // Same id c2, different duration (conflict preserved & counted)
      { id: 'c2', sourceDate: '2026-12-23', startedAt: '2026-12-23T10:00:00.000Z', durationSeconds: 99, direction: 'outgoing', phoneNumber: '+919811111111', normalizedPhone: '9811111111' },
      { id: 'c3', sourceDate: '2026-12-23', startedAt: '2026-12-23T11:00:00.000Z', durationSeconds: 45, direction: 'outgoing', phoneNumber: '+919822222222', normalizedPhone: '9822222222' },
    ];
    const merged = mergeResumedSnapshotItems(page1, page2, 'runo-riya');
    expect(merged.items).toHaveLength(4);
    expect(merged.duplicatesRemoved).toBe(1);
    expect(merged.identityConflicts).toBe(1);
  });
});
