import { getAccount, refreshAccount } from './auth.js';
import { getCursor, getQueuedWork, getWorkContext, readOutbox, applySyncPage, finishOperation, cacheWorkImage } from './works.js';
import { workMetadata } from './work-data.js';
let running = null, timer = null, controller = null, started = false, failures = 0, text = '', reschedule = false;
export const getSyncStatus = () => text;
function report(message) { text=message; window.dispatchEvent(new Event('syncchange')); }
async function check(context) {
  const current=await getWorkContext();
  if(current.userId!==context.userId||current.generation!==context.generation||current.status==='locked') throw new Error('账户已切换');
}
async function api(path, context, method='GET', body) {
  await check(context);
  const response=await fetch('/api/works'+path,{method,credentials:'same-origin',headers:{'X-Shufa-Account':context.userId,...(body instanceof Blob?{'Content-Type':'image/png'}:body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:body instanceof Blob?body:JSON.stringify(body)}:{}),signal:AbortSignal.any([...(controller ? [controller.signal] : []),AbortSignal.timeout(30000)])});
  await check(context);
  if(!response.ok) {
    let data;try{data=await response.json();}catch{data={};}
    const error=new Error(data.error||'同步暂时失败');error.status=response.status;throw error;
  }
  return response;
}
async function pull(context) {
  let more=true;
  while(more) {
    const cursor=await getCursor(context.userId),page=await(await api('?cursor='+cursor,context)).json();
    const accepted=await applySyncPage(context.userId,context.generation,{...page,baseCursor:cursor});more=!accepted||page.hasMore;
  }
}
async function synchronize() {
  const context=await refreshAccount();
  if(!context.userId||context.status!=='authenticated') {report(context.status==='offline'?'离线：作品保存在本机，联网后同步':context.pendingLogout?'已退出本机，联网后完成退出':'未登录：作品仅保存在本机');return;}
  controller=new AbortController();report('正在同步……');
  await pull(context);
  let blocked='';
  const queue=await readOutbox(context.userId);
  for(const op of queue) {
    await check(context);
    try {
      if(op.kind==='delete') {
        await api('/'+op.syncId,context,'DELETE',{opId:op.opId,fingerprint:op.fingerprint,baseCursor:op.baseCursor});
        await finishOperation(op,context.generation,{});continue;
      }
      const work=await getQueuedWork(op,context.generation);if(!work)continue;
      if(!work.blob)throw new Error('本机原图暂时无法读取');
      const intent=await(await api('/intents',context,'POST',{opId:op.opId,syncId:op.syncId,metadata:op.metadata,imageHash:op.imageHash,size:op.size,createdAt:op.createdAt,baseCursor:op.baseCursor,source:op.source})).json();
      if(intent.upload) await api('/uploads/'+op.opId,context,'PUT',work.blob);
      const committed=await(await api('/commits',context,'POST',{opId:op.opId})).json();
      await finishOperation(op,context.generation,committed);
    } catch(error) {
      if(error.status===410) {await pull(context);blocked=error.message;continue;}
      if([400,409,413].includes(error.status)){blocked=error.message;continue;}
      throw error;
    }
  }
  if(queue.length)await pull(context);
  failures=0;
  const remaining=await readOutbox(context.userId);
  report(remaining.length ? `${remaining.length} 项待同步${blocked?'：'+blocked:''}` : '已同步');
}
export function requestSync(reason='manual') {
  if(!started)return Promise.resolve();
  if(running){if(['save','online','account'].includes(reason))reschedule=true;return running;}
  clearTimeout(timer);
  running=synchronize().catch(async error=>{
    failures++;
    if(error.status===401){await refreshAccount();report('登录已过期，请重新登录；作品仍在本机');}
    else if(error.name!=='AbortError')report(error.message||'同步失败，作品仍在本机，稍后重试');
  }).finally(()=>{
    running=null;controller=null;
    if(reschedule){reschedule=false;timer=setTimeout(()=>requestSync('queued'),0);}
    else timer=setTimeout(()=>{if(document.visibilityState==='visible')requestSync('timer');},Math.min(300000,30000*2**Math.min(failures,4)));
  });
  return running;
}
export function startSync() {
  if(started)return;started=true;
  window.addEventListener('online',()=>requestSync('online'));
  window.addEventListener('pageshow',event=>{if(event.persisted)requestSync('pageshow');});
  document.addEventListener('visibilitychange',()=>{if(document.visibilityState==='visible')requestSync('visible');});
  window.addEventListener('accountchange',event=>{
    // 本页正在确认的会话已包含此次变化。跨页广播不携带来源，仍需重新检查。
    if(running&&!controller&&event.detail==='refresh')return;
    controller?.abort();requestSync('account');
  });
  // 拉取与队列确认也会触发 workschange，不把它们当作新保存以免无限同步。
  window.addEventListener('worksaved',()=>requestSync('save'));
  requestSync('start');
}
export function stopSync(){started=false;clearTimeout(timer);controller?.abort();}
export async function ensureWorkImage(work) {
  if(work.blob)return work.blob;
  const context=await getAccount();
  if(!context.userId||context.userId!==work.ownerId)throw new Error('请先登录这幅作品所属的账户');
  {
    const response=await api('/'+(work.canonicalId||work.syncId)+'/image',context);
    const blob=await response.blob();await cacheWorkImage(work.id,context.userId,context.generation,blob);return blob;
  }
}
