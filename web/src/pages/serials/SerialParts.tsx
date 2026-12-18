/** Serial Number & Warranty Verification: shared pieces (detail view, status chip, work order check box). */
import { useState, type ReactNode } from 'react';
import { Link } from 'react-router';
import { api, ApiError } from '../../api';
import { useField } from '../../App';

export type Evidence = { doctype: string; name: string; date: string | null; customer: string | null; isReturn?: boolean; status?: string; via: string; salesOrder?: string | null; link: string | null };
export type Serial = {
  serialNo: string;
  existsInErpnext: boolean;
  itemCode: string;
  itemName: string;
  description: string;
  itemGroup: string;
  brand: string;
  erpStatus: string;
  warehouse: string;
  company: string;
  erpCustomer: string | null;
  customerId: number | null;
  ownership: string;
  salesOrder: string | null;
  salesOrderDate: string | null;
  salesOrderStatus: string | null;
  salesOrderQty: number | null;
  salesperson: string | null;
  deliveryNote: string | null;
  deliveryDate: string | null;
  salesInvoice: string | null;
  invoiceDate: string | null;
  warrantyPeriodDays: number | null;
  warrantyStart: string | null;
  warrantyExpiry: string | null;
  warrantySource: string;
  warrantyStatus: string;
  remainingDays: number | null;
  amcExpiry: string | null;
  traceStatus: string;
  issues: string[];
  evidence: Evidence[];
  links: { serialNo: string | null; salesOrder: string | null; deliveryNote: string | null; salesInvoice: string | null };
  syncedAt: string;
};
export type SerialDetailData = {
  serial: Serial;
  customer: { id: number; name: string; code: string; group: string; address: string } | null;
  amc: { status: string; contract: { id: number; no: string; endDate: string; scope: string } | null };
  history: {
    workOrders: { id: number; no: string; subject: string; status: string; coverage: string; createdAt: string; customer: string }[];
    visits: { id: number; no: string; date: string | null; status: string }[];
    reports: { id: number; no: string; status: string; submittedAt: string | null; equipmentStatus: string }[];
    warrantyComplaints: number;
  };
  assets: { id: number; code: string; customerId: number; siteName: string; warrantyEnd: string | null }[];
  stale: boolean;
  error: string;
};

