import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const seed=JSON.parse(await readFile(new URL('../docs/products.json',import.meta.url),'utf8'));
async function setup({search='',home=false,clipboard=true,nativeCopy=false,origin='https://hooyamode.ir'}={}){
 const nodes=new Map(),events=new Map(),windowEvents=new Map(),copied=[];
 const element=key=>{
  if(!nodes.has(key))nodes.set(key,{dataset:{},value:'',textContent:'',innerHTML:'',hidden:false,open:false,listeners:new Map(),classList:{add(){},remove(){},toggle(){}},setAttribute(){},append(){},focus(){this.focused=true;},select(){this.selected=true;},setSelectionRange(start,end){this.selectionRange=[start,end];},showModal(){this.open=true;},close(){this.open=false;this.listeners.get('close')?.();},addEventListener(name,handler){this.listeners.set(name,handler);}});
  return nodes.get(key);
 };
 element('#catalog-snapshot').textContent=JSON.stringify(seed);element('#main').dataset.catalog=home?'':'full';
 const initial=origin+'/'+(home?'':'products.html')+search,entries=[{url:initial,state:null}];let index=0;
 const window={location:new URL(initial),addEventListener:(name,handler)=>windowEvents.set(name,handler)};
 window.history={get state(){return entries[index].state;},pushState(state,unused,url){entries.splice(index+1);entries.push({state,url:String(url)});index++;window.location=new URL(url,window.location);},replaceState(state,unused,url){entries[index]={state,url:String(url)};window.location=new URL(url,window.location);},back(){if(index){index--;window.location=new URL(entries[index].url);windowEvents.get('popstate')?.();}},forward(){if(index+1<entries.length){index++;window.location=new URL(entries[index].url);windowEvents.get('popstate')?.();}}};
 const context={window,document:{title:'محصولات | هویا',querySelector:element,querySelectorAll:()=>[],createElement:()=>({}),addEventListener:(name,handler)=>events.set(name,handler),removeEventListener:(name,handler)=>{if(events.get(name)===handler)events.delete(name);},execCommand:command=>{if(!nativeCopy||command!=='copy')return false;let prevented=false;events.get('copy')?.({clipboardData:{setData:(mime,value)=>{assert.equal(mime,'text/plain');copied.push(value);}},preventDefault(){prevented=true;}});return prevented;}},navigator:{clipboard:{writeText:async value=>{if(!clipboard)throw Error('Unavailable');if(clipboard!=='silent')copied.push(value);}}},localStorage:{getItem:()=>null,setItem(){}},TextEncoder,Intl,URL,URLSearchParams,setTimeout:()=>0,clearTimeout(){}};
 for(const name of ['catalog.js','cart.js','product-content.js'])vm.runInNewContext(await readFile(new URL('../docs/'+name,import.meta.url),'utf8'),context);
 let resolveRefresh;context.window.Hooya.loadCatalog=()=>new Promise(resolve=>resolveRefresh=resolve);
 const pending=vm.runInNewContext(await readFile(new URL('../docs/storefront.js',import.meta.url),'utf8'),context);
 const click=(selector,node,extra={})=>{let prevented=false;events.get('click')({button:0,preventDefault(){prevented=true;},target:{closest:key=>key===selector?node:null},...extra});return prevented;};
 return {element,window,context,copied,click,refresh:async value=>{resolveRefresh(value||seed);await pending;}};
}
test('product cards are real links and normal selection updates the address; closing, Back and Forward remain consistent',async()=>{
 const app=await setup();assert.match(app.element('#product-grid').innerHTML,/<a class="product-view" data-product="horse-tishter" href="products.html\?product=horse-tishter"/);
 assert.equal(app.click('[data-product]',{dataset:{product:'horse-tishter'}}),true);assert.equal(app.window.location.search,'?product=horse-tishter');assert.equal(app.element('#product-dialog').open,true);assert.match(app.context.document.title,/تیشتر/);
 app.element('#product-dialog').close();assert.equal(app.window.location.search,'');assert.equal(app.element('#product-dialog').open,false);
 app.window.history.forward();assert.equal(app.element('#product-dialog').open,true);app.window.history.back();assert.equal(app.element('#product-dialog').open,false);await app.refresh();
});
test('a directly shared link opens the requested product and closing it does not navigate away from the site',async()=>{
 const app=await setup({search:'?product=horse-tishter'});assert.equal(app.element('#product-dialog').open,true);assert.match(app.element('#product-dialog').innerHTML,/وست اسب تیشتر/);
 app.element('#product-dialog').close();assert.equal(app.window.location.pathname,'/products.html');assert.equal(app.window.location.search,'');await app.refresh();assert.equal(app.element('#product-dialog').open,false);
});
test('a newly published product absent from the embedded snapshot opens after the live catalog arrives',async()=>{
 const app=await setup({search:'?product=new-hooya-piece'});assert.equal(app.element('#product-dialog').open,false);
 const catalog=structuredClone(seed);catalog.products.push({...catalog.products.find(p=>p.status==='published'),id:'new-hooya-piece',sku:'HYA-900',name:'لباس تازه هویا'});await app.refresh(catalog);
 assert.equal(app.element('#product-dialog').open,true);assert.match(app.element('#product-dialog').innerHTML,/لباس تازه هویا/);
});
test('copied product links are absolute, specific and independent of the listing filters or home page',async()=>{
 const app=await setup({home:true,origin:'http://127.0.0.1:4173'});app.click('[data-product]',{dataset:{product:'horse-tishter'}});app.click('#copy-product-link',{});await new Promise(setImmediate);
 assert.equal(app.copied[0],'https://hooyamode.ir/products.html?product=horse-tishter');assert.match(app.element('#product-share-status').textContent,/متن کامل/);await app.refresh();
});
test('modified product clicks retain native open-in-new-tab behavior and unavailable products show a clear message',async()=>{
 const app=await setup({search:'?product=missing-product'});assert.equal(app.click('[data-product]',{dataset:{product:'horse-tishter'}},{ctrlKey:true}),false);assert.equal(app.element('#product-dialog').open,false);await app.refresh();assert.match(app.element('#filter-status').textContent,/در دسترس نیست/);
});
test('clipboard failures expose a selectable link inside the product details',async()=>{
 const app=await setup({clipboard:false,search:'?product=horse-tishter'});app.click('#copy-product-link',{});await new Promise(setImmediate);assert.equal(app.element('#product-link-fallback').hidden,false);assert.equal(app.element('#product-link-fallback').selected,true);assert.match(app.element('#product-share-status').textContent,/Ctrl\+C/);await app.refresh();
});


test('copy selects and transfers the full product URL as plain text even when the modern clipboard silently ignores writes',async()=>{
 const app=await setup({search:'?product=horse-tishter',clipboard:'silent',nativeCopy:true});
 app.click('#copy-product-link',{});await new Promise(setImmediate);
 const expected='https://hooyamode.ir/products.html?product=horse-tishter';
 assert.deepEqual(app.copied,[expected]);assert.equal(app.element('#product-link-fallback').value,expected);assert.deepEqual(app.element('#product-link-fallback').selectionRange,[0,expected.length]);assert.equal(app.element('#product-link-fallback').hidden,false);assert.match(app.element('#product-share-status').textContent,/لینک کامل محصول کپی شد/);
 await app.refresh();
});
