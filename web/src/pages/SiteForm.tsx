/** 1.3 Site: add or edit, inside its customer. */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api, ApiError, getMeta, getZones, type CustomerDetailData, type Meta, type Site, type Zone } from '../api';
import { Attachments } from '../components/Attachments';
import { useGoWithFlash } from '../App';
import { useValidDefault, withSaved } from '../options';

type Form = {
  siteName: string;
  address: string;
  city: string;
  state: string;
  pincode: string;
  zoneId: string;
  latitude: string;
  longitude: string;
  geofenceM: string;
  contactId: string;
  accessNotes: string;
  status: string;
};

const EMPTY: Form = {
  siteName: '', address: '', city: '', state: 'Uttarakhand', pincode: '', zoneId: '',
  latitude: '', longitude: '', geofenceM: '200', contactId: '', accessNotes: '', status: 'Active',
};

/** "30.3165, 78.0322" pasted from Google Maps -> both boxes filled. */
function splitCoordinates(text: string): [string, string] | null {
  const m = text.trim().match(/^(-?\d+(?:\.\d+)?)\s*,\s*(-?\d+(?:\.\d+)?)$/);
  return m ? [m[1]!, m[2]!] : null;
}

export function SiteForm() {
  const { customerId, siteId } = useParams();
  const editing = !!siteId;
  const go = useGoWithFlash();
  const detailUrl = `/customers/${customerId}/sites`;

  const [detail, setDetail] = useState<CustomerDetailData | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [zones, setZones] = useState<Zone[]>([]);
  const [currentZoneId, setCurrentZoneId] = useState<number | null>(null);
  const [addingZone, setAddingZone] = useState(false);
  const [newZone, setNewZone] = useState('');
  const [zoneError, setZoneError] = useState('');
  const [siteCode, setSiteCode] = useState('');
  const [form, setForm] = useState<Form>(EMPTY);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    Promise.all([
      api<CustomerDetailData>('GET', `/customers/${customerId}`),
      getMeta(),
      getZones(),
      editing ? api<Site>('GET', `/customers/${customerId}/sites/${siteId}`) : Promise.resolve(null),
    ])
      .then(([d, m, zs, site]) => {
        setDetail(d);
        setMeta(m);
        setZones(zs);
        if (site) {
          setSiteCode(site.siteCode);
          setCurrentZoneId(site.zoneId);
          setForm({
            siteName: site.siteName, address: site.address, city: site.city, state: site.state,
            pincode: site.pincode, zoneId: String(site.zoneId), latitude: String(site.latitude), longitude: String(site.longitude),
            geofenceM: String(site.geofenceM), contactId: site.contactId ? String(site.contactId) : '',
            accessNotes: site.accessNotes, status: site.status,
          });
        } else {
          setForm((f) => ({ ...f, geofenceM: String(m.geofenceDefault) }));
        }
      })
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the page.'));
  }, [customerId, siteId, editing]);

  const set = (key: keyof Form, value: string) => setForm((f) => ({ ...f, [key]: value }));
  const setState = useCallback((v: string) => setForm((f) => ({ ...f, state: v })), []);
  useValidDefault(editing, form.state, meta?.states, setState);

  const onLatitude = (value: string) => {
    const both = splitCoordinates(value);
    if (both) setForm((f) => ({ ...f, latitude: both[0], longitude: both[1] }));
    else set('latitude', value);
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFields({});
    setError('');
    const body = {
      ...form,
      zoneId: form.zoneId ? Number(form.zoneId) : null,
      contactId: form.contactId ? Number(form.contactId) : null,
    };
    try {
      if (editing) await api('PUT', `/customers/${customerId}/sites/${siteId}`, body);
      else await api('POST', `/customers/${customerId}/sites`, body);
      go(detailUrl, { type: 'success', text: editing ? 'Site updated.' : 'Site added.' });
    } catch (err) {
      if (err instanceof ApiError) {
        setFields(err.fields);
        setError(err.message);
      } else setError('Could not reach the server.');
    } finally {
      setBusy(false);
    }
  };

  /** Save a new zone for everyone, then pick it for this site. */
  const saveZone = async () => {
    setZoneError('');
    try {
      const zone = await api<Zone>('POST', '/zones', { name: newZone });
      setZones((zs) => [...zs, zone].sort((a, b) => a.name.localeCompare(b.name)));
      set('zoneId', String(zone.id));
      setNewZone('');
      setAddingZone(false);
    } catch (err) {
      setZoneError(err instanceof ApiError ? (err.fields.name ?? err.message) : 'Could not save the zone.');
    }
  };

  const err = (key: keyof Form) =>
    fields[key] ? (
      <p className="error" id={`${key}-error`}>
        {fields[key]}
      </p>
    ) : null;
  const a11y = (key: keyof Form) => ({
    id: key,
    className: fields[key] ? 'invalid' : undefined,
    'aria-invalid': !!fields[key],
    'aria-describedby': fields[key] ? `${key}-error` : undefined,
  });

  const lat = Number(form.latitude);
  const lng = Number(form.longitude);
  const hasGps = form.latitude !== '' && form.longitude !== '' && Number.isFinite(lat) && Number.isFinite(lng);

  return (
    <>
      <h2 className="section-title">{editing ? `Edit site ${siteCode}` : 'Add site'}</h2>

      {error && (
        <div className="alert alert-error" role="alert" style={{ marginTop: 16 }}>
          {error}
        </div>
      )}

      <form className="card form" style={{ marginTop: 16 }} onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor="siteName">
            Site Name <span className="req">*</span>
          </label>
          <input type="text" maxLength={140} placeholder="e.g. Main Campus, Block A" value={form.siteName} onChange={(e) => set('siteName', e.target.value)} {...a11y('siteName')} />
          {err('siteName')}
        </div>

        <div className="field">
          <label htmlFor="address">
            Address <span className="req">*</span>
          </label>
          <textarea rows={3} value={form.address} onChange={(e) => set('address', e.target.value)} {...a11y('address')} />
          {err('address')}
        </div>

        <div className="field-row">
          <div className="field">
            <label htmlFor="city">
              City <span className="req">*</span>
            </label>
            <input type="text" maxLength={80} value={form.city} onChange={(e) => set('city', e.target.value)} {...a11y('city')} />
            {err('city')}
          </div>
          <div className="field">
            <label htmlFor="pincode">
              PIN Code <span className="req">*</span>
            </label>
            <input type="text" inputMode="numeric" maxLength={7} placeholder="6 digits" value={form.pincode} onChange={(e) => set('pincode', e.target.value)} {...a11y('pincode')} />
            {err('pincode')}
          </div>
        </div>

        <div className="field-row">
          <div className="field">
            <label htmlFor="state">
              State <span className="req">*</span>
            </label>
            <select value={form.state} onChange={(e) => set('state', e.target.value)} {...a11y('state')}>
              <option value="">Choose…</option>
              {withSaved(meta?.states, form.state, editing).map((s) => (
                <option key={s}>{s}</option>
              ))}
            </select>
            {err('state')}
          </div>
          <div className="field">
            <label htmlFor="zoneId">
              Zone <span className="req">*</span>
            </label>
            <select value={form.zoneId} onChange={(e) => set('zoneId', e.target.value)} {...a11y('zoneId')}>
              <option value="">Choose…</option>
              {zones
                .filter((z) => z.isActive || z.id === currentZoneId)
                .map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.name}
                  </option>
                ))}
            </select>
            {err('zoneId')}
            {!addingZone ? (
              <button type="button" className="link-btn add-inline" onClick={() => setAddingZone(true)}>
                + Add zone
              </button>
            ) : (
              <div className="inline-add">
                <input
                  type="text"
                  maxLength={60}
                  placeholder="New zone name"
                  aria-label="New zone name"
                  value={newZone}
                  autoFocus
                  onChange={(e) => setNewZone(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      void saveZone();
                    }
                  }}
                />
                <button type="button" className="btn btn-small" onClick={saveZone}>
                  Save zone
                </button>
                <button
                  type="button"
                  className="link-btn"
                  onClick={() => {
                    setAddingZone(false);
                    setNewZone('');
                    setZoneError('');
                  }}
                >
                  Cancel
                </button>
                {zoneError && <p className="error">{zoneError}</p>}
              </div>
            )}
          </div>
        </div>

        <fieldset className="gps">
          <legend>
            GPS Location <span className="req">*</span>
          </legend>
          <p className="hint">
            In Google Maps, right-click the site and click the numbers at the top to copy them. Paste into Latitude: both boxes fill.
          </p>
          <div className="field-row">
            <div className="field">
              <label htmlFor="latitude">Latitude</label>
              <input type="text" inputMode="decimal" placeholder="e.g. 30.3165" value={form.latitude} onChange={(e) => onLatitude(e.target.value)} {...a11y('latitude')} />
              {err('latitude')}
            </div>
            <div className="field">
              <label htmlFor="longitude">Longitude</label>
              <input type="text" inputMode="decimal" placeholder="e.g. 78.0322" value={form.longitude} onChange={(e) => set('longitude', e.target.value)} {...a11y('longitude')} />
              {err('longitude')}
            </div>
          </div>
          {hasGps && (
            <a className="link" href={`https://www.google.com/maps?q=${lat},${lng}`} target="_blank" rel="noreferrer">
              Check this point on Google Maps ↗
            </a>
          )}
        </fieldset>

        <div className="field-row">
          <div className="field">
            <label htmlFor="geofenceM">Geo-fence Radius (m)</label>
            <input type="number" min={50} max={2000} step={10} value={form.geofenceM} onChange={(e) => set('geofenceM', e.target.value)} {...a11y('geofenceM')} />
            <p className="hint">An engineer's check-in within this distance counts as "at site". 50–2000 m.</p>
            {err('geofenceM')}
          </div>
          <div className="field">
            <label htmlFor="contactId">Site Contact</label>
            <select value={form.contactId} onChange={(e) => set('contactId', e.target.value)} {...a11y('contactId')}>
              <option value="">— None —</option>
              {detail?.contacts.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.contactName} {c.mobile ? `(${c.mobile})` : ''}
                </option>
              ))}
            </select>
            {err('contactId')}
          </div>
        </div>

        <div className="field">
          <label htmlFor="accessNotes">Access Notes</label>
          <textarea rows={2} placeholder="Gate pass, timings, ID needed…" value={form.accessNotes} onChange={(e) => set('accessNotes', e.target.value)} {...a11y('accessNotes')} />
          {err('accessNotes')}
        </div>

        <div className="field">
          <label htmlFor="status">Status</label>
          <select value={form.status} onChange={(e) => set('status', e.target.value)} {...a11y('status')}>
            {(meta?.siteStatuses ?? ['Active', 'Inactive']).map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
          {err('status')}
        </div>

        <div className="form-actions">
          <button type="submit" className="btn" disabled={busy || !detail}>
            {busy ? 'Saving…' : editing ? 'Save changes' : 'Add site'}
          </button>
          <Link to={detailUrl} className="link">
            Cancel
          </Link>
        </div>
      </form>
      {editing && <Attachments refModule="Site" refId={Number(siteId)} />}
    </>
  );
}
