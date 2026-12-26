/**
 * Shared authenticated Runo call-data loader for Phase 8D.
 * Reads verified PostgreSQL records first; when zero verified rows exist, falls back
 * transparently to the user's isolated read-only historical snapshot (never merges both sources).
 */
import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError } from '../../api';
import type { DemoCallDirection, DemoMatchStatus } from './fixtures';

export type ExtendedMatchStatus = DemoMatchStatus | 'internal';

export type UnifiedRunoCall = {
  id: number;
  externalCallId: string;
  fingerprint?: string;
  identityConflict?: boolean;
  sourceDate: string;
  processName: string;
  runoUserId: string | null;
  phoneNumber: string;
  normalizedPhone: string | null;
  contactMatchStatus: ExtendedMatchStatus;
  contactAmbiguous?: boolean;
  matchSource?: string;
  manualLink?: boolean;
  manualReason?: string | null;
  startedAt: string;
  durationSeconds: number;
  direction: DemoCallDirection;
  sourceStatus: string | null;
  sourceTag: string | null;
  customerId: number | null;
  customerName: string | null;
  contactId: number | null;
  contactName: string | null;
  engineerId: number | null;
  engineerName: string | null;
  followUpStatus: 'none' | 'pending' | 'completed';
  followUpAt: string | null;
  note: string;
  linkedTicketId: number | null;
  linkedTicketNo: string | null;
  linkedTicketStatus: string | null;
  isSnapshot?: boolean;
};

export type UnifiedRunoSummary = {
  mapped: boolean;
  total: number;
  incoming: number;
  outgoing: number;
  missed: number;
  totalDurationSeconds: number;
  avgDurationSeconds: number;
  matched: number;
  ambiguous: number;
  internal?: number;
  unmatched: number;
  followUpsPending: number;
  followUpsCompleted: number;
  linkedWorkOrders: number;
};

export type SnapshotPerDate = {
  date: string;
  total: number;
  incoming: number;
  outgoing: number;
  missed: number;
  totalDurationSeconds: number;
  matched: number;
  ambiguous: number;
  internal?: number;
  unmatched: number;
};

export type SnapshotMeta = {
  date: string;
  dateFrom?: string;
  dateTo?: string;
  dates?: string[];
  fileCount?: number;
  complete?: boolean;
  incompleteDates?: string[];
  skippedIdentityMismatchFiles?: number;
  capturedAt: string;
  employeeName?: string;
  duplicatesRemoved?: number;
  identityConflicts?: number;
  perDate?: SnapshotPerDate[];
};

type SnapshotResponse = {
  available: boolean;
  isHistoricalSnapshot: true;
  complete?: boolean;
  incompleteDates?: string[];
  skippedIdentityMismatchFiles?: number;
  date?: string;
  dateFrom?: string;
  dateTo?: string;
  dates?: string[];
  fileCount?: number;
  capturedAt?: string;
  employeeName?: string;
  duplicatesRemoved?: number;
  identityConflicts?: number;
  perDate?: SnapshotPerDate[];
  summary?: UnifiedRunoSummary;
  items?: UnifiedRunoCall[];
};

export function useRunoCallSource() {
  const [source, setSource] = useState<'db' | 'snapshot' | 'empty'>('empty');
  const [summary, setSummary] = useState<UnifiedRunoSummary | null>(null);
  const [allItems, setAllItems] = useState<UnifiedRunoCall[]>([]);
  const [snapshotMeta, setSnapshotMeta] = useState<SnapshotMeta | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    let active = true;
    setLoading(true);
    setError('');
    Promise.all([
      api<UnifiedRunoSummary>('GET', '/runo/summary'),
      api<{ items: UnifiedRunoCall[]; mapped: boolean; total: number }>('GET', '/runo/calls?page=1&pageSize=100'),
    ])
      .then(async ([sumRes, callsRes]) => {
        if (!active) return;
        if (sumRes.total > 0 || callsRes.items.length > 0) {
          setSource('db');
          setSnapshotMeta(null);
          setSummary(sumRes);
          setAllItems(callsRes.items);
          return;
        }
        const snap = await api<SnapshotResponse>('GET', '/runo/snapshot').catch(() => null);
        if (!active) return;
        if (snap?.available && snap.summary && (snap.items?.length ?? 0) > 0) {
          setSource('snapshot');
          setSnapshotMeta({
            date: snap.date ?? '',
            dateFrom: snap.dateFrom,
            dateTo: snap.dateTo,
            dates: snap.dates,
            fileCount: snap.fileCount,
            complete: snap.complete,
            incompleteDates: snap.incompleteDates,
            skippedIdentityMismatchFiles: snap.skippedIdentityMismatchFiles,
            capturedAt: snap.capturedAt ?? '',
            employeeName: snap.employeeName,
            duplicatesRemoved: snap.duplicatesRemoved,
            identityConflicts: snap.identityConflicts,
            perDate: snap.perDate,
          });
          setSummary(snap.summary);
          setAllItems(snap.items ?? []);
        } else {
          setSource('empty');
          setSnapshotMeta(null);
          setSummary(sumRes);
          setAllItems([]);
        }
      })
      .catch((err) => {
        if (active) setError(err instanceof ApiError ? err.message : 'Unable to load Runo call data.');
      })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => load(), [load]);

  const employees = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of allItems) {
      if (c.runoUserId) map.set(c.runoUserId, c.engineerName ?? `Unmapped (${c.runoUserId})`);
    }
    return Array.from(map.entries())
      .map(([runoUserId, label]) => ({ runoUserId, label }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [allItems]);

  return {
    source,
    isSnapshot: source === 'snapshot',
    snapshotMeta,
    summary,
    items: allItems,
    employees,
    loading,
    error,
    reload: load,
  };
}

