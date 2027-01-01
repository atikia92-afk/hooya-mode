import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createHmac,randomBytes} from 'node:crypto';
import {createAdminServer,passwordRecord} from '../server/admin-server.mjs';
import {createInstagramStore} from '../server/instagram-store.mjs';
import {createInstagram} from '../server/instagram.mjs';
import {createInstagramClient} from '../server/instagram-meta.mjs';
import {keywordsFor,matchesComment,postLink,productReply} from '../server/instagram-replies.mjs';

const day=86400000;
const product={id:'horse-tishter',status:'published',name:'وست اسب تیشتر',sku:'HYA-001',sizes:['S','M','L'],sizeStock:{S:1,M:0,L:null},price:14800000,details:{fabric:'فوتر'}};
const url='https://www.instagram.com/reel/CODE_1/',mediaId='17900000000000001';
const rule={url,productId:product.id,keywords:'قیمت، ۱',active:true,publicReply:false};
const igId='17800000000000001';
const path='/admin/api/instagram',hook='/admin/instagram/webhook';
const credentials=await passwordRecord('HooyaTest','test-only-not-a-real-user');
const secret=randomBytes(16).toString('hex'),token=randomBytes(42).toString('hex'),key=randomBytes(48).toString('hex');
const signed=raw=>'sha256='+createHmac('sha256',secret).update(raw).digest('hex');

test('Persian and Arabic variants, separate numeric codes, phrase boundaries and safe permalinks',()=>{
 const keywords=keywordsFor('قیمت، ۱, كی موجود\nخرید');
 for(const s of ['قِيمَت؟','قیمت💚','۱','1','١','کی موجود میشه؟','من خـرید می‌کنم'])assert.equal(matchesComment(s,keywords),true,s);
 for(const s of ['@1','قیمتش','بی‌قیمت','۲۱','11',null,'😃'])assert.equal(matchesComment(s,keywords),false,s);
 for(const s of ['!','',null,Array(23).fill(1).map((_,i)=>i).join(',')])assert.deepEqual(keywordsFor(s),[]);
 assert.deepEqual(postLink(url+'?igsh=abc'),{url,code:'CODE_1'});
 assert.equal(postLink('https://instagram.com/hooya.mode/p/CODE_1/').code,'CODE_1');
 for(const s of ['https://instagram.com.example.com/p/abcd/','http://instagram.com/p/abcd/','javascript:alert(1)','https://instagram.com/stories/abcd'])assert.equal(postLink(s),null);
});
test('only a published product produces a message, with accurate stock and no invented price',()=>{
 const reply=productReply(product);
 assert.match(reply,/۱۴٬۸۰۰٬۰۰۰ تومان/);assert.match(reply,/آماده ارسال در S/);
 assert.match(reply,/موجودی L نیاز/);assert.doesNotMatch(reply,/M/);assert.match(reply,/فوتر/);
 assert.ok(reply.endsWith('https://hooyamode.ir/product.html?product=horse-tishter'));
 for(const status of ['archived','draft'])assert.equal(productReply({...product,status}),null);
 const sold={...product,sizes:['Free'],sizeStock:{Free:0},price:null};
 assert.match(productReply(sold),/ناموجود/);assert.doesNotMatch(productReply(sold),/تومان/);
 assert.match(productReply({...sold,madeToOrder:true,productionDays:12}),/دوخت سفارشی برای فری سایز در ۱۲ روز کاری/);
});

