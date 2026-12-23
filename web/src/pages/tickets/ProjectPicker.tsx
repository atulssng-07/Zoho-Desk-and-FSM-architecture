/**
 * Work Order form → Project (ERPNext). The customer's projects first; "Show all projects" searches every
 * synced project. A project of another customer shows a warning and needs a reason (server checks the rules).
 */
import { useEffect, useRef, useState } from 'react';
import { FolderKanban, Search, X } from 'lucide-react';
import { api } from '../../api';

export type ProjectOption = {
  id: number; name: string; projectName: string; status: string; customerId: number | null; customerErpnextId: string; customerName: string | null;
  expectedStart: string | null; expectedEnd: string | null;
};
type Resp = { items: ProjectOption[]; customerProjects: number | null; fetchedFromErpnext: boolean };

const fmt = (d: string | null) => (d ? new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');
const TONE: Record<string, string> = { Open: 'green', Completed: 'grey', Cancelled: 'red' };

export function ProjectPicker(props: {
  customerId: number;
  customerErpnextId: string;
  customerName: string;
  value: string;
  onChange: (name: string) => void;
  readOnly?: boolean;
  required?: boolean;
  error?: string;
  reason: string;
  onReason: (v: string) => void;
  reasonError?: string;
}) {
  const { customerId, customerErpnextId, value, onChange, readOnly } = props;
  const [q, setQ] = useState('');
  const [all, setAll] = useState(false);
  const [open, setOpen] = useState(false);
  const [data, setData] = useState<Resp | null>(null);
  const [selected, setSelected] = useState<ProjectOption | null>(null);
  const [busy, setBusy] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  // Details of the chosen project (also when editing an existing work order)
  useEffect(() => {
    if (!value) return setSelected(null);
    if (selected?.name === value) return;
    api<Resp>('GET', `/projects/search?q=${encodeURIComponent(value)}&all=1`)
      .then((r) => setSelected(r.items.find((p) => p.name === value) ?? null))
      .catch(() => undefined);
  }, [value]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!open) return;
    setBusy(true);
    const t = setTimeout(() => {
      api<Resp>('GET', `/projects/search?customerId=${customerId}${all ? '&all=1' : ''}${q.trim() ? `&q=${encodeURIComponent(q.trim())}` : ''}`)
        .then(setData)
        .catch(() => setData(null))
        .finally(() => setBusy(false));
    }, 220);
    return () => clearTimeout(t);
  }, [open, q, all, customerId]);

  useEffect(() => {
    const close = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const mismatch = !!selected && !!selected.customerErpnextId && selected.customerErpnextId !== customerErpnextId;
  const choose = (p: ProjectOption | null) => {
    setSelected(p);
    onChange(p?.name ?? '');
    setOpen(false);
    setQ('');
  };

  return (
    <div className="field pp" ref={box}>
      <label htmlFor="projectSearch">
        Project (ERPNext){props.required ? <span className="req"> *</span> : <span className="muted small"> — optional</span>}
      </label>
      {selected || value ? (
        <div className={`pp-chosen${mismatch ? ' warn' : ''}`}>
          <FolderKanban size={16} aria-hidden />
          <div className="pp-chosen-main">
            <b>{selected?.projectName ?? value}</b>
            <span className="muted small mono">{value}</span>
          </div>
          {selected && <span className={`badge badge-${TONE[selected.status] ?? 'amber'}`}>{selected.status || '—'}</span>}
          {!readOnly && (
            <button type="button" className="pp-clear" aria-label="Remove project" title="Remove project" onClick={() => choose(null)}>
              <X size={15} />
            </button>
          )}
        </div>
      ) : readOnly ? (
        <p className="muted small">No project.</p>
      ) : (
        <div className="pp-input">
          <Search size={15} aria-hidden />
          <input
            id="projectSearch"
            type="search"
            autoComplete="off"
            placeholder="Search project name, ID or customer"
            value={q}
            onFocus={() => setOpen(true)}
            onChange={(e) => {
              setQ(e.target.value);
              setOpen(true);
            }}
            aria-invalid={!!props.error}
            aria-expanded={open}
            aria-controls="pp-list"
            role="combobox"
          />
        </div>
      )}
      {open && !readOnly && !value && (
        <div className="pp-pop" id="pp-list" role="listbox">
          <div className="pp-pop-head">
            <span className="small muted">{all ? 'All projects' : `${props.customerName}'s projects`}</span>
            <label className="small">
              <input type="checkbox" checked={all} onChange={(e) => setAll(e.target.checked)} /> Show all projects
            </label>
          </div>
          {busy && !data && <p className="small muted pp-empty">Searching…</p>}
          {data && !data.items.length && (
            <p className="small muted pp-empty">
              {all ? 'No project found. New projects come in with the ERPNext sync (Projects → Sync).' : `No project linked to ${props.customerName} in ERPNext. Tick "Show all projects" to search others.`}
            </p>
          )}
          <ul>
            {data?.items.map((p) => (
              <li key={p.name}>
                <button type="button" role="option" aria-selected={false} onClick={() => choose(p)}>
                  <span className="pp-name">{p.projectName}</span>
                  <span className="pp-cust">{p.customerName ?? (p.customerErpnextId || 'No customer')}</span>
                  <span className={`badge badge-${TONE[p.status] ?? 'amber'}`}>{p.status || '—'}</span>
                  <span className="pp-id mono">{p.name}</span>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
      {props.error && <p className="error">{props.error}</p>}
      {selected && (
        <dl className="pp-facts small">
          <dt>Customer</dt>
          <dd>{selected.customerName ?? (selected.customerErpnextId || 'Not linked in ERPNext')}</dd>
          <dt>Start → End</dt>
          <dd>
            {fmt(selected.expectedStart)} → {fmt(selected.expectedEnd)}
          </dd>
        </dl>
      )}
      {mismatch && (
        <div className="alert alert-warn pp-mismatch" role="alert">
          This project belongs to <b>{selected!.customerName ?? selected!.customerErpnextId}</b>, not {props.customerName}.
          {!readOnly && (
            <>
              <label htmlFor="projectMismatchReason" className="small">
                Why does this work order go under it?
              </label>
              <input id="projectMismatchReason" type="text" maxLength={500} value={props.reason} onChange={(e) => props.onReason(e.target.value)} className={props.reasonError ? 'invalid' : undefined} />
              {props.reasonError && <p className="error">{props.reasonError}</p>}
            </>
          )}
        </div>
      )}
    </div>
  );
}
