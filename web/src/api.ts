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
  erpnextId: string | null;
};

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
