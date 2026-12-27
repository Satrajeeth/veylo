export type ConnectivityState = 'online' | 'offline' | 'unknown';

export interface ConnectivityMonitorOptions {
  reachabilityUrl?: string;
  probeTimeoutMs?: number;
  fetchImpl?: typeof fetch;
  /** Initial state override (useful in tests or SSR) */
  initialState?: ConnectivityState;
}

/**
 * Monitors connectivity using browser/OS online/offline events combined with
 * a lightweight reachability probe so captive portals / dead Wi-Fi don't waste API calls.
 */
export class ConnectivityMonitor {
  private state: ConnectivityState;
  private listeners = new Set<(state: ConnectivityState) => void>();
  private cleanupFns: (() => void)[] = [];
  private readonly fetchImpl: typeof fetch;
  private readonly reachabilityUrl: string;
  private readonly probeTimeoutMs: number;

  constructor(options: ConnectivityMonitorOptions = {}) {
    this.fetchImpl = options.fetchImpl ?? globalThis.fetch.bind(globalThis);
    this.reachabilityUrl = options.reachabilityUrl ?? 'https://api.github.com/zen';
    this.probeTimeoutMs = options.probeTimeoutMs ?? 4000;
    this.state =
      options.initialState ??
      (typeof navigator !== 'undefined' && typeof navigator.onLine === 'boolean'
        ? navigator.onLine
          ? 'online'
          : 'offline'
        : 'unknown');
  }

  getState(): ConnectivityState {
    return this.state;
  }

  isOnline(): boolean {
    return this.state === 'online';
  }

  setState(next: ConnectivityState): void {
    if (next === this.state) return;
    this.state = next;
    for (const fn of this.listeners) {
      fn(next);
    }
  }

  subscribe(listener: (state: ConnectivityState) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  start(): void {
    if (typeof window === 'undefined') return;
    const onOnline = () => {
      void this.probe();
    };
    const onOffline = () => {
      this.setState('offline');
    };
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    this.cleanupFns.push(() => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    });
  }

  stop(): void {
    for (const fn of this.cleanupFns) fn();
    this.cleanupFns = [];
  }

  async probe(): Promise<boolean> {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
      this.setState('offline');
      return false;
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.probeTimeoutMs);
    try {
      const res = await this.fetchImpl(this.reachabilityUrl, {
        method: 'GET',
        signal: controller.signal,
      });
      const reachable = res.status < 500;
      this.setState(reachable ? 'online' : 'offline');
      return reachable;
    } catch {
      this.setState('offline');
      return false;
    } finally {
      clearTimeout(timer);
    }
  }
}
