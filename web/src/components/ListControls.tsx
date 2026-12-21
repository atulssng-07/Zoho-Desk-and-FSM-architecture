import { CalendarDays, ChevronDown } from 'lucide-react';
import { useCallback, useLayoutEffect, useEffect, useRef, useState, type ReactNode } from 'react';

export function DateRange({ from, to, apply }: { from: string; to: string; apply: (dates: { from: string; to: string }) => void }) {
  const [start, setStart] = useState(from);
  const [end, setEnd] = useState(to);
  const invalid = !!start && !!end && start > end;
  const title = from && to ? `${from} – ${to}` : from ? `From ${from}` : to ? `Until ${to}` : 'All dates';
  return (
    <Menu dialog="Date range" onOpen={() => { setStart(from); setEnd(to); }}
      label={<><CalendarDays size={15} />{title}<ChevronDown size={14} /></>}>
      <label>Start date<input type="date" value={start} onChange={e => setStart(e.target.value)} /></label>
      <label>End date<input type="date" value={end} onChange={e => setEnd(e.target.value)} /></label>
      {invalid && <small role="alert">Start date must be on or before end date.</small>}
      <button type="button" disabled={invalid} onClick={() => apply({ from: start, to: end })}>Apply</button>
      <button type="button" onClick={() => apply({ from: '', to: '' })}>Clear</button>
    </Menu>
  );
}

export function Menu({ label, children, right, iconOnly, plain, dialog, onOpen }: {
  label: ReactNode; children: ReactNode; right?: boolean; iconOnly?: boolean; plain?: boolean; dialog?: string; onOpen?: () => void;
}) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const place = useCallback(() => {
    const el = panel.current;
    if (!box.current || !el) return;
    const r = box.current.getBoundingClientRect();
    const x = right ? r.right - el.offsetWidth : r.left;
    el.style.left = Math.max(8, Math.min(innerWidth - el.offsetWidth - 8, x)) + 'px';
    const y = r.bottom + 4 + el.offsetHeight <= innerHeight - 8 ? r.bottom + 4 : r.top - el.offsetHeight - 4;
    el.style.top = Math.max(8, Math.min(innerHeight - el.offsetHeight - 8, y)) + 'px';
  }, [right]);
  useLayoutEffect(() => {
    if (!open) return;
    place();
    if (dialog) panel.current?.querySelector<HTMLElement>('input, select')?.focus();
    const observer = new ResizeObserver(place);
    observer.observe(panel.current!);
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('resize', place);
      window.removeEventListener('scroll', place, true);
    };
  }, [open, dialog, place]);
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      const t = e.target as Node;
      if (box.current?.contains(t) || panel.current?.contains(t)) return;
      setOpen(false);
    };
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, [open]);
  return (
    <div className="qcreate" ref={box} onBlur={e => {
      if (e.relatedTarget && !e.currentTarget.contains(e.relatedTarget)) setOpen(false);
    }} onKeyDown={e => {
      if (e.key === 'Escape' && open) {
        e.preventDefault();
        setOpen(false);
        box.current?.querySelector('button')?.focus();
      } else if (dialog && open && e.key === 'Enter' && e.target instanceof HTMLInputElement) {
        e.preventDefault();
        panel.current?.querySelector('button')?.click();
      }
    }}>
      <button type="button" className={iconOnly ? 'icon-only' : plain ? 'menu-link' : 'btn btn-secondary btn-small btn-ico'}
        onClick={() => { if (!open) onOpen?.(); setOpen(!open); }} aria-expanded={open}
        aria-haspopup={dialog ? 'dialog' : 'menu'} aria-label={iconOnly ? 'Actions' : undefined}>
        {label}
      </button>
      {open && (
        <div ref={panel} className={`menu-panel menu-panel-fixed${dialog ? ' wo-dates' : ''}`}
          role={dialog ? 'dialog' : 'menu'} aria-label={dialog}
          onClick={e => {
            if ((e.target as HTMLElement).closest('a,button:not(.icon-only)')) {
              setOpen(false);
              box.current?.querySelector('button')?.focus();
            }
          }}>
          {children}
        </div>
      )}
    </div>
  );
}

export function ListEmpty({ reports, filtered, clear }: { reports?: boolean; filtered: boolean; clear: () => void }) {
  const noun = reports ? 'service reports' : 'service calls';
  const description = reports
    ? 'Service reports will appear here when engineers create reports for their assigned visits.'
    : 'Scheduled and assigned service calls will appear here.';
  return (
    <div className="list-empty" role="status">
      <strong>{filtered ? `No matching ${noun}` : `No ${noun} yet`}</strong>
      <p className="muted small">{filtered ? (reports ? 'Try adjusting your search or filters.' : 'Try changing your filters or date range.') : description}</p>
      {filtered && <button type="button" className="link-btn small" onClick={clear}>Clear filters</button>}
    </div>
  );
}
