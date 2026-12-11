/** Customer link: follow the service visit; the engineer shows on the map while on the way. */
import { useEffect, useState } from 'react';
import { useParams } from 'react-router';
import { api, ApiError, type PublicTrack } from '../api';
import { ago, MapView, type MapMarker } from '../components/maps';

const STEPS = ['Scheduled', 'On the way', 'Reached', 'Work in progress', 'Completed'] as const;
const time = (iso: string | null) => (iso ? new Date(iso).toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Kolkata' }) : '');
const dateText = (d: string) => new Date(`${d}T00:00:00`).toLocaleDateString('en-IN', { weekday: 'short', day: 'numeric', month: 'short' });

export function TrackVisit() {
  const { token = '' } = useParams();
  const [t, setT] = useState<PublicTrack | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    let stop = false;
    const load = () =>
      api<PublicTrack>('GET', `/public/track/${token}`)
        .then((r) => !stop && (setT(r), setError('')))
        .catch((err) => !stop && setError(err instanceof ApiError ? (err.status === 404 ? 'This tracking link is not valid.' : err.message) : 'No internet. Retrying…'));
    void load();
    const id = setInterval(load, 20_000);
    return () => {
      stop = true;
      clearInterval(id);
    };
  }, [token]);

  if (!t) return error ? <div className="public-card"><p className="error">{error}</p></div> : <p className="muted">Loading…</p>;

  const stepIndex = t.stage === 'Booked' ? -1 : t.stage === 'Rescheduling' ? 3 : STEPS.indexOf(t.stage as (typeof STEPS)[number]);
  const markers: MapMarker[] = [];
  if (t.site?.point) markers.push({ id: 'site', point: t.site.point, kind: 'site', title: t.site.name });
  if (t.live) markers.push({ id: 'eng', point: t.live, kind: 'moving', label: t.engineer?.name.split(' ')[0] ?? 'Engineer' });

  return (
    <div className="public-card">
      <p className="muted small">Visit {t.callNo}</p>
      <h1>{t.stage === 'On the way' ? 'Engineer is on the way' : t.stage === 'Cancelled' ? 'Visit cancelled' : t.stage === 'Completed' ? 'Visit completed' : t.stage === 'Reached' ? 'Engineer has reached' : t.stage === 'Work in progress' ? 'Work in progress' : t.stage === 'Rescheduling' ? 'Work continues on another day' : 'Visit booked'}</h1>
      <p className="site-line">
        <strong>{t.site?.name}</strong>
        <br />
        <span className="muted">{t.customerName}</span>
      </p>

      {t.live && (
        <div className="eta">
          {t.live.etaMinutes !== null && <strong>About {t.live.etaMinutes < 60 ? `${t.live.etaMinutes} min` : `${Math.floor(t.live.etaMinutes / 60)} h ${t.live.etaMinutes % 60} min`} away</strong>}
          {t.live.km !== null && <span> · {t.live.km} km by road</span>}
          <div className="muted small">Position updated {ago(t.live.updatedAt)}</div>
        </div>
      )}
      {t.stage === 'Rescheduling' && <p>Part of the work is done. Our office will confirm the next visit date with you.</p>}
      {t.stage === 'On the way' && !t.live && <p className="muted">The engineer has left. The live position shows here as soon as their phone sends it.</p>}

      {markers.length > 0 && <MapView markers={markers} height={300} fitKey={t.live ? 'live' : 'site'} />}

      {t.stage !== 'Cancelled' && (
        <ol className="stepper">
          {STEPS.map((s, n) => (
            <li key={s} className={n < stepIndex ? 'done' : n === stepIndex ? 'now' : ''}>
              <span>{s}</span>
              <small>
                {s === 'Scheduled' && t.scheduledDate ? `${dateText(t.scheduledDate)}${t.slot ? `, ${t.slot}` : ''}` : ''}
                {s === 'On the way' ? time(t.onTheWayAt) : ''}
                {s === 'Reached' ? time(t.reachedAt) : ''}
                {s === 'Work in progress' ? time(t.startedAt) : ''}
                {s === 'Completed' ? time(t.completedAt) : ''}
              </small>
            </li>
          ))}
        </ol>
      )}

      {t.engineer && (
        <p>
          Engineer: <strong>{t.engineer.name}</strong>
          {t.engineer.designation ? `, ${t.engineer.designation}` : ''}
          {t.engineer.helpers > 0 ? ` (+${t.engineer.helpers} helper${t.engineer.helpers > 1 ? 's' : ''})` : ''}
        </p>
      )}
      {t.officePhone && (
        <a className="btn btn-secondary btn-block" href={`tel:${t.officePhone.replace(/[^\d+]/g, '')}`}>
          📞 Call Dreamzcraft
        </a>
      )}
      {error && <p className="muted small">{error}</p>}
      <p className="muted small">This page refreshes by itself.</p>
    </div>
  );
}
