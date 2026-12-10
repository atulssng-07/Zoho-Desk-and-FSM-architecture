/** Add a site without leaving the page (e.g. while adding an asset). Location can be asked from the customer later. */
import { useEffect, useState } from 'react';
import { api, ApiError, getZones, type Meta, type Site, type Zone } from '../api';
import { ZoneSelect, zoneForPlace } from './ZoneSelect';

export function QuickSite({ customerId, meta, onSaved, onCancel }: { customerId: string | number; meta: Meta | null; onSaved: (s: Site) => void; onCancel?: () => void }) {
  const [zones, setZones] = useState<Zone[]>([]);
  const [f, setF] = useState({ siteName: '', address: '', city: '', state: 'Uttarakhand', pincode: '', zoneId: '' });
  const [auto, setAuto] = useState(false);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    getZones().then(setZones).catch(() => undefined);
  }, []);
  // Zone from the city, unless chosen by hand
  useEffect(() => {
    if (!zones.length || (f.zoneId && !auto)) return;
    const z = zoneForPlace(zones, f.state, f.city);
    setF((x) => ({ ...x, zoneId: z ? String(z.id) : auto ? '' : x.zoneId }));
    setAuto(!!z);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [f.city, f.state, zones]);

  const set = (k: keyof typeof f, v: string) => setF((x) => ({ ...x, [k]: v }));
  const save = async () => {
    setBusy(true);
    setFields({});
    try {
      const s = await api<Site>('POST', `/customers/${customerId}/sites`, { ...f, zoneId: f.zoneId ? Number(f.zoneId) : null, geofenceM: meta?.geofenceDefault ?? 200, status: 'Active' });
      onSaved(s);
    } catch (err) {
      setFields(err instanceof ApiError ? { ...err.fields, ...(Object.keys(err.fields).length ? {} : { form: err.message }) } : { form: 'Could not save the site.' });
    } finally {
      setBusy(false);
    }
  };
  const e = (k: string) => (fields[k] ? <p className="error">{fields[k]}</p> : null);
  const cls = (k: string) => (fields[k] ? 'invalid' : undefined);

  // Not a <form>: it sits inside the asset form
  return (
    <div className="quick-site">
      <strong>New site for this customer</strong>
      <p className="hint">The map location can be added later (or asked from the customer by link) on the site page.</p>
      <div className="field-row">
        <div className="field">
          <label htmlFor="qs-name">Site name <span className="req">*</span></label>
          <input id="qs-name" type="text" maxLength={140} placeholder="e.g. Main Plant, Head Office" value={f.siteName} onChange={(x) => set('siteName', x.target.value)} className={cls('siteName')} autoFocus />
          {e('siteName')}
        </div>
        <div className="field">
          <label htmlFor="qs-address">Address <span className="req">*</span></label>
          <input id="qs-address" type="text" value={f.address} onChange={(x) => set('address', x.target.value)} className={cls('address')} />
          {e('address')}
        </div>
      </div>
      <div className="field-row three">
        <div className="field">
          <label htmlFor="qs-city">City <span className="req">*</span></label>
          <input id="qs-city" type="text" maxLength={80} value={f.city} onChange={(x) => set('city', x.target.value)} className={cls('city')} />
          {e('city')}
        </div>
        <div className="field">
          <label htmlFor="qs-state">State <span className="req">*</span></label>
          <select id="qs-state" value={f.state} onChange={(x) => set('state', x.target.value)} className={cls('state')}>
            <option value="">Choose…</option>
            {(meta?.states ?? []).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          {e('state')}
        </div>
        <div className="field">
          <label htmlFor="qs-pin">PIN code <span className="req">*</span></label>
          <input id="qs-pin" type="text" inputMode="numeric" maxLength={7} value={f.pincode} onChange={(x) => set('pincode', x.target.value)} className={cls('pincode')} />
          {e('pincode')}
        </div>
      </div>
      <div className="field">
        <label htmlFor="qs-zone">Zone <span className="req">*</span></label>
        <ZoneSelect zones={zones} value={f.zoneId} state={f.state} onChange={(v) => { setAuto(false); set('zoneId', v); }} attrs={{ id: 'qs-zone', className: cls('zoneId') }} />
        {auto && f.zoneId && <p className="hint">Picked from the city.</p>}
        {e('zoneId')}
      </div>
      {fields.form && <p className="error">{fields.form}</p>}
      <div className="form-actions">
        <button type="button" className="btn btn-small" disabled={busy} onClick={() => void save()}>
          {busy ? 'Saving…' : 'Save site'}
        </button>
        {onCancel && (
          <button type="button" className="link-btn" onClick={onCancel}>
            Cancel
          </button>
        )}
      </div>
    </div>
  );
}
