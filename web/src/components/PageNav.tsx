/**
 * Global page navigation and help, shown above every page:
 *   [← Back]  Home › Customers › ABC School › Dashboard              (?)
 *   ┌ ℹ Customer Management Guide ……………………………… [–] [×] ┐
 *
 * BreadcrumbNavigation / BackNavigationButton read the central route map (nav/routeMeta.ts).
 * ModuleInstructionBox shows the page's guide; each user's expanded / collapsed / hidden choice is
 * saved on the server (per user), so it follows them to other devices and sessions.
 */
import { createPortal } from 'react-dom';
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router';
import { ArrowLeft, ChevronDown, ChevronRight, HelpCircle, Home, Info, X } from 'lucide-react';
import { api, type User } from '../api';
import { homeFor, useAuth } from '../App';
import { crumbsFor, findNode, type Crumb } from '../nav/routeMeta';

// ---- Guides context (loaded once per login) ----

type Guide = { title: string; summary: string; steps: string[]; notes: string[]; version: number };
type GuideState = 'expanded' | 'collapsed' | 'dismissed';
type GuidesData = { enabled: boolean; defaultState: 'expanded' | 'collapsed'; guides: Record<string, Guide>; prefs: Record<string, { state: GuideState; version: number }> };
type Ctx = { data: GuidesData | null; setState: (key: string, state: GuideState) => void; reload: () => void; actionsEl: HTMLElement | null; setActionsEl: (el: HTMLElement | null) => void };
const GuideCtx = createContext<Ctx>({ data: null, setState: () => undefined, reload: () => undefined, actionsEl: null, setActionsEl: () => undefined });
export const useGuides = () => useContext(GuideCtx);

