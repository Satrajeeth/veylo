const SECRET_PATTERNS: RegExp[] = [
  /ghp_[A-Za-z0-9_]{20,}/g,
  /gho_[A-Za-z0-9_]{20,}/g,
  /ghu_[A-Za-z0-9_]{20,}/g,
  /ghs_[A-Za-z0-9_]{20,}/g,
  /ghr_[A-Za-z0-9_]{20,}/g,
  /github_pat_[A-Za-z0-9_]{20,}/g,
  /Bearer\s+[A-Za-z0-9._~+/=-]+/gi,
  /token\s+[A-Za-z0-9._~+/=-]{10,}/gi,
  /authorization["']?\s*[:=]\s*["']?[^"',\s}]+/gi,
];

const SENSITIVE_KEYS = new Set([
  'authorization',
  'access_token',
  'refresh_token',
  'token',
  'pat',
  'secret',
  'client_secret',
  'password',
  'cookie',
  'set-cookie',
]);

export function redactString(input: string): string {
  let out = input;
  for (const pattern of SECRET_PATTERNS) {
    out = out.replace(pattern, (match) => {
      if (match.toLowerCase().startsWith('bearer ')) return 'Bearer [REDACTED]';
      if (match.toLowerCase().startsWith('token ')) return 'token [REDACTED]';
      if (match.toLowerCase().includes('authorization')) return 'authorization: [REDACTED]';
      return '[REDACTED]';
    });
  }
  return out;
}

export function redactValue<T>(value: T): T {
  if (typeof value === 'string') {
    return redactString(value) as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactValue(item)) as unknown as T;
  }
  if (value && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEYS.has(k.toLowerCase())) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactValue(v);
      }
    }
    return out as T;
  }
  return value;
}

export function safeErrorMessage(error: unknown): string {
  if (error instanceof Error) {
    return redactString(error.message);
  }
  return redactString(String(error));
}
