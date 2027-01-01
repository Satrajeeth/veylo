import { writable, get } from 'svelte/store';
import { createPlatformStorage, isTauriRuntime, requestPersistentWebStorage } from '../storage/factory';
import type { StorageAdapter } from '../storage/interface';
import { VeyloRepository } from '../storage/repositories';
import { createSecureSecretStore, type SecureSecretStore } from '../storage/secure-storage';
import type {
  AccountRecord,
  AttachmentRecord,
  CommentRecord,
  IssueRecord,
  IssueRelationshipRecord,
  OutboxOperationRecord,
  ProjectFieldRecord,
  ProjectItemRecord,
  ProjectRecord,
  RepositoryRecord,
  SyncConflictRecord,
  SyncLogRecord,
} from '../storage/types';
import { ConnectivityMonitor } from '../core/connectivity/monitor';
import { seedDemoWorkspace } from '../core/demo/seed';
import {
  pollGitHubDeviceToken,
  startGitHubDeviceFlow,
  type DeviceCodeResponse,
} from '../core/providers/github/auth';
import { GitHubProvider } from '../core/providers/github/provider';
import { SyncEngine, type SyncStatusSnapshot } from '../core/sync/engine';
import { redactValue, safeErrorMessage } from '../core/security/redact';
import { createId, nowIso } from '../core/utils/uuid';

export type NavPage =
  | 'dashboard'
  | 'issues'
  | 'projects'
  | 'kanban'
  | 'prs'
  | 'sync'
  | 'auth'
  | 'settings';

export interface AppState {
  initialized: boolean;
  loading: boolean;
  error: string | null;
  page: NavPage;
  theme: 'light' | 'dark';
  storageKind: 'sqlite' | 'indexeddb';
  isTauri: boolean;
  webStoragePersisted: boolean | null;
  webStorageSupported: boolean;
  accounts: AccountRecord[];
  activeAccount: AccountRecord | null;
  repositories: RepositoryRecord[];
  projects: ProjectRecord[];
  projectFields: ProjectFieldRecord[];
  projectItems: ProjectItemRecord[];
  issues: IssueRecord[];
  relationships: IssueRelationshipRecord[];
  comments: CommentRecord[];
  attachments: AttachmentRecord[];
  outbox: OutboxOperationRecord[];
  conflicts: SyncConflictRecord[];
  logs: SyncLogRecord[];
  syncStatus: SyncStatusSnapshot;
  isOnline: boolean;
  selectedIssueId: string | null;
  activeProjectId: string | null;
  syncIntervalMinutes: number;
  deviceFlow: DeviceCodeResponse | null;
}

const initialState: AppState = {
  initialized: false,
  loading: true,
  error: null,
  page: 'dashboard',
  theme: 'dark',
  storageKind: 'indexeddb',
  isTauri: false,
  webStoragePersisted: null,
  webStorageSupported: false,
  accounts: [],
  activeAccount: null,
  repositories: [],
  projects: [],
  projectFields: [],
  projectItems: [],
  issues: [],
  relationships: [],
  comments: [],
  attachments: [],
  outbox: [],
  conflicts: [],
  logs: [],
  syncStatus: {
    status: 'idle',
    lastSyncedAt: null,
    pendingCount: 0,
    conflictCount: 0,
    rateLimit: { remaining: null, limit: null, resetAt: null, retryAfterMs: null },
    lastError: null,
    progress: null,
  },
  isOnline: true,
  selectedIssueId: null,
  activeProjectId: null,
  syncIntervalMinutes: 5,
  deviceFlow: null,
};

export const appState = writable<AppState>(initialState);

let storage: StorageAdapter | null = null;
let repo: VeyloRepository | null = null;
let secrets: SecureSecretStore | null = null;
let connectivity: ConnectivityMonitor | null = null;
let syncEngine: SyncEngine | null = null;
let deviceFlowAborted = false;

function applyTheme(theme: 'light' | 'dark'): void {
  if (typeof document !== 'undefined') {
    document.documentElement.setAttribute('data-theme', theme);
  }
}

