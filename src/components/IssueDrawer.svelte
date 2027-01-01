<script lang="ts">
  import Icon from './Icon.svelte';
  import type { CommentRecord, IssueRecord, IssueRelationshipRecord, RepositoryRecord } from '../storage/types';

  let {
    issue,
    repositories,
    allIssues,
    comments,
    relationships,
    mode = 'sheet',
    onUpdate,
    onAddComment,
    onLinkSubtask,
    onCreateSubtask,
    onNavigateIssue,
    onSelectRepo,
    onClose,
  }: {
    issue: IssueRecord;
    repositories: RepositoryRecord[];
    allIssues: IssueRecord[];
    comments: CommentRecord[];
    relationships: IssueRelationshipRecord[];
    mode?: 'docked' | 'sheet';
    onUpdate: (patch: Partial<Pick<IssueRecord, 'title' | 'body' | 'state' | 'label_names' | 'assignee_logins'>>) => void;
    onAddComment: (body: string) => void;
    onLinkSubtask: (childIssueId: string) => void;
    onCreateSubtask: (title: string) => void;
    onNavigateIssue: (issueId: string) => void;
    onSelectRepo: (repoId: string) => void;
    onClose: () => void;
  } = $props();

  let title = $state('');
  let body = $state('');
  let labels = $state('');
  let commentDraft = $state('');
  let subtaskCandidate = $state('');
  let newSubtaskTitle = $state('');

  $effect(() => {
    title = issue.title;
    body = issue.body;
    labels = issue.label_names.join(', ');
  });

  let subtaskLinks = $derived(relationships.filter((r) => r.parent_issue_local_id === issue.local_id));
  let subtaskItems = $derived(
    subtaskLinks
      .map((r) => allIssues.find((i) => i.local_id === r.child_issue_local_id))
      .filter((x): x is IssueRecord => Boolean(x)),
  );
  let closedSubtaskCount = $derived(subtaskItems.filter((c) => c.state === 'closed').length);
  let subtaskPct = $derived(
    subtaskItems.length > 0 ? Math.round((closedSubtaskCount / subtaskItems.length) * 100) : 0,
  );
  let availableChildren = $derived(
    allIssues.filter(
      (cand) =>
        cand.local_id !== issue.local_id &&
        !cand.is_pull_request &&
        !subtaskLinks.some((l) => l.child_issue_local_id === cand.local_id),
    ),
  );
  let issueRepo = $derived(repositories.find((r) => r.local_id === issue.repository_local_id) ?? null);
  let ancestorChain = $derived.by(() => {
    const chain: IssueRecord[] = [];
    const seen = new Set<string>([issue.local_id]);
    let curId = issue.local_id;
    for (let i = 0; i < 6; i += 1) {
      const parentRel = relationships.find((r) => r.child_issue_local_id === curId);
      if (!parentRel || seen.has(parentRel.parent_issue_local_id)) break;
      const parent = allIssues.find((it) => it.local_id === parentRel.parent_issue_local_id);
      if (!parent) break;
      seen.add(parent.local_id);
      chain.unshift(parent);
      curId = parent.local_id;
    }
    return chain;
  });
  let issueComments = $derived(comments.filter((c) => c.issue_local_id === issue.local_id));

  function saveEdits() {
    onUpdate({
      title: title.trim() || issue.title,
      body,
      label_names: labels.split(',').map((s) => s.trim()).filter(Boolean),
    });
  }

  function submitComment(e: Event) {
    e.preventDefault();
    if (!commentDraft.trim()) return;
    onAddComment(commentDraft.trim());
    commentDraft = '';
  }

  function addSubtask() {
    if (!subtaskCandidate) return;
    onLinkSubtask(subtaskCandidate);
    subtaskCandidate = '';
  }

  function submitNewSubtask(e: Event) {
    e.preventDefault();
    if (!newSubtaskTitle.trim()) return;
    onCreateSubtask(newSubtaskTitle.trim());
    newSubtaskTitle = '';
  }
</script>

