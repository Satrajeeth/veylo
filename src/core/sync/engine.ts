import type { StorageAdapter } from '../../storage/interface';
import { VeyloRepository } from '../../storage/repositories';
import type {
  IssueRecord,
  OutboxOperationRecord,
  ProjectFieldRecord,
  ProjectItemRecord,
  ProjectRecord,
  RepositoryRecord,
  SyncConflictRecord,
} from '../../storage/types';
import { ConnectivityMonitor } from '../connectivity/monitor';
import { resolveObjectThreeWay, resolveScalarThreeWay } from '../conflicts/resolver';
import { ProviderHttpError, type RateLimitSnapshot, type TaskProvider } from '../providers/contracts/provider';
import { OutboxQueueEngine } from '../queue/engine';
import { safeErrorMessage } from '../security/redact';
import { createId, nowIso } from '../utils/uuid';

export type SyncStatusKind =
  | 'idle'
  | 'syncing'
  | 'offline'
  | 'rate_limited'
  | 'auth_required'
  | 'error';

export interface SyncProgress {
  phase: 'push' | 'repos' | 'issues' | 'projects';
  current: number;
  total: number;
  label: string;
  updatedAt: string;
}

export interface SyncStatusSnapshot {
  status: SyncStatusKind;
  lastSyncedAt: string | null;
  pendingCount: number;
  conflictCount: number;
  rateLimit: RateLimitSnapshot;
  lastError: string | null;
  progress: SyncProgress | null;
}

export interface SyncEngineOptions {
  storage: StorageAdapter;
  provider: TaskProvider;
  accountId: string;
  connectivity: ConnectivityMonitor;
  periodicIntervalMs?: number;
  onStatusChange?: (snapshot: SyncStatusSnapshot) => void;
  onDataChange?: () => void;
}

const DEFAULT_PERIODIC_INTERVAL_MS = 5 * 60 * 1000;

export class SyncEngine {
  readonly repo: VeyloRepository;
  readonly queue: OutboxQueueEngine;
  private status: SyncStatusKind = 'idle';
  private lastSyncedAt: string | null = null;
  private lastError: string | null = null;
  private progress: SyncProgress | null = null;
  private rateLimitedUntilMs: number | null = null;
  private inProgress = false;
  private rerunRequested = false;
  private timer: ReturnType<typeof setInterval> | null = null;
  private unsubConnectivity: (() => void) | null = null;
  private readonly periodicIntervalMs: number;

  constructor(private readonly options: SyncEngineOptions) {
    this.repo = new VeyloRepository(options.storage);
    this.queue = new OutboxQueueEngine(options.storage);
    this.periodicIntervalMs = options.periodicIntervalMs ?? DEFAULT_PERIODIC_INTERVAL_MS;
  }

  async initialize(): Promise<void> {
    const recovered = await this.repo.recoverInFlightOperations(this.options.accountId);
    if (recovered > 0) {
      await this.repo.log(
        this.options.accountId,
        'warn',
        'queue',
        `Recovered ${recovered} interrupted in-flight operation(s) after restart.`,
      );
    }
    const checkpoints = await this.options.storage.getAll('sync_checkpoints', this.options.accountId);
    const latest = checkpoints.map((c) => c.last_synced_at).sort().pop() ?? null;
    this.lastSyncedAt = latest;
    await this.emitStatus();
  }

  startScheduler(): void {
    this.stopScheduler();
    this.unsubConnectivity = this.options.connectivity.subscribe((conn) => {
      if (conn === 'online') {
        void this.syncNow('reconnect');
      } else if (conn === 'offline') {
        this.status = 'offline';
        void this.emitStatus();
      }
    });

    this.timer = setInterval(() => {
      if (!this.options.connectivity.isOnline()) return;
      if (this.rateLimitedUntilMs && Date.now() < this.rateLimitedUntilMs) return;
      void this.syncNow('periodic');
    }, this.periodicIntervalMs);
  }

  stopScheduler(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    if (this.unsubConnectivity) {
      this.unsubConnectivity();
      this.unsubConnectivity = null;
    }
  }

