/**
 * Serial Number & Warranty Verification.
 *  /serials            search a serial number, or pick a customer for the Customer-wise Serial Number Register
 *  /serials/:serial    one serial number: product, customer, sales trace, warranty, service history, ERPNext proof
 */
import { useCallback, useEffect, useState } from 'react';
import { flushSync } from 'react-dom';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router';
import { api, ApiError } from '../../api';
import { useCan, useField } from '../../App';
import { fmtDate, SerialDetailView, WarrantyChip, type SerialDetailData } from './SerialParts';

type Row = {
  serialNo: string;
  itemCode: string;
  itemName: string;
  customerId: number | null;
  customerName: string | null;
  ownership: string;
  ownershipWarning: string;
  salesOrder: string | null;
  deliveryNote: string | null;
  deliveryDate: string | null;
  warrantyStart: string | null;
  warrantyExpiry: string | null;
  warrantyStatus: string;
  remainingDays: number | null;
  traceStatus: string;
  amcStatus: string;
};
type List = { items: Row[]; total: number; page: number; pages: number; sync: { syncedAt: string | null; serials: number; error: string } | null };
type Cust = { id: number; customerName: string; erpnextId: string };
const STATUSES = ['Under Warranty', 'Warranty Expired', 'Warranty Not Started', 'Warranty Information Missing', 'Warranty Not Applicable'];
const msg = (e: unknown, f: string) => (e instanceof ApiError ? (Object.values(e.fields)[0] ?? e.message) : f);

