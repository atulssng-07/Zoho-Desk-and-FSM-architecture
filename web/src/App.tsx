import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router';
import { api, type Permission, type User } from './api';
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

/** Does the logged-in user's role allow this? (The server checks again.) */
export const useCan = (permission: Permission) => !!useAuth().user?.permissions.includes(permission);

/** Shows its children only to roles that have the permission. */
export function Can({ perm, children }: { perm: Permission; children: ReactNode }) {
  return useCan(perm) ? <>{children}</> : null;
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
              <NavLink to="/tickets">{user.role === 'Engineer' ? 'My Tickets' : 'Tickets'}</NavLink>
              {user.role !== 'Engineer' && (
                <>
                  <NavLink to="/customers" end={false}>
                    Customers
                  </NavLink>
                  <NavLink to="/sites">All Sites</NavLink>
                  <NavLink to="/assets">All Assets</NavLink>
                  <NavLink to="/engineers">Engineers</NavLink>
                  <NavLink to="/ticket-categories">Categories</NavLink>
                  <NavLink to="/sla">SLA</NavLink>
                </>
              )}
              {user.isAdmin && <NavLink to="/users">Users</NavLink>}
            </nav>
            <span className="spacer" />
            <div className="user">
              <Link to="/account" className="user-link" title="My account / change password">
                {user.fullName || user.username}
                <span className="role-tag">{user.role}</span>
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
          </Route>
          <Route path="/sites" element={page(<SiteList />)} />
          <Route path="/assets" element={page(<AssetList />)} />
          <Route path="/engineers" element={page(<EngineerList />)} />
          <Route path="/engineers/new" element={page(<EngineerForm />)} />
          <Route path="/engineers/:engineerId/edit" element={page(<EngineerForm />)} />
          <Route path="/skills" element={page(<SkillList />)} />
          <Route path="/account" element={page(<Account />)} />
          <Route path="/users" element={page(<UserList />)} />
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
          <Route path="*" element={<Navigate to="/tickets" replace />} />
        </Routes>
      </Layout>
    </AuthContext.Provider>
  );
}
