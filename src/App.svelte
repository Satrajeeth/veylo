<script lang="ts">
  import { onMount } from 'svelte';
  import ConflictModal from './components/ConflictModal.svelte';
  import IssueDrawer from './components/IssueDrawer.svelte';
  import NewIssueModal from './components/NewIssueModal.svelte';
  import {
    addLocalComment,
    appState,
    beginDeviceFlow,
    bootstrapApp,
    cancelDeviceFlow,
    connectWithPat,
    createLocalIssue,
    discardOutboxOp,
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

  let searchQuery = $state('');
  let stateFilter = $state<'all' | 'open' | 'closed' | 'pending'>('all');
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

  const navItems: { id: NavPage; label: string; short: string }[] = [
    { id: 'dashboard', label: 'Dashboard', short: 'Home' },
    { id: 'issues', label: 'Issues', short: 'Issues' },
    { id: 'projects', label: 'Projects', short: 'Proj' },
    { id: 'kanban', label: 'Kanban', short: 'Board' },
    { id: 'prs', label: 'Pull Requests', short: 'PRs' },
    { id: 'sync', label: 'Sync Queue', short: 'Sync' },
    { id: 'auth', label: 'Accounts', short: 'Acct' },
    { id: 'settings', label: 'Settings', short: 'Set' },
  ];

  onMount(() => {
    void bootstrapApp();
    const onKey = (e: KeyboardEvent) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
      if (e.key === 'n') showNewIssue = true;
      if (e.key === 'r') void triggerManualSync();
      if (e.key === 'Escape') {
        showNewIssue = false;
        activeConflict = null;
        selectIssue(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  let filteredIssues = $derived.by(() => {
    const q = searchQuery.trim().toLowerCase();
    return $appState.issues
      .filter((i) => !i.is_pull_request)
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
      ? $appState.projectItems.filter((it) => it.project_local_id === activeProject.local_id)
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
    class="hidden w-60 shrink-0 flex-col justify-between border-r p-4 md:flex"
    style="background: var(--surface); border-color: var(--border);"
  >
    <div>
      <div class="flex items-center justify-between px-2">
        <div class="flex items-center gap-2.5">
          <img src="/logo.png" alt="Veylo logo" class="h-8 w-8 rounded-lg shadow-sm" />
          <div>
            <div class="text-base font-bold tracking-tight leading-none">Veylo</div>
            <div class="muted mt-0.5 text-[11px]">local-first</div>
          </div>
        </div>
        <button class="btn px-2 py-1 text-xs" onclick={toggleTheme} title="Toggle theme">
          {$appState.theme === 'dark' ? 'Light' : 'Dark'}
        </button>
      </div>

      <nav class="mt-5 space-y-1">
        {#each navItems as item}
          <button
            class="flex w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm font-medium transition"
            style={$appState.page === item.id
              ? 'background: var(--accent-soft); color: var(--accent-text);'
              : 'color: var(--text-muted);'}
            onclick={() => setPage(item.id)}
          >
            <span>{item.label}</span>
            {#if item.id === 'sync' && (pendingOps.length > 0 || openConflicts.length > 0)}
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
    </div>

    <div class="space-y-2 border-t pt-3" style="border-color: var(--border);">
      {#if $appState.activeAccount}
        <div class="px-2 text-xs">
          <div class="font-semibold">{$appState.activeAccount.display_name}</div>
          <div class="muted">@{$appState.activeAccount.login} · {$appState.storageKind}</div>
        </div>
      {/if}
      <button class="btn w-full text-xs" onclick={() => setSimulatedOffline($appState.isOnline)}>
        {$appState.isOnline ? 'Simulate Offline' : 'Go Back Online'}
      </button>
    </div>
  </aside>

  <!-- Main Content -->
  <div class="flex min-w-0 flex-1 flex-col">
    <!-- Top Sync Status Bar -->
    <header
      class="relative flex flex-wrap items-center justify-between gap-2 border-b px-4 py-2.5"
      style="background: var(--surface); border-color: var(--border);"
    >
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
            Offline
          {:else if $appState.syncStatus.status === 'syncing'}
            <span class="sync-spinner"></span>
            Syncing…
          {:else if openConflicts.length > 0}
            {openConflicts.length} Conflict{openConflicts.length === 1 ? '' : 's'}
          {:else}
            Online
          {/if}
        </span>
        <span class="muted text-xs">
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
            Sync now
          {/if}
        </button>
        <button
          class="btn btn-primary text-xs"
          onclick={() => (showNewIssue = true)}
          disabled={$appState.repositories.length === 0}
        >
          + New Issue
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
            style="background: var(--accent); {syncProgressPct !== null ? `width: ${syncProgressPct}%;` : ''}"
          ></div>
        </div>
      {/if}
    </header>

    {#if $appState.error}
      <div class="border-b px-4 py-2 text-xs" style="background: var(--danger-soft); color: var(--danger); border-color: var(--danger);">
        {$appState.error}
      </div>
    {/if}

    <main class="scroll-thin flex-1 overflow-y-auto p-4 pb-20 md:p-6 md:pb-6">
      {#if $appState.loading}
        <p class="muted text-sm">Opening local database…</p>
      {:else if $appState.page === 'dashboard'}
        <h1 class="text-xl font-bold">Dashboard</h1>
        <p class="muted mt-1 text-sm">All views read strictly from your local {$appState.storageKind} database.</p>

        <div class="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <div class="card p-4">
            <div class="muted text-xs">Open Issues</div>
            <div class="mt-1 text-2xl font-bold">{$appState.issues.filter((i) => !i.is_pull_request && i.state === 'open').length}</div>
          </div>
          <div class="card p-4">
            <div class="muted text-xs">Pending Outbox Ops</div>
            <div class="mt-1 text-2xl font-bold" style="color: var(--warn);">{pendingOps.length}</div>
          </div>
          <div class="card p-4">
            <div class="muted text-xs">Conflicts to Resolve</div>
            <div class="mt-1 text-2xl font-bold" style="color: {openConflicts.length ? 'var(--danger)' : 'var(--ok)'};">{openConflicts.length}</div>
          </div>
          <div class="card p-4">
            <div class="muted text-xs">Synced Repositories</div>
            <div class="mt-1 text-2xl font-bold">{$appState.repositories.filter((r) => r.selected_for_sync).length}</div>
          </div>
        </div>

        {#if openConflicts.length > 0}
          <div class="card mt-4 border p-4" style="border-color: var(--danger);">
            <div class="flex items-center justify-between">
              <h2 class="text-sm font-semibold" style="color: var(--danger);">Attention: {openConflicts.length} sync conflict(s)</h2>
              <button class="btn btn-danger text-xs" onclick={() => (activeConflict = openConflicts[0])}>Resolve now</button>
            </div>
          </div>
        {/if}

        <div class="mt-5 grid gap-4 lg:grid-cols-2">
          <div class="card p-4">
            <div class="flex items-center justify-between">
              <h2 class="text-sm font-semibold">Recent Issues</h2>
              <button class="btn text-xs" onclick={() => setPage('issues')}>View all</button>
            </div>
            <div class="mt-3 space-y-2">
              {#each $appState.issues.filter((i) => !i.is_pull_request).slice(0, 5) as issue}
                <button
                  class="flex w-full items-center justify-between rounded-lg border px-3 py-2 text-left text-sm hover:opacity-90"
                  style="border-color: var(--border);"
                  onclick={() => selectIssue(issue.local_id)}
                >
                  <span class="truncate pr-3">
                    <span class="muted mr-1.5 font-mono text-xs">{issue.number ? `#${issue.number}` : 'local'}</span>
                    {issue.title}
                  </span>
                  <span class="badge shrink-0" style={issue.sync_state === 'synced' ? 'background: var(--surface-muted); color: var(--text-muted);' : 'background: var(--warn-soft); color: var(--warn);'}>
                    {issue.sync_state}
                  </span>
                </button>
              {:else}
                <p class="muted text-xs">No issues cached yet.</p>
              {/each}
            </div>
          </div>

          <div class="card p-4">
            <div class="flex items-center justify-between">
              <h2 class="text-sm font-semibold">Recent Sync Logs</h2>
              <button class="btn text-xs" onclick={() => setPage('sync')}>Inspect queue</button>
            </div>
            <div class="mt-3 space-y-2">
              {#each $appState.logs.slice(0, 6) as log}
                <div class="rounded-lg border px-3 py-2 text-xs" style="border-color: var(--border);">
                  <div class="flex justify-between">
                    <strong class="uppercase">{log.category}</strong>
                    <span class="muted">{new Date(log.created_at).toLocaleTimeString()}</span>
                  </div>
                  <p class="muted mt-0.5">{log.message}</p>
                </div>
              {/each}
            </div>
          </div>
        </div>

      {:else if $appState.page === 'issues'}
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h1 class="text-xl font-bold">Issues</h1>
          <div class="flex flex-wrap gap-2">
            <input class="input w-56 text-xs" placeholder="Search title, label, #num…" bind:value={searchQuery} />
            <select class="input w-32 text-xs" bind:value={stateFilter}>
              <option value="all">All</option>
              <option value="open">Open</option>
              <option value="closed">Closed</option>
              <option value="pending">Pending sync</option>
            </select>
          </div>
        </div>

        <div class="card mt-4 divide-y" style="border-color: var(--border);">
          {#each filteredIssues as issue}
            <button
              class="flex w-full flex-wrap items-center justify-between gap-2 px-4 py-3 text-left text-sm transition hover:opacity-90"
              style="border-color: var(--border);"
              onclick={() => selectIssue(issue.local_id)}
            >
              <div class="min-w-0 flex-1">
                <div class="flex items-center gap-2">
                  <span class="muted font-mono text-xs">{issue.number ? `#${issue.number}` : 'pending'}</span>
                  <span class="truncate font-medium">{issue.title}</span>
                </div>
                <div class="mt-1 flex flex-wrap gap-1.5">
                  {#each issue.label_names as lbl}
                    <span class="badge" style="background: var(--surface-muted); color: var(--text-muted);">{lbl}</span>
                  {/each}
                </div>
              </div>
              <div class="flex items-center gap-2">
                <span class="badge" style={issue.state === 'open' ? 'background: var(--ok-soft); color: var(--ok);' : 'background: var(--surface-muted); color: var(--text-muted);'}>{issue.state}</span>
                <span class="badge" style={issue.sync_state === 'synced' ? 'background: var(--surface-muted); color: var(--text-muted);' : issue.sync_state === 'conflict' ? 'background: var(--danger-soft); color: var(--danger);' : 'background: var(--warn-soft); color: var(--warn);'}>{issue.sync_state}</span>
              </div>
            </button>
          {:else}
            <div class="muted p-6 text-center text-sm">No issues match your filter.</div>
          {/each}
        </div>

      {:else if $appState.page === 'projects'}
        <div class="flex flex-wrap items-center justify-between gap-3">
          <h1 class="text-xl font-bold">Projects V2</h1>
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

        {#if activeProject}
          <div class="card mt-4 overflow-x-auto">
            <table class="w-full text-left text-sm">
              <thead class="border-b text-xs uppercase muted" style="border-color: var(--border);">
                <tr>
                  <th class="px-4 py-2.5">Item</th>
                  <th class="px-4 py-2.5">Status</th>
                  <th class="px-4 py-2.5">Priority</th>
                  <th class="px-4 py-2.5">Sync</th>
                </tr>
              </thead>
              <tbody class="divide-y" style="border-color: var(--border);">
                {#each activeProjectItems as item}
                  <tr>
                    <td class="px-4 py-2.5 font-medium">{item.title}</td>
                    <td class="px-4 py-2.5">
                      <select
                        class="input w-36 py-1 text-xs"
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
                        class="input w-24 py-1 text-xs"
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
                      <span class="badge" style={item.sync_state === 'synced' ? 'background: var(--surface-muted); color: var(--text-muted);' : 'background: var(--warn-soft); color: var(--warn);'}>
                        {item.sync_state}
                      </span>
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
            <h1 class="text-xl font-bold">Kanban Board</h1>
            <p class="muted text-xs">Drag cards between columns (or use move buttons on touch devices). Works offline.</p>
          </div>
        </div>

        <div class="scroll-thin mt-4 flex gap-3 overflow-x-auto pb-4">
          {#each kanbanBoard as { column, cards } (column)}
            <div
              role="list"
              class="card flex min-w-[260px] flex-1 flex-col p-3"
              ondragover={(e) => e.preventDefault()}
              ondrop={() => handleDrop(column)}
            >
              <div class="flex items-center justify-between pb-2">
                <h2 class="text-xs font-bold uppercase tracking-wide">{column}</h2>
                <span class="badge" style="background: var(--surface-muted); color: var(--text-muted);">{cards.length}</span>
              </div>

              <div class="space-y-2">
                {#each cards as card (card.local_id)}
                  <div
                    role="listitem"
                    draggable="true"
                    ondragstart={() => (draggedItemId = card.local_id)}
                    class="cursor-grab rounded-lg border p-3 text-sm transition active:cursor-grabbing"
                    style="background: var(--surface-muted); border-color: var(--border);"
                  >
                    <div class="font-medium leading-snug">{card.title}</div>
                    <div class="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                      <div class="flex gap-1">
                        {#if card.priority}
                          <span class="badge" style="background: var(--accent-soft); color: var(--accent-text);">{card.priority}</span>
                        {/if}
                        <span class="badge" style={card.sync_state === 'synced' ? 'background: var(--surface); color: var(--text-muted);' : card.sync_state === 'conflict' ? 'background: var(--danger-soft); color: var(--danger);' : 'background: var(--warn-soft); color: var(--warn);'}>
                          {card.sync_state}
                        </span>
                      </div>
                      <select
                        aria-label="Move card status"
                        class="rounded border px-1.5 py-0.5 text-[11px]"
                        style="border-color: var(--border); background: var(--surface);"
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
        <h1 class="text-xl font-bold">Pull Requests</h1>
        <p class="muted mt-1 text-xs">Read & triage cached pull requests offline (Phase 6 P2).</p>
        <div class="card mt-4 divide-y" style="border-color: var(--border);">
          {#each pullRequests as pr}
            <button class="flex w-full items-center justify-between px-4 py-3 text-left text-sm" onclick={() => selectIssue(pr.local_id)}>
              <span><span class="muted mr-2 font-mono text-xs">#{pr.number}</span>{pr.title}</span>
              <span class="badge" style="background: var(--accent-soft); color: var(--accent-text);">{pr.state}</span>
            </button>
          {:else}
            <div class="muted p-6 text-center text-sm">No pull requests synced.</div>
          {/each}
        </div>

      {:else if $appState.page === 'sync'}
        <h1 class="text-xl font-bold">Sync Queue & Logs</h1>

        {#if openConflicts.length > 0}
          <section class="mt-4 space-y-2">
            <h2 class="text-sm font-semibold" style="color: var(--danger);">Open Conflicts ({openConflicts.length})</h2>
            {#each openConflicts as c}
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
          <h2 class="text-sm font-semibold">Persistent Outbox ({pendingOps.length} pending / {$appState.outbox.length} total)</h2>
          <div class="card mt-2 divide-y" style="border-color: var(--border);">
            {#each $appState.outbox as op}
              <div class="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-xs">
                <div>
                  <div class="font-semibold">{op.operation} <span class="muted font-normal">({op.entity_type})</span></div>
                  <div class="muted">
                    state: <strong>{op.state}</strong> · retries: {op.retry_count}
                    {#if op.depends_on.length > 0} · depends on {op.depends_on.length} op(s){/if}
                  </div>
                  {#if op.last_error}
                    <div style="color: var(--danger);">{op.last_error}</div>
                  {/if}
                </div>
                {#if op.state !== 'SYNCED'}
                  <div class="flex gap-1.5">
                    <button class="btn text-xs" onclick={() => void retryOutboxOp(op.operation_id)}>Retry</button>
                    <button class="btn btn-danger text-xs" onclick={() => void discardOutboxOp(op.operation_id)}>Discard</button>
                  </div>
                {/if}
              </div>
            {:else}
              <div class="muted p-4 text-xs">Outbox queue is empty — worker is sleeping.</div>
            {/each}
          </div>
        </section>

        <section class="mt-5">
          <h2 class="text-sm font-semibold">Sync Logs (redacted)</h2>
          <div class="card mt-2 divide-y" style="border-color: var(--border);">
            {#each $appState.logs as log}
              <div class="px-4 py-2 text-xs">
                <span class="badge mr-2" style={log.level === 'error' ? 'background: var(--danger-soft); color: var(--danger);' : log.level === 'warn' ? 'background: var(--warn-soft); color: var(--warn);' : 'background: var(--surface-muted); color: var(--text-muted);'}>{log.level}</span>
                <strong>{log.category}:</strong> {log.message}
              </div>
            {/each}
          </div>
        </section>

      {:else if $appState.page === 'auth'}
        <div class="flex items-center gap-3">
          <img src="/logo.png" alt="Veylo" class="h-10 w-10 rounded-xl shadow-sm" />
          <div>
            <h1 class="text-xl font-bold leading-tight">Veylo Accounts & Zero-Backend Auth</h1>
            <p class="muted mt-0.5 text-xs">Native apps use GitHub OAuth Device Flow directly. Web/PWA works with zero backend via a fine-grained PAT.</p>
          </div>
        </div>

        <div class="mt-4 grid gap-4 lg:grid-cols-2">
          <form class="card space-y-3 p-4" onsubmit={submitPat}>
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

          <form class="card space-y-3 p-4" onsubmit={submitDeviceFlow}>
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
              <div class="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-xs" style="border-color: var(--accent); background: var(--accent-soft);">
                <span>Enter code <strong class="font-mono text-sm">{$appState.deviceFlow.user_code}</strong></span>
                <button type="button" class="btn px-2 py-1 text-xs" onclick={() => void copyDeviceCode($appState.deviceFlow!.user_code)}>
                  {codeCopied ? 'Copied!' : 'Copy'}
                </button>
                <span>at <a class="underline" href={$appState.deviceFlow.verification_uri} target="_blank" rel="noreferrer">{$appState.deviceFlow.verification_uri}</a></span>
                <button type="button" class="btn ml-auto px-2 py-1 text-xs" onclick={cancelDeviceFlow}>Cancel</button>
              </div>
            {:else}
              <button class="btn text-xs" disabled={authBusy || !oauthClientId.trim()}>Start Device Flow</button>
            {/if}
          </form>
        </div>

        {#if authMsg}
          <p class="mt-3 text-xs" style="color: var(--accent-text);">{authMsg}</p>
        {/if}

        <div class="card mt-5 p-4">
          <h2 class="text-sm font-semibold">Connected Accounts (Multi-Account Isolation)</h2>
          <div class="mt-3 space-y-2">
            {#each $appState.accounts as acc}
              <div class="flex flex-wrap items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs" style="border-color: var(--border);">
                <div>
                  <strong>{acc.display_name}</strong> (@{acc.login}) · {acc.provider} · {acc.auth_mode}
                </div>
                <div class="flex gap-2">
                  {#if $appState.activeAccount?.local_id === acc.local_id}
                    <span class="badge" style="background: var(--ok-soft); color: var(--ok);">Active</span>
                  {:else}
                    <button class="btn text-xs" onclick={() => void switchAccount(acc.local_id)}>Switch</button>
                  {/if}
                  <button class="btn btn-danger text-xs" onclick={() => void logoutAccount(acc.local_id, true)}>Logout & wipe</button>
                </div>
              </div>
            {/each}
          </div>
        </div>

      {:else if $appState.page === 'settings'}
        <h1 class="text-xl font-bold">Settings</h1>
        <div class="mt-4 grid gap-4 lg:grid-cols-2">
          <div class="card space-y-3 p-4">
            <div class="flex flex-wrap items-center justify-between gap-2">
              <h2 class="text-sm font-semibold">Selective Repository Sync</h2>
              <div class="flex gap-1.5">
                <button class="btn px-2 py-1 text-xs" onclick={() => void setAllReposSyncSelection(true)}>Select all</button>
                <button class="btn px-2 py-1 text-xs" onclick={() => void setAllReposSyncSelection(false)}>Select none</button>
              </div>
            </div>
            <p class="muted text-xs">Avoids downloading every repository and attachment automatically.</p>
            <div class="space-y-2">
              {#each $appState.repositories as r}
                <label class="flex items-center justify-between rounded-lg border px-3 py-2 text-xs" style="border-color: var(--border);">
                  <span>{r.full_name}</span>
                  <input type="checkbox" checked={r.selected_for_sync} onchange={() => void toggleRepoSyncSelection(r.local_id)} />
                </label>
              {/each}
            </div>
          </div>

          <div class="card space-y-3 p-4">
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
              <pre class="scroll-thin max-h-48 overflow-auto rounded border p-2 text-[11px]" style="border-color: var(--border); background: var(--surface-muted);">{diagText}</pre>
            {/if}
          </div>
        </div>
      {/if}
    </main>

    <!-- Mobile Bottom Nav -->
    <nav
      class="fixed inset-x-0 bottom-0 z-30 flex justify-around border-t py-2 md:hidden"
      style="background: var(--surface); border-color: var(--border);"
    >
      {#each navItems.slice(0, 6) as item}
        <button
          class="px-2 text-[11px] font-medium"
          style={$appState.page === item.id ? 'color: var(--accent);' : 'color: var(--text-muted);'}
          onclick={() => setPage(item.id)}
        >
          {item.short}
        </button>
      {/each}
    </nav>
  </div>
</div>

{#if showNewIssue}
  <NewIssueModal
    repositories={$appState.repositories}
    onCreate={(args) => void createLocalIssue(args)}
    onClose={() => (showNewIssue = false)}
  />
{/if}

{#if selectedIssue}
  <IssueDrawer
    issue={selectedIssue}
    allIssues={$appState.issues}
    comments={$appState.comments}
    relationships={$appState.relationships}
    onUpdate={(patch) => void updateLocalIssue(selectedIssue.local_id, patch)}
    onAddComment={(body) => void addLocalComment(selectedIssue.local_id, body)}
    onLinkSubtask={(childId) => void linkIssueSubtask(selectedIssue.local_id, childId)}
    onClose={() => selectIssue(null)}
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
