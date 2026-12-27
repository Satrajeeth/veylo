import type { StorageAdapter, StorageTransaction } from './interface';
import type {
  CommentRecord,
  IssueRecord,
  IssueRelationshipRecord,
  OutboxEntityType,
  OutboxOperationKind,
  OutboxOperationRecord,
  ProjectFieldValueRecord,
  ProjectItemRecord,
  ProviderId,
  SyncConflictRecord,
  SyncLogRecord,
} from './types';
import { createId, nowIso } from '../core/utils/uuid';
import { redactString, redactValue } from '../core/security/redact';

export interface CreateIssueInput {
  accountId: string;
  provider: ProviderId;
  repositoryLocalId: string;
  title: string;
  body?: string;
  labelNames?: string[];
  assigneeLogins?: string[];
  authorLogin?: string | null;
}

export interface UpdateIssueInput {
  accountId: string;
  provider: ProviderId;
  issueLocalId: string;
  patch: Partial<Pick<IssueRecord, 'title' | 'body' | 'state' | 'label_names' | 'assignee_logins'>>;
}

export interface AddCommentInput {
  accountId: string;
  provider: ProviderId;
  issueLocalId: string;
  authorLogin: string;
  body: string;
}

export interface UpdateProjectStatusInput {
  accountId: string;
  provider: ProviderId;
  projectItemLocalId: string;
  status: string;
  fieldLocalId?: string;
}

export interface UpdateProjectFieldInput {
  accountId: string;
  provider: ProviderId;
  projectItemLocalId: string;
  fieldLocalId: string;
  fieldName: string;
  valueText?: string | null;
  valueOptionId?: string | null;
  valueNumber?: number | null;
  valueDate?: string | null;
}

export interface LinkSubtaskInput {
  accountId: string;
  provider: ProviderId;
  parentIssueLocalId: string;
  childIssueLocalId: string;
  relationType?: 'subtask' | 'blocks' | 'relates_to';
}

function makeOutboxOp(args: {
  provider: ProviderId;
  accountId: string;
  entityType: OutboxEntityType;
  entityId: string;
  operation: OutboxOperationKind;
  payload: Record<string, unknown>;
  baseRemoteValue: unknown;
  dependsOn?: string[];
}): OutboxOperationRecord {
  const ts = nowIso();
  const id = createId();
  return {
    operation_id: id,
    provider: args.provider,
    account_id: args.accountId,
    entity_type: args.entityType,
    entity_id: args.entityId,
    operation: args.operation,
    payload: args.payload,
    base_remote_value: args.baseRemoteValue,
    state: 'PENDING',
    retry_count: 0,
    depends_on: args.dependsOn ?? [],
    last_error: null,
    idempotency_key: `veylo:${args.entityType}:${args.entityId}:${args.operation}:${id}`,
    created_at: ts,
    updated_at: ts,
    next_retry_at: null,
  };
}

/**
 * Finds pending creation operations for a local entity so subsequent edits/comments
 * automatically depend on the parent creation completing first.
 */
async function findPendingCreateOpIds(
  tx: StorageTransaction,
  accountId: string,
  entityId: string,
): Promise<string[]> {
  const ops = await tx.query(
    'outbox_operations',
    (op) =>
      op.entity_id === entityId &&
      op.operation === 'CREATE_ISSUE' &&
      op.state !== 'SYNCED',
    accountId,
  );
  return ops.map((o) => o.operation_id);
}

/**
 * Coalesces repeated pending mutations for the exact same entity+field while
 * preserving the ORIGINAL `base_remote_value` for accurate three-way conflict detection.
 */
