/**
 * Engineer's job map: site pin, own position, road route, Navigate,
 * On the way → Reached, save the site location, travel allowance.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, type JobMap, type LatLngT } from '../api';
import { startTrip, stopTrip, subscribeTracker, type TrackerState } from '../tracker';
import { ago, directionsUrl, distanceText, geoErrorText, getPosition, MapView, metresBetween, useWatchPosition, type MapLine, type MapMarker } from './maps';

const rupees = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;
const hhmm = (iso: string) => new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit' });

export function TripCard({ callId, onChanged }: { callId: number; onChanged?: () => void }) {
  const [job, setJob] = useState<JobMap | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState('');
  const [msg, setMsg] = useState('');
  const [tracker, setTracker] = useState<TrackerState | null>(null);
  const [route, setRoute] = useState<{ line: [number, number][]; km: number; minutes: number; method: string } | null>(null);
  const routeFrom = useRef<{ at: number; p: LatLngT } | null>(null);
  const { fix, error: gpsError } = useWatchPosition(true);

  const load = () =>
    api<JobMap>('GET', `/calls/${callId}/job-map`)
      .then(setJob)
      .catch((err) => setError(err instanceof ApiError ? err.message : 'Could not load the job map.'));
  useEffect(() => {
    void load();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callId]);
  useEffect(() => subscribeTracker(setTracker), []);

  const site = job?.site?.point ?? null;
  const onTheWay = !!job?.trip.onTheWayAt && !job.trip.reachedAt;
  const sharingHere = tracker?.callId === callId;

  // A trip on the server but not running on this phone (e.g. other phone, page closed): carry on here
  useEffect(() => {
    if (onTheWay && tracker && tracker.callId === null) startTrip(callId);
  }, [onTheWay, tracker, callId]);

  // Road route from me to the site: again after moving 300 m, at most once a minute
  useEffect(() => {
    if (!fix || !site || job?.trip.reachedAt) return;
    const last = routeFrom.current;
    if (last && (Date.now() - last.at < 60_000 || metresBetween(last.p, fix) < 300)) return;
    routeFrom.current = { at: Date.now(), p: fix };
    api<{ line: [number, number][]; km: number; minutes: number; method: string }>('GET', `/maps/route?fromLat=${fix.lat}&fromLng=${fix.lng}&toLat=${site.lat}&toLng=${site.lng}`)
      .then(setRoute)
      .catch(() => undefined);
  }, [fix, site, job?.trip.reachedAt]);

  const markers = useMemo(() => {
    const m: MapMarker[] = [];
    if (site) m.push({ id: 'site', point: site, kind: 'site', title: job?.site?.name });
    if (fix) m.push({ id: 'me', point: fix, kind: 'me', accuracyM: fix.accuracyM, title: 'You' });
    else if (job?.base && !job.trip.onTheWayAt) m.push({ id: 'base', point: job.base.point, kind: 'base', title: job.base.label });
    return m;
  }, [site, fix, job]);
  const lines: MapLine[] = route ? [{ id: 'route', points: route.line, dashed: route.method !== 'road' }] : [];

  const trip = async (action: 'start' | 'reached' | 'cancel', confirm = false) => {
    setBusy(action);
    setError('');
    setMsg('');
    try {
      let p = fix;
      if (action !== 'cancel' && (!p || p.accuracyM > 100)) {
        try {
          p = await getPosition(15_000);
        } catch (err) {
          if (action === 'reached' && site) throw new Error(geoErrorText(err as GeolocationPositionError));
        }
      }
      const r = await api<{ reachedDistanceM?: number | null; siteHasLocation?: boolean }>('POST', `/calls/${callId}/trip`, {
        action,
        latitude: p?.lat ?? null,
        longitude: p?.lng ?? null,
        accuracyM: p?.accuracyM ?? null,
        confirm,
      });
      if (action === 'start') startTrip(callId);
      else stopTrip();
      if (action === 'reached') setMsg(r.siteHasLocation === false ? 'Reached. This site has no location yet: save it below.' : `Reached${r.reachedDistanceM != null ? `, ${distanceText(r.reachedDistanceM)} from the site pin` : ''}.`);
      await load();
      onChanged?.();
    } catch (err) {
      if (err instanceof ApiError && err.data.needsConfirm && action === 'reached') {
        if (window.confirm(err.message)) return void trip('reached', true);
      } else setError(err instanceof ApiError ? (err.fields.form ?? err.message) : (err as Error).message);
    } finally {
      setBusy('');
    }
  };

  const saveSiteLocation = async (replace = false) => {
    if (!job?.site) return;
    setBusy('save');
    setError('');
    try {
      const p = await getPosition(20_000, 20);
      await api('POST', `/sites/${job.site.id}/location/device`, { latitude: p.lat, longitude: p.lng, accuracyM: p.accuracyM, replace });
      setMsg(`Site location saved (± ${p.accuracyM} m). Every future visit will use it.`);
      await load();
    } catch (err) {
      if (err instanceof ApiError && err.data.needsConfirm) {
        if (window.confirm('This site already has a location. Replace it with where you are standing now?')) return void saveSiteLocation(true);
      } else setError(err instanceof ApiError ? (err.fields.form ?? err.message) : geoErrorText(err as GeolocationPositionError));
    } finally {
      setBusy('');
    }
  };

  if (!job) return error ? <div className="card"><p className="error">{error}</p></div> : <div className="card"><p className="muted">Loading map…</p></div>;

  const live = fix && site ? metresBetween(fix, site) : null;
  const done = ['Completed', 'Cancelled'].includes(job.callStatus);
  const a = job.allowance;
  const farReached = job.trip.reachedDistanceM != null && job.site && job.trip.reachedDistanceM > job.site.geofenceM;

  return (
    <div className="card trip-card">
      <div className="section-head">
        <h2 className="section-title">Route &amp; trip</h2>
        {live !== null && <span className="trip-dist">{distanceText(live)} away{route && route.method === 'road' ? ` · ${route.km} km by road, ~${route.minutes} min` : ''}</span>}
      </div>

      {!site && <p className="warn">This site has no location yet. Ask the office, or save it when you reach the site.</p>}
      <MapView markers={markers} lines={lines} height={300} fitKey={`${site ? 's' : ''}${fix ? 'm' : ''}`} />
      {gpsError && <p className="hint">{gpsError}</p>}

      <div className="trip-actions">
        {job.navigateUrl && (
          <a className="btn btn-secondary" href={job.navigateUrl || directionsUrl(site!)} target="_blank" rel="noreferrer">
            🧭 Navigate
          </a>
        )}
        {!done && !job.trip.onTheWayAt && !job.trip.reachedAt && (
          <button type="button" className="btn" disabled={!!busy} onClick={() => void trip('start')}>
            {busy === 'start' ? 'Starting…' : '🚗 On the way'}
          </button>
        )}
        {!done && onTheWay && (
          <>
            <button type="button" className="btn" disabled={!!busy} onClick={() => void trip('reached')}>
              {busy === 'reached' ? 'Checking…' : '✅ Reached site'}
            </button>
            <button type="button" className="link-btn" disabled={!!busy} onClick={() => void trip('cancel')}>
              Stop trip
            </button>
          </>
        )}
      </div>

      {onTheWay && (
        <p className="trip-banner">
          {sharingHere ? '📡 Sharing your location with the office and the customer' : 'Trip started'} since {hhmm(job.trip.onTheWayAt!)}.
          {sharingHere && tracker?.lastSentAt ? ` Last sent ${ago(tracker.lastSentAt)}.` : ''}
          {sharingHere && tracker?.queued ? ` ${tracker.queued} waiting for network.` : ''}
          <br />
          <small>Keep this page open while you travel{tracker?.screenOn ? ' (screen stays on)' : ''}.</small>
        </p>
      )}
      {job.trip.reachedAt && (
        <p className="trip-ok">
          ✅ Reached at {hhmm(job.trip.reachedAt)}
          {job.trip.reachedDistanceM != null ? `, ${distanceText(job.trip.reachedDistanceM)} from the site pin` : ''}.
        </p>
      )}
      {msg && <p className="trip-ok">{msg}</p>}
      {error && <p className="error">{error}</p>}

      {job.site && !done && (!site || farReached) && (
        <button type="button" className="btn btn-secondary btn-small" disabled={!!busy} onClick={() => void saveSiteLocation(!!site)}>
          {busy === 'save' ? 'Saving…' : site ? '📍 Site pin is wrong: save where I am standing' : '📍 I am at the site: save this as the site location'}
        </button>
      )}

      <p className="allowance">
        <strong>Travel allowance:</strong>{' '}
        {a.method === 'manual' ? (
          <span className="warn">{a.problem || 'Distance not known yet.'}</span>
        ) : (
          <>
            {job.base?.label} → site {a.oneWayKm} km ({a.method === 'road' ? 'by road' : 'estimated'}), round trip {a.roundTripKm} km
            {a.ratePerKm > 0 ? ` × ${rupees(a.ratePerKm)} = ${rupees(Math.round(a.roundTripKm * a.ratePerKm * 100) / 100)}` : ''}
          </>
        )}
      </p>
      {job.site?.accessNotes && <p className="small">Access: {job.site.accessNotes}</p>}
    </div>
  );
}