const fmt = (d: string | null | undefined) => (d ? new Date(`${d.slice(0, 10)}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—');
export const fmtDate = fmt;
const STATUS_CLS: Record<string, string> = {
  'Under Warranty': 'ws-ok',
  'Warranty Expired': 'ws-bad',
  'Warranty Not Started': 'ws-info',
  'Warranty Information Missing': 'ws-warn',
  'Warranty Not Applicable': 'ws-muted',
};
export function WarrantyChip({ status, days }: { status: string; days?: number | null }) {
  return (
    <span className={`ws-chip ${STATUS_CLS[status] ?? 'ws-muted'}`}>
      {status === 'Under Warranty' ? '✓ ' : status === 'Warranty Expired' ? '✕ ' : status === 'Warranty Information Missing' ? '! ' : ''}
      {status}
      {status === 'Under Warranty' && days != null && <> · {days} day{days === 1 ? '' : 's'} left</>}
    </span>
  );
}

function Ext({ href, children }: { href: string | null; children: ReactNode }) {
  return href ? (
    <a href={href} target="_blank" rel="noreferrer" title="Open in ERPNext">
      {children} ↗
    </a>
  ) : (
    <>{children}</>
  );
}
const row = (k: string, v: ReactNode) => (v === null || v === undefined || v === '' ? null : (
  <>
    <dt>{k}</dt>
    <dd>{v}</dd>
  </>
));

export function SerialDetailView({ d, onRefresh, refreshing }: { d: SerialDetailData; onRefresh?: () => void; refreshing?: boolean }) {
  const s = d.serial;
  const seeSales = useField('Serial Number', 'salesDetails');
  return (
    <div className="sn-detail">
      <div className="sn-head card">
        <div>
          <div className="muted small">Serial number</div>
          <h2 className="sn-no mono">{s.serialNo}</h2>
          <div>
            <strong>{s.itemName || s.itemCode}</strong> <span className="muted small mono">{s.itemCode}</span>
          </div>
        </div>
        <div className="sn-head-r">
          <WarrantyChip status={s.warrantyStatus} days={s.remainingDays} />
          <span className={`ws-chip ${s.traceStatus === 'Verified' ? 'ws-ok' : 'ws-warn'}`}>{s.traceStatus === 'Verified' ? 'Sale traced' : s.traceStatus}</span>
          {onRefresh && (
            <button type="button" className="btn btn-small btn-secondary" disabled={refreshing} onClick={onRefresh}>
              {refreshing ? 'Refreshing…' : 'Refresh from ERPNext'}
            </button>
          )}
          <span className="muted small">Checked {new Date(s.syncedAt).toLocaleString('en-IN', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' })}</span>
        </div>
      </div>
      {d.stale && <div className="alert alert-warn">ERPNext could not be reached, so this is the last saved copy. {d.error}</div>}
      {s.issues.length > 0 && (
        <div className="alert alert-warn">
          <ul>
            {s.issues.map((i) => (
              <li key={i}>{i}</li>
            ))}
          </ul>
        </div>
      )}
      <div className="sn-grid">
        <section className="card">
          <h3 className="sub-title">A. Product</h3>
          <dl className="kv">
            {row('Serial number', <Ext href={s.links.serialNo}>{s.serialNo}</Ext>)}
            {row('Item code', s.itemCode)}
            {row('Item name', s.itemName)}
            {row('Description', s.description && s.description !== s.itemName ? s.description.replace(/<[^>]+>/g, ' ') : '')}
            {row('Brand', s.brand)}
            {row('Item group', s.itemGroup)}
            {row('ERPNext status', s.erpStatus)}
            {row('Warehouse', s.warehouse)}
            {!s.existsInErpnext && row('Note', 'No ERPNext Serial No record: found on the delivery row only.')}
          </dl>
        </section>
        <section className="card">
          <h3 className="sub-title">B. Customer</h3>
          <dl className="kv">
            {row('Customer', d.customer ? <Link to={`/customers/${d.customer.id}`}>{d.customer.name}</Link> : s.erpCustomer ? `${s.erpCustomer} (not in HelpDesk Pro)` : 'Not delivered to a customer')}
            {row('Customer code', d.customer?.code ?? s.erpCustomer)}
            {row('Customer group', d.customer?.group)}
            {row('Address', d.customer?.address)}
            {row('Ownership', s.ownership)}
          </dl>
        </section>
        <section className="card">
          <h3 className="sub-title">C. Sales</h3>
          <dl className="kv">
            {seeSales ? (
              <>
                {row('Sales Order', s.salesOrder ? <Ext href={s.links.salesOrder}>{s.salesOrder}</Ext> : <span className="text-warn">Original Sales Order Not Found</span>)}
                {row('Order date', s.salesOrder ? fmt(s.salesOrderDate) : '')}
                {row('Order status', s.salesOrderStatus)}
                {row('Ordered qty', s.salesOrderQty)}
                {row('Salesperson', s.salesperson)}
              </>
            ) : (
              row('Sales Order', <span className="muted">Restricted for your role</span>)
            )}
            {row('Delivery Note', s.deliveryNote ? <Ext href={s.links.deliveryNote}>{s.deliveryNote}</Ext> : 'Not found')}
            {row('Delivery date', fmt(s.deliveryDate))}
            {seeSales && row('Sales Invoice', s.salesInvoice ? <Ext href={s.links.salesInvoice}>{s.salesInvoice}</Ext> : 'Not in ERPNext')}
            {seeSales && s.salesInvoice && row('Invoice date', fmt(s.invoiceDate))}
          </dl>
        </section>
        <section className="card">
          <h3 className="sub-title">D. Warranty</h3>
          <dl className="kv">
            {row('Status', <WarrantyChip status={s.warrantyStatus} days={s.remainingDays} />)}
            {row('Start', fmt(s.warrantyStart))}
            {row('Expiry', fmt(s.warrantyExpiry))}
            {row('Period', s.warrantyPeriodDays != null ? `${s.warrantyPeriodDays} days` : 'Not set on the item')}
            {row('Remaining', s.remainingDays != null ? (s.remainingDays >= 0 ? `${s.remainingDays} days` : `Expired ${-s.remainingDays} days ago`) : '')}
            {row('Source', s.warrantySource || 'Not enough data in ERPNext')}
            {row('AMC', d.amc.contract ? <Link to={`/customers/${d.customer?.id}/amc/${d.amc.contract.id}`}>{`${d.amc.contract.no} till ${fmt(d.amc.contract.endDate)} (${d.amc.contract.scope})`}</Link> : d.amc.status)}
            {s.amcExpiry && row('ERPNext AMC expiry', fmt(s.amcExpiry))}
          </dl>
        </section>
      </div>
      <section className="card">
        <h3 className="sub-title">E. Service history in HelpDesk Pro</h3>
        {d.history.workOrders.length === 0 && d.history.reports.length === 0 ? (
          <p className="muted">No work orders or service reports for this serial number yet.</p>
        ) : (
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Work order</th>
                  <th>Subject</th>
                  <th>Coverage</th>
                  <th>Status</th>
                  <th>Logged</th>
                </tr>
              </thead>
              <tbody>
                {d.history.workOrders.map((w) => (
                  <tr key={w.id}>
                    <td>
                      <Link to={`/tickets/${w.id}`} className="mono">
                        {w.no}
                      </Link>
                    </td>
                    <td>{w.subject}</td>
                    <td>{w.coverage}</td>
                    <td>{w.status}</td>
                    <td className="small">{fmt(w.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
        {d.history.visits.length > 0 && (
          <p className="small">
            Visits:{' '}
            {d.history.visits.map((v, i) => (
              <span key={v.id}>
                {i > 0 && ', '}
                <Link to={`/calls/${v.id}`}>{v.no}</Link> ({v.status})
              </span>
            ))}
          </p>
        )}
        {d.history.reports.length > 0 && (
          <p className="small">
            Service reports:{' '}
            {d.history.reports.map((r, i) => (
              <span key={r.id}>
                {i > 0 && ', '}
                <Link to={`/service-reports/${r.id}`}>{r.no}</Link> ({r.status}
                {r.equipmentStatus ? `, ${r.equipmentStatus}` : ''})
              </span>
            ))}
          </p>
        )}
        {d.history.warrantyComplaints > 0 && <p className="small">Warranty complaints logged: {d.history.warrantyComplaints}</p>}
        {d.assets.length > 0 && (
          <p className="small">
            HelpDesk Pro asset:{' '}
            {d.assets.map((a) => (
              <Link key={a.id} to={`/customers/${a.customerId}/assets/${a.id}/edit`}>
                {a.code} ({a.siteName})
              </Link>
            ))}
          </p>
        )}
      </section>
      <section className="card">
        <h3 className="sub-title">F. ERPNext references (proof)</h3>
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Document</th>
                <th>Date</th>
                <th>Customer</th>
                <th>Status</th>
                <th>How it is linked</th>
              </tr>
            </thead>
            <tbody>
              {s.evidence.map((e) => (
                <tr key={`${e.doctype}-${e.name}`}>
                  <td>
                    {e.doctype}{' '}
                    <Ext href={e.link}>
                      <span className="mono">{e.name}</span>
                    </Ext>
                    {e.isReturn && <span className="ws-chip ws-warn">Return</span>}
                  </td>
                  <td className="small">{fmt(e.date)}</td>
                  <td className="small">{e.customer ?? '—'}</td>
                  <td className="small">{e.status ?? ''}</td>
                  <td className="small muted">{e.via}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

// ---- Work order form: check a serial number --------------------------------------------------------

export type SerialCheck = {
  found: boolean;
  serialNo: string;
  ownership: 'Matches' | 'Other customer' | 'Unknown';
  message: string;
  serial: Serial | null;
  warrantyStatus: string | null;
  suggestion: 'Warranty' | 'AMC' | 'Chargeable' | 'Verification Required';
  reason: string;
  error: string;
};

export function SerialCheckBox({ value, onChange, customerId, siteId, categoryId, onResult, error }: { value: string; onChange: (v: string) => void; customerId: number | null; siteId: string; categoryId: string; onResult: (r: SerialCheck | null) => void; error?: ReactNode }) {
  const [res, setRes] = useState<SerialCheck | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState('');
  const check = async () => {
    if (!value.trim() || !customerId) return;
    setBusy(true);
    setMsg('');
    try {
      const q = new URLSearchParams({ serial: value.trim(), customerId: String(customerId), siteId, categoryId });
      const r = await api<SerialCheck>('GET', `/serials/check?${q}`);
      setRes(r);
      onResult(r);
    } catch (e) {
      setRes(null);
      onResult(null);
      setMsg(e instanceof ApiError ? (Object.values(e.fields)[0] ?? e.message) : 'Could not check.');
    } finally {
      setBusy(false);
    }
  };
  const s = res?.serial;
  return (
    <div className="field sn-check">
      <label htmlFor="serialNo">Serial number (from ERPNext)</label>
      <div className="sn-check-row">
        <input
          id="serialNo"
          type="text"
          maxLength={140}
          value={value}
          placeholder="e.g. DS-2CD1123G0E-I/FG2023…"
          onChange={(e) => {
            onChange(e.target.value);
            setRes(null);
            onResult(null);
          }}
          onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void check())}
        />
        <button type="button" className="btn btn-small btn-secondary" disabled={busy || !value.trim() || !customerId} onClick={() => void check()}>
          {busy ? 'Checking…' : 'Verify'}
        </button>
      </div>
      {!customerId && <p className="hint">Choose the customer first.</p>}
      {error}
      {msg && <p className="field-error">{msg}</p>}
      {res && (
        <div className={`sn-result ${res.ownership === 'Matches' ? '' : 'warn'}`}>
          {res.found && s ? (
            <>
              <div>
                <strong>{s.itemName || s.itemCode}</strong> <span className="mono small">{s.serialNo}</span> <WarrantyChip status={s.warrantyStatus} days={s.remainingDays} />
              </div>
              <div className="small">
                {res.message}
                {s.deliveryNote && (
                  <>
                    {' '}
                    Delivered {fmt(s.deliveryDate)} on {s.deliveryNote}
                    {s.salesOrder ? ` (Sales Order ${s.salesOrder})` : ''}.
                  </>
                )}
                {s.warrantyExpiry && <> Warranty till {fmt(s.warrantyExpiry)}.</>}
              </div>
              <div className="small">
                Suggested coverage: <b>{res.suggestion === 'Verification Required' ? 'Coverage Verification Required' : res.suggestion}</b> — {res.reason}{' '}
                <Link to={`/serials/${encodeURIComponent(s.serialNo)}`} target="_blank">
                  Full history ↗
                </Link>
              </div>
            </>
          ) : (
            <div className="small">{res.message}</div>
          )}
        </div>
      )}
    </div>
  );
}
