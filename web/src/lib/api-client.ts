import type { ApiError, ApiErrorEnvelope } from '@/types/api';

/**
 * Thin fetch wrapper for the DevPulse REST API.
 *
 * - All requests use relative "/api/v1/..." paths. In development the Vite
 *   proxy forwards them to the API origin (http://localhost:3000), so the
 *   devpulse_session HttpOnly cookie stays on a single origin and no CORS
 *   configuration is required.
 * - credentials: "include" sends the session cookie.
 * - A 401 with code UNAUTHENTICATED or SESSION_EXPIRED clears the local
 *   authenticated state via the registered sessionLost handler (the SPA must
 *   not read or copy devpulse_session itself).
 */

const BASE = '/api/v1';

export class ApiRequestError extends Error {
  readonly code: string;
  readonly status: number;
  readonly details: Record<string, unknown> | null;
  readonly correlationId: string;

  constructor(opts: {
    code: string;
    message: string;
    status: number;
    details?: Record<string, unknown> | null;
    correlationId?: string;
  }) {
    super(opts.message);
    this.name = 'ApiRequestError';
    this.code = opts.code;
    this.status = opts.status;
    this.details = opts.details ?? null;
    this.correlationId = opts.correlationId ?? 'unknown';
  }

  get envelope(): ApiError {
    return {
      code: this.code,
      message: this.message,
      details: this.details,
      correlationId: this.correlationId,
    };
  }
}

type SessionLostHandler = () => void;
let sessionLostHandler: SessionLostHandler | null = null;
let sessionLostFired = false;

export function setSessionLostHandler(fn: SessionLostHandler | null): void {
  sessionLostHandler = fn;
  sessionLostFired = false;
}

function correlationId(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return Math.random().toString(36).slice(2) + Date.now().toString(36);
  }
}

export interface RequestOptions {
  signal?: AbortSignal;
  query?: Record<string, string | number | boolean | undefined | null>;
  body?: unknown;
  /** Send even when the body is undefined (useful for empty POSTs). */
  allowEmptyBody?: boolean;
}

function buildUrl(path: string, query?: RequestOptions['query']): string {
  const url = path.startsWith('http') ? path : `${BASE}${path}`;
  if (!query) return url;
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value === undefined || value === null) continue;
    params.append(key, String(value));
  }
  const qs = params.toString();
  return qs ? `${url}?${qs}` : url;
}

async function request<T>(
  method: string,
  path: string,
  opts: RequestOptions = {},
): Promise<T> {
  const headers: Record<string, string> = { 'X-Correlation-ID': correlationId() };
  const hasBody = opts.body !== undefined || opts.allowEmptyBody;
  if (hasBody && opts.body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }

  let res: Response;
  try {
    res = await fetch(buildUrl(path, opts.query), {
      method,
      headers,
      credentials: 'include',
      signal: opts.signal,
      body: hasBody && opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiRequestError({
      code: 'NETWORK_ERROR',
      message: 'Could not reach the DevPulse API. Check that the server is running.',
      status: 0,
    });
  }

  if (res.status === 204) {
    return undefined as T;
  }

  const isJson = res.headers.get('content-type')?.includes('application/json');
  const payload = isJson ? await res.json().catch(() => null) : null;

  if (!res.ok) {
    const envelope = (payload ?? {}) as Partial<ApiErrorEnvelope>;
    const errShape = envelope.error ?? {
      code: 'HTTP_ERROR',
      message: `Request failed with status ${res.status}.`,
      correlationId: headers['X-Correlation-ID'],
    };

    // Surface validation details when available.
    let message = errShape.message ?? `Request failed with status ${res.status}.`;
    const details = (errShape.details ?? null) as Record<string, unknown> | null;
    if (errShape.code === 'VALIDATION_ERROR' && details) {
      const issues = (details as { issues?: Array<{ message?: string; path?: unknown[] }> }).issues;
      if (Array.isArray(issues) && issues.length > 0) {
        message = issues.map((i) => i.message).filter(Boolean).join('; ') || message;
      }
    }

    if (
      res.status === 401 &&
      (errShape.code === 'UNAUTHENTICATED' || errShape.code === 'SESSION_EXPIRED') &&
      sessionLostHandler &&
      !sessionLostFired
    ) {
      sessionLostFired = true;
      sessionLostHandler();
    }

    throw new ApiRequestError({
      code: errShape.code ?? 'HTTP_ERROR',
      message,
      status: res.status,
      details,
      correlationId: errShape.correlationId ?? headers['X-Correlation-ID'],
    });
  }

  return (payload ?? undefined) as T;
}

export const apiGet = <T>(path: string, query?: RequestOptions['query'], signal?: AbortSignal) =>
  request<T>('GET', path, { query, signal });

export const apiPost = <T>(path: string, body?: unknown, signal?: AbortSignal) =>
  request<T>('POST', path, { body, allowEmptyBody: true, signal });

export const apiPatch = <T>(path: string, body?: unknown, signal?: AbortSignal) =>
  request<T>('PATCH', path, { body, allowEmptyBody: true, signal });

export const apiDelete = <T>(path: string, signal?: AbortSignal) =>
  request<T>('DELETE', path, { signal });
