import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import vm from 'node:vm';
import {createHash,randomUUID} from 'node:crypto';
import {applyCatalogChanges} from '../server/catalog-publisher.mjs';
const photoBytes=Buffer.from([137,80,78,71,13,10,26,10,0,0,0,13]);
const source=await readFile(new URL('../docs/catalog.js',import.meta.url),'utf8');
const adminSource=await readFile(new URL('../server/admin-ui/admin.js',import.meta.url),'utf8');
const seed=JSON.parse(await readFile(new URL('../docs/products.json',import.meta.url),'utf8'));
const clone=x=>JSON.parse(JSON.stringify(x));
function contract(scriptUrl){const context={window:{},TextEncoder,Intl,URL};if(scriptUrl)context.document={currentScript:{src:scriptUrl}};vm.runInNewContext(source,context);return context.window.Hooya;}
test('published catalog validates prices and availability',()=>{const H=contract();assert.equal(H.validate(seed),seed);});
test('same-origin catalog failure falls back to the catalog service and validates each response',async()=>{
 const urls=[],context={window:{},TextEncoder,Intl,URL,AbortSignal,fetch:async url=>{urls.push(url);return urls.length===1?{ok:true,json:async()=>({schema:99})}:{ok:true,json:async()=>clone(seed)};}};
 vm.runInNewContext(source,context);const catalog=await context.window.Hooya.loadCatalog();assert.equal(catalog.schema,1);assert.equal(catalog.products.length,seed.products.length);assert.deepEqual(urls,['products.json','https://api.hooyamode.ir/v1/catalog']);
});
test('latest products keep their launch order when old product metadata is edited',()=>{
  const H=contract(),products=clone(seed.products);
  const before=Array.from(H.latest(products,3),p=>p.id);
  products[0].updatedAt='2099-01-01T00:00:00Z';
  const latest=H.latest(products,3);
  assert.equal(latest.length,3);assert.deepEqual(Array.from(latest,p=>p.id),before);
  assert.ok(!latest.some(p=>p.id===products[0].id));
  const invalid=clone(seed);invalid.products[0].createdAt='invalid';assert.throws(()=>H.validate(invalid));
});
test('all product lists use creation dates, newest first, without changing the catalog',()=>{
 const H=contract(),products=[
  {id:'old',sku:'HYA-001',createdAt:'2026-11-01T00:00:00Z',updatedAt:'2099-01-01T00:00:00Z'},
  {id:'new',sku:'HYA-004',createdAt:'2026-11-22T00:00:00Z'},
  {id:'tie-first',sku:'HYA-002',createdAt:'2026-11-19T00:00:00Z'},
  {id:'legacy',sku:'HYA-005',updatedAt:'2026-11-20T00:00:00Z'},
  {id:'tie-last',sku:'HYA-003',createdAt:'2026-11-19T00:00:00Z'}
 ];
 assert.deepEqual(Array.from(H.newest(products),p=>p.id),['new','legacy','tie-last','tie-first','old']);
 assert.deepEqual(Array.from(H.latest(products),p=>p.id),['new','legacy','tie-last','tie-first']);
 assert.deepEqual(products.map(p=>p.id),['old','new','tie-first','legacy','tie-last']);
});
test('products use the three approved collections and reject unknown collection names',()=>{
  const H=contract();assert.equal(Object.keys(H.collections).length,3);assert.ok(seed.products.every(p=>Object.hasOwn(H.collections,p.collection)));
  for(const value of ['hooya-world','constructor','unknown','',null,{},['persian-garden']]){const c=clone(seed);c.products[0].collection=value;assert.throws(()=>H.validate(c));}
  const legacy=clone(seed);delete legacy.products[0].collection;assert.equal(H.validate(legacy),legacy);
});
test('rejects unsafe images, unknown enums, duplicate IDs and fractional inventory',()=>{
  const H=contract();
  for(const mutate of [p=>p.image='javascript:alert(1)',p=>p.image='data:image/svg+xml;base64,abc',p=>p.kind='toString',p=>p.status='constructor',p=>p.stock=1.5,p=>p.sizes=[],p=>p.colors=['red;display:none']]){const c=clone(seed);mutate(c.products[0]);assert.throws(()=>H.validate(c));}
  const c=clone(seed);c.products.push(clone(c.products[0]));assert.throws(()=>H.validate(c));
});
test('escapes product content and image attributes',()=>{const H=contract();assert.equal(H.escape('<img onerror="x">'), '&lt;img onerror=&quot;x&quot;&gt;');assert.equal(H.safeImage('https://example.com/a.jpg" onerror="x'),false);});
test('gallery paths resolve below a project site, including the admin preview',()=>{
  const H=contract('https://example.github.io/hooya-mode/catalog.js');
  assert.equal(H.imageUrl('assets/products/swallow/view-1.webp'),'https://example.github.io/hooya-mode/assets/products/swallow/view-1.webp');
  for(const path of ['assets/products/../secret.webp','../assets/products/a/view-1.webp','/assets/products/a/view-1.webp','assets/products/a/view-1.svg','assets/products/a/view-1.webp?x="'])assert.equal(H.safeImage(path),false);
  const c=clone(seed);c.products[0].images[1]='javascript:alert(1)';assert.throws(()=>H.validate(c));
  c.products[0].images=Array(13).fill(c.products[0].image);assert.throws(()=>H.validate(c));
});
test('every published gallery image is packaged or embedded with the site',async()=>{
  for(const p of seed.products){assert.equal(p.images[0],p.image);for(const image of p.images){const bytes=image.startsWith('data:')?Buffer.from(image.split(',')[1],'base64'):await readFile(new URL('../docs/'+image,import.meta.url));assert.ok(bytes.length>0);}}
});

test('the private inline administrator bundle resolves product images at the storefront root',()=>{
 const context={window:{},document:{currentScript:{dataset:{assetBase:'/'},src:''},baseURI:'https://hooyamode.ir/admin/'},TextEncoder,Intl,URL};
 vm.runInNewContext(source,context);
 assert.equal(context.window.Hooya.imageUrl('assets/products/swallow/card.webp'),'https://hooyamode.ir/assets/products/swallow/card.webp');
});

