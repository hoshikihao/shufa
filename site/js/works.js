import { fingerprintWork, imageDigest, workMetadata } from './work-data.js';
import { mergeChanges, makeCreateOperation } from './sync-state.js';

const DB = 'shufa';
let opening = null;
const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('shufa-works') : null;
const dispatch = type => { if (typeof window !== 'undefined') window.dispatchEvent(new Event(type)); };
export function notifyWorks(type = 'workschange') { dispatch(type); channel?.postMessage(type); }
if (channel) channel.onmessage = event => dispatch(event.data);
const request = req => new Promise((ok, fail) => { req.onsuccess = () => ok(req.result); req.onerror = () => fail(req.error); });
export function openDb() {
  if (!opening) opening = new Promise((ok, fail) => {
    const req = indexedDB.open(DB, 2);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains('works')) db.createObjectStore('works', { keyPath: 'id', autoIncrement: true });
      if (!db.objectStoreNames.contains('outbox')) db.createObjectStore('outbox', { keyPath: 'opId' });
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta', { keyPath: 'key' });
    };
    req.onsuccess = () => {
      const db = req.result;
      db.onversionchange = () => { db.close(); opening = null; };
      ok(db);
    };
    req.onerror = () => { opening = null; fail(req.error); };
    req.onblocked = () => dispatch('storageblocked');
  });
  return opening;
}
async function transact(mode, action) {
  const db = await openDb();
  return new Promise((ok, fail) => {
    const tx = db.transaction(['works', 'outbox', 'meta'], mode);
    const stores = Object.fromEntries(['works', 'outbox', 'meta'].map(name => [name, tx.objectStore(name)]));
    let result, problem;
    tx.oncomplete = () => ok(result);
    tx.onabort = tx.onerror = () => fail(problem || tx.error || new Error('本机存储失败'));
    Promise.resolve().then(() => action(stores)).then(value => { result = value; }).catch(error => { problem = error; try { tx.abort(); } catch { fail(error); } });
  });
}
const guest = () => ({ key: 'account', userId: null, generation: 'guest', status: 'guest', pendingLogout: false });
const stateIn = async s => await request(s.meta.get('account')) || guest();
const ownerOf = w => w.ownerId || null;
function sameState(current, ownerId, generation) {
  if (current.userId !== ownerId || current.generation !== generation || current.status === 'locked') throw new Error('账户已切换，旧同步结果已忽略');
}
export const getWorkContext = () => transact('readonly', stateIn);
export async function setWorkAccount(userId, status = userId ? 'authenticated' : 'guest', pendingLogout = false) {
  const state = await transact('readwrite', async s => {
    const old = await stateIn(s);
    const generation = old.userId === userId && old.status !== 'locked' && status !== 'locked' ? old.generation : crypto.randomUUID();
    const next = { key: 'account', userId, status, generation, pendingLogout };
    await request(s.meta.put(next)); return next;
  });
  notifyWorks('accountchange'); return state;
}
export const getCursor = ownerId => transact('readonly', async s => (await request(s.meta.get('cursor:' + ownerId)))?.value || 0);
export const getWork = id => transact('readonly', async s => {
  const state = await stateIn(s), work = await request(s.works.get(Number(id)));
  return work && !work.deleted && ownerOf(work) === (state.status === 'locked' ? null : state.userId) ? work : null;
});
export const listWorks = () => transact('readonly', async s => {
  const state = await stateIn(s), all = await request(s.works.getAll());
  return all.filter(w => !w.deleted && ownerOf(w) === (state.status === 'locked' ? null : state.userId)).sort((a,b) => b.time - a.time);
});
async function prepareWork(work) {
  const imageHash = work.imageHash || await imageDigest(await work.blob.arrayBuffer());
  return { ...work, kind: work.kind || 'poem', syncId: work.syncId || crypto.randomUUID(), imageHash,
    fingerprint: work.fingerprint || await fingerprintWork(workMetadata(work), imageHash) };
}
export async function saveWork(work, context) {
  const captured = context || await getWorkContext();
  const prepared = await prepareWork({ ...work, time: work.time || Date.now(), ownerId: captured.status === 'locked' ? null : captured.userId, syncState: captured.userId ? 'pending' : 'local' });
  const id = await transact('readwrite', async s => {
    // 使用生成开始时的归属；切换后仍只进入原账户，不落到新账户。
    const key = await request(s.works.add(prepared));
    if (prepared.ownerId) {
      const cursor = (await request(s.meta.get('cursor:' + prepared.ownerId)))?.value || 0;
      await request(s.outbox.add(makeCreateOperation({ ...prepared, id: key }, work.baseCursor ?? cursor, 'create')));
    }
    return key;
  });
  notifyWorks(); notifyWorks('worksaved'); return id;
}
export async function claimGuestWorks(ownerId) {
  const snapshots = await transact('readonly', async s => (await request(s.works.getAll())).filter(w => !ownerOf(w) && !w.deleted));
  const prepared = await Promise.all(snapshots.map(prepareWork));
  await transact('readwrite', async s => {
    const state = await stateIn(s); if (state.userId !== ownerId || state.status === 'locked') throw new Error('账户已切换');
    const cursor = (await request(s.meta.get('cursor:' + ownerId)))?.value || 0;
    for (const work of prepared) {
      const current = await request(s.works.get(work.id));
      if (!current || ownerOf(current) || current.deleted) continue;
      const claimed = { ...work, ownerId, syncState: 'pending' };
      await request(s.works.put(claimed));
      await request(s.outbox.add(makeCreateOperation(claimed, cursor, 'import')));
    }
  });
  notifyWorks();
}
export async function deleteWork(id) {
  let work = await getWork(id); if (!work) return;
  if (!work.fingerprint) work = await prepareWork(work);
  await transact('readwrite', async s => {
    const current = await request(s.works.get(Number(id))), state = await stateIn(s);
    if (!current || current.deleted || ownerOf(current) !== state.userId) throw new Error('作品或账户已变更');
    if (!ownerOf(current)) { await request(s.works.delete(Number(id))); return; }
    const ops = await request(s.outbox.getAll());
    for (const op of ops) if (op.ownerId === state.userId && op.workId === current.id) await request(s.outbox.delete(op.opId));
    await request(s.works.put({ ...work, deleted: true, syncState: 'pending' }));
    await request(s.outbox.add({ opId: crypto.randomUUID(), kind: 'delete', ownerId: state.userId, workId: current.id, syncId: work.syncId, fingerprint: work.fingerprint }));
  });
  notifyWorks(); notifyWorks('worksaved');
}
export const readOutbox = ownerId => transact('readonly', async s => (await request(s.outbox.getAll())).filter(o => o.ownerId === ownerId).sort((a,b) => (a.kind === 'delete' ? -1 : 1) - (b.kind === 'delete' ? -1 : 1)));
export async function applySyncPage(ownerId, generation, page) {
  await transact('readwrite', async s => {
    sameState(await stateIn(s), ownerId, generation);
    const all = await request(s.works.getAll()), queue = await request(s.outbox.getAll());
    const merged = mergeChanges(all, queue, page.items, ownerId);
    for (const work of merged) await request(s.works.put(work));
    const removed = new Set(page.items.filter(c => c.kind === 'delete').map(c => c.fingerprint));
    for (const op of queue) if (op.ownerId === ownerId && removed.has(op.fingerprint)) await request(s.outbox.delete(op.opId));
    await request(s.meta.put({ key: 'cursor:' + ownerId, value: page.nextCursor }));
  });
  notifyWorks();
}
export async function finishOperation(op, generation, result) {
  await transact('readwrite', async s => {
    sameState(await stateIn(s), op.ownerId, generation);
    const current = await request(s.outbox.get(op.opId)); if (!current) return;
    const work = await request(s.works.get(op.workId));
    if (work && ownerOf(work) === op.ownerId) {
      if (op.kind === 'delete') await request(s.works.put({ ...work, deleted: true, blob: undefined, syncState: 'synced' }));
      else if (!work.deleted) await request(s.works.put({ ...work, canonicalId: result.syncId, syncState: 'synced' }));
    }
    await request(s.outbox.delete(op.opId));
  });
  notifyWorks();
}
export async function cacheWorkImage(id, ownerId, generation, blob) {
  await transact('readwrite', async s => {
    sameState(await stateIn(s),ownerId,generation);
    const work=await request(s.works.get(id));
    if(work&&!work.deleted&&ownerOf(work)===ownerId) await request(s.works.put({...work,blob}));
  });
}