export function GuideProvider({ user, children }: { user: User | null; children: ReactNode }) {
  const [data, setData] = useState<GuidesData | null>(null);
  const [actionsEl, setActionsEl] = useState<HTMLElement | null>(null);
  const reload = useCallback(() => {
    if (!user) return setData(null);
    api<GuidesData>('GET', '/guides')
      .then(setData)
      .catch(() => setData(null));
  }, [user]);
  useEffect(() => reload(), [reload, user?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  const setState = useCallback((key: string, state: GuideState) => {
    setData((d) => (d ? { ...d, prefs: { ...d.prefs, [key]: { state, version: d.guides[key]?.version ?? 1 } } } : d));
    void api('PUT', `/guides/prefs/${key}`, { state }).catch(() => undefined);
  }, []);
  return <GuideCtx.Provider value={{ data, setState, reload, actionsEl, setActionsEl }}>{children}</GuideCtx.Provider>;
}

/** Where a page's main actions (+ New, Export, Sync…) appear: right end of the breadcrumb row. */
function PageActionsSlot() {
  const { setActionsEl } = useGuides();
  return <div className="pn-actions" ref={setActionsEl} />;
}

/** Puts a page's main action buttons in the standard header position (breadcrumb row, right). */
export function PageActions({ children }: { children: ReactNode }) {
  const { actionsEl } = useGuides();
  if (!actionsEl) return <div className="page-actions-right">{children}</div>;
  return createPortal(<>{children}</>, actionsEl);
}

/** The state a guide shows in for this user: their own choice, else the administrator's default. */
function stateOf(d: GuidesData, key: string): GuideState {
  const p = d.prefs[key];
  const v = d.guides[key]?.version ?? 1;
  if (p?.state === 'dismissed' && p.version < v) return d.defaultState; // important change: show again
  return p?.state ?? d.defaultState;
}

// ---- Record names for the breadcrumb (cached for the session) ----

const nameCache = new Map<string, string | null>();

function useRecordNames(pathname: string) {
  const [, bump] = useState(0);
  const { kinds } = crumbsFor(pathname, {});
  const key = Object.entries(kinds)
    .map(([k, id]) => `${k}=${id}`)
    .sort()
    .join('&');
  useEffect(() => {
    const missing = Object.entries(kinds).filter(([k, id]) => !nameCache.has(`${k}:${id}`));
    if (!missing.length) return;
    let live = true;
    api<Record<string, string | null>>('GET', `/nav-names?${missing.map(([k, id]) => `${k}=${id}`).join('&')}`)
      .then((r) => {
        for (const [k, id] of missing) nameCache.set(`${k}:${id}`, r[k] ?? null);
        if (live) bump((x) => x + 1);
      })
      .catch(() => {
        for (const [k, id] of missing) nameCache.set(`${k}:${id}`, null);
        if (live) bump((x) => x + 1);
      });
    return () => {
      live = false;
    };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return Object.fromEntries(nameCache);
}
/** Forget a record's name (after renaming it). */
export const forgetName = (kind: string, id: number | string) => nameCache.delete(`${kind}:${id}`);

// ---- Breadcrumb + Back ----

const canOpen = (u: User, c: Crumb) => !c.doc || u.isAdmin || !!u.perms[c.doc]?.read;

/** Last search / filters used on each page this session, so a fallback Back keeps them. */
const SEARCH_KEY = (path: string) => `hdp.search:${path}`;
function rememberSearch(path: string, search: string) {
  try {
    sessionStorage.setItem(SEARCH_KEY(path), search);
  } catch {
    /* private mode */
  }
}
function withLastSearch(path: string) {
  try {
    return `${path}${sessionStorage.getItem(SEARCH_KEY(path)) ?? ''}`;
  } catch {
    return path;
  }
}

export function BackNavigationButton({ fallback }: { fallback: string | null }) {
  const navigate = useNavigate();
  // React Router counts entries it made: idx > 0 means the previous page is in this app
  const idx = (window.history.state as { idx?: number } | null)?.idx ?? 0;
  if (idx <= 0 && !fallback) return null;
  return (
    <button
      type="button"
      className="pn-back"
      onClick={() => (idx > 0 ? navigate(-1) : navigate(withLastSearch(fallback!)))}
      title={idx > 0 ? 'Back to the previous page' : 'Back'}
    >
      <ArrowLeft size={15} aria-hidden /> <span>Back</span>
    </button>
  );
}

export function BreadcrumbNavigation({ crumbs, user }: { crumbs: Crumb[]; user: User }) {
  return (
    <nav className="pn-crumbs" aria-label="Breadcrumb">
      <ol>
        <li>
          <Link to={homeFor(user)} className="pn-home" aria-label="Home" title="Home">
            <Home size={14} />
          </Link>
        </li>
        {crumbs.map((c, i) => {
          const last = i === crumbs.length - 1;
          return (
            <li key={`${c.to}-${i}`}>
              <ChevronRight size={13} className="pn-sep" aria-hidden />
              {last ? (
                <span aria-current="page" className={`pn-current${c.pending ? ' pn-pending' : ''}`}>
                  {c.label}
                </span>
              ) : canOpen(user, c) ? (
                <Link to={c.to} className={c.pending ? 'pn-pending' : undefined}>
                  {c.label}
                </Link>
              ) : (
                <span className="pn-plain">{c.label}</span>
              )}
            </li>
          );
        })}
      </ol>
    </nav>
  );
}

// ---- Module guide box ----

export function ModuleInstructionBox({ guideKey, preview }: { guideKey: string; preview?: Guide & { state?: GuideState } }) {
  const { data, setState } = useGuides();
  const guide = preview ?? data?.guides[guideKey];
  const [state, setLocal] = useState<GuideState | null>(null);
  const current: GuideState = preview ? (state ?? preview.state ?? 'expanded') : data ? stateOf(data, guideKey) : 'collapsed';
  if (!guide || (!preview && (!data?.enabled || current === 'dismissed'))) return null;
  const set = (s: GuideState) => (preview ? setLocal(s) : setState(guideKey, s));
  if (preview && current === 'dismissed')
    return (
      <p className="hint small">
        Hidden. Users reopen it with the <HelpCircle size={13} /> icon.{' '}
        <button type="button" className="link-btn small" onClick={() => set('expanded')}>
          Show again
        </button>
      </p>
    );
  const open = current === 'expanded';
  const id = `guide-${guideKey}`;
  return (
    <section className={`mig${open ? ' open' : ''}`} aria-label={guide.title}>
      <div className="mig-bar">
        <button type="button" className="mig-toggle" aria-expanded={open} aria-controls={id} onClick={() => set(open ? 'collapsed' : 'expanded')}>
          <Info size={16} className="mig-ico" aria-hidden />
          <span className="mig-title">{guide.title}</span>
          {!open && <span className="mig-hint">– click to view guide</span>}
          <ChevronDown size={16} className="mig-chev" aria-hidden />
        </button>
        <button type="button" className="mig-close" onClick={() => set('dismissed')} aria-label="Hide this guide" title="Hide (reopen with the ? icon)">
          <X size={15} />
        </button>
      </div>
      <div className="mig-body" id={id} hidden={!open}>
        <p className="mig-summary">{guide.summary}</p>
        {guide.steps.length > 0 && (
          <ol className="mig-steps">
            {guide.steps.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ol>
        )}
        {guide.notes.length > 0 && (
          <ul className="mig-notes">
            {guide.notes.map((s, i) => (
              <li key={i}>{s}</li>
            ))}
          </ul>
        )}
      </div>
    </section>
  );
}

/** The (?) icon: reopens a hidden guide, or opens a collapsed one. */
function GuideReopen({ guideKey }: { guideKey: string }) {
  const { data, setState } = useGuides();
  if (!data?.enabled || !data.guides[guideKey]) return null;
  if (stateOf(data, guideKey) !== 'dismissed') return null;
  return (
    <button type="button" className="pn-help" onClick={() => setState(guideKey, 'expanded')} title="Show the module guide" aria-label="Show the module guide">
      <HelpCircle size={17} />
    </button>
  );
}

/** Everything above the page: Back, breadcrumb, (?) and the guide. Rendered once by the Shell. */
export function PageNav() {
  const { user } = useAuth();
  const { pathname, search } = useLocation();
  const names = useRecordNames(pathname);
  const info = useMemo(() => crumbsFor(pathname, names), [pathname, names]);
  useEffect(() => rememberSearch(pathname, search), [pathname, search]);
  if (!user || !findNode(pathname)) return null;
  const home = homeFor(user);
  // Opened directly: Back goes to the parent page (or Home for a top-level module)
  const parent = info.crumbs.length > 1 ? info.crumbs[info.crumbs.length - 2]!.to : pathname === home ? null : home;
  return (
    <>
      <div className="pn">
        <BackNavigationButton fallback={parent} />
        <BreadcrumbNavigation crumbs={info.crumbs} user={user} />
        {info.guide && <GuideReopen guideKey={info.guide} />}
        <PageActionsSlot />
      </div>
      {info.guide && <ModuleInstructionBox guideKey={info.guide} />}
    </>
  );
}
