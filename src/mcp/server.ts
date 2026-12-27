/**
 * Veylo Local MCP Server (Phase 6 P2) — lightweight JSON-RPC handler exposing
 * local offline-first tasks, conflicts, and outbox queue state to AI coding agents.
 * Zero network backend required.
 */
import type { StorageAdapter } from '../storage/interface';
import { VeyloRepository } from '../storage/repositories';

export interface JsonRpcRequest {
  jsonrpc: '2.0';
  id: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}

export interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string };
}

export const MCP_TOOLS = [
  {
    name: 'veylo_list_issues',
    description: 'List locally cached issues for the active account without network access.',
    inputSchema: {
      type: 'object',
      properties: {
        state: { type: 'string', enum: ['open', 'closed', 'all'] },
      },
    },
  },
  {
    name: 'veylo_create_issue',
    description: 'Create an issue locally and enqueue it in the persistent outbox.',
    inputSchema: {
      type: 'object',
      required: ['repositoryLocalId', 'title'],
      properties: {
        repositoryLocalId: { type: 'string' },
        title: { type: 'string' },
        body: { type: 'string' },
      },
    },
  },
  {
    name: 'veylo_sync_status',
    description: 'Inspect pending outbox count and open sync conflicts.',
    inputSchema: { type: 'object', properties: {} },
  },
] as const;

export async function handleMcpRequest(
  req: JsonRpcRequest,
  storage: StorageAdapter,
  accountId: string,
): Promise<JsonRpcResponse> {
  const repo = new VeyloRepository(storage);

  if (req.method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id: req.id,
      result: {
        protocolVersion: '2024-11-05',
        serverInfo: { name: 'veylo-local-mcp', version: '0.1.0' },
        capabilities: { tools: {} },
      },
    };
  }

  if (req.method === 'tools/list') {
    return { jsonrpc: '2.0', id: req.id, result: { tools: MCP_TOOLS } };
  }

  if (req.method === 'tools/call') {
    const toolName = String(req.params?.name ?? '');
    const args = (req.params?.arguments ?? {}) as Record<string, unknown>;

    if (toolName === 'veylo_list_issues') {
      const filterState = String(args.state ?? 'all');
      const issues = await storage.query(
        'issues',
        (i) => !i.is_pull_request && (filterState === 'all' || i.state === filterState),
        accountId,
      );
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: { content: [{ type: 'text', text: JSON.stringify(issues, null, 2) }] },
      };
    }

    if (toolName === 'veylo_create_issue') {
      const account = await storage.get('accounts', accountId);
      if (!account) {
        return { jsonrpc: '2.0', id: req.id, error: { code: -32001, message: 'Active account not found.' } };
      }
      const { issue, operation } = await repo.createIssue({
        accountId,
        provider: account.provider,
        repositoryLocalId: String(args.repositoryLocalId ?? ''),
        title: String(args.title ?? ''),
        body: String(args.body ?? ''),
        authorLogin: account.login,
      });
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [{ type: 'text', text: JSON.stringify({ issue, operation_id: operation.operation_id }) }],
        },
      };
    }

    if (toolName === 'veylo_sync_status') {
      const [pending, conflicts] = await Promise.all([
        storage.query('outbox_operations', (o) => o.state !== 'SYNCED', accountId),
        storage.query('sync_conflicts', (c) => c.status === 'open', accountId),
      ]);
      return {
        jsonrpc: '2.0',
        id: req.id,
        result: {
          content: [
            {
              type: 'text',
              text: JSON.stringify({
                pendingOutbox: pending.length,
                openConflicts: conflicts.length,
              }),
            },
          ],
        },
      };
    }

    return { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: `Unknown tool: ${toolName}` } };
  }

  return { jsonrpc: '2.0', id: req.id, error: { code: -32601, message: `Unknown method: ${req.method}` } };
}
