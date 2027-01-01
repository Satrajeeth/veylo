import type { StorageAdapter } from '../../storage/interface';
import { createId, nowIso } from '../utils/uuid';

/**
 * Seeds a self-contained local offline workspace (no GitHub token required)
 * so users can evaluate Kanban, offline creation, queue inspection, and
 * 3-way conflict resolution immediately.
 */
export async function seedDemoWorkspace(storage: StorageAdapter): Promise<string> {
  const existing = await storage.query('accounts', (a) => a.provider === 'demo');
  if (existing.length > 0) return existing[0].local_id;

  const ts = nowIso();
  const accountId = createId();
  const repoId = createId();
  const projectId = createId();
  const statusFieldId = createId();
  const priorityFieldId = createId();

  await storage.transaction(async (tx) => {
    await tx.put('accounts', {
      local_id: accountId,
      provider: 'demo',
      login: 'demo-dev',
      display_name: 'Demo Workspace (Offline)',
      avatar_url: null,
      auth_mode: 'demo',
      scopes: ['local-sandbox'],
      is_active: true,
      created_at: ts,
      updated_at: ts,
    });

    await tx.put('repositories', {
      local_id: repoId,
      remote_id: 'demo-repo-1',
      account_id: accountId,
      remote_updated_at: ts,
      local_updated_at: ts,
      sync_state: 'synced',
      owner: 'demo-dev',
      name: 'veylo',
      full_name: 'demo-dev/veylo',
      description: 'Offline-first developer task workspace (local demo sandbox)',
      is_private: false,
      default_branch: 'main',
      selected_for_sync: true,
      open_issues_count: 4,
      etag: null,
    });

    await tx.put('projects', {
      local_id: projectId,
      remote_id: 'demo-proj-1',
      account_id: accountId,
      remote_updated_at: ts,
      local_updated_at: ts,
      sync_state: 'synced',
      owner: 'demo-dev',
      number: 1,
      title: 'Veylo v0.1 Launch',
      short_description: 'Lightweight Tauri 2 + Svelte + SQLite / IndexedDB buildout',
      url: null,
      is_closed: false,
      selected_for_sync: true,
    });

    await tx.put('project_fields', {
      local_id: statusFieldId,
      remote_id: 'demo-field-status',
      account_id: accountId,
      remote_updated_at: ts,
      local_updated_at: ts,
      sync_state: 'synced',
      project_local_id: projectId,
      name: 'Status',
      data_type: 'SINGLE_SELECT',
      options: [
        { id: 'opt-todo', name: 'Todo', color: 'GRAY' },
        { id: 'opt-progress', name: 'In Progress', color: 'BLUE' },
        { id: 'opt-review', name: 'Review', color: 'YELLOW' },
        { id: 'opt-done', name: 'Done', color: 'GREEN' },
      ],
    });

    await tx.put('project_fields', {
      local_id: priorityFieldId,
      remote_id: 'demo-field-priority',
      account_id: accountId,
      remote_updated_at: ts,
      local_updated_at: ts,
      sync_state: 'synced',
      project_local_id: projectId,
      name: 'Priority',
      data_type: 'SINGLE_SELECT',
      options: [
        { id: 'p-p0', name: 'P0', color: 'RED' },
        { id: 'p-p1', name: 'P1', color: 'ORANGE' },
        { id: 'p-p2', name: 'P2', color: 'BLUE' },
      ],
    });

    const sampleIssues = [
      {
        num: 101,
        title: 'Build transactional outbox queue with dependency ordering',
        body: 'Ensure offline issue creation runs before dependent comments and status edits.',
        state: 'open' as const,
        status: 'In Progress',
        priority: 'P0',
        labels: ['priority:p0', 'area:sync'],
        assignees: ['demo-dev'],
        isPr: false,
      },
      {
        num: 102,
        title: 'Validate Tauri 2 SQLite & Keystore on Android',
        body: 'Confirm local rows and secure tokens survive app restarts on Android.',
        state: 'open' as const,
        status: 'Todo',
        priority: 'P0',
        labels: ['priority:p0', 'area:platform'],
        assignees: ['demo-dev'],
        isPr: false,
      },
      {
        num: 103,
        title: 'Add 3-way conflict resolution modal',
        body: 'Show Base, Local, and Remote side-by-side without silently overwriting edits.',
        state: 'open' as const,
        status: 'Review',
        priority: 'P1',
        labels: ['priority:p1', 'area:ui'],
        assignees: ['demo-dev'],
        isPr: false,
      },
      {
        num: 104,
        title: 'Configure Cloudflare Pages PWA build',
        body: 'Service worker caches app shell; IndexedDB handles offline tasks.',
        state: 'closed' as const,
        status: 'Done',
        priority: 'P1',
        labels: ['area:platform'],
        assignees: [],
        isPr: false,
      },
      {
        num: 105,
        title: 'feat: SQLite & Dexie adapter parity test suite',
        body: 'Pull request ensuring both storage engines pass identical transaction tests.',
        state: 'open' as const,
        status: 'Review',
        priority: 'P1',
        labels: ['area:storage'],
        assignees: ['demo-dev'],
        isPr: true,
      },
    ];

    const issueIds: string[] = [];
    for (let i = 0; i < sampleIssues.length; i += 1) {
      const s = sampleIssues[i];
      const issueId = createId();
      issueIds.push(issueId);
      await tx.put('issues', {
        local_id: issueId,
        remote_id: `demo-issue-${s.num}`,
        account_id: accountId,
        remote_updated_at: ts,
        local_updated_at: ts,
        sync_state: 'synced',
        repository_local_id: repoId,
        number: s.num,
        title: s.title,
        body: s.body,
        state: s.state,
        is_pull_request: s.isPr,
        author_login: 'demo-dev',
        label_names: s.labels,
        assignee_logins: s.assignees,
        url: null,
        created_at: ts,
      });

      await tx.put('project_items', {
        local_id: createId(),
        remote_id: `demo-item-${s.num}`,
        account_id: accountId,
        remote_updated_at: ts,
        local_updated_at: ts,
        sync_state: 'synced',
        project_local_id: projectId,
        content_type: s.isPr ? 'PULL_REQUEST' : 'ISSUE',
        issue_local_id: issueId,
        title: s.title,
        body: s.body,
        status: s.status,
        priority: s.priority,
        position: i,
      });
    }

    // Seed one sample comment & subtask relationship
    await tx.put('comments', {
      local_id: createId(),
      remote_id: 'demo-comment-1',
      account_id: accountId,
      remote_updated_at: ts,
      local_updated_at: ts,
      sync_state: 'synced',
      issue_local_id: issueIds[0],
      author_login: 'demo-dev',
      body: 'Coalescing preserves the earliest `base_remote_value` so three-way diffing stays accurate after multiple offline edits.',
      created_at: ts,
      url: null,
    });

    await tx.put('issue_relationships', {
      local_id: createId(),
      remote_id: null,
      account_id: accountId,
      remote_updated_at: null,
      local_updated_at: ts,
      sync_state: 'synced',
      parent_issue_local_id: issueIds[0],
      child_issue_local_id: issueIds[1],
      relation_type: 'subtask',
    });

    await tx.put('issue_relationships', {
      local_id: createId(),
      remote_id: null,
      account_id: accountId,
      remote_updated_at: null,
      local_updated_at: ts,
      sync_state: 'synced',
      parent_issue_local_id: issueIds[0],
      child_issue_local_id: issueIds[2],
      relation_type: 'subtask',
    });

    // Second demo repo to showcase Repo -> Epic -> Subparts navigation out of the box
    const docsRepoId = createId();
    await tx.put('repositories', {
      local_id: docsRepoId,
      remote_id: 'demo-repo-2',
      account_id: accountId,
      remote_updated_at: ts,
      local_updated_at: ts,
      sync_state: 'synced',
      owner: 'demo-dev',
      name: 'veylo-docs',
      full_name: 'demo-dev/veylo-docs',
      description: 'Documentation & architecture guides',
      is_private: false,
      default_branch: 'main',
      selected_for_sync: true,
      open_issues_count: 2,
      etag: null,
    });

    const docsEpicId = createId();
    const docsChildId = createId();
    await tx.put('issues', {
      local_id: docsEpicId,
      remote_id: 'demo-issue-201',
      account_id: accountId,
      remote_updated_at: ts,
      local_updated_at: ts,
      sync_state: 'synced',
      repository_local_id: docsRepoId,
      number: 1,
      title: 'Epic: Getting started documentation',
      body: 'Write install, offline workflow, and GitHub auth guides.',
      state: 'open',
      is_pull_request: false,
      author_login: 'demo-dev',
      label_names: ['epic', 'docs'],
      assignee_logins: ['demo-dev'],
      url: null,
      created_at: ts,
    });
    await tx.put('issues', {
      local_id: docsChildId,
      remote_id: 'demo-issue-202',
      account_id: accountId,
      remote_updated_at: ts,
      local_updated_at: ts,
      sync_state: 'synced',
      repository_local_id: docsRepoId,
      number: 2,
      title: 'Add macOS & Android sideload instructions',
      body: 'Document installing the release artifacts from GitHub Actions.',
      state: 'open',
      is_pull_request: false,
      author_login: 'demo-dev',
      label_names: ['subpart', 'docs'],
      assignee_logins: ['demo-dev'],
      url: null,
      created_at: ts,
    });
    await tx.put('issue_relationships', {
      local_id: createId(),
      remote_id: null,
      account_id: accountId,
      remote_updated_at: null,
      local_updated_at: ts,
      sync_state: 'synced',
      parent_issue_local_id: docsEpicId,
      child_issue_local_id: docsChildId,
      relation_type: 'subtask',
    });

    await tx.put('sync_logs', {
      local_id: createId(),
      account_id: accountId,
      level: 'info',
      category: 'system',
      message: 'Local demo sandbox initialized. All edits stay on-device.',
      details: null,
      created_at: ts,
    });
  });

  return accountId;
}
