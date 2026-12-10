/** Sync Log: every ERPNext sync run, what failed, and Retry. */
import { useCallback, useEffect, useState } from 'react';
import { useSearchParams } from 'react-router';
import { api, ApiError, formatDateTime, type SyncLogRow, type SyncSummary } from '../api';
import { useCan } from '../App';

const STATUS_BADGE: Record<string, string> = { success: 'badge', failed: 'badge badge-red', running: 'badge badge-amber' };
const STATUS_TEXT: Record<string, string> = { success: 'Success', failed: 'Failed', running: 'Running' };
const TRIGGER_TEXT: Record<string, string> = { schedule: 'Automatic', manual: 'Manual', retry: 'Retry' };

const ago = (iso: string | null) => {
  if (!iso) return 'never';
  const min = Math.round((Date.now() - Date.parse(iso)) / 60_000);
  if (min < 1) return 'just now';
  if (min < 60) return `${min} min ago`;
  if (min < 48 * 60) return `${Math.round(min / 60)} h ago`;
  return formatDateTime(iso);
};

type ListData = { total: number; page: number; pageSize: number; items: SyncLogRow[] };

export function SyncLog() {
  const [params, setParams] = useSearchParams();
  const entity = params.get('entity') ?? '';
  const status = params.get('status') ?? '';
  const page = Number(params.get('page') ?? '1') || 1;
  const canRun = useCan('Sync Log', 'sync');

  const [summary, setSummary] = useState<SyncSummary[] | null>(null);
  const [data, setData] = useState<ListData | null>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const load = useCallback(() => {
    const q = new URLSearchParams();
    if (entity) q.set('entity', entity);
    if (status) q.set('status', status);
    if (page > 1) q.set('page', String(page));
    api<{ entities: SyncSummary[] }>('GET', '/sync/summary').then((r) => setSummary(r.entities)).catch(() => undefined);
    api<ListData>('GET', `/sync/logs?${q}`)
      .then(setData)
      .catch((err) => setMessage({ type: 'error', text: err instanceof ApiError ? err.message : 'Could not load the sync log.' }));
  }, [entity, status, page]);

  useEffect(load, [load]);
  // Refresh while something is running
  useEffect(() => {
    if (!summary?.some((s) => s.running)) return;
    const t = setInterval(load, 5000);
    return () => clearInterval(t);
  }, [summary, load]);

  const setFilter = (key: string, value: string) => {
    const next = new URLSearchParams(params);
    if (value) next.set(key, value);
    else next.delete(key);
    next.delete('page');
    setParams(next);
  };

  const finish = (row: SyncLogRow | { status: string; message: string; label?: string; entity: string }, what: string) => {
    setMessage(
      row.status === 'failed'
        ? { type: 'error', text: `${what} failed: ${row.message.split('\n')[0]}` }
        : { type: 'success', text: `${what} finished.` },
    );
    setOpen(null);
    load();
  };

  const runNow = async (s: SyncSummary) => {
    setBusy(s.entity);
    setMessage(null);
    try {
      finish(await api<SyncLogRow>('POST', '/sync/run', { entity: s.entity }), `${s.label} sync`);
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof ApiError ? err.message : 'Sync failed.' });
    } finally {
      setBusy(null);
    }
  };

  const retry = async (row: SyncLogRow) => {
    setBusy(`retry-${row.id}`);
    setMessage(null);
    try {
      finish(await api<SyncLogRow>('POST', `/sync/logs/${row.id}/retry`), `Retry of run #${row.id}`);
    } catch (err) {
      setMessage({ type: 'error', text: err instanceof ApiError ? err.message : 'Retry failed.' });
      load();
    } finally {
      setBusy(null);
    }
  };

  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>ERPNext Sync Log</h1>
          <p className="muted">Every sync with ERPNext: what came in, what failed and why. A failed run can be retried.</p>
        </div>
      </div>

      {message && (
        <div className={`alert ${message.type === 'error' ? 'alert-error' : 'alert-success'}`} role={message.type === 'error' ? 'alert' : 'status'}>
          {message.text}
        </div>
      )}

      <div className="sync-cards">
        {summary?.map((s) => (
          <div key={s.entity} className={`card sync-card${s.failingRuns ? ' sync-card-bad' : ''}`}>
            <div className="card-head">
              <h2>{s.label}</h2>
              {s.latest && <span className={STATUS_BADGE[s.latest.status]}>{STATUS_TEXT[s.latest.status]}</span>}
            </div>
            <p className="muted">
              Last run: {s.latest ? ago(s.latest.startedAt) : 'never'}
              <br />
              Last success: {ago(s.lastSuccessAt)}
            </p>
            {s.failingRuns > 0 && (
              <p className="text-error">
                Failing for the last {s.failingRuns} {s.failingRuns === 1 ? 'run' : 'runs'}.
              </p>
            )}
            {canRun && (
              <button type="button" className="btn btn-secondary" disabled={!!busy || s.running} onClick={() => runNow(s)}>
                {busy === s.entity || s.running ? 'Running…' : 'Sync now'}
              </button>
            )}
          </div>
        ))}
      </div>

      <div className="filters">
        <select value={entity} onChange={(e) => setFilter('entity', e.target.value)} aria-label="What">
          <option value="">Everything</option>
          {summary?.map((s) => (
            <option key={s.entity} value={s.entity}>
              {s.label}
            </option>
          ))}
        </select>
        <select value={status} onChange={(e) => setFilter('status', e.target.value)} aria-label="Status">
          <option value="">All results</option>
          <option value="failed">Failed only</option>
          <option value="success">Success only</option>
          <option value="running">Running</option>
        </select>
      </div>

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Run</th>
              <th>What</th>
              <th>Started</th>
              <th>How</th>
              <th className="num">New</th>
              <th className="num">Updated</th>
              <th className="num">Skipped</th>
              <th>Result</th>
              <th></th>
            </tr>
          </thead>
          <tbody>
            {!data && (
              <tr>
                <td colSpan={9} className="empty">Loading…</td>
              </tr>
            )}
            {data?.items.length === 0 && (
              <tr>
                <td colSpan={9} className="empty">No sync runs yet.</td>
              </tr>
            )}
            {data?.items.map((r) => (
              <SyncRow key={r.id} r={r} open={open === r.id} toggle={() => setOpen(open === r.id ? null : r.id)} canRun={canRun} busy={busy} retry={retry} />
            ))}
          </tbody>
        </table>
      </div>

      {data && pages > 1 && (
        <div className="step-links">
          {page > 1 && (
            <button type="button" className="link-btn" onClick={() => setFilter('page', String(page - 1))}>
              ← Previous
            </button>
          )}
          <span className="muted">
            Page {page} of {pages} · {data.total} runs
          </span>
          {page < pages && (
            <button type="button" className="link-btn" onClick={() => setFilter('page', String(page + 1))}>
              Next →
            </button>
          )}
        </div>
      )}
    </>
  );
}

