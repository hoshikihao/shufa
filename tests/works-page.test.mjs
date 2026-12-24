import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const source=readFileSync(new URL('../site/js/page-works.js',import.meta.url),'utf8');
// 只隔离 DOM、图片 I/O 和窗口边界，执行实际卡片逻辑。
function fixture() {
  let resolve,reject;
  const image=new Promise((ok,fail)=>{resolve=ok;reject=fail;});
  const el=(tag,props={},...children)=>Object.assign({tag,children,listeners:{},addEventListener(type,fn){this.listeners[type]=fn;}},props);
  const navigations=[];
  const popup={opener:{},closed:false,location:{replace(url){navigations.push(url);}},close(){this.closed=true;}};
  const context={el,LABELS:{trad:'繁体',clean:'素笺'},when:()=>'',epoch:1,urls:[],
    URL:{createObjectURL:()=> 'blob:https://shufa.test/image'},
    IntersectionObserver:class{
      constructor(callback){context.enterViewport=()=>callback([{isIntersecting:true}]);}
      observe(){}
      disconnect(){}
    },
    loads:0,ensureWorkImage:()=>{context.loads++;return image;},
    window:{open(){context.opened=true;return context.blocked?null:popup;},location:{assign(url){navigations.push(url);}}}};
  const card=runInNewContext(source.slice(source.indexOf('function card('),source.indexOf('function setMode('))+'\ncard;',context);
  const node=card({id:1,syncId:'cloud',kind:'writer',title:'',author:'',edition:'trad',style:'clean',time:1},1);
  const view=node.children[0],notice=node.children[4];
  const click=()=>{let prevented=false;const done=view.listeners.click({preventDefault(){prevented=true;}});return {done,prevented};};
  return {context,popup,navigations,resolve,reject,click,view,notice};
}

test('云端图片首次点击先保留窗口，加载完成后直接显示，不需要第二次点击',async()=>{
  const f=fixture(),click=f.click();
  assert.equal(click.prevented,true);
  assert.equal(f.context.opened,true);
  assert.equal(f.popup.opener,null);
  f.resolve(new Blob(['png']));await click.done;
  assert.deepEqual(f.navigations,['blob:https://shufa.test/image']);
});

test('卡片进入视口后图片尚未返回，首次点击复用在途请求并打开大图',async()=>{
  const f=fixture();
  f.context.enterViewport();
  assert.equal(f.context.loads,1);
  assert.equal(f.view.href,undefined);
  const click=f.click();
  assert.equal(f.context.opened,true);
  assert.equal(f.context.loads,1);
  f.resolve(new Blob(['png']));await click.done;
  assert.deepEqual(f.navigations,[f.view.href]);
  assert.equal(f.view.href,'blob:https://shufa.test/image');
});

test('图片加载失败或页面已变化时关闭预留窗口，不打开失效作品',async()=>{
  for(const stale of [false,true]){
    const f=fixture(),click=f.click();
    if(stale){f.context.epoch=2;f.resolve(new Blob(['png']));}
    else f.reject(new Error('读取失败'));
    await click.done;
    assert.equal(f.popup.closed,true);assert.deepEqual(f.navigations,[]);
    if(!stale)assert.equal(f.notice.textContent,'读取失败');
  }
});

test('浏览器禁止新窗口时在当前页显示加载完成的图片',async()=>{
  const f=fixture();f.context.blocked=true;
  const click=f.click();f.resolve(new Blob(['png']));await click.done;
  assert.deepEqual(f.navigations,['blob:https://shufa.test/image']);
});
