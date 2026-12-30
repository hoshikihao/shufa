import { listWorks, deleteWork, getWorkContext } from './works.js';
import { authRequest, getUser, refreshAccount, signOut, socialLogin } from './auth.js';
import { startSync, requestSync, getSyncStatus, ensureWorkImage } from './sync.js';
const $=id=>document.getElementById(id), gallery=$('gallery'),summary=$('summary'),empty=$('empty');
const LABELS={trad:'繁体',simp:'简体',clean:'素笺',zhalan:'乌丝栏'};
const when=t=>new Date(t).toLocaleString('zh-CN',{month:'long',day:'numeric',hour:'2-digit',minute:'2-digit'});
const el=(tag,props={},...kids)=>{const node=Object.assign(document.createElement(tag),props);node.append(...kids);return node;};
let epoch=0,urls=[],mode='login',google=false;
const params=new URLSearchParams(location.search),resetToken=params.get('token');
if(resetToken) {mode='reset';history.replaceState(null,'',location.pathname);}
const errors={account_not_linked:'此邮箱已使用其他方式注册，请使用原来的方式登录。',email_not_verified:'请先验证邮箱，再登录。'};
if(params.get('error'))$('account-message').textContent=errors[params.get('error')]||'登录未完成，请重试。';

async function render() {
  const current=++epoch;
  try {
    const works=await listWorks();if(current!==epoch)return;
    for(const url of urls)URL.revokeObjectURL(url);urls=[];gallery.replaceChildren();
    summary.textContent=works.length?`共 ${works.length} 幅`:'';gallery.hidden=!works.length;empty.hidden=!!works.length;
    for(const work of works)gallery.append(card(work,current));
  }catch{summary.textContent='读不到本机作品，请检查浏览器存储权限';}
}
function card(work,current) {
  const title=work.title||'无题';
  const img=el('img',{alt:`小楷作品：${work.author}《${title}》`,loading:'lazy'}),view=el('a',{className:'sheet',target:'_blank',rel:'noopener',ariaLabel:`查看大图：${title}`},img);
  const download=el('a',{href:'#',textContent:'下载'}),remove=el('button',{type:'button',textContent:'删除'});
  const rewrite=work.kind==='writer'?'writer.html?work='+work.id:'create.html?id='+encodeURIComponent(work.poemId)+(work.selection?'&from='+work.selection.from+'&to='+work.selection.to:'')+'&edition='+work.edition+'&style='+work.style;
  const notice=el('p',{className:'meta',textContent:work.syncState==='pending'?'待同步':''});
  const li=el('li',{},view,el('h2',{textContent:title}),el('p',{className:'meta',textContent:`${work.author||'自写'} · ${LABELS[work.edition]||''} · ${LABELS[work.style]||''}`}),el('p',{className:'meta',textContent:when(work.time)}),notice,el('div',{className:'ops'},download,el('a',{href:rewrite,textContent:'再写'}),remove));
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
async function accountUI() {
  const state=await getWorkContext(),signed=!!state.userId&&state.status!=='locked';
  $('guest-account').hidden=signed;$('signed-account').hidden=!signed;
  if(signed)$('account-title').textContent=getUser()?.id===state.userId?getUser().email:'我的账户';
  else updateAccountTitle();
  $('google-login').hidden=!google||mode==='reset';
  $('sync-status').textContent=getSyncStatus()||(signed?'准备同步……':'未登录也能在本机保存；登录后自动合并已有作品。');
  $('storage-note').textContent=signed?'作品先保存在本机，再同步到当前账户；退出后隐藏该账户作品。':'未登录的作品只存在本机浏览器；清除浏览数据会一并清除，喜欢的请下载保存。';
}
for(const button of document.querySelectorAll('[data-mode]'))button.addEventListener('click',()=>setMode(button.dataset.mode));
$('auth-form').addEventListener('submit',async event=>{
  event.preventDefault();const button=$('auth-submit');button.disabled=true;$('account-message').textContent='';
  const email=$('account-email').value.trim(),password=$('account-password').value;
  try{
    if(mode==='login') {await authRequest('sign-in/email',{email,password});await refreshAccount();await requestSync('account');}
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
$('google-login').addEventListener('click',()=>socialLogin().catch(error=>$('account-message').textContent=error.message));
$('account-logout').addEventListener('click',()=>signOut().then(()=>{accountUI();render();}));
$('sync-now').addEventListener('click',()=>requestSync());
window.addEventListener('workschange',render);window.addEventListener('accountchange',()=>{accountUI();render();});window.addEventListener('syncchange',accountUI);
window.addEventListener('storageblocked',()=>summary.textContent='请关闭本站其他旧标签页，再重试读取作品');
setMode(mode);render();startSync();accountUI();
authRequest('config').then(config=>{google=config.google;accountUI();}).catch(()=>{});
