import {test} from 'node:test';
import assert from 'node:assert/strict';
import {cp,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import vm from 'node:vm';

test('rebuilding pages is repeatable and emits exactly one working bundle and public snapshot',async()=>{
 const temporary=await mkdtemp(path.join(tmpdir(),'hooya-build-'));
 try{
  await cp(new URL('../docs/',import.meta.url),path.join(temporary,'docs'),{recursive:true});
  await cp(new URL('../server/admin-ui/',import.meta.url),path.join(temporary,'server','admin-ui'),{recursive:true});
  await cp(new URL('../build-storefront.mjs',import.meta.url),path.join(temporary,'build-storefront.mjs'));
  const build=()=>execFileSync(process.execPath,['build-storefront.mjs'],{cwd:temporary});
  build();
  const publicAdmin=await readFile(path.join(temporary,'docs','admin','index.html'),'utf8');
  assert.ok(publicAdmin.includes('https://hooyamode.ir/admin/'));
  assert.ok(!publicAdmin.includes('product-form'));
  const pages=['index.html','products.html','product.html','cart.html','checkout.html','about.html','contact.html'];
  const previous=await Promise.all(pages.map(name=>readFile(path.join(temporary,'docs',name),'utf8')));
  const privateBefore=await readFile(path.join(temporary,'server','admin-ui','index.html'),'utf8');
  build();
  const privateAfter=await readFile(path.join(temporary,'server','admin-ui','index.html'),'utf8');
  assert.equal(privateAfter,privateBefore);
  assert.equal([...privateAfter.matchAll(/<script data-hooya-admin-bundle=/g)].length,1);
  assert.ok(!/<script[^>]*src=/.test(privateAfter));
  for(const [,attributes,content] of privateAfter.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g))if(!attributes.includes('application/json'))new vm.Script(content);
  for(const [index,name] of pages.entries()){
   const html=await readFile(path.join(temporary,'docs',name),'utf8');
   assert.equal(html,previous[index],name+' must not grow on repeated builds');
   const scripts=[...html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/g)];
   assert.equal(scripts.filter(([,attributes])=>attributes.includes('data-hooya-bundle=')).length,1,name);
   assert.equal(scripts.filter(([,attributes])=>attributes.includes('src=')).length,0,name);
   for(const [,attributes,content] of scripts){
    if(attributes.includes('application/json')){const data=JSON.parse(content);assert.ok(data.products.every(p=>p.status==='published'));}
    else new vm.Script(content,{filename:name});
   }
   if(!['about.html','contact.html'].includes(name))assert.equal(scripts.filter(([,attributes])=>attributes.includes('id="catalog-snapshot"')).length,1,name);
   if(['index.html','products.html','product.html'].includes(name)){assert.ok(!html.includes('id="product-dialog"'));assert.ok(!html.includes('id="product-link-fallback"'));}
   if(name==='product.html'){assert.ok(html.includes('id="product-page-detail"'));assert.ok(html.includes('<h1 id="product-title"'));assert.ok(html.includes('data-hooya-bundle="product-page-bundle.js"'));}
   if(['index.html','products.html'].includes(name)){
    const catalog=JSON.parse(scripts.find(([,attributes])=>attributes.includes('id="catalog-snapshot"'))[2]);
    const context={window:{},TextEncoder,Intl,URL};
    vm.runInNewContext(await readFile(path.join(temporary,'docs','catalog.js'),'utf8'),context);
    const H=context.window.Hooya,expected=Array.from(name==='index.html'?H.latest(catalog.products,4):H.newest(catalog.products),p=>p.id);
    const grid=html.slice(html.indexOf('<div class="product-grid" id="product-grid">'),html.indexOf('<p class="empty-state"'));
    const ids=[...grid.matchAll(/class="product-view" href="product.html\?product=([^"]+)"/g)].map(match=>decodeURIComponent(match[1]));
    assert.deepEqual(ids,expected,name+' initial HTML must match the interactive list');
    if(name==='index.html')assert.equal(ids.length,4);
   }
  }
 }finally{await rm(temporary,{recursive:true,force:true});}
});
