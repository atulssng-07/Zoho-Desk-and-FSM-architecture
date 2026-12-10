/** Set a location in a form: map pin, phone position, a pasted Google Maps link, or numbers. */
import { useState } from 'react';
import { api, ApiError, type LatLngT } from '../api';
import { geoErrorText, getPosition, PinPicker, pointUrl } from './maps';

export function LocationEditor({
  latitude,
  longitude,
  onChange,
  errors = {},
  allowClear = true,
  height = 300,
}: {
  latitude: string;
  longitude: string;
  onChange: (lat: string, lng: string, how: 'map' | 'typed' | 'phone' | 'link' | 'clear') => void;
  errors?: { latitude?: string; longitude?: string };
  allowClear?: boolean;
  height?: number;
}) {
  const [paste, setPaste] = useState('');
  const [busy, setBusy] = useState('');
  const [note, setNote] = useState('');
  const lat = Number(latitude);
  const lng = Number(longitude);
  const point: LatLngT | null = latitude !== '' && longitude !== '' && Number.isFinite(lat) && Number.isFinite(lng) ? { lat, lng } : null;

  const fromLink = async () => {
    if (!paste.trim()) return;
    setBusy('link');
    setNote('');
    try {
      const p = await api<LatLngT>('POST', '/maps/parse', { text: paste });
      onChange(String(p.lat), String(p.lng), 'link');
      setPaste('');
    } catch (err) {
      setNote(err instanceof ApiError ? (err.fields.text ?? err.message) : 'Could not read the link.');
    } finally {
      setBusy('');
    }
  };

  const fromPhone = async () => {
    setBusy('phone');
    setNote('');
    try {
      const f = await getPosition();
      onChange(String(f.lat), String(f.lng), 'phone');
      setNote(`Your position, ± ${f.accuracyM} m.${f.accuracyM > 100 ? ' Not exact: drag the pin to the right spot.' : ''}`);
    } catch (err) {
      setNote(geoErrorText(err as GeolocationPositionError));
    } finally {
      setBusy('');
    }
  };

  return (
    <div className="loc-editor">
      <PinPicker value={point} onChange={(p) => onChange(String(p.lat), String(p.lng), 'map')} height={height} />
      <p className="hint">Tap the map or drag the pin. Or:</p>
      <div className="loc-tools">
        <button type="button" className="btn btn-secondary btn-small" disabled={!!busy} onClick={() => void fromPhone()}>
          {busy === 'phone' ? 'Finding…' : '📍 My current location'}
        </button>
        <span className="loc-paste">
          <input type="text" value={paste} placeholder="Paste a Google Maps link or 30.3165, 78.0322" onChange={(e) => setPaste(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), void fromLink())} aria-label="Google Maps link or coordinates" />
          <button type="button" className="btn btn-secondary btn-small" disabled={!!busy || !paste.trim()} onClick={() => void fromLink()}>
            {busy === 'link' ? 'Reading…' : 'Use'}
          </button>
        </span>
      </div>
      {note && <p className="hint">{note}</p>}
      <div className="field-row">
        <div className="field">
          <label htmlFor="latitude">Latitude</label>
          <input id="latitude" type="text" inputMode="decimal" placeholder="e.g. 30.3165" value={latitude} onChange={(e) => onChange(e.target.value, longitude, 'typed')} className={errors.latitude ? 'invalid' : undefined} aria-invalid={!!errors.latitude} />
          {errors.latitude && <p className="error">{errors.latitude}</p>}
        </div>
        <div className="field">
          <label htmlFor="longitude">Longitude</label>
          <input id="longitude" type="text" inputMode="decimal" placeholder="e.g. 78.0322" value={longitude} onChange={(e) => onChange(latitude, e.target.value, 'typed')} className={errors.longitude ? 'invalid' : undefined} aria-invalid={!!errors.longitude} />
          {errors.longitude && <p className="error">{errors.longitude}</p>}
        </div>
      </div>
      <div className="loc-links">
        {point && (
          <a className="link" href={pointUrl(point)} target="_blank" rel="noreferrer">
            Check on Google Maps ↗
          </a>
        )}
        {point && allowClear && (
          <button type="button" className="link-btn" onClick={() => onChange('', '', 'clear')}>
            Clear location
          </button>
        )}
      </div>
    </div>
  );
}

/** "Send a link" box: copy, or open WhatsApp with the message ready. */
export function ShareBox({ title, link, note }: { title: string; link: { url: string; message: string; whatsappUrl: string; contactName: string | null; contactMobile: string | null; expiresAt?: string }; note?: string }) {
  const [copied, setCopied] = useState(false);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link.message);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      window.prompt('Copy this message:', link.message);
    }
  };
  return (
    <div className="share-box">
      <strong>{title}</strong>
      <code className="share-url">{link.url}</code>
      <div className="share-actions">
        <a className="btn btn-small" href={link.whatsappUrl} target="_blank" rel="noreferrer">
          WhatsApp{link.contactName ? ` ${link.contactName}` : ''}
        </a>
        <button type="button" className="btn btn-secondary btn-small" onClick={() => void copy()}>
          {copied ? 'Copied ✓' : 'Copy message'}
        </button>
      </div>
      {!link.contactMobile && <p className="hint">No contact mobile on file: WhatsApp opens without a number; choose the chat there.</p>}
      {note && <p className="hint">{note}</p>}
    </div>
  );
}
