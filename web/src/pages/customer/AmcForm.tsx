/** 1.5 AMC contract: new / view-and-edit, inside its customer. */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useNavigate, useParams } from 'react-router';
import { api, ApiError, formatDate, formatMoney, getMeta, type AmcDetail, type Meta, type SlaPolicyRow } from '../../api';
import { Attachments } from '../../components/Attachments';
import { useGoWithFlash } from '../../App';
import { AmcStatusBadge } from './CustomerAmc';
import { useCustomer } from './CustomerLayout';
import { useValidDefault, withSaved } from '../../options';
import { RecordShell } from '../../components/RecordShell';

type Form = {
  contractType: string;
  startDate: string;
  endDate: string;
  contractValue: string;
  categories: string[];
  siteIds: number[];
  pmVisitsPerYear: string;
  partsCovered: boolean;
  erpnextSo: string;
  renewalAlertDays: string;
  notes: string;
  slaPolicyId: string;
};

const EMPTY: Form = {
  contractType: 'Comprehensive', startDate: '', endDate: '', contractValue: '', categories: [], siteIds: [],
  pmVisitsPerYear: '4', partsCovered: false, erpnextSo: '', renewalAlertDays: '30', notes: '', slaPolicyId: '',
};

/** One year minus a day: 2026-04-01 -> 2027-03-31 */
const oneYearFrom = (start: string) => {
  const d = new Date(`${start}T00:00:00Z`);
  d.setUTCFullYear(d.getUTCFullYear() + 1);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
};

