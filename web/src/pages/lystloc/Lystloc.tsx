/** Lystloc field data: day attendance with site visits, Lystloc customers + contacts, staff ↔ engineer links. */
import { Fragment, useCallback, useEffect, useState } from 'react';
import { Link, NavLink } from 'react-router';
import { api, ApiError, formatDateTime, todayIST } from '../../api';
import { useAuth, useCan } from '../../App';

type Place = { at: string | null; lat: number | null; lng: number | null; address: string };
type Session = { in: Place; out: Place; minutes: number; open: boolean };
type Visit = Session & { externalId: string; customerId: string; customerName: string; notes: { field: string; value: string }[]; match: { callId: number; callNo: string; distanceM: number | null; verification: string | null } | null };
type Person = {
  engineerId: number | null;
  engineerName: string;
  mobile: string;
  linked: boolean;
  empId: string;
  empName: string;
  status: 'Present' | 'Checked out' | 'Absent';
  firstIn: string | null;
  lastOut: string | null;
  missedCheckout: boolean;
  workedMin: number;
  visitMin: number;
  sessions: Session[];
  visits: Visit[];
  lystlocStatus: string;
  raw?: unknown;
};
type Board = { day: string; isToday: boolean; lastSync: string | null; configured: boolean; counts: { present: number; checkedOut: number; absent: number; visits: number; visitMin: number }; people: Person[] };

