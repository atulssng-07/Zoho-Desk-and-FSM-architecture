/**
 * App frame: collapsible left sidebar (logo, modules by permission) and a slim top bar
 * (breadcrumb, global search, Quick Create, notifications, user menu).
 */
import {
  BarChart3,
  Briefcase,
  Building2,
  CalendarDays,
  Car,
  ChevronDown,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight,
  ClipboardList,
  HardDrive,
  HardHat,
  LayoutDashboard,
  LogOut,
  Map as MapIcon,
  MapPin,
  Menu,
  Plus,
  Search,
  Settings,
  User as UserIcon,
  UserCheck,
  X,
  type LucideIcon,
  FileCheck2,
  PhoneCall,
  ScanBarcode, MessageSquareHeart, FolderKanban } from 'lucide-react';
import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { Link, NavLink, useLocation, useNavigate } from 'react-router';
import { api, type User } from '../api';
import { homeFor, useAuth } from '../App';
import { crumbsFor } from '../nav/routeMeta';
import { GuideProvider, PageNav } from './PageNav';
import { Logo, useBranding } from '../branding';
import { SETTINGS_SECTIONS } from '../pages/settings/sections';
import { Bell } from './Bell';

type Item = { to: string; label: string; icon: LucideIcon; show: (u: User) => boolean; end?: boolean };
type Group = { title: string; items: Item[] };

const read = (u: User, d: keyof User['perms']) => !!u.perms[d]?.read;
const GROUPS: Group[] = [
  {
    title: 'Service',
    items: [
      { to: '/home', label: 'Dashboard', icon: LayoutDashboard, show: (u) => !u.engineerId && homeFor(u) === '/home' },
      { to: '/my-jobs', label: 'My Jobs', icon: Briefcase, show: (u) => !!u.engineerId },
      { to: '/tickets', label: 'Work Orders', icon: ClipboardList, show: (u) => read(u, 'Ticket') },
      { to: '/service-reports', label: 'Service Reports', icon: FileCheck2, show: (u) => read(u, 'Service Report') },
      { to: '/projects', label: 'Projects', icon: FolderKanban, show: (u) => read(u, 'Project') },
      { to: '/feedback', label: 'Customer Feedback', icon: MessageSquareHeart, show: (u) => read(u, 'Customer Feedback') },
      { to: '/serials', label: 'Serial Numbers', icon: ScanBarcode, show: (u) => read(u, 'Serial Number') },
      { to: '/planner', label: 'Call Planner', icon: CalendarDays, show: (u) => read(u, 'Service Call') && (u.perms['Service Call']!.read === 'all' || !u.engineerId) },
    ],
  },
  {
    title: 'Customers',
    items: [
      { to: '/customers', label: 'Customers', icon: Building2, show: (u) => read(u, 'Customer'), end: false },
      { to: '/sites', label: 'Sites', icon: MapPin, show: (u) => read(u, 'Site') },
      { to: '/assets', label: 'Assets', icon: HardDrive, show: (u) => read(u, 'Asset') },
    ],
  },
  {
    title: 'Field',
    items: [
      { to: '/engineers', label: 'Engineers', icon: HardHat, show: (u) => read(u, 'Engineer') },
      { to: '/live', label: 'Live Map', icon: MapIcon, show: (u) => read(u, 'Live Location') },
      { to: '/lystloc', label: 'Attendance', icon: UserCheck, show: (u) => read(u, 'Attendance') },
      { to: '/performance', label: 'Performance', icon: BarChart3, show: (u) => read(u, 'Engineer Performance') && !u.engineerId },
      { to: '/travel', label: 'Travel', icon: Car, show: (u) => read(u, 'Travel Allowance') },
    ],
  },
];

export function canSeeSettingsLink(u: User, l: { doc?: keyof User['perms']; action?: keyof NonNullable<User['perms'][keyof User['perms']]>; adminOnly?: boolean }) {
  if (u.isAdmin) return true;
  if (l.adminOnly) return false;
  if (!l.doc) return false;
  return !!u.perms[l.doc]?.[l.action ?? 'read'];
}

