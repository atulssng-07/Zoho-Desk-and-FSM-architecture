import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router';
import { api, type Action, type Doctype, type User } from './api';
import { RolePermissions } from './pages/RolePermissions';
import { Bell } from './components/Bell';
import { MyJobs } from './pages/MyJobs';
import { Notifications } from './pages/Notifications';
import { CallDetail } from './pages/calls/CallDetail';
import { CallForm } from './pages/calls/CallForm';
import { CallPlanner } from './pages/calls/CallPlanner';
import { RateCard } from './pages/calls/RateCard';
import { SyncLog } from './pages/SyncLog';
import { DropdownOptions } from './pages/DropdownOptions';
import { LiveMap } from './pages/LiveMap';
import { CustomerComms } from './pages/customer/CustomerComms';
import { Home } from './pages/Home';
import { EngineerAnalytics, PerformanceSettings, PerformanceView } from './pages/performance/Performance';
import { LystlocAttendance, LystlocCustomers, LystlocStaff } from './pages/lystloc/Lystloc';
import { AssignEngineer } from './pages/tickets/AssignEngineer';
import { ZoneList } from './pages/ZoneList';
import { TravelAllowance } from './pages/TravelAllowance';
import { Account } from './pages/Account';
import { UserList } from './pages/UserList';
import { AssetForm } from './pages/AssetForm';
import { AssetList } from './pages/AssetList';
import { ContactForm } from './pages/ContactForm';
import { EngineerForm } from './pages/EngineerForm';
import { EngineerList } from './pages/EngineerList';
import { SkillList } from './pages/SkillList';
import { CustomerTickets } from './pages/customer/CustomerTickets';
import { TicketDetail } from './pages/tickets/TicketDetail';
import { TicketForm } from './pages/tickets/TicketForm';
import { TicketList } from './pages/tickets/TicketList';
import { SlaCalendar } from './pages/SlaCalendar';
import { SlaPolicyForm } from './pages/SlaPolicyForm';
import { SlaPolicyList } from './pages/SlaPolicyList';
import { TicketCategoryForm } from './pages/TicketCategoryForm';
import { TicketCategoryList } from './pages/TicketCategoryList';
import { AmcForm } from './pages/customer/AmcForm';
import { CustomerAmc } from './pages/customer/CustomerAmc';
import { CustomerAssets } from './pages/customer/CustomerAssets';
import { CustomerLayout } from './pages/customer/CustomerLayout';
import { CustomerOverview } from './pages/customer/CustomerOverview';
import { CustomerSites } from './pages/customer/CustomerSites';
import { CustomerList } from './pages/CustomerList';
import { Login } from './pages/Login';
import { SiteForm } from './pages/SiteForm';
import { SiteList } from './pages/SiteList';

// ---- Logged-in user ------------------------------------------------------

type Auth = { user: User | null; setUser: (u: User | null) => void };
const AuthContext = createContext<Auth>({ user: null, setUser: () => undefined });
export const useAuth = () => useContext(AuthContext);

/** Where a user lands after login: engineers on My Jobs, others on Tickets / Call Planner. */
export function homeFor(user: User | null) {
  if (!user) return '/login';
  if (user.engineerId) return '/my-jobs';
  // Dashboards: anyone who reads calls, tickets, AMC or engineers
  if (user.perms.Ticket?.read || user.perms['Service Call']?.read || user.perms['AMC Contract']?.read || user.perms.Engineer?.read) return '/home';
  if (user.perms['Service Call']?.read) return '/planner';
  if (user.perms.Customer?.read) return '/customers';
  return '/account';
}

/** Do the user's roles allow this action on this document type? (The server checks again.) */
export const useCan = (doc: Doctype, action: Action) => !!useAuth().user?.perms[doc]?.[action];

/** Shows its children only when the user's roles allow the action. */
export function Can({ doc, action, children }: { doc: Doctype; action: Action; children: ReactNode }) {
  return useCan(doc, action) ? <>{children}</> : null;
}

// ---- Flash messages (shown once, after a redirect) -------------------------

export type Flash = { type: 'success' | 'error'; text: string };

/** Go to a page and show a one-time message there. */
export function useGoWithFlash() {
  const navigate = useNavigate();
  return useCallback((to: string, flash: Flash) => navigate(to, { state: { flash } }), [navigate]);
}

