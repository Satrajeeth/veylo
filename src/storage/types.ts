export type ProviderId = 'github' | 'gitlab' | 'azure-devops' | 'demo';

export type SyncState = 'synced' | 'pending' | 'syncing' | 'conflict' | 'error';

export type OutboxState = 'PENDING' | 'IN_FLIGHT' | 'SYNCED' | 'CONFLICT' | 'PAUSED' | 'FAILED';

export type OutboxEntityType =
  | 'issue'
  | 'comment'
  | 'project_item'
  | 'project_field_value'
  | 'issue_relationship'
  | 'pull_request';

export type OutboxOperationKind =
  | 'CREATE_ISSUE'
  | 'UPDATE_ISSUE'
  | 'CLOSE_ISSUE'
  | 'REOPEN_ISSUE'
  | 'ADD_COMMENT'
  | 'UPDATE_COMMENT'
  | 'UPDATE_STATUS'
  | 'UPDATE_FIELD'
  | 'LINK_SUBTASK'
  | 'UNLINK_SUBTASK';

export interface SyncMeta {
  local_id: string;
  remote_id: string | null;
  account_id: string;
  remote_updated_at: string | null;
  local_updated_at: string;
  sync_state: SyncState;
}

export interface AccountRecord {
  local_id: string;
  provider: ProviderId;
  login: string;
  display_name: string;
  avatar_url: string | null;
  auth_mode: 'oauth_device' | 'pat' | 'demo' | 'web_oauth';
  scopes: string[];
  is_active: boolean;
  created_at: string;
  updated_at: string;
}

export interface RepositoryRecord extends SyncMeta {
  owner: string;
  name: string;
  full_name: string;
  description: string | null;
  is_private: boolean;
  default_branch: string;
  selected_for_sync: boolean;
  open_issues_count: number;
  etag: string | null;
}

export interface ProjectRecord extends SyncMeta {
  owner: string;
  number: number;
  title: string;
  short_description: string | null;
  url: string | null;
  is_closed: boolean;
  selected_for_sync: boolean;
}

export interface ProjectFieldOption {
  id: string;
  name: string;
  color?: string | null;
}

export interface ProjectFieldRecord extends SyncMeta {
  project_local_id: string;
  name: string;
  data_type: 'SINGLE_SELECT' | 'TEXT' | 'NUMBER' | 'DATE' | 'ITERATION';
  options: ProjectFieldOption[];
}

export interface ProjectItemRecord extends SyncMeta {
  project_local_id: string;
  content_type: 'ISSUE' | 'PULL_REQUEST' | 'DRAFT_ISSUE';
  issue_local_id: string | null;
  title: string;
  body: string | null;
  status: string | null;
  priority: string | null;
  position: number;
}

export interface ProjectFieldValueRecord extends SyncMeta {
  project_item_local_id: string;
  field_local_id: string;
  field_name: string;
  value_text: string | null;
  value_option_id: string | null;
  value_number: number | null;
  value_date: string | null;
}

export interface IssueRecord extends SyncMeta {
  repository_local_id: string;
  number: number | null;
  title: string;
  body: string;
  state: 'open' | 'closed';
  is_pull_request: boolean;
  author_login: string | null;
  label_names: string[];
  assignee_logins: string[];
  url: string | null;
  created_at: string;
}

export interface IssueRelationshipRecord extends SyncMeta {
  parent_issue_local_id: string;
  child_issue_local_id: string;
  relation_type: 'subtask' | 'blocks' | 'relates_to';
}

export interface CommentRecord extends SyncMeta {
  issue_local_id: string;
  author_login: string;
  body: string;
  created_at: string;
  url: string | null;
}

export interface LabelRecord extends SyncMeta {
  repository_local_id: string;
  name: string;
  color: string;
  description: string | null;
}

export interface UserRecord extends SyncMeta {
  login: string;
  display_name: string | null;
  avatar_url: string | null;
}

export interface IssueAssigneeRecord extends SyncMeta {
  issue_local_id: string;
  user_login: string;
}

export interface AttachmentRecord extends SyncMeta {
  issue_local_id: string;
  filename: string;
  mime_type: string;
  size_bytes: number;
  remote_url: string;
  local_cached_path: string | null;
  is_downloaded: boolean;
}

export interface OutboxOperationRecord {
  operation_id: string;
  provider: ProviderId;
  account_id: string;
  entity_type: OutboxEntityType;
  entity_id: string;
  operation: OutboxOperationKind;
  payload: Record<string, unknown>;
  base_remote_value: unknown;
  state: OutboxState;
  retry_count: number;
  depends_on: string[];
  last_error: string | null;
  idempotency_key: string;
  created_at: string;
  updated_at: string;
  next_retry_at: string | null;
}

export interface SyncCheckpointRecord {
  local_id: string;
  account_id: string;
  scope_key: string;
  cursor: string | null;
  etag: string | null;
  last_synced_at: string;
}

export interface SyncConflictRecord {
  local_id: string;
  account_id: string;
  entity_type: OutboxEntityType;
  entity_id: string;
  operation_id: string;
  field_name: string;
  reason: 'same_field_diverged' | 'remote_deleted' | 'permission_revoked';
  base_value: unknown;
  local_value: unknown;
  remote_value: unknown;
  status: 'open' | 'resolved';
  resolution: 'keep_local' | 'accept_remote' | 'manual_merge' | null;
  created_at: string;
  resolved_at: string | null;
}

export interface SyncLogRecord {
  local_id: string;
  account_id: string;
  level: 'info' | 'warn' | 'error';
  category: 'pull' | 'push' | 'conflict' | 'auth' | 'rate_limit' | 'queue' | 'system';
  message: string;
  details: Record<string, unknown> | null;
  created_at: string;
}

export interface SettingRecord {
  key: string;
  account_id: string;
  value: unknown;
  updated_at: string;
}

export interface TableMap {
  accounts: AccountRecord;
  repositories: RepositoryRecord;
  projects: ProjectRecord;
  project_fields: ProjectFieldRecord;
  project_items: ProjectItemRecord;
  project_field_values: ProjectFieldValueRecord;
  issues: IssueRecord;
  issue_relationships: IssueRelationshipRecord;
  comments: CommentRecord;
  labels: LabelRecord;
  users: UserRecord;
  issue_assignees: IssueAssigneeRecord;
  attachments: AttachmentRecord;
  outbox_operations: OutboxOperationRecord;
  sync_checkpoints: SyncCheckpointRecord;
  sync_conflicts: SyncConflictRecord;
  sync_logs: SyncLogRecord;
  settings: SettingRecord;
}

export type TableName = keyof TableMap;

export const ALL_TABLES: readonly TableName[] = [
  'accounts',
  'repositories',
  'projects',
  'project_fields',
  'project_items',
  'project_field_values',
  'issues',
  'issue_relationships',
  'comments',
  'labels',
  'users',
  'issue_assignees',
  'attachments',
  'outbox_operations',
  'sync_checkpoints',
  'sync_conflicts',
  'sync_logs',
  'settings',
] as const;

export function getPrimaryKeyField(table: TableName): string {
  if (table === 'outbox_operations') return 'operation_id';
  if (table === 'settings') return 'key';
  return 'local_id';
}
