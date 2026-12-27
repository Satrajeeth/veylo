import type { StorageAdapter } from './interface';
import { DexieStorageAdapter } from './indexeddb';
import { createTauriSqliteDriver, SqliteStorageAdapter } from './sqlite';

export function isTauriRuntime(): boolean {
  return (
    typeof globalThis !== 'undefined' &&
    typeof (globalThis as unknown as { __TAURI_INTERNALS__?: { invoke?: unknown } }).__TAURI_INTERNALS__
      ?.invoke === 'function'
  );
}

export async function createPlatformStorage(): Promise<StorageAdapter> {
  if (isTauriRuntime()) {
    const adapter = new SqliteStorageAdapter(createTauriSqliteDriver('sqlite:veylo.db'));
    await adapter.init();
    return adapter;
  }
  const adapter = new DexieStorageAdapter('veylo_local_v1');
  await adapter.init();
  return adapter;
}

export async function requestPersistentWebStorage(): Promise<{
  supported: boolean;
  persisted: boolean;
}> {
  if (
    typeof navigator === 'undefined' ||
    !navigator.storage ||
    typeof navigator.storage.persist !== 'function'
  ) {
    return { supported: false, persisted: false };
  }
  try {
    const already = await navigator.storage.persisted?.();
    if (already) return { supported: true, persisted: true };
    const granted = await navigator.storage.persist();
    return { supported: true, persisted: granted };
  } catch {
    return { supported: true, persisted: false };
  }
}