// Exercise the real publishing controller against the signed-in server transport.
async function setup(remote=clone(seed),putStatus=200,editId=null,options={}){
  const elements=new Map(),store=new Map(options.saved?[['hooya-catalog-workspace-v1',JSON.stringify(options.saved)]]:[]),calls=[],handlers=new Map(),timers=[];
  let encodedImages=0,committedCatalog;
  function element(key){if(!elements.has(key))elements.set(key,{value:'',textContent:'',innerHTML:'',hidden:false,disabled:false,open:false,listeners:new Map(),childNodes:[{textContent:''}],classList:{add(){},remove(){},toggle(){}},reset(){},addEventListener(event,handler){this.listeners.set(event,handler);},setAttribute(){},showModal(){this.open=true;},close(){this.open=false;}});return elements.get(key);}
  const formValues={name:'A new garment',sku:'QA-NEW',kind:'vest',type:'Linen',story:'myth',tag:'Story',description:'A garment',price:'1200000',stock:'4','stock-M':'4',madeToOrder:'on',productionDays:'12',dispatchDays:'2',colors:'#aabbcc',status:'draft',...options.formValues};
  element('#sample-photo').value='0';element('#kind-filter').value='all';element('#collection-filter').value='all';element('#collection').value='mythical-creatures';element('#sort').value='newest';
  element('#admin-csrf').value=options.csrf||'test-session-proof';
  const context={window:{addEventListener(){}},document:{querySelector:element,querySelectorAll:()=>[],createElement(tag){assert.equal(tag,'canvas');return {getContext:()=>({fillRect(){},drawImage(){}}),toDataURL(type,quality){
    if(quality===undefined){assert.equal(this.width,1);assert.equal(this.height,1);return options.jpegOnly?'data:image/png;base64,AA==':'data:image/webp;base64,AA==';}
    assert.equal(type,options.jpegOnly?'image/jpeg':'image/webp');
    return options.encodedPhotos?.[encodedImages++]||'data:'+type+';base64,'+Buffer.from('encoded-image-'+ ++encodedImages).toString('base64');
  }};},addEventListener(event,handler){handlers.set(event,handler);}},Image:class{width=100;height=100;async decode(){if(options.decodeFailure)throw Error('The source image could not be decoded');}},AbortSignal:options.legacyTimeout?{}:AbortSignal,AbortController,TextEncoder,TextDecoder,Intl,Date,URL,Blob,crypto:{randomUUID},setTimeout:(fn,ms)=>{if(ms===750||ms===1500)queueMicrotask(fn);return 0;},setInterval:(handler,ms)=>{timers.push({handler,ms});return 0;},clearTimeout(){},btoa:x=>Buffer.from(x,'binary').toString('base64'),atob:x=>Buffer.from(x,'base64').toString('binary'),FormData:class{get(k){if(k==='collection')return element('#collection').value;if(k.startsWith('fit-')&&editId)return seed.products.find(p=>p.id===editId).details?.sizeNotes[k.slice(4)]||'';return formValues[k]??elements.get('#'+k)?.value??'';}getAll(){if(options.sizes)return options.sizes;return editId?seed.products.find(p=>p.id===editId).sizes:['M'];}},localStorage:{getItem:k=>store.get(k)??null,setItem:(k,v)=>{if(options.storageFailure)throw new DOMException('Storage quota exceeded','QuotaExceededError');store.set(k,v);}},fetch:async(url,options={})=>{
    calls.push({url,options});const route=url.split('?')[0];if(setupOptions.transport){const custom=await setupOptions.transport(route,options,url);if(custom)return custom;}if(url==='../products.json'||url.startsWith('../products.json?v='))return {ok:true,json:async()=>clone(committedCatalog||seed)};
    if(url==='/admin/api/product-images')return {ok:true,status:201,json:async()=>({image:'assets/products/uploads/'+createHash('sha256').update(options.body).digest('hex')+'.webp'})};
    if(route==='/admin/api/catalog'&&options.method!=='POST')return {ok:true,json:async()=>({catalog:clone(setupOptions.server||committedCatalog||seed),liveCatalog:clone(committedCatalog||seed),acceptsChanges:!!setupOptions.patch})};
    if(url==='/admin/api/catalog'&&options.method==='POST'){
      if(setupOptions.nonJson)return {ok:false,status:putStatus,json:async()=>{throw new SyntaxError('JSON.parse: unexpected character at line 1 column 1');}};
      if(putStatus>=400)return {ok:false,status:putStatus,json:async()=>({error:putStatus===401?'نشست مدیریت منقضی شده است. دوباره وارد شوید.':'ذخیره روی سرور انجام نشد.'})};
      const body=JSON.parse(options.body);if(body.baseVersion!==(setupOptions.server||remote).version)return {ok:false,status:409,json:async()=>({error:'محصولات در سیستم دیگری تغییر کرده‌اند.'})};
      const accepted={...(body.changes?applyCatalogChanges(setupOptions.server||remote,body.changes):body.catalog),version:new Date(Date.parse(remote.version)+1).toISOString()};if(setupOptions.confirmWebsite)committedCatalog=clone(accepted);
      return {ok:true,status:202,json:async()=>setupOptions.patch?({version:accepted.version,liveVersion:seed.version,status:'pending'}):({catalog:accepted,liveCatalog:clone(seed),status:'pending'})};
    }
    throw Error('Unexpected request '+url);
  }};
  const setupOptions=options;
  vm.createContext(context);vm.runInContext(source,context);vm.runInContext(adminSource,context);
  await new Promise(resolve=>setImmediate(resolve));
  if(editId)await handlers.get('click')({target:{closest:selector=>selector==='[data-edit]'?{dataset:{edit:editId}}:null}});
  const save=()=>element('#product-form').onsubmit({preventDefault(){}});
  if(options.submit!==false)save();
  const galleryClick=(selector,dataset)=>element('#gallery-preview').listeners.get('click')({target:{closest:s=>s===selector?{dataset}:null}});
  return {element,store,calls,formValues,save,timers,refresh:()=>element('#refresh-catalog').onclick(),edit:async id=>handlers.get('click')({target:{closest:s=>s==='[data-edit]'?{dataset:{edit:id}}:null}}),resolve:async(id,choice)=>handlers.get('click')({target:{closest:s=>s==='[data-resolve]'?{dataset:{conflict:id,resolve:choice}}:null}}),upload:async files=>{element('#image-file').files=files;await element('#image-file').onchange();},cover:index=>galleryClick('[data-gallery-cover]',{galleryCover:index}),remove:index=>galleryClick('[data-gallery-remove]',{galleryRemove:index}),publish:async()=>{await element('#publish-form').onsubmit({preventDefault(){}});}};
}

