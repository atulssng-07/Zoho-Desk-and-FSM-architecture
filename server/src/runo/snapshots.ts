/**
 * Phase 8E — Multi-date isolated historical Runo snapshot loader & identity-safety helper.
 *
 * SAFETY:
 *   - Strictly read-only; never writes to PostgreSQL or calls external APIs.
 *   - Never assumes globally unique Runo callId values across dates or re-fetches.
 *   - Exact duplicates (identical content fingerprint) are collapsed and counted.
 *   - Conflicting records sharing the same externalCallId with DIFFERENT content
 *     fingerprints are BOTH preserved and flagged with `identityConflict: true`.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const resolveSnapshotDir = (): string => (process.env.RUNO_SNAPSHOT_DIR ?? '').trim();
export const SNAPSHOT_FILE_RE = /^user-(\d+)-(\d{4}-\d{2}-\d{2})\.json$/;

export type SnapshotDirection = 'incoming' | 'outgoing' | 'missed';
export type SnapshotMatchStatus = 'matched' | 'ambiguous' | 'internal' | 'unmatched';

export type SnapshotCallItem = {
  id: number;
  externalCallId: string;
  fingerprint: string;
  identityConflict: boolean;
  sourceDate: string;
  processName: string;
  runoUserId: string;
  phoneNumber: string;
  normalizedPhone: string | null;
  contactMatchStatus: SnapshotMatchStatus;
  contactAmbiguous?: boolean;
  matchSource?: string;
  manualLink?: boolean;
  manualReason?: string | null;
  startedAt: string;
  durationSeconds: number;
  direction: SnapshotDirection;
  sourceStatus: string | null;
  sourceTag: string | null;
  customerId: number | null;
  customerName: string | null;
  contactId: number | null;
  contactName: string | null;
  engineerId: number | null;
  engineerName: string;
  followUpStatus: 'none';
  followUpAt: null;
  note: '';
  linkedTicketId: null;
  linkedTicketNo: null;
  linkedTicketStatus: null;
  isSnapshot: true;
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
  internal: number;
  unmatched: number;
};

export type MultiDateSnapshotResult = {
  available: boolean;
  isHistoricalSnapshot: true;
  readOnly: true;
  complete: boolean;
  incompleteDates: string[];
  skippedIdentityMismatchFiles: number;
  date: string;
  dateFrom: string;
  dateTo: string;
  dates: string[];
  fileCount: number;
  capturedAt: string;
  employeeName: string;
  duplicatesRemoved: number;
  identityConflicts: number;
  perDate: SnapshotPerDate[];
  summary: {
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
  items: SnapshotCallItem[];
};

export function computeSnapshotFingerprint(input: {
  sourceDate: string;
  externalCallId: string;
  startedAt: string;
  durationSeconds: number;
  direction: string;
  phoneNumber: string;
  normalizedPhone: string | null;
  runoUserId: string;
}): string {
  const payload = JSON.stringify([
    input.sourceDate,
    input.externalCallId,
    input.startedAt,
    input.durationSeconds,
    input.direction,
    input.normalizedPhone ?? input.phoneNumber,
    input.runoUserId,
  ]);
  return crypto.createHash('sha256').update(payload).digest('hex').slice(0, 24);
}

export function mergeResumedSnapshotItems<T extends {
  id: string;
  fingerprint?: string;
  sourceDate: string;
  startedAt: string;
  durationSeconds: number;
  direction: string;
  phoneNumber: string;
  normalizedPhone: string | null;
}>(
  existing: T[],
  incoming: T[],
  runoUserId: string,
): { items: Array<T & { fingerprint: string }>; duplicatesRemoved: number; identityConflicts: number } {
  const seen = new Set<string>();
  const idToFps = new Map<string, Set<string>>();
  const merged: Array<T & { fingerprint: string }> = [];
  let duplicatesRemoved = 0;

  for (const rec of [...existing, ...incoming]) {
    const fp = rec.fingerprint && rec.fingerprint.length > 0
      ? rec.fingerprint
      : computeSnapshotFingerprint({
          sourceDate: rec.sourceDate,
          externalCallId: rec.id,
          startedAt: rec.startedAt,
          durationSeconds: rec.durationSeconds,
          direction: rec.direction,
          phoneNumber: rec.phoneNumber,
          normalizedPhone: rec.normalizedPhone,
          runoUserId,
        });
    if (seen.has(fp)) {
      duplicatesRemoved += 1;
      continue;
    }
    seen.add(fp);
    merged.push({ ...rec, fingerprint: fp });
    let fps = idToFps.get(rec.id);
    if (!fps) {
      fps = new Set();
      idToFps.set(rec.id, fps);
    }
    fps.add(fp);
  }

  let identityConflicts = 0;
  for (const fps of idToFps.values()) {
    if (fps.size > 1) identityConflicts += 1;
  }
  return { items: merged, duplicatesRemoved, identityConflicts };
}

export function loadMultiDateSnapshots(params: {
  dir?: string;
  userId: number;
  runoUserId: string;
  employeeName: string;
  fromDate?: string;
  toDate?: string;
}): MultiDateSnapshotResult {
  const dir = params.dir ?? resolveSnapshotDir();
  const empty: MultiDateSnapshotResult = {
    available: false,
    isHistoricalSnapshot: true,
    readOnly: true,
    complete: true,
    incompleteDates: [],
    skippedIdentityMismatchFiles: 0,
    date: '',
    dateFrom: '',
    dateTo: '',
    dates: [],
    fileCount: 0,
    capturedAt: '',
    employeeName: params.employeeName,
    duplicatesRemoved: 0,
    identityConflicts: 0,
    perDate: [],
    summary: {
      mapped: true,
      total: 0,
      incoming: 0,
      outgoing: 0,
      missed: 0,
      totalDurationSeconds: 0,
      avgDurationSeconds: 0,
      matched: 0,
      ambiguous: 0,
      unmatched: 0,
      followUpsPending: 0,
      followUpsCompleted: 0,
      linkedWorkOrders: 0,
    },
    items: [],
  };

  if (!dir || !fs.existsSync(dir)) return empty;

  const fromDate = params.fromDate && /^\d{4}-\d{2}-\d{2}$/.test(params.fromDate) ? params.fromDate : '';
  const toDate = params.toDate && /^\d{4}-\d{2}-\d{2}$/.test(params.toDate) ? params.toDate : '';

  const matchedFiles = fs
    .readdirSync(dir)
    .map((f) => {
      const m = SNAPSHOT_FILE_RE.exec(f);
      if (!m || Number(m[1]) !== params.userId) return null;
      const fileDate = m[2]!;
      if (fromDate && fileDate < fromDate) return null;
      if (toDate && fileDate > toDate) return null;
      return { file: path.basename(f), fileDate };
    })
    .filter((x): x is { file: string; fileDate: string } => x !== null)
    .sort((a, b) => a.fileDate.localeCompare(b.fileDate));

  if (!matchedFiles.length) return empty;

  const seenFingerprints = new Set<string>();
  const rawItems: Array<Omit<SnapshotCallItem, 'id' | 'identityConflict'>> = [];
  const datesSet = new Set<string>();
  const incompleteDatesSet = new Set<string>();
  let duplicatesRemoved = 0;
  let skippedIdentityMismatchFiles = 0;
  let latestCapturedAt = '';
  let fileCount = 0;

  for (const { file, fileDate } of matchedFiles) {
    let data: {
      targetUserId?: number;
      targetRunoUserId?: string;
      complete?: boolean;
      date?: string;
      capturedAt?: string;
      items?: Array<Record<string, unknown>>;
    };
    try {
      data = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch {
      continue;
    }
    // Fail closed: require BOTH matching HelpDesk user ID and verified Runo identity metadata.
    // Never accept legacy files solely by targetUserId and never relabel stale records.
    if (data.targetUserId !== params.userId) {
      skippedIdentityMismatchFiles += 1;
      continue;
    }
    if (typeof data.targetRunoUserId !== 'string' || !data.targetRunoUserId.trim() || data.targetRunoUserId !== params.runoUserId) {
      skippedIdentityMismatchFiles += 1;
      continue;
    }

    const effectiveDate = data.date && /^\d{4}-\d{2}-\d{2}$/.test(data.date) ? data.date : fileDate;
    fileCount += 1;
    datesSet.add(effectiveDate);
    if (data.complete === false) {
      incompleteDatesSet.add(effectiveDate);
    }
    if (data.capturedAt && data.capturedAt > latestCapturedAt) {
      latestCapturedAt = data.capturedAt;
    }

    const list = data.items ?? [];
    for (let idx = 0; idx < list.length; idx += 1) {
      const it = list[idx]!;
      const sourceDate = String(it.sourceDate ?? data.date ?? fileDate);
      if (fromDate && sourceDate < fromDate) continue;
      if (toDate && sourceDate > toDate) continue;

      const externalCallId = String(it.id ?? `snap-${fileDate}-${idx + 1}`);
      const phoneNumber = String(it.phoneNumber ?? '');
      const normalizedPhone = (it.normalizedPhone as string | null) ?? null;
      const startedAt = String(it.startedAt ?? '');
      const durationSeconds = Math.max(0, Number(it.durationSeconds ?? 0));
      const direction: SnapshotDirection =
        it.direction === 'outgoing' || it.direction === 'missed' ? it.direction : 'incoming';
      const contactMatchStatus: SnapshotMatchStatus =
        it.contactMatchStatus === 'matched' || it.contactMatchStatus === 'ambiguous'
          ? it.contactMatchStatus
          : 'unmatched';

      const fingerprint =
        typeof it.fingerprint === 'string' && it.fingerprint.length > 0
          ? it.fingerprint
          : computeSnapshotFingerprint({
              sourceDate,
              externalCallId,
              startedAt,
              durationSeconds,
              direction,
              phoneNumber,
              normalizedPhone,
              runoUserId: params.runoUserId,
            });

      if (seenFingerprints.has(fingerprint)) {
        duplicatesRemoved += 1;
        continue;
      }
      seenFingerprints.add(fingerprint);

      rawItems.push({
        externalCallId,
        fingerprint,
        sourceDate,
        processName: 'Historical Snapshot',
        runoUserId: params.runoUserId,
        phoneNumber,
        normalizedPhone,
        contactMatchStatus,
        startedAt,
        durationSeconds,
        direction,
        sourceStatus: (it.sourceStatus as string | null) ?? null,
        sourceTag: (it.sourceTag as string | null) ?? null,
        customerId: (it.customerId as number | null) ?? null,
        customerName: (it.customerName as string | null) ?? null,
        contactId: null,
        contactName: (it.contactName as string | null) ?? null,
        engineerId: null,
        engineerName: params.employeeName,
        followUpStatus: 'none',
        followUpAt: null,
        note: '',
        linkedTicketId: null,
        linkedTicketNo: null,
        linkedTicketStatus: null,
        isSnapshot: true,
      });
    }
  }

  // Flag conflicting records sharing the same externalCallId with DIFFERENT fingerprints.
  const idToFingerprints = new Map<string, Set<string>>();
  for (const r of rawItems) {
    let set = idToFingerprints.get(r.externalCallId);
    if (!set) {
      set = new Set();
      idToFingerprints.set(r.externalCallId, set);
    }
    set.add(r.fingerprint);
  }
  const conflictingIds = new Set<string>();
  for (const [id, fps] of idToFingerprints.entries()) {
    if (fps.size > 1) conflictingIds.add(id);
  }

  const items: SnapshotCallItem[] = rawItems
    .sort((a, b) => new Date(b.startedAt).getTime() - new Date(a.startedAt).getTime())
    .map((r, idx) => ({
      ...r,
      id: idx + 1,
      identityConflict: conflictingIds.has(r.externalCallId),
    }));

  const dates = Array.from(datesSet).sort();
  const perDateMap = new Map<string, SnapshotPerDate>();
  for (const d of dates) {
    perDateMap.set(d, {
      date: d,
      total: 0,
      incoming: 0,
      outgoing: 0,
      missed: 0,
      totalDurationSeconds: 0,
      matched: 0,
      ambiguous: 0,
      internal: 0,
      unmatched: 0,
    });
  }
  for (const x of items) {
    let bucket = perDateMap.get(x.sourceDate);
    if (!bucket) {
      bucket = {
        date: x.sourceDate,
        total: 0,
        incoming: 0,
        outgoing: 0,
        missed: 0,
        totalDurationSeconds: 0,
        matched: 0,
        ambiguous: 0,
        internal: 0,
        unmatched: 0,
      };
      perDateMap.set(x.sourceDate, bucket);
    }
    bucket.total += 1;
    bucket[x.direction] += 1;
    bucket.totalDurationSeconds += x.durationSeconds;
    bucket[x.contactMatchStatus] += 1;
  }
  const perDate = Array.from(perDateMap.values()).sort((a, b) => b.date.localeCompare(a.date));

  const total = items.length;
  const incoming = items.filter((x) => x.direction === 'incoming').length;
  const outgoing = items.filter((x) => x.direction === 'outgoing').length;
  const missed = items.filter((x) => x.direction === 'missed').length;
  const totalDurationSeconds = items.reduce((s, x) => s + x.durationSeconds, 0);
  const matched = items.filter((x) => x.contactMatchStatus === 'matched').length;
  const ambiguous = items.filter((x) => x.contactMatchStatus === 'ambiguous').length;
  const unmatched = items.filter((x) => x.contactMatchStatus === 'unmatched').length;
  const dateFrom = dates[0] ?? '';
  const dateTo = dates[dates.length - 1] ?? '';

  const incompleteDates = Array.from(incompleteDatesSet).sort();

  return {
    available: fileCount > 0,
    isHistoricalSnapshot: true,
    readOnly: true,
    complete: incompleteDates.length === 0,
    incompleteDates,
    skippedIdentityMismatchFiles,
    date: dateFrom === dateTo ? dateFrom : `${dateFrom} to ${dateTo}`,
    dateFrom,
    dateTo,
    dates,
    fileCount,
    capturedAt: latestCapturedAt,
    employeeName: params.employeeName,
    duplicatesRemoved,
    identityConflicts: conflictingIds.size,
    perDate,
    summary: {
      mapped: true,
      total,
      incoming,
      outgoing,
      missed,
      totalDurationSeconds,
      avgDurationSeconds: total > 0 ? Math.round(totalDurationSeconds / total) : 0,
      matched,
      ambiguous,
      unmatched,
      followUpsPending: 0,
      followUpsCompleted: 0,
      linkedWorkOrders: 0,
    },
    items,
  };
}
