import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { DexieStorageAdapter } from '../../src/storage/indexeddb';
import { ConnectivityMonitor } from '../../src/core/connectivity/monitor';
import { SyncEngine } from '../../src/core/sync/engine';
import type {
  RemoteComment,
  RemoteIssue,
  RemoteProject,
  TaskProvider,
} from '../../src/core/providers/contracts/provider';
import { createId, nowIso } from '../../src/core/utils/uuid';

class MockGitHubServer implements TaskProvider {
  readonly id = 'github' as const;
  readonly displayName = 'Mock GitHub';
  nextIssueNum = 2;
  issues: RemoteIssue[] = [
    {
      remoteId: 'I_1',
      number: 1,
      title: 'Original title',
      body: 'Original body',
      state: 'open',
      isPullRequest: false,
      authorLogin: 'sat',
      labels: ['p0'],
      assignees: ['sat'],
      url: 'https://github.com/sat/veylo/issues/1',
      createdAt: '2026-12-27T01:00:00Z',
      updatedAt: '2026-12-27T01:00:00Z',
    },
  ];
  comments: { issueNumber: number; comment: RemoteComment }[] = [];
  projects: RemoteProject[] = [
    {
      remoteId: 'PVT_1',
      owner: 'sat',
      number: 1,
      title: 'veylo',
      shortDescription: null,
      url: null,
      isClosed: false,
      updatedAt: '2026-12-27T01:00:00Z',
      fields: [
        {
          remoteId: 'F_STATUS',
          name: 'Status',
          dataType: 'SINGLE_SELECT',
          options: [
            { id: 'O_TODO', name: 'Todo' },
            { id: 'O_PROG', name: 'In Progress' },
            { id: 'O_DONE', name: 'Done' },
          ],
        },
      ],
      items: [
        {
          remoteId: 'ITEM_1',
          contentType: 'ISSUE',
          issueRemoteId: 'I_1',
          title: 'Original title',
          body: 'Original body',
          status: 'Todo',
          priority: 'P0',
          updatedAt: '2026-12-27T01:00:00Z',
        },
      ],
    },
  ];
  statusUpdateCalls = 0;
  listProjectsCalls = 0;