test('automatic product codes advance beyond every saved or archived code',()=>{
 const H=contract();assert.equal(H.nextSku([]),'HYA-001');assert.equal(H.nextSku(seed.products),'HYA-009');
 assert.equal(H.nextSku([{sku:'HYA-999',status:'archived'},{sku:'hya-1001'},{sku:'custom'},{sku:''}]),'HYA-1002');
});
test('saving a new product replaces a repeated or empty manual code; editing preserves its identity',async()=>{
 const s=await setup(clone(seed),200,null,{submit:false});s.formValues.sku='HYA-005';s.save();
 assert.equal(JSON.parse([...s.store.values()][0]).catalog.products[0].sku,'HYA-009');
 const original=seed.products[0],edited=await setup(clone(seed),200,original.id);
 assert.equal(JSON.parse([...edited.store.values()][0]).catalog.products.find(p=>p.id===original.id).sku,original.sku);
});
test('multiple uploaded photographs append, can become the cover and can be removed individually',async()=>{
 const original=seed.products[0],s=await setup(clone(seed),200,original.id,{submit:false});
 await s.upload([new File([photoBytes,'first'],'first.png',{type:'image/png'}),new File([photoBytes,'second'],'second.jpg',{type:'image/jpeg'})]);
 assert.equal(s.element('#form-error').textContent,'');s.cover(4);s.remove(2);s.save();
 const p=JSON.parse([...s.store.values()][0]).catalog.products.find(p=>p.id===original.id);
 assert.equal(p.images.length,4);assert.equal(p.image,p.images[0]);assert.match(p.image,/^assets\/products\/uploads\//);assert.equal(p.images[1],original.images[0]);assert.equal(p.thumbnail,undefined);
 assert.equal(s.element('#save-product').disabled,false);assert.equal(s.element('#image-file').value,'');
});
test('a bad photo in a batch preserves the previous gallery and valid photos on both sides',async()=>{
 const p=seed.products[0],s=await setup(clone(seed),200,p.id,{submit:false});
 await s.upload([new File([photoBytes,'first'],'first.png',{type:'image/png'}),new File(['invalid'],'invalid.txt',{type:'text/plain'}),new File([photoBytes,'last'],'last.png')]);
 assert.match(s.element('#form-error').textContent,/invalid.txt/);assert.equal(s.element('#save-product').disabled,false);assert.equal(s.element('#image-file').disabled,false);
 assert.match(s.element('#gallery-status').textContent,/۲ عکس به گالری اضافه شد.*۱ عکس اضافه نشد/);
 s.save();const saved=workspace(s).catalog.products.find(x=>x.id===p.id);
 assert.deepEqual(saved.images.slice(0,p.images.length),p.images);assert.equal(saved.images.length,p.images.length+2);
 assert.equal(saved.image,p.image);
});
test('a device with native HEIF decoding and JPEG-only canvas uploads converted photos, excluding videos',async()=>{
 const s=await setup(clone(seed),200,null,{submit:false,jpegOnly:true});
 const photo=brand=>new File([Buffer.from([0,0,0,24]),'ftyp'+brand,'testpayload'],'phone-'+brand+'.heic');
 await s.upload([photo('heic'),photo('isom'),photo('mif1')]);
 assert.match(s.element('#form-error').textContent,/phone-isom/);
 const photos=s.calls.filter(c=>c.url==='/admin/api/product-images');
 assert.equal(photos.length,2);
 for(const item of photos)assert.match(JSON.parse(item.options.body).image,/^data:image\/jpeg;base64,/);
 s.save();assert.equal(workspace(s).catalog.products[0].images.length,2);
});
test('duplicate selections only count new photos and leave one cover',async()=>{
 const data='data:image/webp;base64,AAAA';
 const s=await setup(clone(seed),200,null,{submit:false,encodedPhotos:[data,data,data]});
 const photo=new File([photoBytes],'same.png');
 await s.upload([photo,photo]);assert.match(s.element('#gallery-status').textContent,/۱ عکس به گالری اضافه شد.*۱ عکس تکراری/);
 await s.upload([photo]);assert.match(s.element('#gallery-status').textContent,/^۱ عکس تکراری بود\.$/);
 s.save();const p=workspace(s).catalog.products[0];assert.deepEqual(p.images,[p.image]);
});
test('older mobile clients without AbortSignal.timeout can sync, upload, publish and confirm',async()=>{
 const s=await setup(clone(seed),200,null,{submit:false,legacyTimeout:true,patch:true,confirmWebsite:true,formValues:{status:'published'}});
 await s.upload([new File([photoBytes],'mobile.png')]);s.save();await s.publish();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(s.element('#publish-error').textContent,'');assert.equal(s.element('#form-error').textContent,'');
 assert.equal(s.element('#stat-published').textContent,contract().number(seed.products.length+1));
 const posts=s.calls.filter(c=>c.options.method==='POST');assert.deepEqual(posts.map(c=>c.url),['/admin/api/product-images','/admin/api/catalog']);
 assert.ok(posts.every(c=>c.options.signal instanceof AbortSignal));
});

test('photos append above the former catalog limit using server references, including an empty or generic MIME type',async()=>{
 const server=clone(seed);server.padding='x'.repeat(900000);const p=seed.products[0],s=await setup(clone(seed),200,p.id,{submit:false,server});
 await s.upload([new File([photoBytes,'first'],'phone-photo.png'),new File([photoBytes,'second'],'second.png',{type:'application/octet-stream'})]);
 assert.equal(s.element('#form-error').textContent,'');s.save();
 const saved=workspace(s).catalog.products.find(x=>x.id===p.id);assert.equal(saved.images.length,p.images.length+2);assert.ok(saved.images.slice(-2).every(src=>src.startsWith('assets/products/uploads/')));
 for(const call of s.calls.filter(c=>c.url==='/admin/api/product-images')){assert.equal(call.options.credentials,'same-origin');assert.equal(call.options.headers['X-CSRF-Token'],'test-session-proof');}
 assert.ok(!JSON.stringify(workspace(s)).includes('test-session-proof'));
});

test('bad, unsupported and oversized original photos explain the file problem and leave previous photos intact',async()=>{
 for(const [file,options,message] of [
  [new File([],'empty.jpg'),{},/خالی/],
  [{size:21*1024*1024,name:'large.jpg'},{},/۲۰ مگابایت/],
  [new File(['0000ftypheic'],'iphone.heic'),{decodeFailure:true},/به JPG/],
  [new File([photoBytes],'damaged.png'),{decodeFailure:true},/ناقص یا خراب/]
 ]){
  const p=seed.products[0],s=await setup(clone(seed),200,p.id,{submit:false,...options});await s.upload([file]);assert.match(s.element('#form-error').textContent,message);assert.ok(!s.calls.some(c=>c.url==='/admin/api/product-images'));s.save();assert.deepEqual(workspace(s).catalog.products.find(x=>x.id===p.id).images,p.images);assert.equal(s.element('#save-product').disabled,false);
 }
});

test('network, expired session and non-JSON upload errors preserve form data and allow retry',async()=>{
 for(const failure of ['network','expired','html']){
  const transport=async url=>{if(url!=='/admin/api/product-images')return;if(failure==='network')throw Error('Failed to fetch');if(failure==='html')return {ok:false,status:413,json:async()=>{throw Error('Unexpected token <');}};return {ok:false,status:401,json:async()=>({error:'نشست مدیریت منقضی شده است. دوباره وارد شوید.'})};};
  const p=seed.products[0],s=await setup(clone(seed),200,p.id,{submit:false,transport});s.formValues.type='زیرعنوان محفوظ';await s.upload([new File([photoBytes],'photo.png')]);
  assert.match(s.element('#form-error').textContent,failure==='expired'?/نشست/:failure==='html'?/حجم/:/ارتباط/);assert.ok(!s.element('#form-error').textContent.includes('Unexpected token'));assert.equal(s.element('#image-file').disabled,false);s.save();const saved=workspace(s).catalog.products.find(x=>x.id===p.id);assert.deepEqual(saved.images,p.images);assert.equal(saved.type,'زیرعنوان محفوظ');
 }
});
test('a transient mobile failure on the first of two photos automatically retries with the same bytes',async()=>{
 const transport=async url=>{if(url==='/admin/api/product-images'&&++requests===1)throw Error('Load failed');};
 let requests=0;
 const s=await setup(clone(seed),200,null,{submit:false,transport});
 await s.upload(['IMG_0229.jpeg','IMG_0230.jpeg'].map(name=>new File([photoBytes,name],name)));
 const submissions=s.calls.filter(c=>c.url==='/admin/api/product-images');
 assert.equal(requests,3);assert.equal(submissions[0].options.body,submissions[1].options.body);
 assert.notEqual(submissions[0].options.signal,submissions[1].options.signal);
 assert.equal(s.element('#form-error').textContent,'');assert.equal(s.element('#retry-images').hidden,true);
 s.save();assert.equal(workspace(s).catalog.products[0].images.length,2);
});
test('a dropped photo does not block its sibling and manual resume restores original order without file selection',async()=>{
 const requests=[],transport=async(url,options)=>{
  if(url!=='/admin/api/product-images')return;
  requests.push(options.body);if(requests.length<=3)throw Error('Load failed');
 };
 const original=seed.products[0],s=await setup(clone(seed),200,original.id,{submit:false,transport});
 await s.upload(['IMG_0229.jpeg','IMG_0230.jpeg'].map(name=>new File([photoBytes,name],name)));
 assert.equal(requests.length,4);assert.match(s.element('#gallery-count').textContent,/^۴ از/);
 assert.match(s.element('#form-error').textContent,/IMG_0229\.jpeg.*ارتباط.*ادامه آپلود/);
 assert.equal(s.element('#retry-images').hidden,false);
 assert.equal(s.element('#save-product').disabled,false);
 await s.element('#retry-images').onclick();
 assert.equal(s.element('#form-error').textContent,'');assert.equal(s.element('#retry-images').hidden,true);
 assert.equal(requests.length,5);assert.equal(requests[0],requests[4]);assert.notEqual(requests[0],requests[3]);
 s.save();const p=workspace(s).catalog.products.find(x=>x.id===original.id);
 const ref=body=>'assets/products/uploads/'+createHash('sha256').update(body).digest('hex')+'.webp';
 assert.deepEqual(p.images,[...original.images,ref(requests[0]),ref(requests[3])]);assert.equal(p.image,original.image);
});
test('a mobile session expiry stops the batch without retrying unauthorized uploads',async()=>{
 let requests=0;
 const s=await setup(clone(seed),200,null,{submit:false,transport:async url=>{
  if(url!=='/admin/api/product-images')return;
  requests++;return {ok:false,status:401,json:async()=>({error:'نشست مدیریت منقضی شد.'})};
 }});
 await s.upload([new File([photoBytes],'one.png'),new File([photoBytes],'two.png')]);
 assert.equal(requests,1);assert.equal(s.element('#retry-images').hidden,true);assert.match(s.element('#form-error').textContent,/نشست/);
});
test('large JPEGs only retry the interrupted part and restart once if its server cache expired',async()=>{
 const bytes=Buffer.alloc(153600,245),encodedPhotos=['data:image/jpeg;base64,'+bytes.toString('base64')];
 for(const expired of [false,true]){
  const offsets=[],transport=async(url,options,originalUrl)=>{
   if(url!=='/admin/api/product-images')return;
   const query=new URL(originalUrl,'https://example.test').searchParams;
   const offset=Number(query.get('offset')),end=offset+options.body.length;
   offsets.push(offset);assert.equal(Number(query.get('total')),bytes.length);
   assert.equal(options.headers['Content-Type'],'image/jpeg');assert.ok(options.body.length<=65536);
   assert.deepEqual(Buffer.from(options.body),bytes.subarray(offset,end));
   if(offsets.length===2)return expired?{ok:false,status:409,json:async()=>({nextOffset:0})}:{ok:false,status:503,json:async()=>({})};
   return end===bytes.length?{ok:true,status:201,json:async()=>({image:'assets/products/uploads/'+'b'.repeat(64)+'.jpg'})}:{ok:true,status:202,json:async()=>({nextOffset:end})};
  };
  const s=await setup(clone(seed),200,null,{submit:false,transport,encodedPhotos,jpegOnly:true});
  await s.upload([new File([photoBytes],'IMG_0229.jpeg')]);
  assert.equal(s.element('#form-error').textContent,'');
  assert.deepEqual(offsets,expired?[0,65536,0,65536,131072]:[0,65536,65536,131072]);
  assert.equal(s.element('#retry-images').hidden,true);
 }
});
test('an empty required name fails visibly without discarding the form',async()=>{
 const s=await setup(clone(seed),200,null,{submit:false});s.formValues.name='';s.save();assert.match(s.element('#form-error').textContent,/نام/);assert.deepEqual(JSON.parse([...s.store.values()][0]).catalog,seed);
});

test('selecting published opens the actual publishing step and keeps the live count unchanged',async()=>{
 const s=await setup(clone(seed),200,null,{submit:false});s.formValues.status='published';s.save();
 assert.equal(s.element('#publish-dialog').open,true);assert.match(s.element('#products-region').innerHTML,/آماده انتشار/);
 assert.equal(s.element('#stat-published').textContent,contract().number(seed.products.length));
 assert.ok(!s.calls.some(c=>c.options.method==='POST'));
});
test('a server acknowledgement alone does not claim a product is live',async()=>{
 const s=await setup(clone(seed),200,null,{submit:false});s.formValues.status='published';s.save();await s.publish();await new Promise(resolve=>setImmediate(resolve));
 assert.match(s.element('#products-region').innerHTML,/در حال انتشار/);assert.match(s.element('#sync-title').textContent,/در انتظار/);
 assert.equal(s.element('#stat-published').textContent,contract().number(seed.products.length));
});
test('published status is confirmed only after the website returns the expected catalog version',async()=>{
 const s=await setup(clone(seed),200,null,{submit:false,confirmWebsite:true});s.formValues.status='published';s.save();await s.publish();await new Promise(resolve=>setImmediate(resolve));
 assert.equal(s.element('#sync-title').textContent,'انتشار در سایت تایید شد');assert.ok(!s.element('#products-region').innerHTML.includes('در حال انتشار'));
 assert.equal(s.element('#stat-published').textContent,contract().number(seed.products.length+1));
});
test('a matching external publication clears the local pending state without depending on product order',async()=>{
 const local=clone(seed),old=clone(seed);local.products.reverse();old.products=old.products.filter(p=>p.sku!=='HYA-008');old.version='2026-11-20T00:00:00.000Z';
 const s=await setup(clone(seed),200,null,{submit:false,saved:{catalog:local,baseline:old}});
 assert.equal(s.element('#open-publish').disabled,true);const saved=JSON.parse([...s.store.values()][0]);assert.deepEqual(saved.catalog,seed);assert.deepEqual(saved.baseline,seed);
});
test('a website refresh never drops genuine unpublished local edits',async()=>{
 const local=clone(seed);local.products[0].price=12500000;
 const s=await setup(clone(seed),200,null,{submit:false,saved:{catalog:local,baseline:clone(seed)}});
 assert.equal(s.element('#open-publish').disabled,false);assert.match(s.element('#products-region').innerHTML,/تغییرات ارسال نشده/);
 assert.equal(JSON.parse([...s.store.values()][0]).catalog.products[0].price,12500000);
});
test('publishes directly with the manager session and revision guard, without a GitHub credential',async()=>{
  const s=await setup();await s.publish();const put=s.calls.find(c=>c.options.method==='POST');assert.ok(put);
  const body=JSON.parse(put.options.body);assert.equal(body.baseVersion,seed.version);assert.equal(put.url,'/admin/api/catalog');assert.equal(put.options.credentials,'same-origin');assert.equal(put.options.headers['X-CSRF-Token'],'test-session-proof');
  const catalog=body.catalog;assert.equal(catalog.products.length,seed.products.length+1);assert.equal(catalog.products[1].name,seed.products[0].name);assert.equal(catalog.products[0].status,'draft');assert.deepEqual(catalog.products[1].images,seed.products[0].images);
  assert.deepEqual(catalog.products[0].sizeStock,{M:4});assert.equal(catalog.products[0].stock,4);assert.equal(catalog.products[0].madeToOrder,true);assert.equal(catalog.products[0].productionDays,12);assert.equal(catalog.products[0].dispatchDays,2);
  assert.ok(![...s.store.values()].join('').includes('test-session-proof'));assert.ok(s.calls.every(c=>!c.url.includes('github')));assert.equal(s.element('#publish-error').textContent,'');
});
test('concurrent catalog changes stop publication without a PUT',async()=>{
  const remote=clone(seed);remote.products[0].name='Changed by another editor';remote.version='2099-01-01T00:00:00.000Z';const s=await setup(remote);await s.publish();assert.match(s.element('#publish-error').textContent,/تغییر کرده/);
});
test('editing product metadata preserves its three-image gallery through publication',async()=>{
  const p=seed.products[0],s=await setup(clone(seed),200,p.id);await s.publish();
  const body=JSON.parse(s.calls.find(c=>c.options.method==='POST').options.body);
  const catalog=body.catalog;
  const edited=catalog.products.find(x=>x.id===p.id);assert.deepEqual(edited.images,p.images);assert.equal(edited.image,p.image);assert.equal(edited.collection,p.collection);assert.equal(catalog.products.length,seed.products.length);
  assert.deepEqual(edited.narrative,p.narrative);assert.deepEqual(edited.details,p.details);assert.deepEqual(edited.sizes,p.sizes);
});
test('failed publication retains local changes and re-enables retry',async()=>{
  const s=await setup(clone(seed),503);await s.publish();assert.match(s.element('#publish-error').textContent,/ذخیره روی سرور/);const saved=JSON.parse([...s.store.values()][0]);assert.equal(saved.catalog.products.length,seed.products.length+1);assert.equal(saved.baseline.products.length,seed.products.length);assert.equal(s.element('#publish-submit').disabled,false);
});
test('an expired manager session offers sign-in without losing local product data',async()=>{
 const s=await setup(clone(seed),401);await s.publish();assert.equal(s.element('#publish-login').hidden,false);assert.match(s.element('#publish-error').textContent,/نشست/);assert.equal(JSON.parse([...s.store.values()][0]).catalog.products.length,seed.products.length+1);
});
test('HTML proxy errors produce useful messages and preserve the pending price and subtitle',async()=>{
 for(const status of [413,502,503,504,200]){
  const s=await setup(clone(seed),status,null,{submit:false,nonJson:true});s.formValues.price='19900000';s.formValues.type='زیرعنوان آزمایشی';s.save();await s.publish();
  assert.ok(!s.element('#publish-error').textContent.includes('JSON.parse'));assert.match(s.element('#publish-error').textContent,/محفوظ/);
  const pending=JSON.parse([...s.store.values()][0]);assert.equal(pending.catalog.products[0].price,19900000);assert.equal(pending.catalog.products[0].type,'زیرعنوان آزمایشی');assert.deepEqual(pending.baseline,seed);assert.equal(s.element('#publish-submit').disabled,false);
 }
});
test('a different device reads the accepted catalog from the server before deployment completes',async()=>{
 const server=clone(seed);server.version='2099-01-01T00:00:00.000Z';server.products[0].name='به‌روز شده روی سیستم دیگر';
 const s=await setup(clone(seed),200,null,{submit:false,server});assert.match(s.element('#products-region').innerHTML,/به‌روز شده روی سیستم دیگر/);assert.equal(s.element('#open-publish').disabled,true);assert.match(s.element('#sync-title').textContent,/در انتظار/);
});

test('single-size inventory saves the editable quantity, including zero and an unknown quantity',async()=>{
 for(const [value,expected] of [['7',7],['0',0],['',null]]){
  const s=await setup(clone(seed),200,null,{formValues:{stock:value,'stock-M':'99'}});
  const p=JSON.parse([...s.store.values()][0]).catalog.products[0];
  assert.equal(p.stock,expected);assert.deepEqual(p.sizeStock,{M:expected});
 }
 for(const value of ['-1','1.5']){
  const s=await setup(clone(seed),200,null,{formValues:{stock:value}});
  assert.deepEqual(JSON.parse([...s.store.values()][0]).catalog,seed);assert.ok(s.element('#form-error').textContent);
 }
});

test('multiple-size inventory saves each size and calculates a total only when every quantity is known',async()=>{
 for(const [large,expected] of [['2',7],['0',5],['',null]]){
  const s=await setup(clone(seed),200,null,{sizes:['M','L'],formValues:{stock:'99','stock-M':'5','stock-L':large}});
  const p=JSON.parse([...s.store.values()][0]).catalog.products[0];
  assert.equal(p.stock,expected);assert.deepEqual(p.sizeStock,{M:5,L:large===''?null:Number(large)});
 }
});

test('size inventory and preparation times validate without inventing legacy stock',()=>{
  const H=contract(),c=clone(seed),p=c.products[0];
  p.sizes=['S','M','L'];p.details.sizeNotes={};
  p.sizeStock={S:0,M:2,L:null};p.stock=null;p.madeToOrder=true;p.productionDays=12;p.dispatchDays=2;
  assert.equal(H.validate(c),c);
  for(const mutate of [p=>p.sizeStock.M=-1,p=>p.sizeStock.M=1.5,p=>delete p.sizeStock.S,p=>p.sizeStock.XL=1,p=>p.stock=2,p=>p.productionDays=0,p=>p.dispatchDays=1.5,p=>p.madeToOrder='yes']){const bad=clone(c);mutate(bad.products[0]);assert.throws(()=>H.validate(bad));}
  p.sizeStock.L=1;p.stock=3;assert.equal(H.validate(c),c);
});

const workspace=s=>JSON.parse(s.store.get('hooya-catalog-workspace-v1'));
test('stale local edits rebase onto shared products, including remote additions and deletions',async()=>{
 const local=clone(seed),server=clone(seed);local.products[0].price=12500000;
 server.version='2099-01-01T00:00:00.000Z';server.products[1].type='زیرعنوان تازه از سیستم دیگر';
 const removed=server.products.pop().id,newProduct={...clone(server.products[2]),id:'remote-new',sku:'HYA-010',name:'محصول تازه روی سرور',status:'draft'};server.products.push(newProduct);
 const s=await setup(clone(seed),200,null,{submit:false,server,saved:{catalog:local,baseline:clone(seed)}}),w=workspace(s);
 assert.equal(w.catalog.products.find(p=>p.id===seed.products[0].id).price,12500000);
 assert.equal(w.catalog.products.find(p=>p.id===seed.products[1].id).type,server.products[1].type);
 assert.ok(w.catalog.products.some(p=>p.id===newProduct.id));assert.ok(!w.catalog.products.some(p=>p.id===removed));
 assert.deepEqual(w.baseline,server);assert.equal(w.conflicts.length,0);assert.match(s.element('#products-region').innerHTML,/محصول تازه روی سرور/);assert.equal(s.element('#open-publish').disabled,false);
});

test('a simultaneous edit shows the current server product and preserves both copies across reloads until resolved',async()=>{
 for(const choice of ['server','local']){
  const local=clone(seed),server=clone(seed),id=seed.products[0].id;local.products[0].price=12500000;server.products[0].price=13500000;server.version='2099-01-01T00:00:00.000Z';
  const s=await setup(clone(seed),200,null,{submit:false,server,saved:{catalog:local,baseline:clone(seed)}}),w=workspace(s);
  assert.equal(w.catalog.products[0].price,13500000);assert.equal(w.conflicts[0].local.price,12500000);assert.equal(w.conflicts[0].remote.price,13500000);
  assert.equal(s.element('#sync-conflicts').hidden,false);assert.equal(s.element('#open-publish').disabled,true);assert.match(s.element('#conflict-list').innerHTML,/قیمت/);
  await s.edit(id);assert.equal(s.element('#editor').open,false);assert.match(s.element('#toast').textContent,/ابتدا نسخه/);
  const reopened=await setup(clone(seed),200,null,{submit:false,server,saved:w});assert.equal(workspace(reopened).conflicts.length,1);
  await reopened.resolve(id,choice);const resolved=workspace(reopened);assert.equal(resolved.conflicts.length,0);assert.equal(resolved.catalog.products.find(p=>p.id===id).price,choice==='local'?12500000:13500000);assert.equal(reopened.element('#open-publish').disabled,choice==='server');
 }
});

test('polling updates a clean second device and preserves an editor already open when the server changes',async()=>{
 const options={submit:false,server:clone(seed)},s=await setup(clone(seed),200,null,options),id=seed.products[0].id;
 await s.edit(id);options.server.products[0].name='نام تازه از سیستم اول';options.server.version='2099-01-01T00:00:00.000Z';
 assert.equal(s.timers[0].ms,5000);await s.timers[0].handler();
 assert.match(s.element('#products-region').innerHTML,/نام تازه از سیستم اول/);assert.match(s.element('#sync-status').textContent,/آخرین دریافت/);
 s.save();const w=workspace(s);assert.equal(w.catalog.products.find(p=>p.id===id).name,'نام تازه از سیستم اول');assert.equal(w.conflicts[0].local.name,'A new garment');assert.equal(s.element('#editor').open,false);
});

test('remote deletion against a local edit remains reviewable, while matching changes need no review',async()=>{
 const local=clone(seed),server=clone(seed),id=seed.products[0].id;local.products[0].price=12500000;server.products.shift();server.version='2099-01-01T00:00:00.000Z';
 const s=await setup(clone(seed),200,null,{submit:false,server,saved:{catalog:local,baseline:clone(seed)}});
 assert.equal(workspace(s).conflicts[0].remote,null);assert.ok(!workspace(s).catalog.products.some(p=>p.id===id));await s.resolve(id,'local');assert.equal(workspace(s).catalog.products.find(p=>p.id===id).price,12500000);
 const matching=await setup(clone(seed),200,null,{submit:false,server:local,saved:{catalog:local,baseline:clone(seed)}});assert.equal(workspace(matching).conflicts.length,0);assert.equal(matching.element('#open-publish').disabled,true);
});

test('new products from independent devices retain unique automatic codes after synchronization',async()=>{
 const options={submit:false,server:clone(seed)},s=await setup(clone(seed),200,null,options);s.save();const mine=workspace(s).catalog.products[0];
 options.server.products.push({...clone(mine),id:'remote-new',name:'محصول دستگاه دیگر'});options.server.version='2099-01-01T00:00:00.000Z';await s.refresh();
 const w=workspace(s);assert.equal(w.catalog.products.find(p=>p.id===mine.id).sku,'HYA-010');assert.equal(w.catalog.products.find(p=>p.id==='remote-new').sku,'HYA-009');assert.equal(w.conflicts.length,0);
});

test('unchanged polling uses the ETag and never discards pending local changes',async()=>{
 let reads=0;const transport=async(url,options)=>{if(url!=='/admin/api/catalog'||options.method==='POST')return;reads++;return reads===1?{ok:true,status:200,headers:{get:()=> '"catalog-test"'},json:async()=>({catalog:clone(seed),liveCatalog:clone(seed)})}:{ok:false,status:304};};
 const s=await setup(clone(seed),200,null,{transport});await s.refresh();assert.equal(s.calls.at(-1).options.headers['If-None-Match'],'"catalog-test"');assert.equal(workspace(s).catalog.products.length,seed.products.length+1);assert.equal(workspace(s).conflicts.length,0);
});

test('publication fetches and shows newly accepted shared changes before asking for a second submission',async()=>{
 const options={submit:false,server:clone(seed)},s=await setup(clone(seed),200,null,options);s.save();options.server.products[1].name='تغییر تازه پیش از انتشار';options.server.version='2099-01-01T00:00:00.000Z';
 await s.publish();assert.ok(!s.calls.some(c=>c.options.method==='POST'));assert.match(s.element('#publish-error').textContent,/بررسی/);assert.match(s.element('#products-region').innerHTML,/تغییر تازه پیش از انتشار/);assert.equal(workspace(s).catalog.products.length,seed.products.length+1);
 await s.publish();const posted=JSON.parse(s.calls.find(c=>c.options.method==='POST').options.body);assert.equal(posted.baseVersion,options.server.version);assert.equal(posted.catalog.products.find(p=>p.id===seed.products[1].id).name,'تغییر تازه پیش از انتشار');
});

test('editing a price publishes a small field patch and accepts a compact acknowledgement without reuploading photographs',async()=>{
 const p=seed.products.at(-1),s=await setup(clone(seed),200,p.id,{patch:true,formValues:{price:'19900000'}});await s.publish();
 const posted=s.calls.find(c=>c.options.method==='POST'),body=JSON.parse(posted.options.body);assert.ok(body.changes);assert.equal(body.catalog,undefined);assert.ok(posted.options.body.length<5000);assert.ok(!posted.options.body.includes('data:image'));
 assert.equal(body.changes[0].set.price,19900000);assert.equal(body.changes[0].set.images,undefined);assert.equal(body.changes[0].set.image,undefined);
 const saved=workspace(s);assert.equal(saved.baseline.products.find(x=>x.id===p.id).price,19900000);assert.deepEqual(saved.catalog.products.find(x=>x.id===p.id).images,p.images);assert.equal(s.element('#publish-error').textContent,'');
});

test('an aborted preflight or POST shows a Persian recovery message and keeps the edited price for retry',async()=>{
 for(const phase of ['read','post']){
  let failed=false,failEnabled=true,reads=0;
  const transport=async(url,options)=>{if(url!=='/admin/api/catalog')return;if(options.method!=='POST')reads++;if(failEnabled&&((phase==='read'&&reads>1)||(phase==='post'&&options.method==='POST'))){failed=true;throw new DOMException('Fetch is aborted','AbortError');}};
  const p=seed.products.at(-1),s=await setup(clone(seed),200,p.id,{patch:true,transport,formValues:{price:'19900000'}});await s.publish();
  assert.ok(failed);assert.match(s.element('#publish-error').textContent,/زمان.*تمام شد/);assert.ok(!s.element('#publish-error').textContent.includes('Fetch is aborted'));assert.equal(workspace(s).catalog.products.find(x=>x.id===p.id).price,19900000);assert.equal(s.element('#publish-submit').disabled,false);
  failEnabled=false;await s.publish();assert.equal(s.element('#publish-error').textContent,'');assert.equal(workspace(s).baseline.products.find(x=>x.id===p.id).price,19900000);
 }
});

test('an unchanged shared revision is a small preflight response and can confirm deployment without downloading images',async()=>{
 const transport=async(url,options)=>{if(url==='/admin/api/catalog'&&options.method!=='POST')return {ok:true,json:async()=>({unchanged:true,version:seed.version,liveVersion:seed.version,status:'live',acceptsChanges:true})};};
 const local=clone(seed);local.products[0].price=19900000;
 const s=await setup(clone(seed),200,null,{submit:false,transport,saved:{catalog:local,baseline:clone(seed)}});assert.equal(s.element('#open-publish').disabled,false);await s.refresh();assert.equal(workspace(s).catalog.products[0].price,19900000);assert.ok(s.calls.some(c=>c.url.startsWith('/admin/api/catalog?baseVersion=')));
});

test('an accepted publication with a lost response is recognized on retry without sending or overwriting twice',async()=>{
 const options={patch:true,formValues:{price:'19900000'}};let posts=0;
 options.transport=async(url,request)=>{if(url==='/admin/api/catalog'&&request.method==='POST'){posts++;const body=JSON.parse(request.body);options.server=applyCatalogChanges(clone(seed),body.changes);options.server.version='2099-01-01T00:00:00.000Z';throw new DOMException('Fetch is aborted','AbortError');}};
 const p=seed.products.at(-1),s=await setup(clone(seed),200,p.id,options);await s.publish();assert.match(s.element('#publish-error').textContent,/محفوظ/);await s.publish();assert.equal(posts,1);assert.equal(workspace(s).baseline.products.find(x=>x.id===p.id).price,19900000);assert.match(s.element('#toast').textContent,/قبلا روی سرور ثبت/);
});

test('saving the same new-product form twice preserves its automatic code and creates one product',async()=>{
 const s=await setup(clone(seed),200,null,{submit:false,patch:true});s.save();const first=workspace(s).catalog.products[0];
 s.formValues.price='19900000';s.save();const w=workspace(s);assert.equal(w.catalog.products.length,seed.products.length+1);assert.equal(w.catalog.products.find(p=>p.id===first.id).sku,first.sku);assert.equal(w.catalog.products.find(p=>p.id===first.id).price,19900000);
});

test('new-product numeric fields accept Persian and Arabic digits and separators without changing zero or unknown inventory',async()=>{
 const s=await setup(clone(seed),200,null,{formValues:{price:'۱۸٬۵۰۰٬۰۰۰',stock:'٠',productionDays:'۱۲',dispatchDays:'٢',embroideryHours:'۸۷٫۵',lengthCm:'۶۰٫۵'}}),p=workspace(s).catalog.products[0];
 assert.equal(p.price,18500000);assert.equal(p.stock,0);assert.equal(p.productionDays,12);assert.equal(p.dispatchDays,2);assert.equal(p.details.embroideryHours,87.5);assert.equal(p.details.lengthCm,60.5);
 const multi=await setup(clone(seed),200,null,{sizes:['M','L'],formValues:{'stock-M':'۲','stock-L':'  '}}),m=workspace(multi).catalog.products[0];assert.equal(m.stock,null);assert.deepEqual(m.sizeStock,{M:2,L:null});
});

test('a complete new product round-trips through real image storage, authenticated publication, a second device and the storefront build',async t=>{
 const fs=await import('node:fs/promises'),{tmpdir}=await import('node:os'),path=await import('node:path'),{execFileSync}=await import('node:child_process');
 const {createAdminServer,passwordRecord}=await import('../server/admin-server.mjs'),{createCatalogPublisher,createFileCatalogStore}=await import('../server/catalog-publisher.mjs'),{createProductImages}=await import('../server/product-images.mjs');
 const directory=await fs.mkdtemp(path.join(tmpdir(),'hooya-new-product-'));t.after(()=>fs.rm(directory,{recursive:true,force:true}));
 let live=clone(seed);const store=createFileCatalogStore(path.join(directory,'catalog'));await fs.mkdir(path.join(directory,'catalog'));
 const credentials=await passwordRecord('TestManager','local-product-creation-test-2026');
 const server=createAdminServer({credentials,loginTemplate:'<input name="csrf" value="__CSRF__">',readAdminFile:async()=>'<input id="admin-csrf" value="__LOGOUT_CSRF__">',catalogPublisher:createCatalogPublisher({store,readLive:async()=>clone(live)}),productImages:createProductImages({directory:path.join(directory,'images')})});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(()=>{server.closeAllConnections();server.close();});
 const origin='http://127.0.0.1:'+server.address().port;
 async function device(){
  const cookies=new Map();const request=async(url,options={})=>{
   const response=await fetch(origin+url,{redirect:'manual',...options,headers:{Cookie:[...cookies].map(([k,v])=>k+'='+v).join('; '),...options.headers}});
   for(const entry of response.headers.getSetCookie()){const [key,value]=entry.split(';')[0].split('=');if(/Max-Age=0(?:;|$)/.test(entry))cookies.delete(key);else cookies.set(key,value);}return response;
  };
  const login=await(await request('/admin/login')).text(),csrf=login.match(/value="([^"]+)"/)[1];
  assert.equal((await request('/admin/login',{method:'POST',headers:{Origin:'https://hooyamode.ir','Content-Type':'application/x-www-form-urlencoded'},body:new URLSearchParams({username:'TestManager',password:'local-product-creation-test-2026',csrf})})).status,303);
  const page=await(await request('/admin/')).text();return {request,csrf:page.match(/value="([^"]+)"/)[1]};
 }
 const first=await device(),second=await device();
 const photographs=await Promise.all(seed.products[0].images.slice(0,2).map(src=>readFile(new URL('../docs/'+src,import.meta.url))));
 const s=await setup(clone(seed),200,null,{submit:false,csrf:first.csrf,encodedPhotos:photographs.map(bytes=>'data:image/webp;base64,'+bytes.toString('base64')),sizes:['M','L'],formValues:{name:'محصول آزمون کامل',kind:'jacket',type:'کتان و ابریشم',price:'۱۸٬۵۰۰٬۰۰۰','stock-M':'۲','stock-L':'۰',productionDays:'۱۲',dispatchDays:'۲',embroideryHours:'۸۷٫۵',lengthCm:'۶۰٫۵',colors:'#aabbcc, #112233',narrativeText:'قصه آزمون محصول جدید',narrativeQuote:'جمله برجسته آزمون',narrativeVerse:'مصرع اول\nمصرع دوم',fabric:'کتان',technique:'ابریشم‌دوزی','fit-M':'راهنمای مدیوم','fit-L':'راهنمای لارج'},transport:async(_route,options,url)=>first.request(url,options)});
 await s.upload(photographs.map((bytes,i)=>new File([bytes],'photo-'+i+'.webp',{type:'image/webp'})));assert.equal(s.element('#form-error').textContent,'');s.cover(1);s.save();
 assert.equal(s.element('#form-error').textContent,'');const created=workspace(s).catalog.products.find(p=>p.name==='محصول آزمون کامل');assert.ok(created);assert.equal(created.sku,'HYA-009');assert.equal(created.status,'draft');
 await s.publish();assert.equal(s.element('#publish-error').textContent,'');let saved=await store.read(),draft=saved.products.find(p=>p.id===created.id);
 assert.equal(draft.price,18500000);assert.deepEqual(draft.sizeStock,{M:2,L:0});assert.equal(draft.stock,2);assert.equal(draft.productionDays,12);assert.equal(draft.dispatchDays,2);assert.equal(draft.madeToOrder,true);assert.equal(draft.details.embroideryHours,87.5);assert.equal(draft.details.lengthCm,60.5);assert.equal(draft.details.fabric,'کتان');assert.equal(draft.narrative.verse,'مصرع اول\nمصرع دوم');assert.equal(draft.details.sizeNotes.M,'راهنمای مدیوم');assert.equal(draft.images.length,2);assert.equal(draft.image,draft.images[0]);
 live={...clone(saved),products:saved.products.filter(p=>p.status==='published')};assert.ok(!live.products.some(p=>p.id===created.id));
 await s.edit(created.id);s.formValues.status='published';s.save();await s.publish();assert.equal(s.element('#publish-error').textContent,'');saved=await store.read();const published=saved.products.find(p=>p.id===created.id);assert.equal(published.status,'published');assert.equal(saved.products.length,seed.products.length+1);
 live={...clone(saved),products:saved.products.filter(p=>p.status==='published')};await s.refresh();assert.equal(s.element('#stat-published').textContent,contract().number(seed.products.length+1));
 const shared=(await(await second.request('/admin/api/catalog')).json()).catalog.products.find(p=>p.id===created.id);assert.deepEqual(shared,published);
 for(const [index,reference] of shared.images.entries()){
  const response=await fetch(origin+'/'+reference);assert.equal(response.status,200);assert.deepEqual(Buffer.from(await response.arrayBuffer()),photographs[1-index]);
 }
 const build=path.join(directory,'site');await fs.mkdir(build);
 await fs.cp(new URL('../docs/',import.meta.url),path.join(build,'docs'),{recursive:true});await fs.cp(new URL('../server/admin-ui/',import.meta.url),path.join(build,'server','admin-ui'),{recursive:true});await fs.cp(new URL('../build-storefront.mjs',import.meta.url),path.join(build,'build-storefront.mjs'));
 const privateDraft={...clone(published),id:'private-build-draft',sku:'HYA-999',name:'پیش‌نویس خصوصی آزمون',status:'draft'};
 await fs.writeFile(path.join(build,'docs','products.json'),JSON.stringify({...saved,products:[...saved.products,privateDraft]}));execFileSync(process.execPath,['build-storefront.mjs'],{cwd:build});
 for(const page of ['index.html','products.html']){
  const html=await readFile(path.join(build,'docs',page),'utf8'),snapshot=JSON.parse(html.match(/<script\b[^>]*id="catalog-snapshot"[^>]*>([\s\S]*?)<\/script>/)[1]);
  assert.deepEqual(snapshot.products.find(p=>p.id===created.id),published);assert.ok(!snapshot.products.some(p=>p.id===privateDraft.id));assert.ok(html.includes('href="product.html?product='+created.id+'"'));assert.ok(html.includes(published.image));
 }
});