async function refreshFromLocalDb(): Promise<void> {
  if (!storage) return;
  const accounts = await storage.getAll('accounts');
  const active = accounts.find((a) => a.is_active) ?? accounts[0] ?? null;

  if (!active) {
    appState.update((s) => ({
      ...s,
      accounts: [],
      activeAccount: null,
      repositories: [],
      projects: [],
      projectFields: [],
      projectItems: [],
      issues: [],
      relationships: [],
      comments: [],
      attachments: [],
      outbox: [],
      conflicts: [],
      logs: [],
    }));
    return;
  }

  const aid = active.local_id;
  const [
    repositories,
    projects,
    projectFields,
    projectItems,
    issues,
    relationships,
    comments,
    attachments,
    outbox,
    conflicts,
    logs,
  ] = await Promise.all([
    storage.getAll('repositories', aid),
    storage.getAll('projects', aid),
    storage.getAll('project_fields', aid),
    storage.getAll('project_items', aid),
    storage.getAll('issues', aid),
    storage.getAll('issue_relationships', aid),
    storage.getAll('comments', aid),
    storage.getAll('attachments', aid),
    storage.getAll('outbox_operations', aid),
    storage.getAll('sync_conflicts', aid),
    storage.getAll('sync_logs', aid),
  ]);

  issues.sort((a, b) => b.local_updated_at.localeCompare(a.local_updated_at));
  outbox.sort((a, b) => b.created_at.localeCompare(a.created_at));
  logs.sort((a, b) => b.created_at.localeCompare(a.created_at));
  comments.sort((a, b) => a.created_at.localeCompare(b.created_at));
  projectItems.sort((a, b) => a.position - b.position);

  const openConflicts = conflicts.filter((c) => c.status === 'open');
  const pendingCount = outbox.filter((o) => o.state !== 'SYNCED').length;

  appState.update((s) => ({
    ...s,
    accounts,
    activeAccount: active,
    repositories,
    projects,
    projectFields,
    projectItems,
    issues,
    relationships,
    comments,
    attachments,
    outbox,
    conflicts,
    logs: logs.slice(0, 150),
    activeProjectId:
      s.activeProjectId && projects.some((p) => p.local_id === s.activeProjectId)
        ? s.activeProjectId
        : (projects[0]?.local_id ?? null),
    syncStatus: {
      ...s.syncStatus,
      pendingCount,
      conflictCount: openConflicts.length,
    },
  }));
}

async function attachSyncEngine(account: AccountRecord): Promise<void> {
  if (syncEngine) {
    syncEngine.stopScheduler();
    syncEngine = null;
  }
  if (!storage || !secrets || !connectivity || account.provider === 'demo') return;

  const token = await secrets.get(`token:${account.local_id}`);
  if (!token) return;

  const provider = new GitHubProvider({ token });
  const intervalMs = Math.max(1, get(appState).syncIntervalMinutes) * 60_000;

  syncEngine = new SyncEngine({
    storage,
    provider,
    accountId: account.local_id,
    connectivity,
    periodicIntervalMs: intervalMs,
    onStatusChange: (snap) => {
      appState.update((s) => ({ ...s, syncStatus: snap }));
    },
    onDataChange: () => {
      void refreshFromLocalDb();
    },
  });
  await syncEngine.initialize();
  syncEngine.startScheduler();
}

export async function bootstrapApp(): Promise<void> {
  if (get(appState).initialized) return;

  try {
    const prefersDark =
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: dark)').matches;
    const theme: 'light' | 'dark' = prefersDark ? 'dark' : 'light';
    applyTheme(theme);

    storage = await createPlatformStorage();
    repo = new VeyloRepository(storage);
    secrets = createSecureSecretStore();
    connectivity = new ConnectivityMonitor();
    connectivity.start();
    connectivity.subscribe((state) => {
      appState.update((s) => ({ ...s, isOnline: state === 'online' }));
    });

    // Startup crash recovery across all accounts
    await repo.recoverInFlightOperations();

    // Seed offline demo workspace on first launch so the app is immediately usable
    const existingAccounts = await storage.getAll('accounts');
    if (existingAccounts.length === 0) {
      await seedDemoWorkspace(storage);
    }

    const persistStatus = isTauriRuntime()
      ? { supported: false, persisted: true }
      : await requestPersistentWebStorage();

    appState.update((s) => ({
      ...s,
      initialized: true,
      loading: false,
      theme,
      isTauri: isTauriRuntime(),
      storageKind: storage?.kind ?? 'indexeddb',
      isOnline: connectivity?.isOnline() ?? true,
      webStorageSupported: persistStatus.supported,
      webStoragePersisted: persistStatus.persisted,
    }));

    await refreshFromLocalDb();
    const active = get(appState).activeAccount;
    if (active) {
      await attachSyncEngine(active);
    }
  } catch (err) {
    appState.update((s) => ({
      ...s,
      loading: false,
      error: safeErrorMessage(err),
    }));
  }
}

