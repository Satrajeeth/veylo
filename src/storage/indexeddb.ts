import Dexie, { type Table } from 'dexie';
import type { StorageAdapter, StorageTransaction } from './interface';
import {
  ALL_TABLES,
  getPrimaryKeyField,
  type AccountRecord,
  type AttachmentRecord,
  type CommentRecord,
  type IssueAssigneeRecord,
  type IssueRecord,
  type IssueRelationshipRecord,
  type LabelRecord,
  type OutboxOperationRecord,
  type ProjectFieldRecord,
  type ProjectFieldValueRecord,
  type ProjectItemRecord,
  type ProjectRecord,
  type RepositoryRecord,
  type SettingRecord,
  type SyncCheckpointRecord,
  type SyncConflictRecord,
  type SyncLogRecord,
  type TableMap,
  type TableName,
  type UserRecord,
} from './types';
import { LATEST_SCHEMA_VERSION } from './migrations/sql';

class VeyloDexieDb extends Dexie {
  accounts!: Table<AccountRecord, string>;
  repositories!: Table<RepositoryRecord, string>;
  projects!: Table<ProjectRecord, string>;
  project_fields!: Table<ProjectFieldRecord, string>;
  project_items!: Table<ProjectItemRecord, string>;
  project_field_values!: Table<ProjectFieldValueRecord, string>;
  issues!: Table<IssueRecord, string>;
  issue_relationships!: Table<IssueRelationshipRecord, string>;
  comments!: Table<CommentRecord, string>;
  labels!: Table<LabelRecord, string>;
  users!: Table<UserRecord, string>;
  issue_assignees!: Table<IssueAssigneeRecord, string>;
  attachments!: Table<AttachmentRecord, string>;
  outbox_operations!: Table<OutboxOperationRecord, string>;
  sync_checkpoints!: Table<SyncCheckpointRecord, string>;
  sync_conflicts!: Table<SyncConflictRecord, string>;
  sync_logs!: Table<SyncLogRecord, string>;
  settings!: Table<SettingRecord, string>;

  constructor(name: string) {
    super(name);
    this.version(1).stores({
      accounts: 'local_id, provider, login, is_active',
      repositories: 'local_id, account_id, remote_id, sync_state, full_name, selected_for_sync',
      projects: 'local_id, account_id, remote_id, sync_state, number, selected_for_sync',
      project_fields: 'local_id, account_id, remote_id, sync_state, project_local_id',
      project_items: 'local_id, account_id, remote_id, sync_state, project_local_id, issue_local_id, status',
      project_field_values: 'local_id, account_id, remote_id, sync_state, project_item_local_id, field_local_id',
      issues: 'local_id, account_id, remote_id, sync_state, repository_local_id, number, state, is_pull_request',
      issue_relationships: 'local_id, account_id, remote_id, sync_state, parent_issue_local_id, child_issue_local_id',
      comments: 'local_id, account_id, remote_id, sync_state, issue_local_id',
      labels: 'local_id, account_id, remote_id, sync_state, repository_local_id, name',
      users: 'local_id, account_id, remote_id, sync_state, login',
      issue_assignees: 'local_id, account_id, remote_id, sync_state, issue_local_id, user_login',
      attachments: 'local_id, account_id, remote_id, sync_state, issue_local_id',
      outbox_operations: 'operation_id, account_id, entity_type, entity_id, state, next_retry_at, created_at',
      sync_checkpoints: 'local_id, account_id, scope_key, last_synced_at',
      sync_conflicts: 'local_id, account_id, entity_id, status, created_at',
      sync_logs: 'local_id, account_id, level, category, created_at',
      settings: 'key, account_id, updated_at',
    });
  }
}

export class DexieStorageAdapter implements StorageAdapter {
  readonly kind = 'indexeddb' as const;
  private db: VeyloDexieDb;

  constructor(private readonly dbName = 'veylo_local_v1') {
    this.db = new VeyloDexieDb(this.dbName);
  }

  async init(): Promise<void> {
    await this.db.open();
  }

  async close(): Promise<void> {
    this.db.close();
  }

  async getSchemaVersion(): Promise<number> {
    return this.db.verno || LATEST_SCHEMA_VERSION;
  }

  private tableRef<T extends TableName>(table: T): Table<TableMap[T], string> {
    return this.db.table<TableMap[T], string>(table);
  }

  private cloneRecord<T>(record: T): T {
    return structuredClone(record);
  }

  async transaction<R>(fn: (tx: StorageTransaction) => Promise<R>): Promise<R> {
    const tables = ALL_TABLES.map((name) => this.db.table(name));
    return this.db.transaction('rw', tables, async () => {
      const tx: StorageTransaction = {
        get: async <T extends TableName>(table: T, key: string) => {
          const item = await this.tableRef(table).get(key);
          return item ? this.cloneRecord(item) : null;
        },
        put: async <T extends TableName>(table: T, record: TableMap[T]) => {
          await this.tableRef(table).put(this.cloneRecord(record));
        },
        delete: async <T extends TableName>(table: T, key: string) => {
          await this.tableRef(table).delete(key);
        },
        getAll: async <T extends TableName>(table: T, accountId?: string) => {
          if (accountId && table !== 'accounts') {
            const rows = await this.tableRef(table).where('account_id').equals(accountId).toArray();
            return rows.map((r) => this.cloneRecord(r));
          }
          const rows = await this.tableRef(table).toArray();
          return rows.map((r) => this.cloneRecord(r));
        },
        query: async <T extends TableName>(
          table: T,
          predicate: (record: TableMap[T]) => boolean,
          accountId?: string,
        ) => {
          const rows = await tx.getAll(table, accountId);
          return rows.filter(predicate);
        },
      };
      return fn(tx);
    });
  }

  async get<T extends TableName>(table: T, key: string): Promise<TableMap[T] | null> {
    const item = await this.tableRef(table).get(key);
    return item ? this.cloneRecord(item) : null;
  }

  async put<T extends TableName>(table: T, record: TableMap[T]): Promise<void> {
    await this.tableRef(table).put(this.cloneRecord(record));
  }

  async bulkPut<T extends TableName>(table: T, records: TableMap[T][]): Promise<void> {
    if (records.length === 0) return;
    await this.tableRef(table).bulkPut(records.map((r) => this.cloneRecord(r)));
  }

  async delete<T extends TableName>(table: T, key: string): Promise<void> {
    await this.tableRef(table).delete(key);
  }

  async getAll<T extends TableName>(table: T, accountId?: string): Promise<TableMap[T][]> {
    if (accountId && table !== 'accounts') {
      const rows = await this.tableRef(table).where('account_id').equals(accountId).toArray();
      return rows.map((r) => this.cloneRecord(r));
    }
    const rows = await this.tableRef(table).toArray();
    return rows.map((r) => this.cloneRecord(r));
  }

  async query<T extends TableName>(
    table: T,
    predicate: (record: TableMap[T]) => boolean,
    accountId?: string,
  ): Promise<TableMap[T][]> {
    const rows = await this.getAll(table, accountId);
    return rows.filter(predicate);
  }

  async clearAccount(accountId: string): Promise<void> {
    await this.transaction(async (tx) => {
      for (const table of ALL_TABLES) {
        if (table === 'accounts') {
          await tx.delete('accounts', accountId);
          continue;
        }
        const pk = getPrimaryKeyField(table);
        const rows = await tx.getAll(table, accountId);
        for (const row of rows) {
          const id = (row as unknown as Record<string, string>)[pk];
          await tx.delete(table, id);
        }
      }
    });
  }
}