  async getViewer() {
    return { remoteId: 'U_1', login: 'sat', displayName: 'Sat', avatarUrl: null, scopes: ['repo', 'project'] };
  }
  async listRepositories() {
    return [
      {
        remoteId: 'R_1',
        owner: 'sat',
        name: 'veylo',
        fullName: 'sat/veylo',
        description: null,
        isPrivate: false,
        defaultBranch: 'main',
        openIssuesCount: this.issues.length,
        updatedAt: nowIso(),
      },
    ];
  }
  async listProjectHeaders() {
    return this.projects.map((p) => ({
      remoteId: p.remoteId,
      number: p.number,
      updatedAt: p.updatedAt,
    }));
  }
  async listProjects() {
    this.listProjectsCalls += 1;
    return structuredClone(this.projects);
  }
  async pullRepositoryIssues() {
    return { notModified: false, etag: '"v1"', issues: structuredClone(this.issues) };
  }
  async listIssueComments({ issueNumber }: { issueNumber: number }) {
    return this.comments.filter((c) => c.issueNumber === issueNumber).map((c) => c.comment);
  }
  async getIssue({ issueNumber }: { issueNumber: number }) {
    return this.issues.find((i) => i.number === issueNumber) ?? null;
  }
  async findRecentIssueByTitle({ title }: { title: string }) {
    return this.issues.find((i) => i.title.toLowerCase() === title.toLowerCase()) ?? null;
  }
  async createIssue(args: { title: string; body: string; labels?: string[]; assignees?: string[] }) {
    const num = this.nextIssueNum++;
    const ts = nowIso();
    const issue: RemoteIssue = {
      remoteId: `I_${num}`,
      number: num,
      title: args.title,
      body: args.body,
      state: 'open',
      isPullRequest: false,
      authorLogin: 'sat',
      labels: args.labels ?? [],
      assignees: args.assignees ?? [],
      url: `https://github.com/sat/veylo/issues/${num}`,
      createdAt: ts,
      updatedAt: ts,
    };
    this.issues.push(issue);
    return issue;
  }
  async updateIssue(args: {
    issueNumber: number;
    patch: { title?: string; body?: string; state?: 'open' | 'closed'; labels?: string[]; assignees?: string[] };
  }) {
    const idx = this.issues.findIndex((i) => i.number === args.issueNumber);
    const cur = this.issues[idx];
    const updated: RemoteIssue = {
      ...cur,
      ...(args.patch.title !== undefined ? { title: args.patch.title } : {}),
      ...(args.patch.body !== undefined ? { body: args.patch.body } : {}),
      ...(args.patch.state !== undefined ? { state: args.patch.state } : {}),
      ...(args.patch.labels !== undefined ? { labels: args.patch.labels } : {}),
      ...(args.patch.assignees !== undefined ? { assignees: args.patch.assignees } : {}),
      updatedAt: nowIso(),
    };
    this.issues[idx] = updated;
    return updated;
  }
  async addComment(args: { issueNumber: number; body: string }) {
    const ts = nowIso();
    const comment: RemoteComment = {
      remoteId: `C_${this.comments.length + 1}`,
      authorLogin: 'sat',
      body: args.body,
      url: null,
      createdAt: ts,
      updatedAt: ts,
    };
    this.comments.push({ issueNumber: args.issueNumber, comment });
    return comment;
  }
  async updateProjectItemSingleSelect(args: { optionId: string; itemRemoteId: string }) {
    this.statusUpdateCalls += 1;
    const opt = this.projects[0].fields[0].options.find((o) => o.id === args.optionId);
    const item = this.projects[0].items.find((i) => i.remoteId === args.itemRemoteId)!;
    item.status = opt?.name ?? item.status;
    item.updatedAt = nowIso();
    return { updatedAt: item.updatedAt };
  }
  getRateLimit() {
    return { remaining: 4999, limit: 5000, resetAt: null, retryAfterMs: null };
  }
}

