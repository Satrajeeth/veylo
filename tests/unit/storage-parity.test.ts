import 'fake-indexeddb/auto';
import initSqlJs from 'sql.js';
import { describe, expect, it } from 'vitest';
import { DexieStorageAdapter } from '../../src/storage/indexeddb';
import type { StorageAdapter } from '../../src/storage/interface';
import { SqliteStorageAdapter, type SqliteDriver } from '../../src/storage/sqlite';
import { ALL_TABLES } from '../../src/storage/types';
import { createId, nowIso } from '../../src/core/utils/uuid';
import { VeyloRepository } from '../../src/storage/repositories';

async function makeSqliteAdapter(): Promise<StorageAdapter> {
  const SQL = await initSqlJs();
  const db = new SQL.Database();
  const driver: SqliteDriver = {
    async execute(sql: string, params: unknown[] = []) {
      db.run(sql, params as (string | number | null | Uint8Array)[]);
    },
    async select<Row = Record<string, unknown>>(sql: string, params: unknown[] = []) {
      const stmt = db.prepare(sql);
      stmt.bind(params as (string | number | null | Uint8Array)[]);
      const rows: Row[] = [];
      while (stmt.step()) {
        rows.push(stmt.getAsObject() as Row);
      }
      stmt.free();
      return rows;
    },
    async close() {
      db.close();
    },
  };
  const adapter = new SqliteStorageAdapter(driver);
  await adapter.init();
  return adapter;
}

async function makeDexieAdapter(): Promise<StorageAdapter> {
  const adapter = new DexieStorageAdapter(`veylo_test_${createId()}`);
  await adapter.init();
  return adapter;
}

describe.each([
  ['SQLite (sql.js WASM)', makeSqliteAdapter],
  ['IndexedDB (Dexie.js)', makeDexieAdapter],
])('storage adapter parity: %s', (_label, factory) => {
  it('initializes schema v1 with all 18 logical tables', async () => {
    const storage = await factory();
    expect(await storage.getSchemaVersion()).toBeGreaterThanOrEqual(1);
    for (const table of ALL_TABLES) {
      expect(await storage.getAll(table)).toEqual([]);
    }
    await storage.close();
  });

  it('commits atomic transactions and rolls back cleanly on error', async () => {
    const storage = await factory();
    const ts = nowIso();
    const accId = createId();
    const repoId = createId();

    await storage.put('accounts', {
      local_id: accId,
      provider: 'github',
      login: 'alice',
      display_name: 'Alice',
      avatar_url: null,
      auth_mode: 'pat',
      scopes: ['repo'],
      is_active: true,
      created_at: ts,
      updated_at: ts,
    });

    await storage.put('repositories', {
      local_id: repoId,
      remote_id: 'r1',
      account_id: accId,
      remote_updated_at: ts,
      local_updated_at: ts,
      sync_state: 'synced',
      owner: 'alice',
      name: 'veylo',
      full_name: 'alice/veylo',
      description: null,
      is_private: false,
      default_branch: 'main',
      selected_for_sync: true,
      open_issues_count: 0,
      etag: null,
    });

    // Rollback check
    await expect(
      storage.transaction(async (tx) => {
        await tx.put('settings', {
          key: 'rollback-test',
          account_id: accId,
          value: true,
          updated_at: ts,
        });
        throw new Error('simulated failure');
      }),
    ).rejects.toThrow('simulated failure');
    expect(await storage.get('settings', 'rollback-test')).toBeNull();

    // Atomic issue + outbox write check
    const repo = new VeyloRepository(storage);
    const { issue, operation } = await repo.createIssue({
      accountId: accId,
      provider: 'github',
      repositoryLocalId: repoId,
      title: 'Offline task',
      body: 'Created without internet',
    });
    expect(issue.remote_id).toBeNull();
    expect(issue.sync_state).toBe('pending');
    expect(operation.state).toBe('PENDING');
    expect((await storage.get('issues', issue.local_id))?.title).toBe('Offline task');
    expect((await storage.get('outbox_operations', operation.operation_id))?.operation).toBe('CREATE_ISSUE');

    await storage.close();
  });

  it('strictly isolates multi-account records and clears single account cleanly', async () => {
    const storage = await factory();
    const ts = nowIso();
    const a1 = createId();
    const a2 = createId();

    for (const [id, login] of [[a1, 'personal'], [a2, 'work']] as const) {
      await storage.put('accounts', {
        local_id: id,
        provider: 'github',
        login,
        display_name: login,
        avatar_url: null,
        auth_mode: 'pat',
        scopes: ['repo'],
        is_active: id === a1,
        created_at: ts,
        updated_at: ts,
      });
      await storage.put('repositories', {
        local_id: createId(),
        remote_id: `repo-${login}`,
        account_id: id,
        remote_updated_at: ts,
        local_updated_at: ts,
        sync_state: 'synced',
        owner: login,
        name: 'app',
        full_name: `${login}/app`,
        description: null,
        is_private: true,
        default_branch: 'main',
        selected_for_sync: true,
        open_issues_count: 1,
        etag: null,
      });
    }

    expect((await storage.getAll('repositories', a1)).map((r) => r.owner)).toEqual(['personal']);
    expect((await storage.getAll('repositories', a2)).map((r) => r.owner)).toEqual(['work']);

    await storage.clearAccount(a1);
    expect(await storage.get('accounts', a1)).toBeNull();
    expect(await storage.getAll('repositories', a1)).toEqual([]);
    expect((await storage.getAll('repositories', a2)).length).toBe(1);

    await storage.close();
  });
});
