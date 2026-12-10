/** Customer link: send the site's location once (current position or pin on the map). */
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { api, ApiError, type LatLngT } from '../api';
import { geoErrorText, getPosition, MapView, PinPicker, type Fix } from '../components/maps';

type Info = { status: 'open' | 'used' | 'expired'; siteName: string; address: string; customerName: string; hint: LatLngT | null; expiresAt: string };

export function ShareSiteLocation() {
  const { token = '' } = useParams();
  const [info, setInfo] = useState<Info | null>(null);
  const [loadError, setLoadError] = useState('');
  const [mode, setMode] = useState<'choose' | 'current' | 'map'>('choose');
  const [fix, setFix] = useState<Fix | null>(null);
  const [pin, setPin] = useState<LatLngT | null>(null);
  const [finding, setFinding] = useState(false);
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const [done, setDone] = useState(false);

  useEffect(() => {
    api<Info>('GET', `/public/site-location/${token}`)
      .then(setInfo)
      .catch((err) => setLoadError(err instanceof ApiError && err.status === 404 ? 'This link is not valid. Please ask Dreamzcraft for a new one.' : 'Could not open the link. Check the internet and try again.'));
  }, [token]);

  const useCurrent = async () => {
    setMode('current');
    setError('');
    setFinding(true);
    try {
      setFix(await getPosition(25_000, 25));
    } catch (err) {
      setError(geoErrorText(err as GeolocationPositionError));
    } finally {
      setFinding(false);
    }
  };

  const send = async (p: LatLngT, method: 'current' | 'map', accuracyM?: number) => {
    setSending(true);
    setError('');
    try {
      await api('POST', `/public/site-location/${token}`, { latitude: p.lat, longitude: p.lng, accuracyM: accuracyM ?? null, method });
      setDone(true);
    } catch (err) {
      setError(err instanceof ApiError ? (err.fields.form ?? err.message) : 'Could not send. Check the internet and try again.');
    } finally {
      setSending(false);
    }
  };

  if (loadError) return <div className="public-card"><p className="error">{loadError}</p></div>;
  if (!info) return <p className="muted">Loading…</p>;
  if (done || info.status === 'used')
    return (
      <div className="public-card center">
        <div className="big-tick">✓</div>
        <h1>Thank you!</h1>
        <p>{done ? 'The location is saved.' : 'This location was already sent.'} Our engineers will use it to reach {info.siteName}.</p>
      </div>
    );
  if (info.status === 'expired')
    return <div className="public-card"><h1>Link expired</h1><p>Please ask Dreamzcraft for a new link.</p></div>;

  return (
    <div className="public-card">
      <h1>Share the site location</h1>
      <p className="site-line">
        <strong>{info.siteName}</strong>
        <br />
        <span className="muted">{info.customerName}{info.address ? ` · ${info.address}` : ''}</span>
      </p>

      {mode === 'choose' && (
        <>
          <p>Are you at the site now?</p>
          <button type="button" className="btn btn-block" onClick={() => void useCurrent()}>
            📍 Yes: use my current location
          </button>
          <button type="button" className="btn btn-secondary btn-block" onClick={() => setMode('map')}>
            🗺️ No: I will place the pin on the map
          </button>
          <p className="muted small">Saved once for this site. We use it only to reach you.</p>
        </>
      )}

      {mode === 'current' && (
        <>
          {finding && <p className="muted">Finding your location… allow location when the phone asks.</p>}
          {fix && (
            <>
              <MapView markers={[{ id: 'me', point: fix, kind: 'site', accuracyM: fix.accuracyM }]} height={260} />
              <p className={fix.accuracyM > 100 ? 'warn' : 'muted'}>
                Accuracy ± {fix.accuracyM} m{fix.accuracyM > 100 ? ' — not exact. Go outside or near a window and try again, or place the pin on the map.' : ''}
              </p>
              <button type="button" className="btn btn-block" disabled={sending} onClick={() => void send(fix, 'current', fix.accuracyM)}>
                {sending ? 'Sending…' : 'Send this location'}
              </button>
              <button type="button" className="link-btn" onClick={() => void useCurrent()}>
                Try again
              </button>
            </>
          )}
          {error && <p className="error">{error}</p>}
          <button type="button" className="link-btn" onClick={() => { setMode('map'); setPin(fix ?? pin); }}>
            Place the pin on the map instead
          </button>
        </>
      )}

      {mode === 'map' && (
        <>
          <p>Tap the map at the site entrance, or drag the pin. Zoom in to be exact.</p>
          <PinPicker value={pin} onChange={setPin} hint={info.hint} height={340} />
          {error && <p className="error">{error}</p>}
          <button type="button" className="btn btn-block" disabled={!pin || sending} onClick={() => pin && void send(pin, 'map')}>
            {sending ? 'Sending…' : pin ? 'Send this location' : 'Tap the map to place the pin'}
          </button>
          <button type="button" className="link-btn" onClick={() => void useCurrent()}>
            Use my current location instead
          </button>
        </>
      )}
    </div>
  );
}