export function setPage(page: NavPage): void {
  appState.update((s) => ({ ...s, page, error: null }));
}

export function toggleTheme(): void {
  const next = get(appState).theme === 'dark' ? 'light' : 'dark';
  applyTheme(next);
  appState.update((s) => ({ ...s, theme: next }));
}

export function selectIssue(issueId: string | null): void {
  appState.update((s) => ({ ...s, selectedIssueId: issueId }));
}

export function setActiveProject(projectId: string): void {
  appState.update((s) => ({ ...s, activeProjectId: projectId }));
}

export async function switchAccount(accountId: string): Promise<void> {
  if (!storage) return;
  const accounts = await storage.getAll('accounts');
  await storage.transaction(async (tx) => {
    for (const acc of accounts) {
      await tx.put('accounts', { ...acc, is_active: acc.local_id === accountId, updated_at: nowIso() });
    }
  });
  appState.update((s) => ({ ...s, activeAccount: null, selectedIssueId: null }));
  await refreshFromLocalDb();
  const active = get(appState).activeAccount;
  if (active) {
    await attachSyncEngine(active);
  }
}

export async function connectWithPat(
  token: string,
  options: { authMode?: AccountRecord['auth_mode']; persistOnWeb?: boolean } = {},
): Promise<void> {
  if (!storage || !secrets) throw new Error('Storage not ready');
  const trimmed = token.trim();
  const provider = new GitHubProvider({ token: trimmed });
  const viewer = await provider.getViewer();
  const ts = nowIso();
  const accountId = createId();

  const existing = await storage.getAll('accounts');
  await storage.transaction(async (tx) => {
    for (const a of existing) {
      await tx.put('accounts', { ...a, is_active: false });
    }
    await tx.put('accounts', {
      local_id: accountId,
      provider: 'github',
      login: viewer.login,
      display_name: viewer.displayName,
      avatar_url: viewer.avatarUrl,
      auth_mode: options.authMode ?? 'pat',
      scopes: viewer.scopes,
      is_active: true,
      created_at: ts,
      updated_at: ts,
    });
  });

  await secrets.set(`token:${accountId}`, trimmed, options.persistOnWeb ?? false);
  await refreshFromLocalDb();
  const acc = get(appState).activeAccount;
  if (acc) {
    await attachSyncEngine(acc);
    void triggerManualSync();
  }
}

export async function beginDeviceFlow(
  clientId: string,
  endpointBase?: string,
  persistOnWeb = false,
): Promise<void> {
  deviceFlowAborted = false;
  const proxyUrl = endpointBase?.trim() || undefined;
  const started = await startGitHubDeviceFlow({
    clientId: clientId.trim(),
    endpointBase: proxyUrl,
  });
  appState.update((s) => ({ ...s, deviceFlow: started }));

  let intervalSec = started.interval || 5;
  while (!deviceFlowAborted) {
    await new Promise((r) => setTimeout(r, intervalSec * 1000));
    if (deviceFlowAborted) break;
    const res = await pollGitHubDeviceToken({
      clientId: clientId.trim(),
      deviceCode: started.device_code,
      endpointBase: proxyUrl,
    });
    if (res.status === 'ok' && res.accessToken) {
      appState.update((s) => ({ ...s, deviceFlow: null }));
      await connectWithPat(res.accessToken, {
        authMode: proxyUrl ? 'web_oauth' : 'oauth_device',
        persistOnWeb,
      });
      return;
    }
    if (res.status === 'slow_down') {
      intervalSec += 5;
      continue;
    }
    if (res.status === 'expired' || res.status === 'denied' || res.status === 'error') {
      appState.update((s) => ({ ...s, deviceFlow: null, error: res.error ?? 'OAuth failed' }));
      return;
    }
  }
}