async function upsertCoalescedOutboxOp(
  tx: StorageTransaction,
  candidate: OutboxOperationRecord,
  coalesceFields?: string[],
): Promise<OutboxOperationRecord> {
  if (candidate.operation === 'UPDATE_STATUS' || candidate.operation === 'UPDATE_FIELD') {
    const existing = await tx.query(
      'outbox_operations',
      (op) =>
        op.entity_type === candidate.entity_type &&
        op.entity_id === candidate.entity_id &&
        op.operation === candidate.operation &&
        op.state === 'PENDING' &&
        (candidate.operation !== 'UPDATE_FIELD' ||
          op.payload.field_local_id === candidate.payload.field_local_id),
      candidate.account_id,
    );
    const prev = existing[0];
    if (prev) {
      const merged: OutboxOperationRecord = {
        ...prev,
        payload: { ...prev.payload, ...candidate.payload },
        // Preserve original remote baseline captured when offline editing began!
        base_remote_value: prev.base_remote_value,
        updated_at: nowIso(),
        depends_on: Array.from(new Set([...prev.depends_on, ...candidate.depends_on])),
      };
      await tx.put('outbox_operations', merged);
      return merged;
    }
  }

  if (candidate.operation === 'UPDATE_ISSUE' && coalesceFields && coalesceFields.length > 0) {
    const existing = await tx.query(
      'outbox_operations',
      (op) =>
        op.entity_type === 'issue' &&
        op.entity_id === candidate.entity_id &&
        op.operation === 'UPDATE_ISSUE' &&
        op.state === 'PENDING',
      candidate.account_id,
    );
    const prev = existing[0];
    if (prev) {
      const prevBase =
        prev.base_remote_value && typeof prev.base_remote_value === 'object'
          ? (prev.base_remote_value as Record<string, unknown>)
          : {};
      const nextBase =
        candidate.base_remote_value && typeof candidate.base_remote_value === 'object'
          ? (candidate.base_remote_value as Record<string, unknown>)
          : {};
      // Keep earliest remote baseline per field
      const mergedBase: Record<string, unknown> = { ...nextBase, ...prevBase };
      const merged: OutboxOperationRecord = {
        ...prev,
        payload: { ...prev.payload, ...candidate.payload },
        base_remote_value: mergedBase,
        updated_at: nowIso(),
        depends_on: Array.from(new Set([...prev.depends_on, ...candidate.depends_on])),
      };
      await tx.put('outbox_operations', merged);
      return merged;
    }
  }

  await tx.put('outbox_operations', candidate);
  return candidate;
}

export class VeyloRepository {
  constructor(private readonly storage: StorageAdapter) {}

  async log(
    accountId: string,
    level: SyncLogRecord['level'],
    category: SyncLogRecord['category'],
    message: string,
    details?: Record<string, unknown>,
  ): Promise<void> {
    const entry: SyncLogRecord = {
      local_id: createId(),
      account_id: accountId,
      level,
      category,
      message: redactString(message),
      details: details ? redactValue(details) : null,
      created_at: nowIso(),
    };
    await this.storage.put('sync_logs', entry);
  }

  /**
   * Startup crash recovery: any operation left IN_FLIGHT when the app died is
   * safely reset to PENDING so the sync engine can reconcile before retrying.
   */
  async recoverInFlightOperations(accountId?: string): Promise<number> {
    return this.storage.transaction(async (tx) => {
      const stuck = await tx.query(
        'outbox_operations',
        (op) => op.state === 'IN_FLIGHT',
        accountId,
      );
      const ts = nowIso();
      for (const op of stuck) {
        await tx.put('outbox_operations', {
          ...op,
          state: 'PENDING',
          updated_at: ts,
          last_error: op.last_error ?? 'Recovered from unexpected shutdown',
        });
      }
      return stuck.length;
    });
  }

  async createIssue(input: CreateIssueInput): Promise<{ issue: IssueRecord; operation: OutboxOperationRecord }> {
    return this.storage.transaction(async (tx) => {
      const repo = await tx.get('repositories', input.repositoryLocalId);
      if (!repo || repo.account_id !== input.accountId) {
        throw new Error('Repository not found for account.');
      }

      const ts = nowIso();
      const localId = createId();
      const issue: IssueRecord = {
        local_id: localId,
        remote_id: null,
        account_id: input.accountId,
        remote_updated_at: null,
        local_updated_at: ts,
        sync_state: 'pending',
        repository_local_id: input.repositoryLocalId,
        number: null,
        title: input.title.trim(),
        body: input.body ?? '',
        state: 'open',
        is_pull_request: false,
        author_login: input.authorLogin ?? null,
        label_names: input.labelNames ?? [],
        assignee_logins: input.assigneeLogins ?? [],
        url: null,
        created_at: ts,
      };

      const operation = makeOutboxOp({
        provider: input.provider,
        accountId: input.accountId,
        entityType: 'issue',
        entityId: localId,
        operation: 'CREATE_ISSUE',
        payload: {
          repository_local_id: input.repositoryLocalId,
          repo_full_name: repo.full_name,
          title: issue.title,
          body: issue.body,
          labels: issue.label_names,
          assignees: issue.assignee_logins,
        },
        baseRemoteValue: null,
      });

      await tx.put('issues', issue);
      await tx.put('outbox_operations', operation);
      return { issue, operation };
    });
  }

