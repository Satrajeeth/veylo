<script lang="ts">
  import type { CommentRecord, IssueRecord, IssueRelationshipRecord } from '../storage/types';

  let {
    issue,
    allIssues,
    comments,
    relationships,
    onUpdate,
    onAddComment,
    onLinkSubtask,
    onClose,
  }: {
    issue: IssueRecord;
    allIssues: IssueRecord[];
    comments: CommentRecord[];
    relationships: IssueRelationshipRecord[];
    onUpdate: (patch: Partial<Pick<IssueRecord, 'title' | 'body' | 'state' | 'label_names' | 'assignee_logins'>>) => void;
    onAddComment: (body: string) => void;
    onLinkSubtask: (childIssueId: string) => void;
    onClose: () => void;
  } = $props();

  let title = $state('');
  let body = $state('');
  let labels = $state('');
  let commentDraft = $state('');
  let subtaskCandidate = $state('');

  $effect(() => {
    title = issue.title;
    body = issue.body;
    labels = issue.label_names.join(', ');
  });

  let issueComments = $derived(comments.filter((c) => c.issue_local_id === issue.local_id));
  let subtaskItems = $derived(
    relationships
      .filter((r) => r.parent_issue_local_id === issue.local_id)
      .map((r) => allIssues.find((i) => i.local_id === r.child_issue_local_id))
      .filter((x): x is IssueRecord => Boolean(x)),
  );
  let subtaskLinks = $derived(relationships.filter((r) => r.parent_issue_local_id === issue.local_id));
  let availableChildren = $derived(
    allIssues.filter(
      (cand) =>
        cand.local_id !== issue.local_id &&
        !subtaskLinks.some((l) => l.child_issue_local_id === cand.local_id),
    ),
  );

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
</script>

<div class="fixed inset-0 z-40 flex justify-end bg-black/40 backdrop-blur-xs">
  <div class="flex h-full w-full max-w-xl flex-col border-l p-5 shadow-2xl" style="background: var(--surface); border-color: var(--border);">
    <div class="flex items-start justify-between gap-2 border-b pb-3" style="border-color: var(--border);">
      <div class="flex flex-wrap items-center gap-2">
        <span class="muted font-mono text-xs">{issue.number ? `#${issue.number}` : 'pending-id'}</span>
        <span
          class="badge"
          style={issue.state === 'open'
            ? 'background: var(--ok-soft); color: var(--ok);'
            : 'background: var(--surface-muted); color: var(--text-muted);'}
        >
          {issue.state}
        </span>
        <span
          class="badge"
          style={issue.sync_state === 'synced'
            ? 'background: var(--surface-muted); color: var(--text-muted);'
            : issue.sync_state === 'conflict'
              ? 'background: var(--danger-soft); color: var(--danger);'
              : 'background: var(--warn-soft); color: var(--warn);'}
        >
          {issue.sync_state}
        </span>
      </div>
      <div class="flex gap-2">
        <button
          class="btn text-xs"
          onclick={() => onUpdate({ state: issue.state === 'open' ? 'closed' : 'open' })}
        >
          {issue.state === 'open' ? 'Close' : 'Reopen'}
        </button>
        <button class="btn text-xs" onclick={onClose}>Close panel</button>
      </div>
    </div>

    <div class="scroll-thin mt-4 flex-1 space-y-5 overflow-y-auto pr-1">
      <div class="space-y-3">
        <div>
          <label class="muted text-xs font-medium" for="edit-title">Title</label>
          <input id="edit-title" class="input mt-1 font-medium" bind:value={title} />
        </div>
        <div>
          <label class="muted text-xs font-medium" for="edit-body">Body</label>
          <textarea id="edit-body" class="input mt-1 min-h-28 text-sm" bind:value={body}></textarea>
        </div>
        <div>
          <label class="muted text-xs font-medium" for="edit-labels">Labels</label>
          <input id="edit-labels" class="input mt-1 text-sm" bind:value={labels} />
        </div>
        <button class="btn btn-primary text-xs" onclick={saveEdits}>Save locally & queue update</button>
      </div>

      <section class="border-t pt-4" style="border-color: var(--border);">
        <h4 class="text-xs font-semibold uppercase tracking-wide muted">Subtasks ({subtaskLinks.length})</h4>
        <div class="mt-2 space-y-1.5">
          {#each subtaskItems as child (child.local_id)}
              <div class="flex items-center justify-between rounded-lg border px-2.5 py-1.5 text-xs" style="border-color: var(--border);">
                <span>{child.number ? `#${child.number}` : '•'} {child.title}</span>
                <span class="muted">{child.state}</span>
              </div>
          {/each}
        </div>
        {#if availableChildren.length > 0}
          <div class="mt-2 flex gap-2">
            <select class="input text-xs" bind:value={subtaskCandidate}>
              <option value="">Link existing issue as subtask...</option>
              {#each availableChildren as cand}
                <option value={cand.local_id}>{cand.number ? `#${cand.number}` : 'local'} {cand.title}</option>
              {/each}
            </select>
            <button class="btn text-xs" onclick={addSubtask} disabled={!subtaskCandidate}>Link</button>
          </div>
        {/if}
      </section>

      <section class="border-t pt-4" style="border-color: var(--border);">
        <h4 class="text-xs font-semibold uppercase tracking-wide muted">Comments ({issueComments.length})</h4>
        <div class="mt-2 space-y-2">
          {#each issueComments as c}
            <div class="rounded-lg border p-3 text-sm" style="border-color: var(--border); background: var(--surface-muted);">
              <div class="flex items-center justify-between text-xs">
                <strong>{c.author_login}</strong>
                <span class="muted">{c.sync_state}</span>
              </div>
              <p class="mt-1 whitespace-pre-wrap text-xs">{c.body}</p>
            </div>
          {:else}
            <p class="muted text-xs">No comments yet.</p>
          {/each}
        </div>
        <form class="mt-3 space-y-2" onsubmit={submitComment}>
          <textarea class="input min-h-16 text-xs" placeholder="Add a comment (works offline, depends on issue sync)..." bind:value={commentDraft}></textarea>
          <button type="submit" class="btn btn-primary text-xs" disabled={!commentDraft.trim()}>Post comment</button>
        </form>
      </section>
    </div>
  </div>
</div>
