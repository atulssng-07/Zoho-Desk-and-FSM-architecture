import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { Navigate, Route, Routes, useLocation, useNavigate } from 'react-router';
import { api, ApiError, type Action, type Doctype, type User } from './api';
import { BrandingProvider } from './branding';
// The app frame (menu, header, search) loads after login, not on the login page
const Shell = lazy(() => import('./components/Shell').then((m) => ({ default: m.Shell })));

// Each page loads when first opened (smaller first load)
const RolePermissions = lazy(() => import('./pages/RolePermissions').then((m) => ({ default: m.RolePermissions })));
const MyJobs = lazy(() => import('./pages/MyJobs').then((m) => ({ default: m.MyJobs })));
const Notifications = lazy(() => import('./pages/Notifications').then((m) => ({ default: m.Notifications })));
const CallDetail = lazy(() => import('./pages/calls/CallDetail').then((m) => ({ default: m.CallDetail })));
const CallDashboard = lazy(() => import('./pages/runo/CallManagement').then((m) => ({ default: m.CallDashboard })));
const EmployeeCallWorkspace = lazy(() => import('./pages/runo/EmployeeCallWorkspace').then((m) => ({ default: m.EmployeeCallWorkspace })));
const CallLogs = lazy(() => import('./pages/runo/CallManagement').then((m) => ({ default: m.CallLogs })));
const CallMissed = lazy(() => import('./pages/runo/CallManagement').then((m) => ({ default: m.CallMissed })));
const CallFollowUps = lazy(() => import('./pages/runo/CallManagement').then((m) => ({ default: m.CallFollowUps })));
const CallUserMapping = lazy(() => import('./pages/runo/CallManagement').then((m) => ({ default: m.CallUserMapping })));
const CallCustomerMatching = lazy(() => import('./pages/runo/CallManagement').then((m) => ({ default: m.CallCustomerMatching })));
const CallIntegrationStatus = lazy(() => import('./pages/runo/CallManagement').then((m) => ({ default: m.CallIntegrationStatus })));
const CallForm = lazy(() => import('./pages/calls/CallForm').then((m) => ({ default: m.CallForm })));
const CallPlanner = lazy(() => import('./pages/calls/CallPlanner').then((m) => ({ default: m.CallPlanner })));
const RateCard = lazy(() => import('./pages/calls/RateCard').then((m) => ({ default: m.RateCard })));
const SyncLog = lazy(() => import('./pages/SyncLog').then((m) => ({ default: m.SyncLog })));
const DropdownOptions = lazy(() => import('./pages/DropdownOptions').then((m) => ({ default: m.DropdownOptions })));
const LiveMap = lazy(() => import('./pages/LiveMap').then((m) => ({ default: m.LiveMap })));
const CustomerComms = lazy(() => import('./pages/customer/CustomerComms').then((m) => ({ default: m.CustomerComms })));
const Home = lazy(() => import('./pages/Home').then((m) => ({ default: m.Home })));
const EngineerAnalytics = lazy(() => import('./pages/performance/Performance').then((m) => ({ default: m.EngineerAnalytics })));
const PerformanceSettings = lazy(() => import('./pages/performance/Performance').then((m) => ({ default: m.PerformanceSettings })));
const PerformanceView = lazy(() => import('./pages/performance/Performance').then((m) => ({ default: m.PerformanceView })));
const LystlocAttendance = lazy(() => import('./pages/lystloc/Lystloc').then((m) => ({ default: m.LystlocAttendance })));
const LystlocCustomers = lazy(() => import('./pages/lystloc/Lystloc').then((m) => ({ default: m.LystlocCustomers })));
const LystlocStaff = lazy(() => import('./pages/lystloc/Lystloc').then((m) => ({ default: m.LystlocStaff })));
const AssignEngineer = lazy(() => import('./pages/tickets/AssignEngineer').then((m) => ({ default: m.AssignEngineer })));
const ZoneList = lazy(() => import('./pages/ZoneList').then((m) => ({ default: m.ZoneList })));
const TravelAllowance = lazy(() => import('./pages/TravelAllowance').then((m) => ({ default: m.TravelAllowance })));
const Account = lazy(() => import('./pages/Account').then((m) => ({ default: m.Account })));
const UserList = lazy(() => import('./pages/UserList').then((m) => ({ default: m.UserList })));
const AssetForm = lazy(() => import('./pages/AssetForm').then((m) => ({ default: m.AssetForm })));
const AssetList = lazy(() => import('./pages/AssetList').then((m) => ({ default: m.AssetList })));
const ContactForm = lazy(() => import('./pages/ContactForm').then((m) => ({ default: m.ContactForm })));
const EngineerForm = lazy(() => import('./pages/EngineerForm').then((m) => ({ default: m.EngineerForm })));
const EngineerList = lazy(() => import('./pages/EngineerList').then((m) => ({ default: m.EngineerList })));
const SkillList = lazy(() => import('./pages/SkillList').then((m) => ({ default: m.SkillList })));
const CustomerTickets = lazy(() => import('./pages/customer/CustomerTickets').then((m) => ({ default: m.CustomerTickets })));
const TicketDetail = lazy(() => import('./pages/tickets/TicketDetail').then((m) => ({ default: m.TicketDetail })));
const TicketForm = lazy(() => import('./pages/tickets/TicketForm').then((m) => ({ default: m.TicketForm })));
const TicketList = lazy(() => import('./pages/tickets/TicketList').then((m) => ({ default: m.TicketList })));
const SlaCalendar = lazy(() => import('./pages/SlaCalendar').then((m) => ({ default: m.SlaCalendar })));
const SlaPolicyForm = lazy(() => import('./pages/SlaPolicyForm').then((m) => ({ default: m.SlaPolicyForm })));
const SlaPolicyList = lazy(() => import('./pages/SlaPolicyList').then((m) => ({ default: m.SlaPolicyList })));
const TicketCategoryForm = lazy(() => import('./pages/TicketCategoryForm').then((m) => ({ default: m.TicketCategoryForm })));
const TicketCategoryList = lazy(() => import('./pages/TicketCategoryList').then((m) => ({ default: m.TicketCategoryList })));
const AmcForm = lazy(() => import('./pages/customer/AmcForm').then((m) => ({ default: m.AmcForm })));
const CustomerAmc = lazy(() => import('./pages/customer/CustomerAmc').then((m) => ({ default: m.CustomerAmc })));
const CustomerAssets = lazy(() => import('./pages/customer/CustomerAssets').then((m) => ({ default: m.CustomerAssets })));
const CustomerLayout = lazy(() => import('./pages/customer/CustomerLayout').then((m) => ({ default: m.CustomerLayout })));
const CustomerDashboard = lazy(() => import('./pages/customer/CustomerDashboard').then((m) => ({ default: m.CustomerDashboard })));
const CustomerOverview = lazy(() => import('./pages/customer/CustomerOverview').then((m) => ({ default: m.CustomerOverview })));
const CustomerSites = lazy(() => import('./pages/customer/CustomerSites').then((m) => ({ default: m.CustomerSites })));
const CustomerList = lazy(() => import('./pages/CustomerList').then((m) => ({ default: m.CustomerList })));
const SettingsHub = lazy(() => import('./pages/settings/Settings').then((m) => ({ default: m.SettingsHub })));
const CompanySettings = lazy(() => import('./pages/settings/Settings').then((m) => ({ default: m.CompanySettings })));
const Login = lazy(() => import('./pages/Login').then((m) => ({ default: m.Login })));
const ForgotPassword = lazy(() => import('./pages/Login').then((m) => ({ default: m.ForgotPassword })));
const ResetPassword = lazy(() => import('./pages/Login').then((m) => ({ default: m.ResetPassword })));
const SiteForm = lazy(() => import('./pages/SiteForm').then((m) => ({ default: m.SiteForm })));
const ServiceReportWizard = lazy(() => import('./pages/reports/ServiceReportWizard').then((m) => ({ default: m.ServiceReportWizard })));
const ProjectList = lazy(() => import('./pages/projects/Projects').then((m) => ({ default: m.ProjectList })));
const ProjectDashboard = lazy(() => import('./pages/projects/Projects').then((m) => ({ default: m.ProjectDashboard })));
const ErpWoSync = lazy(() => import('./pages/settings/ErpWoSync').then((m) => ({ default: m.ErpWoSync })));
const ProjectSettings = lazy(() => import('./pages/projects/ProjectSettings').then((m) => ({ default: m.ProjectSettings })));
const FeedbackModule = lazy(() => import('./pages/feedback/FeedbackModule').then((m) => ({ default: m.FeedbackModule })));
const FeedbackSettingsPage = lazy(() => import('./pages/feedback/FeedbackModule').then((m) => ({ default: m.FeedbackSettings })));
const ServiceReportList = lazy(() => import('./pages/reports/ServiceReports').then((m) => ({ default: m.ServiceReportList })));
const ServiceReportView = lazy(() => import('./pages/reports/ServiceReports').then((m) => ({ default: m.ServiceReportView })));
const SerialSearch = lazy(() => import('./pages/serials/Serials').then((m) => ({ default: m.SerialSearch })));
const SerialPage = lazy(() => import('./pages/serials/Serials').then((m) => ({ default: m.SerialPage })));
const HistorySettings = lazy(() => import('./pages/settings/HistorySettings').then((m) => ({ default: m.HistorySettings })));
const GuideSettings = lazy(() => import('./pages/settings/GuideSettings').then((m) => ({ default: m.GuideSettings })));
const ReportPhotoSettings = lazy(() => import('./pages/settings/ReportPhotoSettings').then((m) => ({ default: m.ReportPhotoSettings })));
const RecommendationSettings = lazy(() => import('./pages/settings/RecommendationSettings').then((m) => ({ default: m.RecommendationSettings })));
const SiteList = lazy(() => import('./pages/SiteList').then((m) => ({ default: m.SiteList })));

