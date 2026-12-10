/** Calls to the HelpDesk Pro API. Every change sends X-Requested-With. */

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public fields: Record<string, string> = {},
    public data: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'HelpDeskPro' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  if (res.status === 204) return undefined as T;

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    if (res.status === 401 && !path.startsWith('/auth/login')) window.dispatchEvent(new Event('hdp:logged-out'));
    throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status, data.fields ?? {}, data);
  }
  return data as T;
}

// ---- Shapes the API returns ---------------------------------------------

export type Doctype =
  | 'Ticket' | 'Attachment' | 'Customer' | 'Contact' | 'Site' | 'Zone' | 'Asset' | 'AMC Contract'
  | 'Engineer' | 'Skill' | 'Ticket Category' | 'SLA Policy' | 'Holiday' | 'User' | 'Role';
export type Action = 'read' | 'create' | 'write' | 'delete' | 'status' | 'cancel' | 'close' | 'reopen' | 'sync';
export type Perms = Partial<Record<Doctype, Partial<Record<Action, 'all' | 'own'>>>>;
export type User = { id: number; username: string; fullName: string; email: string | null; roles: string[]; isAdmin: boolean; perms: Perms };

export type CustomerRow = {
  id: number;
  customerName: string;
  erpnextId: string;
  customerGroup: string;
  status: 'Active' | 'Blocked';
  contactsCount: number;
  primaryContact: { name: string; mobile: string } | null;
};

export type CustomerList = { items: CustomerRow[]; page: number; pageSize: number; total: number; pages: number };

export type Customer = {
  id: number;
  customerName: string;
  erpnextId: string;
  customerGroup: string;
  gstin: string;
  billingAddress: string;
  status: 'Active' | 'Blocked';
  lastSyncedAt: string | null;
};

export type Contact = {
  id: number;
  contactName: string;
  customerId: number;
  designation: string;
  mobile: string;
  whatsapp: string;
  email: string;
  isPrimary: boolean;
  siteId: number | null;
  erpnextId: string | null;
};

export type SiteStatus = 'Active' | 'Inactive';

/** A site as shown in lists (customer page, all-sites list). */
export type SiteRow = {
  id: number;
  siteCode: string;
  siteName: string;
  city: string;
  zoneId: number;
  zone: string;
  status: SiteStatus;
  contactName?: string | null;
  assetsCount?: number;
  customerId?: number;
  customerName?: string;
  state?: string;
};

export type Site = {
  id: number;
  siteCode: string;
  siteName: string;
  customerId: number;
  address: string;
  city: string;
  state: string;
  pincode: string;
  zoneId: number;
  latitude: number;
  longitude: number;
  geofenceM: number;
  contactId: number | null;
  accessNotes: string;
  status: SiteStatus;
};

export type SiteList = { items: SiteRow[]; page: number; pageSize: number; total: number; pages: number };

export type CustomerDetailData = {
  customer: Customer;
  contacts: Contact[];
  sites: SiteRow[];
  counts: { contacts: number; sites: number; assets: number; amc: number; openTickets: number };
};

export type Meta = {
  states: string[];
  siteStatuses: SiteStatus[];
  geofenceDefault: number;
  assetCategories: string[];
  assetStatuses: string[];
  amcContractTypes: string[];
  engineerStatuses: EngineerStatus[];
  priorities: string[];
  ticketSources: string[];
  ticketStatuses: string[];
  coverages: string[];
  chargeTypes: string[];
  resolutionTypes: string[];
  slaStatuses: string[];
  today: string;
};

export type AmcStatus = 'Draft' | 'Upcoming' | 'Active' | 'Expiring' | 'Expired' | 'Renewed';

export type AmcRow = {
  id: number;
  contractNo: string;
  contractType: string;
  startDate: string;
  endDate: string;
  contractValue: number;
  categories: string[];
  pmVisitsPerYear: number;
  partsCovered: boolean;
  status: AmcStatus;
  daysLeft: number;
  siteNames: string[];
  assetsCount: number;
};

export type AmcDetail = AmcRow & {
  customerId: number;
  slaPolicyId: number | null;
  erpnextSo: string;
  renewalAlertDays: number;
  notes: string;
  isDraft: boolean;
  renewedFromId: number | null;
  renewedById: number | null;
  renewedFromNo: string | null;
  renewedByNo: string | null;
  siteIds: number[];
  sites: { id: number; siteCode: string; siteName: string; status: string }[];
  assets: { id: number; assetCode: string; category: string; brand: string; modelNo: string; serialNo: string; status: string; siteName: string }[];
};

