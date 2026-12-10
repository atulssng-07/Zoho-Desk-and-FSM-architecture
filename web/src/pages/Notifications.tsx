/** All my notifications, and turning phone notifications on for this device. */
import { useCallback, useEffect, useState } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError, formatDateTime } from '../api';
import type { NoticeRow } from '../components/Bell';
import { disablePush, enablePush, isIOS, isStandalone, pushState, type PushState } from '../push';

type Device = { id: number; deviceLabel: string; createdAt: string; lastSentAt: string | null; endpoint: string };

export function Notifications() {
  const navigate = useNavigate();
  const [data, setData] = useState<{ unread: number; items: NoticeRow[] } | null>(null);
  const [onlyUnread, setOnlyUnread] = useState(false);
  const [publicKey, setPublicKey] = useState('');
  const [devices, setDevices] = useState<Device[]>([]);
  const [state, setState] = useState<PushState | null>(null);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const load = useCallback(() => {
    api<{ unread: number; items: NoticeRow[] }>('GET', `/notifications?limit=100${onlyUnread ? '&unread=1' : ''}`).then(setData).catch(() => undefined);
  }, [onlyUnread]);
  const loadDevices = useCallback(async () => {
    const r = await api<{ publicKey: string; devices: Device[] }>('GET', '/push/devices');
    setPublicKey(r.publicKey);
    setDevices(r.devices);
    setState(await pushState(r.publicKey));
  }, []);
  useEffect(() => load(), [load]);
  useEffect(() => {
    void loadDevices();
  }, [loadDevices]);

  const turnOn = async () => {
    setBusy(true);
    setError('');
    setMessage('');
    try {
      await enablePush(publicKey);
      setMessage('Phone notifications are on for this device. Tap "Send a test" to check.');
    } catch (e) {
      setError(e instanceof ApiError ? e.message : (e as Error).message);
    } finally {
      setBusy(false);
      void loadDevices();
    }
  };
  const turnOff = async () => {
    setBusy(true);
    await disablePush();
    setBusy(false);
    setMessage('Phone notifications are off for this device.');
    void loadDevices();
  };
  const test = async () => {
    await api('POST', '/push/test').catch(() => undefined);
    setMessage('Test sent. It should pop up in a few seconds.');
    load();
  };
  const removeDevice = async (d: Device) => {
    await api('POST', '/push/unsubscribe', { id: d.id }).catch(() => undefined);
    void loadDevices();
  };
  const openItem = async (n: NoticeRow) => {
    if (!n.readAt) await api('POST', '/notifications/read', { ids: [n.id] }).catch(() => undefined);
    navigate(n.link || '/notifications');
  };
  const readAll = async () => {
    await api('POST', '/notifications/read', { all: true });
    load();
  };

  return (
    <>
      <div className="page-head">
        <div>
          <h1>Notifications</h1>
          <p className="muted">New jobs, schedule changes, cancellations and notes come here, and pop up on your phone when it is set up below.</p>
        </div>
      </div>
      {message && <div className="alert alert-success" role="status">{message}</div>}
      {error && <div className="alert alert-error" role="alert">{error}</div>}

      <div className="card form" style={{ marginBottom: 16 }}>
        <h2 className="section-title">Phone notifications on this device</h2>
        {state === 'on' && (
          <p>
            <span className="badge">On</span> Pop-ups will arrive even when the app is closed.{' '}
            <button type="button" className="btn btn-small" onClick={test}>
              Send a test
            </button>{' '}
            <button type="button" className="link-btn" onClick={turnOff} disabled={busy}>
              Turn off
            </button>
          </p>
        )}
        {state === 'off' && (
          <>
            <p className="muted">Turn on to get a pop-up for every new job and every change from the coordinator.</p>
            <button type="button" className="btn" onClick={turnOn} disabled={busy}>
              {busy ? 'Turning on…' : 'Turn on phone notifications'}
            </button>
          </>
        )}
        {state === 'denied' && <p className="error">Notifications are blocked for this site. Open the phone / browser settings → Site settings → Notifications, allow this site, then reload.</p>}
        {state === 'server-off' && <p className="error">Phone notifications are not set up on the server yet. The admin needs to run <code>npm run vapid</code> and add the keys to .env.</p>}
        {state === 'ios-install' && (
          <ol className="steps">
            <li>In Safari, tap <b>Share</b> (square with arrow).</li>
            <li>Tap <b>Add to Home Screen</b>, then <b>Add</b>.</li>
            <li>Open <b>HelpDesk Pro</b> from the home screen, log in, and come back to this page.</li>
          </ol>
        )}
        {state === 'unsupported' && <p className="error">This browser can't show notifications. Use Chrome on Android, or Safari on iPhone (iOS 16.4 or later).</p>}
        {!isStandalone() && !isIOS() && state !== 'unsupported' && (
          <p className="hint">Tip for Android: in Chrome tap ⋮ → <b>Add to Home screen</b> / <b>Install app</b> to use HelpDesk Pro like a mobile app.</p>
        )}
        {devices.length > 0 && (
          <>
            <h3 className="small muted" style={{ marginTop: 12 }}>My devices getting notifications</h3>
            <ul className="file-list">
              {devices.map((d) => (
                <li key={d.id}>
                  {d.deviceLabel || 'Device'} <span className="muted small">added {formatDateTime(d.createdAt)}{d.lastSentAt ? ` · last pop-up ${formatDateTime(d.lastSentAt)}` : ''}</span>{' '}
                  <button type="button" className="link-btn text-error" onClick={() => removeDevice(d)}>
                    Remove
                  </button>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>

      <div className="card">
        <div className="section-head">
          <label className="check-item">
            <input type="checkbox" checked={onlyUnread} onChange={(e) => setOnlyUnread(e.target.checked)} /> Unread only
          </label>
          {!!data?.unread && (
            <button type="button" className="link-btn" onClick={readAll}>
              Mark all read ({data.unread})
            </button>
          )}
        </div>
        {data?.items.length === 0 && <p className="muted">No notifications.</p>}
        <ul className="notice-list">
          {data?.items.map((n) => (
            <li key={n.id} className={n.readAt ? '' : 'unread'}>
              <button type="button" onClick={() => openItem(n)}>
                <span className="bell-title">{n.title}</span>
                <span className="bell-body">{n.body}</span>
                <span className="muted small">{formatDateTime(n.createdAt)}</span>
              </button>
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}
