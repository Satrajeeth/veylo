import { redactString } from '../../security/redact';

export const GITHUB_MIN_SCOPES = ['repo', 'project', 'read:org'] as const;

export interface DeviceCodeResponse {
  device_code: string;
  user_code: string;
  verification_uri: string;
  expires_in: number;
  interval: number;
}

export interface DeviceTokenResult {
  status: 'ok' | 'pending' | 'slow_down' | 'expired' | 'denied' | 'error';
  accessToken?: string;
  scope?: string[];
  error?: string;
}

/**
 * Starts GitHub OAuth Device Flow directly (no client secret needed on native apps).
 * On Web/PWA, point `endpointBase` at the optional stateless Cloudflare Worker
 * because GitHub blocks browser CORS on `github.com/login/*`.
 */
export async function startGitHubDeviceFlow(args: {
  clientId: string;
  scopes?: string[];
  endpointBase?: string;
  fetchImpl?: typeof fetch;
}): Promise<DeviceCodeResponse> {
  const fetchImpl = args.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const base = (args.endpointBase ?? 'https://github.com').replace(/\/$/, '');
  const res = await fetchImpl(`${base}/login/device/code`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_id: args.clientId,
      scope: (args.scopes ?? [...GITHUB_MIN_SCOPES]).join(' '),
    }),
  });
  if (!res.ok) {
    throw new Error(`Device flow start failed (${res.status}).`);
  }
  return (await res.json()) as DeviceCodeResponse;
}

export async function pollGitHubDeviceToken(args: {
  clientId: string;
  deviceCode: string;
  endpointBase?: string;
  fetchImpl?: typeof fetch;
}): Promise<DeviceTokenResult> {
  const fetchImpl = args.fetchImpl ?? globalThis.fetch.bind(globalThis);
  const base = (args.endpointBase ?? 'https://github.com').replace(/\/$/, '');
  const res = await fetchImpl(`${base}/login/oauth/access_token`, {
    method: 'POST',
    headers: {
      Accept: 'application/json',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      client_id: args.clientId,
      device_code: args.deviceCode,
      grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
    }),
  });
  if (!res.ok) {
    return { status: 'error', error: `HTTP ${res.status}` };
  }
  const data = (await res.json()) as {
    access_token?: string;
    scope?: string;
    error?: string;
    error_description?: string;
  };
  if (data.access_token) {
    return {
      status: 'ok',
      accessToken: data.access_token,
      scope: data.scope ? data.scope.split(/[,\s]+/).filter(Boolean) : [],
    };
  }
  switch (data.error) {
    case 'authorization_pending':
      return { status: 'pending' };
    case 'slow_down':
      return { status: 'slow_down' };
    case 'expired_token':
      return { status: 'expired', error: 'Device code expired.' };
    case 'access_denied':
      return { status: 'denied', error: 'Authorization was cancelled.' };
    default:
      return {
        status: 'error',
        error: redactString(data.error_description ?? data.error ?? 'Unknown OAuth error'),
      };
  }
}

export function looksLikeGitHubToken(raw: string): boolean {
  const trimmed = raw.trim();
  return (
    trimmed.startsWith('ghp_') ||
    trimmed.startsWith('gho_') ||
    trimmed.startsWith('github_pat_') ||
    trimmed.length >= 20
  );
}
