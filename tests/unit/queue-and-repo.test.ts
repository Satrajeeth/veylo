import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { DexieStorageAdapter } from '../../src/storage/indexeddb';
import { VeyloRepository } from '../../src/storage/repositories';
import { computeBackoffMs, OutboxQueueEngine } from '../../src/core/queue/engine';
import { createId, nowIso } from '../../src/core/utils/uuid';

describe('outbox queue & transactional repository', () => {
  it('coalesces repeated offline status edits while preserving original base_remote_value', async () => {
    const storage = new DexieStorageAdapter(`veylo_q_${createId()}`);
    await storage.init();
    const repo = new VeyloRepository(storage);
    const ts = nowIso();
    const accId = createId();
    const projId = createId();
    const itemId = createId();

    await storage.put('project_items', {
      local_id: itemId,
      remote_id: 'item-1',
      account_id: accId,
      remote_updated_at: ts,
      local_updated_at: ts,
      sync_state: 'synced',
      project_local_id: projId,
      content_type: 'ISSUE',
      issue_local_id: null,
      title: 'Move me 5 times',
      body: null,
      status: 'Todo',
      priority: 'P1',
      position: 0,
    });

    for (const nextStatus of ['In Progress', 'Review', 'Todo', 'Blocked', 'Done']) {
      await repo.updateProjectItemStatus({
        accountId: accId,
        provider: 'github',
        projectItemLocalId: itemId,
        status: nextStatus,
      });
    }

    const ops = await storage.getAll('outbox_operations', accId);
    expect(ops).toHaveLength(1);
    expect(ops[0].payload.status).toBe('Done');
    expect(ops[0].base_remote_value).toBe('Todo');
    await storage.close();
  });

  it('tracks depends_on for comment added to offline-created issue & recovers IN_FLIGHT ops', async () => {
    const storage = new DexieStorageAdapter(`veylo_dep_${createId()}`);
    await storage.init();
    const repo = new VeyloRepository(storage);
    const queue = new OutboxQueueEngine(storage);
    const ts = nowIso();
    const accId = createId();
    const repoId = createId();

    await storage.put('repositories', {
      local_id: repoId,
      remote_id: 'r1',
      account_id: accId,
      remote_updated_at: ts,
      local_updated_at: ts,
      sync_state: 'synced',
      owner: 'dev',
      name: 'veylo',
      full_name: 'dev/veylo',
      description: null,
      is_private: false,
      default_branch: 'main',
      selected_for_sync: true,
      open_issues_count: 0,
      etag: null,
    });

    const { issue, operation: createOp } = await repo.createIssue({
      accountId: accId,
      provider: 'github',
      repositoryLocalId: repoId,
      title: 'New offline issue',
    });

    const { operation: commentOp } = await repo.addComment({
      accountId: accId,
      provider: 'github',
      issueLocalId: issue.local_id,
      authorLogin: 'dev',
      body: 'Follow-up offline comment',
    });

    expect(commentOp.depends_on).toEqual([createOp.operation_id]);

    // Only CREATE_ISSUE is ready initially
    let ready = await queue.getReadyOperations(accId);
    expect(ready.map((o) => o.operation_id)).toEqual([createOp.operation_id]);

    // Crash recovery test
    await queue.markInFlight(createOp.operation_id);
    expect(await repo.recoverInFlightOperations(accId)).toBe(1);
    const recovered = await storage.get('outbox_operations', createOp.operation_id);
    expect(recovered?.state).toBe('PENDING');

    // Once parent syncs, comment becomes ready
    await queue.markSynced(createOp.operation_id);
    ready = await queue.getReadyOperations(accId);
    expect(ready.map((o) => o.operation_id)).toEqual([commentOp.operation_id]);

    // Exponential backoff grows cleanly
    expect(computeBackoffMs(3, 1000, 60_000, 0)).toBe(4000);
    await storage.close();
  });
});
