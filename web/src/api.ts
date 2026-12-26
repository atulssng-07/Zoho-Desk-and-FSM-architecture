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

export async function api<T>(method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE', path: string, body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, {
    method,
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'HelpDeskPro' },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  // Something was saved: record pages refresh their Activity list
  if (method !== 'GET' && res.ok && !path.startsWith('/records/') && !path.startsWith('/my/locations')) window.dispatchEvent(new Event('hdp:changed'));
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
  | 'Call Management'
  | 'Attendance'
  | 'Customer Feedback'
  | 'Project'
  | 'Ticket' | 'Attachment' | 'Customer' | 'Contact' | 'Site' | 'Zone' | 'Asset' | 'AMC Contract'
  | 'Engineer' | 'Skill' | 'Ticket Category' | 'SLA Policy' | 'Holiday' | 'User' | 'Role' | 'Service Call' | 'Rate Card' | 'Sync Log' | 'Dropdown Option' | 'Travel Allowance' | 'Live Location' | 'Communication' | 'Engineer Performance' | 'Service Report' | 'Serial Number';
export type Action = 'read' | 'create' | 'write' | 'delete' | 'status' | 'cancel' | 'close' | 'reopen' | 'sync' | 'assign' | 'overbook' | 'charges' | 'approve' | 'billing' | 'complete' | 'whatsapp' | 'email' | 'call' | 'submit' | 'print' | 'export' | 'report' | 'generate' | 'send' | 'resend' | 'settings';
export type Perms = Partial<Record<Doctype, Partial<Record<Action, 'all' | 'own'>>>>;
/** On screen the Ticket module is called Work Orders (permission keys stay the same). */
export const docLabel = (d: string) => ({ Ticket: 'Work Order', 'Ticket Category': 'Work Order Category' } as Record<string, string>)[d] ?? d;

/** noRead / noWrite: protected field groups (permission levels) per document type the user can't see / change. */
export type User = { id: number; username: string; fullName: string; email: string | null; roles: string[]; isAdmin: boolean; perms: Perms; engineerId?: number | null; noRead?: Partial<Record<Doctype, string[]>>; noWrite?: Partial<Record<Doctype, string[]>> };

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
  hasLocation?: boolean;
  locationSource?: string;
  address?: string;
  geofenceM?: number;
  erpnextAddressId?: string | null;
  addressType?: string;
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
  latitude: number | null;
  longitude: number | null;
  geofenceM: number;
  locationSource: string;
  locationSetAt: string | null;
  locationAccuracyM: number | null;
  contactId: number | null;
  accessNotes: string;
  status: SiteStatus;
  erpnextAddressId?: string | null;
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
  engineerStatuses: string[];
  priorities: string[];
  ticketSources: string[];
  ticketStatuses: string[];
  coverages: string[];
  chargeTypes: string[];
  resolutionTypes: string[];
  slaStatuses: string[];
  callTypes: string[];
  callStatuses: string[];
  materialStatuses: string[];
  approvalMethods: string[];
  invoiceStatuses: string[];
  paymentStatuses: string[];
  chargeLineTypes: string[];
  rateUnits: string[];
  /** Every value of the Admin-editable lists, hidden ones too (filters). */
  optionsAll: Record<OptionListKey, string[]>;
  today: string;
};

export type OptionListKey =
  | 'ticketSources' | 'resolutionTypes' | 'callTypes' | 'chargeLineTypes' | 'approvalMethods' | 'rateUnits'
  | 'assetCategories' | 'assetStatuses' | 'amcContractTypes' | 'engineerStatuses' | 'states';

export type OptionValue = { id: number; value: string; isActive: boolean; isSystem: boolean; lockedReason: string | null; usedCount: number };
export type OptionList = { key: OptionListKey; label: string; module: string; help: string; maxLength: number; usedIn: string; values: OptionValue[] };
export type FixedList = { key: string; label: string; module: string; values: (string | number)[]; reason: string };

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

export type Zone = { id: number; name: string; isActive: boolean; state?: string; locations?: string[]; notes?: string; siteCount?: number; engineerCount?: number };
export const getZones = () => api<Zone[]>('GET', '/zones');

let metaCache: Promise<Meta> | null = null;
/** Drop-down lists (states, zones); loaded once per visit. */
export const getMeta = () => (metaCache ??= api<Meta>('GET', '/meta').catch((e) => { metaCache = null; throw e; }));
/** After Admin changes drop-down values: load them again. */
export const clearMeta = () => {
  metaCache = null;
};

