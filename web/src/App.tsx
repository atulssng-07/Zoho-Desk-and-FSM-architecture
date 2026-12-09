import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { Link, Navigate, NavLink, Route, Routes, useLocation, useNavigate } from 'react-router';
import { api, type User } from './api';
import { AssetForm } from './pages/AssetForm';
import { AssetList } from './pages/AssetList';
import { ContactForm } from './pages/ContactForm';
import { CustomerDetail } from './pages/CustomerDetail';
import { CustomerList } from './pages/CustomerList';
import { Login } from './pages/Login';
import { SiteForm } from './pages/SiteForm';
import { SiteList } from './pages/SiteList';

// ---- Logged-in user ------------------------------------------------------

type Auth = { user: User | null; setUser: (u: User | null) => void };
const AuthContext = createContext<Auth>({ user: null, setUser: () => undefined });
export const useAuth = () => useContext(AuthContext);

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
        <Link to="/customers" className="brand">
          HelpDesk Pro
        </Link>
        {user && (
          <>
            <nav>
              <NavLink to="/customers" end={false}>
                Customers
              </NavLink>
              <NavLink to="/sites">Sites</NavLink>
              <NavLink to="/assets">Assets</NavLink>
            </nav>
            <span className="spacer" />
            <div className="user">
              {user.fullName || user.username}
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
          <Route path="/customers/:customerId" element={page(<CustomerDetail />)} />
          <Route path="/customers/:customerId/contacts/new" element={page(<ContactForm />)} />
          <Route path="/customers/:customerId/contacts/:contactId/edit" element={page(<ContactForm />)} />
          <Route path="/sites" element={page(<SiteList />)} />
          <Route path="/customers/:customerId/sites/new" element={page(<SiteForm />)} />
          <Route path="/customers/:customerId/sites/:siteId/edit" element={page(<SiteForm />)} />
          <Route path="/assets" element={page(<AssetList />)} />
          <Route path="/customers/:customerId/assets/new" element={page(<AssetForm />)} />
          <Route path="/customers/:customerId/assets/:assetId/edit" element={page(<AssetForm />)} />
          <Route path="*" element={<Navigate to="/customers" replace />} />
        </Routes>
      </Layout>
    </AuthContext.Provider>
  );
}