export type SnapshotFollowUpPriority = 'low' | 'medium' | 'high' | 'urgent';
export type SnapshotFollowUpDisplayStatus = 'pending' | 'overdue' | 'completed';

export type SnapshotFollowUpItem = {
  id: number;
  source: 'snapshot';
  snapshotFingerprint: string;
  sourceDate: string;
  externalCallId: string;
  direction: DemoCallDirection;
  startedAt: string;
  followUpStatus: 'pending' | 'completed';
  displayStatus: SnapshotFollowUpDisplayStatus;
  priority: SnapshotFollowUpPriority;
  followUpAt: string;
  note: string;
  phoneNumber: string | null;
  customerId: number | null;
  customerName: string | null;
  contactName: string | null;
  createdAt: string;
  updatedAt: string;
};

export type SnapshotFollowUpsResponse = {
  mapped: boolean;
  items: SnapshotFollowUpItem[];
  counts: { total: number; pending: number; overdue: number; completed: number };
};

export function useSnapshotFollowUps() {
  const [data, setData] = useState<SnapshotFollowUpsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState('');

  const load = useCallback(() => {
    let active = true;
    setLoading(true);
    setError('');
    api<SnapshotFollowUpsResponse>('GET', '/runo/snapshot-follow-ups')
      .then((res) => { if (active) setData(res); })
      .catch((err) => { if (active) setError(err instanceof ApiError ? err.message : 'Unable to load snapshot follow-ups.'); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, []);

  useEffect(() => load(), [load]);

  return { data, loading, error, reload: load };
}

export function computeRunoSummary(items: UnifiedRunoCall[], mapped: boolean): UnifiedRunoSummary {
  const total = items.length;
  const incoming = items.filter((x) => x.direction === 'incoming').length;
  const outgoing = items.filter((x) => x.direction === 'outgoing').length;
  const missed = items.filter((x) => x.direction === 'missed').length;
  const totalDurationSeconds = items.reduce((s, x) => s + x.durationSeconds, 0);
  const matched = items.filter((x) => x.contactMatchStatus === 'matched').length;
  const ambiguous = items.filter((x) => x.contactMatchStatus === 'ambiguous').length;
  const internal = items.filter((x) => x.contactMatchStatus === 'internal').length;
  const unmatched = items.filter((x) => x.contactMatchStatus === 'unmatched').length;
  const followUpsPending = items.filter((x) => x.followUpStatus === 'pending').length;
  const followUpsCompleted = items.filter((x) => x.followUpStatus === 'completed').length;
  const linkedWorkOrders = items.filter((x) => x.linkedTicketId !== null).length;
  return {
    mapped,
    total,
    incoming,
    outgoing,
    missed,
    totalDurationSeconds,
    avgDurationSeconds: total > 0 ? Math.round(totalDurationSeconds / total) : 0,
    matched,
    ambiguous,
    internal,
    unmatched,
    followUpsPending,
    followUpsCompleted,
    linkedWorkOrders,
  };
}

export function formatSnapshotRange(meta: SnapshotMeta | null): string {
  if (!meta) return '';
  const count = meta.dates?.length ?? meta.fileCount ?? 1;
  if (count > 1 && meta.dateFrom && meta.dateTo) {
    return `${meta.dateFrom} to ${meta.dateTo} (${count} snapshot dates)`;
  }
  return meta.date || meta.dateFrom || '';
}

export function filterRunoCalls(
  items: UnifiedRunoCall[],
  filters: {
    search?: string;
    direction?: 'all' | DemoCallDirection;
    matchStatus?: 'all' | ExtendedMatchStatus;
    runoUserId?: string;
    fromDate?: string;
    toDate?: string;
  },
): UnifiedRunoCall[] {
  const q = (filters.search ?? '').trim().toLowerCase();
  return items.filter((c) => {
    if (filters.direction && filters.direction !== 'all' && c.direction !== filters.direction) return false;
    if (filters.matchStatus && filters.matchStatus !== 'all' && c.contactMatchStatus !== filters.matchStatus) return false;
    if (filters.runoUserId && filters.runoUserId !== 'all' && c.runoUserId !== filters.runoUserId) return false;
    if (filters.fromDate && c.sourceDate < filters.fromDate) return false;
    if (filters.toDate && c.sourceDate > filters.toDate) return false;
    if (q) {
      const hay = `${c.externalCallId} ${c.phoneNumber} ${c.customerName ?? ''} ${c.contactName ?? ''} ${c.engineerName ?? ''} ${c.processName} ${c.note}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}
