import {createHash,createHmac,randomBytes,timingSafeEqual} from 'node:crypto';
import {commentEvents,keywordsFor,matchesComment,postLink,productReply} from './instagram-replies.mjs';
import {createInstagramClient,validToken} from './instagram-meta.mjs';

const day=86400000;
const hash=text=>createHash('sha256').update(text).digest('hex');
const mac=(secret,text)=>createHmac('sha256',secret).update(text).digest('hex');
const equal=(a,b)=>typeof b==='string'&&Buffer.byteLength(a)===Buffer.byteLength(b)&&timingSafeEqual(Buffer.from(a),Buffer.from(b));
const fail=(status,message)=>Object.assign(Error(message),{publicMessage:message,status});
const issues={
 token:'مجوز اینستاگرام منقضی شده. توکن جدید بگیر و دوباره وصل شو.',
 limit:'محدودیت موقت درخواست‌ها در اینستاگرام. کمی بعد دوباره بررسی کن.',
 permission:'دسترسی مدیریت کامنت و پاسخ خصوصی را در متا بررسی کن.',
 rejected:'متا این درخواست را نپذیرفت. وضعیت پیج و مجوزهای اپ را بررسی کن.',
 account:'این توکن متعلق به پیج هویا نیست. هنگام ورود به اینستاگرام، حساب hooya.mode را انتخاب کن.',
 network:'پاسخ قطعی از اینستاگرام دریافت نشد. اتصال سرور به متا را بررسی کن.',
 catalog:'خواندن محصول از سایت ممکن نشد.',
 missing:'این محصول دیگر در ویترین سایت نیست.',
 expired:'مهلت پاسخ به این کامنت گذشته است.',
 pending:'نتیجه ارسال قبلی مشخص نیست. برای جلوگیری از تکرار، دوباره ارسال نشد.',
 public:'دایرکت ارسال شد اما پاسخ عمومی تأیید نشد.'
};
const reason=error=>Object.hasOwn(issues,error?.reason)?error.reason:'network';
const blankStats=()=>({matched:0,sent:0,failed:0,publicFailed:0,unconfirmed:0});
const findRule=(state,code)=>state.rules.find(rule=>rule.code===code);

async function readBody(req,max){
 if(!/^application\/json(?:\s*;|$)/i.test(req.headers['content-type']||''))throw fail(415,'فرمت درخواست معتبر نیست.');
 const chunks=[];let size=0;
 for await(const chunk of req){
  size+=chunk.length;
  if(size>max)throw fail(413,'حجم درخواست بیش از حد مجاز است.');
  chunks.push(chunk);
 }
 return Buffer.concat(chunks);
}
function parse(raw){
 try{return JSON.parse(raw.toString('utf8'));}catch{throw fail(400,'درخواست معتبر نیست.');}
}
function respond(res,status,body){
 const json=typeof body!=='string';
 res.writeHead(status,{'Content-Type':json?'application/json; charset=utf-8':'text/plain; charset=utf-8',
  'Cache-Control':'no-store, no-transform','X-Content-Type-Options':'nosniff','Referrer-Policy':'no-referrer','X-Robots-Tag':'noindex, nofollow'});
 res.end(json?JSON.stringify(body):body);
}

