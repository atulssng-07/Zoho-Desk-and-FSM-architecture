/** 1.4 Asset: add or edit, inside its customer. ?siteId= preselects the site. */
import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams, useSearchParams } from 'react-router';
import { api, ApiError, formatDate, getMeta, type Asset, type AssetBrief, type CustomerDetailData, type Meta } from '../api';
import { useGoWithFlash } from '../App';
import { WarrantyBadge } from './AssetList';

type Form = {
  siteId: string;
  category: string;
  erpnextItemCode: string;
  brand: string;
  modelNo: string;
  serialNo: string;
  locationDetail: string;
  parentAssetId: string;
  ipAddress: string;
  installedOn: string;
  erpnextSo: string;
  warrantyEnd: string;
  status: string;
};

const EMPTY: Form = {
  siteId: '', category: '', erpnextItemCode: '', brand: '', modelNo: '', serialNo: '', locationDetail: '',
  parentAssetId: '', ipAddress: '', installedOn: '', erpnextSo: '', warrantyEnd: '', status: 'Active',
};

export function AssetForm() {
  const { customerId, assetId } = useParams();
  const [search] = useSearchParams();
  const editing = !!assetId;
  const go = useGoWithFlash();
  const detailUrl = `/customers/${customerId}`;

  const [detail, setDetail] = useState<CustomerDetailData | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [asset, setAsset] = useState<Asset | null>(null);
  const [siteAssets, setSiteAssets] = useState<AssetBrief[]>([]);
  const [form, setForm] = useState<Form>({ ...EMPTY, siteId: search.get('siteId') ?? '' });
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([
      api<CustomerDetailData>('GET', `/customers/${customerId}`),
      getMeta(),
      editing ? api<Asset>('GET', `/customers/${customerId}/assets/${assetId}`) : Promise.resolve(null),
    ])
      .then(([d, m, a]) => {
        setDetail(d);
        setMeta(m);
        if (a) {
          setAsset(a);
          setForm({
            siteId: String(a.siteId), category: a.category, erpnextItemCode: a.erpnextItemCode, brand: a.brand,
            modelNo: a.modelNo, serialNo: a.serialNo, locationDetail: a.locationDetail,
            parentAssetId: a.parentAssetId ? String(a.parentAssetId) : '', ipAddress: a.ipAddress,
            installedOn: a.installedOn ?? '', erpnextSo: a.erpnextSo, warrantyEnd: a.warrantyEnd ?? '', status: a.status,
          });
        }
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the page.'));
  }, [customerId, assetId, editing]);

  // Parent choices = assets on the chosen site
  useEffect(() => {
    if (!form.siteId) return setSiteAssets([]);
    api<AssetBrief[]>('GET', `/customers/${customerId}/sites/${form.siteId}/assets`)
      .then(setSiteAssets)
      .catch(() => setSiteAssets([]));
  }, [customerId, form.siteId]);

  const set = (key: keyof Form, value: string) => setForm((f) => ({ ...f, [key]: value }));

  const changeSite = (value: string) => setForm((f) => ({ ...f, siteId: value, parentAssetId: '' }));

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFields({});
    setError('');
    const body = {
      ...form,
      siteId: form.siteId ? Number(form.siteId) : null,
      parentAssetId: form.parentAssetId ? Number(form.parentAssetId) : null,
    };
    try {
      if (editing) await api('PUT', `/customers/${customerId}/assets/${assetId}`, body);
      else await api('POST', `/customers/${customerId}/assets`, body);
      go(detailUrl, { type: 'success', text: editing ? 'Asset updated.' : 'Asset added.' });
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields);
        setError(err.message);
      } else setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  const remove = async () => {
    if (!asset || !window.confirm(`Remove asset ${asset.assetCode}?`)) return;
    try {
      await api('DELETE', `/customers/${customerId}/assets/${assetId}`);
      go(detailUrl, { type: 'success', text: `Asset ${asset.assetCode} removed.` });
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not remove the asset.');
    }
  };

  const a11y = (key: keyof Form) => ({
    id: key,
    className: fields[key] ? 'invalid' : undefined,
    'aria-invalid': !!fields[key],
    'aria-describedby': fields[key] ? `${key}-error` : undefined,
  });
  const err = (key: keyof Form) =>
    fields[key] ? (
      <p className="error" id={`${key}-error`}>
        {fields[key]}
      </p>
    ) : null;

  const text = (key: keyof Form, label: string, opts: { required?: boolean; placeholder?: string; max?: number; hint?: string } = {}) => (
    <div className="field">
      <label htmlFor={key}>
        {label} {opts.required && <span className="req">*</span>}
      </label>
      <input type="text" maxLength={opts.max ?? 80} placeholder={opts.placeholder} value={form[key]} onChange={(e) => set(key, e.target.value)} {...a11y(key)} />
      {opts.hint && <p className="hint">{opts.hint}</p>}
      {err(key)}
    </div>
  );

  // Live warranty status, as the user types the date
  const liveWarranty = form.warrantyEnd && meta ? (form.warrantyEnd >= meta.today ? 'In warranty' : 'Expired') : null;
  const sites = detail?.sites.filter((s) => s.status === 'Active' || String(s.id) === String(asset?.siteId ?? '')) ?? [];
  const parentChoices = siteAssets.filter((a) => String(a.id) !== assetId);

  return (
    <>
      <p>
        <Link to={detailUrl} className="link">
          ← {detail?.customer.customerName ?? 'Customer'}
        </Link>
      </p>
      <div className="page-head">
        <div>
          <h1>{editing ? `Asset ${asset?.assetCode ?? ''}` : 'Add asset'}</h1>
          {detail && (
            <p className="muted">
              Customer: <strong>{detail.customer.customerName}</strong> ({detail.customer.erpnextId})
            </p>
          )}
        </div>
        {editing && asset && (
          <button type="button" className="link-btn text-error" onClick={remove}>
            Remove asset
          </button>
        )}
      </div>

      {error && (
        <div className="alert alert-error" role="alert">
          {error}
        </div>
      )}

      {detail && detail.sites.length === 0 && (
        <div className="alert alert-warning" role="alert">
          This customer has no sites yet. <Link to={`/customers/${customerId}/sites/new`}>Add a site</Link> first.
        </div>
      )}

      {editing && asset && asset.children.length > 0 && (
        <div className="card">
          <h2>Connected under this asset ({asset.children.length})</h2>
          <ul className="plain-list">
            {asset.children.map((c) => (
              <li key={c.id}>
                <Link to={`/customers/${customerId}/assets/${c.id}/edit`} className="mono">
                  {c.assetCode}
                </Link>{' '}
                {c.category} · {c.brand} {c.modelNo} {c.locationDetail && <span className="muted">· {c.locationDetail}</span>}
              </li>
            ))}
          </ul>
        </div>
      )}

      <form className="card form" onSubmit={submit} noValidate>
        <div className="field-row">
          <div className="field">
            <label htmlFor="siteId">
              Site <span className="req">*</span>
            </label>
            <select value={form.siteId} onChange={(e) => changeSite(e.target.value)} {...a11y('siteId')}>
              <option value="">Choose…</option>
              {sites.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.siteName} ({s.siteCode}){s.status === 'Inactive' ? ' – Inactive' : ''}
                </option>
              ))}
            </select>
            {err('siteId')}
          </div>
          <div className="field">
            <label htmlFor="category">
              Category <span className="req">*</span>
            </label>
            <select value={form.category} onChange={(e) => set('category', e.target.value)} {...a11y('category')}>
              <option value="">Choose…</option>
              {meta?.assetCategories.map((c) => (
                <option key={c}>{c}</option>
              ))}
            </select>
            {err('category')}
          </div>
        </div>

        <div className="field-row">
          {text('brand', 'Brand', { required: true, placeholder: 'e.g. Hikvision' })}
          {text('modelNo', 'Model No.', { required: true, placeholder: 'e.g. DS-2CD1023G0' })}
        </div>

        <div className="field-row">
          {text('serialNo', 'Serial No.', { hint: 'Unique per brand. Leave empty if not known.' })}
          {text('erpnextItemCode', 'ERPNext Item Code', { max: 140 })}
        </div>

        {text('locationDetail', 'Location in Site', { max: 200, placeholder: 'e.g. Block A, 2nd floor, gate 3' })}

        <div className="field-row">
          <div className="field">
            <label htmlFor="parentAssetId">Parent Asset</label>
            <select value={form.parentAssetId} onChange={(e) => set('parentAssetId', e.target.value)} disabled={!form.siteId} {...a11y('parentAssetId')}>
              <option value="">— None —</option>
              {parentChoices.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.assetCode} · {a.category} · {a.brand} {a.modelNo}
                </option>
              ))}
            </select>
            <p className="hint">e.g. the NVR a camera is connected to. Same site only.</p>
            {err('parentAssetId')}
          </div>
          {text('ipAddress', 'IP Address', { max: 45, placeholder: 'e.g. 192.168.1.64', hint: 'For network devices.' })}
        </div>

        <div className="field-row">
          <div className="field">
            <label htmlFor="installedOn">Installation Date</label>
            <input type="date" max={meta?.today} value={form.installedOn} onChange={(e) => set('installedOn', e.target.value)} {...a11y('installedOn')} />
            {err('installedOn')}
          </div>
          {text('erpnextSo', 'ERPNext Sales Order', { max: 140, placeholder: 'Order it was supplied under' })}
        </div>

        <div className="field-row">
          <div className="field">
            <label htmlFor="warrantyEnd">Warranty End</label>
            <input type="date" min={form.installedOn || undefined} value={form.warrantyEnd} onChange={(e) => set('warrantyEnd', e.target.value)} {...a11y('warrantyEnd')} />
            <p className="hint">
              Warranty status: <WarrantyBadge status={liveWarranty} /> {form.warrantyEnd && `(ends ${formatDate(form.warrantyEnd)})`}
            </p>
            {err('warrantyEnd')}
          </div>
          <div className="field">
            <label htmlFor="status">Status</label>
            <select value={form.status} onChange={(e) => set('status', e.target.value)} {...a11y('status')}>
              {(meta?.assetStatuses ?? ['Active']).map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            {err('status')}
          </div>
        </div>

        <p className="hint">AMC Contract link arrives with module 1.5.</p>

        <div className="form-actions">
          <button type="submit" className="btn" disabled={busy || !detail}>
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Add asset'}
          </button>
          <Link to={detailUrl} className="link">
            Cancel
          </Link>
        </div>
      </form>
    </>
  );
}
