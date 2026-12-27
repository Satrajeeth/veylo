import { describe, expect, it } from 'vitest';
import { resolveObjectThreeWay, resolveScalarThreeWay } from '../../src/core/conflicts/resolver';

describe('three-way conflict resolution matrix (all 7 scenarios)', () => {
  it('1. only local changed -> push local', () => {
    const res = resolveScalarThreeWay({ fieldName: 'status', base: 'Todo', local: 'In Progress', remote: 'Todo' });
    expect(res).toEqual({ action: 'push_local', mergedValue: 'In Progress' });
  });

  it('2. only remote changed -> accept remote', () => {
    const res = resolveScalarThreeWay({ fieldName: 'status', base: 'Todo', local: 'Todo', remote: 'Done' });
    expect(res).toEqual({ action: 'accept_remote', mergedValue: 'Done' });
  });

  it('3. different fields changed -> automatically merge', () => {
    const res = resolveObjectThreeWay({
      base: { title: 'Old title', body: 'Old body', state: 'open' },
      localPatch: { title: 'New local title' },
      remote: { title: 'Old title', body: 'New remote body', state: 'open' },
    });
    expect(res.action).toBe('auto_merge');
    if (res.action === 'auto_merge') {
      expect(res.mergedValue).toEqual({
        title: 'New local title',
        body: 'New remote body',
        state: 'open',
      });
      expect(res.localFieldsChanged).toEqual(['title']);
      expect(res.remoteFieldsChanged).toEqual(['body']);
    }
  });

  it('4. same field changed differently -> flag conflict', () => {
    const res = resolveScalarThreeWay({ fieldName: 'status', base: 'Todo', local: 'In Progress', remote: 'Done' });
    expect(res.action).toBe('conflict');
    if (res.action === 'conflict') {
      expect(res.reason).toBe('same_field_diverged');
      expect(res.baseValue).toBe('Todo');
      expect(res.localValue).toBe('In Progress');
      expect(res.remoteValue).toBe('Done');
    }
  });

  it('5. both changed to same value -> mark synchronized', () => {
    const res = resolveScalarThreeWay({ fieldName: 'status', base: 'Todo', local: 'Done', remote: 'Done' });
    expect(res).toEqual({ action: 'mark_synced', mergedValue: 'Done' });
  });

  it('6. remote deleted -> flag conflict', () => {
    const res = resolveScalarThreeWay({
      fieldName: 'issue',
      base: 'open',
      local: 'closed',
      remote: null,
      remoteDeleted: true,
    });
    expect(res.action).toBe('conflict');
    if (res.action === 'conflict') {
      expect(res.reason).toBe('remote_deleted');
    }
  });

  it('7. permission revoked -> flag conflict/paused', () => {
    const res = resolveScalarThreeWay({
      fieldName: 'status',
      base: 'Todo',
      local: 'Done',
      remote: 'Todo',
      permissionRevoked: true,
    });
    expect(res.action).toBe('conflict');
    if (res.action === 'conflict') {
      expect(res.reason).toBe('permission_revoked');
    }
  });
});
