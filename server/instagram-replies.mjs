import H from '../docs/catalog.js';

const digits='۰۱۲۳۴۵۶۷۸۹٠١٢٣٤٥٦٧٨٩';
const words=text=>H.normalize(text.normalize('NFKC')).replace(/[۰-۹٠-٩]/g,d=>digits.indexOf(d)%10)
 .replace(/[ـ\u200d]/g,'').replace(/[^\p{L}\p{N}]+/gu,' ').trim();

export function keywordsFor(input){
 if(typeof input!=='string'||input.length>400)return [];
 const list=[...new Set(input.split(/[,\n،]/).map(item=>item.trim()).filter(Boolean))];
 return list.length<=20&&list.every(term=>term.length<=40&&words(term))?list:[];
}

export function matchesComment(text,keywords){
 if(typeof text!=='string'||!text||text.length>8192)return false;
 const sentence=' '+words(text.replace(/@[\w.]+/g,' '))+' ';
 return keywords.some(term=>sentence.includes(' '+words(term)+' '));
}

// Keep only the canonical post link. Never fetch a URL supplied by an administrator.
export function postLink(input){
 if(typeof input!=='string')return null;
 const match=/^https:\/\/(?:www\.)?instagram\.com\/(?:[\w.]{1,30}\/)?(p|reel|tv)\/([\w-]{4,40})\/?(?:[?#]\S*)?$/.exec(input.trim());
 return match?{code:match[2],url:'https://www.instagram.com/'+match[1]+'/'+match[2]+'/'}:null;
}

export function productReply(p){
 if(p?.status!=='published'||!/^[a-z0-9-]{1,80}$/.test(p.id))return null;
 const link='https://hooyamode.ir/product.html?product='+encodeURIComponent(p.id);
 const lines=['سلام، به هویا خوش اومدی 🤍',p.name.trim()];
 const stock=size=>p.sizeStock?.[size]??(p.stock===0?0:null);
 const ready=p.sizes.filter(size=>stock(size)>0);
 const unknown=p.sizes.filter(size=>stock(size)===null);
 const sizes=list=>list.map(H.sizeLabel).join('، ');
 if(Number.isSafeInteger(p.price)&&p.price>=0)lines.push('قیمت '+H.number(p.price)+' تومان');
 else lines.push('برای استعلام قیمت، همین‌جا پیام بده.');
 if(ready.length)lines.push('آماده ارسال در '+sizes(ready));
 if(ready.length&&p.dispatchDays)lines.push('آماده‌سازی برای ارسال در '+H.number(p.dispatchDays)+' روز کاری');
 if(unknown.length)lines.push('موجودی '+sizes(unknown)+' نیاز به بررسی داره.');
 if(p.madeToOrder){
  lines.push('امکان دوخت سفارشی برای '+sizes(p.sizes)+(p.productionDays?' در '+H.number(p.productionDays)+' روز کاری':''));
 }else if(!ready.length&&!unknown.length)lines.push('این مدل فعلاً ناموجوده.');
 const fabric=p.details?.fabric?.trim();
 if(fabric&&fabric.length<=100)lines.push('جنس پارچه '+fabric);
 lines.push('',ready.length||p.madeToOrder?'راهنمای سایز و خرید':'مشخصات و راهنمای سایز',link);
 return lines.join('\n');
}

const numeric=value=>typeof value==='string'&&/^\d{1,32}$/.test(value);
// Never round Meta IDs in a JS number. The Graph API provides them as strings.
export function* commentEvents(payload,account){
 for(const envelope of Array.isArray(payload)?payload:[payload]){
  if(envelope?.object!=='instagram'||!Array.isArray(envelope.entry))continue;
  for(const entry of envelope.entry){
   if(entry?.id!==account.id)continue;
   const at=Number(entry.time);
   for(const change of Array.isArray(entry.changes)?entry.changes:[entry]){
    if(change?.field!=='comments')continue;
    for(const value of Array.isArray(change.value)?change.value:[change.value]){
     if(!numeric(value?.id)||!numeric(value.media?.id)||!numeric(value.from?.id)||value.parent_id)continue;
     if(value.from.id===account.id||String(value.from.username||'').toLowerCase()===account.username)continue;
     if(value.media.media_product_type&&!['FEED','REELS'].includes(value.media.media_product_type))continue;
     yield {at:at<1e12?at*1000:at,comment:value.id,media:value.media.id,actor:value.from.id,text:value.text};
    }
   }
  }
 }
}