async function setup(t){
 let clock=Date.parse('2026-12-01T11:00:00Z'),live=[structuredClone(product)],cookie='',csrf='';
 const directory=await mkdtemp(join(tmpdir(),'hooya-instagram-'));
 const calls=[],failures=new Map();
 const client=createInstagramClient(async(address,options)=>{
  const target=new URL(address),route=target.pathname.split('/').at(-1);
  assert.equal(target.origin,'https://graph.instagram.com');
  assert.equal(options.redirect,'error');
  if(route!=='refresh_access_token'){
   assert.ok(options.headers.Authorization.startsWith('Bearer '));assert.equal(target.searchParams.has('access_token'),false);
  }
  calls.push({route,query:target.searchParams,body:options.body?JSON.parse(options.body):null});
  if(failures.has(route))return failures.get(route)();
  if(route==='me')return Response.json({user_id:igId,username:'hooya.mode'});
  if(route==='subscribed_apps')return Response.json({success:true});
  if(route==='media')return Response.json({data:[{id:mediaId,permalink:url,caption:'مدل جدید'}],paging:{next:'https://example.org/?access_token='+token,cursors:{after:'abc'}}});
  if(route==='messages')return Response.json({recipient_id:'101',message_id:'123'});
  if(route==='replies')return Response.json({id:'9999'});
  if(route==='refresh_access_token')return Response.json({access_token:token+'2',expires_in:5184000});
  throw Error('unexpected Graph route');
 });
 const make=()=>createInstagram({store:createInstagramStore(directory,key),client,readCatalog:async()=>({products:live}),now:()=>clock});
 let bot=make();
 const server=createAdminServer({credentials,instagram:{handle:(...args)=>bot.handle(...args)},loginTemplate:'__CSRF__',
  readAdminFile:file=>readFile(new URL('../server/admin-ui/'+file,import.meta.url))});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 t.after(async()=>{server.closeAllConnections();server.close();await bot.drain();await rm(directory,{recursive:true,force:true});});
 const request=(route,options={})=>fetch(origin+route,{redirect:'manual',...options,headers:{Cookie:cookie,...options.headers}});
 const login=async()=>{
  const form=await request('/admin/login');
  cookie=form.headers.get('set-cookie').split(';')[0];
  const response=await request('/admin/login',{method:'POST',body:new URLSearchParams({csrf:await form.text(),username:'HooyaTest',password:'test-only-not-a-real-user'})});
  assert.equal(response.status,303);cookie=response.headers.get('set-cookie').split(';')[0];
  const page=await request('/admin/instagram');
  assert.match(page.headers.get('cache-control'),/no-store/);
  const html=await page.text();
  assert.ok(html.includes('id="product"'));csrf=html.match(/name="csrf" type="hidden" value="([^"]+)"/)[1];
 };
 const status=async()=>{const res=await request(path);assert.equal(res.status,200);return res.json();};
 const api=async(action,data={},expected=200)=>{
  const revision=(await status()).revision;
  const res=await request(path,{method:'POST',headers:{Origin:'https://hooyamode.ir','Content-Type':'application/json','X-CSRF-Token':csrf},body:JSON.stringify({action,revision,...data})});
  const out=await res.json();
  assert.equal(res.status,expected,action+' '+out.message);return out;
 };
 const verify=async()=>{
  const {verification}=await api('verify');
  const res=await request(hook+'?hub.mode=subscribe&hub.verify_token='+verification+'&hub.challenge=777');
  assert.equal(res.status,200);assert.equal(await res.text(),'777');
 };
 const connect=async()=>{
  await verify();await api('connect',{token,secret});
  const result=await api('media');
  assert.equal(result.posts[0].url,url);assert.ok(!JSON.stringify(result).includes(token));
 };
 const ready=async(options={})=>{await login();await connect();await api('save',{...rule,...options});await api('enable');};
 const event=(extra={},entry={})=>({object:'instagram',entry:[{id:igId,time:Math.floor(clock/1000),changes:[
  {field:'comments',value:{id:'17888888888888888',from:{id:'1234',username:'private-name'},media:{id:mediaId,media_product_type:'REELS'},text:'قیمت 🤍',...extra}}
 ],...entry}]});
 async function notify(payload,signature){
  const raw=JSON.stringify(payload);
  return request(hook,{method:'POST',body:raw,headers:{Cookie:'','Content-Type':'application/json','X-Hub-Signature-256':signature??signed(raw)}});
 }
 return {request,login,status,api,ready,connect,verify,event,notify,calls,failures,directory,advance:ms=>clock+=ms,live,
  drain:()=>bot.drain(),restart:()=>{bot=make();},refresh:()=>bot.maintain(),sent:()=>calls.filter(c=>c.route==='messages')};
}

test('admin-only assets, CSRF, callback challenge, wrong account and no credential disclosure',async t=>{
 const a=await setup(t);
 assert.equal((await a.request('/admin/instagram')).status,303);
 for(const route of [path,'/admin/instagram.js','/admin/instagram.css'])assert.equal((await a.request(route)).status,401);
 assert.equal((await a.request(hook+'?hub.mode=subscribe&hub.challenge=111&hub.verify_token=bad')).status,403);
 await a.login();
 for(const origin of ['null','https://evil.example','https://hooyamode.ir']){
  assert.equal((await a.request(path,{method:'POST',headers:{Origin:origin,'Content-Type':'application/json'},body:'{}'})).status,403);
 }
 await a.api('connect',{token,secret},409);
 await a.verify();
 a.failures.set('me',()=>Response.json({user_id:igId,username:'someone.else'}));
 await a.api('connect',{token,secret},502);assert.equal(a.calls.length,1);
 a.failures.clear();await a.api('connect',{token,secret});
 assert.equal(a.calls.at(-1).query.get('subscribed_fields'),'comments');
 const state=await a.status();
 assert.equal(state.username,'hooya.mode');assert.equal(state.enabled,false);
 const file=await readFile(join(a.directory,'instagram.enc'));
 for(const sensitive of [secret,token,key]){assert.ok(!file.includes(sensitive));assert.ok(!JSON.stringify(state).includes(sensitive));}
 await a.api('disconnect');
 assert.equal((await a.status()).username,null);
 assert.equal((await a.notify(a.event())).status,403);
});

