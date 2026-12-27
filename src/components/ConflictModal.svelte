<script lang="ts">
  import type { SyncConflictRecord } from '../storage/types';

  let {
    conflict,
    onResolve,
    onClose,
  }: {
    conflict: SyncConflictRecord;
    onResolve: (resolution: 'keep_local' | 'accept_remote' | 'manual_merge', manualValue?: unknown) => void;
    onClose: () => void;
  } = $props();

  let manualText = $state('');

  $effect(() => {
    manualText =
      typeof conflict.local_value === 'string'
        ? conflict.local_value
        : JSON.stringify(conflict.local_value ?? '', null, 2);
  });

  function formatVal(v: unknown): string {
    if (v === null || v === undefined) return '(empty)';
    return typeof v === 'string' ? v : JSON.stringify(v, null, 2);
  }

  function submitManual() {
    let parsed: unknown = manualText;
    if (typeof conflict.local_value !== 'string') {
      try {
        parsed = JSON.parse(manualText);
      } catch {
        parsed = manualText;
      }
    }
    onResolve('manual_merge', parsed);
  }
</script>

<div class="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4 backdrop-blur-xs">
  <div class="card w-full max-w-2xl p-5">
    <div class="flex items-start justify-between gap-3">
      <div>
        <h3 class="text-base font-semibold">Resolve sync conflict</h3>
        <p class="muted mt-0.5 text-xs">
          {conflict.entity_type} · field <strong>{conflict.field_name}</strong> · reason: {conflict.reason}
        </p>
      </div>
      <button class="btn text-xs" onclick={onClose}>Close</button>
    </div>

    <div class="mt-4 grid gap-3 sm:grid-cols-3">
      <div class="rounded-lg border p-3" style="border-color: var(--border); background: var(--surface-muted);">
        <div class="muted text-xs font-semibold uppercase">Base (Original)</div>
        <pre class="mt-1 whitespace-pre-wrap break-words text-xs">{formatVal(conflict.base_value)}</pre>
      </div>
      <div class="rounded-lg border p-3" style="border-color: var(--accent); background: var(--accent-soft);">
        <div class="text-xs font-semibold uppercase" style="color: var(--accent-text);">Your Offline Edit</div>
        <pre class="mt-1 whitespace-pre-wrap break-words text-xs">{formatVal(conflict.local_value)}</pre>
      </div>
      <div class="rounded-lg border p-3" style="border-color: var(--warn); background: var(--warn-soft);">
        <div class="text-xs font-semibold uppercase" style="color: var(--warn);">GitHub Remote</div>
        <pre class="mt-1 whitespace-pre-wrap break-words text-xs">{formatVal(conflict.remote_value)}</pre>
      </div>
    </div>

    <div class="mt-4">
      <label class="muted text-xs font-medium" for="manual-merge-input">Manual merge value (optional)</label>
      <textarea
        id="manual-merge-input"
        class="input mt-1 min-h-20 font-mono text-xs"
        bind:value={manualText}
      ></textarea>
    </div>

    <div class="mt-4 flex flex-wrap justify-end gap-2">
      <button class="btn" onclick={() => onResolve('accept_remote')}>Accept Remote</button>
      <button class="btn" onclick={submitManual}>Save Manual Merge</button>
      <button class="btn btn-primary" onclick={() => onResolve('keep_local')}>Keep Mine</button>
    </div>
  </div>
</div>
