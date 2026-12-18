import { SiteFloors } from '../components/SiteFloors';
/** 1.3 Site: add or edit, inside its customer. */
import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api, ApiError, getMeta, getZones, type CustomerDetailData, type Meta, type ShareLink, type Site, type Zone } from '../api';
import { LocationEditor, ShareBox } from '../components/LocationEditor';
import { ZoneSelect, zoneForPlace } from '../components/ZoneSelect';
import { useGoWithFlash } from '../App';
import { useValidDefault, withSaved } from '../options';
import { RecordShell } from '../components/RecordShell';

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

function SiteFormInner() {
  const { customerId, siteId } = useParams();
  const editing = !!siteId;
  const go = useGoWithFlash();
  const detailUrl = `/customers/${customerId}/sites`;

  const [detail, setDetail] = useState<CustomerDetailData | null>(null);
  const [meta, setMeta] = useState<Meta | null>(null);
  const [zones, setZones] = useState<Zone[]>([]);
  const [currentZoneId, setCurrentZoneId] = useState<number | null>(null);
  const [addingZone, setAddingZone] = useState(false);
  const [autoZone, setAutoZone] = useState(false);
  const [newZone, setNewZone] = useState('');
  const [zoneError, setZoneError] = useState('');
  const [siteCode, setSiteCode] = useState('');
  const [erpAddress, setErpAddress] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [fields, setFields] = useState<Record<string, string>>({});
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [locInfo, setLocInfo] = useState<{ source: string; setAt: string | null; accuracyM: number | null; has: boolean } | null>(null);
  const [pinned, setPinned] = useState(false);
  const [askLink, setAskLink] = useState<ShareLink | null>(null);
  const [askError, setAskError] = useState('');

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
          setErpAddress(site.erpnextAddressId ?? null);
          setLocInfo({ source: site.locationSource, setAt: site.locationSetAt, accuracyM: site.locationAccuracyM, has: site.latitude !== null });
          setCurrentZoneId(site.zoneId);
          setForm({
            siteName: site.siteName, address: site.address, city: site.city, state: site.state,
            pincode: site.pincode, zoneId: String(site.zoneId), latitude: site.latitude === null ? '' : String(site.latitude), longitude: site.longitude === null ? '' : String(site.longitude),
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

  const askCustomer = async () => {
    setAskError('');
    try {
      setAskLink(await api<ShareLink>('POST', `/customers/${customerId}/sites/${siteId}/location-request`));
    } catch (err) {
      setAskError(err instanceof ApiError ? err.message : 'Could not make the link.');
    }
  };

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setFields({});
    setError('');
    const body = {
      ...form,
      locationSource: pinned ? 'Map pin' : 'Entered',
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

  // City or state typed: pick the zone that covers it (unless the user chose one themselves)
  useEffect(() => {
    if (!zones.length || (form.zoneId && !autoZone)) return;
    const z = zoneForPlace(zones, form.state, form.city);
    if (z && String(z.id) !== form.zoneId) {
      setForm((f) => ({ ...f, zoneId: String(z.id) }));
      setAutoZone(true);
    } else if (!z && autoZone) {
      setForm((f) => ({ ...f, zoneId: '' }));
      setAutoZone(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form.city, form.state, zones]);

  /** Save a new zone for everyone, then pick it for this site. */
  const saveZone = async () => {
    setZoneError('');
    try {
      // The new zone gets this site's state and city, so the next site in the city finds it
      const zone = await api<Zone>('POST', '/zones', { name: newZone, state: form.state, locations: form.city.trim() ? [form.city.trim()] : [] });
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


  return (
    <>
      <h2 className="section-title">{editing ? `Edit site ${siteCode}` : 'Add site'}</h2>
      {erpAddress && (
        <p className="hint small">
          From ERPNext Address <b>{erpAddress}</b>: address, city, state, PIN and Active/Inactive are updated from ERPNext on every sync — change them in ERPNext. Location, geo-fence, zone, contact and access notes are kept as set here.
        </p>
      )}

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
            <ZoneSelect
              zones={zones}
              value={form.zoneId}
              state={form.state}
              keepId={currentZoneId}
              onChange={(v) => {
                setAutoZone(false);
                set('zoneId', v);
              }}
              attrs={a11y('zoneId')}
            />
            {autoZone && form.zoneId && <p className="hint">Picked from the city ({form.city}). Change it if needed.</p>}
            {!form.zoneId && form.city.trim() && zones.length > 0 && <p className="hint">No zone lists &quot;{form.city.trim()}&quot; yet: choose one, or add the city to a zone in Setup → Zones.</p>}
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
                  placeholder={`New zone in ${form.state || 'this state'}${form.city.trim() ? `, covering ${form.city.trim()}` : ''}`}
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
          <legend>Site Location</legend>
          {editing && locInfo && (
            <p className={locInfo.has ? 'hint' : 'warn'}>
              {locInfo.has
                ? `Saved from: ${locInfo.source}${locInfo.setAt ? `, ${new Date(locInfo.setAt).toLocaleDateString('en-IN')}` : ''}${locInfo.accuracyM ? ` (± ${locInfo.accuracyM} m)` : ''}.`
                : 'No location yet. Send the customer a link, or place the pin below.'}
            </p>
          )}
          {!editing && <p className="hint">Not sure where it is? Leave it blank, save, then send the customer a location link from this page.</p>}
          <LocationEditor
            latitude={form.latitude}
            longitude={form.longitude}
            errors={{ latitude: fields.latitude, longitude: fields.longitude }}
            onChange={(la, lo, how) => {
              setForm((f) => ({ ...f, latitude: la, longitude: lo }));
              setPinned(how === 'map' || how === 'phone' || how === 'link');
            }}
          />
          {editing && (
            <div className="ask-location">
              <button type="button" className="btn btn-secondary btn-small" onClick={() => void askCustomer()}>
                📨 Ask the customer for the location
              </button>
              {askError && <p className="error">{askError}</p>}
              {askLink && (
                <ShareBox
                  title="Send this link to the customer"
                  link={askLink}
                  note={`Valid 7 days, one use. When they send it, the pin is saved here and you get a notification.`}
                />
              )}
            </div>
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
      {editing && customerId && siteId && <SiteFloors customerId={Number(customerId)} siteId={Number(siteId)} />}
    </>
  );
}

/** Page with the form sidebar (Assigned To, files) and Comments / Activity. */
export function SiteForm() {
  const { siteId } = useParams();
  return (
    <RecordShell recordKey="site" id={siteId ? Number(siteId) : null}>
      <SiteFormInner />
    </RecordShell>
  );
}
