<script lang="ts">
  import { onMount } from 'svelte';
  import ConflictModal from './components/ConflictModal.svelte';
  import Icon, { type IconName } from './components/Icon.svelte';
  import IssueDrawer from './components/IssueDrawer.svelte';
  import IssueTreeNode from './components/IssueTreeNode.svelte';
  import NewIssueModal from './components/NewIssueModal.svelte';
  import {
    addLocalComment,
    appState,
    beginDeviceFlow,
    bootstrapApp,
    cancelDeviceFlow,
    connectWithPat,
    createLocalIssue,
    createSubtaskIssue,
    discardOutboxOp,
    enableAndSyncRepo,
    exportRedactedDiagnostics,
    linkIssueSubtask,
    logoutAccount,
    moveKanbanItem,
    resolveConflict,
    retryOutboxOp,
    selectIssue,
    setActiveProject,
    setAllReposSyncSelection,
    setPage,
    setSimulatedOffline,
    setSyncIntervalMinutes,
    switchAccount,
    toggleRepoSyncSelection,
    toggleTheme,
    triggerManualSync,
    updateFieldValue,
    updateLocalIssue,
    type NavPage,
  } from './stores/app';
  import type { SyncConflictRecord } from './storage/types';

  const TREE_STATE_KEY = 'veylo.tree.collapsed.v1';

  let searchQuery = $state('');
  let stateFilter = $state<'all' | 'open' | 'closed' | 'pending'>('all');
  let repoFilter = $state<string>('all');
  let issuesViewMode = $state<'tree' | 'flat'>('tree');
  let collapsedRepos = $state<Record<string, boolean>>({});
  let collapsedEpics = $state<Record<string, boolean>>({});
  let newIssueRepoId = $state<string>('');
  let showNewIssue = $state(false);
  let activeConflict = $state<SyncConflictRecord | null>(null);
  let draggedItemId = $state<string | null>(null);
  let patInput = $state('');
  let rememberOnWeb = $state(false);
  let oauthClientId = $state(import.meta.env.VITE_GITHUB_CLIENT_ID ?? '');
  let oauthProxyUrl = $state(import.meta.env.VITE_OAUTH_PROXY_URL ?? '');
  let codeCopied = $state(false);
  let authBusy = $state(false);
  let authMsg = $state('');
  let diagText = $state('');
  let isWideDesktop = $state(typeof window !== 'undefined' ? window.innerWidth >= 1120 : true);

  const primaryNav: { id: NavPage; label: string; short: string; icon: IconName }[] = [
    { id: 'dashboard', label: 'Dashboard', short: 'Home', icon: 'dashboard' },
    { id: 'issues', label: 'Issues', short: 'Issues', icon: 'issues' },
    { id: 'projects', label: 'Projects', short: 'Proj', icon: 'project' },
    { id: 'kanban', label: 'Kanban', short: 'Board', icon: 'kanban' },
    { id: 'prs', label: 'Pull Requests', short: 'PRs', icon: 'pr' },
    { id: 'sync', label: 'Sync Queue', short: 'Sync', icon: 'sync' },
  ];

  const utilityNav: { id: NavPage; label: string; icon: IconName }[] = [
    { id: 'auth', label: 'Accounts', icon: 'accounts' },
    { id: 'settings', label: 'Settings', icon: 'settings' },
  ];

  function loadTreeState() {
    try {
      const raw = localStorage.getItem(TREE_STATE_KEY);
      if (!raw) return;
      const parsed = JSON.parse(raw) as { repos?: Record<string, boolean>; epics?: Record<string, boolean> };
      if (parsed.repos) collapsedRepos = parsed.repos;
      if (parsed.epics) collapsedEpics = parsed.epics;
    } catch {
      // ignore storage errors
    }
  }

  function persistTreeState() {
    try {
      localStorage.setItem(
        TREE_STATE_KEY,
        JSON.stringify({ repos: collapsedRepos, epics: collapsedEpics }),
      );
    } catch {
      // ignore storage errors
    }
  }

  onMount(() => {
    loadTreeState();
    void bootstrapApp();
    const onResize = () => {
      isWideDesktop = window.innerWidth >= 1120;
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'n') openNewIssueForRepo();
      if (e.key === 'r') void triggerManualSync();
      if (e.key === 'Escape') {
        showNewIssue = false;
        activeConflict = null;
        selectIssue(null);
      }
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('keydown', onKey);
    };
  });

  let repoById = $derived(new Map($appState.repositories.map((r) => [r.local_id, r])));
  let issuesById = $derived(new Map($appState.issues.map((i) => [i.local_id, i])));
  let childrenByParent = $derived.by(() => {
    const map = new Map<string, typeof $appState.relationships>();
    for (const rel of $appState.relationships) {
      const list = map.get(rel.parent_issue_local_id) ?? [];
      list.push(rel);
      map.set(rel.parent_issue_local_id, list);
    }
    return map;
  });

  let openIssueCount = $derived(
    $appState.issues.filter((i) => !i.is_pull_request && i.state === 'open').length,
  );

  let repoOpenCounts = $derived.by(() => {
    const counts = new Map<string, number>();
    for (const issue of $appState.issues) {
      if (issue.is_pull_request || issue.state !== 'open') continue;
      counts.set(issue.repository_local_id, (counts.get(issue.repository_local_id) ?? 0) + 1);
    }
    return counts;
  });

  let filteredIssues = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    return $appState.issues
      .filter((i) => !i.is_pull_request)
      .filter((i) => repoFilter === 'all' || i.repository_local_id === repoFilter)
      .filter((i) => {
        if (stateFilter === 'open') return i.state === 'open';
        if (stateFilter === 'closed') return i.state === 'closed';
        if (stateFilter === 'pending') return i.sync_state !== 'synced';
        return true;
      })
      .filter((i) => {
        if (!q) return true;
        return (
          i.title.toLowerCase().includes(q) ||
          i.body.toLowerCase().includes(q) ||
          i.label_names.some((l) => l.toLowerCase().includes(q)) ||
          (i.number ? `#${i.number}`.includes(q) : false)
        );
      });
  });

  let repoGroups = $derived.by(() => {
    const visibleIds = new Set(filteredIssues.map((i) => i.local_id));
    const hasParentInVisible = new Set<string>();
    for (const rel of $appState.relationships) {
      if (visibleIds.has(rel.parent_issue_local_id) && visibleIds.has(rel.child_issue_local_id)) {
        hasParentInVisible.add(rel.child_issue_local_id);
      }
    }

    const groups: {
      repo: (typeof $appState.repositories)[number];
      allIssues: typeof filteredIssues;
      roots: typeof filteredIssues;
      openCount: number;
      pendingCount: number;
    }[] = [];

    for (const repo of $appState.repositories) {
      if (repoFilter !== 'all' && repo.local_id !== repoFilter) continue;
      const inRepo = filteredIssues.filter((i) => i.repository_local_id === repo.local_id);
      if (inRepo.length === 0 && repoFilter === 'all') continue;
      const roots = inRepo.filter((i) => !hasParentInVisible.has(i.local_id));
      roots.sort((a, b) => {
        const aKids = (childrenByParent.get(a.local_id) ?? []).length;
        const bKids = (childrenByParent.get(b.local_id) ?? []).length;
        if (aKids !== bKids) return bKids - aKids;
        return (b.number ?? 999999) - (a.number ?? 999999);
      });
      groups.push({
        repo,
        allIssues: inRepo,
        roots,
        openCount: inRepo.filter((i) => i.state === 'open').length,
        pendingCount: inRepo.filter((i) => i.sync_state !== 'synced').length,
      });
    }
    return groups;
  });

  let pullRequests = $derived($appState.issues.filter((i) => i.is_pull_request));
  let openConflicts = $derived($appState.conflicts.filter((c) => c.status === 'open'));
  let syncProgress = $derived($appState.syncStatus.progress);
  let syncProgressPct = $derived(
    syncProgress && syncProgress.total > 0
      ? Math.min(100, Math.round((syncProgress.current / syncProgress.total) * 100))
      : null,
  );
  let pendingOps = $derived($appState.outbox.filter((o) => o.state !== 'SYNCED'));
  let selectedIssue = $derived($appState.issues.find((i) => i.local_id === $appState.selectedIssueId) ?? null);
  let activeProject = $derived(
    $appState.projects.find((p) => p.local_id === $appState.activeProjectId) ?? $appState.projects[0] ?? null,
  );
  let activeProjectItems = $derived(
    activeProject
      ? $appState.projectItems
          .filter((it) => it.project_local_id === activeProject.local_id)
          .filter((it) => {
            if (repoFilter === 'all') return true;
            const linked = it.issue_local_id ? issuesById.get(it.issue_local_id) : null;
            return linked?.repository_local_id === repoFilter;
          })
      : [],
  );
  let activePriorityField = $derived(
    activeProject
      ? $appState.projectFields.find(
          (f) => f.project_local_id === activeProject.local_id && f.name.toLowerCase() === 'priority',
        )
      : undefined,
  );
  let kanbanColumns = $derived.by(() => {
    if (!activeProject) return ['Todo', 'In Progress', 'Review', 'Done'];
    const statusField = $appState.projectFields.find(
      (f) => f.project_local_id === activeProject.local_id && f.name.toLowerCase() === 'status',
    );
    const fromField = statusField?.options.map((o) => o.name) ?? [];
    return fromField.length > 0 ? fromField : ['Todo', 'In Progress', 'Review', 'Done'];
  });
  let kanbanBoard = $derived(
    kanbanColumns.map((column) => ({
      column,
      cards: activeProjectItems.filter(
        (it) => (it.status ?? kanbanColumns[0]).toLowerCase() === column.toLowerCase(),
      ),
    })),
  );

  function openNewIssueForRepo(repoId = '') {
    newIssueRepoId = repoId || (repoFilter !== 'all' ? repoFilter : '');
    showNewIssue = true;
  }

  function toggleRepoCollapse(repoId: string) {
    collapsedRepos = { ...collapsedRepos, [repoId]: !collapsedRepos[repoId] };
    persistTreeState();
  }

  function toggleEpicCollapse(issueId: string) {
    collapsedEpics = { ...collapsedEpics, [issueId]: !collapsedEpics[issueId] };
    persistTreeState();
  }

  function setAllExpanded(expand: boolean) {
    if (expand) {
      collapsedRepos = {};
      collapsedEpics = {};
    } else {
      const nextRepos: Record<string, boolean> = {};
      for (const r of $appState.repositories) nextRepos[r.local_id] = true;
      collapsedRepos = nextRepos;
    }
    persistTreeState();
  }

  function jumpToRepo(repoId: string) {
    repoFilter = repoId;
    issuesViewMode = 'tree';
    setPage('issues');
  }

  function getLinkedIssue(issueId: string | null) {
    return issueId ? (issuesById.get(issueId) ?? null) : null;
  }

  function getRepoShortName(repoId: string) {
    return repoById.get(repoId)?.name ?? 'repo';
  }

  async function submitPat(e: Event) {
    e.preventDefault();
    if (!patInput.trim()) return;
    authBusy = true;
    authMsg = '';
    try {
      await connectWithPat(patInput.trim(), { authMode: 'pat', persistOnWeb: rememberOnWeb });
      patInput = '';
      authMsg = 'Connected! Pulling repositories and projects...';
      setPage('dashboard');
    } catch (err) {
      authMsg = err instanceof Error ? err.message : String(err);
    } finally {
      authBusy = false;
    }
  }

  async function submitDeviceFlow(e: Event) {
    e.preventDefault();
    if (!oauthClientId.trim()) return;
    authBusy = true;
    authMsg = '';
    try {
      await beginDeviceFlow(oauthClientId.trim(), oauthProxyUrl.trim() || undefined, rememberOnWeb);
    } catch (err) {
      authMsg = err instanceof Error ? err.message : String(err);
    } finally {
      authBusy = false;
    }
  }

  async function copyDeviceCode(code: string) {
    try {
      await navigator.clipboard.writeText(code);
      codeCopied = true;
      setTimeout(() => (codeCopied = false), 2000);
    } catch {
      codeCopied = false;
    }
  }

  function handleDrop(column: string) {
    if (draggedItemId) {
      void moveKanbanItem(draggedItemId, column);
      draggedItemId = null;
    }
  }