test('new products support empty, single and full 12-photo galleries through compact publication',async()=>{
 for(const [count,kind,collection] of [[0,'vest','persian-garden'],[1,'jacket','legendary-women'],[12,'blouse','mythical-creatures']]){
  const s=await setup(clone(seed),200,null,{submit:false,patch:true,confirmWebsite:true,formValues:{kind,status:'published'}});s.element('#collection').value=collection;
  if(count)await s.upload(Array.from({length:count},(_,i)=>new File([photoBytes,String(i)],'photo-'+i+'.png')));
  assert.equal(s.element('#form-error').textContent,'');s.save();assert.equal(s.element('#form-error').textContent,'');await s.publish();await new Promise(resolve=>setImmediate(resolve));
  const p=workspace(s).catalog.products.find(p=>!seed.products.some(old=>old.id===p.id));assert.ok(p);assert.equal(p.images.length,count);assert.equal(p.image,count?p.images[0]:'');assert.equal(p.kind,kind);assert.equal(p.collection,collection);assert.equal(p.sku,'HYA-009');assert.equal(s.element('#publish-error').textContent,'');assert.equal(s.element('#stat-published').textContent,contract().number(seed.products.length+1));
 }
 const limited=await setup(clone(seed),200,null,{submit:false});await limited.upload(Array.from({length:13},(_,i)=>new File([photoBytes,String(i)],'photo-'+i+'.png')));assert.match(limited.element('#form-error').textContent,/۱۲/);assert.ok(!limited.calls.some(c=>c.url==='/admin/api/product-images'));
});