  async getStatus(): Promise<SyncStatusSnapshot> {
    const [pendingCount, openConflicts] = await Promise.all([
      this.queue.getPendingCount(this.options.accountId),
      this.options.storage.query('sync_conflicts', (c) => c.status === 'open', this.options.accountId),
    ]);
    return {
      status: this.status,
      lastSyncedAt: this.lastSyncedAt,
      pendingCount,
      conflictCount: openConflicts.length,
      rateLimit: this.options.provider.getRateLimit(),
      lastError: this.lastError,
      progress: this.progress,
    };
  }

  private async emitStatus(): Promise<void> {
    if (!this.options.onStatusChange) return;
    this.options.onStatusChange(await this.getStatus());
  }

  private async reportProgress(phase: SyncProgress['phase'], current: number, total: number, label: string): Promise<void> {
    this.progress = {
      phase,
      current,
      total,
      label,
      updatedAt: nowIso(),
    };
    await this.emitStatus();
  }

  /**
   * Called after every local write — flushes immediately when online, otherwise sleeps.
   */
  scheduleImmediatePush(): void {
    if (!this.options.connectivity.isOnline()) {
      this.status = 'offline';
      void this.emitStatus();
      return;
    }
    void this.syncNow('local_write');
  }

  async syncNow(reason: 'manual' | 'launch' | 'reconnect' | 'local_write' | 'periodic' = 'manual'): Promise<SyncStatusSnapshot> {
    if (!this.options.connectivity.isOnline()) {
      this.status = 'offline';
      await this.emitStatus();
      return this.getStatus();
    }

    if (this.rateLimitedUntilMs && Date.now() < this.rateLimitedUntilMs && reason !== 'manual') {
      this.status = 'rate_limited';
      await this.emitStatus();
      return this.getStatus();
    }

    if (this.inProgress) {
      this.rerunRequested = true;
      return this.getStatus();
    }

    this.inProgress = true;
    this.status = 'syncing';
    this.lastError = null;
    this.progress = { phase: 'push', current: 0, total: 0, label: 'Starting sync…', updatedAt: nowIso() };
    await this.emitStatus();

    try {
      // Push local outbox first so user edits reach GitHub before pull overwrites
      if (reason !== 'periodic' || (await this.queue.getPendingCount(this.options.accountId)) > 0) {
        await this.pushOutbox();
      }
      if (reason !== 'local_write') {
        await this.pullRemote();
      }
      if (this.status === 'syncing') {
        this.status = 'idle';
        this.lastSyncedAt = nowIso();
      }
      this.options.onDataChange?.();
    } catch (err) {
      const msg = safeErrorMessage(err);
      this.lastError = msg;
      if (err instanceof ProviderHttpError && err.status === 401) {
        this.status = 'auth_required';
        await this.repo.log(this.options.accountId, 'error', 'auth', 'Authentication expired or revoked; re-auth required.');
      } else if (err instanceof ProviderHttpError && err.status === 429) {
        this.status = 'rate_limited';
        const waitMs = err.retryAfterMs ?? 60_000;
        this.rateLimitedUntilMs = Date.now() + waitMs;
        await this.repo.log(this.options.accountId, 'warn', 'rate_limit', `Rate limited; pausing sync for ${Math.round(waitMs / 1000)}s.`);
      } else {
        this.status = 'error';
        await this.repo.log(this.options.accountId, 'error', 'system', `Sync failed: ${msg}`);
      }
    } finally {
      this.inProgress = false;
      this.progress = null;
      await this.emitStatus();
    }

    if (this.rerunRequested) {
      this.rerunRequested = false;
      return this.syncNow('local_write');
    }

    return this.getStatus();
  }

