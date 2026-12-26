import type { Config } from '../config.js';
import { validateCallPage, runoUsers, RunoContractError } from './contract.js';

type Settings = Config['runo'];
export type RunoTransport = (url: string, init: RequestInit) => Promise<Response>;
export type RunoAuth = (key: string) => Record<string, string>;
export type Budget = { acquire: () => Promise<void>; noteRateLimit?: (retryAfterSeconds?: number) => Promise<void> };
export class RunoError extends Error {
  constructor(public readonly kind: 'disabled' | 'verification' | 'quota' | 'plan' | 'auth' | 'transient' | 'contract', message: string) { super(message); }
}

/** Fixture-only local budget; live deployments must use SharedRunoBudget. */
export class LocalRunoBudget implements Budget {
  private daily = 0;
  private day = '';
  private burst: number[] = [];
  constructor(private readonly dailyMax: number, private readonly burstMax: number, private readonly now = () => Date.now()) {}
  async acquire(): Promise<void> {
    const now = this.now();
    const day = new Date(now).toISOString().slice(0, 10);
    if (day !== this.day) { this.day = day; this.daily = 0; }
    this.burst = this.burst.filter((at) => now - at < 10_000);
    if (this.daily >= this.dailyMax || this.burst.length >= this.burstMax) throw new RunoError('quota', 'Runo local request budget exhausted.');
    this.daily++;
    this.burst.push(now);
  }
}

export class RunoClient {
  private readonly maxAttempts: number;
  constructor(private readonly settings: Settings, private readonly transport?: RunoTransport,
    private readonly auth?: RunoAuth, private readonly budget?: Budget,
    private readonly sleep: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
    maxAttempts = 3) {
    this.maxAttempts = Math.max(1, Math.min(Math.trunc(maxAttempts) || 1, 3));
  }

  private async get(path: '/call/logs' | '/user', query?: URLSearchParams): Promise<unknown> {
    if (!this.settings.enabled) throw new RunoError('disabled', 'Runo integration is disabled.');
    // No default network transport or auth adapter; Phase 4A does not wire live access.
    if (!this.transport || !this.auth || !this.budget) throw new RunoError('verification', 'Runo transport, authentication and shared budget must be explicitly configured.');
    if (!this.settings.apiKey) throw new RunoError('verification', 'Runo API credential is not configured.');
    if (this.settings.base !== 'https://api.runo.in/v1') throw new RunoError('verification', 'Runo API base must match the documented production URL.');
    const url = `${this.settings.base}${path}${query ? `?${query}` : ''}`;
    for (let attempt = 0; attempt < this.maxAttempts; attempt++) {
      await this.budget.acquire(); // every retry consumes company quota
      let response: Response;
      try {
        response = await this.transport(url, { method: 'GET', headers: { Accept: 'application/json', ...this.auth(this.settings.apiKey) }, signal: AbortSignal.timeout(this.settings.timeoutSeconds * 1000) });
      } catch (err) {
        if (err instanceof RunoError && err.kind !== 'transient') throw err;
        if (attempt < this.maxAttempts - 1) { await this.sleep(200 * 2 ** attempt); continue; }
        throw new RunoError('transient', 'Runo request failed or timed out.');
      }
      if (response.status >= 300 && response.status < 400) throw new RunoError('contract', 'Runo returned an unexpected redirect.');
      if (response.status === 402) throw new RunoError('plan', 'Runo plan or history window does not allow this request.');
      if (response.status === 401 || response.status === 403) throw new RunoError('auth', 'Runo rejected the credential or permission.');
      if (response.status === 429) {
        const retryAfter = response.headers.get('retry-after');
        await this.budget.noteRateLimit?.(retryAfter && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined);
        throw new RunoError('quota', 'Runo quota or burst limit reached; retry after provider reset.');
      }
      if (response.status >= 500 && attempt < this.maxAttempts - 1) { await this.sleep(200 * 2 ** attempt); continue; }
      if (!response.ok) throw new RunoError('transient', `Runo HTTP ${response.status}.`);
      try { return await response.json(); }
      catch { throw new RunoError('contract', 'Runo returned malformed JSON.'); }
    }
    throw new RunoError('transient', 'Runo request failed after bounded retries.');
  }

  async callLogs(date: string, pageNo: number, processName = 'all') {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !Number.isInteger(pageNo) || pageNo < 1) throw new RunoContractError('Invalid historical date or page.');
    const query = new URLSearchParams({ date, pageNo: String(pageNo), processName, isLatestOnly: 'false' });
    const payload = await this.get('/call/logs', query);
    try { return validateCallPage(payload, pageNo); }
    catch { throw new RunoError('contract', 'Unexpected Runo call-log response.'); }
  }

  async users() {
    const parsed = runoUsers.safeParse(await this.get('/user'));
    if (!parsed.success) throw new RunoError('contract', 'Unexpected Runo user response.');
    return parsed.data.data;
  }
}
