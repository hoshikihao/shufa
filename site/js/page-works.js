import { papers } from './work-data.js';
import { listWorks, deleteWork, getWorkContext } from './works.js';
import { authRequest, sessionCheckFailed, getUser, refreshAccount, signOut, socialLogin } from './auth.js';
import { startSync, requestSync, getSyncStatus, ensureWorkImage } from './sync.js';
const $=id=>document.getElementById(id), gallery=$('gallery'),summary=$('summary'),empty=$('empty');
const LABELS={trad:'繁体',simp:'简体',...papers};
const when=t=>new Date(t).toLocaleString('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'});
const el=(tag,props={},...kids)=>{const node=Object.assign(document.createElement(tag),props);node.append(...kids);return node;};
let epoch=0,urls=[],mode='login',google=false;
const params=new URLSearchParams(location.search),resetToken=params.get('token');
if(resetToken) {mode='reset';history.replaceState(null,'',location.pathname);}
const errors={account_not_linked:'此邮箱已使用其他方式注册，请使用原来的方式登录。',email_not_verified:'请先验证邮箱，再登录。'};
if(params.get('error'))$('account-message').textContent=errors[params.get('error')]||'登录未完成，请重试。';

let accountReady=false,accountRevision=0,firstSync=true,localEmpty=false;
function clearGallery(message) {
  ++epoch;localEmpty=false;
  for(const url of urls)URL.revokeObjectURL(url);
  urls=[];gallery.replaceChildren();gallery.hidden=empty.hidden=true;
  summary.textContent=message;
}
function showEmptyState() {
  const status=getSyncStatus();
  let message='';
  if(sessionCheckFailed())message='暂时无法确认账户，请联网后重试';
  else if(activeAccount&&firstSync)message=!status||status==='正在同步……'?'正在同步作品……':'同步未完成，请稍后重试';
  summary.textContent=message;empty.hidden=!!message;
}
async function render() {
  if(!accountReady)return;
  localEmpty=false;
  const current=++epoch;
  try {
    const works=await listWorks();if(current!==epoch)return;
    if(works.some(work=>(work.ownerId||null)!==activeAccount))return;
    clearGallery(works.length?`共 ${works.length} 幅`:'');
    if(!works.length){localEmpty=true;showEmptyState();return;}
    gallery.hidden=false;
    for(const work of works)gallery.append(card(work,epoch));
  }catch{if(current===epoch)clearGallery('读不到本机作品，请检查浏览器存储权限');}
}
function card(work,current) {
  const title=work.title||'无题';
  const img=el('img',{alt:`小楷作品：${work.author}《${title}》`,loading:'lazy'}),view=el('a',{className:'sheet',target:'_blank',rel:'noopener',ariaLabel:`查看大图：${title}`},img);
  const download=el('a',{href:'#',textContent:'下载'}),remove=el('button',{type:'button',textContent:'删除'});
  const rewrite=work.kind==='writer'?'writer.html?work='+work.id:'create.html?id='+encodeURIComponent(work.poemId)+(work.selection?'&from='+work.selection.from+'&to='+work.selection.to:'')+'&edition='+work.edition+'&style='+work.style+(work.typeface?'&typeface='+encodeURIComponent(work.typeface):'')+(work.decoration?'&decoration='+encodeURIComponent(work.decoration):'');
  const notice=el('p',{className:'meta',textContent:work.syncState==='pending'?'待同步':''});
  const menu=el('details',{name:'work-actions'},el('summary',{ariaLabel:'作品操作：'+title}),
    el('div',{className:'ops'},download,el('a',{href:rewrite,textContent:'再写'}),remove));
  const li=el('li',{},view,el('h2',{textContent:title}),el('p',{className:'meta',textContent:`${work.author||'自写'} · ${LABELS[work.edition]||''} · ${LABELS[work.style]||''}`}),el('p',{className:'meta',textContent:when(work.time)}),notice,menu);
  let loading=null,url=null;
  const load=()=>loading||=(async()=>{
    try{
      const blob=await ensureWorkImage(work);if(current!==epoch)return null;
      url=URL.createObjectURL(blob);urls.push(url);img.src=url;view.href=url;
      download.href=url;download.download=`${title.replace(/[\\/:*?"<>|]/g,'')}_星树书房.png`;return url;
    }catch(error){if(current===epoch)notice.textContent=error.message;loading=null;return null;}
  })();
  if(work.blob)load();else {
    const observer=new IntersectionObserver(entries=>{if(entries.some(e=>e.isIntersecting)){observer.disconnect();if(current===epoch)load();}});observer.observe(li);
  }
  view.addEventListener('click',async event=>{
    if(url)return;
    event.preventDefault();
    // 在用户点击时保留窗口，避免等待图片后被 Safari 当作弹窗拦截。
    const popup=window.open('about:blank','_blank');
    if(popup)popup.opener=null;
    const loaded=await load();
    if(!loaded){popup?.close();return;}
    if(popup){if(!popup.closed)popup.location.replace(loaded);}
    else window.location.assign(loaded);
  });
  download.addEventListener('click',async event=>{if(!url){event.preventDefault();const loaded=await load();if(loaded)download.click();}});
  remove.addEventListener('click',async()=>{
    if(!confirm(`删除《${title}》？${work.ownerId?'其他设备也会同步删除。':'删除后无法恢复。'}`))return;
    try{await deleteWork(work.id);}catch(error){notice.textContent=error.message;}
  });
  return li;
}
function updateAccountTitle() {
  $('account-title').textContent={login:'登录书房',register:'注册账户',forgot:'找回密码',reset:'设置新密码'}[mode];
}
function setMode(next) {
  mode=next;const reset=mode==='reset',forgot=mode==='forgot';
  updateAccountTitle();
  $('email-field').hidden=reset;$('account-email').required=!reset;
  $('password-field').hidden=forgot;$('account-password').required=!forgot;
  $('account-password').value='';$('account-password').minLength=mode==='register'||reset?12:1;
  $('account-password').autocomplete=mode==='register'||reset?'new-password':'current-password';
  $('password-hint').hidden=mode!=='register';
  $('auth-submit').textContent={login:'登录',register:'注册并发送验证邮件',forgot:'发送重置邮件',reset:'设置新密码'}[mode];
  for(const button of document.querySelectorAll('[data-mode]'))button.setAttribute('aria-pressed',String(button.dataset.mode===mode));
}
document.addEventListener('click',event=>{
  for(const menu of gallery.querySelectorAll('details[open]'))if(!menu.querySelector('summary').contains(event.target))menu.open=false;
});
document.addEventListener('keydown',event=>{
  if(event.key==='Escape')for(const menu of gallery.querySelectorAll('details[open]'))menu.open=false;
});
$('open-settings').onclick=()=>$('settings').showModal();
for(const button of document.querySelectorAll('[data-close]'))button.onclick=()=>button.closest('dialog').close();