  async updateIssue(input: UpdateIssueInput): Promise<{ issue: IssueRecord; operation: OutboxOperationRecord }> {
    return this.storage.transaction(async (tx) => {
      const existing = await tx.get('issues', input.issueLocalId);
      if (!existing || existing.account_id !== input.accountId) {
        throw new Error('Issue not found for account.');
      }

      const ts = nowIso();
      const baseFields: Record<string, unknown> = {};
      for (const key of Object.keys(input.patch) as (keyof typeof input.patch)[]) {
        baseFields[key] = existing[key];
      }

      const updated: IssueRecord = {
        ...existing,
        ...input.patch,
        local_updated_at: ts,
        sync_state: 'pending',
      };

      const opKind: OutboxOperationKind =
        input.patch.state === 'closed' && Object.keys(input.patch).length === 1
          ? 'CLOSE_ISSUE'
          : input.patch.state === 'open' && Object.keys(input.patch).length === 1
            ? 'REOPEN_ISSUE'
            : 'UPDATE_ISSUE';

      const dependsOn = await findPendingCreateOpIds(tx, input.accountId, existing.local_id);

      const candidate = makeOutboxOp({
        provider: input.provider,
        accountId: input.accountId,
        entityType: 'issue',
        entityId: existing.local_id,
        operation: opKind,
        payload: { ...input.patch },
        baseRemoteValue: baseFields,
        dependsOn,
      });

      await tx.put('issues', updated);
      const operation = await upsertCoalescedOutboxOp(tx, candidate, Object.keys(input.patch));
      return { issue: updated, operation };
    });
  }

  async addComment(input: AddCommentInput): Promise<{ comment: CommentRecord; operation: OutboxOperationRecord }> {
    return this.storage.transaction(async (tx) => {
      const issue = await tx.get('issues', input.issueLocalId);
      if (!issue || issue.account_id !== input.accountId) {
        throw new Error('Issue not found for account.');
      }
      const ts = nowIso();
      const localId = createId();
      const comment: CommentRecord = {
        local_id: localId,
        remote_id: null,
        account_id: input.accountId,
        remote_updated_at: null,
        local_updated_at: ts,
        sync_state: 'pending',
        issue_local_id: input.issueLocalId,
        author_login: input.authorLogin,
        body: input.body,
        created_at: ts,
        url: null,
      };

      const dependsOn = await findPendingCreateOpIds(tx, input.accountId, input.issueLocalId);

      const operation = makeOutboxOp({
        provider: input.provider,
        accountId: input.accountId,
        entityType: 'comment',
        entityId: localId,
        operation: 'ADD_COMMENT',
        payload: {
          issue_local_id: input.issueLocalId,
          body: input.body,
        },
        baseRemoteValue: null,
        dependsOn,
      });

      await tx.put('comments', comment);
      await tx.put('outbox_operations', operation);
      return { comment, operation };
    });
  }

  async updateProjectItemStatus(
    input: UpdateProjectStatusInput,
  ): Promise<{ item: ProjectItemRecord; operation: OutboxOperationRecord }> {
    return this.storage.transaction(async (tx) => {
      const existing = await tx.get('project_items', input.projectItemLocalId);
      if (!existing || existing.account_id !== input.accountId) {
        throw new Error('Project item not found for account.');
      }
      const ts = nowIso();
      const updated: ProjectItemRecord = {
        ...existing,
        status: input.status,
        local_updated_at: ts,
        sync_state: 'pending',
      };

      const dependsOn = existing.issue_local_id
        ? await findPendingCreateOpIds(tx, input.accountId, existing.issue_local_id)
        : [];

      const candidate = makeOutboxOp({
        provider: input.provider,
        accountId: input.accountId,
        entityType: 'project_item',
        entityId: existing.local_id,
        operation: 'UPDATE_STATUS',
        payload: {
          project_local_id: existing.project_local_id,
          field_local_id: input.fieldLocalId ?? null,
          status: input.status,
        },
        baseRemoteValue: existing.status,
        dependsOn,
      });

      await tx.put('project_items', updated);
      const operation = await upsertCoalescedOutboxOp(tx, candidate);
      return { item: updated, operation };
    });
  }

