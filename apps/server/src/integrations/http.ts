import type { z } from 'zod';

export class IntegrationError extends Error {
  constructor(
    readonly service: string,
    message: string,
    readonly status?: number,
    options?: { cause?: unknown },
  ) {
    super(message, options);
    this.name = 'IntegrationError';
  }
}

export interface HttpClientOptions {
  /** Used in error messages, e.g. "Sonarr". */
  service: string;
  baseUrl: string;
  headers?: Record<string, string>;
  /** Query params added to every request (e.g. Tautulli apikey). Never included in errors. */
  query?: Record<string, string>;
  timeoutMs?: number;
}

export type QueryValue = string | number | boolean | undefined;

export function joinUrl(baseUrl: string, path: string): URL {
  const base = baseUrl.replace(/\/+$/, '');
  // An empty path means the base itself (Tautulli's endpoint is exactly /api/v2, no slash).
  const suffix = path === '' ? '' : path.startsWith('/') ? path : `/${path}`;
  return new URL(base + suffix);
}

/**
 * Small typed wrapper around the built-in fetch. Responses are validated with zod so that
 * unexpected API changes surface as clear errors instead of undefined values deep in the sync.
 */
export class HttpClient {
  private readonly timeoutMs: number;

  constructor(private readonly opts: HttpClientOptions) {
    this.timeoutMs = opts.timeoutMs ?? 15_000;
  }

  get service(): string {
    return this.opts.service;
  }

  buildUrl(path: string, query: Record<string, QueryValue> = {}): URL {
    const url = joinUrl(this.opts.baseUrl, path);
    for (const [k, v] of Object.entries({ ...this.opts.query, ...query })) {
      if (v !== undefined) url.searchParams.set(k, String(v));
    }
    return url;
  }

  async raw(
    path: string,
    init: {
      method?: 'GET' | 'POST' | 'DELETE';
      query?: Record<string, QueryValue>;
      headers?: Record<string, string>;
      /** Overrides the client's timeout for this request. */
      timeoutMs?: number;
    } = {},
  ): Promise<Response> {
    const url = this.buildUrl(path, init.query);
    const timeoutMs = init.timeoutMs ?? this.timeoutMs;
    let res: Response;
    try {
      res = await fetch(url, {
        method: init.method ?? 'GET',
        headers: { Accept: 'application/json', ...this.opts.headers, ...init.headers },
        signal: AbortSignal.timeout(timeoutMs),
        // Never follow redirects: fetch would resend the key headers (and a DELETE) to wherever
        // the server points.
        redirect: 'manual',
      });
    } catch (err) {
      const reason =
        err instanceof Error && err.name === 'TimeoutError'
          ? `timed out after ${timeoutMs} ms`
          : describeFetchError(err);
      throw new IntegrationError(
        this.opts.service,
        `Could not reach ${this.opts.service} at ${safeOrigin(url)}: ${reason}`,
        undefined,
        { cause: err },
      );
    }
    if (res.status >= 300 && res.status < 400) {
      const to = res.headers.get('location');
      let where = '';
      try {
        if (to) where = ` to ${new URL(to, url).origin}`;
      } catch {
        // Unparseable location: leave it out.
      }
      throw new IntegrationError(
        this.opts.service,
        `${this.opts.service} redirected${where}; enter the final URL instead`,
        res.status,
      );
    }
    if (!res.ok) {
      if (res.status === 404) {
        throw new IntegrationError(
          this.opts.service,
          `${this.opts.service} returned HTTP 404 (not found)`,
          404,
        );
      }
      const hint = res.status === 401 || res.status === 403 ? ' (check the API key / token)' : '';
      throw new IntegrationError(
        this.opts.service,
        `${this.opts.service} returned HTTP ${res.status}${hint}`,
        res.status,
      );
    }
    return res;
  }

  async getJson<S extends z.ZodType>(
    path: string,
    schema: S,
    init: {
      query?: Record<string, QueryValue>;
      headers?: Record<string, string>;
      timeoutMs?: number;
    } = {},
  ): Promise<z.infer<S>> {
    const res = await this.raw(path, init);
    let body: unknown;
    try {
      body = await res.json();
    } catch (err) {
      throw new IntegrationError(
        this.opts.service,
        `${this.opts.service} did not return JSON (is the URL correct?)`,
        res.status,
        { cause: err },
      );
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      throw new IntegrationError(
        this.opts.service,
        `Unexpected response from ${this.opts.service}: ${issue?.path.join('.') ?? ''} ${issue?.message ?? ''}`.trim(),
        res.status,
        { cause: parsed.error },
      );
    }
    return parsed.data;
  }
}

function safeOrigin(url: URL): string {
  return url.origin;
}

/**
 * A short reason for a network error. Messages from fetch can contain the full request URL
 * (with the Tautulli apikey in its query), so URLs are always cut out.
 */
export function describeFetchError(err: unknown): string {
  if (err instanceof Error) {
    const cause = (err as { cause?: { code?: string; message?: string } }).cause;
    return redactUrls(cause?.code ?? cause?.message ?? err.message);
  }
  return redactUrls(String(err));
}

const redactUrls = (s: string) => s.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, '<url>');

/** Convert a unix timestamp in seconds (as number or string) to ISO, or null. */
export function unixToIso(value: number | string | null | undefined): string | null {
  if (value === null || value === undefined || value === '') return null;
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n <= 0) return null;
  return new Date(n * 1000).toISOString();
}