</script>

<div class="flex h-full flex-col md:flex-row">
  <!-- Desktop Sidebar -->
  <aside
    class="hidden w-[236px] shrink-0 flex-col justify-between border-r px-3 py-3.5 md:flex"
    style="background: var(--surface); border-color: var(--border);"
  >
    <div class="scroll-thin flex min-h-0 flex-1 flex-col overflow-y-auto">
      <div class="flex items-center justify-between px-2 pb-1">
        <div class="flex items-center gap-2.5">
          <img src="/logo.png" alt="Veylo logo" class="h-7 w-7 rounded-lg" />
          <div>
            <div class="text-[15px] font-bold leading-none tracking-tight">Veylo</div>
            <div class="muted mt-0.5 text-[10.5px] font-medium">local-first</div>
          </div>
        </div>
        <button
          class="icon-btn"
          onclick={toggleTheme}
          title="Toggle theme"
          aria-label="Toggle theme"
        >
          <Icon name={$appState.theme === 'dark' ? 'sun' : 'moon'} size={15} />
        </button>
      </div>

      <nav class="mt-4 space-y-0.5" aria-label="Primary navigation">
        {#each primaryNav as item (item.id)}
          <button
            class="nav-item {$appState.page === item.id ? 'nav-item-active' : ''}"
            onclick={() => setPage(item.id)}
          >
            <span class="flex items-center gap-2.5">
              <Icon name={item.icon} size={15} />
              <span>{item.label}</span>
            </span>
            {#if item.id === 'issues' && openIssueCount > 0}
              <span class="muted tabular text-[11px] font-medium">{openIssueCount}</span>
            {:else if item.id === 'sync' && (pendingOps.length > 0 || openConflicts.length > 0)}
              <span
                class="badge"
                style={openConflicts.length > 0
                  ? 'background: var(--danger-soft); color: var(--danger);'
                  : 'background: var(--warn-soft); color: var(--warn);'}
              >
                {openConflicts.length > 0 ? `${openConflicts.length}!` : pendingOps.length}
              </span>
            {/if}
          </button>
        {/each}
      </nav>

      {#if $appState.repositories.length > 0}
        <div class="mt-5">
          <div class="muted px-2 pb-1 text-[10.5px] font-semibold uppercase tracking-wider">
            Repositories
          </div>
          <div class="space-y-0.5">
            {#each $appState.repositories as r (r.local_id)}
              <button
                class="nav-item {$appState.page === 'issues' && repoFilter === r.local_id ? 'nav-item-active' : ''}"
                onclick={() => jumpToRepo(r.local_id)}
                title={r.full_name}
              >
                <span class="flex min-w-0 items-center gap-2">
                  <Icon name="repo" size={13} />
                  <span class="truncate">{r.name}</span>
                </span>
                {#if r.selected_for_sync}
                  <span class="muted tabular text-[11px]">{repoOpenCounts.get(r.local_id) ?? 0}</span>
                {:else}
                  <span class="muted text-[10px]" title="Not synced yet — click to enable">off</span>
                {/if}
              </button>
            {/each}
          </div>
        </div>
      {/if}

      <div class="mt-5 border-t pt-3" style="border-color: var(--border);">
        <div class="space-y-0.5">
          {#each utilityNav as item (item.id)}
            <button
              class="nav-item {$appState.page === item.id ? 'nav-item-active' : ''}"
              onclick={() => setPage(item.id)}
            >
              <span class="flex items-center gap-2.5">
                <Icon name={item.icon} size={15} />
                <span>{item.label}</span>
              </span>
            </button>
          {/each}
        </div>
      </div>
    </div>

    <div class="mt-3 space-y-2 border-t pt-3" style="border-color: var(--border);">
      {#if $appState.activeAccount}
        <div class="flex items-center gap-2.5 px-1.5">
          <div
            class="flex h-7 w-7 shrink-0 items-center justify-center rounded-full text-xs font-bold"
            style="background: var(--accent-soft); color: var(--accent-text);"
          >
            {($appState.activeAccount.display_name || $appState.activeAccount.login).slice(0, 1).toUpperCase()}
          </div>
          <div class="min-w-0 text-xs">
            <div class="truncate font-semibold">{$appState.activeAccount.display_name}</div>
            <div class="muted truncate text-[11px]">@{$appState.activeAccount.login} · {$appState.storageKind}</div>
          </div>
        </div>
      {/if}
      <button class="btn w-full text-xs" onclick={() => setSimulatedOffline($appState.isOnline)}>
        {#if $appState.isOnline}
          <Icon name="wifi-off" size={13} />
          Simulate Offline
        {:else}
          <span class="h-2 w-2 rounded-full" style="background: var(--sync-ok);"></span>
          Go Back Online
        {/if}
      </button>
    </div>
  </aside>

  <!-- Primary Content + Optional Docked Inspector Split View -->
  <div class="flex min-w-0 flex-1 flex-col">
    <!-- Sticky Translucent Top Bar -->
    <header class="surface-toolbar relative flex flex-wrap items-center justify-between gap-2 px-4 py-2.5">
      <div class="flex flex-wrap items-center gap-2">
        <div class="flex items-center gap-1.5 pr-1 md:hidden">
          <img src="/logo.png" alt="Veylo" class="h-6 w-6 rounded-md" />
          <span class="text-sm font-bold tracking-tight">Veylo</span>
        </div>

        <span
          class="badge"
          style={!$appState.isOnline
            ? 'background: var(--warn-soft); color: var(--warn);'
            : $appState.syncStatus.status === 'syncing'
              ? 'background: var(--accent-soft); color: var(--accent-text);'
              : openConflicts.length > 0
                ? 'background: var(--danger-soft); color: var(--danger);'
                : 'background: var(--ok-soft); color: var(--ok);'}
        >
          {#if !$appState.isOnline}
            <Icon name="wifi-off" size={11} />
            Offline
          {:else if $appState.syncStatus.status === 'syncing'}
            <span class="sync-spinner"></span>
            Syncing…
          {:else if openConflicts.length > 0}
            <Icon name="alert" size={11} />
            {openConflicts.length} Conflict{openConflicts.length === 1 ? '' : 's'}
          {:else}
            <span class="h-1.5 w-1.5 rounded-full" style="background: var(--sync-ok);"></span>
            Online
          {/if}
        </span>

        <span class="muted tabular text-xs">
          {#if $appState.syncStatus.status === 'syncing' && $appState.syncStatus.progress}
            {$appState.syncStatus.progress.label}
          {:else}
            {pendingOps.length} pending
            {#if $appState.syncStatus.lastSyncedAt}
              · last sync {new Date($appState.syncStatus.lastSyncedAt).toLocaleTimeString()}
            {/if}
          {/if}
        </span>
      </div>

      <div class="flex items-center gap-2">
        <button
          class="btn text-xs"
          onclick={triggerManualSync}
          disabled={$appState.syncStatus.status === 'syncing'}
        >
          {#if $appState.syncStatus.status === 'syncing'}
            <span class="sync-spinner"></span>
            Syncing…
          {:else}
            <Icon name="sync" size={13} />
            Sync now
          {/if}
        </button>
        <button
          class="btn btn-primary text-xs"
          onclick={() => openNewIssueForRepo()}
          disabled={$appState.repositories.length === 0}
        >
          <Icon name="plus" size={13} />
          New Issue
        </button>
      </div>

      {#if $appState.syncStatus.status === 'syncing'}
        <div
          role="progressbar"
          aria-label="Synchronization progress"
          aria-valuemin={0}
          aria-valuemax={100}
          aria-valuenow={syncProgressPct ?? undefined}
          class="absolute inset-x-0 bottom-0 h-0.5 overflow-hidden"
          style="background: var(--accent-soft);"
        >
          <div
            class={syncProgressPct !== null ? 'h-full transition-all duration-200' : 'h-full sync-progress-indeterminate'}
            style="background: var(--accent-link); {syncProgressPct !== null ? `width: ${syncProgressPct}%;` : ''}"
          ></div>
        </div>
      {/if}
    </header>

    {#if $appState.error}
      <div class="border-b px-4 py-2 text-xs" style="background: var(--danger-soft); color: var(--danger); border-color: var(--danger);">
        {$appState.error}
      </div>
    {/if}

    <div class="flex min-h-0 flex-1 overflow-hidden">
      <main class="scroll-thin min-w-0 flex-1 overflow-y-auto p-4 pb-20 md:p-6 md:pb-6">
        {#if $appState.loading}
          <p class="muted text-sm">Opening local database…</p>
        {:else if $appState.page === 'dashboard'}
          <div class="flex flex-wrap items-end justify-between gap-2">
            <div>
              <h1 class="text-xl font-bold tracking-tight">Dashboard</h1>
              <p class="muted mt-0.5 text-xs">
                Reading strictly from your local <strong>{$appState.storageKind}</strong> store.
              </p>
            </div>
          </div>

          <div class="mt-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-4">
            <button class="card p-4 text-left transition hover:opacity-95" onclick={() => setPage('issues')}>
              <div class="muted flex items-center gap-1.5 text-xs font-medium">
                <Icon name="issues" size={14} />
                Open Issues
              </div>
              <div class="tabular mt-2 text-2xl font-bold">{openIssueCount}</div>
            </button>
            <button class="card p-4 text-left transition hover:opacity-95" onclick={() => setPage('sync')}>
              <div class="muted flex items-center gap-1.5 text-xs font-medium">
                <Icon name="clock" size={14} />
                Pending Outbox
              </div>
              <div class="tabular mt-2 text-2xl font-bold" style="color: {pendingOps.length ? 'var(--warn)' : 'var(--text)'};">
                {pendingOps.length}
              </div>
            </button>
            <button class="card p-4 text-left transition hover:opacity-95" onclick={() => setPage('sync')}>
              <div class="muted flex items-center gap-1.5 text-xs font-medium">
                <Icon name="alert" size={14} />
                Conflicts
              </div>
              <div class="tabular mt-2 text-2xl font-bold" style="color: {openConflicts.length ? 'var(--danger)' : 'var(--sync-ok)'};">
                {openConflicts.length}
              </div>
            </button>
            <button class="card p-4 text-left transition hover:opacity-95" onclick={() => setPage('settings')}>
              <div class="muted flex items-center gap-1.5 text-xs font-medium">
                <Icon name="repo" size={14} />
                Synced Repos
              </div>
              <div class="tabular mt-2 text-2xl font-bold">
                {$appState.repositories.filter((r) => r.selected_for_sync).length}
              </div>
            </button>
          </div>

          {#if openConflicts.length > 0}
            <div class="card mt-4 border p-4" style="border-color: var(--danger);">
              <div class="flex items-center justify-between">
                <h2 class="text-sm font-semibold" style="color: var(--danger);">
                  Attention: {openConflicts.length} sync conflict(s)
                </h2>
                <button class="btn btn-danger text-xs" onclick={() => (activeConflict = openConflicts[0])}>
                  Resolve now
                </button>
              </div>
            </div>
          {/if}

          <div class="mt-5 grid gap-4 lg:grid-cols-2">
            <section class="card overflow-hidden">
              <div class="flex items-center justify-between border-b px-4 py-3" style="border-color: var(--border);">
                <h2 class="text-sm font-semibold">Recent Issues</h2>
                <button class="btn !min-h-7 !px-2.5 text-xs" onclick={() => setPage('issues')}>View tree</button>
              </div>
              <div>
                {#each $appState.issues.filter((i) => !i.is_pull_request).slice(0, 6) as issue (issue.local_id)}
                  <button
                    class="flex w-full items-center justify-between gap-2 px-4 py-2.5 text-left text-[13px] transition-colors"
                    style="border-bottom: 1px solid var(--border); background: {$appState.selectedIssueId === issue.local_id ? 'var(--surface-selected)' : 'transparent'};"
                    onclick={() => selectIssue(issue.local_id)}
                  >
                    <span class="flex min-w-0 items-center gap-2">
                      <span style="color: {issue.state === 'closed' ? 'var(--done)' : 'var(--sync-ok)'};">
                        <Icon name={issue.state === 'closed' ? 'check-circle' : 'circle-dot'} size={13} />
                      </span>
                      <span class="muted tabular shrink-0 font-mono text-xs">{issue.number ? `#${issue.number}` : 'local'}</span>
                      <span class="truncate font-medium">{issue.title}</span>
                    </span>
                    {#if issue.sync_state !== 'synced'}
                      <span class="badge shrink-0" style="background: var(--warn-soft); color: var(--warn);">
                        {issue.sync_state}
                      </span>
                    {/if}
                  </button>
                {:else}
                  <p class="muted p-4 text-xs">No issues cached yet.</p>
                {/each}
              </div>
            </section>

            <section class="card overflow-hidden">
              <div class="flex items-center justify-between border-b px-4 py-3" style="border-color: var(--border);">
                <h2 class="text-sm font-semibold">Recent Sync Activity</h2>
                <button class="btn !min-h-7 !px-2.5 text-xs" onclick={() => setPage('sync')}>Inspect queue</button>
              </div>
              <div>
                {#each $appState.logs.slice(0, 6) as log (log.local_id)}
                  <div class="px-4 py-2.5 text-xs" style="border-bottom: 1px solid var(--border);">
                    <div class="flex items-center justify-between">
                      <span class="font-semibold uppercase tracking-wide">{log.category}</span>
                      <span class="muted tabular text-[11px]">{new Date(log.created_at).toLocaleTimeString()}</span>
                    </div>
                    <p class="muted mt-0.5 leading-relaxed">{log.message}</p>
                  </div>
                {/each}
              </div>
            </section>
          </div>

        {:else if $appState.page === 'issues'}
          <!-- Clean 2-row header: Title + Expand/Collapse on row 1, Controls on row 2 -->
          <div class="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h1 class="text-xl font-bold tracking-tight">Issues</h1>
              <p class="muted mt-0.5 text-xs tabular">
                {repoGroups.length} repo{repoGroups.length === 1 ? '' : 's'} · {filteredIssues.length} item{filteredIssues.length === 1 ? '' : 's'} · click any row to inspect beside the tree
              </p>
            </div>
            {#if issuesViewMode === 'tree' && repoGroups.length > 0}
              <div class="flex items-center gap-1.5">
                <button class="btn !min-h-7 !px-2.5 text-xs" onclick={() => setAllExpanded(true)}>Expand all</button>
                <button class="btn !min-h-7 !px-2.5 text-xs" onclick={() => setAllExpanded(false)}>Collapse all</button>
              </div>
            {/if}
          </div>

          <div class="mt-3 flex flex-wrap items-center gap-2">
            <select aria-label="Filter by repository" class="input w-44 text-xs" bind:value={repoFilter}>
              <option value="all">All Repositories</option>
              {#each $appState.repositories as r (r.local_id)}
                <option value={r.local_id}>{r.full_name}</option>
              {/each}
            </select>

            <div class="relative min-w-[160px] flex-1">
              <span class="muted pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2">
                <Icon name="search" size={13} />
              </span>
              <input class="input !pl-8 text-xs" placeholder="Search title, label, #num…" bind:value={searchQuery} />
            </div>

            <select aria-label="Filter by state" class="input w-24 text-xs" bind:value={stateFilter}>
              <option value="all">All</option>
              <option value="open">Open</option>
              <option value="closed">Closed</option>
              <option value="pending">Pending</option>
            </select>

            <div class="flex shrink-0 rounded-lg border p-0.5 text-xs" style="border-color: var(--border); background: var(--surface);">
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors"
                style={issuesViewMode === 'tree' ? 'background: var(--surface-selected); color: var(--accent-text);' : 'color: var(--text-muted);'}
                onclick={() => (issuesViewMode = 'tree')}
              >
                <Icon name="tree" size={13} />
                Repo Tree
              </button>
              <button
                type="button"
                class="inline-flex items-center gap-1 rounded-md px-2.5 py-1 font-medium transition-colors"
                style={issuesViewMode === 'flat' ? 'background: var(--surface-selected); color: var(--accent-text);' : 'color: var(--text-muted);'}
                onclick={() => (issuesViewMode = 'flat')}
              >
                <Icon name="list" size={13} />
                Flat List
              </button>
            </div>
          </div>

          {#if issuesViewMode === 'tree'}
            <div class="mt-4 space-y-3.5">
              {#each repoGroups as group (group.repo.local_id)}
                <section class="card overflow-hidden">
                  <div
                    class="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                    style="background: var(--surface-subtle); border-bottom: 1px solid var(--border);"
                  >
                    <button
                      type="button"
                      class="flex min-w-0 items-center gap-2 text-left"
                      onclick={() => toggleRepoCollapse(group.repo.local_id)}
                    >
                      <span class="muted">
                        <Icon name={collapsedRepos[group.repo.local_id] ? 'chevron-right' : 'chevron-down'} size={14} />
                      </span>
                      <span class="muted">
                        <Icon name="repo" size={14} />
                      </span>
                      <span class="text-[13.5px] font-bold tracking-tight">{group.repo.full_name}</span>
                      <span class="muted tabular text-xs">{group.openCount} open · {group.allIssues.length} total</span>
                      {#if group.pendingCount > 0}
                        <span class="badge" style="background: var(--warn-soft); color: var(--warn);">
                          {group.pendingCount} pending
                        </span>
                      {/if}
                    </button>
                    <button
                      type="button"
                      class="btn !min-h-7 !px-2 text-xs"
                      onclick={() => openNewIssueForRepo(group.repo.local_id)}
                    >
                      <Icon name="plus" size={12} />
                      Issue
                    </button>
                  </div>

                  {#if !collapsedRepos[group.repo.local_id]}
                    <div>
                      {#each group.roots as rootIssue (rootIssue.local_id)}
                        <IssueTreeNode
                          issue={rootIssue}
                          {issuesById}
                          {childrenByParent}
                          selectedIssueId={$appState.selectedIssueId}
                          collapsedMap={collapsedEpics}
                          onToggleExpand={toggleEpicCollapse}
                          onSelect={(id) => selectIssue(id)}
                          onQuickAddSubpart={(parentId, title) => void createSubtaskIssue(parentId, title)}
                        />
                      {:else}
                        {#if !group.repo.selected_for_sync}
                          <div class="flex flex-wrap items-center justify-between gap-2 p-4 text-xs">
                            <span class="muted">
                              This repository isn't synced yet ({group.repo.open_issues_count} open issue{group.repo.open_issues_count === 1 ? '' : 's'} on GitHub).
                            </span>
                            <button
                              type="button"
                              class="btn btn-primary !min-h-7 !px-3 text-xs"
                              onclick={() => void enableAndSyncRepo(group.repo.local_id)}
                            >
                              Enable & Sync
                            </button>
                          </div>
                        {:else}
                          <div class="muted p-4 text-xs">No issues in this repository match your filter.</div>
                        {/if}
                      {/each}
                    </div>
                  {/if}
                </section>
              {:else}
                <div class="card muted p-8 text-center text-sm">
                  No issues match your filter. Try clearing search or selecting All Repositories.
                </div>
              {/each}
            </div>
          {:else}
            <div class="card mt-4 overflow-hidden">
              {#each filteredIssues as issue (issue.local_id)}
                <button
                  class="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-left text-[13.5px] transition-colors"
                  style="border-bottom: 1px solid var(--border); background: {$appState.selectedIssueId === issue.local_id ? 'var(--surface-selected)' : 'transparent'};"
                  onclick={() => selectIssue(issue.local_id)}
                >
                  <div class="flex min-w-0 flex-1 items-center gap-2">
                    <span style="color: {issue.state === 'closed' ? 'var(--done)' : 'var(--sync-ok)'};">
                      <Icon name={issue.state === 'closed' ? 'check-circle' : 'circle-dot'} size={14} />
                    </span>
                    <span class="chip shrink-0">{getRepoShortName(issue.repository_local_id)}</span>
                    <span class="muted tabular shrink-0 font-mono text-xs">{issue.number ? `#${issue.number}` : 'local'}</span>
                    <span class="truncate font-medium">{issue.title}</span>
                  </div>
                  <div class="flex shrink-0 items-center gap-1.5">
                    {#each issue.label_names.slice(0, 2) as lbl}
                      <span class="chip hidden sm:inline-flex">{lbl}</span>
                    {/each}
                    {#if issue.sync_state !== 'synced'}
                      <span class="badge" style="background: var(--warn-soft); color: var(--warn);">{issue.sync_state}</span>
                    {/if}
                  </div>
                </button>
              {:else}
                <div class="muted p-8 text-center text-sm">No issues match your filter.</div>
              {/each}
            </div>
          {/if}

        {:else if $appState.page === 'projects'}
          <div class="flex flex-wrap items-center justify-between gap-3">
            <h1 class="text-xl font-bold tracking-tight">Projects V2</h1>
            <div class="flex flex-wrap gap-2">
              <select aria-label="Filter project by repository" class="input w-48 text-xs" bind:value={repoFilter}>
                <option value="all">All Repositories</option>
                {#each $appState.repositories as r (r.local_id)}
                  <option value={r.local_id}>{r.full_name}</option>
                {/each}
              </select>
              {#if $appState.projects.length > 0}
                <select
                  class="input w-64 text-xs"
                  value={activeProject?.local_id ?? ''}
                  onchange={(e) => setActiveProject((e.currentTarget as HTMLSelectElement).value)}
                >
                  {#each $appState.projects as p}
                    <option value={p.local_id}>#{p.number} {p.title}</option>
                  {/each}
                </select>
              {/if}
            </div>
          </div>

          {#if activeProject}
            <div class="card mt-4 overflow-x-auto">
              <table class="w-full text-left text-[13px]">
                <thead class="muted border-b text-[11px] font-semibold uppercase tracking-wide" style="border-color: var(--border); background: var(--surface-subtle);">
                  <tr>
                    <th class="px-4 py-2.5">Item</th>
                    <th class="px-4 py-2.5">Status</th>
                    <th class="px-4 py-2.5">Priority</th>
                    <th class="px-4 py-2.5">Sync</th>
                  </tr>
                </thead>
                <tbody>
                  {#each activeProjectItems as item (item.local_id)}
                    <tr style="border-bottom: 1px solid var(--border);">
                      <td class="px-4 py-2.5">
                        {#if item.issue_local_id}
                          <button type="button" class="text-left hover:underline" onclick={() => selectIssue(item.issue_local_id)}>
                            {#if getLinkedIssue(item.issue_local_id)}
                              <span class="chip mr-1.5">
                                {getRepoShortName(getLinkedIssue(item.issue_local_id)!.repository_local_id)}{getLinkedIssue(item.issue_local_id)!.number ? ` #${getLinkedIssue(item.issue_local_id)!.number}` : ''}
                              </span>
                            {/if}
                            <span class="font-medium">{item.title}</span>
                          </button>
                        {:else}
                          <span class="font-medium">{item.title}</span>
                        {/if}
                      </td>
                      <td class="px-4 py-2.5">
                        <select
                          class="input w-36 !min-h-7 py-1 text-xs"
                          value={item.status ?? kanbanColumns[0]}
                          onchange={(e) => void moveKanbanItem(item.local_id, (e.currentTarget as HTMLSelectElement).value)}
                        >
                          {#each kanbanColumns as col}
                            <option value={col}>{col}</option>
                          {/each}
                        </select>
                      </td>
                      <td class="px-4 py-2.5">
                        <select
                          class="input w-24 !min-h-7 py-1 text-xs"
                          value={item.priority ?? 'P1'}
                          onchange={(e) =>
                            void updateFieldValue({
                              projectItemLocalId: item.local_id,
                              fieldLocalId: activePriorityField?.local_id ?? 'priority',
                              fieldName: 'Priority',
                              valueText: (e.currentTarget as HTMLSelectElement).value,
                            })}
                        >
                          <option value="P0">P0</option>
                          <option value="P1">P1</option>
                          <option value="P2">P2</option>
                          <option value="P3">P3</option>
                        </select>
                      </td>
                      <td class="px-4 py-2.5">
                        {#if item.sync_state !== 'synced'}
                          <span class="badge" style="background: var(--warn-soft); color: var(--warn);">{item.sync_state}</span>
                        {:else}
                          <span class="muted inline-flex items-center gap-1 text-[11px]">
                            <span class="h-1.5 w-1.5 rounded-full" style="background: var(--sync-ok);"></span>
                            synced
                          </span>
                        {/if}
                      </td>
                    </tr>
                  {/each}
                </tbody>
              </table>
            </div>
          {:else}
            <p class="muted mt-4 text-sm">No projects synced yet.</p>
          {/if}

        {:else if $appState.page === 'kanban'}
          <div class="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h1 class="text-xl font-bold tracking-tight">Kanban Board</h1>
              <p class="muted mt-0.5 text-xs">Drag cards between columns or use move dropdowns on touch devices.</p>
            </div>
            <select aria-label="Filter board by repository" class="input w-48 text-xs" bind:value={repoFilter}>
              <option value="all">All Repositories</option>
              {#each $appState.repositories as r (r.local_id)}
                <option value={r.local_id}>{r.full_name}</option>
              {/each}
            </select>
          </div>

          <div class="scroll-thin mt-4 flex gap-3 overflow-x-auto pb-4">
            {#each kanbanBoard as { column, cards } (column)}
              <div
                role="list"
                class="flex min-w-[260px] flex-1 flex-col rounded-xl border p-2.5"
                style="background: var(--surface-subtle); border-color: var(--border);"
                ondragover={(e) => e.preventDefault()}
                ondrop={() => handleDrop(column)}
              >
                <div class="flex items-center justify-between px-1 pb-2.5">
                  <h2 class="text-xs font-semibold uppercase tracking-wide">{column}</h2>
                  <span class="muted tabular text-xs font-semibold">{cards.length}</span>
                </div>

                <div class="space-y-2">
                  {#each cards as card (card.local_id)}
                    <div
                      role="listitem"
                      draggable="true"
                      ondragstart={() => (draggedItemId = card.local_id)}
                      class="kanban-card cursor-grab active:cursor-grabbing"
                    >
                      {#if getLinkedIssue(card.issue_local_id)}
                        <div class="muted mb-1.5 flex items-center gap-1.5 font-mono text-[10.5px]">
                          <Icon name="repo" size={11} />
                          <span>{getRepoShortName(getLinkedIssue(card.issue_local_id)!.repository_local_id)}</span>
                          <span>{getLinkedIssue(card.issue_local_id)!.number ? `#${getLinkedIssue(card.issue_local_id)!.number}` : 'local'}</span>
                        </div>
                      {/if}
                      {#if card.issue_local_id}
                        <button type="button" class="text-left text-[13px] font-medium leading-snug hover:underline" onclick={() => selectIssue(card.issue_local_id)}>
                          {card.title}
                        </button>
                      {:else}
                        <div class="text-[13px] font-medium leading-snug">{card.title}</div>
                      {/if}
                      <div class="mt-2.5 flex flex-wrap items-center justify-between gap-1.5">
                        <div class="flex items-center gap-1.5">
                          {#if card.priority}
                            <span class="badge" style="background: var(--accent-soft); color: var(--accent-text);">{card.priority}</span>
                          {/if}
                          {#if card.sync_state !== 'synced'}
                            <span class="badge" style={card.sync_state === 'conflict' ? 'background: var(--danger-soft); color: var(--danger);' : 'background: var(--warn-soft); color: var(--warn);'}>
                              {card.sync_state}
                            </span>
                          {/if}
                        </div>
                        <select
                          aria-label="Move card status"
                          class="rounded-md border px-1.5 py-0.5 text-[11px]"
                          style="border-color: var(--border); background: var(--surface-subtle);"
                          value={card.status ?? column}
                          onchange={(e) => void moveKanbanItem(card.local_id, (e.currentTarget as HTMLSelectElement).value)}
                        >
                          {#each kanbanColumns as target}
                            <option value={target}>{target}</option>
                          {/each}
                        </select>
                      </div>
                    </div>
                  {/each}
                </div>
              </div>
            {/each}
          </div>

        {:else if $appState.page === 'prs'}
          <h1 class="text-xl font-bold tracking-tight">Pull Requests</h1>
          <p class="muted mt-0.5 text-xs">Read & triage cached pull requests offline.</p>
          <div class="card mt-4 overflow-hidden">
            {#each pullRequests as pr (pr.local_id)}
              <button
                class="flex w-full items-center justify-between gap-2 px-4 py-3 text-left text-[13.5px] transition-colors"
                style="border-bottom: 1px solid var(--border);"
                onclick={() => selectIssue(pr.local_id)}
              >
                <span class="flex min-w-0 items-center gap-2">
                  <span style="color: var(--accent-link);"><Icon name="pr" size={14} /></span>
                  <span class="chip">{getRepoShortName(pr.repository_local_id)}</span>
                  <span class="muted tabular font-mono text-xs">#{pr.number}</span>
                  <span class="truncate font-medium">{pr.title}</span>
                </span>
                <span class="badge" style="background: var(--accent-soft); color: var(--accent-text);">{pr.state}</span>
              </button>
            {:else}
              <div class="muted p-8 text-center text-sm">No pull requests synced.</div>
            {/each}
          </div>

        {:else if $appState.page === 'sync'}
          <h1 class="text-xl font-bold tracking-tight">Sync Queue & Logs</h1>

          {#if openConflicts.length > 0}
            <section class="mt-4 space-y-2">
              <h2 class="text-xs font-semibold uppercase tracking-wide" style="color: var(--danger);">
                Open Conflicts ({openConflicts.length})
              </h2>
              {#each openConflicts as c (c.local_id)}
                <div class="card flex flex-wrap items-center justify-between gap-2 p-4">
                  <div class="text-xs">
                    <strong>{c.entity_type}.{c.field_name}</strong> · {c.reason}
                  </div>
                  <button class="btn btn-danger text-xs" onclick={() => (activeConflict = c)}>Resolve 3-way diff</button>
                </div>
              {/each}
            </section>
          {/if}

          <section class="mt-5">
            <h2 class="muted text-xs font-semibold uppercase tracking-wide">
              Persistent Outbox ({pendingOps.length} pending / {$appState.outbox.length} total)
            </h2>
            <div class="card mt-2 overflow-hidden">
              {#each $appState.outbox as op (op.operation_id)}
                <div class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs" style="border-bottom: 1px solid var(--border);">
                  <div>
                    <div class="font-semibold">
                      {op.operation} <span class="muted font-normal">({op.entity_type})</span>
                    </div>
                    <div class="muted tabular mt-0.5">
                      state: <strong>{op.state}</strong> · retries: {op.retry_count}
                      {#if op.depends_on.length > 0} · depends on {op.depends_on.length} op(s){/if}
                    </div>
                    {#if op.last_error}
                      <div class="mt-0.5" style="color: var(--danger);">{op.last_error}</div>
                    {/if}
                  </div>
                  {#if op.state !== 'SYNCED'}
                    <div class="flex gap-1.5">
                      <button class="btn !min-h-7 !px-2.5 text-xs" onclick={() => void retryOutboxOp(op.operation_id)}>Retry</button>
                      <button class="btn btn-danger !min-h-7 !px-2.5 text-xs" onclick={() => void discardOutboxOp(op.operation_id)}>Discard</button>
                    </div>
                  {/if}
                </div>
              {:else}
                <div class="muted p-5 text-xs">Outbox queue is empty — sync worker is sleeping.</div>
              {/each}
            </div>
          </section>

          <section class="mt-5">
            <h2 class="muted text-xs font-semibold uppercase tracking-wide">Sync Logs (redacted)</h2>
            <div class="card mt-2 overflow-hidden">
              {#each $appState.logs as log (log.local_id)}
                <div class="px-4 py-2 text-xs" style="border-bottom: 1px solid var(--border);">
                  <span
                    class="badge mr-2"
                    style={log.level === 'error'
                      ? 'background: var(--danger-soft); color: var(--danger);'
                      : log.level === 'warn'
                        ? 'background: var(--warn-soft); color: var(--warn);'
                        : 'background: var(--surface-muted); color: var(--text-muted);'}
                  >
                    {log.level}
                  </span>
                  <strong>{log.category}:</strong> {log.message}
                </div>
              {/each}
            </div>
          </section>

        {:else if $appState.page === 'auth'}
          <div class="flex items-center gap-3">
            <img src="/logo.png" alt="Veylo" class="h-10 w-10 rounded-xl shadow-sm" />
            <div>
              <h1 class="text-xl font-bold leading-tight tracking-tight">Veylo Accounts & Zero-Backend Auth</h1>
              <p class="muted mt-0.5 text-xs">Native apps use GitHub OAuth Device Flow directly. Web/PWA works with zero backend via a fine-grained PAT.</p>
            </div>
          </div>

          <div class="mt-5 grid gap-4 lg:grid-cols-2">
            <form class="card space-y-3 p-5" onsubmit={submitPat}>
              <h2 class="text-sm font-semibold">Connect with Fine-Grained PAT</h2>
              <p class="muted text-xs">Talks directly to api.github.com over HTTPS with CORS — no backend server required.</p>
              <input class="input text-xs" type="password" placeholder="github_pat_..." bind:value={patInput} required />
              {#if !$appState.isTauri}
                <label class="muted flex items-center gap-2 text-xs">
                  <input type="checkbox" bind:checked={rememberOnWeb} />
                  Remember token in this browser (localStorage; off = session only)
                </label>
              {/if}
              <button class="btn btn-primary text-xs" disabled={authBusy || !patInput.trim()}>Connect GitHub</button>
            </form>

            <form class="card space-y-3 p-5" onsubmit={submitDeviceFlow}>
              <h2 class="text-sm font-semibold">GitHub OAuth Device Flow (Native / optional Worker)</h2>
              <input class="input text-xs" placeholder="GitHub OAuth App Client ID" bind:value={oauthClientId} required />
              <input class="input text-xs" placeholder="Optional Web CORS Worker URL (blank for native)" bind:value={oauthProxyUrl} />
              {#if !$appState.isTauri}
                <label class="muted flex items-center gap-2 text-xs">
                  <input type="checkbox" bind:checked={rememberOnWeb} />
                  Remember token in this browser (localStorage; off = session only)
                </label>
              {/if}
              {#if $appState.deviceFlow}
                <div class="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-xs" style="border-color: var(--accent-link); background: var(--accent-soft);">
                  <span>Enter code <strong class="font-mono text-sm">{$appState.deviceFlow.user_code}</strong></span>
                  <button type="button" class="btn !min-h-7 !px-2 text-xs" onclick={() => void copyDeviceCode($appState.deviceFlow!.user_code)}>
                    {codeCopied ? 'Copied!' : 'Copy'}
                  </button>
                  <span>at <a class="underline" href={$appState.deviceFlow.verification_uri} target="_blank" rel="noreferrer">{$appState.deviceFlow.verification_uri}</a></span>
                  <button type="button" class="btn ml-auto !min-h-7 !px-2 text-xs" onclick={cancelDeviceFlow}>Cancel</button>
                </div>
              {:else}
                <button class="btn text-xs" disabled={authBusy || !oauthClientId.trim()}>Start Device Flow</button>
              {/if}
            </form>
          </div>

          {#if authMsg}
            <p class="mt-3 text-xs" style="color: var(--accent-link);">{authMsg}</p>
          {/if}

          <div class="card mt-5 p-5">
            <h2 class="text-sm font-semibold">Connected Accounts (Multi-Account Isolation)</h2>
            <div class="mt-3 space-y-2">
              {#each $appState.accounts as acc (acc.local_id)}
                <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-xs" style="border-color: var(--border); background: var(--surface-subtle);">
                  <div>
                    <strong>{acc.display_name}</strong> (@{acc.login}) · {acc.provider} · {acc.auth_mode}
                  </div>
                  <div class="flex items-center gap-2">
                    {#if $appState.activeAccount?.local_id === acc.local_id}
                      <span class="badge" style="background: var(--ok-soft); color: var(--ok);">Active</span>
                    {:else}
                      <button class="btn !min-h-7 !px-2.5 text-xs" onclick={() => void switchAccount(acc.local_id)}>Switch</button>
                    {/if}
                    <button class="btn btn-danger !min-h-7 !px-2.5 text-xs" onclick={() => void logoutAccount(acc.local_id, true)}>Logout & wipe</button>
                  </div>
                </div>
              {/each}
            </div>
          </div>

        {:else if $appState.page === 'settings'}
          <h1 class="text-xl font-bold tracking-tight">Settings</h1>
          <div class="mt-4 grid gap-4 lg:grid-cols-2">
            <div class="card space-y-3 p-5">
              <div class="flex flex-wrap items-center justify-between gap-2">
                <h2 class="text-sm font-semibold">Selective Repository Sync</h2>
                <div class="flex gap-1.5">
                  <button class="btn !min-h-7 !px-2 text-xs" onclick={() => void setAllReposSyncSelection(true)}>Select all</button>
                  <button class="btn !min-h-7 !px-2 text-xs" onclick={() => void setAllReposSyncSelection(false)}>Select none</button>
                </div>
              </div>
              <p class="muted text-xs">Avoids downloading every repository and attachment automatically.</p>
              <div class="space-y-1.5">
                {#each $appState.repositories as r (r.local_id)}
                  <label class="flex items-center justify-between rounded-lg border px-3 py-2 text-xs" style="border-color: var(--border); background: var(--surface-subtle);">
                    <span class="flex items-center gap-2">
                      <Icon name="repo" size={13} />
                      {r.full_name}
                    </span>
                    <input type="checkbox" checked={r.selected_for_sync} onchange={() => void toggleRepoSyncSelection(r.local_id)} />
                  </label>
                {/each}
              </div>
            </div>

            <div class="card space-y-3 p-5">
              <h2 class="text-sm font-semibold">Storage & Diagnostics</h2>
              <div class="space-y-1 text-xs">
                <div>Engine: <strong>{$appState.storageKind}</strong> ({$appState.isTauri ? 'Tauri 2 Native' : 'Web / PWA'})</div>
                <div>
                  Persistent storage:
                  <strong>
                    {#if $appState.webStoragePersisted}
                      Granted
                    {:else if $appState.webStorageSupported}
                      Not granted (browser may evict cache)
                    {:else}
                      Native OS storage
                    {/if}
                  </strong>
                </div>
              </div>
              <label class="block text-xs">
                <span class="muted">Active refresh interval (minutes)</span>
                <input
                  type="number"
                  min="1"
                  max="60"
                  class="input mt-1 w-28 text-xs"
                  value={$appState.syncIntervalMinutes}
                  onchange={(e) => void setSyncIntervalMinutes(Number((e.currentTarget as HTMLInputElement).value))}
                />
              </label>
              <button class="btn text-xs" onclick={() => (diagText = exportRedactedDiagnostics())}>Export redacted diagnostics</button>
              {#if diagText}
                <pre class="scroll-thin max-h-48 overflow-auto rounded-lg border p-2.5 text-[11px]" style="border-color: var(--border); background: var(--surface-subtle);">{diagText}</pre>
              {/if}
            </div>
          </div>
        {/if}
      </main>

      <!-- Docked Right Split-View Inspector on Wide Desktop -->
      {#if selectedIssue && isWideDesktop}
        <IssueDrawer
          issue={selectedIssue}
          repositories={$appState.repositories}
          allIssues={$appState.issues}
          comments={$appState.comments}
          relationships={$appState.relationships}
          mode="docked"
          onUpdate={(patch) => void updateLocalIssue(selectedIssue.local_id, patch)}
          onAddComment={(body) => void addLocalComment(selectedIssue.local_id, body)}
          onLinkSubtask={(childId) => void linkIssueSubtask(selectedIssue.local_id, childId)}
          onCreateSubtask={(title) => void createSubtaskIssue(selectedIssue.local_id, title)}
          onNavigateIssue={(id) => selectIssue(id)}
          onSelectRepo={(rid) => {
            repoFilter = rid;
            selectIssue(null);
            setPage('issues');
          }}
          onClose={() => selectIssue(null)}
        />
      {/if}
    </div>

    <!-- Mobile Bottom Tab Bar (44px+ hit targets) -->
    <nav
      class="fixed inset-x-0 bottom-0 z-30 flex justify-around border-t py-1 md:hidden"
      style="background: var(--surface-glass); backdrop-filter: blur(12px); border-color: var(--border);"
    >
      {#each primaryNav as item (item.id)}
        <button
          class="flex min-h-[44px] flex-1 flex-col items-center justify-center gap-0.5 text-[10.5px] font-medium"
          style={$appState.page === item.id ? 'color: var(--accent-link);' : 'color: var(--text-muted);'}
          onclick={() => setPage(item.id)}
        >
          <Icon name={item.icon} size={17} />
          <span>{item.short}</span>
        </button>
      {/each}
    </nav>
  </div>
</div>

<!-- Compact/Tablet Slide-Over Sheet Inspector -->
{#if selectedIssue && !isWideDesktop}
  <IssueDrawer
    issue={selectedIssue}
    repositories={$appState.repositories}
    allIssues={$appState.issues}
    comments={$appState.comments}
    relationships={$appState.relationships}
    mode="sheet"
    onUpdate={(patch) => void updateLocalIssue(selectedIssue.local_id, patch)}
    onAddComment={(body) => void addLocalComment(selectedIssue.local_id, body)}
    onLinkSubtask={(childId) => void linkIssueSubtask(selectedIssue.local_id, childId)}
    onCreateSubtask={(title) => void createSubtaskIssue(selectedIssue.local_id, title)}
    onNavigateIssue={(id) => selectIssue(id)}
    onSelectRepo={(rid) => {
      repoFilter = rid;
      selectIssue(null);
      setPage('issues');
    }}
    onClose={() => selectIssue(null)}
  />
{/if}

{#if showNewIssue}
  <NewIssueModal
    repositories={$appState.repositories}
    initialRepoId={newIssueRepoId}
    onCreate={(args) => void createLocalIssue(args)}
    onClose={() => {
      showNewIssue = false;
      newIssueRepoId = '';
    }}
  />
{/if}

{#if activeConflict}
  <ConflictModal
    conflict={activeConflict}
    onResolve={(res, val) => {
      void resolveConflict(activeConflict!.local_id, res, val);
      activeConflict = null;
    }}
    onClose={() => (activeConflict = null)}
  />
{/if}