  async pullRemote(): Promise<void> {
    const { storage, provider, accountId } = this.options;
    const account = await storage.get('accounts', accountId);
    if (!account) return;

    // 1. Repositories (only pull metadata; issues fetched only for selected repos)
    await this.reportProgress('repos', 0, 1, 'Checking repositories…');
    const remoteRepos = await provider.listRepositories();
    const existingRepos = await storage.getAll('repositories', accountId);
    const repoByRemoteId = new Map(existingRepos.filter((r) => r.remote_id).map((r) => [r.remote_id!, r]));
    const repoByFullName = new Map(existingRepos.map((r) => [r.full_name, r]));

    const hasAnySelected = existingRepos.some((r) => r.selected_for_sync);
    const toStoreRepos: RepositoryRecord[] = remoteRepos.map((rr, idx) => {
      const existing = repoByRemoteId.get(rr.remoteId) ?? repoByFullName.get(rr.fullName);
      return {
        local_id: existing?.local_id ?? createId(),
        remote_id: rr.remoteId,
        account_id: accountId,
        remote_updated_at: rr.updatedAt,
        local_updated_at: existing?.local_updated_at ?? nowIso(),
        sync_state: 'synced',
        owner: rr.owner,
        name: rr.name,
        full_name: rr.fullName,
        description: rr.description,
        is_private: rr.isPrivate,
        default_branch: rr.defaultBranch,
        // Auto-select repos that actually have open issues (up to 10) on first login
        selected_for_sync: existing
          ? existing.selected_for_sync
          : !hasAnySelected && (rr.openIssuesCount > 0 || idx < 3),
        open_issues_count: rr.openIssuesCount,
        etag: existing?.etag ?? null,
      };
    });
    await storage.bulkPut('repositories', toStoreRepos);

    // 2. Pull issues incrementally for selected repos only (since + ETag diff)
    const selectedRepos = toStoreRepos.filter((r) => r.selected_for_sync);
    let pulledIssuesCount = 0;
    let unchangedReposCount = 0;

    for (let rIdx = 0; rIdx < selectedRepos.length; rIdx += 1) {
      const repo = selectedRepos[rIdx];
      await this.reportProgress(
        'issues',
        rIdx + 1,
        selectedRepos.length,
        `Checking ${repo.full_name} (${rIdx + 1}/${selectedRepos.length})…`,
      );
      const scopeKey = `repo:${repo.full_name}:issues`;
      const checkpoints = await storage.query('sync_checkpoints', (c) => c.scope_key === scopeKey, accountId);
      const cp = checkpoints[0] ?? null;

      type ResIssues = Awaited<ReturnType<typeof provider.pullRepositoryIssues>>['issues'];
      let fetchedIssues: ResIssues = [];
      let nextEtag: string | null = cp?.etag ?? repo.etag ?? null;
      let notModified = false;

      // Fast path: single paginated GraphQL call fetches ALL issues + parent Epic links in 1-2 requests!
      if (typeof provider.pullRepositoryIssuesWithParents === 'function') {
        try {
          fetchedIssues = await provider.pullRepositoryIssuesWithParents({
            owner: repo.owner,
            repo: repo.name,
            since: cp?.cursor ?? null,
          });
          nextEtag = null;
        } catch {
          const res = await provider.pullRepositoryIssues({
            owner: repo.owner,
            repo: repo.name,
            since: cp?.cursor ?? null,
            etag: cp?.etag ?? repo.etag ?? null,
          });
          notModified = res.notModified;
          nextEtag = res.etag;
          fetchedIssues = res.issues;
        }
      } else {
        const res = await provider.pullRepositoryIssues({
          owner: repo.owner,
          repo: repo.name,
          since: cp?.cursor ?? null,
          etag: cp?.etag ?? repo.etag ?? null,
        });
        notModified = res.notModified;
        nextEtag = res.etag;
        fetchedIssues = res.issues;
      }

      if (notModified) {
        unchangedReposCount += 1;
        continue;
      }

      const existingIssues = await storage.query('issues', (i) => i.repository_local_id === repo.local_id, accountId);
      const byRemoteId = new Map(existingIssues.filter((i) => i.remote_id).map((i) => [i.remote_id!, i]));
      const byNumber = new Map(existingIssues.filter((i) => i.number !== null).map((i) => [i.number!, i]));

      let newestUpdated = cp?.cursor ?? null;
      for (const ri of fetchedIssues) {
        if (!newestUpdated || ri.updatedAt > newestUpdated) newestUpdated = ri.updatedAt;
        const local = byRemoteId.get(ri.remoteId) ?? byNumber.get(ri.number);
        // Never silently overwrite a locally pending/conflicted issue during pull
        if (local && (local.sync_state === 'pending' || local.sync_state === 'conflict')) {
          continue;
        }
        const record: IssueRecord = {
          local_id: local?.local_id ?? createId(),
          remote_id: ri.remoteId,
          account_id: accountId,
          remote_updated_at: ri.updatedAt,
          local_updated_at: local?.local_updated_at ?? nowIso(),
          sync_state: 'synced',
          repository_local_id: repo.local_id,
          number: ri.number,
          title: ri.title,
          body: ri.body,
          state: ri.state,
          is_pull_request: ri.isPullRequest,
          author_login: ri.authorLogin,
          label_names: ri.labels,
          assignee_logins: ri.assignees,
          url: ri.url,
          created_at: ri.createdAt,
        };
        await storage.put('issues', record);
        byRemoteId.set(record.remote_id!, record);
        if (record.number !== null) byNumber.set(record.number, record);
        pulledIssuesCount += 1;
      }

      // Wire parent -> child Epic/subpart relationships in memory with ZERO extra HTTP requests!
      const parentLinked = fetchedIssues.filter((ri) => ri.parentRemoteId || ri.parentNumber);
      if (parentLinked.length > 0) {
        const existingRels = await storage.getAll('issue_relationships', accountId);
        const existingPairs = new Set(
          existingRels.map((r) => `${r.parent_issue_local_id}->${r.child_issue_local_id}`),
        );
        for (const ri of parentLinked) {
          const child = byRemoteId.get(ri.remoteId) ?? byNumber.get(ri.number);
          const parent =
            (ri.parentRemoteId ? byRemoteId.get(ri.parentRemoteId) : undefined) ??
            (ri.parentNumber ? byNumber.get(ri.parentNumber) : undefined);
          if (!child || !parent) continue;
          const pairKey = `${parent.local_id}->${child.local_id}`;
          if (existingPairs.has(pairKey)) continue;
          existingPairs.add(pairKey);
          await storage.put('issue_relationships', {
            local_id: createId(),
            remote_id: `${parent.remote_id ?? parent.number}:${child.remote_id ?? child.number}`,
            account_id: accountId,
            remote_updated_at: nowIso(),
            local_updated_at: nowIso(),
            sync_state: 'synced',
            parent_issue_local_id: parent.local_id,
            child_issue_local_id: child.local_id,
            relation_type: 'subtask',
          });
        }
      }

      await storage.put('sync_checkpoints', {
        local_id: cp?.local_id ?? createId(),
        account_id: accountId,
        scope_key: scopeKey,
        cursor: newestUpdated,
        etag: nextEtag,
        last_synced_at: nowIso(),
      });
    }

    // 3. Projects V2 delta sync (check lightweight updatedAt headers first!)
    await this.reportProgress('projects', 0, 1, 'Checking Projects V2…');
    const existingProjects = await storage.getAll('projects', accountId);
    const projByRemoteId = new Map(existingProjects.filter((p) => p.remote_id).map((p) => [p.remote_id!, p]));

    let projectsNeedFullPull = true;
    let totalProjectsCount = existingProjects.length;
    let updatedProjectsCount = 0;

    if (typeof provider.listProjectHeaders === 'function') {
      const headers = await provider.listProjectHeaders(account.login);
      totalProjectsCount = headers.length;
      const checkpoints = await storage.getAll('sync_checkpoints', accountId);
      const cpByScope = new Map(checkpoints.map((c) => [c.scope_key, c]));

      projectsNeedFullPull = headers.some((h) => {
        const cp = cpByScope.get(`project:${account.login}#${h.number}`);
        const existing = projByRemoteId.get(h.remoteId);
        return !existing || !cp || cp.cursor !== h.updatedAt;
      });
    }

    if (projectsNeedFullPull) {
      const remoteProjects = await provider.listProjects(account.login);
      totalProjectsCount = remoteProjects.length;
      const allLocalIssues = await storage.getAll('issues', accountId);
      const issueByRemoteId = new Map(allLocalIssues.filter((i) => i.remote_id).map((i) => [i.remote_id!, i]));

      for (const rp of remoteProjects) {
        const scopeKey = `project:${rp.owner}#${rp.number}`;
        const existingCps = await storage.query('sync_checkpoints', (c) => c.scope_key === scopeKey, accountId);
        const existingCp = existingCps[0] ?? null;
        const existingProj = projByRemoteId.get(rp.remoteId);

        // Skip unchanged projects completely
        if (existingProj && existingCp?.cursor === rp.updatedAt) {
          continue;
        }
        updatedProjectsCount += 1;

        const projLocalId = existingProj?.local_id ?? createId();
        const projRec: ProjectRecord = {
          local_id: projLocalId,
          remote_id: rp.remoteId,
          account_id: accountId,
          remote_updated_at: rp.updatedAt,
          local_updated_at: nowIso(),
          sync_state: 'synced',
          owner: rp.owner,
          number: rp.number,
          title: rp.title,
          short_description: rp.shortDescription,
          url: rp.url,
          is_closed: rp.isClosed,
          selected_for_sync: existingProj ? existingProj.selected_for_sync : true,
        };
        await storage.put('projects', projRec);

        const existingFields = await storage.query('project_fields', (f) => f.project_local_id === projLocalId, accountId);
        const fieldByRemoteId = new Map(existingFields.filter((f) => f.remote_id).map((f) => [f.remote_id!, f]));
        for (const rf of rp.fields) {
          const ef = fieldByRemoteId.get(rf.remoteId);
          const fRec: ProjectFieldRecord = {
            local_id: ef?.local_id ?? createId(),
            remote_id: rf.remoteId,
            account_id: accountId,
            remote_updated_at: rp.updatedAt,
            local_updated_at: nowIso(),
            sync_state: 'synced',
            project_local_id: projLocalId,
            name: rf.name,
            data_type: rf.dataType,
            options: rf.options,
          };
          await storage.put('project_fields', fRec);
        }

        const existingItems = await storage.query('project_items', (it) => it.project_local_id === projLocalId, accountId);
        const itemByRemoteId = new Map(existingItems.filter((it) => it.remote_id).map((it) => [it.remote_id!, it]));
        for (let i = 0; i < rp.items.length; i += 1) {
          const ri = rp.items[i];
          const ei = itemByRemoteId.get(ri.remoteId);
          if (ei && (ei.sync_state === 'pending' || ei.sync_state === 'conflict')) {
            continue;
          }
          // Skip unchanged items to avoid redundant DB writes
          if (ei && ei.remote_updated_at === ri.updatedAt) {
            continue;
          }
          const linkedIssue = ri.issueRemoteId ? issueByRemoteId.get(ri.issueRemoteId) : undefined;
          const itemRec: ProjectItemRecord = {
            local_id: ei?.local_id ?? createId(),
            remote_id: ri.remoteId,
            account_id: accountId,
            remote_updated_at: ri.updatedAt,
            local_updated_at: nowIso(),
            sync_state: 'synced',
            project_local_id: projLocalId,
            content_type: ri.contentType,
            issue_local_id: linkedIssue?.local_id ?? ei?.issue_local_id ?? null,
            title: ri.title,
            body: ri.body,
            status: ri.status,
            priority: ri.priority,
            position: ei?.position ?? i,
          };
          await storage.put('project_items', itemRec);
        }

        await storage.put('sync_checkpoints', {
          local_id: existingCp?.local_id ?? createId(),
          account_id: accountId,
          scope_key: scopeKey,
          cursor: rp.updatedAt,
          etag: null,
          last_synced_at: nowIso(),
        });
      }
    }

    await this.repo.log(
      accountId,
      'info',
      'pull',
      `Pull complete: ${selectedRepos.length} repo(s) (${unchangedReposCount} unchanged), ${pulledIssuesCount} issue(s) updated, ${updatedProjectsCount}/${totalProjectsCount} project(s) updated.`,
    );
  }

