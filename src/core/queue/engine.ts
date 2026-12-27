import type { StorageAdapter } from '../../storage/interface';
import type { OutboxOperationRecord } from '../../storage/types';
import { nowIso } from '../utils/uuid';
import { redactString } from '../security/redact';

export const DEFAULT_MAX_RETRIES = 6;

export function computeBackoffMs(retryCount: number, baseMs = 2000, maxMs = 5 * 60 * 1000, jitterRatio = 0.2): number {
  const exp = Math.min(maxMs, baseMs * Math.pow(2, Math.max(0, retryCount - 1)));
  const jitter = exp * jitterRatio * (Math.random() * 2 - 1);
  return Math.max(250, Math.round(exp + jitter));
}

export class OutboxQueueEngine {
  constructor(
    private readonly storage: StorageAdapter,
    private readonly maxRetries = DEFAULT_MAX_RETRIES,
  ) {}

  async list(accountId: string): Promise<OutboxOperationRecord[]> {
    const ops = await this.storage.getAll('outbox_operations', accountId);
    return ops.sort((a, b) => a.created_at.localeCompare(b.created_at));
  }

  async getPendingCount(accountId: string): Promise<number> {
    const ops = await this.storage.query(
      'outbox_operations',
      (op) => op.state === 'PENDING' || op.state === 'IN_FLIGHT' || op.state === 'PAUSED' || op.state === 'FAILED',
      accountId,
    );
    return ops.length;
  }

  /**
   * Returns all PENDING operations whose `depends_on` predecessors are all SYNCED
   * and whose `next_retry_at` backoff window has elapsed, ordered oldest-first.
   */
  async getReadyOperations(accountId: string, nowMs = Date.now()): Promise<OutboxOperationRecord[]> {
    const all = await this.list(accountId);
    const byId = new Map(all.map((o) => [o.operation_id, o]));

    return all.filter((op) => {
      if (op.state !== 'PENDING') return false;
      if (op.next_retry_at && Date.parse(op.next_retry_at) > nowMs) return false;
      for (const depId of op.depends_on) {
        const dep = byId.get(depId);
        if (dep && dep.state !== 'SYNCED') {
          return false;
        }
      }
      return true;
    });
  }

  async markInFlight(operationId: string): Promise<OutboxOperationRecord | null> {
    return this.storage.transaction(async (tx) => {
      const op = await tx.get('outbox_operations', operationId);
      if (!op || op.state !== 'PENDING') return null;
      const updated: OutboxOperationRecord = { ...op, state: 'IN_FLIGHT', updated_at: nowIso() };
      await tx.put('outbox_operations', updated);
      return updated;
    });
  }

  async markSynced(operationId: string): Promise<void> {
    await this.storage.transaction(async (tx) => {
      const op = await tx.get('outbox_operations', operationId);
      if (!op) return;
      await tx.put('outbox_operations', {
        ...op,
        state: 'SYNCED',
        last_error: null,
        next_retry_at: null,
        updated_at: nowIso(),
      });
    });
  }

  async markConflict(operationId: string, reason: string): Promise<void> {
    await this.storage.transaction(async (tx) => {
      const op = await tx.get('outbox_operations', operationId);
      if (!op) return;
      await tx.put('outbox_operations', {
        ...op,
        state: 'CONFLICT',
        last_error: redactString(reason),
        updated_at: nowIso(),
      });
    });
  }

  async markPaused(operationId: string, reason: string): Promise<void> {
    await this.storage.transaction(async (tx) => {
      const op = await tx.get('outbox_operations', operationId);
      if (!op) return;
      await tx.put('outbox_operations', {
        ...op,
        state: 'PAUSED',
        last_error: redactString(reason),
        updated_at: nowIso(),
      });
    });
  }

  async scheduleRetry(operationId: string, error: string, overrideDelayMs?: number): Promise<OutboxOperationRecord | null> {
    return this.storage.transaction(async (tx) => {
      const op = await tx.get('outbox_operations', operationId);
      if (!op) return null;
      const retryCount = op.retry_count + 1;
      const exhausted = retryCount > this.maxRetries && overrideDelayMs === undefined;
      const delayMs = overrideDelayMs ?? computeBackoffMs(retryCount);
      const updated: OutboxOperationRecord = {
        ...op,
        state: exhausted ? 'FAILED' : 'PENDING',
        retry_count: retryCount,
        last_error: redactString(error),
        next_retry_at: exhausted ? null : new Date(Date.now() + delayMs).toISOString(),
        updated_at: nowIso(),
      };
      await tx.put('outbox_operations', updated);
      return updated;
    });
  }

  async retryNow(operationId: string): Promise<void> {
    await this.storage.transaction(async (tx) => {
      const op = await tx.get('outbox_operations', operationId);
      if (!op) return;
      await tx.put('outbox_operations', {
        ...op,
        state: 'PENDING',
        next_retry_at: null,
        retry_count: 0,
        last_error: null,
        updated_at: nowIso(),
      });
    });
  }

  async discard(operationId: string): Promise<void> {
    await this.storage.delete('outbox_operations', operationId);
  }

  async resumeAllPaused(accountId: string): Promise<number> {
    return this.storage.transaction(async (tx) => {
      const paused = await tx.query('outbox_operations', (o) => o.state === 'PAUSED', accountId);
      const ts = nowIso();
      for (const op of paused) {
        await tx.put('outbox_operations', {
          ...op,
          state: 'PENDING',
          next_retry_at: null,
          updated_at: ts,
        });
      }
      return paused.length;
    });
  }
}
