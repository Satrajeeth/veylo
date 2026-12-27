import type { StorageAdapter, StorageTransaction } from './interface';
import { SQL_MIGRATIONS } from './migrations/sql';
import {
  ALL_TABLES,
  getPrimaryKeyField,
  type TableMap,
  type TableName,
} from './types';

/**
 * Minimal async SQLite driver interface implemented by:
 *  - Tauri 2 `@tauri-apps/plugin-sql` on macOS, Android, iOS, Windows, Linux
 *  - `sql.js` in automated Node parity tests
 */
export interface SqliteDriver {
  execute(sql: string, params?: unknown[]): Promise<void>;
  select<Row = Record<string, unknown>>(sql: string, params?: unknown[]): Promise<Row[]>;
  close(): Promise<void>;
}

function boolInt(v: unknown): number {
  return v ? 1 : 0;
}

function buildUpsert(table: TableName, record: Record<string, unknown>): { sql: string; params: unknown[] } {
  const json = JSON.stringify(record);

  switch (table) {
    case 'accounts':
      return {
        sql: `INSERT INTO accounts (local_id, account_id, remote_id, provider, login, is_active, data_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, remote_id=excluded.remote_id,
                provider=excluded.provider, login=excluded.login,
                is_active=excluded.is_active, data_json=excluded.data_json`,
        params: [record.local_id, record.local_id, record.login, record.provider, record.login, boolInt(record.is_active), json],
      };
    case 'repositories':
      return {
        sql: `INSERT INTO repositories (local_id, account_id, remote_id, sync_state, full_name, selected_for_sync, data_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, remote_id=excluded.remote_id, sync_state=excluded.sync_state,
                full_name=excluded.full_name, selected_for_sync=excluded.selected_for_sync, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.remote_id ?? null, record.sync_state, record.full_name, boolInt(record.selected_for_sync), json],
      };
    case 'projects':
      return {
        sql: `INSERT INTO projects (local_id, account_id, remote_id, sync_state, number, selected_for_sync, data_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, remote_id=excluded.remote_id, sync_state=excluded.sync_state,
                number=excluded.number, selected_for_sync=excluded.selected_for_sync, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.remote_id ?? null, record.sync_state, record.number, boolInt(record.selected_for_sync), json],
      };
    case 'project_fields':
      return {
        sql: `INSERT INTO project_fields (local_id, account_id, remote_id, sync_state, project_local_id, data_json)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, remote_id=excluded.remote_id, sync_state=excluded.sync_state,
                project_local_id=excluded.project_local_id, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.remote_id ?? null, record.sync_state, record.project_local_id, json],
      };
    case 'project_items':
      return {
        sql: `INSERT INTO project_items (local_id, account_id, remote_id, sync_state, project_local_id, issue_local_id, status, data_json)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, remote_id=excluded.remote_id, sync_state=excluded.sync_state,
                project_local_id=excluded.project_local_id, issue_local_id=excluded.issue_local_id,
                status=excluded.status, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.remote_id ?? null, record.sync_state, record.project_local_id, record.issue_local_id ?? null, record.status ?? null, json],
      };
    case 'project_field_values':
      return {
        sql: `INSERT INTO project_field_values (local_id, account_id, remote_id, sync_state, project_item_local_id, field_local_id, data_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, remote_id=excluded.remote_id, sync_state=excluded.sync_state,
                project_item_local_id=excluded.project_item_local_id, field_local_id=excluded.field_local_id, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.remote_id ?? null, record.sync_state, record.project_item_local_id, record.field_local_id, json],
      };
    case 'issues':
      return {
        sql: `INSERT INTO issues (local_id, account_id, remote_id, sync_state, repository_local_id, number, state, is_pull_request, data_json)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, remote_id=excluded.remote_id, sync_state=excluded.sync_state,
                repository_local_id=excluded.repository_local_id, number=excluded.number,
                state=excluded.state, is_pull_request=excluded.is_pull_request, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.remote_id ?? null, record.sync_state, record.repository_local_id, record.number ?? null, record.state, boolInt(record.is_pull_request), json],
      };
    case 'issue_relationships':
      return {
        sql: `INSERT INTO issue_relationships (local_id, account_id, remote_id, sync_state, parent_issue_local_id, child_issue_local_id, data_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, remote_id=excluded.remote_id, sync_state=excluded.sync_state,
                parent_issue_local_id=excluded.parent_issue_local_id, child_issue_local_id=excluded.child_issue_local_id, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.remote_id ?? null, record.sync_state, record.parent_issue_local_id, record.child_issue_local_id, json],
      };
    case 'comments':
      return {
        sql: `INSERT INTO comments (local_id, account_id, remote_id, sync_state, issue_local_id, data_json)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, remote_id=excluded.remote_id, sync_state=excluded.sync_state,
                issue_local_id=excluded.issue_local_id, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.remote_id ?? null, record.sync_state, record.issue_local_id, json],
      };
    case 'labels':
      return {
        sql: `INSERT INTO labels (local_id, account_id, remote_id, sync_state, repository_local_id, name, data_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, remote_id=excluded.remote_id, sync_state=excluded.sync_state,
                repository_local_id=excluded.repository_local_id, name=excluded.name, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.remote_id ?? null, record.sync_state, record.repository_local_id, record.name, json],
      };
    case 'users':
      return {
        sql: `INSERT INTO users (local_id, account_id, remote_id, sync_state, login, data_json)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, remote_id=excluded.remote_id, sync_state=excluded.sync_state,
                login=excluded.login, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.remote_id ?? null, record.sync_state, record.login, json],
      };
    case 'issue_assignees':
      return {
        sql: `INSERT INTO issue_assignees (local_id, account_id, remote_id, sync_state, issue_local_id, user_login, data_json)
              VALUES (?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, remote_id=excluded.remote_id, sync_state=excluded.sync_state,
                issue_local_id=excluded.issue_local_id, user_login=excluded.user_login, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.remote_id ?? null, record.sync_state, record.issue_local_id, record.user_login, json],
      };
    case 'attachments':
      return {
        sql: `INSERT INTO attachments (local_id, account_id, remote_id, sync_state, issue_local_id, data_json)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, remote_id=excluded.remote_id, sync_state=excluded.sync_state,
                issue_local_id=excluded.issue_local_id, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.remote_id ?? null, record.sync_state, record.issue_local_id, json],
      };
    case 'outbox_operations':
      return {
        sql: `INSERT INTO outbox_operations (operation_id, account_id, entity_type, entity_id, state, next_retry_at, created_at, data_json)
              VALUES (?, ?, ?, ?, ?, ?, ?, ?)
              ON CONFLICT(operation_id) DO UPDATE SET
                account_id=excluded.account_id, entity_type=excluded.entity_type, entity_id=excluded.entity_id,
                state=excluded.state, next_retry_at=excluded.next_retry_at, created_at=excluded.created_at, data_json=excluded.data_json`,
        params: [record.operation_id, record.account_id, record.entity_type, record.entity_id, record.state, record.next_retry_at ?? null, record.created_at, json],
      };
    case 'sync_checkpoints':
      return {
        sql: `INSERT INTO sync_checkpoints (local_id, account_id, scope_key, last_synced_at, data_json)
              VALUES (?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, scope_key=excluded.scope_key,
                last_synced_at=excluded.last_synced_at, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.scope_key, record.last_synced_at, json],
      };
    case 'sync_conflicts':
      return {
        sql: `INSERT INTO sync_conflicts (local_id, account_id, entity_id, status, created_at, data_json)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, entity_id=excluded.entity_id,
                status=excluded.status, created_at=excluded.created_at, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.entity_id, record.status, record.created_at, json],
      };
    case 'sync_logs':
      return {
        sql: `INSERT INTO sync_logs (local_id, account_id, level, category, created_at, data_json)
              VALUES (?, ?, ?, ?, ?, ?)
              ON CONFLICT(local_id) DO UPDATE SET
                account_id=excluded.account_id, level=excluded.level, category=excluded.category,
                created_at=excluded.created_at, data_json=excluded.data_json`,
        params: [record.local_id, record.account_id, record.level, record.category, record.created_at, json],
      };
    case 'settings':
      return {
        sql: `INSERT INTO settings (key, account_id, updated_at, data_json)
              VALUES (?, ?, ?, ?)
              ON CONFLICT(key) DO UPDATE SET
                account_id=excluded.account_id, updated_at=excluded.updated_at, data_json=excluded.data_json`,
        params: [record.key, record.account_id, record.updated_at, json],
      };
  }
}