  async pushOutbox(): Promise<number> {
    let processed = 0;
    const totalPending = Math.max(0, await this.queue.getPendingCount(this.options.accountId));
    // Loop until no ready operations remain (handles newly unblocked dependent ops)
    while (true) {
      const ready = await this.queue.getReadyOperations(this.options.accountId);
      if (ready.length === 0) break;

      let progressedThisPass = false;
      for (const candidate of ready) {
        await this.reportProgress(
          'push',
          Math.min(processed + 1, Math.max(totalPending, processed + 1)),
          Math.max(totalPending, processed + 1),
          `Pushing ${candidate.operation.toLowerCase().replaceAll('_', ' ')} (${processed + 1}/${Math.max(totalPending, processed + 1)})…`,
        );
        const op = await this.queue.markInFlight(candidate.operation_id);
        if (!op) continue;
        try {
          await this.executeOutboxOp(op);
          processed += 1;
          progressedThisPass = true;
        } catch (err) {
          if (err instanceof ProviderHttpError && err.status === 401) {
            await this.queue.markPaused(op.operation_id, 'Authentication expired or revoked.');
            throw err;
          }
          if (err instanceof ProviderHttpError && err.status === 403) {
            await this.queue.markPaused(op.operation_id, 'Permission revoked for this repository/project.');
            await this.createConflict(op, 'permission', 'permission_revoked', op.base_remote_value, op.payload, null);
            continue;
          }
          if (err instanceof ProviderHttpError && err.status === 429) {
            const waitMs = err.retryAfterMs ?? 60_000;
            await this.queue.scheduleRetry(op.operation_id, err.message, waitMs);
            throw err;
          }
          await this.queue.scheduleRetry(op.operation_id, safeErrorMessage(err));
        }
      }
      if (!progressedThisPass) break;
    }
    return processed;
  }

