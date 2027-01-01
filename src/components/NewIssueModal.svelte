<script lang="ts">
  import type { RepositoryRecord } from '../storage/types';

  let {
    repositories,
    initialRepoId = '',
    onCreate,
    onClose,
  }: {
    repositories: RepositoryRecord[];
    initialRepoId?: string;
    onCreate: (args: {
      repositoryLocalId: string;
      title: string;
      body: string;
      labelNames: string[];
      assigneeLogins: string[];
    }) => void;
    onClose: () => void;
  } = $props();

  let repoId = $state('');

  $effect(() => {
    if (!repoId) {
      repoId = initialRepoId || repositories[0]?.local_id || '';
    }
  });
  let title = $state('');
  let body = $state('');
  let labels = $state('');
  let assignees = $state('');

  function submit(e: Event) {
    e.preventDefault();
    if (!title.trim() || !repoId) return;
    onCreate({
      repositoryLocalId: repoId,
      title: title.trim(),
      body: body.trim(),
      labelNames: labels.split(',').map((s) => s.trim()).filter(Boolean),
      assigneeLogins: assignees.split(',').map((s) => s.trim()).filter(Boolean),
    });
    onClose();
  }
</script>

<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs">
  <form class="card w-full max-w-lg p-5" onsubmit={submit}>
    <div class="flex items-center justify-between">
      <h3 class="text-base font-semibold">New issue (offline-first)</h3>
      <button type="button" class="btn text-xs" onclick={onClose}>Close</button>
    </div>
    <p class="muted mt-1 text-xs">
      Saved immediately to local storage with a client UUID and queued in the persistent outbox.
    </p>

    <div class="mt-4 space-y-3">
      <div>
        <label class="muted text-xs font-medium" for="new-issue-repo">Repository</label>
        <select id="new-issue-repo" class="input mt-1" bind:value={repoId}>
          {#each repositories as repo}
            <option value={repo.local_id}>{repo.full_name}</option>
          {/each}
        </select>
      </div>
      <div>
        <label class="muted text-xs font-medium" for="new-issue-title">Title</label>
        <input id="new-issue-title" class="input mt-1" placeholder="Short, clear task title" bind:value={title} required />
      </div>
      <div>
        <label class="muted text-xs font-medium" for="new-issue-body">Description</label>
        <textarea id="new-issue-body" class="input mt-1 min-h-24" placeholder="Details, acceptance criteria..." bind:value={body}></textarea>
      </div>
      <div class="grid gap-3 sm:grid-cols-2">
        <div>
          <label class="muted text-xs font-medium" for="new-issue-labels">Labels (comma-separated)</label>
          <input id="new-issue-labels" class="input mt-1" placeholder="priority:p0, area:sync" bind:value={labels} />
        </div>
        <div>
          <label class="muted text-xs font-medium" for="new-issue-assignees">Assignees (logins)</label>
          <input id="new-issue-assignees" class="input mt-1" placeholder="Satrajeeth" bind:value={assignees} />
        </div>
      </div>
    </div>

    <div class="mt-5 flex justify-end gap-2">
      <button type="button" class="btn" onclick={onClose}>Cancel</button>
      <button type="submit" class="btn btn-primary" disabled={!title.trim() || !repoId}>Create locally & queue</button>
    </div>
  </form>
</div>
