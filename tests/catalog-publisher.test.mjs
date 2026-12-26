import {test} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createAdminServer,passwordRecord} from '../server/admin-server.mjs';
import {createCatalogPublisher,createFileCatalogStore} from '../server/catalog-publisher.mjs';
import {createProductImages,IMAGE_BYTES} from '../server/product-images.mjs';
import H from '../docs/catalog.js';

const seed=JSON.parse(await fs.readFile(new URL('../docs/products.json',import.meta.url),'utf8'));
const clone=x=>JSON.parse(JSON.stringify(x));
const password='test-only-manager-password-2026';
const credentials=await passwordRecord('TestManager',password);
async function setup(t,{failWrite=false}={}){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'hooya-catalog-test-'));
 t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 const store=createFileCatalogStore(directory);let live=clone(seed);
 const publisher=createCatalogPublisher({store:failWrite?{read:()=>store.read(),write:async()=>{throw Error('disk unavailable');}}:store,readLive:async()=>clone(live)});
 const productImages=createProductImages({directory:path.join(directory,'images')});
 const server=createAdminServer({credentials,loginTemplate:'<input name="csrf" value="__CSRF__">',readAdminFile:async()=>'<input id="admin-csrf" value="__LOGOUT_CSRF__">',catalogPublisher:publisher,productImages});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 t.after(()=>{server.closeAllConnections();server.close();});
 const origin='http://127.0.0.1:'+server.address().port;
 function device(){
  const jar=new Map();let csrf='';
  async function request(route,options={}){
   const response=await fetch(origin+route,{redirect:'manual',...options,headers:{Cookie:[...jar].map(([k,v])=>k+'='+v).join('; '),...options.headers}});
   const cookies=response.headers.getSetCookie?.()||(response.headers.get('set-cookie')||'').split(/, (?=__Host-)/).filter(Boolean);
   for(const entry of cookies){const [key,value]=entry.split(';')[0].split('=');if(/Max-Age=0(?:;|$)/.test(entry))jar.delete(key);else jar.set(key,value);}
   return response;
  }
  async function login(){
   const html=await(await request('/admin/login')).text(),challenge=html.match(/name="csrf" value="([^"]+)"/)[1];
   assert.equal((await request('/admin/login',{method:'POST',headers:{Origin:'https://hooyamode.ir','Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username:'TestManager',password,csrf:challenge})})).status,303);
   csrf=(await(await request('/admin/')).text()).match(/value="([^"]+)"/)[1];
  }
  const post=(catalog,baseVersion=seed.version,headers={})=>request('/admin/api/catalog',{method:'POST',headers:{Origin:'https://hooyamode.ir','Content-Type':'application/json','X-CSRF-Token':csrf,...headers},body:JSON.stringify({catalog,baseVersion})});
  const upload=(image,headers={})=>request('/admin/api/product-images',{method:'POST',headers:{Origin:'https://hooyamode.ir','Content-Type':'application/json','X-CSRF-Token':csrf,...headers},body:JSON.stringify({image})});
  const uploadPart=(upload,offset,total,body,headers={})=>request('/admin/api/product-images?'+new URLSearchParams({upload,offset,total}),{
   method:'POST',headers:{Origin:'https://hooyamode.ir','Content-Type':'image/jpeg','X-CSRF-Token':csrf,...headers},body
  });
  const patch=(changes,baseVersion=seed.version,headers={})=>request('/admin/api/catalog',{method:'POST',headers:{Origin:'https://hooyamode.ir','Content-Type':'application/json','X-CSRF-Token':csrf,...headers},body:JSON.stringify({changes,baseVersion})});
  return {request,login,post,upload,uploadPart,patch};
 }
 return {store,device,directory,setLive:catalog=>{live=clone(catalog);}};
}

test('publication requires an authenticated manager and the existing session CSRF proof',async t=>{
 const app=await setup(t),device=app.device();
 assert.equal((await device.request('/admin/api/catalog')).status,401);assert.equal((await device.post(seed)).status,401);
 await device.login();
 assert.equal((await device.post(seed,seed.version,{'X-CSRF-Token':''})).status,403);
 assert.equal((await device.post(seed,seed.version,{Origin:'https://foreign.example'})).status,403);
 const response=await device.post(seed,seed.version,{Origin:'null'});assert.equal(response.status,200);
 const body=await response.json();assert.equal(body.status,'live');assert.deepEqual(body.catalog,seed);assert.ok(!JSON.stringify(body).includes(password));
});
test('two independently signed-in computers share durable product updates, without GitHub access',async t=>{
 const app=await setup(t),first=app.device(),second=app.device();await first.login();await second.login();
 const changed=clone(seed);changed.products[0].price=12300000;
 const response=await first.post(changed);assert.equal(response.status,202);const accepted=await response.json();assert.equal(accepted.status,'pending');assert.notEqual(accepted.catalog.version,seed.version);
 const read=await(await second.request('/admin/api/catalog')).json();assert.deepEqual(read.catalog,accepted.catalog);assert.equal(read.liveCatalog.version,seed.version);
 const reopened=createFileCatalogStore(app.directory);assert.deepEqual(await reopened.read(),accepted.catalog);
 app.setLive(accepted.catalog);assert.equal((await(await second.request('/admin/api/catalog')).json()).status,'live');
});
test('stale edits and simultaneous submissions cannot overwrite another computer; retries are idempotent',async t=>{
 const app=await setup(t),first=app.device(),second=app.device();await first.login();await second.login();
 const one=clone(seed);one.products[0].price=12300000;const accepted=await(await first.post(one)).json();
 const retry=await(await first.post(one)).json();assert.equal(retry.catalog.version,accepted.catalog.version);
 const stale=clone(seed);stale.products[0].price=99900000;assert.equal((await second.post(stale)).status,409);assert.equal((await app.store.read()).products[0].price,12300000);
 const a=clone(accepted.catalog),b=clone(a);a.products[0].price=12400000;b.products[0].price=12500000;
 const responses=await Promise.all([first.post(a,a.version),second.post(b,b.version)]);assert.deepEqual(responses.map(r=>r.status).sort(),[202,409]);
 assert.ok((await fs.readdir(path.join(app.directory,'history'))).length>=1);
});

test('authenticated polling returns no body while unchanged and detects both edits and deployment completion',async t=>{
 const app=await setup(t),device=app.device();await device.login();
 const initial=await device.request('/admin/api/catalog'),etag=initial.headers.get('etag');assert.ok(etag);
 const unchanged=await device.request('/admin/api/catalog',{headers:{'If-None-Match':etag}});assert.equal(unchanged.status,304);assert.equal(await unchanged.text(),'');
 const changed=clone(seed);changed.products[0].price=12300000;const accepted=await(await device.post(changed)).json();
 const pending=await device.request('/admin/api/catalog',{headers:{'If-None-Match':etag}});assert.equal(pending.status,200);const pendingTag=pending.headers.get('etag');assert.notEqual(pendingTag,etag);
 app.setLive(accepted.catalog);
 const deployed=await device.request('/admin/api/catalog',{headers:{'If-None-Match':pendingTag}});assert.equal(deployed.status,200);assert.equal((await deployed.json()).status,'live');assert.notEqual(deployed.headers.get('etag'),pendingTag);
 const guest=app.device();assert.equal((await guest.request('/admin/api/catalog',{headers:{'If-None-Match':etag}})).status,401);
});
test('invalid catalogs, duplicate codes, and oversized bodies never enter the publication queue',async t=>{
 const app=await setup(t),device=app.device();await device.login();
 for(const mutate of [p=>p.stock=-1,p=>p.image='javascript:alert(1)',p=>p.sku=seed.products[1].sku]){const bad=clone(seed);mutate(bad.products[0]);assert.equal((await device.post(bad)).status,422);}
 const oversized=clone(seed);oversized.filler='x'.repeat(H.catalogByteLimit+65536);assert.equal((await device.post(oversized)).status,413);assert.equal(await app.store.read(),null);
});

test('legacy catalogs above 900 kB publish while uploaded photographs remain small file references',async t=>{
 const app=await setup(t),device=app.device();await device.login();
 const changed=clone(seed);changed.filler='x'.repeat(1000000);changed.products[0].price=12300000;
 const response=await device.post(changed);assert.equal(response.status,202);assert.equal((await response.json()).catalog.products[0].price,12300000);
});

test('product image upload requires a manager and CSRF; file references survive publication and another device',async t=>{
 const app=await setup(t),first=app.device(),second=app.device(),guest=app.device();
 const bytes=await fs.readFile(new URL('fixtures/payment-receipt.png',import.meta.url)),image='data:image/png;base64,'+bytes.toString('base64');
 assert.equal((await guest.upload(image)).status,401);await first.login();await second.login();
 assert.equal((await first.upload(image,{'X-CSRF-Token':''})).status,403);assert.equal((await first.upload(image,{Origin:'https://foreign.example'})).status,403);
 const response=await first.upload(image);assert.equal(response.status,201);const {image:reference}=await response.json();assert.match(reference,/^assets\/products\/uploads\/[a-f0-9]{64}\.png$/);
 assert.equal((await(await first.upload(image)).json()).image,reference);assert.equal((await fs.readdir(path.join(app.directory,'images'))).length,1);
 const photo=await guest.request('/'+reference);assert.equal(photo.status,200);assert.equal(photo.headers.get('content-type'),'image/png');assert.deepEqual(Buffer.from(await photo.arrayBuffer()),bytes);
 const head=await guest.request('/'+reference,{method:'HEAD'});assert.equal(head.status,200);assert.equal(await head.text(),'');
 const cached=await guest.request('/'+reference,{headers:{'If-None-Match':head.headers.get('etag')}});assert.equal(cached.status,304);
 const changed=clone(seed);changed.products[0].image=reference;changed.products[0].images=[reference];delete changed.products[0].thumbnail;
 assert.equal((await first.post(changed)).status,202);assert.equal((await(await second.request('/admin/api/catalog')).json()).catalog.products[0].image,reference);
 assert.deepEqual(await fs.readFile(path.join(app.directory,'images',path.basename(reference))),bytes);
 assert.equal((await guest.request('/assets/products/uploads/not-an-image.webp')).status,404);
});

test('two large photos resume independently and repeated parts never duplicate a gallery file',async t=>{
 const app=await setup(t),device=app.device(),guest=app.device();await device.login();
 async function sendPhoto(file){
  const bytes=await fs.readFile(new URL('../docs/assets/'+file,import.meta.url)),id=randomUUID();
  let reference;
  for(let offset=0;offset<bytes.length;offset+=65536){
   const part=bytes.subarray(offset,offset+65536),next=offset+part.length,final=next===bytes.length;
   const send=()=>device.uploadPart(id,offset,bytes.length,part);
   const response=await send();assert.equal(response.status,final?201:202);
   const result=await response.json();
   if(final){reference=result.image;assert.match(reference,/^assets\/products\/uploads\/[a-f0-9]{64}\.jpg$/);}
   else{assert.equal(result.nextOffset,next);assert.equal(result.image,undefined);}
   // The server accepted the bytes, but the phone never received the acknowledgement.
   if(offset===65536||final){
    const replay=await send();assert.equal(replay.status,response.status);
    const repeated=await replay.json();
    if(final)assert.equal(repeated.image,reference);else assert.equal(repeated.nextOffset,next);
   }
  }
  const photo=await guest.request('/'+reference);assert.equal(photo.status,200);
  assert.equal(photo.headers.get('content-type'),'image/jpeg');assert.deepEqual(Buffer.from(await photo.arrayBuffer()),bytes);
  return reference;
 }
 const images=await Promise.all(['hero.jpg','craft.jpg'].map(sendPhoto));
 assert.notEqual(images[0],images[1]);
 assert.deepEqual((await fs.readdir(path.join(app.directory,'images'))).sort(),images.map(image=>path.basename(image)).sort());
 assert.equal(await app.store.read(),null);
});

test('only the originating manager session can resume a partial photo, even after rejected writes',async t=>{
 const app=await setup(t),first=app.device(),other=app.device(),id=randomUUID();
 const bytes=await fs.readFile(new URL('fixtures/payment-receipt.png',import.meta.url)),headers={'Content-Type':'image/png'};
 const part=(device,offset,body,extra={})=>device.uploadPart(id,offset,bytes.length,body,{...headers,...extra});
 const head=bytes.subarray(0,2048),tail=bytes.subarray(head.length);
 assert.equal((await part(first,0,head)).status,401);await first.login();await other.login();
 assert.equal((await part(first,0,head,{'X-CSRF-Token':''})).status,403);
 assert.equal((await part(first,0,head,{Origin:'https://foreign.example'})).status,403);
 assert.equal((await part(first,0,head)).status,202);
 const crossSession=await part(other,head.length,tail);
 assert.equal(crossSession.status,409);assert.equal((await crossSession.json()).nextOffset,0);
 assert.equal((await part(first,0,Buffer.alloc(head.length))).status,409);
 assert.equal((await part(first,head.length+1,tail.subarray(1))).status,409);
 const files=await fs.readdir(path.join(app.directory,'images')).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
 assert.deepEqual(files,[]);
 const complete=await part(first,head.length,tail);assert.equal(complete.status,201);
 const {image}=await complete.json();
 assert.deepEqual(Buffer.from(await(await other.request('/'+image)).arrayBuffer()),bytes);
});

test('resumable uploads reject malformed ranges, oversized parts and incorrectly labelled photo data',async t=>{
 const app=await setup(t),device=app.device();await device.login();
 const bytes=await fs.readFile(new URL('fixtures/payment-receipt.png',import.meta.url));
 for(const [id,offset,total,body,status] of [
  ['bad-id',0,bytes.length,bytes,422],
  [randomUUID(),-1,bytes.length,bytes,422],
  [randomUUID(),0,'10.5',bytes,422],
  [randomUUID(),0,IMAGE_BYTES+1,bytes,413],
  [randomUUID(),0,IMAGE_BYTES,Buffer.alloc(65537),413],
  [randomUUID(),0,bytes.length,bytes,422],
  [randomUUID(),0,20,Buffer.alloc(20),422]
 ]){
  const response=await device.uploadPart(id,offset,total,body);
  assert.equal(response.status,status);assert.ok((await response.json()).error);
 }
 assert.deepEqual(await fs.readdir(app.directory),[]);
});

test('invalid and oversized image uploads fail clearly without replacing saved images',async t=>{
 const app=await setup(t),device=app.device();await device.login();
 for(const image of ['data:image/svg+xml;base64,PHN2Zy8+', 'data:image/png;base64,ZmFrZQ==','data:image/jpeg;base64,'+Buffer.from('not jpeg data').toString('base64')]){
  const response=await device.upload(image);assert.equal(response.status,422);assert.ok((await response.json()).error);
 }
 const oversized='data:image/png;base64,'+Buffer.alloc(IMAGE_BYTES+1).toString('base64');assert.equal((await device.upload(oversized)).status,413);
 assert.deepEqual(await fs.readdir(app.directory),[]);
});
test('a storage failure never acknowledges publication or destroys the current catalog',async t=>{
 const app=await setup(t,{failWrite:true}),device=app.device();await device.login();const changed=clone(seed);changed.products[0].price=10000000;
 const response=await device.post(changed);assert.equal(response.status,503);assert.match((await response.json()).error,/انجام نشد/);assert.equal(await app.store.read(),null);
});

test('a price edit sends only changed fields, receives a small acknowledgement and preserves all photographs',async t=>{
 const app=await setup(t),device=app.device();await device.login();const id=seed.products.at(-1).id;
 const changes=[{id,set:{price:19900000,updatedAt:'2026-12-24T19:00:00.000Z'}}];
 const response=await device.patch(changes);assert.equal(response.status,202);const text=await response.text();assert.ok(text.length<300);const accepted=JSON.parse(text);assert.ok(!accepted.catalog);assert.equal(accepted.status,'pending');
 const saved=await app.store.read(),p=saved.products.find(p=>p.id===id);assert.equal(p.price,19900000);assert.deepEqual(p.images,seed.products.at(-1).images);assert.equal(saved.version,accepted.version);
 const poll=await device.request('/admin/api/catalog?baseVersion='+encodeURIComponent(saved.version)),pollText=await poll.text();assert.ok(pollText.length<300);assert.equal(JSON.parse(pollText).unchanged,true);assert.equal(JSON.parse(pollText).status,'pending');
 app.setLive(saved);const deployed=await(await device.request('/admin/api/catalog?baseVersion='+encodeURIComponent(saved.version))).json();assert.equal(deployed.status,'live');assert.equal(deployed.liveVersion,saved.version);
});

test('partial publication remains authenticated, atomic and revision guarded, and a lost acknowledgement can be retried',async t=>{
 const app=await setup(t),device=app.device(),other=app.device();const id=seed.products[0].id,changes=[{id,set:{price:12300000}}];
 assert.equal((await device.patch(changes)).status,401);await device.login();await other.login();assert.equal((await device.patch(changes,seed.version,{'X-CSRF-Token':''})).status,403);
 const accepted=await(await device.patch(changes)).json();
 const retry=await(await other.patch(changes)).json();assert.equal(retry.catalog.version,accepted.version);assert.equal(retry.catalog.products[0].price,12300000);
 assert.equal((await other.patch([{id,set:{price:99000000}}])).status,409);assert.equal((await app.store.read()).products[0].price,12300000);
 const version=(await app.store.read()).version;
 for(const changes of [[{id,set:{stock:-1}}],[{id,set:{id:'forged'}}],[{id,set:{price:1}},{id,set:{price:2}}],[{id,set:{sku:seed.products[1].sku}}]])assert.equal((await device.patch(changes,version)).status,422);
 assert.equal((await app.store.read()).products[0].price,12300000);
});

test('partial product creation, deletion and removal of optional fields retain other devices data',async t=>{
 const app=await setup(t),device=app.device();await device.login();
 const product={...clone(seed.products[0]),id:'partial-new',sku:'HYA-099'};
 const added=await(await device.patch([{id:product.id,product}])).json();assert.equal((await app.store.read()).products.length,seed.products.length+1);
 const changed=await(await device.patch([{id:product.id,unset:['thumbnail'],set:{price:12000000}}],added.version)).json();
 assert.equal(Object.hasOwn((await app.store.read()).products.find(p=>p.id===product.id),'thumbnail'),false);
 const removed=await device.patch([{id:product.id,remove:true}],changed.version);assert.equal(removed.status,202);assert.deepEqual((await app.store.read()).products,seed.products);
});

test('all three supported photograph formats persist and are served with the matching image type',async t=>{
 const app=await setup(t),device=app.device();await device.login();
 for(const [source,mime,extension] of [
  [new URL('../docs/assets/hero.jpg',import.meta.url),'image/jpeg','jpg'],
  [new URL('fixtures/payment-receipt.png',import.meta.url),'image/png','png'],
  [new URL('../docs/'+seed.products[0].images[0],import.meta.url),'image/webp','webp']
 ]){
  const bytes=await fs.readFile(source);assert.ok(bytes.length<=IMAGE_BYTES);const uploaded=await device.upload('data:'+mime+';base64,'+bytes.toString('base64'));assert.equal(uploaded.status,201);const {image}=await uploaded.json();assert.ok(image.endsWith('.'+extension));
  const read=await device.request('/'+image);assert.equal(read.headers.get('content-type'),mime);assert.deepEqual(Buffer.from(await read.arrayBuffer()),bytes);
 }
});
