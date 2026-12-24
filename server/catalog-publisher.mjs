import fs from 'node:fs/promises';
import path from 'node:path';
import {randomUUID,createHash} from 'node:crypto';
import H from '../docs/catalog.js';

const sameProducts=(a,b)=>a.products.length===b.products.length&&a.products.every(p=>JSON.stringify(p)===JSON.stringify(b.products.find(x=>x.id===p.id)));
const error=(status,message)=>Object.assign(new Error(message),{status});
const fields=new Set(['sku','name','kind','type','story','collection','tag','description','price','stock','sizeStock','sizes','colors','status','photo','image','images','thumbnail','madeToOrder','productionDays','dispatchDays','narrative','details','createdAt','updatedAt']);
export function applyCatalogChanges(before,changes){
 if(!Array.isArray(changes)||!changes.length||changes.length>250)throw error(422,'فهرست تغییرهای محصولات معتبر نیست.');
 const products=new Map(before.products.map(p=>[p.id,p])),ids=new Set();
 for(const change of changes){
  if(!change||typeof change.id!=='string'||!/^[a-z0-9-]{1,80}$/.test(change.id)||ids.has(change.id))throw error(422,'شناسه تغییر محصول معتبر نیست.');
  ids.add(change.id);
  if(change.remove===true){if(change.product||change.set||change.unset)throw error(422,'دستور حذف محصول معتبر نیست.');products.delete(change.id);continue;}
  if(change.product){if(change.set||change.unset||change.product.id!==change.id)throw error(422,'اطلاعات محصول جدید معتبر نیست.');products.set(change.id,change.product);continue;}
  const set=change.set||{},unset=change.unset||[];
  if(typeof set!=='object'||Array.isArray(set)||!Array.isArray(unset)||[...Object.keys(set),...unset].some(key=>!fields.has(key))||!products.has(change.id))throw error(422,'مشخصات تغییر محصول معتبر نیست.');
  const next={...products.get(change.id),...set};for(const key of unset)delete next[key];products.set(change.id,next);
 }
 return validate({...before,products:[...products.values()]});
}
function validate(catalog){
 H.validate(catalog);
 const codes=new Set();
 for(const p of catalog.products){const code=H.normalize(p.sku).trim();if(code&&codes.has(code))throw Error('کد محصولات نباید تکراری باشد.');if(code)codes.add(code);}
 return catalog;
}
export function createFileCatalogStore(directory){
 const filename=path.join(directory,'catalog.json');
 return {
  async read(){try{return validate(JSON.parse(await fs.readFile(filename,'utf8')));}catch(e){if(e.code==='ENOENT')return null;throw e;}},
  async write(catalog){
   validate(catalog);const text=JSON.stringify(catalog,null,2)+'\n',temporary=path.join(directory,'.catalog-'+randomUUID()+'.tmp');
   try{
    const old=await this.read();
    if(old){const history=path.join(directory,'history');await fs.mkdir(history,{recursive:true,mode:0o750});const contents=JSON.stringify(old,null,2)+'\n';const hash=createHash('sha256').update(contents).digest('hex');const backup=path.join(history,hash+'.json');await fs.writeFile(backup,contents,{mode:0o640});await fs.chmod(backup,0o640);}
    const handle=await fs.open(temporary,'wx',0o640);
    try{await handle.writeFile(text);await handle.chmod(0o640);await handle.sync();}finally{await handle.close();}
    await fs.rename(temporary,filename);
    if(process.platform!=='win32'){const folder=await fs.open(directory,'r');try{await folder.sync();}finally{await folder.close();}}
   }finally{await fs.unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;});}
  }
 };
}

