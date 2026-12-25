/** Thin wrapper around the ERPNext (Frappe) REST API. */
import type { ErpnextSettings } from '../config.js';

export class ErpnextError extends Error {}

/** A failed write. retryable: try again later (ERPNext down, busy or slow); otherwise the data or setup needs a fix. */
export class ErpnextWriteError extends ErpnextError {
  constructor(
    message: string,
    readonly retryable: boolean,
    readonly status = 0,
  ) {
    super(message);
  }
}

/** The useful part of an ERPNext error answer (never the request, so never the API key). */
export function erpMessage(text: string): string {
  try {
    const j = JSON.parse(text) as { exception?: string; _server_messages?: string; exc_type?: string; message?: string };
    if (j._server_messages) {
      const msgs = (JSON.parse(j._server_messages) as string[]).map((m) => {
        try {
          return String((JSON.parse(m) as { message?: string }).message ?? m);
        } catch {
          return m;
        }
      });
      return msgs.join(' ').replace(/<[^>]+>/g, '').slice(0, 400);
    }
    return String(j.exception ?? j.message ?? j.exc_type ?? text).replace(/<[^>]+>/g, '').slice(0, 400);
  } catch {
    return text.replace(/<[^>]+>/g, '').slice(0, 300);
  }
}

export type FetchFn = (url: string, init?: RequestInit) => Promise<Response>;
type Row = Record<string, unknown>;

const RETRIES = 3;

export class ErpnextClient {
  constructor(
    private readonly settings: ErpnextSettings,
    private readonly fetchFn: FetchFn = fetch,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
  ) {}

  isConfigured(): boolean {
    return !!(this.settings.url && this.settings.apiKey && this.settings.apiSecret);
  }

  /** Every record of a DocType matching the filters, page by page. */
  /** parentDoctype: list a child table (e.g. Delivery Note Item) directly; ERPNext v15 needs the parent's name for that. */
  async *list(doctype: string, fields: string[], filters: unknown[] = [], orderBy = 'modified asc', parentDoctype?: string): AsyncGenerator<Row> {
    if (!this.isConfigured()) {
      throw new ErpnextError('ERPNext is not configured. Set ERPNEXT_URL, ERPNEXT_API_KEY and ERPNEXT_API_SECRET in .env.');
    }

    const pageSize = this.settings.pageSize;
    for (let start = 0; ; start += pageSize) {
      const params = new URLSearchParams({
        fields: JSON.stringify(fields),
        filters: JSON.stringify(filters),
        order_by: orderBy,
        limit_start: String(start),
        limit_page_length: String(pageSize),
      });
      if (parentDoctype) params.set('parent', parentDoctype);
      const body = await this.get(`${this.settings.url}/api/resource/${encodeURIComponent(doctype)}?${params}`, doctype);

      const rows = (body as { data?: unknown })?.data;
      if (!Array.isArray(rows)) throw new ErpnextError(`Unexpected ERPNext answer for ${doctype}: no data list.`);

      for (const row of rows) yield row as Row;
      if (rows.length < pageSize) return;
    }
  }

  /** One document by name (e.g. a Holiday List with its holidays). */
  async getDoc(doctype: string, name: string): Promise<Row> {
    if (!this.isConfigured()) {
      throw new ErpnextError('ERPNext is not configured. Set ERPNEXT_URL, ERPNEXT_API_KEY and ERPNEXT_API_SECRET in .env.');
    }
    const body = await this.get(`${this.settings.url}/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}`, doctype);
    const data = (body as { data?: unknown })?.data;
    if (!data || typeof data !== 'object') throw new ErpnextError(`Unexpected ERPNext answer for ${doctype} ${name}.`);
    return data as Row;
  }

  /** Create a document. Not retried here: the caller looks the record up before trying again (no duplicates). */
  async insert(doctype: string, doc: Row): Promise<Row> {
    return this.write('POST', `/api/resource/${encodeURIComponent(doctype)}`, doc, doctype);
  }

  /** Change fields of a document (only the fields sent are touched). */
  async update(doctype: string, name: string, fields: Row): Promise<Row> {
    return this.write('PUT', `/api/resource/${encodeURIComponent(doctype)}/${encodeURIComponent(name)}`, fields, doctype);
  }

  /** Call a whitelisted method, e.g. frappe.client.get_count. */
  async method(path: string, body: Row): Promise<unknown> {
    const r = await this.write('POST', `/api/method/${path}`, body, path, 'message');
    return r;
  }

  /**
   * One write request. Throws ErpnextWriteError: retryable = network, timeout, 429 or 5xx (try later);
   * not retryable = 4xx (validation or permission: needs a fix, not a retry).
   */
  private async write(method: 'POST' | 'PUT', path: string, body: Row, what: string, key = 'data'): Promise<Row> {
    if (!this.isConfigured()) throw new ErpnextWriteError('ERPNext is not configured. Set ERPNEXT_URL, ERPNEXT_API_KEY and ERPNEXT_API_SECRET in .env.', false);
    let response: Response;
    try {
      response = await this.fetchFn(`${this.settings.url}${path}`, {
        method,
        headers: {
          Authorization: `token ${this.settings.apiKey}:${this.settings.apiSecret}`,
          Accept: 'application/json',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(this.settings.timeoutSeconds * 1000),
      });
    } catch (err) {
      throw new ErpnextWriteError(`Could not reach ERPNext: ${(err as Error).message}`, true);
    }
    const text = await response.text();
    if (!response.ok) throw new ErpnextWriteError(`ERPNext ${response.status} on ${what}: ${erpMessage(text)}`, response.status >= 500 || response.status === 429, response.status);
    try {
      const json = JSON.parse(text) as Record<string, unknown>;
      return (json[key] ?? {}) as Row;
    } catch {
      throw new ErpnextWriteError(`ERPNext sent a non-JSON answer on ${what}.`, true);
    }
  }

  /**
   * GET with retries for network failures and ERPNext 5xx errors.
   * A 4xx (e.g. 401/403: wrong API key or permissions) fails at once.
   */
  private async get(url: string, doctype: string): Promise<unknown> {
    let lastError = '';
    for (let attempt = 0; attempt <= RETRIES; attempt++) {
      if (attempt > 0) await this.sleep(2000 * 2 ** (attempt - 1));

      let response: Response;
      try {
        response = await this.fetchFn(url, {
          headers: {
            Authorization: `token ${this.settings.apiKey}:${this.settings.apiSecret}`,
            Accept: 'application/json',
          },
          signal: AbortSignal.timeout(this.settings.timeoutSeconds * 1000),
        });
      } catch (err) {
        lastError = `Could not reach ERPNext at ${this.settings.url}: ${(err as Error).message}`;
        continue;
      }

      if (response.status >= 500) {
        lastError = `ERPNext returned HTTP ${response.status} for ${doctype}: ${(await response.text()).slice(0, 300)}`;
        continue;
      }
      if (response.status >= 400) {
        throw new ErpnextError(`ERPNext returned HTTP ${response.status} for ${doctype}: ${(await response.text()).slice(0, 300)}`);
      }

      try {
        return await response.json();
      } catch {
        throw new ErpnextError(`ERPNext sent a non-JSON answer for ${doctype}.`);
      }
    }
    throw new ErpnextError(lastError);
  }
}
