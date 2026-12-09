/** Calls to the HelpDesk Pro API. Every change sends X-Requested-With. */

export class ApiError extends Error {
  constructor(
    message: string,
    public status: number,
    public fields: Record<string, string> = {},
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
    throw new ApiError(data.error ?? `Request failed (${res.status})`, res.status, data.fields);
  }
  return data as T;
}

// ---- Shapes the API returns ---------------------------------------------

export type User = { id: number; username: string; fullName: string; isAdmin: boolean };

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

export type CustomerDetailData = { customer: Customer; contacts: Contact[]; sites: SiteRow[] };

export type Meta = {
  states: string[];
  siteStatuses: SiteStatus[];
  geofenceDefault: number;
  assetCategories: string[];
  assetStatuses: string[];
  today: string;
};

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
