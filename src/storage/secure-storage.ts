/**
 * Cross-platform secret storage:
 *  - Native (macOS Keychain, Android Keystore, iOS Keychain): Tauri Rust command `secret_*`
 *  - Web / PWA: sessionStorage by default (or localStorage only when user explicitly opts in)
 *  - Tests / Node: in-memory fallback
 */
export interface SecureSecretStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, persistent?: boolean): Promise<void>;
  remove(key: string): Promise<void>;
}

interface TauriInternals {
  invoke: (cmd: string, args?: Record<string, unknown>) => Promise<unknown>;
}

function getTauriInvoke(): TauriInternals['invoke'] | null {
  const g = globalThis as unknown as { __TAURI_INTERNALS__?: TauriInternals };
  return typeof g.__TAURI_INTERNALS__?.invoke === 'function' ? g.__TAURI_INTERNALS__.invoke : null;
}

export class MemorySecretStore implements SecureSecretStore {
  private map = new Map<string, string>();
  async get(key: string): Promise<string | null> {
    return this.map.get(key) ?? null;
  }
  async set(key: string, value: string): Promise<void> {
    this.map.set(key, value);
  }
  async remove(key: string): Promise<void> {
    this.map.delete(key);
  }
}

export class TauriKeychainSecretStore implements SecureSecretStore {
  constructor(private readonly invoke: TauriInternals['invoke']) {}
  async get(key: string): Promise<string | null> {
    const val = (await this.invoke('secret_get', { key })) as string | null;
    return val ?? null;
  }
  async set(key: string, value: string): Promise<void> {
    await this.invoke('secret_set', { key, value });
  }
  async remove(key: string): Promise<void> {
    await this.invoke('secret_delete', { key });
  }
}

export class WebSecretStore implements SecureSecretStore {
  private readonly prefix = 'veylo.secret.';

  private storage(persistent = false): Storage | null {
    if (typeof globalThis === 'undefined') return null;
    try {
      return persistent ? globalThis.localStorage : globalThis.sessionStorage;
    } catch {
      return null;
    }
  }

  async get(key: string): Promise<string | null> {
    const session = this.storage(false)?.getItem(this.prefix + key);
    if (session) return session;
    return this.storage(true)?.getItem(this.prefix + key) ?? null;
  }

  async set(key: string, value: string, persistent = false): Promise<void> {
    const store = this.storage(persistent);
    const other = this.storage(!persistent);
    other?.removeItem(this.prefix + key);
    if (store) {
      store.setItem(this.prefix + key, value);
    }
  }

  async remove(key: string): Promise<void> {
    this.storage(false)?.removeItem(this.prefix + key);
    this.storage(true)?.removeItem(this.prefix + key);
  }
}

export function createSecureSecretStore(): SecureSecretStore {
  const invoke = getTauriInvoke();
  if (invoke) {
    return new TauriKeychainSecretStore(invoke);
  }
  if (typeof globalThis !== 'undefined' && 'sessionStorage' in globalThis) {
    return new WebSecretStore();
  }
  return new MemorySecretStore();
}