// ---- Logged-in user ------------------------------------------------------

const AUTH_PATHS = new Set(['/login', '/forgot-password', '/reset-password']);

type Auth = { user: User | null; setUser: (u: User | null) => void; expired?: boolean };
const AuthContext = createContext<Auth>({ user: null, setUser: () => undefined });
export const useAuth = () => useContext(AuthContext);

/** Where a user lands after login: engineers on My Jobs, others on Tickets / Call Planner. */
export function homeFor(user: User | null) {
  if (!user) return '/login';
  if (user.engineerId) return '/my-jobs';
  // Dashboards: anyone who reads calls, tickets, AMC or engineers
  if (user.perms.Ticket?.report || user.perms['Service Call']?.report || user.perms['AMC Contract']?.report || user.perms.Engineer?.report) return '/home';
  if (user.perms['Service Call']?.read) return '/planner';
  if (user.perms['Call Management']?.read) return '/call-management/workspace';
  if (user.perms.Customer?.read) return '/customers';
  return '/account';
}

/** Do the user's roles allow this action on this document type? (The server checks again.) */
export const useCan = (doc: Doctype, action: Action) => !!useAuth().user?.perms[doc]?.[action];
/** Can the user see / change this protected field (permission level)? The server enforces it too. */
export const useField = (doc: Doctype, field: string, how: 'read' | 'write' = 'read') => {
  const u = useAuth().user;
  return !!u && (u.isAdmin || !(how === 'read' ? u.noRead : u.noWrite)?.[doc]?.includes(field));
};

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

