export function makeCreateOperation(work, baseCursor, source) {
  return { opId: crypto.randomUUID(), kind: 'create', ownerId: work.ownerId, workId: work.id, syncId: work.syncId,
    fingerprint: work.fingerprint, baseCursor, source };
}

// 不改写原数组；待删指纹优先于拉取的旧快照，其他账户保持原样。
export function mergeChanges(local, queue, changes, ownerId) {
  let result = local.map(w => ({ ...w }));
  const pendingDeletes = new Set(queue.filter(o => o.ownerId === ownerId && o.kind === 'delete').map(o => o.fingerprint));
  for (const change of changes) {
    const matches = result.filter(w => w.ownerId === ownerId && (w.fingerprint === change.fingerprint || w.syncId === change.syncId));
    if (change.kind === 'delete') {
      for (const work of matches) Object.assign(work, { deleted: true, blob: undefined, serverRevision: change.revision, syncState: 'synced' });
    } else if (!pendingDeletes.has(change.fingerprint)) {
      const work = matches.find(w => !w.deleted);
      const fields = { ...change.metadata, ownerId, fingerprint: change.fingerprint, syncId: change.syncId, canonicalId: change.syncId,
        time: change.createdAt, serverRevision: change.revision, deleted: false, syncState: 'synced' };
      if (work) { Object.assign(work, fields); for (const duplicate of matches) if (duplicate !== work) duplicate.deleted = true; }
      else result.push(fields);
    }
  }
  return result;
}