export type AmcOption = { id: number; contractNo: string; status: AmcStatus; startDate: string; endDate: string; categories: string[]; siteIds: number[] };

export const formatMoney = (n: number) => `₹${n.toLocaleString('en-IN', { maximumFractionDigits: 2 })}`;

export type WarrantyStatus = 'In warranty' | 'Expired' | null;

export type AssetRow = {
  id: number;
  assetCode: string;
  category: string;
  brand: string;
  modelNo: string;
  serialNo: string;
  locationDetail: string;
  ipAddress: string;
  warrantyEnd: string | null;
  warrantyStatus: WarrantyStatus;
  status: string;
  customerId: number;
  customerName: string;
  siteId: number;
  siteCode: string;
  siteName: string;
  parentCode: string | null;
  amcId: number | null;
  amcNo: string | null;
};

export type AssetList = { items: AssetRow[]; page: number; pageSize: number; total: number; pages: number };

export type AssetBrief = { id: number; assetCode: string; category: string; brand: string; modelNo: string; locationDetail: string };

export type Asset = {
  id: number;
  assetCode: string;
  customerId: number;
  siteId: number;
  category: string;
  erpnextItemCode: string;
  brand: string;
  modelNo: string;
  serialNo: string;
  locationDetail: string;
  parentAssetId: number | null;
  ipAddress: string;
  installedOn: string | null;
  erpnextSo: string;
  warrantyEnd: string | null;
  status: string;
  warrantyStatus: WarrantyStatus;
  parent: AssetBrief | null;
  children: AssetBrief[];
  amcId: number | null;
  amcNo: string | null;
};

export const formatDate = (iso: string | null) =>
  iso ? new Date(`${iso}T00:00:00`).toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' }) : '—';

export type Zone = { id: number; name: string; isActive: boolean };
export const getZones = () => api<Zone[]>('GET', '/zones');

let metaCache: Promise<Meta> | null = null;
/** Drop-down lists (states, zones); loaded once per visit. */
export const getMeta = () => (metaCache ??= api<Meta>('GET', '/meta').catch((e) => { metaCache = null; throw e; }));

export type SyncLog = {
  entity: string;
  mode: string;
  status: 'running' | 'success' | 'failed';
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  message: string;
  startedAt: string;
};

export const MOBILE_RE = /^[6-9]\d{9}$/;

export const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

// ---- 1.6 Engineer and Skill ------------------------------------------------

export type EngineerStatus = 'Active' | 'On leave' | 'Left';

export type Skill = { id: number; name: string; category: string; isActive: boolean; engineersCount?: number };
export const getSkills = () => api<Skill[]>('GET', '/skills');

export type EngineerRow = {
  id: number;
  engineerName: string;
  erpnextEmployeeId: string;
  designation: string;
  mobile: string;
  zone: string;
  canLead: boolean;
  maxJobsPerDay: number;
  status: EngineerStatus;
  skills: string[];
};

export type EngineerList = { items: EngineerRow[]; page: number; pageSize: number; total: number; pages: number };

export type Engineer = {
  id: number;
  engineerName: string;
  erpnextEmployeeId: string;
  lystlocEmployeeId: string;
  mobile: string;
  whatsapp: string;
  designation: string;
  baseZoneId: number;
  canLead: boolean;
  maxJobsPerDay: number;
  userId: number | null;
  status: EngineerStatus;
  skills: { skillId: number; level: number; name: string; category: string; isActive: boolean }[];
};

export type UserOption = { id: number; username: string; fullName: string; isActive: boolean; engineerId: number | null };

// ---- 1.7 Ticket Category ---------------------------------------------------

export type TicketCategoryRow = {
  id: number;
  categoryName: string;
  parentId: number | null;
  defaultPriority: string;
  skillId: number | null;
  skillName: string | null;
  estHours: number | null;
  isActive: boolean;
};
export type TicketCategory = Omit<TicketCategoryRow, 'skillName'>;

// ---- 1.8 SLA Policy --------------------------------------------------------