  async updateProjectFieldValue(
    input: UpdateProjectFieldInput,
  ): Promise<{ fieldValue: ProjectFieldValueRecord; operation: OutboxOperationRecord }> {
    return this.storage.transaction(async (tx) => {
      const item = await tx.get('project_items', input.projectItemLocalId);
      if (!item || item.account_id !== input.accountId) {
        throw new Error('Project item not found for account.');
      }

      const existingRows = await tx.query(
        'project_field_values',
        (v) =>
          v.project_item_local_id === input.projectItemLocalId &&
          v.field_local_id === input.fieldLocalId,
        input.accountId,
      );
      const existing = existingRows[0] ?? null;
      const ts = nowIso();
      const nextValueText = input.valueText ?? null;
      const fieldValue: ProjectFieldValueRecord = {
        local_id: existing?.local_id ?? createId(),
        remote_id: existing?.remote_id ?? null,
        account_id: input.accountId,
        remote_updated_at: existing?.remote_updated_at ?? null,
        local_updated_at: ts,
        sync_state: 'pending',
        project_item_local_id: input.projectItemLocalId,
        field_local_id: input.fieldLocalId,
        field_name: input.fieldName,
        value_text: nextValueText,
        value_option_id: input.valueOptionId ?? null,
        value_number: input.valueNumber ?? null,
        value_date: input.valueDate ?? null,
      };

      const prevComparable = existing
        ? existing.value_text ?? existing.value_number ?? existing.value_date ?? null
        : null;

      const candidate = makeOutboxOp({
        provider: input.provider,
        accountId: input.accountId,
        entityType: 'project_field_value',
        entityId: fieldValue.local_id,
        operation: 'UPDATE_FIELD',
        payload: {
          project_local_id: item.project_local_id,
          project_item_local_id: input.projectItemLocalId,
          field_local_id: input.fieldLocalId,
          field_name: input.fieldName,
          value_text: nextValueText,
          value_option_id: fieldValue.value_option_id,
          value_number: fieldValue.value_number,
          value_date: fieldValue.value_date,
        },
        baseRemoteValue: prevComparable,
      });

      await tx.put('project_field_values', fieldValue);

      // Keep denormalized convenience fields on project_items in sync for Kanban cards
      if (input.fieldName.toLowerCase() === 'priority') {
        await tx.put('project_items', {
          ...item,
          priority: nextValueText,
          local_updated_at: ts,
          sync_state: 'pending',
        });
      } else if (input.fieldName.toLowerCase() === 'status' && nextValueText) {
        await tx.put('project_items', {
          ...item,
          status: nextValueText,
          local_updated_at: ts,
          sync_state: 'pending',
        });
      }

      const operation = await upsertCoalescedOutboxOp(tx, candidate);
      return { fieldValue, operation };
    });
  }

  async linkSubtask(
    input: LinkSubtaskInput,
  ): Promise<{ relationship: IssueRelationshipRecord; operation: OutboxOperationRecord }> {
    return this.storage.transaction(async (tx) => {
      const parent = await tx.get('issues', input.parentIssueLocalId);
      const child = await tx.get('issues', input.childIssueLocalId);
      if (!parent || parent.account_id !== input.accountId) {
        throw new Error('Parent issue not found for account.');
      }
      if (!child || child.account_id !== input.accountId) {
        throw new Error('Child issue not found for account.');
      }

      const ts = nowIso();
      const relationship: IssueRelationshipRecord = {
        local_id: createId(),
        remote_id: null,
        account_id: input.accountId,
        remote_updated_at: null,
        local_updated_at: ts,
        sync_state: 'pending',
        parent_issue_local_id: parent.local_id,
        child_issue_local_id: child.local_id,
        relation_type: input.relationType ?? 'subtask',
      };

      const parentDeps = await findPendingCreateOpIds(tx, input.accountId, parent.local_id);
      const childDeps = await findPendingCreateOpIds(tx, input.accountId, child.local_id);

      const operation = makeOutboxOp({
        provider: input.provider,
        accountId: input.accountId,
        entityType: 'issue_relationship',
        entityId: relationship.local_id,
        operation: 'LINK_SUBTASK',
        payload: {
          parent_issue_local_id: parent.local_id,
          child_issue_local_id: child.local_id,
          relation_type: relationship.relation_type,
        },
        baseRemoteValue: null,
        dependsOn: Array.from(new Set([...parentDeps, ...childDeps])),
      });

      await tx.put('issue_relationships', relationship);
      await tx.put('outbox_operations', operation);
      return { relationship, operation };
    });
  }