function Layout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={<PageSkeleton />}>
      <Shell>
        <FlashMessage />
        <Suspense fallback={<PageSkeleton />}>{children}</Suspense>
      </Shell>
    </Suspense>
  );
}

function PageSkeleton() {
  return (
    <div className="skeleton" aria-busy="true" aria-label="Loading">
      <div className="sk sk-title" />
      <div className="sk sk-line" />
      <div className="sk sk-block" />
    </div>
  );
}

function RequireLogin({ children }: { children: ReactNode }) {
  const { user, expired } = useAuth();
  const location = useLocation();
  if (!user) return <Navigate to="/login" replace state={{ from: location.pathname + location.search, expired }} />;
  return <>{children}</>;
}

export function App() {
  const [user, setUser] = useState<User | null>(null);
  const [checked, setChecked] = useState(false);
  const [expired, setExpired] = useState(false);
  const location = useLocation();

  useEffect(() => {
    api<{ user: User }>('GET', '/auth/me')
      .then((r) => setUser(r.user))
      .catch((e: unknown) => {
        setUser(null);
        if (e instanceof ApiError && e.data.reason === 'expired') setExpired(true);
      })
      .finally(() => setChecked(true));

    // Any 401 from the API (session expired) sends the user to the login page, with a note
    const onLoggedOut = () =>
      setUser((u) => {
        if (u) setExpired(true);
        return null;
      });
    window.addEventListener('hdp:logged-out', onLoggedOut);
    return () => window.removeEventListener('hdp:logged-out', onLoggedOut);
  }, []);

  if (!checked) return <PageSkeleton />;

  const page = (el: ReactNode) => <RequireLogin>{el}</RequireLogin>;
  const signIn = (u: User | null) => {
    setExpired(false);
    setUser(u);
  };

  // Sign-in pages: their own light frame (the app frame and pages are not loaded)
  if (AUTH_PATHS.has(location.pathname) || !user) {
    return (
      <AuthContext.Provider value={{ user, setUser: signIn, expired }}>
        <BrandingProvider>
          <Suspense fallback={<div className="auth-boot" aria-busy="true" />}>
            <Routes>
              <Route path="/login" element={<Login />} />
              <Route path="/forgot-password" element={<ForgotPassword />} />
              <Route path="/reset-password" element={<ResetPassword />} />
              <Route path="*" element={<Navigate to="/login" replace state={{ from: location.pathname + location.search, expired }} />} />
            </Routes>
          </Suspense>
        </BrandingProvider>
      </AuthContext.Provider>
    );
  }

  return (
    <AuthContext.Provider value={{ user, setUser: signIn, expired }}>
      <BrandingProvider>
      <Layout>
        <Routes>
          <Route path="/login" element={<Navigate to={homeFor(user)} replace />} />
          <Route path="/customers" element={page(<CustomerList />)} />
          <Route path="/customers/:customerId" element={page(<CustomerLayout />)}>
            <Route index element={<CustomerOverview />} />
            <Route path="dashboard" element={<CustomerDashboard />} />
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
          <Route path="/call-management" element={page(<CallDashboard />)} />
          <Route path="/call-management/workspace" element={page(<EmployeeCallWorkspace />)} />
          <Route path="/call-management/logs" element={page(<CallLogs />)} />
          <Route path="/call-management/missed" element={page(<CallMissed />)} />
          <Route path="/call-management/follow-ups" element={page(<CallFollowUps />)} />
          <Route path="/call-management/mappings" element={page(<CallUserMapping />)} />
          <Route path="/call-management/matching" element={page(<CallCustomerMatching />)} />
          <Route path="/call-management/status" element={page(<CallIntegrationStatus />)} />
          <Route path="/my-jobs" element={page(<MyJobs />)} />
          <Route path="/notifications" element={page(<Notifications />)} />
          <Route path="/calls/new" element={page(<CallForm />)} />
          <Route path="/calls/:callId" element={page(<CallDetail />)} />
          <Route path="/calls/:callId/report" element={page(<ServiceReportWizard />)} />
          <Route path="/service-reports" element={page(<ServiceReportList />)} />
          <Route path="/feedback" element={page(<FeedbackModule />)} />
          <Route path="/projects" element={page(<ProjectList />)} />
          <Route path="/projects/:projectId" element={page(<ProjectDashboard />)} />
          <Route path="/settings/projects" element={page(<ProjectSettings />)} />
          <Route path="/settings/erp-wo-sync" element={page(<ErpWoSync />)} />
          <Route path="/settings/feedback" element={page(<FeedbackSettingsPage />)} />
          <Route path="/serials" element={page(<SerialSearch />)} />
          <Route path="/serials/:serial" element={page(<SerialPage />)} />
          <Route path="/service-reports/:reportId" element={page(<ServiceReportView />)} />
          <Route path="/rate-card" element={page(<RateCard />)} />
          <Route path="/sync-log" element={page(<SyncLog />)} />
          <Route path="/options" element={page(<DropdownOptions />)} />
          <Route path="/live" element={page(<LiveMap />)} />
          <Route path="/lystloc" element={page(<LystlocAttendance />)} />
          <Route path="/lystloc/customers" element={page(<LystlocCustomers />)} />
          <Route path="/lystloc/staff" element={page(<LystlocStaff />)} />
          <Route path="/home" element={page(<Home />)} />
          <Route path="/settings" element={page(<SettingsHub />)} />
          <Route path="/settings/company" element={page(<CompanySettings />)} />
          <Route path="/settings/history" element={page(<HistorySettings />)} />
          <Route path="/settings/guides" element={page(<GuideSettings />)} />
          <Route path="/settings/report-photos" element={page(<ReportPhotoSettings />)} />
          <Route path="/settings/recommendation" element={page(<RecommendationSettings />)} />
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
      </BrandingProvider>
    </AuthContext.Provider>
  );
}
