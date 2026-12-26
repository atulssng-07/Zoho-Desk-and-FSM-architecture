import type { Config } from '../config.js';
import { RunoClient, RunoError, type Budget, type RunoAuth, type RunoTransport } from './client.js';

export const RUNO_ALLOWED_BASE = 'https://api.runo.in/v1';
export const MAX_RUNO_RESPONSE_BYTES = 5_000_000;
const RUNO_ALLOWED_ORIGIN = 'https://api.runo.in';
const ALLOWED_METHODS = new Set(['GET']);

/** Read a response body with a strict byte ceiling, regardless of Content-Length headers. */
async function readBoundedResponse(response: Response, maxBytes: number): Promise<Response> {
  if (!response.body) {
    return response;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new RunoError('contract', 'Runo response exceeded maximum allowed size.');
      }
      chunks.push(value);
    }
  } catch (err) {
    if (err instanceof RunoError) throw err;
    throw new RunoError('transient', 'Runo request failed or timed out.');
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  const headers = new Headers(response.headers);
  headers.delete('content-encoding');
  headers.set('content-length', String(total));
  return new Response(merged, { status: response.status, statusText: response.statusText, headers });
}

export type LiveTransportOptions = {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
};

/**
 * Validate outbound Runo URLs: HTTPS only, exact production origin, /v1/ prefix,
 * no embedded credentials, and no fragment.
 */
export function assertSafeRunoUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new RunoError('verification', 'Runo request URL is invalid.');
  }
  if (
    parsed.protocol !== 'https:' ||
    parsed.origin !== RUNO_ALLOWED_ORIGIN ||
    !parsed.pathname.startsWith('/v1/') ||
    parsed.username ||
    parsed.password ||
    parsed.hash
  ) {
    throw new RunoError('verification', 'Runo request URL violates read-only origin policy.');
  }
  return parsed;
}

/**
 * Production-grade read-only HTTPS transport for Runo API.
 * - Rejects non-GET methods.
 * - Rejects unexpected redirects (redirect: 'error' + explicit 3xx guard).
 * - Enforces explicit timeout.
 * - Validates JSON Content-Type on 2xx responses.
 * - Never includes credentials, URLs, or response bodies in error messages.
 */
export function createRunoTransport(options: LiveTransportOptions = {}): RunoTransport {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const timeoutMs = Math.max(1_000, Math.min(options.timeoutMs ?? 15_000, 120_000));

  return async (rawUrl: string, init: RequestInit): Promise<Response> => {
    const method = (init.method ?? 'GET').toUpperCase();
    if (!ALLOWED_METHODS.has(method)) {
      throw new RunoError('verification', 'Runo transport permits GET requests only.');
    }
    const url = assertSafeRunoUrl(rawUrl);
    if (typeof fetchImpl !== 'function') {
      throw new RunoError('verification', 'No HTTP fetch implementation is available.');
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    const signal = init.signal
      ? AbortSignal.any([init.signal, controller.signal])
      : controller.signal;

    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method: 'GET',
        headers: init.headers,
        redirect: 'error',
        signal,
      });
    } catch {
      throw new RunoError('transient', 'Runo request failed or timed out.');
    } finally {
      clearTimeout(timer);
    }

    if (response.status >= 300 && response.status < 400) {
      throw new RunoError('contract', 'Runo returned an unexpected redirect.');
    }
    if (response.ok) {
      const contentType = response.headers.get('content-type') ?? '';
      if (!contentType.toLowerCase().includes('application/json')) {
        throw new RunoError('contract', 'Runo returned a non-JSON content type.');
      }
      const contentLength = response.headers.get('content-length');
      if (contentLength && /^\d+$/.test(contentLength) && Number(contentLength) > MAX_RUNO_RESPONSE_BYTES) {
        await response.body?.cancel().catch(() => {});
        throw new RunoError('contract', 'Runo response exceeded maximum allowed size.');
      }
      return readBoundedResponse(response, MAX_RUNO_RESPONSE_BYTES);
    }
    return response;
  };
}

/**
 * Explicit auth header adapter. Callers must pass the verified header name
 * (e.g. from provider documentation) — never silently guessed for live calls.
 */
export function createRunoAuthAdapter(headerName: string): RunoAuth {
  const trimmed = headerName.trim();
  if (!trimmed || !/^[A-Za-z0-9-]+$/.test(trimmed)) {
    throw new RunoError('verification', 'Runo authentication header name is invalid or missing.');
  }
  return (apiKey: string): Record<string, string> => {
    if (!apiKey || !apiKey.trim()) {
      throw new RunoError('verification', 'Runo API credential is not configured.');
    }
    if (/[\r\n]/.test(apiKey)) {
      throw new RunoError('verification', 'Runo API credential contains invalid control characters.');
    }
    return { [trimmed]: apiKey.trim() };
  };
}

export type LiveClientOptions = {
  authHeaderName: string;
  fetchImpl?: typeof fetch;
  /** Controlled live verification defaults to 1 (no automatic retries). */
  maxAttempts?: number;
};

/**
 * Construct a fail-closed, read-only RunoClient backed by the shared database budget.
 * Never wired into application startup; intended only for approved, bounded Phase 4B runs.
 */
export function createLiveRunoClient(
  settings: Config['runo'],
  budget: Budget | undefined,
  options: LiveClientOptions,
): RunoClient {
  if (!settings.enabled) {
    throw new RunoError('disabled', 'Runo integration is disabled.');
  }
  if (!budget) {
    throw new RunoError('verification', 'Runo shared budget is required for live requests.');
  }
  if (!settings.accountKey || !settings.accountKey.trim()) {
    throw new RunoError('verification', 'Runo account key is required for shared budget enforcement.');
  }
  if (!Number.isInteger(settings.dailyBudget) || settings.dailyBudget <= 0) {
    throw new RunoError('quota', 'Runo daily request budget is zero; outbound requests are blocked.');
  }
  if (!settings.apiKey || !settings.apiKey.trim()) {
    throw new RunoError('verification', 'Runo API credential is not configured.');
  }
  if (settings.base !== RUNO_ALLOWED_BASE) {
    throw new RunoError('verification', 'Runo API base must match the documented production URL.');
  }

  const transport = createRunoTransport({
    fetchImpl: options.fetchImpl,
    timeoutMs: settings.timeoutSeconds * 1000,
  });
  const auth = createRunoAuthAdapter(options.authHeaderName);
  const maxAttempts = Math.max(1, Math.min(options.maxAttempts ?? 1, 3));
  return new RunoClient(settings, transport, auth, budget, undefined, maxAttempts);
}