export function cancelDeviceFlow(): void {
  deviceFlowAborted = true;
  appState.update((s) => ({ ...s, deviceFlow: null }));
}

export async function logoutAccount(accountId: string, wipeCachedData: boolean): Promise<void> {
  if (!storage || !secrets) return;
  await secrets.remove(`token:${accountId}`);
  if (wipeCachedData) {
    await storage.clearAccount(accountId);
  }
  if (syncEngine && get(appState).activeAccount?.local_id === accountId) {
    syncEngine.stopScheduler();
    syncEngine = null;
  }
  await refreshFromLocalDb();
}

export async function triggerManualSync(): Promise<void> {
  if (!syncEngine) {
    appState.update((s) => ({ ...s, error: s.activeAccount?.provider === 'demo' ? 'Demo mode stores everything locally on-device.' : 'Connect a GitHub account to sync.' }));
    return;
  }
  await syncEngine.syncNow('manual');
  await refreshFromLocalDb();
}

export async function createLocalIssue(args: {
  repositoryLocalId: string;
  title: string;
  body: string;
  labelNames: string[];
  assigneeLogins: string[];
}): Promise<IssueRecord | null> {
  const active = get(appState).activeAccount;
  if (!repo || !active) return null;
  const { issue } = await repo.createIssue({
    accountId: active.local_id,
    provider: active.provider,
    repositoryLocalId: args.repositoryLocalId,
    title: args.title,
    body: args.body,
    labelNames: args.labelNames,
    assigneeLogins: args.assigneeLogins,
    authorLogin: active.login,
  });
  await refreshFromLocalDb();
  syncEngine?.scheduleImmediatePush();
  return issue;
}

export async function updateLocalIssue(
  issueLocalId: string,
  patch: Partial<Pick<IssueRecord, 'title' | 'body' | 'state' | 'label_names' | 'assignee_logins'>>,
): Promise<void> {
  const active = get(appState).activeAccount;
  if (!repo || !active) return;
  await repo.updateIssue({
    accountId: active.local_id,
    provider: active.provider,
    issueLocalId,
    patch,
  });
  await refreshFromLocalDb();
  syncEngine?.scheduleImmediatePush();
}

export async function addLocalComment(issueLocalId: string, body: string): Promise<void> {
  const active = get(appState).activeAccount;
  if (!repo || !active || !body.trim()) return;
  await repo.addComment({
    accountId: active.local_id,
    provider: active.provider,
    issueLocalId,
    authorLogin: active.login,
    body: body.trim(),
  });
  await refreshFromLocalDb();
  syncEngine?.scheduleImmediatePush();
}

export async function moveKanbanItem(itemLocalId: string, newStatus: string): Promise<void> {
  const active = get(appState).activeAccount;
  if (!repo || !active) return;
  await repo.updateProjectItemStatus({
    accountId: active.local_id,
    provider: active.provider,
    projectItemLocalId: itemLocalId,
    status: newStatus,
  });
  await refreshFromLocalDb();
  syncEngine?.scheduleImmediatePush();
}

export async function updateFieldValue(args: {
  projectItemLocalId: string;
  fieldLocalId: string;
  fieldName: string;
  valueText: string;
}): Promise<void> {
  const active = get(appState).activeAccount;
  if (!repo || !active) return;
  await repo.updateProjectFieldValue({
    accountId: active.local_id,
    provider: active.provider,
    ...args,
  });
  await refreshFromLocalDb();
  syncEngine?.scheduleImmediatePush();
}

export async function linkIssueSubtask(parentIssueLocalId: string, childIssueLocalId: string): Promise<void> {
  const active = get(appState).activeAccount;
  if (!repo || !active) return;
  await repo.linkSubtask({
    accountId: active.local_id,
    provider: active.provider,
    parentIssueLocalId,
    childIssueLocalId,
  });
  await refreshFromLocalDb();
  syncEngine?.scheduleImmediatePush();
}

