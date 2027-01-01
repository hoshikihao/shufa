// 自写诗文在本机排版；下载时同时保存可再写的快照，登录后由共用模块同步。
import { decorationId, typefaceId } from './work-data.js';
import { loadFont, drawSheet, exportPng, loadPainting, mountPapers, mountDecorations, mountTypefaces } from './calligraphy.js';
import { saveWork, getWork, getWorkContext, captureWorkContext } from './works.js';
import { startSync } from './sync.js';
const $=id=>document.getElementById(id),canvas=$('sheet'),status=$('status'),download=$('download'),retry=$('retry');
const value=name=>document.querySelector(`input[name=${name}]:checked`).value;
mountPapers();
mountDecorations();
const showTypeface = mountTypefaces();
let revision=0,rendered=null,saved=null,exporting=false,editorContext=null;
const artwork=$('artwork'),viewer=$('viewer'),preview=viewer.querySelector('canvas');
artwork.addEventListener('click',()=>{
  preview.width=canvas.width;
  preview.height=canvas.height;
  preview.getContext('2d').drawImage(canvas,0,0);
  viewer.showModal();
});
viewer.addEventListener('click',()=>viewer.close());
viewer.addEventListener('close',()=>{preview.width=preview.height=0;});

async function draw() {
  const current=++revision,edition=value('edition');
  const options={text:$('text').value,title:$('title').value,author:$('author').value,rows:$('rows').value,strip:$('strip').checked,edition,style:value('style'),decoration:value('decoration'),typeface:value('typeface')};
  showTypeface(options.typeface);
  const contextPromise=captureWorkContext();rendered=null;artwork.disabled=true;download.disabled=true;retry.hidden=true;
  status.textContent=`正在载入${edition==='trad'?'繁体':'简体'}字体，首次打开请稍候……`;
  try{
    const [context,image]=await Promise.all([contextPromise,loadPainting(options.decoration),loadFont(options)]);
    if(current!==revision)return;
    const {hasBody}=drawSheet(canvas,options,image);
    artwork.hidden=false;editorContext=context;rendered={options,context,signature:JSON.stringify(options)};
    artwork.disabled=!hasBody;
    download.disabled=!hasBody||exporting;status.textContent=hasBody?'下载时会同时保存在「我的」':'写下正文后即可下载';
    canvas.setAttribute('aria-label',`自写诗文预览：${options.title||'无题'}`);
  }catch(error){if(current===revision){artwork.hidden=true;status.textContent=error.message;retry.hidden=false;}}
}
download.addEventListener('click',async()=>{
  if(download.disabled||!rendered||exporting)return;
  const snapshot=rendered;exporting=true;download.disabled=true;
  try{
    const blob=await exportPng(canvas),link=document.createElement('a');
    link.href=URL.createObjectURL(blob);link.download=`${(snapshot.options.title.trim()||'自写').replace(/[\\/:*?"<>|]/g,'')}_星树书房.png`;link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
    const key=JSON.stringify([snapshot.context?.userId,snapshot.signature]);
    if(saved!==key){
      try{await saveWork({...snapshot.options,title:snapshot.options.title.trim(),kind:'writer',format:'png',blob},snapshot.context);saved=key;if(rendered===snapshot)status.textContent='已保存在「我的」';}
      catch{if(rendered===snapshot)status.textContent='图片已下载，但没能保存在「我的」，请保留下载文件并重试';}
    }
  }catch(error){status.textContent=error.message;}
  finally{exporting=false;download.disabled=!rendered;}
});
for(const input of document.querySelectorAll('input,textarea'))input.addEventListener('input',draw);
retry.addEventListener('click',draw);
async function init(){
  const workId=new URLSearchParams(location.search).get('work');
  if(workId){
    try{
      const work=await getWork(workId);if(!work||work.kind!=='writer')throw new Error('这幅自写作品不在当前账户或本机，请返回「我的」重试');
      editorContext=await getWorkContext();
      for(const key of ['text','title','author','rows'])$(key).value=work[key]||'';
      $('strip').checked=work.strip;
      document.querySelector('input[name=typeface][value="' + typefaceId(work.typeface) + '"]').checked=true;
      document.querySelector('input[name=decoration][value="' + decorationId(work.decoration) + '"]').checked=true;
      for(const key of ['edition','style'])for(const radio of document.querySelectorAll(`input[name=${key}]`))radio.checked=radio.value===work[key];
    }catch(error){status.textContent=error.message;return;}
  }
  draw();startSync();
}
window.addEventListener('accountchange',async()=>{
  try{
    const state=await getWorkContext();
    if(editorContext?.userId&&state.generation!==editorContext.generation){
      viewer.close();artwork.disabled=true;
      revision++;rendered=null;saved=null;editorContext=state;
      for(const key of ['text','title','author'])$(key).value='';
      canvas.getContext('2d').clearRect(0,0,canvas.width,canvas.height);download.disabled=true;
      status.textContent='账户已变更，已清空上一账户的正文，请重新填写或从「我的」打开作品';
    }
  }catch{download.disabled=true;}
});
init();