test('admin can preview and draft without agent credentials or Graph calls',async t=>{
 const a=await setup(t);await a.login();
 const result=await a.api('preview',{...rule,comment:'قیمت؟'});
 assert.ok(result.matched);assert.equal(result.reply,productReply(product));
 await a.api('save',{...rule,url:'https://evil.example'},422);
 await a.api('save',rule,409);
 await a.api('save',{...rule,active:false});
 await a.api('enable',{},409);await a.api('remove',{revision:0},409);
 assert.equal((await a.status()).rules[0].linked,false);assert.equal(a.calls.length,0);
 await a.connect();await a.api('save',{...rule,edit:'CODE_1'});
 assert.equal((await a.status()).rules[0].linked,true);
 assert.equal((await a.notify(a.event())).status,200);await a.drain();assert.equal(a.sent().length,0);
});

test('only authentic, fresh comments for the configured post/account match, reading current live price and sizes',async t=>{
 const a=await setup(t);await a.ready({publicReply:true});
 for(const bad of ['','sha256=bad',signed('different')])assert.equal((await a.notify(a.event(),bad)).status,403);
 const tests=[a.event({text:'قیمتش'}),a.event({text:'۱۲'}),a.event({from:{id:igId}}),a.event({parent_id:'99'}),
  a.event({media:{id:'9'}}),a.event({media:{id:mediaId,media_product_type:'STORY'}}),a.event({},{time:1}),a.event({},{id:'3'})];
 for(const payload of tests)assert.equal((await a.notify(payload)).status,200);
 await a.drain();assert.equal(a.sent().length,0);
 a.live[0].price=5600000;a.live[0].sizeStock={S:0,M:2,L:0};
 const event=a.event();
 await Promise.all([a.notify(event),a.notify(event),a.notify(a.event({id:'555'}))]);await a.drain();
 assert.equal(a.sent().length,1);
 assert.equal(a.sent()[0].body.message.text,productReply(a.live[0]));
 assert.match(a.sent()[0].body.message.text,/۵٬۶۰۰٬۰۰۰/);
 assert.ok(['17888888888888888','555'].includes(a.sent()[0].body.recipient.comment_id));
 assert.equal(a.calls.at(-1).route,'replies');
 a.restart();await a.notify(event);await a.drain();assert.equal(a.sent().length,1);
 assert.deepEqual((await a.status()).rules[0].stats,{matched:1,sent:1,failed:0,unconfirmed:0,publicFailed:0});
 const stored=await createInstagramStore(a.directory,key).read();
 assert.ok(!JSON.stringify(stored).includes('private-name'));assert.ok(!JSON.stringify(stored).includes('قیمت 🤍'));
 await a.api('pause');await a.notify(a.event({id:'57',from:{id:'88'}}));await a.drain();assert.equal(a.sent().length,1);
});

test('withdrawn products and ambiguous network failures never cause a false public confirmation or a retransmission',async t=>{
 const a=await setup(t);await a.ready({publicReply:true});
 a.live[0].status='draft';await a.notify(a.event());await a.drain();assert.equal(a.sent().length,0);
 a.live[0].status='published';a.failures.set('messages',()=>{throw Error(token);});
 const second=a.event({id:'777',from:{id:'99'}});
 await a.notify(second);await a.drain();a.restart();await a.notify(second);await a.drain();
 assert.equal(a.sent().length,1);assert.equal(a.calls.some(c=>c.route==='replies'),false);
 const state=await a.status();assert.equal(state.rules[0].stats.failed,1);assert.equal(state.rules[0].stats.unconfirmed,1);
 assert.ok(!JSON.stringify(state).includes(token));
});

test('persists queued work, acknowledges before Graph replies, cancels unsent jobs on pause',async t=>{
 const a=await setup(t);await a.ready({publicReply:true});
 let unblock;const wait=new Promise(resolve=>unblock=resolve);
 a.failures.set('messages',async()=>{await wait;return Response.json({message_id:'123'});});
 const payload=a.event();payload.entry.push(a.event({id:'43',from:{id:'65'}}).entry[0]);
 const timer=setTimeout(unblock,4000);
 try{
  await a.notify(payload);
  for(let i=0;i<50&&!a.sent().length;i++)await new Promise(resolve=>setTimeout(resolve,10));
  assert.equal(a.sent().length,1);
  assert.equal((await a.status()).pending,1);await a.api('pause');
 }finally{clearTimeout(timer);unblock();}
 await a.drain();assert.equal(a.sent().length,1);assert.equal(a.calls.some(c=>c.route==='replies'),false);
 assert.equal((await a.status()).pending,0);
});

test('long-lived token rotates on schedule and invalid permissions shut down sending',async t=>{
 const a=await setup(t);await a.ready();
 await a.refresh();assert.notEqual(a.calls.at(-1).route,'refresh_access_token');
 a.advance(31*day);await a.refresh();assert.equal(a.calls.at(-1).route,'refresh_access_token');
 assert.equal((await createInstagramStore(a.directory,key).read()).account.token,token+'2');
 a.failures.set('messages',()=>Response.json({error:{code:190,message:token}},{status:400}));
 await a.notify(a.event());await a.drain();
 const state=await a.status();assert.equal(state.enabled,false);assert.match(state.issue,/مجوز/);
 await a.api('enable',{},409);
});