function AmcFormInner() {
  const { amcId } = useParams();
  const editing = !!amcId;
  const { data, reload } = useCustomer();
  const { customer, sites } = data;
  const listUrl = `/customers/${customer.id}/amc`;
  const go = useGoWithFlash();
  const navigate = useNavigate();

  const [meta, setMeta] = useState<Meta | null>(null);
  const [policies, setPolicies] = useState<SlaPolicyRow[]>([]);
  const [contract, setContract] = useState<AmcDetail | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    if (!editing) return;
    api<AmcDetail>('GET', `/customers/${customer.id}/amc/${amcId}`)
      .then((c) => {
        setContract(c);
        setForm({
          contractType: c.contractType, startDate: c.startDate, endDate: c.endDate, contractValue: String(c.contractValue),
          categories: c.categories, siteIds: c.siteIds, pmVisitsPerYear: String(c.pmVisitsPerYear), partsCovered: c.partsCovered,
          erpnextSo: c.erpnextSo, renewalAlertDays: String(c.renewalAlertDays), notes: c.notes,
          slaPolicyId: c.slaPolicyId ? String(c.slaPolicyId) : '',
        });
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the contract.'));
  }, [editing, customer.id, amcId]);

  useEffect(() => {
    getMeta().then(setMeta).catch(() => undefined);
    api<SlaPolicyRow[]>('GET', '/sla-policies').then(setPolicies).catch(() => undefined);
    load();
  }, [load]);

  const set = <K extends keyof Form>(key: K, value: Form[K]) => setForm((f) => ({ ...f, [key]: value }));
  const setType = useCallback((v: string) => setForm((f) => ({ ...f, contractType: v })), []);
  useValidDefault(editing, form.contractType, meta?.amcContractTypes, setType);
  const toggle = <T,>(list: T[], value: T) => (list.includes(value) ? list.filter((v) => v !== value) : [...list, value]);

  const setStart = (value: string) =>
    setForm((f) => ({ ...f, startDate: value, endDate: !f.endDate && value ? oneYearFrom(value) : f.endDate }));

  const save = async (isDraft: boolean) => {
    setBusy(true);
    setFields({});
    setError('');
    setNotice('');
    try {
      const body = { ...form, isDraft, slaPolicyId: form.slaPolicyId ? Number(form.slaPolicyId) : null };
      const saved = editing
        ? await api<AmcDetail>('PUT', `/customers/${customer.id}/amc/${amcId}`, body)
        : await api<AmcDetail>('POST', `/customers/${customer.id}/amc`, body);
      reload();
      go(`${listUrl}/${saved.id}`, { type: 'success', text: `${saved.contractNo} saved${isDraft ? ' as Draft' : ''}.` });
      if (editing) load();
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields);
        setError(err.message);
      } else setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    void save(contract ? contract.isDraft : true);
  };

  const action = async (call: () => Promise<unknown>, after: (r: unknown) => void) => {
    setBusy(true);
    setError('');
    setNotice('');
    try {
      after(await call());
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Something went wrong.');
    } finally {
      setBusy(false);
    }
  };

  const renew = () =>
    action(
      () => api<AmcDetail>('POST', `/customers/${customer.id}/amc/${amcId}/renew`),
      (r) => {
        const n = r as AmcDetail;
        reload();
        go(`${listUrl}/${n.id}`, { type: 'success', text: `Renewal ${n.contractNo} created as Draft. Check it, then "Save & make active".` });
      },
    );

  const linkAssets = () =>
    action(
      () => api<{ linked: number }>('POST', `/customers/${customer.id}/amc/${amcId}/link-assets`),
      (r) => {
        const { linked } = r as { linked: number };
        setNotice(linked ? `${linked} asset${linked === 1 ? '' : 's'} linked to this contract.` : 'No more matching assets to link.');
        load();
        reload();
      },
    );

  const remove = () => {
    if (!contract || !window.confirm(`Remove draft ${contract.contractNo}?`)) return;
    void action(
      () => api('DELETE', `/customers/${customer.id}/amc/${amcId}`),
      () => {
        reload();
        go(listUrl, { type: 'success', text: `Draft ${contract.contractNo} removed.` });
      },
    );
  };

  const err = (key: string) =>
    fields[key] ? (
      <p className="error" id={`${key}-error`}>
        {fields[key]}
      </p>
    ) : null;
  const a11y = (key: string) => ({
    id: key,
    className: fields[key] ? 'invalid' : undefined,
    'aria-invalid': !!fields[key],
    'aria-describedby': fields[key] ? `${key}-error` : undefined,
  });

  if (editing && !contract && !error) return <p className="loading">Loading…</p>;

  const isDraft = !contract || contract.isDraft;
  const canAct = contract && (contract.status === 'Active' || contract.status === 'Expiring' || contract.status === 'Upcoming');
  const siteChoices = sites.filter((s) => s.status === 'Active' || contract?.siteIds.includes(s.id));

  return (
    <>
      <div className="page-head">
        <div>
          <h2 className="section-title">
            {contract ? (
              <>
                {contract.contractNo} <AmcStatusBadge status={contract.status} />
              </>
            ) : (
              'New AMC contract'
            )}
          </h2>
          {contract && (
            <p className="muted">
              {formatDate(contract.startDate)} – {formatDate(contract.endDate)}
              {(contract.status === 'Active' || contract.status === 'Expiring') && ` · ${contract.daysLeft} days left`}
              {contract.renewedFromNo && (
                <>
                  {' '}· renewal of{' '}
                  <Link to={`${listUrl}/${contract.renewedFromId}`} className="mono">
                    {contract.renewedFromNo}
                  </Link>
                </>
              )}
              {contract.renewedByNo && (
                <>
                  {' '}· renewed as{' '}
                  <Link to={`${listUrl}/${contract.renewedById}`} className="mono">
                    {contract.renewedByNo}
                  </Link>
                </>
              )}
            </p>
          )}
        </div>
        <div className="row-actions">
          <Link to={listUrl} className="link">
            ← All contracts
          </Link>
          {contract && !contract.isDraft && !contract.renewedById && (
            <button type="button" className="btn btn-secondary btn-small" disabled={busy} onClick={renew}>
              Renew
            </button>
          )}
          {contract?.isDraft && (
            <button type="button" className="link-btn text-error" disabled={busy} onClick={remove}>
              Remove draft
            </button>
          )}
        </div>
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}
      {notice && (
        <div className="alert alert-success" role="status">
          {notice}
        </div>
      )}
      {contract?.status === 'Expiring' && !contract.renewedById && (
        <div className="alert alert-warning" role="alert">
          This contract ends in {contract.daysLeft} days. Use <strong>Renew</strong> to prepare the next one.
        </div>
      )}

      <form className="card form form-wide" onSubmit={onSubmit} noValidate>
        <div className="field-row three">
          <div className="field">
            <label htmlFor="contractType">
              Contract Type <span className="req">*</span>
            </label>
            <select value={form.contractType} onChange={(e) => set('contractType', e.target.value)} {...a11y('contractType')}>
              {withSaved(meta?.amcContractTypes, form.contractType, editing).map((t) => (
                <option key={t}>{t}</option>
              ))}
            </select>
            {err('contractType')}
          </div>
          <div className="field">
            <label htmlFor="startDate">
              Start Date <span className="req">*</span>
            </label>
            <input type="date" value={form.startDate} onChange={(e) => setStart(e.target.value)} {...a11y('startDate')} />
            {err('startDate')}
          </div>
          <div className="field">
            <label htmlFor="endDate">
              End Date <span className="req">*</span>
            </label>
            <input type="date" min={form.startDate || undefined} value={form.endDate} onChange={(e) => set('endDate', e.target.value)} {...a11y('endDate')} />
            <p className="hint">Filled as one year when you pick the start date.</p>
            {err('endDate')}
          </div>
        </div>

        <div className="field-row three">
          <div className="field">
            <label htmlFor="contractValue">
              Contract Value (₹, excl. GST) <span className="req">*</span>
            </label>
            <input type="number" min={0} step="0.01" value={form.contractValue} onChange={(e) => set('contractValue', e.target.value)} {...a11y('contractValue')} />
            {form.contractValue && !fields.contractValue && <p className="hint">{formatMoney(Number(form.contractValue) || 0)}</p>}
            {err('contractValue')}
          </div>
          <div className="field">
            <label htmlFor="pmVisitsPerYear">
              PM Visits per Year <span className="req">*</span>
            </label>
            <input type="number" min={0} max={52} value={form.pmVisitsPerYear} onChange={(e) => set('pmVisitsPerYear', e.target.value)} {...a11y('pmVisitsPerYear')} />
            <p className="hint">Preventive maintenance visits; scheduled automatically in Phase 5.</p>
            {err('pmVisitsPerYear')}
          </div>
          <div className="field">
            <label htmlFor="renewalAlertDays">Renewal Alert (days before end)</label>
            <input type="number" min={0} max={365} value={form.renewalAlertDays} onChange={(e) => set('renewalAlertDays', e.target.value)} {...a11y('renewalAlertDays')} />
            <p className="hint">Status turns "Expiring" this many days before the end.</p>
            {err('renewalAlertDays')}
          </div>
        </div>

        <fieldset className="choices" aria-describedby={fields.siteIds ? 'siteIds-error' : undefined}>
          <legend>
            Sites Covered <span className="req">*</span>
          </legend>
          {siteChoices.length === 0 && <p className="hint">This customer has no active sites.</p>}
          <div className="check-grid">
            {siteChoices.map((s) => (
              <label key={s.id} className="check-item">
                <input type="checkbox" checked={form.siteIds.includes(s.id)} onChange={() => set('siteIds', toggle(form.siteIds, s.id))} />
                {s.siteName} <span className="muted mono">{s.siteCode}</span>
              </label>
            ))}
          </div>
          {err('siteIds')}
        </fieldset>

        <fieldset className="choices">
          <legend>
            Categories Covered <span className="req">*</span>
          </legend>
          <div className="check-grid">
            {[...(meta?.assetCategories ?? []), ...form.categories.filter((c) => !meta?.assetCategories.includes(c))].map((c) => (
              <label key={c} className="check-item">
                <input type="checkbox" checked={form.categories.includes(c)} onChange={() => set('categories', toggle(form.categories, c))} />
                {c}
              </label>
            ))}
          </div>
          {err('categories')}
        </fieldset>

        <div className="field check">
          <input id="partsCovered" type="checkbox" checked={form.partsCovered} onChange={(e) => set('partsCovered', e.target.checked)} />
          <label htmlFor="partsCovered">Parts covered (spares included in the contract value)</label>
        </div>
        {err('partsCovered')}

        <div className="field-row">
          <div className="field">
            <label htmlFor="erpnextSo">ERPNext Sales Order</label>
            <input type="text" maxLength={140} value={form.erpnextSo} onChange={(e) => set('erpnextSo', e.target.value)} {...a11y('erpnextSo')} />
            {err('erpnextSo')}
          </div>
          <div className="field">
            <label htmlFor="slaPolicyId">SLA Policy</label>
            <select value={form.slaPolicyId} onChange={(e) => set('slaPolicyId', e.target.value)} {...a11y('slaPolicyId')}>
              <option value="">Default ({policies.find((p) => p.isDefault)?.policyName ?? 'none set yet'})</option>
              {policies
                .filter((p) => p.isActive || String(p.id) === form.slaPolicyId)
                .map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.policyName}
                    {p.isActive ? '' : ' (switched off)'}
                  </option>
                ))}
            </select>
            <p className="hint">Response and resolution times for this customer's tickets under this contract.</p>
            {err('slaPolicyId')}
          </div>
        </div>

        <div className="field">
          <label htmlFor="notes">Notes</label>
          <textarea rows={3} value={form.notes} onChange={(e) => set('notes', e.target.value)} {...a11y('notes')} />
          {err('notes')}
        </div>
        {err('isDraft')}

        <div className="form-actions">
          {isDraft ? (
            <>
              <button type="button" className="btn" disabled={busy} onClick={() => save(false)}>
                Save &amp; make active
              </button>
              <button type="button" className="btn btn-secondary" disabled={busy} onClick={() => save(true)}>
                Save as draft
              </button>
            </>
          ) : (
            <button type="submit" className="btn" disabled={busy}>
              Save changes
            </button>
          )}
          <button type="button" className="link-btn" onClick={() => navigate(listUrl)}>
            Cancel
          </button>
        </div>
      </form>

      {contract && !contract.isDraft && (
        <section className="card">
          <div className="card-head">
            <h2>Assets covered ({contract.assets.length})</h2>
            {canAct && (
              <button type="button" className="btn btn-secondary btn-small" disabled={busy} onClick={linkAssets}>
                Link matching assets
              </button>
            )}
          </div>
          <p className="hint">
            "Link matching assets" links every in-use asset at the covered sites, in the covered categories, that has no AMC yet. You can also choose the AMC on each asset.
          </p>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>Code</th>
                  <th>Category</th>
                  <th>Brand / Model</th>
                  <th>Serial No.</th>
                  <th>Site</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {contract.assets.length === 0 && (
                  <tr>
                    <td colSpan={6} className="empty">
                      No assets linked yet.
                    </td>
                  </tr>
                )}
                {contract.assets.map((a) => (
                  <tr key={a.id}>
                    <td className="mono">
                      <Link to={`/customers/${customer.id}/assets/${a.id}/edit`}>{a.assetCode}</Link>
                    </td>
                    <td>{a.category}</td>
                    <td>
                      {a.brand} <span className="muted">{a.modelNo}</span>
                    </td>
                    <td className="mono">{a.serialNo || '—'}</td>
                    <td>{a.siteName}</td>
                    <td>{a.status}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}
      {amcId && <Attachments refModule="AMC" refId={Number(amcId)} />}
    </>
  );
}

/** Page with the form sidebar (Assigned To, files) and Comments / Activity. */
export function AmcForm() {
  const { amcId } = useParams();
  return (
    <RecordShell recordKey="amc" id={amcId && amcId !== 'new' ? Number(amcId) : null}>
      <AmcFormInner />
    </RecordShell>
  );
}
