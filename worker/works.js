import { AccountError } from './auth.js';
import { papers, workMetadata, fingerprintWork, imageDigest, IMAGE_LIMIT, META_LIMIT } from '../site/js/work-data.js';

const reply = (data, status = 200) => Response.json(data, { status, headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' } });
const validId = value => typeof value === 'string' && /^[a-zA-Z0-9-]{16,80}$/.test(value);
const validHash = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const fail = (message, status = 400) => { throw new AccountError(message, status); };
const keyFor = row => `${row.owner}/${row.id}/${row.image_hash}/${row.image_epoch}`;
const statement = (db, sql, ...args) => db.prepare(sql).bind(...args);
async function readBytes(request, limit) {
  if (!request.body) fail('请求内容为空');
  const reader = request.body.getReader(), parts = []; let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read(); if (done) break;
      length += value.length;
      if (length > limit) { await reader.cancel(); fail('作品超过同步大小限制，原件仍保存在本机', 413); }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  const result = new Uint8Array(length); let offset = 0;
  for (const part of parts) { result.set(part, offset); offset += part.length; }
  return result;
}
async function readJson(request) {
  try { return JSON.parse(new TextDecoder().decode(await readBytes(request, META_LIMIT))); }
  catch (e) { if (e instanceof AccountError) throw e; fail('请求格式不正确'); }
}
const getWork = (db, owner, canonical) => statement(db, 'SELECT * FROM sync_works WHERE owner=? AND id=?', owner, canonical).first();
const getOp = (db, owner, id) => statement(db, 'SELECT * FROM sync_ops WHERE owner=? AND id=?', owner, id).first();
function activeResult(row) {
  if (!row || row.status === 'deleted') fail('这幅作品已删除，旧副本不会重新上传', 410);
  return { syncId: row.id, upload: row.status !== 'active' && !row.uploaded, state: row.status };
}
function checkOperation(op, kind, hash) {
  if (op && (op.kind !== kind || op.payload_hash !== hash)) fail('操作标识已用于其他内容', 409);
}

async function intent(request, env, owner) {
  const d = await readJson(request), db = env.ACCOUNT_DB;
  if (!validId(d.opId) || !validId(d.syncId) || !validHash(d.imageHash) || !Number.isSafeInteger(d.baseCursor) || d.baseCursor < 0 || !['import','create'].includes(d.source)) fail('作品同步参数不正确');
  if (!Number.isSafeInteger(d.size) || d.size < 1 || d.size > IMAGE_LIMIT) fail('图片超过同步限制', 413);
  if (!d.metadata || !['poem','writer'].includes(d.metadata.kind)) fail('作品类型不正确');
  const meta = workMetadata(d.metadata);
  if (!['trad','simp'].includes(meta.edition) || !Object.keys(papers).includes(meta.style) || (meta.kind === 'poem' && !meta.poemId) || (meta.kind === 'writer' && (!meta.text.trim() || !Number.isInteger(meta.rows) || meta.rows < 0 || meta.rows > 40))) fail('作品排版参数不正确');
  if (meta.selection && (!Number.isInteger(meta.selection.from) || !Number.isInteger(meta.selection.to) || meta.selection.from < 1 || meta.selection.to < meta.selection.from)) fail('选段参数不正确');
  if (!Number.isSafeInteger(d.createdAt) || d.createdAt < 0) fail('作品时间不正确');
  const metadata = JSON.stringify(meta), fingerprint = await fingerprintWork(meta, d.imageHash);
  const hash = await imageDigest(new TextEncoder().encode(JSON.stringify([d.syncId, fingerprint, d.size, d.createdAt, d.baseCursor, d.source])));
  let op = await getOp(db, owner, d.opId); checkOperation(op, 'create', hash);
  if (op) return reply(activeResult(await getWork(db, owner, op.canonical)));
  const now = Date.now();
  // 墓碑判断也放进 INSERT SELECT，防止读取后并发删除穿过检查。
  const allowed = `NOT EXISTS(SELECT 1 FROM sync_deleted WHERE owner=? AND fingerprint=? AND (?='import' OR revision>?)) AND NOT EXISTS(SELECT 1 FROM sync_aliases a LEFT JOIN sync_works w ON w.owner=a.owner AND w.id=a.canonical WHERE a.owner=? AND a.id=? AND (w.id IS NULL OR w.status='deleted' OR a.fingerprint!=?))`;
  const args = [owner, fingerprint, d.source, d.baseCursor, owner, d.syncId, fingerprint];
  await db.batch([
    statement(db, `INSERT INTO sync_works(owner,id,fingerprint,metadata,image_hash,bytes,created_at,status,touched_at) SELECT ?,?,?,?,?,?,?,'pending',? WHERE ${allowed} AND NOT EXISTS(SELECT 1 FROM sync_works WHERE owner=? AND fingerprint=? AND status IN ('pending','active')) ON CONFLICT(owner,id) DO NOTHING`, owner,d.syncId,fingerprint,metadata,d.imageHash,d.size,d.createdAt,now,...args,owner,fingerprint),
    statement(db, `INSERT INTO sync_aliases(owner,id,canonical,fingerprint) SELECT ?,?,id,? FROM sync_works WHERE owner=? AND fingerprint=? AND status IN ('pending','active') AND ${allowed} ON CONFLICT(owner,id) DO NOTHING`, owner,d.syncId,fingerprint,owner,fingerprint,...args),
    statement(db, `INSERT INTO sync_ops(owner,id,kind,payload_hash,canonical) SELECT ?,?,'create',?,canonical FROM sync_aliases WHERE owner=? AND id=? AND ${allowed} ON CONFLICT(owner,id) DO NOTHING`, owner,d.opId,hash,owner,d.syncId,...args)
  ]);
  op = await getOp(db, owner, d.opId); checkOperation(op, 'create', hash);
  if (!op) fail('这幅作品已删除，旧副本不会重新上传', 410);
  return reply(activeResult(await getWork(db, owner, op.canonical)));
}

async function upload(request, env, owner, opId) {
  const db=env.ACCOUNT_DB, op=await getOp(db,owner,opId);
  if (!op || op.kind !== 'create') fail('上传不存在',404);
  const row=await getWork(db,owner,op.canonical); activeResult(row);
  if (row.status==='active') return reply({ok:true});
  const bytes=await readBytes(request,IMAGE_LIMIT);
  if (bytes.length!==row.bytes || ![137,80,78,71,13,10,26,10].every((x,i)=>bytes[i]===x) || await imageDigest(bytes)!==row.image_hash) fail('图片内容校验失败，请重试');
  await env.WORK_IMAGES.put(keyFor(row),bytes,{httpMetadata:{contentType:'image/png'}});
  const updated=await statement(db,"UPDATE sync_works SET uploaded=1,touched_at=? WHERE owner=? AND id=? AND status='pending' AND image_epoch=? RETURNING id",Date.now(),owner,row.id,row.image_epoch).first();
  if (!updated) { const latest=await getWork(db,owner,row.id); if (latest?.status!=='active') { await env.WORK_IMAGES.delete(keyFor(row)); fail('作品已删除',410); } }
  return reply({ok:true});
}
async function commit(request,env,owner) {
  const d=await readJson(request); if(!validId(d.opId)) fail('操作标识不正确');
  const db=env.ACCOUNT_DB,op=await getOp(db,owner,d.opId); if(!op||op.kind!=='create') fail('上传不存在',404);
  let row=await getWork(db,owner,op.canonical);activeResult(row);
  if(row.status==='pending') {
    if(!row.uploaded) fail('图片尚未上传完成',409);
    // 先检查对象存在，再用状态条件提交；并发删除仍会令 UPDATE 失效。
    if(!await env.WORK_IMAGES.get(keyFor(row))) {
      await statement(db,"UPDATE sync_works SET uploaded=0 WHERE owner=? AND id=? AND status='pending'",owner,row.id).run();
      fail('图片尚未保存，请重试上传',409);
    }
    await statement(db,"UPDATE sync_works SET status='active',touched_at=? WHERE owner=? AND id=? AND status='pending' AND uploaded=1 AND image_epoch=?",Date.now(),owner,row.id,row.image_epoch).run();
    row=await getWork(db,owner,row.id);activeResult(row);
  }
  const result=activeResult(row);
  if(result.state!=='active') fail('上传尚未完成',409);
  return reply(result);
}
async function remove(request,env,owner,syncId) {
  const d=await readJson(request),baseCursor=d.baseCursor??0;
  if(!validId(d.opId)||!validHash(d.fingerprint)||!Number.isSafeInteger(baseCursor)||baseCursor<0) fail('删除参数不正确');
  const db=env.ACCOUNT_DB,hash=await imageDigest(new TextEncoder().encode(JSON.stringify([syncId,d.fingerprint,baseCursor])));
  checkOperation(await getOp(db,owner,d.opId),'delete',hash);
  const alias=await statement(db,'SELECT * FROM sync_aliases WHERE owner=? AND id=?',owner,syncId).first();
  if(alias&&alias.fingerprint!==d.fingerprint) fail('删除内容与作品不一致',409);
  // 先在同一 batch 内冻结目标代；旧别名永远指向原代，未知别名不能跨过未观察的删除。
  await db.batch([
    statement(db,`INSERT INTO sync_ops(owner,id,kind,payload_hash,canonical)
      SELECT ?,?,'delete',?,coalesce((SELECT canonical FROM sync_aliases WHERE owner=? AND id=?),
        (SELECT id FROM sync_works WHERE owner=? AND fingerprint=? AND status IN ('pending','active')
          AND NOT EXISTS(SELECT 1 FROM sync_aliases WHERE owner=? AND id=?)
          AND NOT EXISTS(SELECT 1 FROM sync_deleted WHERE owner=? AND fingerprint=? AND revision>?) LIMIT 1))
      ON CONFLICT(owner,id) DO NOTHING`,owner,d.opId,hash,owner,syncId,owner,d.fingerprint,owner,syncId,owner,d.fingerprint,baseCursor),
    statement(db,`UPDATE sync_works SET status='deleted',uploaded=0,touched_at=? WHERE owner=? AND id=(SELECT canonical FROM sync_ops WHERE owner=? AND id=?) AND status IN ('pending','active','expired')`,Date.now(),owner,owner,d.opId),
    statement(db,`INSERT INTO sync_changes(owner,kind,id,fingerprint) SELECT ?,'delete',?,? WHERE NOT EXISTS(SELECT 1 FROM sync_deleted WHERE owner=? AND fingerprint=?) AND NOT EXISTS(SELECT 1 FROM sync_works WHERE owner=? AND fingerprint=? AND status IN ('pending','active'))`,owner,syncId,d.fingerprint,owner,d.fingerprint,owner,d.fingerprint),
    statement(db,'INSERT INTO sync_aliases(owner,id,canonical,fingerprint) SELECT ?,?,canonical,? FROM sync_ops WHERE owner=? AND id=? ON CONFLICT(owner,id) DO NOTHING',owner,syncId,d.fingerprint,owner,d.opId)
  ]);
  const recorded=await getOp(db,owner,d.opId);checkOperation(recorded,'delete',hash);
  const deleted=recorded.canonical?await getWork(db,owner,recorded.canonical):null;
  if(deleted?.status==='deleted') {
    try { await env.WORK_IMAGES.delete(keyFor(deleted)); await statement(db,'DELETE FROM sync_image_cleanup WHERE image_key=?',keyFor(deleted)).run(); } catch { /* 删除已生效，持久清理队列保留失败项。 */ }
  }
  return reply({ok:true});
}
async function changes(url,env,owner) {
  const cursor=Number(url.searchParams.get('cursor')||0),limit=Number(url.searchParams.get('limit')||50);
  if(!Number.isSafeInteger(cursor)||cursor<0||!Number.isInteger(limit)||limit<1||limit>50) fail('分页参数不正确');
  const {results}=await statement(env.ACCOUNT_DB,"SELECT * FROM sync_changes WHERE owner=? AND seq>? AND kind!='redacted' ORDER BY seq LIMIT ?",owner,cursor,limit+1).all();
  const rows=results.slice(0,limit);
  return reply({items:rows.map(r=>({revision:r.seq,kind:r.kind,syncId:r.id,fingerprint:r.fingerprint,...(r.metadata?{metadata:JSON.parse(r.metadata),createdAt:r.created_at}:{})})), nextCursor:rows.at(-1)?.seq||cursor,hasMore:results.length>limit});
}

export async function handleWorks(request,env,account) {
  try {
    if(!account?.userId) fail('请先登录',401);
    if(!env.ACCOUNT_DB||!env.WORK_IMAGES) fail('作品同步尚未配置',503);
    const url=new URL(request.url),path=url.pathname.slice('/api/works'.length),owner=account.userId;
    if(request.method!=='GET'&&request.headers.get('Origin')!==(env.AUTH_URL?new URL(env.AUTH_URL).origin:url.origin)) fail('请求来源不正确',403);
    if(path===''&&request.method==='GET') return await changes(url,env,owner);
    if(path==='/intents'&&request.method==='POST') return await intent(request,env,owner);
    if(path==='/commits'&&request.method==='POST') return await commit(request,env,owner);
    const uploading=path.match(/^\/uploads\/([a-zA-Z0-9-]{16,80})$/);
    if(uploading&&request.method==='PUT') return await upload(request,env,owner,uploading[1]);
    const image=path.match(/^\/([a-zA-Z0-9-]{16,80})\/image$/);
    if(image&&request.method==='GET') {
      const row=await statement(env.ACCOUNT_DB,"SELECT w.* FROM sync_works w LEFT JOIN sync_aliases a ON a.owner=w.owner AND a.canonical=w.id WHERE w.owner=? AND (w.id=? OR a.id=?) AND w.status='active' LIMIT 1",owner,image[1],image[1]).first();
      if(!row) fail('作品不存在',404);
      const object=await env.WORK_IMAGES.get(keyFor(row));if(!object) fail('图片暂时无法读取',503);
      return new Response(object.body,{headers:{'Content-Type':'image/png','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'}});
    }
    const deleting=path.match(/^\/([a-zA-Z0-9-]{16,80})$/);
    if(deleting&&request.method==='DELETE') return await remove(request,env,owner,deleting[1]);
    fail('接口不存在',404);
  } catch(e) {
    if(e instanceof AccountError) return reply({error:e.message},e.status);
    if(/operation_conflict/.test(e.message)) return reply({error:'操作标识已用于其他内容'},409);
    if(/work_quota/.test(e.message)) return reply({error:'账户同步容量已满，作品仍保存在本机'},409);
    return reply({error:'作品同步暂时失败，请稍后重试'},503);
  }
}

// 受控维护只轮换旧 pending 的对象代次，不丢弃操作身份；旧上传不能标记新代次完成。
export async function cleanupPending(env,before) {
  if(!Number.isSafeInteger(before)||before>Date.now()-86400000) throw new Error('只清理超过一天的未完成上传');
  const {results}=await statement(env.ACCOUNT_DB,"UPDATE sync_works SET image_epoch=image_epoch+1,uploaded=0,touched_at=? WHERE status='pending' AND touched_at<? RETURNING id",Date.now(),before).all();
  const {results:garbage}=await statement(env.ACCOUNT_DB,'SELECT image_key FROM sync_image_cleanup LIMIT 1000').all();
  for(const item of garbage) {
    await env.WORK_IMAGES.delete(item.image_key);
    await statement(env.ACCOUNT_DB,'DELETE FROM sync_image_cleanup WHERE image_key=?',item.image_key).run();
  }
  return results.length;
}