export function createInstagram({store,readCatalog,client=createInstagramClient(),now=Date.now}){
 const knownPosts=new Map();
 let timer,worker,checking=false;
 const products=async()=>(await readCatalog()).products.filter(p=>p.status==='published');
 async function status(){
  const [state,list]=await Promise.all([store.read(),products()]);
  return {
   revision:state.revision,enabled:!!state.enabledAt,username:state.account?.username||null,
   verified:!!state.verified,waiting:!!state.verifier,lastEvent:state.lastEvent||null,
   issue:issues[state.problem]||'',pending:state.pending.length,
   products:list.map(p=>({id:p.id,name:p.name,sku:p.sku,reply:productReply(p)})),
   rules:state.rules.map(({code,url,keywords,productId,publicReply,active,mediaId,stats,lastIssue})=>({
    code,url,keywords,productId,publicReply,active,linked:!!mediaId,stats,issue:issues[lastIssue]||''
   }))
  };
 }

 async function configure(input){
  const state=await store.read(),action=input?.action;
  if(action==='preview'){
   const keywords=keywordsFor(input.keywords);
   if(!keywords.length)throw fail(422,'بین ۱ تا ۲۰ کلمه یا عبارت کوتاه وارد کن.');
   const p=(await products()).find(item=>item.id===input.productId);
   if(!p)throw fail(422,'یکی از محصولات منتشرشده را انتخاب کن.');
   return {matched:matchesComment(input.comment,keywords),reply:productReply(p)};
  }
  if(action==='media'){
   if(!state.account)throw fail(409,'اول پیج را وصل کن.');
   if(input.cursor&&(typeof input.cursor!=='string'||input.cursor.length>2048))throw fail(422,'نشانی صفحه معتبر نیست.');
   let page;
   try{page=await client.media(state.account,input.cursor);}catch(e){throw fail(502,issues[reason(e)]);}
   for(const post of page.posts){
    knownPosts.set(post.code,{account:state.account.id,id:post.mediaId});
    if(knownPosts.size>2000)knownPosts.delete(knownPosts.keys().next().value);
   }
   return {posts:page.posts.map(({url,label})=>({url,label})),cursor:page.cursor};
  }
  // Compare versions before network side effects, then again at commit time.
  function check(current){
   if(input?.revision!==current.revision)throw fail(409,'تنظیمات تغییر کرده. صفحه را دوباره بارگذاری کن.');
  }
  check(state);
  let account,product,verification;
  if(action==='connect'){
   if(!state.verified)throw fail(409,'اول نشانی وب‌هوک را در متا تأیید کن.');
   const token=String(input.token||'').trim(),secret=String(input.secret||'').trim();
   if(!validToken(token)||!/^[a-f0-9]{32}$/i.test(secret))throw fail(422,'App Secret و توکن بلندمدت پیج را بررسی کن.');
   try{account=await client.connect(token,'hooya.mode');}catch(e){throw fail(502,issues[reason(e)]);}
   account.secret=secret;
  }
  if(action==='save'){
   product=(await products()).find(p=>p.id===input.productId);
   if(!product)throw fail(422,'یکی از محصولات منتشرشده را انتخاب کن.');
  }
  await store.update(current=>{
   check(current);
   switch(action){
    case 'verify':{
     if(current.account)throw fail(409,'برای تغییر وب‌هوک ابتدا اتصال محلی را قطع کن.');
     verification=randomBytes(32).toString('hex');
     current.verifier=hash(verification);current.verified=false;
     break;
    }
    case 'connect':
     if(current.account&&current.account.id!==account.id)throw fail(409,'شناسهٔ پیج تغییر کرده. ابتدا اتصال قبلی را قطع کن.');
     current.account=account;current.refreshAt=now()+day*30;current.problem=null;
     current.enabledAt=0;current.pending=[];current.lastEvent=null;
     break;
    case 'disconnect':
     current.account=null;current.enabledAt=0;current.verified=false;current.verifier=null;
     current.lastEvent=null;current.problem=null;current.pending=[];knownPosts.clear();
     for(const rule of current.rules){rule.active=false;rule.mediaId=null;}
     break;
    case 'save':{
     const link=postLink(input.url),keywords=keywordsFor(input.keywords);
     if(!link)throw fail(422,'لینک مستقیم پست یا ریل را از اینستاگرام وارد کن.');
     if(!keywords.length)throw fail(422,'بین ۱ تا ۲۰ عبارت تا ۴۰ حرف وارد کن و با ویرگول جدا کن.');
     const old=findRule(current,link.code);
     if((old?.code||'')!==(input.edit||''))throw fail(409,'برای تغییر پست ثبت‌شده، ویرایش همان ردیف را بزن.');
     if(!old&&current.rules.length>=500)throw fail(409,'حداکثر ۵۰۰ پست قابل تنظیم است.');
     const known=knownPosts.get(link.code);
     const mediaId=old?.mediaId||(known&&known.account===current.account?.id?known.id:null);
     if(input.active&&!mediaId)throw fail(409,'برای فعال‌سازی، پست را از فهرست پیج انتخاب کن.');
     const rule={...link,mediaId,productId:product.id,keywords,active:input.active===true,
      publicReply:input.publicReply===true,updated:now(),stats:old?.stats||blankStats(),lastIssue:old?.lastIssue||null};
     if(old)Object.assign(old,rule);else current.rules.unshift(rule);
     current.pending=current.pending.filter(job=>job.code!==link.code);
     break;
    }
    case 'remove':
     current.rules=current.rules.filter(rule=>rule.code!==input.code);
     current.pending=current.pending.filter(job=>job.code!==input.code);
     break;
    case 'enable':
     if(!current.account||!current.verified||current.problem==='token'||!current.rules.some(r=>r.active&&r.mediaId))
      throw fail(409,'ابتدا اتصال پیج و یک پست فعال را آماده کن.');
     current.enabledAt=now();
     break;
    case 'pause':
     current.enabledAt=0;current.pending=[];
     break;
    default:throw fail(400,'عملیات معتبر نیست.');
   }
   current.revision++;
  });
  return verification?{verification,revision:state.revision+1}:{saved:true};
 }

 async function webhook(req,res,url){
  if(req.method==='GET'){
   const query=url.searchParams,challenge=query.get('hub.challenge');
   if(query.get('hub.mode')!=='subscribe'||!challenge||!/^[\w-]{1,128}$/.test(challenge))throw fail(403,'');
   await store.update(state=>{
    if(!state.verifier||!equal(state.verifier,hash(query.get('hub.verify_token')||'')))throw fail(403,'');
    state.verified=true;
   });
   respond(res,200,challenge);
   return;
  }
  if(req.method!=='POST')throw fail(405,'');
  const signature=req.headers['x-hub-signature-256'];
  if(!/^sha256=[0-9a-f]{64}$/.test(signature))throw fail(403,'');
  const signingKey=await store.read(state=>state.account?.secret);
  if(!signingKey)throw fail(403,'');
  const raw=await readBody(req,1024*1024);
  if(!equal('sha256='+mac(signingKey,raw),signature))throw fail(403,'');
  await store.update(state=>{
   const account=state.account;
   if(account?.secret!==signingKey)throw fail(403,'');
   const stamp=now(),payload=parse(raw);
   let changed=false;
   for(const event of commentEvents(payload,account)){
    if(!Number.isSafeInteger(event.at)||event.at<stamp-7*day||event.at>stamp+300000)continue;
    if(!changed){
     state.lastEvent=stamp;changed=true;
     for(const [key,until] of Object.entries(state.seen))if(until<stamp)delete state.seen[key];
    }
    if(!state.enabledAt)continue;
    const rule=state.rules.find(r=>r.active&&r.mediaId===event.media);
    if(!rule||event.at+999<Math.max(state.enabledAt,rule.updated)||!matchesComment(event.text,rule.keywords))continue;
    const comment=hash('comment/'+event.comment),actor=mac(account.secret,event.media+'/'+event.actor);
    if(state.seen[comment]||state.seen[actor])continue;
    if(state.pending.length>=1500)throw fail(503,'');
    state.seen[comment]=stamp+8*day;
    state.seen[actor]=stamp+day;
    rule.stats.matched++;
    state.pending.push({code:rule.code,comment:event.comment,at:event.at});
   }
   return changed;
  });
  // The queue is durable before acknowledgement. No Graph call blocks Meta.
  respond(res,200,'OK');
  kick();
 }

 async function consume(){
  for(;;){
   if(!await store.read(state=>!!(state.account&&state.enabledAt&&state.pending.length)))return;
   let catalog;
   try{catalog=await products();}catch{ /* No fallback to a stale price. */ }
   const job=await store.update(state=>{
    if(!state.account||!state.enabledAt||!state.pending.length)return false;
    const item=state.pending.shift(),rule=findRule(state,item.code);
    if(!rule?.active)return null;
    const reply=productReply(catalog?.find(p=>p.id===rule.productId));
    if(!reply||item.at<now()-7*day){
     rule.lastIssue=reply?'expired':catalog?'missing':'catalog';rule.stats.failed++;
     return null;
    }
    // Reserve once before dispatch. A crash or an ambiguous delivery must not
    // cause another message, even after restarting or replaying the webhook.
    rule.stats.unconfirmed++;rule.lastIssue='pending';
    return {...item,reply,account:state.account,publicReply:rule.publicReply,updated:rule.updated};
   });
   if(!job)continue;
   let failure,publicFailure=false;
   try{await client.send(job.account,job.comment,job.reply);}catch(e){failure=reason(e);}
   if(!failure&&job.publicReply){
    const stillActive=await store.read(state=>{
     const rule=findRule(state,job.code);
     return state.enabledAt&&state.account?.id===job.account.id&&rule?.active&&rule.publicReply&&rule.updated===job.updated;
    });
    if(stillActive){
     try{await client.reply(job.account,job.comment);}catch{publicFailure=true;}
    }
   }
   await store.update(state=>{
    const rule=findRule(state,job.code);
    if(!rule||!rule.stats.unconfirmed)return false;
    if(failure!=='network'){
     rule.stats.unconfirmed--;
     rule.stats[failure?'failed':'sent']++;
    }
    if(publicFailure)rule.stats.publicFailed++;
    rule.lastIssue=failure||(publicFailure?'public':null);
    if(failure==='token'&&state.account?.token===job.account.token){
     state.problem='token';state.enabledAt=0;state.pending=[];state.revision++;
    }
   });
  }
 }
 function kick(){
  if(!worker)worker=consume().catch(()=>{}).finally(()=>{worker=null;});
  return worker;
 }
 async function maintain(){
  if(checking)return;
  checking=true;
  try{
   const {account,refreshAt}=await store.read(({account,refreshAt})=>({account,refreshAt}));
   if(!account||refreshAt>now())return;
   let token,failure;
   try{token=await client.refresh(account);}catch(e){failure=reason(e);}
   await store.update(state=>{
    if(state.account?.token!==account.token)return false;
    state.refreshAt=now()+(failure?6*3600000:30*day);
    state.problem=failure||null;
    if(token)state.account.token=token;
    if(failure==='token'){state.enabledAt=0;state.pending=[];state.revision++;}
   });
  }finally{checking=false;}
 }
 async function handle(req,res,getSession){
  const url=new URL(req.url,'http://localhost'),hook=url.pathname==='/admin/instagram/webhook';
  if(!hook&&url.pathname!=='/admin/api/instagram')return false;
  try{
   if(hook)await webhook(req,res,url);
   else{
    const session=getSession(req);
    if(!session)throw fail(401,'دوباره وارد پنل شو.');
    if(req.method==='GET')respond(res,200,await status());
    else if(req.method==='POST'){
     if(req.headers.origin!=='https://hooyamode.ir'||!equal(session.csrf,req.headers['x-csrf-token']))throw fail(403,'صفحه را دوباره باز کن.');
     respond(res,200,await configure(parse(await readBody(req,16384))));
    }else throw fail(405,'روش درخواست معتبر نیست.');
   }
  }catch(error){
   if(!res.headersSent)respond(res,error.status||503,hook?'':{message:error.publicMessage||'سرویس اینستاگرام در دسترس نیست.'});
  }
  return true;
 }
 function tick(){kick();maintain().catch(()=>{});}
 return {handle,drain:kick,maintain,start(){tick();timer=setInterval(tick,30000);timer.unref();},stop(){clearInterval(timer);}};
}
