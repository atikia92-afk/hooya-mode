import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

export const IMAGE_BYTES=1024*1024;
const BODY_BYTES=Math.ceil(IMAGE_BYTES/3)*4+1024;
const PART_BYTES=64*1024;
const prefix='/assets/products/uploads/';
const fail=(status,message)=>Object.assign(new Error(message),{status});
function imageType(bytes){
 if(bytes.length>=45&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&bytes.readUInt32BE(8)===13&&bytes.toString('ascii',12,16)==='IHDR'&&bytes.readUInt32BE(16)>0&&bytes.readUInt32BE(20)>0&&bytes.toString('ascii',bytes.length-8,bytes.length-4)==='IEND')return {extension:'png',mime:'image/png'};
 if(bytes.length>=12&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255&&bytes[bytes.length-2]===255&&bytes[bytes.length-1]===217)return {extension:'jpg',mime:'image/jpeg'};
 if(bytes.length>=30&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'&&bytes.readUInt32LE(4)+8===bytes.length&&['VP8 ','VP8L','VP8X'].includes(bytes.toString('ascii',12,16))&&bytes.readUInt32LE(16)<=bytes.length-20)return {extension:'webp',mime:'image/webp'};
 return null;
}
async function readBytes(req,limit){
 let size=0;const parts=[];
 for await(const chunk of req){
  size+=chunk.length;
  if(size>limit)throw fail(413,'حجم داده ارسالی عکس بیش از حد مجاز است.');
  parts.push(chunk);
 }
 return Buffer.concat(parts);
}

// Product photographs live outside release directories and the catalog JSON.
// Names depend only on the bytes, so retries reuse the same immutable file.
export function createProductImages({directory}){
 function json(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));}
 async function saveImage(bytes,mime){
  if(bytes.length>IMAGE_BYTES)throw fail(413,'عکس آماده‌شده بیش از یک مگابایت است. عکس کوچک‌تری انتخاب کنید.');
  const type=imageType(bytes);
  if(!type||type.mime!==mime)throw fail(422,'محتوای عکس معتبر نیست. فایل اصلی JPG، PNG یا WebP را دوباره انتخاب کنید.');
  const name=createHash('sha256').update(bytes).digest('hex')+'.'+type.extension;
  await fs.mkdir(directory,{recursive:true,mode:0o750});
  const temporary=path.join(directory,'.image-'+randomUUID()+'.tmp');
  try{const file=await fs.open(temporary,'wx',0o640);try{await file.writeFile(bytes);await file.chmod(0o640);await file.sync();}finally{await file.close();}await fs.rename(temporary,path.join(directory,name));}
  finally{await fs.unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;});}
  return {image:prefix.slice(1)+name};
 }
 // Each manager's unfinished images stay private. Bound the cache across all
 // sessions, expire idle entries and accept a replay if an acknowledgement was lost.
 const uploads=new Map();
 async function receivePart(req,res,session,params){
  const id=params.get('upload'),start=params.get('offset'),size=params.get('total');
  const mime=req.headers['content-type']||'';
  if(!/^image\/(jpeg|png|webp)$/.test(mime))throw fail(415,'فرمت عکس معتبر نیست.');
  if(!/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(id)||!/^\d+$/.test(start)||!/^\d+$/.test(size))throw fail(422,'مشخصات بخش عکس معتبر نیست.');
  const offset=Number(start),total=Number(size);
  if(total>IMAGE_BYTES)throw fail(413,'عکس آماده‌شده بیش از یک مگابایت است.');
  const part=await readBytes(req,PART_BYTES),end=offset+part.length;
  if(!part.length||end>total)throw fail(422,'اندازه بخش عکس معتبر نیست.');
  const key=session.csrf+':'+id;
  let item=uploads.get(key);
  if(!item){
   if(offset!==0)return json(res,409,{nextOffset:0,error:'ارسال عکس باید از ابتدا ادامه پیدا کند.'});
   if(uploads.size>=32){
    const oldest=uploads.keys().next().value;
    clearTimeout(uploads.get(oldest).timer);uploads.delete(oldest);
   }
   item={mime,bytes:Buffer.alloc(total),next:0};
  }
  if(item.mime!==mime||total!==item.bytes.length||offset>item.next||
     (offset<item.next&&(end>item.next||!item.bytes.subarray(offset,end).equals(part)))){
   throw fail(409,'این بخش با عکس در حال ارسال مطابقت ندارد.');
  }
  if(offset===item.next){part.copy(item.bytes,offset);item.next=end;}
  uploads.delete(key);uploads.set(key,item);
  clearTimeout(item.timer);
  item.timer=setTimeout(()=>uploads.delete(key),10*60*1000);
  item.timer.unref();
  if(item.next<total)return json(res,202,{nextOffset:item.next});
  // A concurrent retry of the last part must wait for the actual atomic write.
  item.saved??=saveImage(item.bytes,item.mime).catch(error=>{item.saved=null;throw error;});
  json(res,201,await item.saved);
 }
 return async(req,res,getSession)=>{
  const {pathname,searchParams}=new URL(req.url,'http://localhost');
  if(pathname.startsWith(prefix)){
   const name=pathname.slice(prefix.length);
   if(!/^[a-f0-9]{64}\.(webp|jpg|png)$/.test(name)||!['GET','HEAD'].includes(req.method)){json(res,404,{error:'عکس پیدا نشد.'});return true;}
   try{
    const bytes=await fs.readFile(path.join(directory,name)),type=imageType(bytes);
    if(!type||bytes.length>IMAGE_BYTES||!name.endsWith('.'+type.extension))throw Error('invalid stored photo');
    const etag='"'+name+'"';res.setHeader('ETag',etag);
    if(req.headers['if-none-match']===etag){res.writeHead(304,{'Cache-Control':'public, max-age=31536000, immutable'});res.end();}
    else{res.writeHead(200,{'Content-Type':type.mime,'Content-Length':bytes.length,'Cache-Control':'public, max-age=31536000, immutable','X-Content-Type-Options':'nosniff'});res.end(req.method==='HEAD'?undefined:bytes);}
   }catch{json(res,404,{error:'عکس پیدا نشد.'});}
   return true;
  }
  if(pathname!=='/admin/api/product-images')return false;
  try{
   const session=getSession(req);if(!session)throw fail(401,'نشست مدیریت منقضی شده است. دوباره وارد شوید؛ اطلاعات فرم محفوظ است.');
   if(req.method!=='POST')throw fail(405,'روش آپلود معتبر نیست.');
   if(req.headers.origin&&!['https://hooyamode.ir','null'].includes(req.headers.origin))throw fail(403,'مبدا درخواست معتبر نیست.');
   if(req.headers['x-csrf-token']!==session.csrf)throw fail(403,'درخواست آپلود معتبر نیست. صفحه مدیریت را دوباره باز کنید.');
   if(searchParams.has('upload')||searchParams.has('offset')||searchParams.has('total')){
    await receivePart(req,res,session,searchParams);
    return true;
   }
   if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw fail(415,'فرمت درخواست آپلود معتبر نیست.');
   const body=await readBytes(req,BODY_BYTES);
   let data;try{data=JSON.parse(body.toString('utf8'));}catch{throw fail(422,'اطلاعات عکس معتبر نیست. دوباره آن را انتخاب کنید.');}
   const match=typeof data?.image==='string'&&/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(data.image);
   if(!match)throw fail(422,'فقط عکس JPG، PNG یا WebP قابل آپلود است.');
   const bytes=Buffer.from(match[2],'base64');
   if(bytes.toString('base64')!==match[2])throw fail(422,'محتوای عکس معتبر نیست.');
   json(res,201,await saveImage(bytes,'image/'+match[1]));
  }catch(error){json(res,error.status||503,{error:error.status?error.message:'ذخیره عکس روی سرور انجام نشد. دوباره تلاش کنید؛ عکس‌های قبلی و اطلاعات فرم محفوظ‌اند.'});}
  return true;
 };
}
