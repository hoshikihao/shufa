import test from 'node:test';
import assert from 'node:assert/strict';
import { worksFixture } from './works-fixture.mjs';
import { handleWorks } from '../worker/works.js';
import { fingerprintWork, imageDigest } from '../site/js/work-data.js';
const origin = 'https://shufa.test';
const png = Uint8Array.from(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jGaYAAAAASUVORK5CYII=', 'base64'));
const id = () => crypto.randomUUID();
async function setup() {
  const f = await worksFixture();
  const request = async (path, method = 'GET', data, userId = 'account-a') => {
    const r = await handleWorks(new Request(origin + '/api/works' + path, { method, headers: { Origin: origin, 'Content-Type': data instanceof Uint8Array ? 'image/png' : 'application/json' }, ...(data ? {body: data instanceof Uint8Array ? data : JSON.stringify(data)} : {}) }), f.env, { userId });
    return r;
  };
  const imageHash = await imageDigest(png);
  const metadata = { kind: 'writer', title: '小诗', author: '书友', text: '月落乌啼霜满天。', edition: 'trad', style: 'clean', format: 'png', rows: 18, strip: false };
  const draft = () => ({ opId:id(), syncId:id(), metadata, imageHash, size:png.length, createdAt:1700000000000, baseCursor:0, source:'create' });
  const save = async (d = draft()) => {
    const r = await request('/intents', 'POST', d); assert.equal(r.status, 200, await r.clone().text()); const intent = await r.json();
    if (intent.upload) { assert.equal((await request('/uploads/'+d.opId, 'PUT', png)).status, 200); }
    const c = await request('/commits', 'POST', {opId:d.opId}); assert.equal(c.status,200,await c.clone().text());
    return { d, result:await c.json() };
  };
  return {...f,request,draft,save};
}

test('自写空标题往返云端后保持为空，与明确题为无题的作品区分',async()=>{
  const f=await setup();try{
    const draft=f.draft();draft.metadata={...draft.metadata,title:''};
    await f.save(draft);
    await f.save({...f.draft(),metadata:{...draft.metadata,title:'无题'}});
    const page=await(await f.request('')).json();
    assert.deepEqual(page.items.filter(w=>w.kind==='upsert').map(w=>w.metadata.title).sort(),['','无题']);
  }finally{f.close();}
});

test('重复上传/丢失提交响应不重复计费，内容去重保留全部别名', async()=>{
  const f=await setup(); try {
    const {d,result}=await f.save(); await f.save(d); const other=await f.save();
    assert.equal(other.result.syncId,result.syncId);
    const page=await(await f.request('')).json(); assert.equal(page.items.filter(w=>w.kind==='upsert').length,1);
    assert.equal((await f.request('/'+d.syncId+'/image')).status,200);
    const changed=await f.request('/intents','POST',{...d,size:d.size+1}); assert.equal(changed.status,409);
  } finally {f.close();}
});
test('每个图片、提交、上传和删除接口都按账户隔离',async()=>{
  const f=await setup();try{
    const {d}=await f.save();
    assert.equal((await f.request('/'+d.syncId+'/image','GET',null,'account-b')).status,404);
    assert.equal((await f.request('/uploads/'+d.opId,'PUT',png,'account-b')).status,404);
    assert.equal((await f.request('/commits','POST',{opId:d.opId},'account-b')).status,404);
    const p=await(await f.request('','GET',null,'account-b')).json();assert.equal(p.items.length,0);
    assert.equal((await f.request('/'+d.syncId,'DELETE',{opId:id(),fingerprint:await fingerprintWork(d.metadata,d.imageHash)},'account-b')).status,200);
    assert.equal((await f.request('/'+d.syncId+'/image')).status,200);
  }finally{f.close();}
});
test('删除阻止旧别名、重复导入和旧游标创建复活，允许新生成',async()=>{
  const f=await setup();try{
    const a=await f.save(), b=await f.save(); const fingerprint=await fingerprintWork(a.d.metadata,a.d.imageHash);
    assert.equal((await f.request('/'+a.d.syncId,'DELETE',{opId:id(),fingerprint})).status,200);
    assert.equal((await f.request('/'+b.d.syncId+'/image')).status,404);
    assert.equal((await f.request('/commits','POST',{opId:b.d.opId})).status,410);
    assert.equal((await f.request('/intents','POST',{...f.draft(),source:'import'})).status,410);
    assert.equal((await f.request('/intents','POST',f.draft())).status,410);
    const page=await(await f.request('')).json(); await f.save({...f.draft(),baseCursor:page.nextCursor});
  }finally{f.close();}
});
test('未上传的未知别名也按指纹删除云端副本，重复删除幂等',async()=>{
  const f=await setup();try{
    const a=await f.save();const fingerprint=await fingerprintWork(a.d.metadata,a.d.imageHash), operation={opId:id(),fingerprint};
    const unknown=id();await f.request('/'+unknown,'DELETE',operation);const first=await(await f.request('')).json();
    await f.request('/'+unknown,'DELETE',operation);const second=await(await f.request('')).json();
    assert.equal(first.nextCursor,second.nextCursor);assert.equal((await f.request('/'+a.d.syncId+'/image')).status,404);
  }finally{f.close();}
});
test('上传中断及删后提交不产生可见作品，图片哈希错误可重试',async()=>{
  const f=await setup();try{
    const d=f.draft();assert.equal((await f.request('/intents','POST',d)).status,200);
    assert.equal((await f.request('/commits','POST',{opId:d.opId})).status,409);
    assert.equal((await f.request('/uploads/'+d.opId,'PUT',new Uint8Array([1,2,3]))).status,400);
    assert.equal((await(await f.request('')).json()).items.length,0);
    await f.request('/'+d.syncId,'DELETE',{opId:id(),fingerprint:await fingerprintWork(d.metadata,d.imageHash)});
    assert.equal((await f.request('/uploads/'+d.opId,'PUT',png)).status,410);
    assert.equal((await f.request('/commits','POST',{opId:d.opId})).status,410);
  }finally{f.close();}
});
test('服务端拒绝越界大小、无效游标与跨站写入，不依赖 Content-Length',async()=>{
  const f=await setup();try{
    assert.equal((await f.request('/intents','POST',{...f.draft(),size:21*1024*1024})).status,413);
    assert.equal((await f.request('?cursor=-1')).status,400);
    const r=await handleWorks(new Request(origin+'/api/works/intents',{method:'POST',headers:{Origin:'https://evil.test'},body:'{}'}),f.env,{userId:'account-a'});assert.equal(r.status,403);
  }finally{f.close();}
});

test('同一操作标识的并发不同内容必须回滚，不能留下额外额度占用',async()=>{
  const f=await setup();try{
    const a=f.draft(),b={...f.draft(),opId:a.opId,metadata:{...a.metadata,title:'另一首'}};
    let arrived=0,release; const gate=new Promise(ok=>release=ok),prepare=f.env.ACCOUNT_DB.prepare;
    f.env.ACCOUNT_DB.prepare=sql=>{
      const stmt=prepare(sql), bind=stmt.bind;
      stmt.bind=(...args)=>{const bound=bind(...args),first=bound.first;
        if(sql==='SELECT * FROM sync_ops WHERE owner=? AND id=?') bound.first=async()=>{
          const row=await first();if(arrived<2){arrived++;if(arrived===2)release();await gate;}return row;
        };return bound;};return stmt;
    };
    const replies=await Promise.all([f.request('/intents','POST',a),f.request('/intents','POST',b)]);
    assert.equal(replies.filter(r=>r.status===200).length,1);
    assert.equal(replies.filter(r=>r.status===409).length,1);
    assert.equal(f.env.ACCOUNT_DB.db.prepare('SELECT count(*) n FROM sync_works').get().n,1);
  }finally{f.close();}
});
test('pending 计入原子配额，超限不会保存半个 intent，去重不重复预留',async()=>{
  const f=await setup();try{
    const db=f.env.ACCOUNT_DB.db;
    const insert=db.prepare("INSERT INTO sync_works(owner,id,fingerprint,metadata,image_hash,bytes,created_at,status,touched_at) VALUES('account-a',?,?, '{}','hash',20971520,0,'pending',0)");
    for(let i=0;i<12;i++) insert.run('filler-'+i,'fingerprint-'+i);
    const a={...f.draft(),size:10*1024*1024};const b={...f.draft(),size:10*1024*1024,metadata:{...a.metadata,title:'另一首'}};
    const replies=await Promise.all([f.request('/intents','POST',a),f.request('/intents','POST',b)]);
    assert.equal(replies.filter(r=>r.status===200).length,1);assert.equal(replies.filter(r=>r.status===409).length,1);
    assert.equal(db.prepare('SELECT count(*) n FROM sync_works').get().n,13);
  }finally{f.close();}
});
test('R2 写入失败后可原操作重试，D1 提交失败不显示假成功',async()=>{
  const f=await setup();try{
    const d=f.draft();await f.request('/intents','POST',d);
    const put=f.env.WORK_IMAGES.put;f.env.WORK_IMAGES.put=async()=>{throw Error('injected write failure');};
    assert.equal((await f.request('/uploads/'+d.opId,'PUT',png)).status,503);
    f.env.WORK_IMAGES.put=put;await f.request('/uploads/'+d.opId,'PUT',png);
    f.env.ACCOUNT_DB.db.exec("CREATE TRIGGER fail_publish BEFORE UPDATE OF status ON sync_works WHEN NEW.status='active' BEGIN SELECT RAISE(ABORT,'injected commit failure'); END;");
    assert.equal((await f.request('/commits','POST',{opId:d.opId})).status,503);
    assert.equal((await(await f.request('')).json()).items.length,0);
    f.env.ACCOUNT_DB.db.exec('DROP TRIGGER fail_publish');
    assert.equal((await f.request('/commits','POST',{opId:d.opId})).status,200);
  }finally{f.close();}
});

test('已上传图片丢失后清除上传标记，原操作能够重新上传和提交',async()=>{
 const f=await setup();try{
  const d=f.draft();await f.request('/intents','POST',d);await f.request('/uploads/'+d.opId,'PUT',png);f.images.clear();
  assert.equal((await f.request('/commits','POST',{opId:d.opId})).status,409);
  const retry=await(await f.request('/intents','POST',d)).json();assert.equal(retry.upload,true);
  await f.request('/uploads/'+d.opId,'PUT',png);assert.equal((await f.request('/commits','POST',{opId:d.opId})).status,200);
 }finally{f.close();}
});

test('旧删除请求重放不能删除之后新生成同内容的图片',async()=>{
 const f=await setup();try{
  const old=await f.save(),operation={opId:id(),fingerprint:await fingerprintWork(old.d.metadata,old.d.imageHash)};
  await f.request('/'+old.d.syncId,'DELETE',operation);
  const page=await(await f.request('')).json(),fresh=await f.save({...f.draft(),baseCursor:page.nextCursor});
  await f.request('/'+old.d.syncId,'DELETE',operation);
  assert.equal((await f.request('/'+fresh.d.syncId+'/image')).status,200);
 }finally{f.close();}
});

test('清理超时 pending 后保留身份，原操作可重新上传，失败清理可重试',async()=>{
 const {cleanupPending}=await import('../worker/works.js');const f=await setup();try{
  const d=f.draft();await f.request('/intents','POST',d);await f.request('/uploads/'+d.opId,'PUT',png);
  f.env.ACCOUNT_DB.db.prepare('UPDATE sync_works SET touched_at=0').run();
  const remove=f.env.WORK_IMAGES.delete;f.env.WORK_IMAGES.delete=async()=>{throw Error('injected cleanup failure');};
  await assert.rejects(cleanupPending(f.env,Date.now()-86400001));f.env.WORK_IMAGES.delete=remove;
  await cleanupPending(f.env,Date.now()-86400001);
  const intent=await(await f.request('/intents','POST',d)).json();assert.equal(intent.upload,true);
  assert.equal((await f.request('/uploads/'+d.opId,'PUT',png)).status,200);
  assert.equal((await f.request('/commits','POST',{opId:d.opId})).status,200);
  assert.equal(f.images.size,1);
 }finally{f.close();}
});

test('已知旧别名的新删除操作不能影响之后重新生成的同内容作品',async()=>{
 const f=await setup();try{
  const old=await f.save(),fingerprint=await fingerprintWork(old.d.metadata,old.d.imageHash);
  await f.request('/'+old.d.syncId,'DELETE',{opId:id(),fingerprint});
  const page=await(await f.request('')).json(),fresh=await f.save({...f.draft(),baseCursor:page.nextCursor});
  await f.request('/'+old.d.syncId,'DELETE',{opId:id(),fingerprint});
  assert.equal((await f.request('/'+fresh.d.syncId+'/image')).status,200);
 }finally{f.close();}
});
test('删除后从零拉取也不再返回已删正文，云端只保留摘要与墓碑',async()=>{
 const f=await setup();try{
  const {d}=await f.save();await f.request('/'+d.syncId,'DELETE',{opId:id(),fingerprint:await fingerprintWork(d.metadata,d.imageHash)});
  const text=await(await f.request('')).text();assert.ok(!text.includes(d.metadata.text));
  assert.ok(!f.env.ACCOUNT_DB.db.prepare('SELECT metadata FROM sync_works').get().metadata.includes(d.metadata.text));
 }finally{f.close();}
});

test('同一 PNG 的不同字款分别保存，重复保存同款只保留一份', async () => {
  const f = await setup();
  try {
    for (const typeface of ['', 'AI-XiaoKai-Antique', 'AI-XiaoKai-Antique']) {
      const draft = f.draft();
      draft.metadata = { ...draft.metadata, typeface };
      await f.save(draft);
    }
    const page = await (await f.request('')).json();
    assert.deepEqual(page.items.map(item => item.metadata.typeface || '').sort(), ['', 'AI-XiaoKai-Antique']);
  } finally { f.close(); }
});

test('六款纸样可独立同步并恢复，未知纸样仍拒绝', async () => {
  const f = await setup();
  try {
    const styles = ['clean', 'zhalan', 'vermilion', 'bamboo', 'peach', 'antique'];
    for (const style of styles) {
      const draft = f.draft();
      draft.metadata = { ...draft.metadata, style };
      await f.save(draft);
    }
    const page = await (await f.request('')).json();
    assert.deepEqual(page.items.map(item => item.metadata.style).sort(), styles.sort());
    const invalid = f.draft();
    invalid.metadata = { ...invalid.metadata, style: 'unknown' };
    assert.equal((await f.request('/intents', 'POST', invalid)).status, 400);
  } finally { f.close(); }
});