function FlashMessage() {
  const location = useLocation();
  const flash = (location.state as { flash?: Flash } | null)?.flash;
  if (!flash) return null;
  return (
    <div className={`alert ${flash.type === 'error' ? 'alert-error' : 'alert-success'}`} role={flash.type === 'error' ? 'alert' : 'status'}>
      {flash.text}
    </div>
  );
}

/** Setup menu: masters and admin screens, so the top bar stays short. */
const SETUP_LINKS: { to: string; label: string; doc: Doctype }[] = [
  { to: '/zones', label: 'Zones', doc: 'Zone' },
  { to: '/ticket-categories', label: 'Ticket Categories', doc: 'Ticket Category' },
  { to: '/sla', label: 'SLA Policies', doc: 'SLA Policy' },
  { to: '/rate-card', label: 'Rate Card', doc: 'Rate Card' },
  { to: '/options', label: 'Dropdown Options', doc: 'Dropdown Option' },
  { to: '/sync-log', label: 'ERPNext Sync Log', doc: 'Sync Log' },
  { to: '/performance-settings', label: 'Performance & Lystloc', doc: 'Engineer Performance' },
  { to: '/users', label: 'Users', doc: 'User' },
  { to: '/permissions', label: 'Roles & Permissions', doc: 'Role' },
];

function SetupMenu({ user }: { user: User }) {
  const { pathname } = useLocation();
  const links = SETUP_LINKS.filter((l) => user.perms[l.doc]?.read);
  if (!links.length) return null;
  const here = links.some((l) => pathname === l.to || pathname.startsWith(`${l.to}/`));
  return (
    <details className={`setup-menu${here ? ' active' : ''}`} key={pathname}>
      <summary>Setup ▾</summary>
      <div className="setup-panel">
        {links.map((l) => (
          <NavLink key={l.to} to={l.to}>
            {l.label}
          </NavLink>
        ))}
      </div>
    </details>
  );
}

// ---- Page frame ------------------------------------------------------------

function Layout({ children }: { children: ReactNode }) {
  const { user, setUser } = useAuth();
  const navigate = useNavigate();

  const logout = async () => {
    await api('POST', '/auth/logout').catch(() => undefined);
    setUser(null);
    navigate('/login');
  };

  return (
    <>
      <header className="topbar">
        <Link to="/tickets" className="brand">
          HelpDesk Pro
        </Link>
        {user && (
          <>
            <nav>
              {!user.engineerId && homeFor(user) === '/home' && <NavLink to="/home">Home</NavLink>}
              {user.perms.Ticket?.read && <NavLink to="/tickets">{user.perms.Ticket.read === 'own' ? 'My Tickets' : 'Tickets'}</NavLink>}
              {user.engineerId && <NavLink to="/my-jobs">My Jobs</NavLink>}
              {user.perms['Service Call']?.read && (user.perms['Service Call'].read === 'all' || !user.engineerId) && <NavLink to="/planner">Call Planner</NavLink>}
              {user.perms.Customer?.read && (
                <NavLink to="/customers" end={false}>
                  Customers
                </NavLink>
              )}
              {user.perms.Site?.read && <NavLink to="/sites">Sites</NavLink>}
              {user.perms.Asset?.read && <NavLink to="/assets">Assets</NavLink>}
              {user.perms.Engineer?.read && <NavLink to="/engineers">Engineers</NavLink>}
              {user.perms['Live Location']?.read && <NavLink to="/live">Live Map</NavLink>}
              {user.perms['Travel Allowance']?.read && <NavLink to="/travel">{user.perms['Travel Allowance'].read === 'own' ? 'My Travel' : 'Travel'}</NavLink>}
            </nav>
            <SetupMenu user={user} />
            <span className="spacer" />
            <Bell />
            <div className="user">
              <Link to="/account" className="user-link" title="My account / change password">
                {user.fullName || user.username}
                <span className="role-tag">{user.roles.length > 1 ? `${user.roles.length} roles` : user.roles[0]}</span>
              </Link>
              <button type="button" onClick={logout}>
                Log out
              </button>
            </div>
          </>
        )}
      </header>
      <main className="container">
        <FlashMessage />
        {children}
      </main>
    </>
  );
}

