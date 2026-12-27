export type ThreeWayOutcome =
  | { action: 'push_local'; mergedValue: unknown }
  | { action: 'accept_remote'; mergedValue: unknown }
  | { action: 'auto_merge'; mergedValue: Record<string, unknown>; remoteFieldsChanged: string[]; localFieldsChanged: string[] }
  | { action: 'mark_synced'; mergedValue: unknown }
  | { action: 'conflict'; fieldName: string; reason: 'same_field_diverged' | 'remote_deleted' | 'permission_revoked'; baseValue: unknown; localValue: unknown; remoteValue: unknown };

function deepEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((v, idx) => deepEqual(v, b[idx]));
  }
  const ak = Object.keys(a as Record<string, unknown>).sort();
  const bk = Object.keys(b as Record<string, unknown>).sort();
  if (ak.length !== bk.length) return false;
  return ak.every((k, i) => k === bk[i] && deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

/**
 * Three-way comparison for a single scalar/array field (e.g., project item `status`).
 */
export function resolveScalarThreeWay(args: {
  fieldName: string;
  base: unknown;
  local: unknown;
  remote: unknown;
  remoteDeleted?: boolean;
  permissionRevoked?: boolean;
}): ThreeWayOutcome {
  if (args.permissionRevoked) {
    return {
      action: 'conflict',
      fieldName: args.fieldName,
      reason: 'permission_revoked',
      baseValue: args.base,
      localValue: args.local,
      remoteValue: args.remote,
    };
  }
  if (args.remoteDeleted) {
    return {
      action: 'conflict',
      fieldName: args.fieldName,
      reason: 'remote_deleted',
      baseValue: args.base,
      localValue: args.local,
      remoteValue: null,
    };
  }

  const localChanged = !deepEqual(args.local, args.base);
  const remoteChanged = !deepEqual(args.remote, args.base);

  if (!localChanged && !remoteChanged) {
    return { action: 'mark_synced', mergedValue: args.remote };
  }
  if (localChanged && !remoteChanged) {
    return { action: 'push_local', mergedValue: args.local };
  }
  if (!localChanged && remoteChanged) {
    return { action: 'accept_remote', mergedValue: args.remote };
  }
  if (deepEqual(args.local, args.remote)) {
    return { action: 'mark_synced', mergedValue: args.local };
  }
  return {
    action: 'conflict',
    fieldName: args.fieldName,
    reason: 'same_field_diverged',
    baseValue: args.base,
    localValue: args.local,
    remoteValue: args.remote,
  };
}

/**
 * Three-way comparison for structured objects (e.g., issue title/body/state/labels/assignees).
 * Auto-merges when different fields changed; flags a conflict only when the SAME field diverged.
 */
export function resolveObjectThreeWay(args: {
  base: Record<string, unknown>;
  localPatch: Record<string, unknown>;
  remote: Record<string, unknown>;
  remoteDeleted?: boolean;
  permissionRevoked?: boolean;
}): ThreeWayOutcome {
  if (args.permissionRevoked) {
    return {
      action: 'conflict',
      fieldName: Object.keys(args.localPatch)[0] ?? 'record',
      reason: 'permission_revoked',
      baseValue: args.base,
      localValue: args.localPatch,
      remoteValue: args.remote,
    };
  }
  if (args.remoteDeleted) {
    return {
      action: 'conflict',
      fieldName: Object.keys(args.localPatch)[0] ?? 'record',
      reason: 'remote_deleted',
      baseValue: args.base,
      localValue: args.localPatch,
      remoteValue: null,
    };
  }

  const localFieldsChanged: string[] = [];
  const remoteFieldsChanged: string[] = [];
  const merged: Record<string, unknown> = { ...args.remote };

  for (const field of Object.keys(args.localPatch)) {
    const baseVal = args.base[field];
    const localVal = args.localPatch[field];
    const remoteVal = args.remote[field];

    const outcome = resolveScalarThreeWay({
      fieldName: field,
      base: baseVal,
      local: localVal,
      remote: remoteVal,
    });

    if (outcome.action === 'conflict') {
      return outcome;
    }
    if (outcome.action === 'push_local') {
      localFieldsChanged.push(field);
      merged[field] = localVal;
    } else if (outcome.action === 'accept_remote') {
      remoteFieldsChanged.push(field);
      merged[field] = remoteVal;
    } else if (outcome.action === 'mark_synced') {
      merged[field] = remoteVal;
    }
  }

  // Track other remote fields that changed outside localPatch
  for (const field of Object.keys(args.remote)) {
    if (field in args.localPatch) continue;
    if (field in args.base && !deepEqual(args.remote[field], args.base[field])) {
      remoteFieldsChanged.push(field);
    }
  }

  if (localFieldsChanged.length === 0 && remoteFieldsChanged.length === 0) {
    return { action: 'mark_synced', mergedValue: merged };
  }
  if (localFieldsChanged.length === 0 && remoteFieldsChanged.length > 0) {
    return { action: 'accept_remote', mergedValue: merged };
  }
  if (localFieldsChanged.length > 0 && remoteFieldsChanged.length === 0) {
    return { action: 'push_local', mergedValue: merged };
  }
  return {
    action: 'auto_merge',
    mergedValue: merged,
    localFieldsChanged,
    remoteFieldsChanged,
  };
}
