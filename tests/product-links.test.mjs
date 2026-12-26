import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
const seed=JSON.parse(await readFile(new URL('../docs/products.json',import.meta.url),'utf8'));
async function setup({id='horse-tishter',clipboard=true,nativeCopy=false,legacy=false,home=false}={}){
 const nodes=new Map(),events=new Map(),copied=[],fields=[],stored=new Map();
 const make=()=>({dataset:{},value:'',textContent:'',innerHTML:'',hidden:true,style:{},attributes:{},classList:{add(){},remove(){},toggle(){}},setAttribute(key,value){this.attributes[key]=value;},focus(){},select(){},setSelectionRange(){},remove(){this.removed=true;},addEventListener(){},showModal(){throw Error('Product pages must never open a modal');}});
 const element=key=>{if(!nodes.has(key))nodes.set(key,make());return nodes.get(key);};
 element('#catalog-snapshot').textContent=JSON.stringify(seed);element('#main').dataset.catalog='full';
 const window={location:{search:'?product='+encodeURIComponent(id),replace(url){this.redirect=url;}},addEventListener(){}};
 const document={querySelector:element,querySelectorAll:()=>[],body:{append(field){fields.push(field);}},createElement:make,addEventListener:(key,fn)=>events.set(key,fn),removeEventListener:(key,fn)=>{if(events.get(key)===fn)events.delete(key);},execCommand(command){if(!nativeCopy||command!=='copy')return false;let prevented=false;events.get('copy')?.({clipboardData:{setData:(mime,text)=>{assert.equal(mime,'text/plain');copied.push(text);}},preventDefault(){prevented=true;}});return prevented;}};
 const context={window,document,navigator:{clipboard:{writeText:async text=>{if(!clipboard)throw Error('denied');copied.push(text);}}},localStorage:{getItem:key=>stored.get(key)||null,setItem:(key,value)=>stored.set(key,value)},TextEncoder,Intl,URL,URLSearchParams,setTimeout:()=>0,clearTimeout(){}};
 for(const name of ['catalog.js','cart.js','product-content.js'])vm.runInNewContext(await readFile(new URL('../docs/'+name,import.meta.url),'utf8'),context);
 let resolveRefresh,rejectRefresh;window.Hooya.loadCatalog=()=>new Promise((resolve,reject)=>{resolveRefresh=resolve;rejectRefresh=reject;});
 const pending=vm.runInNewContext(await readFile(new URL('../docs/'+(legacy?'storefront.js':'product-page.js'),import.meta.url),'utf8'),context);
 const click=(selector,dataset={})=>events.get('click')({target:{closest:key=>key===selector?{dataset}:null}});
 return {element,nodes,context,window,fields,stored,copied,click,refresh:async catalog=>{resolveRefresh(catalog||seed);await pending;},fail:async()=>{rejectRefresh(Error('offline'));await pending;}};
}
test('direct product page renders immediately with a real title, gallery and purchase controls',async()=>{
 const app=await setup();assert.equal(app.element('#product-page-detail').hidden,false);assert.match(app.element('#product-page-detail').innerHTML,/<h1 id="product-title">وست اسب تیشتر<\/h1>/);assert.match(app.context.document.title,/تیشتر/);assert.match(app.element('#product-page-detail').innerHTML,/id="add-bag"/);assert.equal(app.element('#product-canonical').attributes.href,'https://hooyamode.ir/product.html?product=horse-tishter');assert.ok(!app.nodes.has('#product-dialog'));await app.refresh();
});
test('gallery changes images and additions retain the chosen size and preparation mode',async()=>{
 const app=await setup(),catalog=structuredClone(seed),p=catalog.products.find(p=>p.id==='horse-tishter');p.sizes=['M','L'];p.sizeStock={M:2,L:1};p.madeToOrder=true;p.productionDays=12;await app.refresh(catalog);
 app.click('[data-gallery-step]',{galleryStep:'1'});assert.match(app.element('#product-main-image').innerHTML,new RegExp(p.images[1].replace(/[.*+?^${}()|[\]\\]/g,'\\$&')));
 app.click('[data-size]',{size:'L'});app.click('[data-mode]',{mode:'order'});app.click('#add-bag');assert.deepEqual(JSON.parse(app.stored.get('hooya-demo-bag')),[{id:p.id,size:'L',mode:'order',qty:1}]);assert.equal(app.element('#product-add-result').hidden,false);assert.match(app.element('#product-add-message').textContent,/اضافه شد/);assert.match(app.element('#product-availability').textContent,/۱۲/);
});
test('a sold out size cannot be added and stock limits are respected',async()=>{
 const app=await setup(),catalog=structuredClone(seed),p=catalog.products.find(p=>p.id==='horse-tishter');p.sizeStock={Free:1};p.madeToOrder=false;await app.refresh(catalog);app.click('#add-bag');app.click('#add-bag');assert.equal(JSON.parse(app.stored.get('hooya-demo-bag'))[0].qty,1);assert.match(app.element('#product-add-message').textContent,/حداکثر/);
 const soldout=await setup();p.sizeStock.Free=0;await soldout.refresh(catalog);assert.equal(soldout.element('#add-bag').disabled,true);soldout.click('#add-bag');assert.equal(soldout.stored.has('hooya-demo-bag'),false);
});
test('a live product missing from the embedded snapshot opens without redirecting home',async()=>{
 const app=await setup({id:'new-piece'}),catalog=structuredClone(seed);catalog.products.push({...catalog.products.find(p=>p.status==='published'),id:'new-piece',sku:'HYA-900',name:'لباس تازه'});await app.refresh(catalog);assert.match(app.element('#product-page-detail').innerHTML,/لباس تازه/);assert.equal(app.window.location.redirect,undefined);
});
test('missing and private products show a clear unavailable page; network failures offer retry',async()=>{
 const app=await setup({id:'private-piece'}),catalog=structuredClone(seed);catalog.products.push({...catalog.products[0],id:'private-piece',status:'draft'});await app.refresh(catalog);assert.equal(app.element('#product-unavailable').hidden,false);assert.equal(app.element('#product-page-detail').hidden,true);
 const offline=await setup({id:'unknown-piece'});await offline.fail();assert.equal(offline.element('#retry-product').hidden,false);
});
test('copy transfers the exact public page URL and removes its temporary offscreen field',async()=>{
 const app=await setup({nativeCopy:true});app.click('#copy-product-link');await new Promise(setImmediate);assert.deepEqual(app.copied,['https://hooyamode.ir/product.html?product=horse-tishter']);assert.equal(app.fields.length,1);assert.equal(app.fields[0].removed,true);assert.match(app.fields[0].style.cssText,/-10000px/);assert.ok(!app.nodes.has('#product-link-fallback'));await app.refresh();
});
test('clipboard failure never inserts a visible URL input',async()=>{
 const app=await setup({clipboard:false});app.click('#copy-product-link');await new Promise(setImmediate);assert.equal(app.fields[0].removed,true);assert.match(app.element('#product-share-status').textContent,/نوار مرورگر/);assert.ok(!app.nodes.has('#product-link-fallback'));await app.refresh();
});
test('legacy product links on listings and home redirect to the standalone page',async()=>{
 for(const home of [true,false]){const app=await setup({legacy:true,home});assert.equal(app.window.location.redirect,'product.html?product=horse-tishter');assert.ok(!app.nodes.has('#product-dialog'));}
});
