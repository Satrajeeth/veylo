<script lang="ts">
  import Icon from './Icon.svelte';
  import Self from './IssueTreeNode.svelte';
  import type { IssueRecord, IssueRelationshipRecord } from '../storage/types';

  let {
    issue,
    issuesById,
    childrenByParent,
    depth = 0,
    selectedIssueId = null,
    collapsedMap = {},
    onToggleExpand,
    onSelect,
    onQuickAddSubpart,
    visited = new Set<string>(),
  }: {
    issue: IssueRecord;
    issuesById: Map<string, IssueRecord>;
    childrenByParent: Map<string, IssueRelationshipRecord[]>;
    depth?: number;
    selectedIssueId?: string | null;
    collapsedMap?: Record<string, boolean>;
    onToggleExpand: (issueId: string) => void;
    onSelect: (issueId: string) => void;
    onQuickAddSubpart?: (parentId: string, title: string) => void;
    visited?: Set<string>;
  } = $props();

  let addingChild = $state(false);
  let draftTitle = $state('');

  let isExpanded = $derived(!collapsedMap[issue.local_id]);
  let isSelected = $derived(selectedIssueId === issue.local_id);

  let childIssues = $derived.by(() => {
    const links = childrenByParent.get(issue.local_id) ?? [];
    return links
      .map((l) => issuesById.get(l.child_issue_local_id))
      .filter((c): c is IssueRecord => Boolean(c) && !visited.has(c!.local_id));
  });

  let isEpic = $derived(
    childIssues.length > 0 || issue.label_names.some((l) => l.toLowerCase() === 'epic'),
  );
  let closedCount = $derived(childIssues.filter((c) => c.state === 'closed').length);
  let progressPct = $derived(
    childIssues.length > 0 ? Math.round((closedCount / childIssues.length) * 100) : 0,
  );
  let nextVisited = $derived.by(() => {
    const s = new Set(visited);
    s.add(issue.local_id);
    return s;
  });

  let indentPx = $derived(Math.min(depth, 5) * 24 + 12);
  let guideLeftPx = $derived(Math.min(depth, 5) * 24 + 22);

  function submitQuickChild(e: Event) {
    e.preventDefault();
    if (!draftTitle.trim() || !onQuickAddSubpart) return;
    onQuickAddSubpart(issue.local_id, draftTitle.trim());
    draftTitle = '';
    addingChild = false;
  }
</script>

<div>
  <div
    class="group flex items-center gap-1.5 pr-3 transition-colors"
    style="
      padding-left: {indentPx}px;
      min-height: 38px;
      border-bottom: 1px solid var(--border);
      background: {isSelected ? 'var(--surface-selected)' : 'transparent'};
    "
  >
    {#if childIssues.length > 0}
      <button
        type="button"
        class="icon-btn !h-5 !w-5"
        aria-label={isExpanded ? 'Collapse subparts' : 'Expand subparts'}
        onclick={() => onToggleExpand(issue.local_id)}
      >
        <Icon name={isExpanded ? 'chevron-down' : 'chevron-right'} size={13} />
      </button>
    {:else}
      <span class="inline-flex h-5 w-5 shrink-0 items-center justify-center"></span>
    {/if}

    <button
      type="button"
      class="flex min-w-0 flex-1 items-center justify-between gap-3 py-1.5 text-left"
      onclick={() => onSelect(issue.local_id)}
    >
      <div class="flex min-w-0 flex-1 items-center gap-2">
        {#if issue.state === 'closed'}
          <span style="color: var(--done);" title="Closed">
            <Icon name="check-circle" size={14} />
          </span>
        {:else if isEpic}
          <span style="color: var(--accent-link);" title="Epic / Parent issue">
            <Icon name="epic" size={14} />
          </span>
        {:else}
          <span style="color: var(--sync-ok);" title="Open">
            <Icon name="circle-dot" size={14} />
          </span>
        {/if}

        <span class="muted tabular shrink-0 font-mono text-xs">
          {issue.number ? `#${issue.number}` : 'local'}
        </span>

        <span
          class="truncate text-[13.5px]"
          style="
            font-weight: {isEpic ? 600 : 500};
            color: {issue.state === 'closed' ? 'var(--text-muted)' : 'var(--text)'};
            text-decoration: {issue.state === 'closed' ? 'line-through' : 'none'};
          "
        >
          {issue.title}
        </span>

        {#if childIssues.length > 0}
          <span class="hidden shrink-0 items-center gap-1.5 sm:inline-flex" title="{closedCount} of {childIssues.length} subparts done">
            <span class="progress-mini" aria-hidden="true">
              <span style="width: {progressPct}%;"></span>
            </span>
            <span class="muted tabular text-[11px] font-medium">{closedCount}/{childIssues.length}</span>
          </span>
        {/if}
      </div>

      <div class="flex shrink-0 items-center gap-1.5">
        {#each issue.label_names.filter((l) => l.toLowerCase() !== 'epic' && l.toLowerCase() !== 'subpart').slice(0, 2) as lbl}
          <span class="chip hidden sm:inline-flex">{lbl}</span>
        {/each}

        {#if issue.sync_state === 'pending' || issue.sync_state === 'syncing'}
          <span class="badge" style="background: var(--warn-soft); color: var(--warn);">
            <span class="h-1.5 w-1.5 rounded-full" style="background: var(--warn);"></span>
            {issue.sync_state}
          </span>
        {:else if issue.sync_state === 'conflict' || issue.sync_state === 'error'}
          <span class="badge" style="background: var(--danger-soft); color: var(--danger);">
            <Icon name="alert" size={11} />
            {issue.sync_state}
          </span>
        {/if}
      </div>
    </button>

    {#if onQuickAddSubpart}
      <button
        type="button"
        class="icon-btn !h-6 !w-6 opacity-0 transition-opacity focus:opacity-100 group-hover:opacity-100"
        title="Add subpart"
        aria-label="Add subpart"
        onclick={() => (addingChild = !addingChild)}
      >
        <Icon name="plus" size={13} />
      </button>
    {/if}
  </div>

  {#if addingChild}
    <form
      class="flex items-center gap-2 pr-3 py-1.5"
      style="padding-left: {indentPx + 28}px; border-bottom: 1px solid var(--border); background: var(--surface-subtle);"
      onsubmit={submitQuickChild}
    >
      <input
        class="input !min-h-7 !py-1 text-xs"
        placeholder="New subpart title..."
        bind:value={draftTitle}
      />
      <button type="submit" class="btn btn-primary !min-h-7 !px-2.5 !py-1 text-xs" disabled={!draftTitle.trim()}>
        Add
      </button>
      <button type="button" class="icon-btn !h-7 !w-7" onclick={() => (addingChild = false)} aria-label="Cancel">
        <Icon name="close" size={13} />
      </button>
    </form>
  {/if}

  {#if isExpanded && childIssues.length > 0}
    <div class="tree-children" style="--guide-left: {guideLeftPx}px;">
      {#each childIssues as child (child.local_id)}
        <Self
          issue={child}
          {issuesById}
          {childrenByParent}
          depth={depth + 1}
          {selectedIssueId}
          {collapsedMap}
          {onToggleExpand}
          {onSelect}
          {onQuickAddSubpart}
          visited={nextVisited}
        />
      {/each}
    </div>
  {/if}
</div>
