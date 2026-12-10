/** Bell in the top bar: unread count, latest notifications, opens the linked page. */
import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router';
import { api, formatDateTime } from '../api';

export type NoticeRow = { id: number; kind: string; title: string; body: string; link: string; readAt: string | null; createdAt: string };

export function Bell() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [items, setItems] = useState<NoticeRow[]>([]);
  const box = useRef<HTMLDivElement>(null);

  const load = useCallback(() => {
    api<{ unread: number; items: NoticeRow[] }>('GET', '/notifications?limit=12')
      .then((r) => {
        setUnread((old) => {
          // Show the new count in the browser tab title too
          document.title = r.unread ? `(${r.unread}) HelpDesk Pro` : 'HelpDesk Pro';
          return r.unread !== old ? r.unread : old;
        });
        setItems(r.items);
      })
      .catch(() => undefined);
  }, []);

  useEffect(() => {
    load();
    const t = window.setInterval(load, 30_000);
    const onFocus = () => load();
    window.addEventListener('focus', onFocus);
    // The service worker tells open windows when a push arrives, and which page to open on tap
    const onMessage = (e: MessageEvent) => {
      if (e.data?.type === 'notification') load();
      if (e.data?.type === 'open' && typeof e.data.link === 'string') navigate(e.data.link);
    };
    navigator.serviceWorker?.addEventListener('message', onMessage);
    return () => {
      window.clearInterval(t);
      window.removeEventListener('focus', onFocus);
      navigator.serviceWorker?.removeEventListener('message', onMessage);
    };
  }, [load, navigate]);

  useEffect(() => {
    const close = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', close);
    return () => document.removeEventListener('mousedown', close);
  }, []);

  const openItem = async (n: NoticeRow) => {
    setOpen(false);
    if (!n.readAt) await api('POST', '/notifications/read', { ids: [n.id] }).catch(() => undefined);
    load();
    navigate(n.link || '/notifications');
  };
  const readAll = async () => {
    await api('POST', '/notifications/read', { all: true }).catch(() => undefined);
    load();
  };

  return (
    <div className="bell" ref={box}>
      <button type="button" className="bell-btn" aria-label={`Notifications, ${unread} unread`} onClick={() => { setOpen(!open); if (!open) load(); }}>
        <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true">
          <path fill="currentColor" d="M12 22a2.5 2.5 0 0 0 2.45-2h-4.9A2.5 2.5 0 0 0 12 22Zm7-6V11a7 7 0 0 0-5.5-6.84V3.5a1.5 1.5 0 0 0-3 0v.66A7 7 0 0 0 5 11v5l-2 2v1h18v-1l-2-2Z" />
        </svg>
        {unread > 0 && <span className="bell-count">{unread > 99 ? '99+' : unread}</span>}
      </button>
      {open && (
        <div className="bell-panel" role="dialog" aria-label="Notifications">
          <div className="bell-head">
            <b>Notifications</b>
            {unread > 0 && (
              <button type="button" className="link-btn small" onClick={readAll}>
                Mark all read
              </button>
            )}
          </div>
          {items.length === 0 && <p className="muted small" style={{ padding: 12 }}>Nothing yet.</p>}
          <ul>
            {items.map((n) => (
              <li key={n.id} className={n.readAt ? '' : 'unread'}>
                <button type="button" onClick={() => openItem(n)}>
                  <span className="bell-title">{n.title}</span>
                  <span className="bell-body">{n.body}</span>
                  <span className="muted small">{formatDateTime(n.createdAt)}</span>
                </button>
              </li>
            ))}
          </ul>
          <div className="bell-foot">
            <Link to="/notifications" onClick={() => setOpen(false)}>
              All notifications &amp; phone setup
            </Link>
          </div>
        </div>
      )}
    </div>
  );
}