export function createCatalogPublisher({store,readLive,now=Date.now}){
 let queue=Promise.resolve();
 const serial=fn=>{const task=queue.then(fn,fn);queue=task.catch(()=>{});return task;};
 function json(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Frame-Options':'DENY'});res.end(JSON.stringify(data));}
 const current=async()=>validate(await store.read()||await readLive());
 const state=async catalog=>{const liveCatalog=validate(await readLive());return {catalog,liveCatalog,status:liveCatalog.version===catalog.version?'live':'pending',acceptsChanges:true};};
 const compact=snapshot=>({unchanged:true,version:snapshot.catalog.version,liveVersion:snapshot.liveCatalog.version,status:snapshot.status,acceptsChanges:true});
 return async(req,res,getSession)=>{
  if(new URL(req.url,'http://localhost').pathname!=='/admin/api/catalog')return false;
  try{
   const session=getSession(req);if(!session)throw error(401,'نشست مدیریت منقضی شده است. دوباره وارد شوید.');
   if(req.method==='GET'){
    const snapshot=await state(await current());
    if(new URL(req.url,'http://localhost').searchParams.get('baseVersion')===snapshot.catalog.version){json(res,200,compact(snapshot));return true;}
    const etag='"'+createHash('sha256').update(JSON.stringify(snapshot)).digest('hex')+'"';
    res.setHeader('ETag',etag);
    if(req.headers['if-none-match']===etag){res.writeHead(304,{'Cache-Control':'no-store'});res.end();}
    else json(res,200,snapshot);
    return true;
   }
   if(req.method!=='POST')throw error(405,'روش درخواست معتبر نیست.');
   if(req.headers.origin&&!['https://hooyamode.ir','null'].includes(req.headers.origin))throw error(403,'مبدا درخواست معتبر نیست.');
   if(req.headers['x-csrf-token']!==session.csrf)throw error(403,'درخواست انتشار معتبر نیست. صفحه را دوباره باز کنید.');
   if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw error(415,'فرمت درخواست معتبر نیست.');
   let size=0;const chunks=[];
   for await(const chunk of req){size+=chunk.length;if(size>H.catalogByteLimit+65536)throw error(413,'حجم اطلاعات محصولات بیش از حد مجاز است.');chunks.push(chunk);}
   let body;try{body=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!body||typeof body.baseVersion!=='string')throw Error('نسخه محصولات معتبر نیست.');if(!Object.hasOwn(body,'changes'))validate(body.catalog);}catch(e){throw error(422,e.message?.startsWith('Unexpected')?'اطلاعات محصولات معتبر نیست.':e.message||'اطلاعات محصولات معتبر نیست.');}
   const result=await serial(async()=>{
    const before=await current();
    const partial=Object.hasOwn(body,'changes');let candidate;
    try{candidate=partial?applyCatalogChanges(before,body.changes):body.catalog;}catch(e){if(partial&&body.baseVersion!==before.version)throw error(409,'محصولات در سیستم دیگری تغییر کرده‌اند. تغییرهای شما محفوظ است؛ نسخه جدید را بررسی کنید.');throw error(422,e.message||'اطلاعات تغییر محصول معتبر نیست.');}
    const resultFor=async catalog=>{const snapshot=await state(catalog);return partial&&body.baseVersion===before.version?{...compact(snapshot),unchanged:undefined}:snapshot;};
    // A retry of an accepted submission is safe, even after another device logs in.
    if(sameProducts(candidate,before))return resultFor(before);
    if(body.baseVersion!==before.version)throw error(409,'محصولات در سیستم دیگری تغییر کرده‌اند. تغییرهای شما محفوظ است؛ نسخه جدید را بررسی کنید.');
    const version=new Date(Math.max(now(),Date.parse(before.version)+1)).toISOString();
    const catalog={...candidate,version};validate(catalog);await store.write(catalog);return resultFor(catalog);
   });
   json(res,result.status==='live'?200:202,result);
  }catch(e){json(res,e.status||503,{error:e.status?e.message:'ذخیره روی سرور انجام نشد. تغییرهای محلی شما محفوظ است؛ دوباره تلاش کنید.'});}
  return true;
 };
}