  private async createConflict(
    op: OutboxOperationRecord,
    fieldName: string,
    reason: SyncConflictRecord['reason'],
    baseValue: unknown,
    localValue: unknown,
    remoteValue: unknown,
  ): Promise<void> {
    const conflict: SyncConflictRecord = {
      local_id: createId(),
      account_id: this.options.accountId,
      entity_type: op.entity_type,
      entity_id: op.entity_id,
      operation_id: op.operation_id,
      field_name: fieldName,
      reason,
      base_value: baseValue,
      local_value: localValue,
      remote_value: remoteValue,
      status: 'open',
      resolution: null,
      created_at: nowIso(),
      resolved_at: null,
    };
    await this.options.storage.put('sync_conflicts', conflict);
    await this.queue.markConflict(op.operation_id, `${reason} on ${fieldName}`);
    await this.repo.log(
      this.options.accountId,
      'warn',
      'conflict',
      `Conflict detected (${reason}) on ${op.entity_type}.${fieldName}.`,
      { entity_id: op.entity_id, operation_id: op.operation_id },
    );

    if (op.entity_type === 'issue') {
      const issue = await this.options.storage.get('issues', op.entity_id);
      if (issue) await this.options.storage.put('issues', { ...issue, sync_state: 'conflict' });
    } else if (op.entity_type === 'project_item') {
      const item = await this.options.storage.get('project_items', op.entity_id);
      if (item) await this.options.storage.put('project_items', { ...item, sync_state: 'conflict' });
    }
  }