export class SqliteStorageAdapter implements StorageAdapter {
  readonly kind = 'sqlite' as const;
  private txChain: Promise<unknown> = Promise.resolve();

  constructor(private readonly driver: SqliteDriver) {}

  async init(): Promise<void> {
    await this.driver.execute('PRAGMA journal_mode = WAL;');
    await this.driver.execute('PRAGMA foreign_keys = ON;');
    await this.driver.execute(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      )`,
    );
    const current = await this.getSchemaVersion();
    for (const migration of SQL_MIGRATIONS) {
      if (migration.version <= current) continue;
      await this.driver.execute('BEGIN IMMEDIATE;');
      try {
        for (const stmt of migration.statements) {
          await this.driver.execute(stmt);
        }
        await this.driver.execute(
          'INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)',
          [migration.version, migration.name, new Date().toISOString()],
        );
        await this.driver.execute('COMMIT;');
      } catch (err) {
        await this.driver.execute('ROLLBACK;');
        throw err;
      }
    }
  }

  async close(): Promise<void> {
    await this.driver.close();
  }

  async getSchemaVersion(): Promise<number> {
    try {
      const rows = await this.driver.select<{ v: number | null }>(
        'SELECT MAX(version) as v FROM schema_migrations',
      );
      return rows[0]?.v ?? 0;
    } catch {
      return 0;
    }
  }

  private async rawGet<T extends TableName>(table: T, key: string): Promise<TableMap[T] | null> {
    const pk = getPrimaryKeyField(table);
    const rows = await this.driver.select<{ data_json: string }>(
      `SELECT data_json FROM ${table} WHERE ${pk} = ? LIMIT 1`,
      [key],
    );
    if (!rows[0]) return null;
    return JSON.parse(rows[0].data_json) as TableMap[T];
  }

  private async rawPut<T extends TableName>(table: T, record: TableMap[T]): Promise<void> {
    const { sql, params } = buildUpsert(table, record as unknown as Record<string, unknown>);
    await this.driver.execute(sql, params);
  }

  private async rawDelete<T extends TableName>(table: T, key: string): Promise<void> {
    const pk = getPrimaryKeyField(table);
    await this.driver.execute(`DELETE FROM ${table} WHERE ${pk} = ?`, [key]);
  }

  private async rawGetAll<T extends TableName>(table: T, accountId?: string): Promise<TableMap[T][]> {
    const rows =
      accountId && table !== 'accounts'
        ? await this.driver.select<{ data_json: string }>(
            `SELECT data_json FROM ${table} WHERE account_id = ?`,
            [accountId],
          )
        : await this.driver.select<{ data_json: string }>(`SELECT data_json FROM ${table}`);
    return rows.map((r) => JSON.parse(r.data_json) as TableMap[T]);
  }

  /**
   * Serializes transactions on a single SQLite connection to guarantee atomic
   * multi-statement commits and clean rollbacks on failure.
   */
  async transaction<R>(fn: (tx: StorageTransaction) => Promise<R>): Promise<R> {
    const run = async (): Promise<R> => {
      await this.driver.execute('BEGIN IMMEDIATE;');
      const tx: StorageTransaction = {
        get: (table, key) => this.rawGet(table, key),
        put: (table, record) => this.rawPut(table, record),
        delete: (table, key) => this.rawDelete(table, key),
        getAll: (table, accountId) => this.rawGetAll(table, accountId),
        query: async (table, predicate, accountId) => {
          const all = await this.rawGetAll(table, accountId);
          return all.filter(predicate);
        },
      };
      try {
        const result = await fn(tx);
        await this.driver.execute('COMMIT;');
        return result;
      } catch (err) {
        await this.driver.execute('ROLLBACK;');
        throw err;
      }
    };

    const next = this.txChain.then(run, run);
    this.txChain = next.catch(() => undefined);
    return next;
  }

  async get<T extends TableName>(table: T, key: string): Promise<TableMap[T] | null> {
    return this.rawGet(table, key);
  }

  async put<T extends TableName>(table: T, record: TableMap[T]): Promise<void> {
    await this.rawPut(table, record);
  }

  async bulkPut<T extends TableName>(table: T, records: TableMap[T][]): Promise<void> {
    if (records.length === 0) return;
    await this.transaction(async (tx) => {
      for (const rec of records) {
        await tx.put(table, rec);
      }
    });
  }

  async delete<T extends TableName>(table: T, key: string): Promise<void> {
    await this.rawDelete(table, key);
  }

  async getAll<T extends TableName>(table: T, accountId?: string): Promise<TableMap[T][]> {
    return this.rawGetAll(table, accountId);
  }

  async query<T extends TableName>(
    table: T,
    predicate: (record: TableMap[T]) => boolean,
    accountId?: string,
  ): Promise<TableMap[T][]> {
    const rows = await this.rawGetAll(table, accountId);
    return rows.filter(predicate);
  }

  async clearAccount(accountId: string): Promise<void> {
    await this.transaction(async (tx) => {
      for (const table of ALL_TABLES) {
        if (table === 'accounts') {
          await tx.delete('accounts', accountId);
          continue;
        }
        await this.driver.execute(`DELETE FROM ${table} WHERE account_id = ?`, [accountId]);
      }
    });
  }
}

/**
 * Tauri 2 native SQLite driver invoking `plugin:sql` over Tauri's IPC bridge.
 * Avoids bundling unused native JS shims into the Web/PWA build.
 */
export function createTauriSqliteDriver(dbPath = 'sqlite:veylo.db'): SqliteDriver {
  const invoke = (globalThis as unknown as { __TAURI_INTERNALS__?: { invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown> } }).__TAURI_INTERNALS__?.invoke;
  if (!invoke) {
    throw new Error('Tauri runtime not available; cannot initialize native SQLite driver.');
  }
  let loadedPath: string | null = null;
  const ensureLoaded = async (): Promise<string> => {
    if (!loadedPath) {
      loadedPath = (await invoke('plugin:sql|load', { db: dbPath })) as string;
    }
    return loadedPath;
  };
  return {
    async execute(sql: string, params: unknown[] = []): Promise<void> {
      const db = await ensureLoaded();
      await invoke('plugin:sql|execute', { db, query: sql, values: params });
    },
    async select<Row = Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<Row[]> {
      const db = await ensureLoaded();
      return (await invoke('plugin:sql|select', { db, query: sql, values: params })) as Row[];
    },
    async close(): Promise<void> {
      if (!loadedPath) return;
      await invoke('plugin:sql|close', { db: loadedPath });
      loadedPath = null;
    },
  };
}
