import test from 'node:test';import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const { mergeChanges, makeCreateOperation } = await import(process.env.SHUFA_SYNC_STATE_MODULE || '../site/js/sync-state.js');

test('本机待删指纹覆盖拉取结果，旧别名不会重新出现',()=>{
 const local=[{id:1,ownerId:'a',syncId:'local',fingerprint:'same',deleted:true}];
 const queue=[{kind:'delete',ownerId:'a',fingerprint:'same'}];
 const remote=[{kind:'upsert',syncId:'canonical',fingerprint:'same',metadata:{title:'作品'},createdAt:1,revision:2}];
 assert.equal(mergeChanges(local,queue,remote,'a').filter(w=>!w.deleted).length,0);
});
test('删除事件使本机相同指纹及别名全部失效，其他账户不受影响',()=>{
 const result=mergeChanges([{id:1,ownerId:'a',fingerprint:'same',syncId:'one'},{id:2,ownerId:'b',fingerprint:'same',syncId:'two'}],[],[{kind:'delete',fingerprint:'same',syncId:'one',revision:4}],'a');
 assert.equal(result.find(w=>w.id===1).deleted,true);assert.equal(result.find(w=>w.id===2).deleted,undefined);
});
test('服务端合并保留本机原图和主键，同一指纹不产生第二张卡片',()=>{
 const blob=new Blob(['original']);const result=mergeChanges([{id:3,ownerId:'a',syncId:'local',fingerprint:'same',blob}],[],[{kind:'upsert',syncId:'canonical',fingerprint:'same',metadata:{title:'作品',kind:'writer',text:'正文'},createdAt:1,revision:2}],'a');
 assert.equal(result.length,1);assert.equal(result[0].id,3);assert.equal(result[0].blob,blob);assert.equal(result[0].syncId,'canonical');
});
test('新建队列固定观察游标，导入与显式生成区分，重试不提升游标',()=>{
 const operation=makeCreateOperation({id:1,syncId:'x',ownerId:'a',fingerprint:'f'},7,'create');
 assert.equal(operation.baseCursor,7);assert.equal(operation.source,'create');
 const copy=structuredClone(operation);copy.attempts=3;assert.equal(copy.baseCursor,7);
 assert.equal(makeCreateOperation({id:2,syncId:'y',ownerId:'a'},11,'import').source,'import');
});

test('重试负载冻结正文、时间和图片资料，远端合并不改写已入队操作',()=>{
 const work={id:1,ownerId:'a',syncId:'x',kind:'writer',title:'原题',text:'原文',time:7,imageHash:'hash',blob:new Blob(['png'])};
 const op=makeCreateOperation(work,3,'import');work.time=99;work.title='远端题';
 assert.equal(op.createdAt,7);assert.equal(op.metadata.title,'原题');assert.equal(op.metadata.text,'原文');assert.equal(op.size,3);
});

test('空标题自写作品入队和跨设备合并后仍保留空标题',()=>{
 const work={id:1,ownerId:'a',syncId:'blank-title',kind:'writer',title:'',text:'正文',fingerprint:'blank',time:7,blob:new Blob(['png'])};
 const op=makeCreateOperation(work,0,'create');
 assert.equal(op.metadata.title,'');
 const [restored]=mergeChanges([],[],[{kind:'upsert',syncId:work.syncId,fingerprint:'blank',metadata:op.metadata,createdAt:7,revision:1}],'a');
 assert.equal(restored.title,'');assert.equal(restored.text,'正文');
});

test('素雅与未知笺饰保持旧版选诗和自写指纹',async()=>{
 const {fingerprintWork}=await import('../site/js/work-data.js');
 for(const [work,hash] of [
  [{poemId:'p'},'8669e14e9f88eb7e38d36e453bdc9a5093d55d40493e9db498fbb0e50adc8d37'],
  [{kind:'writer',text:'正文'},'5449168720bc3f041085aa7515572568e388805027c4833e6bc972de0aa11666']
 ]){
  for(const decoration of [undefined,'','unknown','constructor'])assert.equal(await fingerprintWork({...work,decoration},'hash'),hash);
  assert.notEqual(await fingerprintWork({...work,decoration:'plum'},'hash'),hash);
 }
});

test('两种作品的笺饰随快照跨设备合并，保留纸样与再写参数',()=>{
 for(const work of [{kind:'poem',poemId:'p',selection:{from:1,to:2}},{kind:'writer',text:'正文',rows:8,strip:true}]){
  for(const decoration of ['meander','ruyi','ice','plum','bamboo','orchid','mountains']){
   const options={...work,decoration,style:'zhalan'};
   const op=makeCreateOperation(options,0,'create');
   const [restored]=mergeChanges([],[],[{kind:'upsert',metadata:op.metadata}],'a');
   for(const key of Object.keys(options))assert.deepEqual(restored[key],options[key]);
  }
 }
});