export function SerialSearch() {
  const navigate = useNavigate();
  const [sp, setSp] = useSearchParams();
  const canSync = useCan('Serial Number', 'sync');
  const canExport = useCan('Serial Number', 'export');
  const canPrint = useCan('Serial Number', 'print');
  const seeSales = useField('Serial Number', 'salesDetails');
  const [serial, setSerial] = useState('');
  const [custQ, setCustQ] = useState('');
  const [custHits, setCustHits] = useState<Cust[]>([]);
  const [customer, setCustomer] = useState<{ id: number; name: string } | null>(null);
  const [data, setData] = useState<List | null>(null);
  const [error, setError] = useState('');
  const [ok, setOk] = useState('');
  const [busy, setBusy] = useState(false);
  const [printing, setPrinting] = useState<Row[] | null>(null);
  const customerId = sp.get('customerId') ?? '';
  const filterKeys = ['q', 'item', 'salesOrder', 'status', 'deliveredFrom', 'deliveredTo', 'expiryFrom', 'expiryTo'] as const;
  const query = useCallback(
    (extra: Record<string, string> = {}) => {
      const q = new URLSearchParams();
      if (customerId) q.set('customerId', customerId);
      for (const k of filterKeys) if (sp.get(k)) q.set(k, sp.get(k)!);
      q.set('page', sp.get('page') ?? '1');
      for (const [k, v] of Object.entries(extra)) q.set(k, v);
      return q;
    },
    [sp, customerId], // eslint-disable-line react-hooks/exhaustive-deps
  );
  const param = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    if (k !== 'page') n.delete('page');
    setSp(n, { replace: true });
  };
  const load = useCallback(async () => {
    if (!customerId && !filterKeys.some((k) => sp.get(k))) return setData(null);
    try {
      setData(await api<List>('GET', `/serials?${query()}`));
    } catch (e) {
      setError(msg(e, 'Could not load the register.'));
    }
  }, [query, customerId, sp]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (!customerId) return setCustomer(null);
    api<{ customer: { id: number; customerName: string } }>('GET', `/customers/${customerId}`)
      .then((c) => setCustomer({ id: c.customer.id, name: c.customer.customerName }))
      .catch(() => setCustomer(null));
  }, [customerId]);
  useEffect(() => {
    if (custQ.trim().length < 2) return setCustHits([]);
    const t = setTimeout(() => {
      api<{ items: Cust[] } | Cust[]>('GET', `/customers?q=${encodeURIComponent(custQ.trim())}`)
        .then((r) => setCustHits((Array.isArray(r) ? r : r.items).slice(0, 8)))
        .catch(() => setCustHits([]));
    }, 250);
    return () => clearTimeout(t);
  }, [custQ]);

  const fetchFromErp = async () => {
    if (!customerId) return;
    setBusy(true);
    setError('');
    setOk('');
    try {
      const r = await api<{ serials: number }>('POST', `/serials/customers/${customerId}/sync`, {});
      setOk(`Fetched from ERPNext: ${r.serials} serial number${r.serials === 1 ? '' : 's'} on this customer's Delivery Notes.`);
      await load();
    } catch (e) {
      setError(msg(e, 'ERPNext could not be read.'));
    } finally {
      setBusy(false);
    }
  };
  const print = async () => {
    const r = await api<List>('GET', `/serials?${query({ page: '1', print: '1' })}&pageSize=500`);
    flushSync(() => setPrinting(r.items));
    window.print();
    setPrinting(null);
  };

  return (
    <div className="page sn-page">
      <div className="page-head">
        <div>
          <h1>Serial Number &amp; Warranty Verification</h1>
          <p className="muted">From ERPNext Delivery Notes: which product, which customer, which Sales Order, delivered when, and whether the warranty is still running.</p>
        </div>
      </div>
      <form
        className="card sn-search"
        onSubmit={(e) => {
          e.preventDefault();
          if (serial.trim()) navigate(`/serials/${encodeURIComponent(serial.trim())}`);
        }}
      >
        <label htmlFor="sn">Enter Serial Number</label>
        <div className="sn-search-row">
          <input id="sn" autoFocus value={serial} onChange={(e) => setSerial(e.target.value)} placeholder="e.g. SN-2026-000123" maxLength={140} />
          <button className="btn" disabled={!serial.trim()}>
            Search
          </button>
        </div>
      </form>

      <section className="card">
        <h2 className="section-title">Customer-wise Serial Number Register</h2>
        <div className="sn-filters">
          <div className="sn-cust">
            <label className="small">Customer</label>
            {customer ? (
              <div className="sn-cust-picked">
                <Link to={`/customers/${customer.id}`}>{customer.name}</Link>
                <button type="button" className="link-btn small" onClick={() => param('customerId', '')}>
                  change
                </button>
              </div>
            ) : (
              <>
                <input value={custQ} onChange={(e) => setCustQ(e.target.value)} placeholder="Search customer…" />
                {custHits.length > 0 && (
                  <ul className="sn-hits">
                    {custHits.map((c) => (
                      <li key={c.id}>
                        <button
                          type="button"
                          onClick={() => {
                            setCustQ('');
                            setCustHits([]);
                            param('customerId', String(c.id));
                          }}
                        >
                          {c.customerName} <span className="muted small">{c.erpnextId}</span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </>
            )}
          </div>
          <label className="small">
            Serial / item / customer
            <input defaultValue={sp.get('q') ?? ''} onKeyDown={(e) => e.key === 'Enter' && param('q', (e.target as HTMLInputElement).value.trim())} onBlur={(e) => param('q', e.target.value.trim())} />
          </label>
          <label className="small">
            Item
            <input defaultValue={sp.get('item') ?? ''} onBlur={(e) => param('item', e.target.value.trim())} onKeyDown={(e) => e.key === 'Enter' && param('item', (e.target as HTMLInputElement).value.trim())} />
          </label>
          {seeSales && (
            <label className="small">
              Sales Order
              <input defaultValue={sp.get('salesOrder') ?? ''} onBlur={(e) => param('salesOrder', e.target.value.trim())} onKeyDown={(e) => e.key === 'Enter' && param('salesOrder', (e.target as HTMLInputElement).value.trim())} />
            </label>
          )}
          <label className="small">
            Warranty
            <select value={sp.get('status') ?? ''} onChange={(e) => param('status', e.target.value)}>
              <option value="">Any</option>
              {STATUSES.map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
          </label>
          <label className="small">
            Delivered from
            <input type="date" value={sp.get('deliveredFrom') ?? ''} onChange={(e) => param('deliveredFrom', e.target.value)} />
          </label>
          <label className="small">
            to
            <input type="date" value={sp.get('deliveredTo') ?? ''} onChange={(e) => param('deliveredTo', e.target.value)} />
          </label>
          <label className="small">
            Warranty ends from
            <input type="date" value={sp.get('expiryFrom') ?? ''} onChange={(e) => param('expiryFrom', e.target.value)} />
          </label>
          <label className="small">
            to
            <input type="date" value={sp.get('expiryTo') ?? ''} onChange={(e) => param('expiryTo', e.target.value)} />
          </label>
          <button type="button" className="btn btn-small btn-secondary" onClick={() => setSp(customerId ? { customerId } : {}, { replace: true })}>
            Clear
          </button>
        </div>
        <div className="sn-bar">
          <div className="small muted">
            {customerId && data?.sync?.syncedAt ? `Last fetched from ERPNext ${new Date(data.sync.syncedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}.` : customerId ? 'Not fetched from ERPNext yet.' : 'Choose a customer, or search with a filter.'}
            {data?.sync?.error && <span className="text-bad"> Last fetch failed: {data.sync.error}</span>}
          </div>
          <div className="row-gap">
            {customerId && canSync && (
              <button type="button" className="btn btn-small" disabled={busy} onClick={() => void fetchFromErp()}>
                {busy ? 'Fetching from ERPNext…' : 'Fetch / refresh from ERPNext'}
              </button>
            )}
            {data && data.total > 0 && canExport && (
              <>
                <a className="btn btn-small btn-secondary" href={`/api/serials/export.xlsx?${query()}`} download>
                  Excel
                </a>
                <a className="btn btn-small btn-secondary" href={`/api/serials/export.csv?${query()}`} download>
                  CSV
                </a>
              </>
            )}
            {data && data.total > 0 && canPrint && (
              <button type="button" className="btn btn-small btn-secondary" onClick={() => void print()}>
                Print
              </button>
            )}
          </div>
        </div>
        {error && <div className="alert alert-error">{error}</div>}
        {ok && <div className="alert alert-success">{ok}</div>}
        {data && (
          <>
            <div className="table-wrap">
              <table className="sn-table">
                <thead>
                  <tr>
                    <th>Serial Number</th>
                    <th>Item</th>
                    <th>Customer</th>
                    {seeSales && <th>Sales Order</th>}
                    <th>Delivery</th>
                    <th>Warranty Start</th>
                    <th>Warranty Expiry</th>
                    <th>Warranty Status</th>
                    <th>AMC</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {data.items.map((r) => (
                    <tr key={r.serialNo}>
                      <td className="mono">{r.serialNo}</td>
                      <td>
                        {r.itemName}
                        <div className="small muted mono">{r.itemCode}</div>
                      </td>
                      <td>
                        {r.customerName ?? '—'}
                        {r.ownershipWarning && <div className="ws-chip ws-warn">{r.ownershipWarning}</div>}
                      </td>
                      {seeSales && <td className="small">{r.salesOrder ?? <span className="text-warn">Not found</span>}</td>}
                      <td className="small">
                        {fmtDate(r.deliveryDate)}
                        <div className="muted">{r.deliveryNote}</div>
                      </td>
                      <td className="small">{fmtDate(r.warrantyStart)}</td>
                      <td className="small">{fmtDate(r.warrantyExpiry)}</td>
                      <td>
                        <WarrantyChip status={r.warrantyStatus} days={r.remainingDays} />
                      </td>
                      <td className="small sn-amc" title={r.amcStatus}>
                        {r.amcStatus.replace(/ \(till (\d{4}-\d{2}-\d{2})\)/, ' till $1').replace(' · customer', '')}
                      </td>
                      <td>
                        <Link to={`/serials/${encodeURIComponent(r.serialNo)}`} className="btn btn-small btn-secondary">
                          View
                        </Link>
                      </td>
                    </tr>
                  ))}
                  {data.items.length === 0 && (
                    <tr>
                      <td colSpan={10} className="empty">
                        {customerId && !data.sync?.syncedAt ? 'Nothing fetched yet: use "Fetch / refresh from ERPNext".' : 'No serial numbers match.'}
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {data.pages > 1 && (
              <div className="pager">
                <button type="button" className="btn btn-small btn-secondary" disabled={data.page <= 1} onClick={() => param('page', String(data.page - 1))}>
                  ← Prev
                </button>
                <span className="small">
                  Page {data.page} of {data.pages} · {data.total} serial numbers
                </span>
                <button type="button" className="btn btn-small btn-secondary" disabled={data.page >= data.pages} onClick={() => param('page', String(data.page + 1))}>
                  Next →
                </button>
              </div>
            )}
          </>
        )}
      </section>
      {printing && (
        <div className="print-sheet">
          <h1>Customer-wise Serial Number Register{customer ? ` — ${customer.name}` : ''}</h1>
          <p>Warranty status as of {new Date().toLocaleDateString('en-IN')}</p>
          <table>
            <thead>
              <tr>
                <th>Customer</th>
                <th>Item</th>
                <th>Serial</th>
                {seeSales && <th>Sales Order</th>}
                <th>Delivery</th>
                <th>Warranty</th>
                <th>Status</th>
                <th>AMC</th>
              </tr>
            </thead>
            <tbody>
              {printing.map((r) => (
                <tr key={r.serialNo}>
                  <td>{r.customerName}</td>
                  <td>
                    {r.itemCode} {r.itemName}
                  </td>
                  <td>{r.serialNo}</td>
                  {seeSales && <td>{r.salesOrder ?? 'Not found'}</td>}
                  <td>
                    {r.deliveryNote} {fmtDate(r.deliveryDate)}
                  </td>
                  <td>
                    {fmtDate(r.warrantyStart)} – {fmtDate(r.warrantyExpiry)}
                  </td>
                  <td>{r.warrantyStatus}</td>
                  <td>{r.amcStatus}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

export function SerialPage() {
  const { serial } = useParams();
  const canSync = useCan('Serial Number', 'sync');
  const [d, setD] = useState<SerialDetailData | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const load = useCallback(
    async (refresh = false) => {
      setBusy(true);
      setError('');
      try {
        setD(await api<SerialDetailData>('GET', `/serials/lookup?serial=${encodeURIComponent(serial ?? '')}${refresh ? '&refresh=1' : ''}`));
      } catch (e) {
        setD(null);
        setError(msg(e, 'Could not check this serial number.'));
      } finally {
        setBusy(false);
      }
    },
    [serial],
  );
  useEffect(() => {
    void load();
  }, [load]);
  return (
    <div className="page sn-page">
      <p className="muted">
        <Link to="/serials" className="link">
          ← Serial Number &amp; Warranty Verification
        </Link>
      </p>
      {busy && !d && <div className="muted">Checking ERPNext…</div>}
      {error && (
        <div className="card">
          <div className="alert alert-error">{error}</div>
          <p className="small muted">Check the spelling. Serial numbers are matched exactly (SN1 is not SN10). Only submitted Delivery Notes / Sales Invoices count.</p>
        </div>
      )}
      {d && <SerialDetailView d={d} onRefresh={canSync ? () => void load(true) : undefined} refreshing={busy} />}
    </div>
  );
}