export async function createSubtaskIssue(parentIssueLocalId: string, title: string): Promise<IssueRecord | null> {
  const state = get(appState);
  const active = state.activeAccount;
  const parent = state.issues.find((i) => i.local_id === parentIssueLocalId);
  if (!repo || !active || !parent || !title.trim()) return null;

  const { issue: child } = await repo.createIssue({
    accountId: active.local_id,
    provider: active.provider,
    repositoryLocalId: parent.repository_local_id,
    title: title.trim(),
    body: '',
    labelNames: ['subpart'],
    assigneeLogins: [],
    authorLogin: active.login,
  });
  await repo.linkSubtask({
    accountId: active.local_id,
    provider: active.provider,
    parentIssueLocalId: parent.local_id,
    childIssueLocalId: child.local_id,
  });
  await refreshFromLocalDb();
  syncEngine?.scheduleImmediatePush();
  return child;
}

export async function resolveConflict(
  conflictId: string,
  resolution: 'keep_local' | 'accept_remote' | 'manual_merge',
  manualValue?: unknown,
): Promise<void> {
  const active = get(appState).activeAccount;
  if (!repo || !active) return;
  await repo.resolveConflictRecord(active.local_id, conflictId, resolution, manualValue);
  await refreshFromLocalDb();
  if (resolution !== 'accept_remote') {
    syncEngine?.scheduleImmediatePush();
  }
}

export async function retryOutboxOp(opId: string): Promise<void> {
  if (!storage) return;
  const op = await storage.get('outbox_operations', opId);
  if (!op) return;
  await storage.put('outbox_operations', {
    ...op,
    state: 'PENDING',
    retry_count: 0,
    next_retry_at: null,
    last_error: null,
    updated_at: nowIso(),
  });
  await refreshFromLocalDb();
  syncEngine?.scheduleImmediatePush();
}

export async function discardOutboxOp(opId: string): Promise<void> {
  if (!storage) return;
  await storage.delete('outbox_operations', opId);
  await refreshFromLocalDb();
}

export async function toggleRepoSyncSelection(repoId: string): Promise<void> {
  if (!storage) return;
  const r = await storage.get('repositories', repoId);
  if (!r) return;
  await storage.put('repositories', {
    ...r,
    selected_for_sync: !r.selected_for_sync,
    local_updated_at: nowIso(),
  });
  await refreshFromLocalDb();
}

export async function enableAndSyncRepo(repoId: string): Promise<void> {
  if (!storage) return;
  const r = await storage.get('repositories', repoId);
  if (!r) return;
  await storage.put('repositories', {
    ...r,
    selected_for_sync: true,
    local_updated_at: nowIso(),
  });
  await refreshFromLocalDb();
  await triggerManualSync();
}

export async function setAllReposSyncSelection(selected: boolean): Promise<void> {
  const active = get(appState).activeAccount;
  if (!storage || !active) return;
  const repos = await storage.getAll('repositories', active.local_id);
  const ts = nowIso();
  await storage.bulkPut(
    'repositories',
    repos.map((r) => ({ ...r, selected_for_sync: selected, local_updated_at: ts })),
  );
  await refreshFromLocalDb();
}

export async function setSimulatedOffline(offline: boolean): Promise<void> {
  connectivity?.setState(offline ? 'offline' : 'online');
  appState.update((s) => ({ ...s, isOnline: !offline }));
}

export async function setSyncIntervalMinutes(minutes: number): Promise<void> {
  appState.update((s) => ({ ...s, syncIntervalMinutes: Math.max(1, minutes) }));
  const active = get(appState).activeAccount;
  if (active) await attachSyncEngine(active);
}

export function exportRedactedDiagnostics(): string {
  const s = get(appState);
  return JSON.stringify(
    redactValue({
      exportedAt: nowIso(),
      storageKind: s.storageKind,
      isTauri: s.isTauri,
      webStoragePersisted: s.webStoragePersisted,
      syncStatus: s.syncStatus,
      accountCount: s.accounts.length,
      repoCount: s.repositories.length,
      issueCount: s.issues.length,
      pendingOutboxCount: s.outbox.filter((o) => o.state !== 'SYNCED').length,
      openConflictCount: s.conflicts.filter((c) => c.status === 'open').length,
      recentLogs: s.logs.slice(0, 30),
    }),
    null,
    2,
  );
}