// 运行实际调度逻辑，仅替换网络、账户、存储与定时器。
function syncFixture(queue=[]) {
 const source=readFileSync(new URL('../site/js/sync.js',import.meta.url),'utf8');
 const window=new EventTarget(),requests=[],timers=new Map();
 const account={userId:'a',generation:'1',status:'authenticated'};
 const env={
  window,document:new EventTarget(),Event,AbortController,AbortSignal,Blob,
  setTimeout(fn,delay){timers.set(fn,delay);return fn;},clearTimeout(fn){timers.delete(fn);},
  refreshAccount:async()=>account,getWorkContext:async()=>account,
  getCursor:async()=>0,applySyncPage:async()=>true,
  readOutbox:async()=>queue.slice(),finishOperation:async()=>queue.shift(),
  getQueuedWork:async()=>({blob:new Blob(['png'])}),
  fetch:async(url,{method})=>{
   requests.push(method+' '+url);
   return Response.json({items:[],hasMore:false,upload:true});
  }
 };
 const sync=runInNewContext(source.replace(/^import .*$/gm,'').replace(/^export /gm,'')+
  '\n({startSync,requestSync,getSyncStatus})',env);
 return {env,requests,timers,account,...sync};
}

test('空队列只拉取一次，上传或删除后仍拉取确认',async()=>{
 const pull='GET /api/works?cursor=0';
 for(const [queue,expected] of [
  [[],[pull]],
  [[{kind:'delete',syncId:'old'}],[pull,'DELETE /api/works/old',pull]],
  [[{kind:'create',opId:'new'}],[pull,'POST /api/works/intents','PUT /api/works/uploads/new','POST /api/works/commits',pull]]
 ]){
  const f=syncFixture(queue);f.startSync();await f.requestSync();
  assert.equal(f.getSyncStatus(),'已同步');assert.deepEqual(f.requests,expected);
 }
});

test('本轮会话确认不追加同步，其他标签页切换、退出和并发保存仍追加',async()=>{
 for(const [event,queued] of [
  [new CustomEvent('accountchange',{detail:'refresh'}),false],
  [new Event('accountchange'),true],
  [new CustomEvent('accountchange'),true],
  [new Event('worksaved'),true]
 ]){
  const f=syncFixture();
  f.env.refreshAccount=async()=>{
   await Promise.resolve();
   f.env.window.dispatchEvent(event);
   return f.account;
  };
  f.startSync();await f.requestSync();
  assert.equal([...f.timers.values()].includes(0),queued);
 }
});

test('拉取途中切换账户时中止在途请求，重新检查会话',async()=>{
 const f=syncFixture();
 let aborted=false;
 f.env.fetch=async(url,{signal})=>{
  f.env.window.dispatchEvent(new Event('accountchange'));
  aborted=signal.aborted;signal.throwIfAborted();
 };
 f.startSync();await f.requestSync();
 assert.ok(aborted);assert.ok([...f.timers.values()].includes(0));
});

test('空队列仍拉取到最后一页，首次 pageshow 不重复调度，缓存恢复重新同步',async()=>{
 const f=syncFixture();
 let cursor=0;
 f.env.getCursor=async()=>cursor;
 f.env.fetch=async url=>{
  f.requests.push(url);
  return Response.json({items:[],hasMore:cursor===0,nextCursor:cursor+1});
 };
 f.env.applySyncPage=async(user,generation,page)=>{cursor=page.nextCursor;return true;};
 f.startSync();await f.requestSync();
 f.env.window.dispatchEvent(new Event('pageshow'));
 assert.equal(f.timers.size,1);
 f.env.window.dispatchEvent(Object.assign(new Event('pageshow'),{persisted:true}));
 assert.equal(f.timers.size,0);
 await f.requestSync();
 assert.deepEqual(f.requests,[0,1,2].map(n=>'/api/works?cursor='+n));
});

test('扩展字款随选诗、自写快照同步，默认与未知字款沿用旧指纹', async () => {
  const { fingerprintWork, typefaces } = await import('../site/js/work-data.js');
  for (const work of [{ kind: 'poem', poemId: 'p' }, { kind: 'writer', text: '正文' }]) {
    const original = await fingerprintWork(work, 'hash');
    for (const typeface of ['', 'unknown', 'constructor']) {
      assert.equal(await fingerprintWork({ ...work, typeface }, 'hash'), original);
    }
    const fingerprints = new Set([original]);
    for (const typeface of Object.keys(typefaces).filter(Boolean)) {
      const { metadata } = makeCreateOperation({ ...work, typeface }, 0, 'create');
      const [restored] = mergeChanges([], [], [{ kind: 'upsert', metadata }], 'a');
      assert.equal(restored.typeface, typeface);
      fingerprints.add(await fingerprintWork(restored, 'hash'));
    }
    assert.equal(fingerprints.size, 10);
  }
});
