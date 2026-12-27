import { describe, expect, it, vi } from 'vitest';
import { GitHubProvider } from '../../src/core/providers/github/provider';
import { pollGitHubDeviceToken, startGitHubDeviceFlow } from '../../src/core/providers/github/auth';
import { ProviderHttpError } from '../../src/core/providers/contracts/provider';

describe('GitHub REST + GraphQL provider & OAuth Device Flow', () => {
  it('handles ETag 304, rate-limit headers, and REST pagination', async () => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes('/user/repos') && !u.includes('page=2')) {
        return new Response(
          JSON.stringify([
            {
              id: 1,
              node_id: 'R_1',
              owner: { login: 'sat' },
              name: 'veylo',
              full_name: 'sat/veylo',
              private: false,
              default_branch: 'main',
              open_issues_count: 2,
              updated_at: '2026-12-27T00:00:00Z',
            },
          ]),
          {
            status: 200,
            headers: {
              'x-ratelimit-remaining': '4990',
              'x-ratelimit-limit': '5000',
              link: '<https://api.github.com/user/repos?page=2>; rel="next"',
            },
          },
        );
      }
      if (u.includes('page=2')) {
        return new Response(
          JSON.stringify([
            {
              id: 2,
              node_id: 'R_2',
              owner: { login: 'sat' },
              name: 'tools',
              full_name: 'sat/tools',
              private: true,
              default_branch: 'main',
              open_issues_count: 0,
              updated_at: '2026-12-26T00:00:00Z',
            },
          ]),
          { status: 200 },
        );
      }
      if (u.includes('/issues')) {
        return new Response(null, { status: 304, headers: { etag: '"abc"' } });
      }
      return new Response(JSON.stringify({ message: 'Not found' }), { status: 404 });
    });

    const provider = new GitHubProvider({ token: 'ghp_testtoken123456789012345', fetchImpl: fetchMock as typeof fetch });
    const repos = await provider.listRepositories();
    expect(repos.map((r) => r.fullName)).toEqual(['sat/veylo', 'sat/tools']);
    expect(provider.getRateLimit().remaining).toBe(4990);

    const pull = await provider.pullRepositoryIssues({ owner: 'sat', repo: 'veylo', etag: '"abc"' });
    expect(pull.notModified).toBe(true);
    expect(pull.etag).toBe('"abc"');
  });

  it('throws ProviderHttpError with retry-after on 429 and redacts secrets', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ message: 'rate limited ghp_1234567890abcdefghijklmnop' }), {
        status: 429,
        headers: { 'retry-after': '12' },
      }),
    );
    const provider = new GitHubProvider({ token: 'ghp_testtoken123456789012345', fetchImpl: fetchMock as typeof fetch });
    await expect(provider.getViewer()).rejects.toSatisfy((err: unknown) => {
      return (
        err instanceof ProviderHttpError &&
        err.status === 429 &&
        err.retryAfterMs === 12000 &&
        !err.message.includes('ghp_1234567890')
      );
    });
  });

  it('supports OAuth Device Flow start & token polling', async () => {
    let call = 0;
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const u = String(url);
      if (u.endsWith('/login/device/code')) {
        return new Response(
          JSON.stringify({
            device_code: 'dev-123',
            user_code: 'ABCD-1234',
            verification_uri: 'https://github.com/login/device',
            expires_in: 900,
            interval: 5,
          }),
          { status: 200 },
        );
      }
      call += 1;
      if (call === 1) {
        return new Response(JSON.stringify({ error: 'authorization_pending' }), { status: 200 });
      }
      return new Response(JSON.stringify({ access_token: 'gho_demo_ok_token', scope: 'repo project' }), {
        status: 200,
      });
    });

    const start = await startGitHubDeviceFlow({ clientId: 'cid', fetchImpl: fetchMock as typeof fetch });
    expect(start.user_code).toBe('ABCD-1234');
    expect((await pollGitHubDeviceToken({ clientId: 'cid', deviceCode: start.device_code, fetchImpl: fetchMock as typeof fetch })).status).toBe('pending');
    const ok = await pollGitHubDeviceToken({ clientId: 'cid', deviceCode: start.device_code, fetchImpl: fetchMock as typeof fetch });
    expect(ok.status).toBe('ok');
    expect(ok.scope).toEqual(['repo', 'project']);
  });
});