describe('Core Prototype Gate: offline -> edit -> restart -> reconnect -> converge', () => {
  it('converges created issue, dependent comment, auto-merged edit, and flags real conflict without silent overwrite', async () => {
    const dbName = `veylo_gate_${createId()}`;
    const storage1 = new DexieStorageAdapter(dbName);
    await storage1.init();

    const accountId = createId();
    const ts = nowIso();
    await storage1.put('accounts', {
      local_id: accountId,
      provider: 'github',
      login: 'sat',
      display_name: 'Sat',
      avatar_url: null,
      auth_mode: 'pat',
      scopes: ['repo', 'project'],
      is_active: true,
      created_at: ts,
      updated_at: ts,
    });

    const remote = new MockGitHubServer();
    const seenPhases: string[] = [];
    const conn1 = new ConnectivityMonitor({ initialState: 'online' });
    const engine1 = new SyncEngine({
      storage: storage1,
      provider: remote,
      accountId,
      connectivity: conn1,
      onStatusChange: (snap) => {
        if (snap.progress) seenPhases.push(snap.progress.phase);
      },
    });
    await engine1.initialize();

    // 1. Initial pull
    await engine1.syncNow('launch');
    expect(seenPhases).toContain('repos');
    expect(seenPhases).toContain('issues');
    expect(seenPhases).toContain('projects');
    expect(remote.listProjectsCalls).toBe(1);

    // 1b. Second pull with unchanged project headers skips heavy listProjects() call!
    await engine1.syncNow('manual');
    expect(remote.listProjectsCalls).toBe(1);
    const repos = await storage1.getAll('repositories', accountId);
    const existingIssue = (await storage1.getAll('issues', accountId))[0];
    const projItem = (await storage1.getAll('project_items', accountId))[0];
    expect(repos).toHaveLength(1);
    expect(existingIssue.number).toBe(1);
    expect(projItem.status).toBe('Todo');

    // 2. Go offline & measure local write latency (< 50ms target!)
    conn1.setState('offline');
    const t0 = performance.now();
    const { issue: createdLocal, operation: createOp } = await engine1.repo.createIssue({
      accountId,
      provider: 'github',
      repositoryLocalId: repos[0].local_id,
      title: 'Created while offline',
      body: 'Zero network needed',
    });
    const localWriteMs = performance.now() - t0;
    expect(localWriteMs).toBeLessThan(200);

    // Add dependent comment on the offline-created issue
    await engine1.repo.addComment({
      accountId,
      provider: 'github',
      issueLocalId: createdLocal.local_id,
      authorLogin: 'sat',
      body: 'Comment waiting on issue creation',
    });

    // Edit title on issue #1 while teammate edits body on GitHub (should auto-merge!)
    await engine1.repo.updateIssue({
      accountId,
      provider: 'github',
      issueLocalId: existingIssue.local_id,
      patch: { title: 'My offline title' },
    });
    remote.issues[0].body = 'Teammate remote body edit';

    // Move project item status offline (Todo -> In Progress), while teammate moves it to Done on GitHub (CONFLICT!)
    await engine1.repo.updateProjectItemStatus({
      accountId,
      provider: 'github',
      projectItemLocalId: projItem.local_id,
      status: 'In Progress',
    });
    remote.projects[0].items[0].status = 'Done';

    // Simulate app crash mid-flight on createOp!
    await engine1.queue.markInFlight(createOp.operation_id);
    await storage1.close();

    // 3. Restart app (fresh Dexie handle + fresh SyncEngine over persisted DB)
    const storage2 = new DexieStorageAdapter(dbName);
    await storage2.init();
    const conn2 = new ConnectivityMonitor({ initialState: 'online' });
    const engine2 = new SyncEngine({ storage: storage2, provider: remote, accountId, connectivity: conn2 });
    await engine2.initialize();

    // Stuck IN_FLIGHT op must be recovered to PENDING
    expect((await storage2.get('outbox_operations', createOp.operation_id))?.state).toBe('PENDING');

    // 4. Reconnect & sync!
    await engine2.syncNow('reconnect');

    // Verify created issue synced ONCE (zero duplicates) & remote_id rewritten
    const syncedCreated = await storage2.get('issues', createdLocal.local_id);
    expect(syncedCreated?.number).toBe(2);
    expect(syncedCreated?.sync_state).toBe('synced');
    expect(remote.issues.filter((i) => i.title === 'Created while offline')).toHaveLength(1);

    // Verify dependent comment ran AFTER issue creation
    expect(remote.comments).toHaveLength(1);
    expect(remote.comments[0].issueNumber).toBe(2);
    expect(remote.comments[0].comment.body).toBe('Comment waiting on issue creation');

    // Verify auto-merge kept BOTH local title AND remote body
    expect(remote.issues[0].title).toBe('My offline title');
    expect(remote.issues[0].body).toBe('Teammate remote body edit');

    // Verify status conflict was flagged (NOT silently overwritten!)
    expect(remote.projects[0].items[0].status).toBe('Done');
    const conflicts = await storage2.query('sync_conflicts', (c) => c.status === 'open', accountId);
    expect(conflicts).toHaveLength(1);
    expect(conflicts[0].field_name).toBe('status');
    expect(conflicts[0].base_value).toBe('Todo');
    expect(conflicts[0].local_value).toBe('In Progress');
    expect(conflicts[0].remote_value).toBe('Done');

    // 5. User chooses Keep Mine -> pushes cleanly on next sync!
    await engine2.repo.resolveConflictRecord(accountId, conflicts[0].local_id, 'keep_local');
    await engine2.syncNow('manual');
    expect(remote.projects[0].items[0].status).toBe('In Progress');
    expect(await storage2.query('sync_conflicts', (c) => c.status === 'open', accountId)).toHaveLength(0);

    await storage2.close();
  });
});
