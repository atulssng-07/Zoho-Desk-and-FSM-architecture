/** My Jobs: an engineer's calls on a phone-friendly page (today, upcoming, waiting). */
import { PageActions } from '../components/PageNav';
import { useEffect, useState } from 'react';
import { Link } from 'react-router';
import { api, CALL_STATUS_BADGE, PRIORITY_BADGE, shortDay, todayIST, type CallList, type CallRow } from '../api';
import { useAuth } from '../App';
import { subscribeTracker, type TrackerState } from '../tracker';

export function MyJobs() {
  const { user } = useAuth();
  const [rows, setRows] = useState<CallRow[] | null>(null);
  const engineerId = (user as { engineerId?: number | null } | null)?.engineerId;
  const [trip, setTrip] = useState<TrackerState | null>(null);
  useEffect(() => subscribeTracker(setTrip), []);

  useEffect(() => {
    if (!engineerId) return setRows([]);
    api<CallList>('GET', `/calls?engineerId=${engineerId}&status=open&pageSize=200`).then((r) => setRows(r.items)).catch(() => setRows([]));
  }, [engineerId]);

  const today = todayIST();
  const groups: [string, CallRow[]][] = [
    ['Today', (rows ?? []).filter((c) => c.scheduledDate === today)],
    ['Upcoming', (rows ?? []).filter((c) => c.scheduledDate && c.scheduledDate > today)],
    ['Earlier, still open', (rows ?? []).filter((c) => c.scheduledDate && c.scheduledDate < today)],
  ];

  if (!engineerId) return <div className="alert alert-warn">Your login is not linked to an engineer. Ask the admin to link it (Users → Linked Engineer).</div>;

  return (
    <>
      <div className="page-head">
        <div>
          <h1>My Jobs</h1>
          <p className="muted">Your open site visits. New jobs and changes also pop up as notifications.</p>
        </div>
        <PageActions>
        {user?.engineerId && user.perms['Engineer Performance']?.read && (
          <Link to={`/engineers/${user.engineerId}/performance`} className="btn btn-secondary btn-small">
            My performance
          </Link>
        )}
        </PageActions>
      </div>
      {trip?.callId && (
        <Link to={`/calls/${trip.callId}`} className="trip-banner block">
          📡 You are on the way to {rows?.find((c) => c.id === trip.callId)?.siteName ?? 'a job'}: location is being shared. Tap to open the job and press "Reached site" when you arrive.
        </Link>
      )}
      {groups.map(([label, list]) => (
        <section key={label} style={{ marginBottom: 20 }}>
          <h2 className="section-title">
            {label} <span className="count">{list.length}</span>
          </h2>
          {list.length === 0 && <p className="muted">No jobs.</p>}
          <div className="job-list">
            {list.map((c) => (
              <Link key={c.id} to={`/calls/${c.id}`} className={`job-card call-card p-${c.priority}`}>
                <div className="call-card-head">
                  <span className="mono">{c.callNo}</span>
                  <span className={PRIORITY_BADGE[c.priority] ?? 'badge'}>{c.priority}</span>
                </div>
                <div className="call-card-subject">{c.subject}</div>
                <div>{c.customerName}</div>
                <div className="muted small">
                  {c.siteName}, {c.city}
                </div>
                <div className="small">
                  {c.scheduledDate ? shortDay(c.scheduledDate) : ''} {c.slotStart ? `${c.slotStart}–${c.slotEnd}` : 'whole day'} ·{' '}
                  <span className={CALL_STATUS_BADGE[c.status] ?? 'badge'}>{c.status}</span>
                </div>
                {c.contactMobile && <div className="small">Contact: {c.contactName} {c.contactMobile}</div>}
              </Link>
            ))}
          </div>
        </section>
      ))}
    </>
  );
}