export function canSeeSettings(u: User) {
  return u.isAdmin || SETTINGS_SECTIONS.some((s) => s.links.some((l) => canSeeSettingsLink(u, l)));
}

const LS_KEY = 'hdp.sidebar.collapsed';
function readCollapsed() {
  try {
    return localStorage.getItem(LS_KEY) === '1';
  } catch {
    return false;
  }
}

const CALL_SUBMENU: { to: string; label: string; end?: boolean; adminOnly?: boolean }[] = [
  { to: '/call-management', label: 'Dashboard', end: true },
  { to: '/call-management/workspace', label: 'My Workspace' },
  { to: '/call-management/logs', label: 'Call Logs' },
  { to: '/call-management/missed', label: 'Missed Calls' },
  { to: '/call-management/follow-ups', label: 'Follow-ups' },
  { to: '/call-management/matching', label: 'Customer Matching' },
  { to: '/call-management/mappings', label: 'User Mapping', adminOnly: true },
  { to: '/call-management/status', label: 'Integration Status', adminOnly: true },
];

export function Shell({ children }: { children: ReactNode }) {
  const { user, setUser } = useAuth();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [collapsed, setCollapsed] = useState(readCollapsed);
  const [mobileOpen, setMobileOpen] = useState(false);
  const inCalls = pathname === '/call-management' || pathname.startsWith('/call-management/');
  const [callsOpen, setCallsOpen] = useState(inCalls);
  useEffect(() => { if (inCalls) setCallsOpen(true); }, [inCalls]);
  useEffect(() => setMobileOpen(false), [pathname]);

  const toggle = () =>
    setCollapsed((c) => {
      try {
        localStorage.setItem(LS_KEY, c ? '0' : '1');
      } catch {
        /* private mode: just not remembered */
      }
      return !c;
    });
  const logout = async () => {
    await api('POST', '/auth/logout').catch(() => undefined);
    setUser(null);
    navigate('/login');
  };

  if (!user) return <main className="login-page">{children}</main>;
  const groups = GROUPS.map((g) => ({ ...g, items: g.items.filter((i) => i.show(user)) })).filter(
    (g) => g.items.length > 0 || (g.title === 'Service' && read(user, 'Call Management')),
  );

  return (
    <GuideProvider user={user}>
    <div className={`shell${collapsed ? ' collapsed' : ''}${mobileOpen ? ' mobile-open' : ''}`}>
      <aside className="sidebar" aria-label="Main menu">
        <Link to={homeFor(user)} className="sidebar-brand" title="Home">
          <Logo dark height={collapsed ? 30 : 26} compact={collapsed} />
        </Link>
        <nav className="sidebar-nav">
          {groups.map((g) => (
            <div key={g.title} className="sidebar-group">
              {!collapsed && <div className="sidebar-title">{g.title}</div>}
              {g.items.map((i) => (
                <NavLink key={i.to} to={i.to} end={i.end ?? false} title={collapsed ? i.label : undefined}>
                  <i.icon size={18} strokeWidth={1.8} aria-hidden="true" />
                  <span>{i.to === '/tickets' && user.perms.Ticket?.read === 'own' ? 'My Work Orders' : i.label}</span>
                </NavLink>
              ))}
              {g.title === 'Service' && read(user, 'Call Management') && (
                <div className="sidebar-expand">
                  <button
                    type="button"
                    className={`sidebar-parent${inCalls ? ' active-parent' : ''}`}
                    aria-expanded={callsOpen}
                    title={collapsed ? 'Call Management' : undefined}
                    onClick={() => (collapsed ? navigate('/call-management') : setCallsOpen((o) => !o))}
                  >
                    <PhoneCall size={18} strokeWidth={1.8} aria-hidden="true" />
                    <span>Call Management</span>
                    {!collapsed && (callsOpen ? <ChevronDown size={15} className="sidebar-chevron" aria-hidden="true" /> : <ChevronRight size={15} className="sidebar-chevron" aria-hidden="true" />)}
                  </button>
                  {!collapsed && callsOpen && (
                    <div className="sidebar-subnav" role="group" aria-label="Call Management submenu">
                      {CALL_SUBMENU.filter((s) => !s.adminOnly || user.isAdmin).map((s) => (
                        <NavLink key={s.to} to={s.to} end={s.end ?? false}>
                          <span>{s.label}</span>
                        </NavLink>
                      ))}
                    </div>
                  )}
                </div>
              )}
            </div>
          ))}
          {canSeeSettings(user) && (
            <div className="sidebar-group">
              {!collapsed && <div className="sidebar-title">Admin</div>}
              <NavLink to="/settings" className={() => (pathname === '/settings' || pathname.startsWith('/settings/') || crumbsFor(pathname, {}).crumbs[0]?.to === '/settings' ? 'active' : '')} title={collapsed ? 'Settings' : undefined}>
                <Settings size={18} strokeWidth={1.8} aria-hidden="true" />
                <span>Settings</span>
              </NavLink>
            </div>
          )}
        </nav>
        <button type="button" className="nav-collapse" onClick={toggle} aria-label={collapsed ? 'Expand menu' : 'Collapse menu'} title={collapsed ? 'Expand menu' : 'Collapse menu'}>
          {collapsed ? <ChevronsRight size={18} /> : <ChevronsLeft size={18} />}
          {!collapsed && <span>Collapse</span>}
        </button>
      </aside>
      {mobileOpen && <div className="sidebar-scrim" onClick={() => setMobileOpen(false)} aria-hidden="true" />}
      <div className="shell-main">
        <header className="appbar">
          <button type="button" className="appbar-icon mobile-only" onClick={() => setMobileOpen(!mobileOpen)} aria-label="Open menu">
            {mobileOpen ? <X size={20} /> : <Menu size={20} />}
          </button>
          <span className="appbar-spacer" />
          <GlobalSearch />
          <QuickCreate user={user} />
          <Bell />
          <UserMenu user={user} onLogout={logout} />
        </header>
        <main className="container">
          <PageNav />
          {children}
        </main>
      </div>
    </div>
    </GuideProvider>
  );
}

