import { ProviderHttpError, type RateLimitSnapshot } from '../contracts/provider';
import { redactString } from '../../security/redact';

export interface GitHubClientOptions {
  token: string;
  baseUrl?: string;
  graphqlUrl?: string;
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export interface RestResponse<T> {
  status: number;
  notModified: boolean;
  etag: string | null;
  nextUrl: string | null;
  headers: Headers;
  data: T | null;
}

function parseNextLink(linkHeader: string | null): string | null {
  if (!linkHeader) return null;
  for (const part of linkHeader.split(',')) {
    const match = part.match(/<([^>]+)>;\s*rel="next"/);
    if (match) return match[1];
  }
  return null;
}

export class GitHubHttpClient {
  private readonly baseUrl: string;
  private readonly graphqlUrl: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private rateLimit: RateLimitSnapshot = {
    remaining: null,
    limit: null,
    resetAt: null,
    retryAfterMs: null,
  };

  constructor(private readonly options: GitHubClientOptions) {
    this.baseUrl = (options.baseUrl ?? 'https://api.github.com').replace(/\/$/, '');
    this.graphqlUrl = options.graphqlUrl ?? `${this.baseUrl}/graphql`;
    if (!this.baseUrl.startsWith('https://')) {
      throw new Error('GitHubHttpClient enforces HTTPS-only API communication.');
    }
    this.timeoutMs = options.timeoutMs ?? 15_000;
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
  }

  getRateLimit(): RateLimitSnapshot {
    return { ...this.rateLimit };
  }

  private captureRateLimit(headers: Headers): void {
    const rem = headers.get('x-ratelimit-remaining');
    const lim = headers.get('x-ratelimit-limit');
    const reset = headers.get('x-ratelimit-reset');
    const retryAfter = headers.get('retry-after');

    this.rateLimit = {
      remaining: rem !== null ? Number(rem) : this.rateLimit.remaining,
      limit: lim !== null ? Number(lim) : this.rateLimit.limit,
      resetAt: reset !== null ? new Date(Number(reset) * 1000).toISOString() : this.rateLimit.resetAt,
      retryAfterMs: retryAfter !== null ? Math.max(0, Number(retryAfter) * 1000) : null,
    };
  }

  async request<T>(
    pathOrUrl: string,
    init: {
      method?: string;
      body?: unknown;
      etag?: string | null;
      accept?: string;
    } = {},
  ): Promise<RestResponse<T>> {
    const url = pathOrUrl.startsWith('https://')
      ? pathOrUrl
      : `${this.baseUrl}${pathOrUrl.startsWith('/') ? '' : '/'}${pathOrUrl}`;

    if (!url.startsWith('https://')) {
      throw new Error('Refusing non-HTTPS request.');
    }

    const headers: Record<string, string> = {
      Accept: init.accept ?? 'application/vnd.github+json',
      Authorization: `Bearer ${this.options.token}`,
      'X-GitHub-Api-Version': '2022-11-28',
    };
    if (init.etag) {
      headers['If-None-Match'] = init.etag;
    }
    if (init.body !== undefined) {
      headers['Content-Type'] = 'application/json';
    }

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const res = await this.fetchImpl(url, {
        method: init.method ?? 'GET',
        headers,
        body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
        signal: controller.signal,
      });

      this.captureRateLimit(res.headers);

      if (res.status === 304) {
        return {
          status: 304,
          notModified: true,
          etag: res.headers.get('etag') ?? init.etag ?? null,
          nextUrl: null,
          headers: res.headers,
          data: null,
        };
      }

      if (!res.ok) {
        let message = `GitHub API error (${res.status})`;
        try {
          const text = await res.text();
          if (text) {
            const parsed = JSON.parse(text) as { message?: string };
            if (parsed.message) message = `${message}: ${redactString(parsed.message)}`;
          }
        } catch {
          // keep generic message
        }
        throw new ProviderHttpError(
          message,
          res.status,
          this.rateLimit.retryAfterMs,
          this.rateLimit.resetAt,
        );
      }

      const data = res.status === 204 ? null : ((await res.json()) as T);
      return {
        status: res.status,
        notModified: false,
        etag: res.headers.get('etag'),
        nextUrl: parseNextLink(res.headers.get('link')),
        headers: res.headers,
        data,
      };
    } finally {
      clearTimeout(timer);
    }
  }

  async paginate<T>(initialPath: string, maxPages = 10): Promise<T[]> {
    const out: T[] = [];
    let next: string | null = initialPath;
    for (let page = 0; page < maxPages && next; page += 1) {
      const res: RestResponse<T[]> = await this.request<T[]>(next);
      if (Array.isArray(res.data)) {
        out.push(...res.data);
      }
      next = res.nextUrl;
    }
    return out;
  }

  async graphql<T>(query: string, variables: Record<string, unknown> = {}): Promise<T> {
    const res = await this.request<{ data?: T; errors?: { message: string }[] }>(this.graphqlUrl, {
      method: 'POST',
      body: { query, variables },
    });
    if (res.data?.errors && res.data.errors.length > 0) {
      const msg = res.data.errors.map((e) => redactString(e.message)).join('; ');
      throw new ProviderHttpError(`GitHub GraphQL error: ${msg}`, 400);
    }
    if (!res.data?.data) {
      throw new ProviderHttpError('GitHub GraphQL returned empty data.', 502);
    }
    return res.data.data;
  }
}
