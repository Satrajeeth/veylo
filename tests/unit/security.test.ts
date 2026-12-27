import { describe, expect, it } from 'vitest';
import { redactString, redactValue, safeErrorMessage } from '../../src/core/security/redact';

describe('security / secret redaction', () => {
  it('redacts GitHub tokens and authorization headers in strings', () => {
    const sample =
      'Failed calling API with ghp_1234567890abcdefghijklmnop and github_pat_1234567890_abcdefghijklmnop and Bearer eyJhbGciOiJIUzI1NiJ9';
    const out = redactString(sample);
    expect(out).not.toContain('ghp_1234567890');
    expect(out).not.toContain('github_pat_1234567890');
    expect(out).not.toContain('eyJhbGciOiJIUzI1NiJ9');
    expect(out).toContain('[REDACTED]');
  });

  it('redacts sensitive object keys recursively', () => {
    const obj = {
      ok: true,
      token: 'secret-value-123',
      nested: { Authorization: 'Bearer abcdefghijklmnop', note: 'safe text' },
    };
    const out = redactValue(obj);
    expect(out.token).toBe('[REDACTED]');
    expect(out.nested.Authorization).toBe('[REDACTED]');
    expect(out.nested.note).toBe('safe text');
  });

  it('sanitizes Error instances', () => {
    const err = new Error('Header token gho_abcdefghijklmnopqrstuvwxyz leaked');
    expect(safeErrorMessage(err)).not.toContain('gho_abcdef');
  });
});