{#snippet panelBody()}
  <div
    class="flex h-full flex-col"
    style="background: var(--surface); {mode === 'docked' ? 'border-left: 1px solid var(--border);' : ''}"
  >
    <!-- Path Control Breadcrumb: Repo > Parent Epic > Current -->
    <div
      class="flex items-center justify-between gap-2 px-4 py-2.5"
      style="border-bottom: 1px solid var(--border); background: var(--surface-subtle);"
    >
      <nav aria-label="Issue hierarchy breadcrumb" class="muted flex min-w-0 flex-1 flex-wrap items-center gap-1 text-xs">
        {#if issueRepo}
          <button
            type="button"
            class="inline-flex items-center gap-1 font-medium hover:underline"
            style="color: var(--accent-link);"
            onclick={() => onSelectRepo(issueRepo.local_id)}
          >
            <Icon name="repo" size={12} />
            {issueRepo.full_name}
          </button>
        {/if}
        {#each ancestorChain as anc (anc.local_id)}
          <Icon name="chevron-right" size={12} />
          <button
            type="button"
            class="max-w-36 truncate hover:underline"
            style="color: var(--accent-link);"
            onclick={() => onNavigateIssue(anc.local_id)}
          >
            {anc.number ? `#${anc.number}` : 'local'} {anc.title}
          </button>
        {/each}
        <Icon name="chevron-right" size={12} />
        <span class="tabular font-mono font-medium" style="color: var(--text);">
          {issue.number ? `#${issue.number}` : 'pending'}
        </span>
      </nav>

      <div class="flex shrink-0 items-center gap-1.5">
        <button
          type="button"
          class="btn !min-h-7 !px-2.5 !py-1 text-xs"
          onclick={() => onUpdate({ state: issue.state === 'open' ? 'closed' : 'open' })}
        >
          {#if issue.state === 'open'}
            <Icon name="check-circle" size={13} />
            Close
          {:else}
            <Icon name="circle-dot" size={13} />
            Reopen
          {/if}
        </button>
        <button
          type="button"
          class="icon-btn"
          onclick={onClose}
          title="Close inspector"
          aria-label="Close panel"
        >
          <Icon name="close" size={15} />
        </button>
      </div>
    </div>

    <!-- Status line -->
    <div class="flex flex-wrap items-center gap-2 px-4 pt-3">
      <span
        class="badge"
        style={issue.state === 'open'
          ? 'background: var(--ok-soft); color: var(--ok);'
          : 'background: var(--surface-muted); color: var(--done);'}
      >
        <Icon name={issue.state === 'open' ? 'circle-dot' : 'check-circle'} size={11} />
        {issue.state}
      </span>

      {#if issue.sync_state !== 'synced'}
        <span
          class="badge"
          style={issue.sync_state === 'conflict' || issue.sync_state === 'error'
            ? 'background: var(--danger-soft); color: var(--danger);'
            : 'background: var(--warn-soft); color: var(--warn);'}
        >
          {issue.sync_state}
        </span>
      {:else}
        <span class="muted inline-flex items-center gap-1 text-[11px]">
          <span class="h-1.5 w-1.5 rounded-full" style="background: var(--sync-ok);"></span>
          Synced
        </span>
      {/if}
    </div>

    <div class="scroll-thin flex-1 space-y-5 overflow-y-auto px-4 pb-6 pt-3">
      <!-- Editable issue fields -->
      <div class="space-y-3">
        <div>
          <label class="muted text-[11px] font-semibold uppercase tracking-wide" for="edit-title">Title</label>
          <input id="edit-title" class="input mt-1 text-sm font-semibold" bind:value={title} />
        </div>
        <div>
          <label class="muted text-[11px] font-semibold uppercase tracking-wide" for="edit-body">Description</label>
          <textarea id="edit-body" class="input mt-1 min-h-24 text-[13px] leading-relaxed" bind:value={body}></textarea>
        </div>
        <div>
          <label class="muted text-[11px] font-semibold uppercase tracking-wide" for="edit-labels">Labels</label>
          <input id="edit-labels" class="input mt-1 text-xs" placeholder="comma-separated" bind:value={labels} />
        </div>
        <div class="flex justify-end">
          <button class="btn btn-primary text-xs" onclick={saveEdits}>Save changes</button>
        </div>
      </div>

      <!-- Subparts section with progress bar -->
      <section class="border-t pt-4" style="border-color: var(--border);">
        <div class="flex items-center justify-between gap-2">
          <h4 class="muted inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide">
            <Icon name="epic" size={13} />
            Subparts ({subtaskItems.length})
          </h4>
          {#if subtaskItems.length > 0}
            <div class="flex items-center gap-2">
              <div class="progress-mini w-16" aria-hidden="true">
                <span style="width: {subtaskPct}%;"></span>
              </div>
              <span class="muted tabular text-[11px] font-medium">{closedSubtaskCount}/{subtaskItems.length} done</span>
            </div>
          {/if}
        </div>

        {#if subtaskItems.length > 0}
          <div class="mt-2.5 overflow-hidden rounded-lg border" style="border-color: var(--border);">
            {#each subtaskItems as child (child.local_id)}
              <button
                type="button"
                class="flex w-full items-center justify-between gap-2 px-3 py-2 text-left text-xs transition-colors hover:opacity-90"
                style="border-bottom: 1px solid var(--border); background: var(--surface-subtle);"
                onclick={() => onNavigateIssue(child.local_id)}
              >
                <span class="flex min-w-0 items-center gap-2">
                  <span style="color: {child.state === 'closed' ? 'var(--done)' : 'var(--sync-ok)'};">
                    <Icon name={child.state === 'closed' ? 'check-circle' : 'circle-dot'} size={13} />
                  </span>
                  <span class="muted tabular shrink-0 font-mono">{child.number ? `#${child.number}` : 'local'}</span>
                  <span class="truncate font-medium">{child.title}</span>
                </span>
                <span class="muted shrink-0">
                  <Icon name="chevron-right" size={13} />
                </span>
              </button>
            {/each}
          </div>
        {/if}

        <form class="mt-2.5 flex gap-2" onsubmit={submitNewSubtask}>
          <input class="input text-xs" placeholder="Create new subpart in this repo..." bind:value={newSubtaskTitle} />
          <button type="submit" class="btn btn-primary shrink-0 text-xs" disabled={!newSubtaskTitle.trim()}>
            <Icon name="plus" size={13} />
            Add
          </button>
        </form>

        {#if availableChildren.length > 0}
          <div class="mt-2 flex gap-2">
            <select class="input text-xs" bind:value={subtaskCandidate}>
              <option value="">Link existing issue as subpart...</option>
              {#each availableChildren as cand}
                <option value={cand.local_id}>{cand.number ? `#${cand.number}` : 'local'} {cand.title}</option>
              {/each}
            </select>
            <button class="btn shrink-0 text-xs" onclick={addSubtask} disabled={!subtaskCandidate}>Link</button>
          </div>
        {/if}
      </section>

      <!-- Comments timeline -->
      <section class="border-t pt-4" style="border-color: var(--border);">
        <h4 class="muted inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wide">
          <Icon name="comment" size={13} />
          Comments ({issueComments.length})
        </h4>
        <div class="mt-2.5 space-y-2">
          {#each issueComments as c (c.local_id)}
            <div class="rounded-lg border p-3" style="border-color: var(--border); background: var(--surface-subtle);">
              <div class="flex items-center justify-between text-xs">
                <strong>@{c.author_login}</strong>
                {#if c.sync_state !== 'synced'}
                  <span class="badge" style="background: var(--warn-soft); color: var(--warn);">{c.sync_state}</span>
                {:else}
                  <span class="muted text-[11px]">{new Date(c.created_at).toLocaleDateString()}</span>
                {/if}
              </div>
              <p class="mt-1.5 whitespace-pre-wrap text-[12.5px] leading-relaxed">{c.body}</p>
            </div>
          {:else}
            <p class="muted text-xs">No comments yet. Replies work offline and queue automatically.</p>
          {/each}
        </div>
        <form class="mt-3 space-y-2" onsubmit={submitComment}>
          <textarea
            class="input min-h-16 text-xs"
            placeholder="Write a comment (works offline, depends on issue sync)..."
            bind:value={commentDraft}
          ></textarea>
          <div class="flex justify-end">
            <button type="submit" class="btn btn-primary text-xs" disabled={!commentDraft.trim()}>
              Post comment
            </button>
          </div>
        </form>
      </section>
    </div>
  </div>
{/snippet}

{#if mode === 'docked'}
  <aside class="h-full w-[420px] shrink-0 xl:w-[460px]" aria-label="Issue inspector">
    {@render panelBody()}
  </aside>
{:else}
  <div class="fixed inset-0 z-40 flex justify-end bg-black/40 backdrop-blur-[2px]">
    <div class="h-full w-full max-w-lg shadow-2xl">
      {@render panelBody()}
    </div>
  </div>
{/if}
