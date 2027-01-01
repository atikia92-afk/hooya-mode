'use strict';
(()=>{
 const by=id=>document.getElementById(id);
 const csrf=document.querySelector('input[name=csrf]').value;
 const count=value=>new Intl.NumberFormat('fa-IR').format(value);
 const when=value=>new Date(value).toLocaleString('fa-IR',{dateStyle:'short',timeStyle:'short'});
 const loaded=new Map();
 const defaults='قیمت، قیمتش، چنده، خرید';
 let state,editing=null,cursor='',busy=false,noticeTimer;
 function notice(message='',error=false){
  clearTimeout(noticeTimer);
  by('notice').textContent=message;
  by('notice').classList.toggle('error',error);
  if(message)noticeTimer=setTimeout(()=>notice(),error?9000:4500);
 }
 async function api(action,data={}){
  let response;
  try{
   response=await fetch('/admin/api/instagram',{
    method:action?'POST':'GET',cache:'no-store',credentials:'same-origin',
    ...(action?{headers:{'Content-Type':'application/json','X-CSRF-Token':csrf},
     body:JSON.stringify({action,revision:state.revision,...data})}:{}),
    signal:AbortSignal.timeout(14000)
   });
  }catch{throw Error('ارتباط با هویا برقرار نشد. قبل از تکرار، وضعیت رو بررسی کن.');}
  if(response.status===401){location.assign('/admin/login');throw Error('ورود دوباره لازمه.');}
  const result=await response.json().catch(()=>({message:'پاسخ سرور معتبر نیست.'}));
  if(!response.ok)throw Error(result.message||'درخواست انجام نشد.');
  return result;
 }
 async function run(task){
  if(busy)return;
  busy=true;
  document.querySelector('main').setAttribute('aria-busy','true');
  notice('در حال بررسی…');
  try{notice(await task());}catch(e){notice(e.message,true);}
  finally{busy=false;document.querySelector('main').removeAttribute('aria-busy');}
 }
 const click=(id,task)=>by(id).addEventListener('click',()=>run(task));
 const submit=(id,task)=>by(id).addEventListener('submit',event=>{event.preventDefault();run(task);});
 function preview(){
  const product=state.products.find(p=>p.id===by('product').value);
  by('sample').textContent=by('comment').value;
  by('reply').textContent=product?.reply||'برای دیدن دایرکت، محصول منتشرشده رو انتخاب کن.';
  by('reply').hidden=false;
  by('match').textContent='برای امتحان کلمه‌ها، کامنت رو تغییر بده و آزمایش رو بزن.';
 }
 function linkStatus(){
  const linked=!!editing?.linked||loaded.has(by('url').value.trim().split(/[?#]/)[0]);
  by('active-label').hidden=!linked;
  if(!linked)by('active').checked=false;
  by('save').textContent=linked?'ذخیره تنظیمات پست':'ذخیره پیش‌نویس';
  by('link-help').textContent=linked?'این پست در پیج هویا پیدا شد.':
   state.username?'برای فعال‌سازی، همین پست رو از فهرست پیج انتخاب کن.':'قبل از اتصال پیج، لینک رو به‌عنوان پیش‌نویس ذخیره کن.';
 }
 function edit(rule){
  editing=rule||null;
  by('edit-title').textContent=rule?'ویرایش پست':'پست جدید';
  by('reset').hidden=!rule;
  by('url').readOnly=!!rule;
  by('url').value=rule?.url||'';
  by('posts').value='';
  by('product').value=rule?.productId||state.products[0]?.id||'';
  by('keywords').value=rule?.keywords.join('، ')||defaults;
  by('public').checked=!!rule?.publicReply;
  by('public-text').hidden=!rule?.publicReply;
  by('active').checked=!!rule?.active;
  linkStatus();preview();
 }
 function element(tag,text,css){
  const node=document.createElement(tag);
  if(css)node.className=css;
  node.textContent=text;
  return node;
 }
 function renderRules(){
  by('rules').replaceChildren();
  for(const rule of state.rules){
   const product=state.products.find(p=>p.id===rule.productId);
   const entry=element('article','','entry'),info=element('div',''),tools=element('div','','tools');
   const phase=!product?'خارج از ویترین':!rule.linked?'پیش‌نویس':!rule.active?'غیرفعال':state.enabled?'فعال':'آماده ارسال';
   const link=element('a','مشاهده پست');
   link.href=rule.url;link.target='_blank';link.rel='noopener noreferrer';
   info.append(element('h3',(product?.name||'محصول منتشرنشده')+' · '+phase),link,element('span',rule.keywords.join('، ')));
   const stats=rule.stats;
   info.append(element('p',[[stats.matched,'درخواست'],[stats.sent,'ارسال موفق'],[stats.failed,'ناموفق'],
    [stats.unconfirmed,'تأییدنشده'],[stats.publicFailed,'پاسخ عمومی ناموفق']].filter(([n],i)=>i<3||n)
    .map(([n,title])=>count(n)+' '+title).join('  ·  ')));
   if(rule.issue)info.append(element('small',rule.issue,'danger'));
   const change=element('button','ویرایش','quiet'),remove=element('button','حذف','quiet danger');
   change.onclick=()=>{if(!busy){edit(rule);by('product').focus();}};
   remove.onclick=()=>run(async()=>{
    if(!confirm('تنظیمات و گزارش این پست حذف بشه؟ خود پست در اینستاگرام باقی می‌مونه.'))return;
    await api('remove',{code:rule.code});await refresh(true);return 'تنظیمات این پست حذف شد.';
   });
   tools.append(change,remove);entry.append(info,tools);by('rules').append(entry);
  }
 }
 async function refresh(reset=false){
  const oldId=by('product').value,first=!state;
  state=await api();
  by('dashboard').hidden=false;
  by('toggle').textContent=state.enabled?'توقف ارسال':'روشن کردن ارسال';
  by('toggle').disabled=!state.enabled&&(!state.username||!state.rules.some(r=>r.active&&state.products.some(p=>p.id===r.productId)));
  by('account').textContent=state.enabled?'ارسال روشنه':state.username?'متصل، ارسال خاموشه':'هنوز متصل نیست';
  by('account').classList.toggle('on',!!state.username);
  by('setup-label').textContent=state.username?'تنظیمات اتصال':'اتصال پیج';
  by('issue').textContent=state.issue;
  by('verified').textContent=state.verified?'آدرس تأیید شد':state.waiting?'منتظر تأیید متا':'هنوز تأیید نشده';
  by('generate').hidden=!!state.username;
  by('generate').textContent=state.waiting?'ساخت کد تازه':'ساخت کد تأیید';
  by('link').disabled=!state.verified;
  by('link').textContent=state.username?'جایگزینی کلیدها':'اتصال به اینستاگرام';
  by('disconnect').hidden=!state.username;
  by('select-post').hidden=!state.username;
  if(state.verified||!state.waiting){by('verification').hidden=true;by('verifier').value='';}
  if(!state.username){loaded.clear();by('post-picker').hidden=true;by('more').hidden=true;}
  by('activity').textContent=(state.rules.length?count(state.rules.length)+' پست ثبت‌شده':'هنوز پستی ذخیره نکردی.')+
   (state.lastEvent?' · آخرین کامنت پیج '+when(state.lastEvent):'')+(state.pending?' · '+count(state.pending)+' پیام در صف':'');
  if(state.username&&!state.enabled&&!state.lastEvent)by('activity').textContent+=' برای تست اتصال، با حساب دیگری کامنت بذار و گزارش رو تازه کن. زمان دریافت کامنت اینجا نمایش داده می‌شه.';
  by('product').replaceChildren(...state.products.map(p=>new Option(p.name+(p.sku?' — '+p.sku:''),p.id)));
  if(first||reset)edit(null);
  else{
   by('product').value=oldId;
   if(editing)editing=state.rules.find(r=>r.code===editing.code)||null;
   linkStatus();preview();
  }
  renderRules();
 }
 async function copy(id){
  const field=by(id);
  try{await navigator.clipboard.writeText(field.value);return 'کپی شد.';}
  catch{field.focus();field.select();return 'متن انتخاب شد. گزینه کپی رو بزن.';}
 }
 click('copy-url',()=>copy('hook'));
 click('copy-token',()=>copy('verifier'));
 click('generate',async()=>{
  if(state.waiting&&!confirm('کد قبلی از اعتبار می‌افته. کد تازه ساخته بشه؟'))return;
  const result=await api('verify');
  state.revision=result.revision;state.waiting=true;state.verified=false;
  by('verifier').value=result.verification;by('verification').hidden=false;
  by('generate').textContent='ساخت کد تازه';by('verified').textContent='منتظر تأیید متا';by('link').disabled=true;
  return 'کد رو در قسمت Verify Token متا وارد کن و بعد بررسی وضعیت رو بزن.';
 });
 click('check',async()=>{await refresh();return state.verified?'متا آدرس رو تأیید کرده.':'متا هنوز آدرس رو تأیید نکرده.';});
 submit('connect',async()=>{
  if(state.username&&!confirm('با جایگزینی کلیدها ارسال متوقف می‌شه. ادامه می‌دی؟'))return;
  try{await api('connect',{secret:by('secret').value,token:by('token').value});}
  finally{by('token').value='';by('secret').value='';}
  await refresh(true);by('setup').open=false;
  return 'پیج وصل شد. حالا از فهرست پیج، پست موردنظرت رو انتخاب کن.';
 });
 click('disconnect',async()=>{
  if(!confirm('ارسال متوقف و کلیدهای پیج از هویا حذف می‌شن. دسترسی خود اپ رو هم می‌تونی از متا برداری. ادامه می‌دی؟'))return;
  await api('disconnect');await refresh(true);return 'اتصال هویا قطع شد. پست‌ها به پیش‌نویس برگشتن.';
 });
 click('toggle',async()=>{
  const active=state.enabled;
  if(!active&&!confirm('برای کامنت‌های جدید روی پست‌های فعال، دایرکت واقعی ارسال بشه؟ پاسخ عمومی فقط برای پست‌هایی که انتخاب کردی ارسال می‌شه.'))return;
  await api(active?'pause':'enable');await refresh();return active?'ارسال متوقف و صف خالی شد.':'ارسال روشن شد.';
 });
 async function posts(more){
  const page=await api('media',{cursor:more?cursor:''});
  if(!more)loaded.clear();
  for(const post of page.posts)loaded.set(post.url,post);
  cursor=page.cursor;
  by('posts').replaceChildren(new Option('انتخاب پست یا ریل',''),...[...loaded.values()].map(p=>new Option((p.label||'پست')+' · '+p.url.split('/').at(-2),p.url)));
  by('post-picker').hidden=!loaded.size;by('more').hidden=!cursor;linkStatus();
  return loaded.size?'پست رو از فهرست انتخاب کن.':'پستی پیدا نشد.';
 }
 click('load',()=>posts(false));click('more',()=>posts(true));
 by('posts').onchange=()=>{
  const url=by('posts').value;
  if(!url)return;
  const existing=state.rules.find(rule=>rule.code===url.split('/').at(-2));
  if(existing)edit(existing);
  else if(editing){notice('برای انتخاب پست جدید، اول از ویرایش خارج شو.',true);by('posts').value='';return;}
  by('url').value=url;linkStatus();
 };
 by('url').oninput=linkStatus;
 by('public').onchange=()=>by('public-text').hidden=!by('public').checked;
 by('reset').onclick=()=>edit(null);
 for(const id of ['product','comment','keywords'])by(id).oninput=preview;
 const formData=()=>({productId:by('product').value,keywords:by('keywords').value});
 submit('rule',async()=>{
  const active=by('active').checked;
  if(state.enabled&&active&&!confirm('ارسال واقعی برای این پست با تنظیمات جدید فعال بشه؟'))return;
  await api('save',{...formData(),url:by('url').value,active,publicReply:by('public').checked,edit:editing?.code||''});
  await refresh(true);
  return active?(state.enabled?'پست فعال شد.':'پست آماده است. ارسال کلی هنوز خاموشه.'):'پست ذخیره شد. ارسال برای این پست خاموشه.';
 });
 submit('test',async()=>{
  const result=await api('preview',{...formData(),comment:by('comment').value});
  by('reply').hidden=!result.matched;by('reply').textContent=result.reply;
  by('match').textContent=result.matched?'کلمه پیدا شد. این پیش‌نمایش پیام مشتریه.':'این کامنت شامل کلمه‌های انتخابی نیست و پاسخی نمی‌گیره.';
  return 'آزمایش انجام شد. پیامی ارسال نشد.';
 });
 click('reload',async()=>{await refresh();return 'گزارش به‌روز شد.';});
 run(()=>refresh());
})();