let activeAccount=null,editing=null,photo,bitmap,drag,x=0,y=0;
const editor=$('editor'),crop=$('crop'),zoom=$('zoom'),nickname=$('nickname');
function showAvatar(node,name,image) {
  const initial=Array.from(name?.trim()||'书')[0];
  if(!/^\/api\/auth\/avatar\/[a-f0-9-]{36}$/.test(image)){node.textContent=initial;return;}
  if(node.firstElementChild?.getAttribute('src')===image){
    if(node.firstElementChild.hidden)node.firstChild.textContent=initial;
    return;
  }
  const img=el('img',{alt:'',hidden:true});
  img.onload=()=>{if(img.parentNode===node){img.hidden=false;node.replaceChildren(img);}};
  img.onerror=()=>img.remove();
  node.replaceChildren(initial,img);img.src=image;
}
function preview() {
  crop.hidden=zoom.hidden=!bitmap;
  $('avatar-preview').hidden=!!bitmap;
  showAvatar($('avatar-preview'),nickname.value,photo===null?null:editing?.image);
  $('reset-photo').hidden=!bitmap&&(!editing?.image||photo===null);
}
function clearPhoto() {
  bitmap?.close();bitmap=drag=null;zoom.value=1;x=y=0;$('photo').value='';
}
$('edit-profile').onclick=()=>{
  editing=getUser();
  if(!editing||editing.id!==activeAccount)return;
  nickname.value=editing.name;photo=undefined;$('profile-error').textContent='';
  preview();editor.showModal();
};
editor.onclose=()=>{clearPhoto();editing=null;nickname.value='';$('avatar-preview').replaceChildren();crop.width=320;};
nickname.oninput=preview;
$('choose-photo').onclick=()=>$('photo').click();
$('reset-photo').onclick=()=>{clearPhoto();photo=null;preview();};
function drawCrop() {
  const ctx=crop.getContext('2d'),size=crop.width,scale=size/Math.min(bitmap.width,bitmap.height)*Number(zoom.value);
  const w=bitmap.width*scale,h=bitmap.height*scale;
  const clamp=(value,limit)=>Math.max(-limit,Math.min(limit,value));
  x=clamp(x,(w-size)/2);y=clamp(y,(h-size)/2);
  ctx.fillStyle='#fff';ctx.fillRect(0,0,size,size);
  ctx.drawImage(bitmap,(size-w)/2+x,(size-h)/2+y,w,h);
}
$('photo').onchange=async()=>{
  const file=$('photo').files[0];if(!file)return;
  $('profile-error').textContent='';
  if(!['image/jpeg','image/png','image/webp'].includes(file.type)||file.size>10485760){
    $('profile-error').textContent='请选择 10 MB 以内的 JPG、PNG 或 WebP 图片';return;
  }
  $('save-profile').disabled=true;
  try{
    const decoded=await createImageBitmap(file);
    if(!editor.open||$('photo').files[0]!==file){decoded.close();return;}
    clearPhoto();bitmap=decoded;drawCrop();preview();
  }catch{$('profile-error').textContent='无法读取图片，请换一张试试';}
  finally{$('save-profile').disabled=false;}
};
zoom.oninput=drawCrop;
crop.onpointerdown=e=>{crop.setPointerCapture(e.pointerId);drag=e;};
crop.onlostpointercapture=()=>drag=null;
crop.onpointermove=e=>{
  if(!drag||drag.pointerId!==e.pointerId)return;
  const scale=crop.width/crop.clientWidth;
  x+=(e.clientX-drag.clientX)*scale;y+=(e.clientY-drag.clientY)*scale;drag=e;drawCrop();
};
crop.onkeydown=e=>{
  const delta={ArrowUp:[0,-5],ArrowDown:[0,5],ArrowLeft:[-5,0],ArrowRight:[5,0]}[e.key];
  if(delta){e.preventDefault();x+=delta[0];y+=delta[1];drawCrop();}
};
$('profile-form').onsubmit=async event=>{
  event.preventDefault();
  const user=editing,name=nickname.value.trim();
  if(!name){$('profile-error').textContent='请输入昵称';return;}
  $('save-profile').disabled=true;
  try{
    const result=await authRequest('profile',{account:user.id,name,photo:bitmap?crop.toDataURL('image/jpeg',.86).split(',')[1]:photo});
    if(editing!==user)return;
    if(getUser()?.id===user.id)Object.assign(getUser(),result);
    editor.close();await accountUI();
  }catch(error){if(editing===user)$('profile-error').textContent=error.status?error.message:'保存失败，请检查网络后重试';}
  finally{$('save-profile').disabled=false;}
};
async function accountUI() {
  const revision=++accountRevision;
  const state=await getWorkContext(),signed=!!state.userId&&state.status!=='locked';
  if(revision!==accountRevision)return;
  const user=signed&&getUser()?.id===state.userId?getUser():null;
  const ready=!signed||!!user;
  if(!ready){
    clearGallery(state.status==='offline'?'离线，联网确认账户后可查看作品':'暂时无法确认账户，请稍后重试');
  }
  $('account-loading').hidden=true;
  $('login-panel').hidden=signed;$('signed-account').hidden=!signed;
  if(!signed)updateAccountTitle();
  if(!signed||activeAccount!==state.userId){
    $('editor').close();$('settings').close();
  }
  activeAccount=signed?state.userId:null;
  $('display-name').textContent=user?.name||'我的书房';
  $('profile-email').textContent=user?.email||'联网后可查看';
  $('edit-profile').disabled=!user||state.status!=='authenticated';
  showAvatar($('avatar'),user?.name,user?.image);
  $('google-login').hidden=!google||mode==='reset';
  const status=getSyncStatus()||(signed?'准备同步……':'未登录也能在本机保存；登录后自动合并已有作品。');
  $('sync-status').textContent=$('settings-sync').textContent=status;
  $('sync-status').className=status==='已同步'?'ready':status.includes('同步中')||status.includes('……')?'':'warning';
  $('guest-status').textContent=state.pendingLogout?'已退出本机，联网后完成退出':sessionCheckFailed()?'无法确认登录状态，请检查网络后重试。':'未登录也能在本机保存；登录后自动合并已有作品。';
  const needsRender=ready&&!accountReady;
  accountReady=ready;
  if(needsRender)render();
  else if(ready&&localEmpty)showEmptyState();
  $('storage-note').hidden=signed;
  $('storage-note').textContent='未登录的作品只存在本机浏览器；清除浏览数据会一并清除，喜欢的请下载保存。';
}
for(const button of document.querySelectorAll('[data-mode]'))button.addEventListener('click',()=>setMode(button.dataset.mode));
$('auth-form').addEventListener('submit',async event=>{
  event.preventDefault();const button=$('auth-submit');button.disabled=true;$('account-message').textContent='';
  const email=$('account-email').value.trim(),password=$('account-password').value;
  try{
    if(mode==='login') {await authRequest('sign-in/email',{email,password});await requestSync('account');}
    if(mode==='register') {await authRequest('sign-up/email',{name:'书友',email,password,callbackURL:location.origin+'/works.html'});$('account-message').textContent='请查收验证邮件，验证后用邮箱和密码登录。';$('resend-verification').hidden=false;}
    if(mode==='forgot') {await authRequest('request-password-reset',{email,redirectTo:location.origin+'/works.html'});$('account-message').textContent='如果邮箱已注册，会收到重置链接，请检查收件箱。';}
    if(mode==='reset') {await authRequest('reset-password',{token:resetToken,newPassword:password});setMode('login');$('account-message').textContent='密码已更新，请重新登录。';}
  }catch(error){$('account-message').textContent=error.code==='EMAIL_NOT_VERIFIED'?'请先验证邮箱，或重新发送验证邮件。':errors[error.code]||error.message;if(error.status===403)$('resend-verification').hidden=false;}
  finally{$('account-password').value='';button.disabled=false;accountUI();}
});
$('resend-verification').addEventListener('click',async()=>{
  if(!$('account-email').reportValidity())return;
  try{await authRequest('send-verification-email',{email:$('account-email').value.trim(),callbackURL:location.origin+'/works.html'});$('account-message').textContent='验证邮件已请求发送，请检查收件箱。';}catch(error){$('account-message').textContent=error.message;}
});
const googleButton=$('google-login'),logoutButton=$('account-logout');
const googleLabel=Array.from(googleButton.childNodes);
function resetGoogle() {
  googleButton.disabled=false;
  googleButton.replaceChildren(...googleLabel);
  googleButton.setAttribute('aria-label','使用 Google 登录');
}
googleButton.addEventListener('click',async()=>{
  googleButton.disabled=true;
  googleButton.textContent='正在前往 Google……';
  googleButton.setAttribute('aria-label',googleButton.textContent);
  $('account-message').textContent='';
  try{await socialLogin();}
  catch(error){resetGoogle();$('account-message').textContent=error.status?error.message:'Google 登录未完成，请重试。';}
});
logoutButton.addEventListener('click',async()=>{
  logoutButton.disabled=true;logoutButton.textContent='正在退出……';
  $('logout-message').hidden=true;
  try{await signOut();await accountUI();}
  catch{
    $('logout-message').textContent='退出失败，请重试。';
    $('logout-message').hidden=false;
  }finally{logoutButton.disabled=false;logoutButton.textContent='退出账户';}
});
$('sync-now').addEventListener('click',()=>requestSync());
function resetAccount() {
  ++accountRevision;accountReady=false;activeAccount=null;firstSync=true;
  $('editor').close();$('settings').close();
  $('logout-message').hidden=true;
  $('signed-account').hidden=$('login-panel').hidden=$('storage-note').hidden=true;
  $('account-loading').textContent=logoutButton.disabled?'正在退出……':'正在读取账户信息……';
  $('account-loading').hidden=false;
  clearGallery('正在读取……');
}
function accountError(){
  resetAccount();
  $('account-loading').textContent='无法读取账户信息，请检查浏览器存储权限后刷新。';
  summary.textContent='无法读取本机作品';
}
window.addEventListener('workschange',render);
window.addEventListener('accountchange',resetAccount);
window.addEventListener('syncchange',()=>{
  if(getSyncStatus()==='已同步')firstSync=false;
  accountUI().catch(accountError);
});
window.addEventListener('storageblocked',()=>summary.textContent='请关闭本站其他旧标签页，再重试读取作品');
window.addEventListener('pagehide',event=>{if(event.persisted)resetAccount();});
window.addEventListener('pageshow',event=>{
  if(event.persisted){resetGoogle();refreshAccount().then(accountUI).catch(accountError);}
});
setMode(mode);startSync();
// 首次同步在会话确认后发出 syncchange，期间不读取旧账户的作品。
authRequest('config').then(config=>{
  google=config.google;
  $('google-login').hidden=!google||mode==='reset';
}).catch(()=>{});