test('invalid new-product fields stop save visibly and preserve the entered form',async()=>{
 for(const [formValues,sizes,collection] of [
  [{name:''}], [{price:'-1'}], [{price:'۱٫۵'}], [{price:'18,5'}], [{price:'18.500,50'}], [{price:'1000000000001'}],
  [{stock:'-1'}], [{stock:'۱٫۵'}], [{stock:'1000001'}], [{dispatchDays:'۰'}], [{productionDays:'۳۶۶'}],
  [{embroideryHours:'۰'}], [{lengthCm:'۳۰۱'}], [{colors:'#xyz123'}], [{narrativeText:'x'.repeat(8001)}], [{},[]], [{status:'published'},['M'],'']
 ]){
  const s=await setup(clone(seed),200,null,{submit:false,formValues,sizes});if(collection!==undefined)s.element('#collection').value=collection;s.save();
  assert.ok(s.element('#form-error').textContent,'field must fail: '+JSON.stringify(formValues));assert.equal(workspace(s).catalog.products.length,seed.products.length);for(const [key,value] of Object.entries(formValues))assert.equal(s.formValues[key],value);assert.ok(!s.calls.some(c=>c.options.method==='POST'));
 }
});

test('a new-product retry after browser storage fills retains one identity and can still persist the form',async()=>{
 const options={submit:false,storageFailure:true,patch:true},s=await setup(clone(seed),200,null,options);s.save();assert.match(s.element('#toast').textContent,/ذخیره در مرورگر ممکن نشد/);assert.match(s.element('#products-region').innerHTML,/A new garment/);
 options.storageFailure=false;s.save();const products=workspace(s).catalog.products.filter(p=>!seed.products.some(old=>old.id===p.id));assert.equal(products.length,1);assert.equal(products[0].sku,'HYA-009');assert.equal(products[0].name,'A new garment');
});