export type SlaRule = {
  priority: string;
  responseHrs: number;
  resolutionHrs: number;
  businessHoursOnly: boolean;
  includeSaturday: boolean;
  escalateL1UserId: number;
  escalateL2UserId: number;
};
export type SlaPolicyRow = { id: number; policyName: string; isDefault: boolean; isActive: boolean; amcCount: number; rules: SlaRule[] };
export type SlaPolicy = { id: number; policyName: string; isDefault: boolean; isActive: boolean; notes: string; rules: SlaRule[] };
export type DueTimes = { policyName: string; rule: SlaRule; responseDue: string; resolutionDue: string; escalateL2At: string };
export type BusinessHour = { dayOfWeek: number; isWorking: boolean; startTime: string; endTime: string };
export type Holiday = { id: number; holidayDate: string; description: string; source: 'manual' | 'erpnext' };

export const formatHours = (h: number) => `${h} h`;

// ---- 1.9 Ticket --------------------------------------------------------------

export type SlaStatus = 'On track' | 'At risk' | 'Breached' | 'Met';

export type TicketRow = {
  id: number;
  ticketNo: string;
  subject: string;
  status: string;
  priority: string;
  coverage: string;
  customerId: number;
  customerName: string;
  siteName: string;
  categoryName: string;
  agentName: string | null;
  createdAt: string;
  resolutionDueAt: string;
  slaStatus: SlaStatus;
};
export type TicketList = { items: TicketRow[]; page: number; pageSize: number; total: number; pages: number };

export type TimelineEntry = { id: number; activityType: string; message: string; isPublic: boolean; createdAt: string; userName: string | null; username: string | null };

export type Ticket = {
  id: number;
  ticketNo: string;
  source: string;
  customerId: number;
  siteId: number;
  contactId: number;
  callerName: string;
  callerMobile: string;
  affectedCount: number | null;
  categoryId: number;
  subcategoryId: number;
  subject: string;
  description: string;
  amcId: number | null;
  coverage: string;
  coverageOverridden: boolean;
  priority: string;
  slaPolicyId: number;
  responseDueAt: string;
  resolutionDueAt: string;
  firstResponseAt: string | null;
  slaStatus: SlaStatus;
  slaPausedMinutes: number;
  holdStartedAt: string | null;
  status: string;
  agentId: number | null;
  chargeType: string;
  serviceCharge: number | null;
  visitNeeded: boolean;
  resolutionType: string | null;
  resolutionNotes: string;
  resolvedAt: string | null;
  closedAt: string | null;
  reopenCount: number;
  feedbackRating: number | null;
  feedbackComment: string;
  feedbackAt: string | null;
  parentTicketId: number | null;
  fsmWoId: string;
  createdAt: string;
  // detail extras
  customer: { id: number; customerName: string; status: string } | null;
  site: { id: number; siteCode: string; siteName: string; city: string; accessNotes: string } | null;
  contact: { id: number; contactName: string; mobile: string; designation: string } | null;
  categoryName: string;
  subcategoryName: string;
  slaPolicyName: string;
  amcNo: string | null;
  agentName: string | null;
  parentTicketNo: string | null;
  assetIds: number[];
  assets: { id: number; assetCode: string; category: string; brand: string; modelNo: string; locationDetail: string; warrantyEnd: string | null }[];
  timeline: TimelineEntry[];
  allowedMoves: string[];
  canReopen: boolean;
  canEdit: boolean;
  canWork: boolean;
};

export type CoverageInfo = {
  autoCoverage: string;
  amcId: number | null;
  amcOptions: { id: number; contractNo: string; categories: string[]; covers: boolean; slaPolicyId: number | null }[];
  warrantyAssets: string[];
};

export type CustomerHit = { id: number; customerName: string; status: string; erpnextId: string };

export const SLA_BADGE: Record<string, string> = { 'On track': 'badge', 'At risk': 'badge badge-amber', Breached: 'badge badge-red', Met: 'badge badge-blue' };
export const PRIORITY_BADGE: Record<string, string> = { P1: 'badge badge-red', P2: 'badge badge-amber', P3: 'badge badge-blue', P4: 'badge badge-grey' };
export const STATUS_BADGE: Record<string, string> = {
  New: 'badge badge-teal', Acknowledged: 'badge', 'In Progress': 'badge', 'Visit Required': 'badge badge-blue',
  'On Hold: Customer': 'badge badge-amber', 'On Hold: Material': 'badge badge-amber', Resolved: 'badge badge-blue', Closed: 'badge badge-grey', Cancelled: 'badge badge-grey',
};
