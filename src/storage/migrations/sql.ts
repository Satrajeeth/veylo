export interface SqlMigration {
  version: number;
  name: string;
  statements: string[];
}

/**
 * Versioned SQLite migrations for all 18 logical Veylo tables.
 * We store structured JSON documents alongside indexed query columns so
 * SQLite and IndexedDB/Dexie maintain exact schema parity and simple upgrades.
 */
export const SQL_MIGRATIONS: readonly SqlMigration[] = [
  {
    version: 1,
    name: 'initial_18_tables',
    statements: [
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        name TEXT NOT NULL,
        applied_at TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS accounts (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        remote_id TEXT,
        provider TEXT NOT NULL,
        login TEXT NOT NULL,
        is_active INTEGER NOT NULL DEFAULT 0,
        data_json TEXT NOT NULL
      )`,
      `CREATE TABLE IF NOT EXISTS repositories (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        remote_id TEXT,
        sync_state TEXT NOT NULL,
        full_name TEXT NOT NULL,
        selected_for_sync INTEGER NOT NULL DEFAULT 0,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_repositories_account ON repositories(account_id, sync_state)`,
      `CREATE TABLE IF NOT EXISTS projects (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        remote_id TEXT,
        sync_state TEXT NOT NULL,
        number INTEGER NOT NULL,
        selected_for_sync INTEGER NOT NULL DEFAULT 0,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_projects_account ON projects(account_id, sync_state)`,
      `CREATE TABLE IF NOT EXISTS project_fields (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        remote_id TEXT,
        sync_state TEXT NOT NULL,
        project_local_id TEXT NOT NULL,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_project_fields_project ON project_fields(account_id, project_local_id)`,
      `CREATE TABLE IF NOT EXISTS project_items (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        remote_id TEXT,
        sync_state TEXT NOT NULL,
        project_local_id TEXT NOT NULL,
        issue_local_id TEXT,
        status TEXT,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_project_items_project ON project_items(account_id, project_local_id, status)`,
      `CREATE TABLE IF NOT EXISTS project_field_values (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        remote_id TEXT,
        sync_state TEXT NOT NULL,
        project_item_local_id TEXT NOT NULL,
        field_local_id TEXT NOT NULL,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_pfv_item ON project_field_values(account_id, project_item_local_id)`,
      `CREATE TABLE IF NOT EXISTS issues (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        remote_id TEXT,
        sync_state TEXT NOT NULL,
        repository_local_id TEXT NOT NULL,
        number INTEGER,
        state TEXT NOT NULL,
        is_pull_request INTEGER NOT NULL DEFAULT 0,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_issues_account_repo ON issues(account_id, repository_local_id, state)`,
      `CREATE INDEX IF NOT EXISTS idx_issues_sync_state ON issues(account_id, sync_state)`,
      `CREATE TABLE IF NOT EXISTS issue_relationships (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        remote_id TEXT,
        sync_state TEXT NOT NULL,
        parent_issue_local_id TEXT NOT NULL,
        child_issue_local_id TEXT NOT NULL,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_issue_rel_parent ON issue_relationships(account_id, parent_issue_local_id)`,
      `CREATE TABLE IF NOT EXISTS comments (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        remote_id TEXT,
        sync_state TEXT NOT NULL,
        issue_local_id TEXT NOT NULL,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_comments_issue ON comments(account_id, issue_local_id)`,
      `CREATE TABLE IF NOT EXISTS labels (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        remote_id TEXT,
        sync_state TEXT NOT NULL,
        repository_local_id TEXT NOT NULL,
        name TEXT NOT NULL,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_labels_repo ON labels(account_id, repository_local_id)`,
      `CREATE TABLE IF NOT EXISTS users (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        remote_id TEXT,
        sync_state TEXT NOT NULL,
        login TEXT NOT NULL,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_users_login ON users(account_id, login)`,
      `CREATE TABLE IF NOT EXISTS issue_assignees (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        remote_id TEXT,
        sync_state TEXT NOT NULL,
        issue_local_id TEXT NOT NULL,
        user_login TEXT NOT NULL,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_issue_assignees_issue ON issue_assignees(account_id, issue_local_id)`,
      `CREATE TABLE IF NOT EXISTS attachments (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        remote_id TEXT,
        sync_state TEXT NOT NULL,
        issue_local_id TEXT NOT NULL,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_attachments_issue ON attachments(account_id, issue_local_id)`,
      `CREATE TABLE IF NOT EXISTS outbox_operations (
        operation_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        entity_type TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        state TEXT NOT NULL,
        next_retry_at TEXT,
        created_at TEXT NOT NULL,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_outbox_state_retry ON outbox_operations(account_id, state, next_retry_at)`,
      `CREATE INDEX IF NOT EXISTS idx_outbox_entity ON outbox_operations(account_id, entity_id)`,
      `CREATE TABLE IF NOT EXISTS sync_checkpoints (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        scope_key TEXT NOT NULL,
        last_synced_at TEXT NOT NULL,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_checkpoints_scope ON sync_checkpoints(account_id, scope_key)`,
      `CREATE TABLE IF NOT EXISTS sync_conflicts (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        entity_id TEXT NOT NULL,
        status TEXT NOT NULL,
        created_at TEXT NOT NULL,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_conflicts_status ON sync_conflicts(account_id, status)`,
      `CREATE TABLE IF NOT EXISTS sync_logs (
        local_id TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        level TEXT NOT NULL,
        category TEXT NOT NULL,
        created_at TEXT NOT NULL,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_logs_account_created ON sync_logs(account_id, created_at)`,
      `CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        account_id TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        data_json TEXT NOT NULL
      )`,
      `CREATE INDEX IF NOT EXISTS idx_settings_account ON settings(account_id)`,
    ],
  },
];

export const LATEST_SCHEMA_VERSION = SQL_MIGRATIONS[SQL_MIGRATIONS.length - 1].version;