  /**
   * Rewrites local_id -> remote_id references after an offline-created issue syncs
   * so all dependent comments, subtasks, and outbox operations reference the real remote ID.
   */
  async mapCreatedIssueRemoteId(
    accountId: string,
    issueLocalId: string,
    remote: { remoteId: string; number: number; url: string | null; updatedAt: string },
  ): Promise<void> {
    await this.storage.transaction(async (tx) => {
      const issue = await tx.get('issues', issueLocalId);
      if (!issue || issue.account_id !== accountId) return;
      await tx.put('issues', {
        ...issue,
        remote_id: remote.remoteId,
        number: remote.number,
        url: remote.url,
        remote_updated_at: remote.updatedAt,
        sync_state: 'synced',
      });

      const ops = await tx.getAll('outbox_operations', accountId);
      for (const op of ops) {
        if (op.entity_id === issueLocalId || op.payload.issue_local_id === issueLocalId) {
          await tx.put('outbox_operations', {
            ...op,
            payload: {
              ...op.payload,
              remote_issue_id: remote.remoteId,
              remote_issue_number: remote.number,
            },
            updated_at: nowIso(),
          });
        }
      }
    });
  }

  async resolveConflictRecord(
    accountId: string,
    conflictId: string,
    resolution: 'keep_local' | 'accept_remote' | 'manual_merge',
    manualValue?: unknown,
  ): Promise<SyncConflictRecord> {
    return this.storage.transaction(async (tx) => {
      const conflict = await tx.get('sync_conflicts', conflictId);
      if (!conflict || conflict.account_id !== accountId) {
        throw new Error('Conflict not found for account.');
      }

      const ts = nowIso();
      const chosenValue =
        resolution === 'keep_local'
          ? conflict.local_value
          : resolution === 'accept_remote'
            ? conflict.remote_value
            : manualValue;

      if (conflict.entity_type === 'project_item') {
        const item = await tx.get('project_items', conflict.entity_id);
        if (item) {
          await tx.put('project_items', {
            ...item,
            status: typeof chosenValue === 'string' ? chosenValue : item.status,
            sync_state: resolution === 'accept_remote' ? 'synced' : 'pending',
            local_updated_at: ts,
          });
        }
      } else if (conflict.entity_type === 'issue') {
        const issue = await tx.get('issues', conflict.entity_id);
        if (issue) {
          const patch =
            chosenValue && typeof chosenValue === 'object'
              ? (chosenValue as Record<string, unknown>)
              : { [conflict.field_name]: chosenValue };
          await tx.put('issues', {
            ...issue,
            ...patch,
            sync_state: resolution === 'accept_remote' ? 'synced' : 'pending',
            local_updated_at: ts,
          });
        }
      }

      const op = await tx.get('outbox_operations', conflict.operation_id);
      if (op) {
        if (resolution === 'accept_remote') {
          await tx.put('outbox_operations', { ...op, state: 'SYNCED', updated_at: ts, last_error: null });
        } else {
          const updatedPayload =
            conflict.entity_type === 'project_item'
              ? { ...op.payload, status: chosenValue }
              : conflict.entity_type === 'issue'
                ? {
                    ...op.payload,
                    ...(chosenValue && typeof chosenValue === 'object'
                      ? (chosenValue as Record<string, unknown>)
                      : { [conflict.field_name]: chosenValue }),
                  }
                : { ...op.payload };
          await tx.put('outbox_operations', {
            ...op,
            state: 'PENDING',
            payload: updatedPayload,
            base_remote_value: conflict.remote_value,
            retry_count: 0,
            next_retry_at: null,
            last_error: null,
            updated_at: ts,
          });
        }
      }

      const resolved: SyncConflictRecord = {
        ...conflict,
        status: 'resolved',
        resolution,
        resolved_at: ts,
      };
      await tx.put('sync_conflicts', resolved);
      return resolved;
    });
  }
}