function RequireLogin({ children }: { children: ReactNode }) {
  const { user } = useAuth();
  const location = useLocation();
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search }} />;
  return <>{children}</>;
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checked, setChecked] = useState(false);

  useEffect(() => {
    api<{ user: User }>('GET', '/auth/me')
      .then((r) => setUser(r.user))
      .catch(() => setUser(null))
      .finally(() => setChecked(true));

    // Any 401 from the API (session expired) sends the user to the login page
    const onLoggedOut = () => setUser(null);
    window.addEventListener('hdp:logged-out', onLoggedOut);
    return () => window.removeEventListener('hdp:logged-out', onLoggedOut);
  }, []);

  if (!checked) return <p className="container loading">Loading…</p>;

  const page = (el: ReactNode) => <RequireLogin>{el}</RequireLogin>;

  return (
    <AuthContext.Provider value={{ user, setUser }}>
      <Layout>
        <Routes>
          <Route path="/login" element={<Login />} />
          <Route path="/customers" element={page(<CustomerList />)} />
          <Route path="/customers/:customerId" element={page(<CustomerLayout />)}>
            <Route index element={<CustomerOverview />} />
            <Route path="contacts/new" element={<ContactForm />} />
            <Route path="contacts/:contactId/edit" element={<ContactForm />} />
            <Route path="sites" element={<CustomerSites />} />
            <Route path="sites/new" element={<SiteForm />} />
            <Route path="sites/:siteId/edit" element={<SiteForm />} />
            <Route path="assets" element={<CustomerAssets />} />
            <Route path="assets/new" element={<AssetForm />} />
            <Route path="assets/:assetId/edit" element={<AssetForm />} />
            <Route path="amc" element={<CustomerAmc />} />
            <Route path="amc/new" element={<AmcForm />} />
            <Route path="amc/:amcId" element={<AmcForm />} />
            <Route path="tickets" element={<CustomerTickets />} />
            <Route path="communications" element={<CustomerComms />} />
          </Route>
          <Route path="/sites" element={page(<SiteList />)} />
          <Route path="/assets" element={page(<AssetList />)} />
          <Route path="/engineers" element={page(<EngineerList />)} />
          <Route path="/engineers/new" element={page(<EngineerForm />)} />
          <Route path="/engineers/:engineerId/edit" element={page(<EngineerForm />)} />
          <Route path="/engineers/:engineerId/performance" element={page(<EngineerAnalytics />)} />
          <Route path="/performance" element={page(<PerformanceView />)} />
          <Route path="/performance-settings" element={page(<PerformanceSettings />)} />
          <Route path="/skills" element={page(<SkillList />)} />
          <Route path="/account" element={page(<Account />)} />
          <Route path="/users" element={page(<UserList />)} />
          <Route path="/permissions" element={page(<RolePermissions />)} />
          <Route path="/planner" element={page(<CallPlanner />)} />
          <Route path="/my-jobs" element={page(<MyJobs />)} />
          <Route path="/notifications" element={page(<Notifications />)} />
          <Route path="/calls/new" element={page(<CallForm />)} />
          <Route path="/calls/:callId" element={page(<CallDetail />)} />
          <Route path="/rate-card" element={page(<RateCard />)} />
          <Route path="/sync-log" element={page(<SyncLog />)} />
          <Route path="/options" element={page(<DropdownOptions />)} />
          <Route path="/live" element={page(<LiveMap />)} />
          <Route path="/lystloc" element={page(<LystlocAttendance />)} />
          <Route path="/lystloc/customers" element={page(<LystlocCustomers />)} />
          <Route path="/lystloc/staff" element={page(<LystlocStaff />)} />
          <Route path="/home" element={page(<Home />)} />
          <Route path="/tickets/:ticketId/assign" element={page(<AssignEngineer />)} />
          <Route path="/zones" element={page(<ZoneList />)} />
          <Route path="/travel" element={page(<TravelAllowance />)} />
          <Route path="/tickets" element={page(<TicketList />)} />
          <Route path="/tickets/new" element={page(<TicketForm />)} />
          <Route path="/tickets/:ticketId" element={page(<TicketDetail />)} />
          <Route path="/tickets/:ticketId/edit" element={page(<TicketForm />)} />
          <Route path="/sla" element={page(<SlaPolicyList />)} />
          <Route path="/sla/new" element={page(<SlaPolicyForm />)} />
          <Route path="/sla/:policyId/edit" element={page(<SlaPolicyForm />)} />
          <Route path="/sla/calendar" element={page(<SlaCalendar />)} />
          <Route path="/ticket-categories" element={page(<TicketCategoryList />)} />
          <Route path="/ticket-categories/new" element={page(<TicketCategoryForm />)} />
          <Route path="/ticket-categories/:categoryId/edit" element={page(<TicketCategoryForm />)} />
          <Route path="*" element={<Navigate to={homeFor(user)} replace />} />
        </Routes>
      </Layout>
    </AuthContext.Provider>
  );
}