export const dur = (m: number) => (m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${String(m % 60).padStart(2, '0')} min`);
const hm = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' }) : '—');
const mapLink = (p: Place) => (p.lat !== null && p.lng !== null ? `https://www.google.com/maps?q=${p.lat},${p.lng}` : null);
const STATUS_CLASS: Record<Person['status'], string> = { Present: 'att-present', 'Checked out': 'att-out', Absent: 'att-absent' };

export function AttendanceDot({ status, title }: { status: Person['status'] | string | null | undefined; title?: string }) {
  if (!status) return null;
  return <span className={`att-dot ${STATUS_CLASS[status as Person['status']] ?? 'att-absent'}`} title={title ?? status} aria-label={status} />;
}

function PlaceCell({ p }: { p: Place }) {
  const link = mapLink(p);
  return (
    <span>
      <b>{hm(p.at)}</b>
      {p.address && <span className="muted"> · {p.address}</span>}
      {link && (
        <>
          {' '}
          <a href={link} target="_blank" rel="noreferrer" title={`${p.lat}, ${p.lng}`}>
            📍map
          </a>
        </>
      )}
      {!p.address && !link && p.at && <span className="muted"> · no location</span>}
    </span>
  );
}

function Tabs() {
  const canCust = useCan('Customer', 'read');
  const canEng = useCan('Engineer', 'read');
  return (
    <nav className="tabs record-tabs" aria-label="Lystloc">
      <NavLink to="/live">Live Map</NavLink>
      <NavLink to="/lystloc" end>
        Attendance & site visits
      </NavLink>
      {canCust && <NavLink to="/lystloc/customers">Lystloc customers</NavLink>}
      {canEng && <NavLink to="/lystloc/staff">Staff link</NavLink>}
    </nav>
  );
}

// ---- Attendance -----------------------------------------------------------------------------

export function LystlocAttendance() {
  const [day, setDay] = useState(todayIST());
  const [board, setBoard] = useState<Board | null>(null);
  const [error, setError] = useState('');
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState<Set<string>>(new Set());
  const [filter, setFilter] = useState<'all' | Person['status']>('all');
  const [search, setSearch] = useState('');

  const load = useCallback(() => {
    api<Board>('GET', `/lystloc/attendance?date=${day}`)
      .then((b) => (setBoard(b), setError('')))
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load.'));
  }, [day]);
  useEffect(() => {
    load();
    if (day !== todayIST()) return;
    const t = setInterval(load, 60_000); // working time keeps running today
    return () => clearInterval(t);
  }, [load, day]);

  const refresh = async () => {
    setBusy(true);
    setMsg('');
    try {
      const r = await api<{ employees: number; checkinsAdded: number }>('POST', '/lystloc/attendance/refresh', { date: day });
      setMsg(`Read from Lystloc: ${r.employees} staff${r.checkinsAdded ? `, ${r.checkinsAdded} new site check-ins for visit check` : ''}.`);
      load();
    } catch (err) {
      setMsg(err instanceof ApiError ? err.message : 'Could not read Lystloc.');
    } finally {
      setBusy(false);
    }
  };
  const key = (p: Person) => `${p.engineerId ?? 'x'}-${p.empId}`;
  const toggle = (k: string) => setOpen((s) => (s.has(k) ? (s.delete(k), new Set(s)) : new Set(s).add(k)));
  const people = (board?.people ?? []).filter((p) => (filter === 'all' || p.status === filter) && (!search || `${p.engineerName} ${p.empId}`.toLowerCase().includes(search.toLowerCase())));

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Lystloc field attendance</h1>
          <p className="muted">
            <AttendanceDot status="Present" /> Present after day check-in · <AttendanceDot status="Checked out" /> Checked out · <AttendanceDot status="Absent" /> No check-in. Each site visit: check-in → working time → check-out, with place.
            {board?.lastSync ? ` Last read ${formatDateTime(board.lastSync)}.` : ''}
          </p>
        </div>
        <div className="head-actions">
          <input type="date" value={day} max={todayIST()} onChange={(e) => setDay(e.target.value)} aria-label="Day" />
          <button type="button" className="btn btn-secondary btn-small" disabled={busy || (board !== null && !board.configured)} onClick={() => void refresh()}>
            {busy ? 'Reading…' : 'Refresh from Lystloc'}
          </button>
        </div>
      </div>
      <Tabs />
      {error && <div className="alert alert-error">{error}</div>}
      {board && !board.configured && <div className="alert alert-warn">Lystloc API key is not set. Add LYSTLOC_API_KEY to the server .env and restart.</div>}
      {msg && <div className="alert alert-success">{msg}</div>}
      {board && (
        <>
          <div className="kpi-grid">
            {(
              [
                ['all', 'Total', board.people.length],
                ['Present', 'Present', board.counts.present],
                ['Checked out', 'Checked out', board.counts.checkedOut],
                ['Absent', 'Absent', board.counts.absent],
              ] as const
            ).map(([f, label, n]) => (
              <button key={f} type="button" className={`card kpi kpi-link att-card${filter === f ? ' active' : ''}`} onClick={() => setFilter(f)}>
                <span className="kpi-label">
                  {f !== 'all' && <AttendanceDot status={f} />} {label}
                </span>
                <span className="kpi-value">{n}</span>
              </button>
            ))}
            <div className="card kpi">
              <span className="kpi-label">Site visits</span>
              <span className="kpi-value">{board.counts.visits}</span>
              <span className="kpi-hint">{dur(board.counts.visitMin)} at sites</span>
            </div>
          </div>
          <div className="filters">
            <input type="search" placeholder="Search engineer or Lystloc ID" value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
          <div className="table-wrap card">
            <table className="table att-table">
              <thead>
                <tr>
                  <th>Engineer</th>
                  <th>Status</th>
                  <th>Day check-in</th>
                  <th>Day check-out</th>
                  <th>Worked</th>
                  <th>Site visits</th>
                  <th>Time at sites</th>
                </tr>
              </thead>
              <tbody>
                {people.map((p) => {
                  const k = key(p);
                  const isOpen = open.has(k);
                  const last = p.sessions.at(-1);
                  return (
                    <Fragment key={k}>
                      <tr className={p.visits.length || p.sessions.length || p.raw ? 'clickable' : ''} onClick={() => (p.visits.length || p.sessions.length || p.raw) && toggle(k)}>
                        <td>
                          {p.visits.length > 0 && <span className="caret">{isOpen ? '▾' : '▸'} </span>}
                          <strong>{p.engineerName}</strong>
                          <div className="small muted">
                            {p.empId || 'no Lystloc ID'}
                            {!p.engineerId && ' · not linked to an engineer'}
                          </div>
                        </td>
                        <td>
                          <span className={`att-pill ${STATUS_CLASS[p.status]}`}>
                            <AttendanceDot status={p.status} /> {p.status}
                          </span>
                          {p.missedCheckout && <div className="small tone-warn">No check-out</div>}
                          {p.lystlocStatus && <div className="small muted">Lystloc: {({ A: 'A (Absent)', P: 'P (Present)', HD: 'HD (Half day)' } as Record<string, string>)[p.lystlocStatus.toUpperCase()] ?? p.lystlocStatus}</div>}
                        </td>
                        <td>{p.sessions[0] ? <PlaceCell p={p.sessions[0].in} /> : '—'}</td>
                        <td>{last && !last.open ? <PlaceCell p={last.out} /> : p.status === 'Present' ? <span className="muted">working…</span> : '—'}</td>
                        <td>{p.workedMin ? dur(p.workedMin) : '—'}</td>
                        <td>{p.visits.length || '—'}</td>
                        <td>{p.visitMin ? dur(p.visitMin) : '—'}</td>
                      </tr>
                      {isOpen && (
                        <tr className="att-detail">
                          <td colSpan={7}>
                            {p.sessions.length > 1 && (
                              <p className="small muted">
                                Day sessions: {p.sessions.map((s) => `${hm(s.in.at)}–${s.open ? 'now' : hm(s.out.at)}`).join(', ')}
                              </p>
                            )}
                            {p.visits.length === 0 ? (
                              <p className="small muted">No site visits.</p>
                            ) : (
                              <ol className="visit-timeline">
                                {p.visits.map((v) => (
                                  <li key={v.externalId}>
                                    <div className="vt-head">
                                      <strong>{v.customerName || (v.customerId ? `Customer #${v.customerId}` : 'Site visit')}</strong>
                                      <span className={`att-pill ${v.open ? 'att-present' : 'att-done'}`}>{v.open ? `Working · ${dur(v.minutes)}` : dur(v.minutes)}</span>
                                      {v.match && (
                                        <span className="small">
                                          → <Link to={`/calls/${v.match.callId}`}>{v.match.callNo}</Link>
                                          {v.match.verification ? ` · ${v.match.verification}` : ''}
                                          {v.match.distanceM !== null ? ` · ${v.match.distanceM} m from site` : ''}
                                        </span>
                                      )}
                                    </div>
                                    <div className="small">
                                      Check-in <PlaceCell p={v.in} />
                                    </div>
                                    <div className="small">{v.out.at ? <>Check-out <PlaceCell p={v.out} /></> : <span className="tone-good">Still at site</span>}</div>
                                    {v.notes.length > 0 && <div className="small muted">{v.notes.map((n) => `${n.field ? `${n.field}: ` : ''}${n.value}`).join(' · ')}</div>}
                                  </li>
                                ))}
                              </ol>
                            )}
                            {p.raw !== undefined && p.raw !== null && (
                              <details className="small ly-raw">
                                <summary>What Lystloc sent (Admin)</summary>
                                <pre>{JSON.stringify(p.raw, null, 2)}</pre>
                              </details>
                            )}
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
                {!people.length && (
                  <tr>
                    <td colSpan={7} className="muted">
                      Nobody here.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}

// ---- Customers ------------------------------------------------------------------------------

type LyCustomer = {
  id: number;
  customerId: string;
  customerCode: string;
  customerName: string;
  address: string;
  latitude: number | null;
  longitude: number | null;
  addedOn: string;
  contactsCount: number;
  empName: string;
  siteId: number | null;
  siteName: string | null;
  siteCode: string | null;
};
type CustList = { items: LyCustomer[]; total: number; page: number; pages: number; lastSync: string | null; configured: boolean; canRefresh: boolean; canLink: boolean };
type Contact = { id: number; addedOn: string; name: string; phone: string; email: string; address: string; website: string; cardImage: string };

export function LystlocCustomers() {
  const [data, setData] = useState<CustList | null>(null);
  const [search, setSearch] = useState('');
  const [linked, setLinked] = useState('');
  const [page, setPage] = useState(1);
  const [msg, setMsg] = useState('');
  const [busy, setBusy] = useState(false);
  const [contactsOf, setContactsOf] = useState<LyCustomer | null>(null);
  const [linkOf, setLinkOf] = useState<LyCustomer | null>(null);
  const load = useCallback(() => {
    api<CustList>('GET', `/lystloc/customers?search=${encodeURIComponent(search)}&linked=${linked}&page=${page}`)
      .then(setData)
      .catch((err) => setMsg(err instanceof ApiError ? err.message : 'Could not load.'));
  }, [search, linked, page]);
  useEffect(() => {
    const t = setTimeout(load, 250);
    return () => clearTimeout(t);
  }, [load]);
  const refresh = async () => {
    setBusy(true);
    setMsg('');
    try {
      const r = await api<{ customers: number; added: number }>('POST', '/lystloc/customers/refresh', {});
      setMsg(`Read from Lystloc: ${r.customers} customers (${r.added} new).`);
      load();
    } catch (err) {
      setMsg(err instanceof ApiError ? err.message : 'Could not read Lystloc.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Lystloc customers</h1>
          <p className="muted">Customers your field staff added in Lystloc, with their location and contacts. Link one to a HelpDesk site to use its pin. {data?.lastSync ? `Last read ${formatDateTime(data.lastSync)}.` : ''}</p>
        </div>
        {data?.canRefresh && (
          <div className="head-actions">
            <button type="button" className="btn btn-secondary btn-small" disabled={busy || !data.configured} onClick={() => void refresh()}>
              {busy ? 'Reading…' : 'Refresh from Lystloc'}
            </button>
          </div>
        )}
      </div>
      <Tabs />
      {msg && <div className="alert alert-success">{msg}</div>}
      {data && !data.configured && <div className="alert alert-warn">Lystloc API key is not set. Add LYSTLOC_API_KEY to the server .env and restart.</div>}
      <div className="filters">
        <input type="search" placeholder="Search name, code, address, added by" value={search} onChange={(e) => (setSearch(e.target.value), setPage(1))} />
        <select value={linked} onChange={(e) => (setLinked(e.target.value), setPage(1))} aria-label="Linked">
          <option value="">All</option>
          <option value="yes">Linked to a site</option>
          <option value="no">Not linked</option>
        </select>
      </div>
      <div className="table-wrap card">
        <table className="table">
          <thead>
            <tr>
              <th>Customer</th>
              <th>Address</th>
              <th>Location</th>
              <th>Added by</th>
              <th>Contacts</th>
              <th>HelpDesk site</th>
            </tr>
          </thead>
          <tbody>
            {data?.items.map((c) => (
              <tr key={c.id}>
                <td>
                  <strong>{c.customerName}</strong>
                  <div className="small muted">
                    {c.customerCode || `#${c.customerId}`}
                    {c.addedOn ? ` · ${c.addedOn}` : ''}
                  </div>
                </td>
                <td className="small">{c.address || '—'}</td>
                <td className="small">
                  {c.latitude !== null && c.longitude !== null ? (
                    <a href={`https://www.google.com/maps?q=${c.latitude},${c.longitude}`} target="_blank" rel="noreferrer">
                      📍 map
                    </a>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="small">{c.empName || '—'}</td>
                <td>
                  <button type="button" className="link-btn" onClick={() => setContactsOf(c)}>
                    {c.contactsCount} contact{c.contactsCount === 1 ? '' : 's'}
                  </button>
                </td>
                <td className="small">
                  {c.siteId ? <Link to={`/sites?q=${encodeURIComponent(c.siteCode ?? '')}`}>{c.siteName}</Link> : <span className="muted">—</span>}
                  {data.canLink && (
                    <>
                      {' '}
                      <button type="button" className="link-btn" onClick={() => setLinkOf(c)}>
                        {c.siteId ? 'change' : 'link'}
                      </button>
                    </>
                  )}
                </td>
              </tr>
            ))}
            {data && !data.items.length && (
              <tr>
                <td colSpan={6} className="muted">
                  No Lystloc customers{data.total === 0 && !search ? ' yet — click Refresh from Lystloc.' : '.'}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
      {data && data.pages > 1 && (
        <div className="pager">
          <button type="button" className="btn btn-secondary btn-small" disabled={page <= 1} onClick={() => setPage(page - 1)}>
            ‹ Prev
          </button>
          <span className="small">
            Page {data.page} of {data.pages} · {data.total} customers
          </span>
          <button type="button" className="btn btn-secondary btn-small" disabled={page >= data.pages} onClick={() => setPage(page + 1)}>
            Next ›
          </button>
        </div>
      )}
      {contactsOf && <ContactsDialog c={contactsOf} onClose={() => (setContactsOf(null), load())} />}
      {linkOf && <SiteLinkDialog c={linkOf} onClose={() => setLinkOf(null)} onDone={() => (setLinkOf(null), load())} />}
    </>
  );
}

function ContactsDialog({ c, onClose }: { c: LyCustomer; onClose: () => void }) {
  const [data, setData] = useState<{ contacts: Contact[]; contactsSyncedAt: string | null } | null>(null);
  const [error, setError] = useState('');
  const load = (refresh: boolean) => {
    setError('');
    api<{ contacts: Contact[]; contactsSyncedAt: string | null }>('GET', `/lystloc/customers/${c.id}/contacts${refresh ? '?refresh=1' : ''}`)
      .then(setData)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load.'));
  };
  useEffect(() => load(false), []); // eslint-disable-line react-hooks/exhaustive-deps
  return (
    <div className="qa-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="qa-box card" role="dialog" aria-modal="true" aria-label="Contacts">
        <h2 className="section-title">Contacts · {c.customerName}</h2>
        {error && <p className="error">{error}</p>}
        {!data && !error && <p className="muted">Loading…</p>}
        {data && (
          <>
            {data.contacts.length === 0 && <p className="muted">No contacts in Lystloc.</p>}
            <ul className="ly-contacts">
              {data.contacts.map((x) => (
                <li key={x.id}>
                  <strong>{x.name || 'No name'}</strong>
                  {x.addedOn && <span className="small muted"> · {x.addedOn}</span>}
                  <div className="small">
                    {x.phone && <a href={`tel:${x.phone}`}>📞 {x.phone}</a>} {x.email && <a href={`mailto:${x.email}`}>✉ {x.email}</a>}
                  </div>
                  {x.address && <div className="small muted">{x.address}</div>}
                  {x.cardImage && (
                    <a className="small" href={x.cardImage} target="_blank" rel="noreferrer">
                      Business card
                    </a>
                  )}
                </li>
              ))}
            </ul>
            <p className="small muted">{data.contactsSyncedAt ? `Read from Lystloc ${formatDateTime(data.contactsSyncedAt)}` : ''}</p>
          </>
        )}
        <div className="actions">
          <button type="button" className="btn btn-secondary" onClick={() => load(true)}>
            Read again from Lystloc
          </button>
          <button type="button" className="btn" onClick={onClose}>
            Close
          </button>
        </div>
      </div>
    </div>
  );
}

type SiteHit = { id: number; siteCode: string; siteName: string; customerName: string; city: string };

function SiteLinkDialog({ c, onClose, onDone }: { c: LyCustomer; onClose: () => void; onDone: () => void }) {
  const [q, setQ] = useState(c.customerName);
  const [hits, setHits] = useState<SiteHit[]>([]);
  const [siteId, setSiteId] = useState<number | null>(c.siteId);
  const [usePin, setUsePin] = useState(false);
  const [error, setError] = useState('');
  useEffect(() => {
    if (q.trim().length < 2) return setHits([]);
    const t = setTimeout(() => {
      api<{ items: SiteHit[] }>('GET', `/sites?q=${encodeURIComponent(q.trim())}`)
        .then((r) => setHits(r.items))
        .catch(() => setHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q]);
  const save = async (id: number | null) => {
    setError('');
    try {
      const r = await api<{ pinCopied: boolean }>('PUT', `/lystloc/customers/${c.id}/site`, { siteId: id, usePin: id !== null && usePin });
      if (r.pinCopied) alertLater('Location copied to the site.');
      onDone();
    } catch (err) {
      setError(err instanceof ApiError ? (Object.values(err.fields)[0] ?? err.message) : 'Could not save.');
    }
  };
  const hasPin = c.latitude !== null && c.longitude !== null;
  return (
    <div className="qa-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="qa-box card" role="dialog" aria-modal="true" aria-label="Link to site">
        <h2 className="section-title">Link {c.customerName} to a site</h2>
        <div className="field">
          <label htmlFor="ly-site-q">Find site</label>
          <input id="ly-site-q" type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Site, customer, city" />
        </div>
        <div className="ly-site-hits">
          {hits.map((h) => (
            <label key={h.id} className="check">
              <input type="radio" name="ly-site" checked={siteId === h.id} onChange={() => setSiteId(h.id)} /> {h.siteName} · {h.customerName}
              {h.city ? `, ${h.city}` : ''} <span className="muted small">{h.siteCode}</span>
            </label>
          ))}
          {q.trim().length >= 2 && !hits.length && <p className="small muted">No sites found.</p>}
        </div>
        {hasPin && (
          <label className="check">
            <input type="checkbox" checked={usePin} onChange={(e) => setUsePin(e.target.checked)} /> Use Lystloc&apos;s location for the site (only if the site has none)
          </label>
        )}
        {error && <p className="error">{error}</p>}
        <div className="actions">
          <button type="button" className="btn" disabled={!siteId} onClick={() => void save(siteId)}>
            Save
          </button>
          {c.siteId && (
            <button type="button" className="btn btn-secondary" onClick={() => void save(null)}>
              Remove link
            </button>
          )}
          <button type="button" className="btn btn-secondary" onClick={onClose}>
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
// Message after the dialog closes (no browser alert: it blocks the page)
function alertLater(text: string) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

// ---- Staff link -----------------------------------------------------------------------------

type Staff = { empId: string; name: string; lastSeenAt: string | null; address: string; engineerId: number | null; engineerName: string | null; suggestedEngineerId: number | null; suggestedEngineerName: string | null };

export function LystlocStaff() {
  const canWrite = useCan('Engineer', 'write');
  const { user } = useAuth();
  const [data, setData] = useState<{ staff: Staff[]; engineers: { id: number; name: string; lystlocId: string }[] } | null>(null);
  const [msg, setMsg] = useState('');
  const [pick, setPick] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const load = () =>
    api<{ staff: Staff[]; engineers: { id: number; name: string; lystlocId: string }[] }>('GET', '/lystloc/staff')
      .then(setData)
      .catch((err) => setMsg(err instanceof ApiError ? err.message : 'Could not load.'));
  useEffect(() => void load(), []);
  const canRefresh = !!user?.perms['Live Location']?.read;
  const readLive = async () => {
    setBusy(true);
    setMsg('');
    try {
      const r = await api<{ employees: number; moved: number }>('POST', '/lystloc/live/refresh', {});
      setMsg(`Read ${r.employees} staff from Lystloc live tracking (${r.moved} new positions).`);
      void load();
    } catch (err) {
      setMsg(err instanceof ApiError ? err.message : 'Could not read Lystloc.');
    } finally {
      setBusy(false);
    }
  };
  const link = async (s: Staff, engineerId: number | null) => {
    setMsg('');
    try {
      await api('PUT', `/lystloc/staff/${encodeURIComponent(s.empId)}`, { engineerId });
      setMsg(engineerId ? `${s.name || s.empId} linked.` : `${s.name || s.empId} unlinked.`);
      void load();
    } catch (err) {
      setMsg(err instanceof ApiError ? err.message : 'Could not save.');
    }
  };
  return (
    <>
      <div className="page-head">
        <div>
          <h1>Lystloc staff ↔ engineers</h1>
          <p className="muted">Lystloc emp_id must match the engineer&apos;s Lystloc ID (or ERPNext Employee ID). Linking sets the engineer&apos;s Lystloc ID, so attendance, site visits and live position go to them.</p>
        </div>
        {canRefresh && (
          <div className="head-actions">
            <button type="button" className="btn btn-secondary btn-small" disabled={busy} onClick={() => void readLive()}>
              {busy ? 'Reading…' : 'Read staff from Lystloc'}
            </button>
          </div>
        )}
      </div>
      <Tabs />
      {msg && <div className="alert alert-success">{msg}</div>}
      <div className="table-wrap card">
        <table className="table">
          <thead>
            <tr>
              <th>Lystloc staff</th>
              <th>Last seen</th>
              <th>Engineer</th>
            </tr>
          </thead>
          <tbody>
            {data?.staff.map((s) => (
              <tr key={s.empId}>
                <td>
                  <strong>{s.name || '—'}</strong>
                  <div className="small muted">{s.empId}</div>
                </td>
                <td className="small">
                  {s.lastSeenAt ? formatDateTime(s.lastSeenAt) : '—'}
                  {s.address && <div className="muted">{s.address}</div>}
                </td>
                <td>
                  {s.engineerId ? (
                    <>
                      <span className="tone-good">✓ {s.engineerName}</span>{' '}
                      {canWrite && (
                        <button type="button" className="link-btn small" onClick={() => void link(s, null)}>
                          unlink
                        </button>
                      )}
                    </>
                  ) : canWrite ? (
                    <span className="inline">
                      <select value={pick[s.empId] ?? (s.suggestedEngineerId ? String(s.suggestedEngineerId) : '')} onChange={(e) => setPick({ ...pick, [s.empId]: e.target.value })} aria-label={`Engineer for ${s.empId}`}>
                        <option value="">Choose engineer…</option>
                        {data.engineers.map((e) => (
                          <option key={e.id} value={e.id}>
                            {e.name}
                            {e.lystlocId ? ` (has ${e.lystlocId})` : ''}
                          </option>
                        ))}
                      </select>{' '}
                      <button
                        type="button"
                        className="btn btn-small"
                        disabled={!(pick[s.empId] ?? s.suggestedEngineerId)}
                        onClick={() => void link(s, Number(pick[s.empId] ?? s.suggestedEngineerId))}
                      >
                        Link
                      </button>
                      {s.suggestedEngineerName && !pick[s.empId] && <span className="small muted"> suggested by name</span>}
                    </span>
                  ) : (
                    <span className="muted">not linked</span>
                  )}
                </td>
              </tr>
            ))}
            {data && !data.staff.length && (
              <tr>
                <td colSpan={3} className="muted">
                  No Lystloc staff seen yet — click Read staff from Lystloc.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>
    </>
  );
}