// ---- Global search ------------------------------------------------------------------------

type Hit = { kind: string; id: number; title: string; sub: string; to: string };
type Group2 = { kind: string; label: string; hits: Hit[] };

function GlobalSearch() {
  const navigate = useNavigate();
  const [q, setQ] = useState('');
  const [groups, setGroups] = useState<Group2[]>([]);
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLDivElement>(null);
  const flat = groups.flatMap((g) => g.hits);

  useEffect(() => {
    const t = q.trim();
    if (t.length < 2) {
      setGroups([]);
      return;
    }
    setBusy(true);
    const id = setTimeout(() => {
      api<{ q: string; groups: Group2[] }>('GET', `/search?q=${encodeURIComponent(t)}`)
        .then((r) => {
          setGroups(r.groups);
          setActive(0);
        })
        .catch(() => setGroups([]))
        .finally(() => setBusy(false));
    }, 250);
    return () => clearTimeout(id);
  }, [q]);

  // "/" jumps to search (not while typing somewhere else)
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const el = e.target as HTMLElement;
      if (e.key === '/' && !['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName) && !el.isContentEditable) {
        e.preventDefault();
        input.current?.focus();
      }
    };
    const onClick = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    window.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      window.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, []);

  const go = useCallback(
    (h: Hit) => {
      setOpen(false);
      setQ('');
      navigate(h.to);
    },
    [navigate],
  );
  const onKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'ArrowDown') (e.preventDefault(), setActive((a) => Math.min(a + 1, flat.length - 1)));
    else if (e.key === 'ArrowUp') (e.preventDefault(), setActive((a) => Math.max(a - 1, 0)));
    else if (e.key === 'Enter' && flat[active]) (e.preventDefault(), go(flat[active]));
    else if (e.key === 'Escape') (setOpen(false), input.current?.blur());
  };
  let n = -1;
  return (
    <div className="gsearch" ref={box}>
      <Search size={16} className="gsearch-icon" aria-hidden="true" />
      <input
        ref={input}
        type="search"
        value={q}
        placeholder="Search work orders, customers, sites, assets…  ( / )"
        aria-label="Search everything"
        onChange={(e) => (setQ(e.target.value), setOpen(true))}
        onFocus={() => setOpen(true)}
        onKeyDown={onKeyDown}
      />
      {open && q.trim().length >= 2 && (
        <div className="gsearch-panel" role="listbox">
          {busy && !groups.length && <div className="gsearch-empty">Searching…</div>}
          {!busy && !groups.length && <div className="gsearch-empty">Nothing found for “{q.trim()}”.</div>}
          {groups.map((g) => (
            <div key={g.kind} className="gsearch-group">
              <div className="gsearch-label">{g.label}</div>
              {g.hits.map((h) => {
                n++;
                const i = n;
                return (
                  <button key={`${h.kind}-${h.id}`} type="button" role="option" aria-selected={i === active} className={i === active ? 'active' : ''} onMouseEnter={() => setActive(i)} onClick={() => go(h)}>
                    <span className="gsearch-title">{h.title}</span>
                    {h.sub && <span className="gsearch-sub">{h.sub}</span>}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- Quick Create ---------------------------------------------------------------------------

function QuickCreate({ user }: { user: User }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    const onClick = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);
  const items = [
    { to: '/tickets/new', label: 'Work Order', hint: 'Log a customer complaint or request', ok: !!user.perms.Ticket?.create },
    { to: '/calls/new', label: 'Service visit', hint: 'PM, installation, survey…', ok: !!user.perms['Service Call']?.create && !user.engineerId },
    { to: '/engineers/new', label: 'Engineer', hint: 'Add a field engineer', ok: !!user.perms.Engineer?.create },
  ].filter((i) => i.ok);
  if (!items.length) return null;
  return (
    <div className="qcreate" ref={box}>
      <button type="button" className="btn btn-small qcreate-btn" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu">
        <Plus size={16} aria-hidden="true" /> <span className="hide-sm">New</span>
      </button>
      {open && (
        <div className="menu-panel" role="menu">
          {items.map((i) => (
            <Link key={i.to} to={i.to} role="menuitem">
              <b>{i.label}</b>
              <small>{i.hint}</small>
            </Link>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- User menu --------------------------------------------------------------------------------

function UserMenu({ user, onLogout }: { user: User; onLogout: () => void }) {
  const [open, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const { pathname } = useLocation();
  const { branding } = useBranding();
  useEffect(() => setOpen(false), [pathname]);
  useEffect(() => {
    const onClick = (e: MouseEvent) => box.current && !box.current.contains(e.target as Node) && setOpen(false);
    document.addEventListener('mousedown', onClick);
    return () => document.removeEventListener('mousedown', onClick);
  }, []);
  const name = user.fullName || user.username;
  const initials = name
    .split(/\s+/)
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();
  return (
    <div className="umenu" ref={box}>
      <button type="button" className="umenu-btn" onClick={() => setOpen(!open)} aria-expanded={open} aria-haspopup="menu" title={name}>
        <span className="avatar">{initials}</span>
        <span className="umenu-name hide-sm">{name}</span>
        <ChevronDown size={14} aria-hidden="true" className="hide-sm" />
      </button>
      {open && (
        <div className="menu-panel right" role="menu">
          <div className="menu-head">
            <b>{name}</b>
            <small>{user.roles.join(', ')}</small>
            <small>{branding.companyName}</small>
          </div>
          <Link to="/account" role="menuitem">
            <UserIcon size={15} aria-hidden="true" /> My account
          </Link>
          {canSeeSettings(user) && (
            <Link to="/settings" role="menuitem">
              <Settings size={15} aria-hidden="true" /> Settings
            </Link>
          )}
          <button type="button" role="menuitem" onClick={onLogout}>
            <LogOut size={15} aria-hidden="true" /> Log out
          </button>
        </div>
      )}
    </div>
  );
}
