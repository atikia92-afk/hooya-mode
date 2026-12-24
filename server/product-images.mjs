import fs from 'node:fs/promises';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';

export const IMAGE_BYTES=1024*1024;
const BODY_BYTES=Math.ceil(IMAGE_BYTES/3)*4+1024;
const prefix='/assets/products/uploads/';
const fail=(status,message)=>Object.assign(new Error(message),{status});
function imageType(bytes){
 if(bytes.length>=45&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&bytes.readUInt32BE(8)===13&&bytes.toString('ascii',12,16)==='IHDR'&&bytes.readUInt32BE(16)>0&&bytes.readUInt32BE(20)>0&&bytes.toString('ascii',bytes.length-8,bytes.length-4)==='IEND')return {extension:'png',mime:'image/png'};
 if(bytes.length>=12&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255&&bytes[bytes.length-2]===255&&bytes[bytes.length-1]===217)return {extension:'jpg',mime:'image/jpeg'};
 if(bytes.length>=30&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'&&bytes.readUInt32LE(4)+8===bytes.length&&['VP8 ','VP8L','VP8X'].includes(bytes.toString('ascii',12,16))&&bytes.readUInt32LE(16)<=bytes.length-20)return {extension:'webp',mime:'image/webp'};
 return null;
}

// Product photographs live outside release directories and the catalog JSON.
// Names depend only on the bytes, so retries reuse the same immutable file.
export function createProductImages({directory}){
 function json(res,status,data){res.writeHead(status,{'Content-Type':'application/json; charset=utf-8','Cache-Control':'no-store','X-Content-Type-Options':'nosniff'});res.end(JSON.stringify(data));}
 return async(req,res,getSession)=>{
  const pathname=new URL(req.url,'http://localhost').pathname;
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
   if(!/^application\/json(?:;|$)/i.test(req.headers['content-type']||''))throw fail(415,'فرمت درخواست آپلود معتبر نیست.');
   let size=0;const parts=[];for await(const chunk of req){size+=chunk.length;if(size>BODY_BYTES)throw fail(413,'عکس آماده‌شده بیش از یک مگابایت است. عکس کوچک‌تری انتخاب کنید.');parts.push(chunk);}
   let data;try{data=JSON.parse(Buffer.concat(parts).toString('utf8'));}catch{throw fail(422,'اطلاعات عکس معتبر نیست. دوباره آن را انتخاب کنید.');}
   const match=typeof data?.image==='string'&&/^data:image\/(jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(data.image);
   if(!match)throw fail(422,'فقط عکس JPG، PNG یا WebP قابل آپلود است.');
   const bytes=Buffer.from(match[2],'base64');
   if(bytes.length>IMAGE_BYTES)throw fail(413,'عکس آماده‌شده بیش از یک مگابایت است. عکس کوچک‌تری انتخاب کنید.');
   const type=imageType(bytes);
   if(!type||type.mime!=='image/'+match[1]||bytes.toString('base64')!==match[2])throw fail(422,'محتوای عکس معتبر نیست. فایل اصلی JPG، PNG یا WebP را دوباره انتخاب کنید.');
   const name=createHash('sha256').update(bytes).digest('hex')+'.'+type.extension;
   await fs.mkdir(directory,{recursive:true,mode:0o750});
   const temporary=path.join(directory,'.image-'+randomUUID()+'.tmp');
   try{const file=await fs.open(temporary,'wx',0o640);try{await file.writeFile(bytes);await file.chmod(0o640);await file.sync();}finally{await file.close();}await fs.rename(temporary,path.join(directory,name));}
   finally{await fs.unlink(temporary).catch(e=>{if(e.code!=='ENOENT')throw e;});}
   json(res,201,{image:prefix.slice(1)+name});
  }catch(error){json(res,error.status||503,{error:error.status?error.message:'ذخیره عکس روی سرور انجام نشد. دوباره تلاش کنید؛ عکس‌های قبلی و اطلاعات فرم محفوظ‌اند.'});}
  return true;
 };
}
