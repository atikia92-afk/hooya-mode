import {createHash} from 'node:crypto';
export const receiptLimit=3*1024*1024;
const fail=(message,status=422)=>Object.assign(Error(message),{status});
export function normalizeIban(value){
 const iban=String(value??'').replace(/[\s-]/g,'').replace(/[۰-۹]/g,c=>'۰۱۲۳۴۵۶۷۸۹'.indexOf(c)).replace(/[٠-٩]/g,c=>'٠١٢٣٤٥٦٧٨٩'.indexOf(c)).toUpperCase();
 if(!iban)return '';
 if(!/^IR\d{24}$/.test(iban))throw fail('شماره شبا باید با IR شروع شود و ۲۴ رقم داشته باشد.',400);
 let remainder=0;for(const digit of (iban.slice(4)+iban.slice(0,4)).replace(/[A-Z]/g,c=>String(c.charCodeAt(0)-55)))remainder=(remainder*10+Number(digit))%97;
 if(remainder!==1)throw fail('شماره شبا معتبر نیست؛ رقم‌ها را بررسی کنید.',400);
 return iban;
}
export function validateCard(input){
 const cardNumber=String(input.cardNumber||'').replace(/[\s-]/g,'').replace(/[۰-۹]/g,c=>'۰۱۲۳۴۵۶۷۸۹'.indexOf(c)),holderName=String(input.holderName||'').trim(),bankName=String(input.bankName||'').trim();
 if(typeof input.enabled!=='boolean'||!/^\d{16}$/.test(cardNumber)||holderName.length<3||holderName.length>100||bankName.length<2||bankName.length>60||/[<>\x00-\x1f]/.test(holderName+bankName))throw fail('شماره کارت، نام صاحب کارت و نام بانک را کامل و صحیح وارد کنید.',400);
 return {cardNumber,holderName,bankName,iban:normalizeIban(input.iban),enabled:input.enabled};
}
export function validateReceipt(input){
 if(!input||typeof input.data!=='string'||!['image/jpeg','image/png','image/webp'].includes(input.mime)||input.data.length>Math.ceil(receiptLimit/3)*4||(input.data.length%4!==0||!/^[A-Za-z0-9+/]*={0,2}$/.test(input.data)))throw fail('تصویر رسید معتبر لازم است؛ فرمت JPG، PNG یا WebP و حداکثر ۳ مگابایت.');
 const bytes=Buffer.from(input.data,'base64');let width=0,height=0;
 if(bytes.length<40||bytes.length>receiptLimit||bytes.toString('base64')!==input.data)throw fail('حجم یا ساختار تصویر رسید معتبر نیست.');
 if(input.mime==='image/png'&&bytes.subarray(0,8).equals(Buffer.from([137,80,78,71,13,10,26,10]))&&bytes.toString('ascii',12,16)==='IHDR'&&bytes.subarray(-8,-4).toString()==='IEND'){
  width=bytes.readUInt32BE(16);height=bytes.readUInt32BE(20);
 }else if(input.mime==='image/jpeg'&&bytes[0]===255&&bytes[1]===216&&bytes[bytes.length-2]===255&&bytes[bytes.length-1]===217){
  for(let p=2;p+8<bytes.length;){if(bytes[p++]!==255)break;while(bytes[p]===255)p++;const marker=bytes[p++];if(marker===218||marker===217)break;if(marker===1||marker>=208&&marker<=215)continue;const length=bytes.readUInt16BE(p);if(length<2||p+length>bytes.length)break;if([192,193,194,195,197,198,199,201,202,203,205,206,207].includes(marker)){height=bytes.readUInt16BE(p+3);width=bytes.readUInt16BE(p+5);break;}p+=length;}
 }else if(input.mime==='image/webp'&&bytes.toString('ascii',0,4)==='RIFF'&&bytes.toString('ascii',8,12)==='WEBP'&&bytes.readUInt32LE(4)+8===bytes.length){
  const kind=bytes.toString('ascii',12,16);
  if(kind==='VP8X'){width=1+bytes.readUIntLE(24,3);height=1+bytes.readUIntLE(27,3);}
  else if(kind==='VP8 '&&bytes[23]===157&&bytes[24]===1&&bytes[25]===42){width=bytes.readUInt16LE(26)&16383;height=bytes.readUInt16LE(28)&16383;}
  else if(kind==='VP8L'&&bytes[20]===47){width=1+(((bytes[22]&63)<<8)|bytes[21]);height=1+(((bytes[24]&15)<<10)|(bytes[23]<<2)|((bytes[22]&192)>>6));}
 }
 if(width<100||height<100||width>12000||height>12000||width*height>48000000)throw fail('تصویر رسید خوانا نیست یا ابعاد آن بیش از حد مجاز است.');
 return {data:input.data,mime:input.mime,size:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};
}
export const selection=items=>Array.isArray(items)?items.map(line=>({id:line?.id,size:line?.size,mode:line?.mode,qty:line?.qty})):[];