function SyncRow({ r, open, toggle, canRun, busy, retry }: {
  r: SyncLogRow; open: boolean; toggle: () => void; canRun: boolean; busy: string | null; retry: (r: SyncLogRow) => void;
}) {
  const hasText = r.message.trim() !== '';
  return (
    <>
      <tr className={r.status === 'failed' ? 'row-failed' : undefined}>
        <td className="mono">#{r.id}</td>
        <td>
          {r.label}
          <div className="muted small">{r.mode === 'full' ? 'Full' : 'Changes only'}</div>
        </td>
        <td>
          {formatDateTime(r.startedAt)}
          {r.seconds !== null && <div className="muted small">{r.seconds < 60 ? `${r.seconds}s` : `${Math.round(r.seconds / 60)} min`}</div>}
        </td>
        <td>
          {TRIGGER_TEXT[r.trigger] ?? r.trigger}
          {r.triggeredByName && <div className="muted small">{r.triggeredByName}</div>}
          {r.retryOfId && <div className="muted small">of run #{r.retryOfId}</div>}
        </td>
        <td className="num">{r.createdCount}</td>
        <td className="num">{r.updatedCount}</td>
        <td className="num">{r.skippedCount}</td>
        <td>
          <span className={STATUS_BADGE[r.status]}>{STATUS_TEXT[r.status]}</span>
          {r.retriedAs && <div className="muted small">Retried: #{r.retriedAs.id} {STATUS_TEXT[r.retriedAs.status]?.toLowerCase()}</div>}
        </td>
        <td className="actions">
          {hasText && (
            <button type="button" className="link-btn" onClick={toggle} aria-expanded={open}>
              {open ? 'Hide' : r.status === 'failed' ? 'Why?' : 'Notes'}
            </button>
          )}
          {canRun && r.canRetry && (
            <button type="button" className="btn btn-small" disabled={!!busy} onClick={() => retry(r)}>
              {busy === `retry-${r.id}` ? 'Retrying…' : 'Retry'}
            </button>
          )}
        </td>
      </tr>
      {open && hasText && (
        <tr className="sync-detail">
          <td colSpan={9}>
            <pre>{r.message}</pre>
          </td>
        </tr>
      )}
    </>
  );
}