export type SyncLog = {
  id: number;
  entity: string;
  direction: string;
  trigger: 'schedule' | 'manual' | 'retry';
  triggeredBy: number | null;
  retryOfId: number | null;
  finishedAt: string | null;
  mode: string;
  status: 'running' | 'success' | 'failed';
  createdCount: number;
  updatedCount: number;
  skippedCount: number;
  message: string;
  startedAt: string;
};

export type SyncLogRow = SyncLog & {
  label: string;
  triggeredByName: string | null;
  seconds: number | null;
  retriedAs: { id: number; status: string } | null;
  canRetry: boolean;
};

export type SyncSummary = {
  entity: string;
  label: string;
  latest: SyncLog | null;
  running: boolean;
  lastSuccessAt: string | null;
  failingRuns: number;
};

export const MOBILE_RE = /^[6-9]\d{9}$/;

export const formatDateTime = (iso: string) =>
  new Date(iso).toLocaleString('en-IN', { day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' });

// ---- 1.6 Engineer and Skill ------------------------------------------------

export type EngineerStatus = string;

export type Skill = { id: number; name: string; category: string; isActive: boolean; engineersCount?: number; relatedIds?: number[] };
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
  baseLabel?: string;
  baseLatitude?: number | null;
  baseLongitude?: number | null;
  skills: { skillId: number; level: number; yearsExperience: number | string | null; isCertified: boolean; skillActive: boolean; remarks: string; name: string; category: string; isActive: boolean }[];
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
  projectId?: string | null;
  projectName?: string | null;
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
  chargeType?: string;
  serviceCharge?: number | null;
  siteId?: number;
  siteCity?: string;
  contactName?: string | null;
  contactMobile?: string | null;
  agentId?: number | null;
  engineers?: string | null;
  scheduledDate?: string | null;
  updatedAt?: string;
};
export type TicketList = { items: TicketRow[]; page: number; pageSize: number; total: number; pages: number; counts?: { status: string; n: number }[] };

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
  feedbackExperience: number | null;
  feedbackSource: 'Staff' | 'Customer link' | null;
  feedbackBy: string;
  parentTicketId: number | null;
  fsmWoId: string;
  serialNo?: string;
  floorId?: number | null;
  projectId?: string | null;
  projectMismatchReason?: string;
  floorName?: string | null;
  serialInfo?: { serialNo: string; itemCode: string; itemName: string; customer: string | null; salesOrder: string | null; deliveryNote: string | null; deliveryDate: string | null; warrantyStart: string | null; warrantyExpiry: string | null; warrantyStatus: string; ownership: string; checkedAt: string } | null;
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
  visits: { id: number; callNo: string; status: string; scheduledDate: string | null; slotStart: string | null; callType: string; rescheduleCount?: number; lastReason?: string | null; reportId?: number | null; reportNo?: string | null; reportStatus?: string | null }[];
  team: { id: number; name: string; designation: string }[];
  engineerRatings: { engineerId: number; name: string; rating: number }[];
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

// ---- Phase 2: Call Planner ----------------------------------------------------

export type CallEngineer = {
  id: number;
  name: string;
  isLead: boolean;
  onTheWayAt?: string | null;
  reachedAt?: string | null;
  reachedDistanceM?: number | null;
  isMe?: boolean;
  lystlocId?: string;
  verification?: { status: 'VERIFIED' | 'FLAGGED' | 'UNVERIFIED' | 'NEEDS_REVIEW'; distanceM: number | null; geofenceM: number | null; reviewed: boolean } | null;
};
export type CallRow = {
  id: number;
  callNo: string;
  ticketId: number | null;
  ticketNo: string | null;
  callType: string;
  customerId: number;
  customerName: string;
  siteName: string;
  city: string;
  siteId?: number;
  siteLat?: number | null;
  siteLng?: number | null;
  estHours?: number | null;
  zone: string;
  contactName: string | null;
  contactMobile: string | null;
  categoryName: string;
  subject: string;
  priority: string;
  coverage: string;
  chargeType: string;
  estimatedTotal: number;
  approvalStatus: string;
  status: string;
  scheduledDate: string | null;
  slotStart: string | null;
  slotEnd: string | null;
  materialStatus: string;
  completedAt: string | null;
  createdAt: string;
  invoiceStatus: string;
  erpnextVisitRef: string;
  slaStatus: SlaStatus | null;
  engineers: CallEngineer[];
};
export type CallList = { items: CallRow[]; page: number; pageSize: number; total: number; pages: number };
export type BoardData = {
  from: string;
  to: string;
  engineers: { id: number; name: string; zoneId: number; zone: string; maxJobsPerDay: number; status: string; canLead: boolean }[];
  calls: CallRow[];
  waiting: CallRow[];
};
export type ChargeLine = { id?: number; lineType: string; description: string; qty: number; rate: number; amount?: number };
export type CallDetail = {
  id: number;
  callNo: string;
  ticketId: number | null;
  callType: string;
  customerId: number;
  siteId: number;
  contactId: number | null;
  categoryId: number;
  subject: string;
  description: string;
  priority: string;
  coverage: string;
  amcId: number | null;
  status: string;
  scheduledDate: string | null;
  slotStart: string | null;
  slotEnd: string | null;
  estHours: number | null;
  materialStatus: string;
  materialNotes: string;
  coordinatorId: number | null;
  startedAt: string | null;
  completedAt: string | null;
  completedByName?: string | null;
  workDone: string;
  cancelReason: string;
  chargeType: string;
  taxRate: number;
  estimatedTotal: number;
  approvalStatus: string;
  approvedAmount: number | null;
  approvedByName: string;
  approvalMethod: string;
  approvedAt: string | null;
  approvalNote: string;
  actualCharge: number | null;
  invoiceStatus: string;
  invoiceRef: string;
  paymentStatus: string;
  erpnextVisitRef: string;
  createdAt: string;
  customer: { id: number; customerName: string; status: string } | null;
  site: { id: number; siteCode: string; siteName: string; address: string; city: string; latitude: number | null; longitude: number | null; geofenceM: number; locationSource: string; locationSetAt: string | null; accessNotes: string; zone: string } | null;
  contact: { id: number; contactName: string; mobile: string; designation: string } | null;
  categoryName: string;
  skillName: string | null;
  ticket: { id: number; ticketNo: string; status: string; resolutionDueAt: string; serialNo?: string; warrantyStatus?: string | null; projectId?: string | null; projectName?: string | null; projectKey?: number | null } | null;
  coordinatorName: string | null;
  parentCall: { id: number; callNo: string } | null;
  followUps: { id: number; callNo: string; status: string }[];
  reschedules: { id: number; fromDate: string | null; fromSlot: string; toDate: string; toSlot: string; requestedBy: string; reason: string; createdAt: string; byName: string | null }[];
  visitDays: { id: number; visitDate: string; engineerNames: string; reachedAt: string | null; leftAt: string; workDone: string; pendingWork: string; reason: string; note: string }[];
  engineers: CallEngineer[];
  lines: ChargeLine[];
  totals: { gross: number; discount: number; taxable: number; taxRate: number; tax: number; total: number };
  timeline: TimelineEntry[];
  allowedMoves: string[];
  can: Record<'write' | 'assign' | 'overbook' | 'charges' | 'approve' | 'billing' | 'cancel' | 'complete', boolean>;
};
export type Suggestion = {
  id: number; name: string; status: string; zone: string; designation: string; maxJobsPerDay: number; canLead: boolean;
  skillLevel: number; sameZone: boolean; jobs: number; full: boolean; available: boolean; slots: { callNo: string; start: string | null; end: string | null }[];
  lystlocId?: string; erpnextEmployeeId?: string;
  // Smart Engineer Recommendation (worked out on the server)
  match: 'Exact' | 'Related' | 'Category' | 'None' | 'Unknown';
  matchLabel: string;
  matchedSkill: { name: string; level: number; levelLabel: string; years: number | null; certified: boolean; remarks: string } | null;
  similarJobs: number;
  availability: 'Available' | 'Limited Availability' | 'Busy' | 'Fully Assigned' | 'On Leave' | 'Not Available';
  conflict: string | null;
  points: { skill: number; level: number; experience: number; availability: number; workload: number; zone: number };
  score: number;
  qualified: boolean;
  eligible: boolean;
  recommended: boolean;
  rank: number;
  reasons: string[];
  cautions: string[];
};
export type RecommendationInfo = {
  enabled: boolean;
  required: { category: string; subcategory: string | null; categorySkill: string | null; subSkill: string | null; related: string[]; missing: boolean; siteZone: string | null };
  settings: { minScore: number; allowOverride: boolean; requireReason: boolean; allowCategoryOnly: boolean };
};
export type Rate = { id: number; lineType: string; name: string; unit: string; rate: number; isActive: boolean };

export const CALL_STATUS_BADGE: Record<string, string> = {
  'Pending Assignment': 'badge badge-amber', Scheduled: 'badge badge-blue', 'In Progress': 'badge', 'Awaiting Material': 'badge badge-amber',
  'Awaiting Approval': 'badge badge-amber', Completed: 'badge badge-grey', Cancelled: 'badge badge-grey', 'Reschedule Required': 'badge badge-red',
};
export const todayIST = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata' }).format(new Date());
export const addDays = (iso: string, n: number) => new Date(Date.parse(`${iso}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
export const weekday = (iso: string) => new Date(`${iso}T00:00:00Z`).getUTCDay();
export const shortDay = (iso: string) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-IN', { weekday: 'short', day: '2-digit', month: 'short', timeZone: 'UTC' });


// ---- Maps, tracking, travel allowance ------------------------------------------

export type LatLngT = { lat: number; lng: number };
export type ShareLink = { url: string; message: string; whatsappUrl: string; contactName: string | null; contactMobile: string | null; expiresAt?: string };

export type JobMap = {
  engineerId: number;
  site: { id: number; name: string; address: string; point: LatLngT | null; geofenceM: number; locationSource: string; accessNotes: string } | null;
  base: { label: string; point: LatLngT } | null;
  allowance: { oneWayKm: number; roundTripKm: number; minutes: number; method: 'road' | 'estimated' | 'manual'; problem: string; ratePerKm: number };
  trip: { onTheWayAt: string | null; reachedAt: string | null; reachedDistanceM: number | null };
  navigateUrl: string | null;
  callStatus: string;
};

export type LiveEngineer = {
  id: number;
  name: string;
  mobile: string;
  status: string;
  zone: string;
  position: LatLngT | null;
  accuracyM: number | null;
  speedKmh: number | null;
  seenAt: string | null;
  source: 'App' | 'Lystloc' | null;
  address: string;
  attendance: { status: 'Present' | 'Checked out' | 'Absent'; firstIn: string | null; lastOut: string | null } | null;
  ageMinutes: number | null;
  state: 'on the way' | 'at site' | 'live' | 'recent' | 'no signal';
  current: { callId: number; callNo: string; siteName: string; city: string; straightKmToSite: number | null } | null;
  jobsToday: { callId: number; callNo: string; status: string; slot: string; siteName: string; onTheWayAt: string | null; reachedAt: string | null }[];
};
export type LiveBoard = { today: string; engineers: LiveEngineer[]; sites: { id: number; name: string; city: string; customerName: string; lat: number; lng: number; calls: string[] }[]; noLocationJobs: string[] };
export type Trail = { points: { lat: number; lng: number; at: string; accuracyM: number | null; source: string; speedKmh: number | null }[]; gpsKm: number };

export type TravelSettings = { officeLabel: string; office: LatLngT | null; ratePerKm: number; officePhone: string };
export type TravelClaim = {
  id: number;
  callId: number;
  engineerId: number;
  siteId: number;
  visitDate: string;
  fromLabel: string;
  oneWayKm: number;
  roundTripKm: number;
  method: 'road' | 'estimated' | 'manual';
  ratePerKm: number;
  amount: number;
  reachedAt: string | null;
  reachedDistanceM: number | null;
  status: 'Pending' | 'Approved' | 'Rejected' | 'Paid';
  adjustReason: string;
  decisionNote: string;
  decidedAt: string | null;
  decidedByName: string | null;
  engineerName: string;
  callNo: string;
  siteName: string;
  city: string;
  customerName: string;
};
export type TravelList = {
  items: TravelClaim[];
  totals: { claims: number; km: number; amount: number };
  byEngineer: { engineerId: number; engineerName: string; visits: number; km: number; amount: number }[];
};

export type PublicTrack = {
  callNo: string;
  customerName: string;
  site: { name: string; address: string; point: LatLngT | null } | null;
  scheduledDate: string | null;
  slot: string | null;
  stage: 'Booked' | 'Scheduled' | 'On the way' | 'Reached' | 'Work in progress' | 'Rescheduling' | 'Completed' | 'Cancelled';
  engineer: { name: string; designation: string; helpers: number } | null;
  onTheWayAt: string | null;
  reachedAt: string | null;
  startedAt: string | null;
  completedAt: string | null;
  live: { lat: number; lng: number; updatedAt: string; km: number | null; etaMinutes: number | null } | null;
  officePhone: string;
};
