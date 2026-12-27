import 'fake-indexeddb/auto';
import { describe, expect, it, vi } from 'vitest';
import { runCli } from '../../src/cli/index';
import { handleMcpRequest } from '../../src/mcp/server';
import { DexieStorageAdapter } from '../../src/storage/indexeddb';
import { seedDemoWorkspace } from '../../src/core/demo/seed';
import { handleRequest } from '../../worker/auth/src/index';
import { GitLabProvider } from '../../src/core/providers/gitlab/provider';
import { AzureDevOpsProvider } from '../../src/core/providers/azure-devops/provider';
import { createId } from '../../src/core/utils/uuid';

describe('CLI, local MCP server, Cloudflare Auth Worker, Demo seed & P3 providers', () => {
  it('CLI exposes help, version, and status commands', () => {
    expect(runCli(['help']).exitCode).toBe(0);
    expect(runCli(['version']).output).toBe('0.1.0');
    expect(runCli(['status']).exitCode).toBe(0);
    expect(runCli(['bogus']).exitCode).toBe(1);
  });

  it('Local MCP server lists offline issues, creates queued issue, and reports sync status', async () => {
    const storage = new DexieStorageAdapter(`veylo_mcp_${createId()}`);
    await storage.init();
    const accountId = await seedDemoWorkspace(storage);
    const repos = await storage.getAll('repositories', accountId);

    const tools = await handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'tools/list' }, storage, accountId);
    expect((tools.result as { tools: unknown[] }).tools.length).toBe(3);

    const created = await handleMcpRequest(
      {
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: {
          name: 'veylo_create_issue',
          arguments: { repositoryLocalId: repos[0].local_id, title: 'Created by AI agent offline' },
        },
      },
      storage,
      accountId,
    );
    expect(created.error).toBeUndefined();

    const status = await handleMcpRequest(
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'veylo_sync_status' } },
      storage,
      accountId,
    );
    const text = ((status.result as { content: { text: string }[] }).content[0]).text;
    expect(JSON.parse(text).pendingOutbox).toBe(1);
    await storage.close();
  });

  it('Stateless Cloudflare Worker handles health, CORS preflight, and proxies only allowlisted OAuth routes', async () => {
    const health = await handleRequest(new Request('https://auth.veylo.dev/health'), {});
    expect(health.status).toBe(200);
    expect(await health.json()).toEqual({ ok: true, stateless: true });

    const preflight = await handleRequest(
      new Request('https://auth.veylo.dev/login/device/code', {
        method: 'OPTIONS',
        headers: { Origin: 'https://veylo.pages.dev' },
      }),
      { ALLOWED_ORIGINS: 'https://veylo.pages.dev' },
    );
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('Access-Control-Allow-Origin')).toBe('https://veylo.pages.dev');

    const denied = await handleRequest(new Request('https://auth.veylo.dev/admin', { method: 'POST' }), {});
    expect(denied.status).toBe(404);

    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ user_code: 'WXYZ-9999' }), { status: 200 }));
    const proxied = await handleRequest(
      new Request('https://auth.veylo.dev/login/device/code', {
        method: 'POST',
        body: JSON.stringify({ client_id: 'abc' }),
      }),
      {},
      fetchMock as typeof fetch,
    );
    expect(proxied.status).toBe(200);
    expect(await proxied.json()).toEqual({ user_code: 'WXYZ-9999' });
  });

  it('P3 provider stubs conform to TaskProvider contract', async () => {
    const gitlab = new GitLabProvider();
    const azure = new AzureDevOpsProvider();
    expect(gitlab.id).toBe('gitlab');
    expect(azure.id).toBe('azure-devops');
    await expect(gitlab.getViewer()).rejects.toThrow(/Phase 6/);
    await expect(azure.getViewer()).rejects.toThrow(/Phase 6/);
  });
});