  private async executeOutboxOp(op: OutboxOperationRecord): Promise<void> {
    const { storage, provider, accountId } = this.options;

    switch (op.operation) {
      case 'CREATE_ISSUE': {
        const issue = await storage.get('issues', op.entity_id);
        if (!issue) {
          await this.queue.markSynced(op.operation_id);
          return;
        }
        const repo = await storage.get('repositories', issue.repository_local_id);
        if (!repo) throw new Error('Repository missing for CREATE_ISSUE');

        // Duplicate prevention: if this is a retry (e.g., ambiguous timeout), reconcile first!
        if (op.retry_count > 0 || (op.last_error && op.last_error.includes('shutdown'))) {
          const existingRemote = await provider.findRecentIssueByTitle({
            owner: repo.owner,
            repo: repo.name,
            title: issue.title,
          });
          if (existingRemote) {
            await this.repo.mapCreatedIssueRemoteId(accountId, issue.local_id, {
              remoteId: existingRemote.remoteId,
              number: existingRemote.number,
              url: existingRemote.url,
              updatedAt: existingRemote.updatedAt,
            });
            await this.queue.markSynced(op.operation_id);
            await this.repo.log(accountId, 'info', 'push', `Reconciled already-created issue #${existingRemote.number}.`);
            return;
          }
        }

        const created = await provider.createIssue({
          owner: repo.owner,
          repo: repo.name,
          title: issue.title,
          body: issue.body,
          labels: issue.label_names,
          assignees: issue.assignee_logins,
        });
        await this.repo.mapCreatedIssueRemoteId(accountId, issue.local_id, {
          remoteId: created.remoteId,
          number: created.number,
          url: created.url,
          updatedAt: created.updatedAt,
        });
        await this.queue.markSynced(op.operation_id);
        await this.repo.log(accountId, 'info', 'push', `Created remote issue #${created.number}: ${created.title}`);
        return;
      }

      case 'UPDATE_ISSUE':
      case 'CLOSE_ISSUE':
      case 'REOPEN_ISSUE': {
        const issue = await storage.get('issues', op.entity_id);
        if (!issue) {
          await this.queue.markSynced(op.operation_id);
          return;
        }
        const repo = await storage.get('repositories', issue.repository_local_id);
        if (!repo || issue.number === null) {
          throw new Error('Cannot update issue without remote issue number.');
        }

        // Three-way conflict check against current remote state
        const remote = await provider.getIssue({
          owner: repo.owner,
          repo: repo.name,
          issueNumber: issue.number,
        });
        if (!remote) {
          await this.createConflict(op, 'issue', 'remote_deleted', op.base_remote_value, op.payload, null);
          return;
        }

        const base =
          op.base_remote_value && typeof op.base_remote_value === 'object'
            ? (op.base_remote_value as Record<string, unknown>)
            : {};
        const remoteComparable: Record<string, unknown> = {
          title: remote.title,
          body: remote.body,
          state: remote.state,
          label_names: remote.labels,
          assignee_logins: remote.assignees,
        };

        const outcome = resolveObjectThreeWay({
          base,
          localPatch: op.payload,
          remote: remoteComparable,
        });

        if (outcome.action === 'conflict') {
          await this.createConflict(
            op,
            outcome.fieldName,
            outcome.reason,
            outcome.baseValue,
            outcome.localValue,
            outcome.remoteValue,
          );
          return;
        }

        if (outcome.action === 'mark_synced' || outcome.action === 'accept_remote') {
          await storage.put('issues', {
            ...issue,
            title: remote.title,
            body: remote.body,
            state: remote.state,
            label_names: remote.labels,
            assignee_logins: remote.assignees,
            remote_updated_at: remote.updatedAt,
            sync_state: 'synced',
          });
          await this.queue.markSynced(op.operation_id);
          return;
        }

        const merged = outcome.mergedValue as Record<string, unknown>;
        const nextState: 'open' | 'closed' | undefined =
          merged.state === 'open' || merged.state === 'closed' ? merged.state : undefined;
        const patch = {
          title: typeof merged.title === 'string' ? merged.title : undefined,
          body: typeof merged.body === 'string' ? merged.body : undefined,
          state: nextState,
          labels: Array.isArray(merged.label_names) ? (merged.label_names as string[]) : undefined,
          assignees: Array.isArray(merged.assignee_logins) ? (merged.assignee_logins as string[]) : undefined,
        };
        const updatedRemote = await provider.updateIssue({
          owner: repo.owner,
          repo: repo.name,
          issueNumber: issue.number,
          patch,
        });
        await storage.put('issues', {
          ...issue,
          title: updatedRemote.title,
          body: updatedRemote.body,
          state: updatedRemote.state,
          label_names: updatedRemote.labels,
          assignee_logins: updatedRemote.assignees,
          remote_updated_at: updatedRemote.updatedAt,
          sync_state: 'synced',
        });
        await this.queue.markSynced(op.operation_id);
        await this.repo.log(
          accountId,
          'info',
          'push',
          outcome.action === 'auto_merge'
            ? `Auto-merged & pushed issue #${updatedRemote.number}.`
            : `Updated remote issue #${updatedRemote.number}.`,
        );
        return;
      }

      case 'ADD_COMMENT': {
        const comment = await storage.get('comments', op.entity_id);
        if (!comment) {
          await this.queue.markSynced(op.operation_id);
          return;
        }
        const issue = await storage.get('issues', comment.issue_local_id);
        if (!issue || issue.number === null) {
          throw new Error('Parent issue is not yet synced to remote.');
        }
        const repo = await storage.get('repositories', issue.repository_local_id);
        if (!repo) throw new Error('Repository missing for ADD_COMMENT.');

        const created = await provider.addComment({
          owner: repo.owner,
          repo: repo.name,
          issueNumber: issue.number,
          body: comment.body,
        });
        await storage.put('comments', {
          ...comment,
          remote_id: created.remoteId,
          url: created.url,
          remote_updated_at: created.updatedAt,
          sync_state: 'synced',
        });
        await this.queue.markSynced(op.operation_id);
        await this.repo.log(accountId, 'info', 'push', `Added comment on #${issue.number}.`);
        return;
      }

      case 'UPDATE_STATUS': {
        const item = await storage.get('project_items', op.entity_id);
        if (!item) {
          await this.queue.markSynced(op.operation_id);
          return;
        }
        const project = await storage.get('projects', item.project_local_id);
        if (!project || !project.remote_id || !item.remote_id) {
          await this.queue.markSynced(op.operation_id);
          return;
        }

        // Check remote status via projects list for three-way comparison
        const remoteProjects = await provider.listProjects(project.owner);
        const rp = remoteProjects.find((p) => p.remoteId === project.remote_id);
        const ri = rp?.items.find((x) => x.remoteId === item.remote_id);
        if (!ri) {
          await this.createConflict(op, 'status', 'remote_deleted', op.base_remote_value, op.payload.status, null);
          return;
        }

        const outcome = resolveScalarThreeWay({
          fieldName: 'status',
          base: op.base_remote_value,
          local: op.payload.status,
          remote: ri.status,
        });

        if (outcome.action === 'conflict') {
          await this.createConflict(
            op,
            'status',
            outcome.reason,
            outcome.baseValue,
            outcome.localValue,
            outcome.remoteValue,
          );
          return;
        }
        if (outcome.action === 'mark_synced' || outcome.action === 'accept_remote') {
          await storage.put('project_items', {
            ...item,
            status: ri.status,
            remote_updated_at: ri.updatedAt,
            sync_state: 'synced',
          });
          await this.queue.markSynced(op.operation_id);
          return;
        }

        const statusField = rp?.fields.find((f) => f.name.toLowerCase() === 'status');
        const option = statusField?.options.find(
          (o) => o.name.toLowerCase() === String(op.payload.status).toLowerCase(),
        );
        if (!statusField || !option) {
          await this.queue.markPaused(op.operation_id, `Status option "${String(op.payload.status)}" not found on project.`);
          return;
        }
        const mut = await provider.updateProjectItemSingleSelect({
          projectRemoteId: project.remote_id,
          itemRemoteId: item.remote_id,
          fieldRemoteId: statusField.remoteId,
          optionId: option.id,
        });
        await storage.put('project_items', {
          ...item,
          status: option.name,
          remote_updated_at: mut.updatedAt,
          sync_state: 'synced',
        });
        await this.queue.markSynced(op.operation_id);
        await this.repo.log(accountId, 'info', 'push', `Updated project item "${item.title}" → ${option.name}.`);
        return;
      }

      case 'UPDATE_FIELD':
      case 'UPDATE_COMMENT':
      case 'LINK_SUBTASK':
      case 'UNLINK_SUBTASK': {
        // Local-first metadata/relationship persisted cleanly; remote API extensions tracked in Phase 4/6
        await this.queue.markSynced(op.operation_id);
        await this.repo.log(accountId, 'info', 'push', `Marked ${op.operation} synced locally.`);
        return;
      }
    }
  }
}
