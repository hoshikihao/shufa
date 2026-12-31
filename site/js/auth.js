import { getWorkContext, setWorkAccount, claimGuestWorks } from './works.js';
let currentUser=null,refreshing=null,sessionFailed=false;
export const sessionCheckFailed=()=>sessionFailed;
export const getUser=()=>currentUser;
export const getAccount=getWorkContext;
async function rawRequest(path,body) {
  const response=await fetch('/api/auth/'+path,{method:body?'POST':'GET',credentials:'same-origin',headers:body?{'Content-Type':'application/json'}:{},...(body?{body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(15000)});
  let data;try{data=await response.json();}catch{data={};}
  if(!response.ok){const error=new Error(data.error||data.message||'账户服务暂时无法连接');error.status=response.status;error.code=data.code;throw error;}
  return data;
}
function sessionLock(action) {
  if(!navigator.locks)throw new Error('当前浏览器不支持账户会话协调，仍可在本机创作');
  return navigator.locks.request('shufa-account-session',action);
}
async function flushLogout(state,source) {
  if(!state.pendingLogout)return state;
  await rawRequest('sign-out',{});
  return await setWorkAccount(null,'guest',false,state.generation,source)||await getWorkContext();
}
export const authRequest=(path,body)=>path==='config'?rawRequest(path,body):sessionLock(async()=>{
  const state=await getWorkContext();
  if(state.pendingLogout)await flushLogout(state);
  return rawRequest(path,body);
});
export function refreshAccount() {
  if(refreshing)return refreshing;
  refreshing=sessionLock(async()=>{
    let state=await getWorkContext();
    try{
      state=await flushLogout(state,'refresh');
      const session=await rawRequest('get-session'),user=session?.user?.emailVerified?session.user:null;
      sessionFailed=false;
      let next=state;
      if(user) {
        if(state.userId!==user.id||state.status!=='authenticated')next=await setWorkAccount(user.id,'authenticated',false,state.generation,'refresh');
        else if((await getWorkContext()).generation!==state.generation)next=null;
        if(!next)return getWorkContext();
        currentUser=user;await claimGuestWorks(user.id);
      }else if(state.userId||state.status!=='guest')next=await setWorkAccount(null,'guest',false,state.generation,'refresh');
      if(!next)return getWorkContext();
      if(!user)currentUser=null;
      return next;
    }catch(error){
      sessionFailed=true;
      const latest=await getWorkContext();if(latest.generation!==state.generation)return latest;
      if(state.userId&&!state.pendingLogout&&state.status!=='locked'&&(!error.status||error.status>=500)) {
        if(state.status!=='offline')return await setWorkAccount(state.userId,'offline',false,state.generation,'refresh')||await getWorkContext();
      }
      return latest;
    }
  }).finally(()=>{refreshing=null;});
  return refreshing;
}
export async function signOut() {
  currentUser=null;
  const old=await getWorkContext();
  const locked=old.pendingLogout?old:await setWorkAccount(null,'locked',true,old.generation);
  if(!locked)return;
  try{
    await sessionLock(async()=>{
      const latest=await getWorkContext();
      if(latest.generation===locked.generation&&latest.pendingLogout)await flushLogout(latest);
    });
  }catch{ /* 先锁定本机，待联网后串行完成退出；不恢复旧账户。 */ }
}
export async function socialLogin() {
  const result=await authRequest('sign-in/social',{provider:'google',callbackURL:location.origin+'/works.html'});
  if(!result.url)throw new Error('Google 登录暂不可用');location.assign(result.url);
}
