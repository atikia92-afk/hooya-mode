import {test} from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createOrderStore} from '../server/order-store.mjs';
import {createOrders} from '../server/orders.mjs';
import {createNotifications} from '../server/notifications.mjs';

const enabled=process.platform!=='win32'||!!process.env.HOOYA_TEST_PYTHON;
const contact={firstName:'آزمون',lastName:'سامانه',country:'IR',province:'تهران',city:'تهران',address:'نشانی آزمایشی سامانه پلاک صفر',unit:'',postcode:'1111111111',phone:'09120000000'};
const payload=()=>({billing:{...contact},shipping:{...contact},differentShipping:false,notes:'',shippingConsent:true,items:[{id:'sample',size:'Free',mode:'pending',qty:1,unitPriceToman:1}]});
async function setup(t){
 const directory=await fs.mkdtemp(path.join(os.tmpdir(),'hooya-order-test-')),database=path.join(directory,'orders.sqlite3');
 const store=createOrderStore(database,{python:process.env.HOOYA_TEST_PYTHON||'python3'});let config={},sent=[],clock=Date.now();
 let notificationConfig={},alerts=[];
 const notifications=createNotifications({store,readConfig:async()=>notificationConfig,writeConfig:async value=>notificationConfig=value,send:async message=>{alerts.push(message);return{messageId:'test'};},now:()=>clock});
 const options={store,notifications,secret:'test-only-order-signing-secret-abcdefghijklmnopqrstuvwxyz',readCatalog:async()=>({schema:1,products:[{id:'sample',name:'لباس آزمایشی',status:'published',sizes:['Free'],stock:null,madeToOrder:false,price:100000}]}),readSmsConfig:async()=>config,writeSmsConfig:async value=>config=value,sendSms:async message=>{sent.push(message);},now:()=>clock};
 const handle=createOrders(options),server=http.createServer((req,res)=>{handle(req,res,request=>request.headers.authorization==='test-admin'?{csrf:'test-admin-csrf'}:null).then(done=>{if(!done){res.writeHead(404);res.end();}});});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await fs.rm(directory,{recursive:true,force:true});});
 const origin='http://127.0.0.1:'+server.address().port;
 const request=async(route,data,headers={})=>{const response=await fetch(origin+route,{method:data?'POST':'GET',headers:{Origin:'https://hooyamode.ir',...(data?{'Content-Type':'application/json'}:{}),...headers},...(data?{body:JSON.stringify(data)}:{})});return {status:response.status,data:await response.json(),headers:response.headers};};
 const submit=(data=payload(),key=randomUUID())=>request('/api/customer/v1/customer-details',data,{'Idempotency-Key':key});
 const admin=(route,data)=>request('/admin/api/'+route,data,{Authorization:'test-admin','X-CSRF-Token':'test-admin-csrf'});
 return {request,origin,submit,admin,store,sent,notifications,alerts,config:value=>config=value,advance:ms=>clock+=ms,database};
}

test('notification settings require the manager session and CSRF; only saved orders enqueue alerts',{skip:!enabled},async t=>{
 const app=await setup(t),config={channel:'telegram',enabled:true,token:'12345:abcdefghijklmnopqrstuvwxyz',chatId:'12345'};
 assert.equal((await app.request('/admin/api/notifications')).status,401);
 assert.equal((await app.request('/admin/api/notifications',config,{Authorization:'test-admin'})).status,403);
 assert.equal((await app.admin('notifications',config)).status,200);
 const status=(await app.admin('notifications')).data;assert.equal(status.channels[0].configured,true);assert.ok(!JSON.stringify(status).includes(config.token));
 const key=randomUUID(),order=(await app.submit(payload(),key)).data;await app.notifications.kick();assert.equal(app.alerts.length,1);
 assert.equal((await app.admin('orders')).data.orders[0].id,order.reference);await app.submit(payload(),key);await app.notifications.kick();assert.equal(app.alerts.length,1);
});

test('durable orders snapshot server prices, retry once and reject conflicting idempotency payloads',{skip:!enabled},async t=>{
 const app=await setup(t),key=randomUUID(),data=payload();
 const [one,two]=await Promise.all([app.submit(data,key),app.submit(data,key)]);assert.equal(one.status,201);assert.ok([200,201].includes(two.status));assert.equal(one.data.reference,two.data.reference);assert.equal(one.data.trackingToken,two.data.trackingToken);
 assert.equal((await app.store('list')).length,1);const order=await app.store('get',{id:one.data.reference});assert.equal(order.subtotalToman,100000);assert.equal(order.items[0].unitPriceToman,100000);assert.equal(order.payment.status,'unpaid');
 const counts=(await app.admin('order-counts')).data;assert.equal(counts.unread,1);assert.equal(counts.counts.received,1);assert.equal(JSON.stringify(counts).includes(contact.phone),false);
 const restored=createOrderStore(app.database,{python:process.env.HOOYA_TEST_PYTHON||'python3'});assert.equal((await restored('get',{id:order.id})).id,order.id);
 data.notes='اطلاعات تغییر کرده';assert.equal((await app.submit(data,key)).status,409);
});

test('private orders need a receipt secret or authenticated role; UUIDs, foreign origins and phone numbers are insufficient',{skip:!enabled},async t=>{
 const app=await setup(t),receipt=(await app.submit()).data;
 assert.equal((await app.request('/admin/api/orders')).status,401);assert.equal((await app.request('/api/customer/v1/orders')).status,401);
 assert.equal((await app.request('/api/customer/v1/track',{id:receipt.reference,phone:contact.phone})).status,404);
 assert.equal((await app.request('/api/customer/v1/track',{id:receipt.reference,token:'bad'})).status,404);
 const valid=await app.request('/api/customer/v1/track',{id:receipt.reference,token:receipt.trackingToken});assert.equal(valid.status,200);
 assert.equal((await app.request('/api/customer/v1/track',{id:receipt.reference,token:receipt.trackingToken},{Origin:'null'})).status,200);
 assert.equal((await app.request('/api/customer/v1/track',{id:receipt.reference},{Origin:'null'})).status,404);
 for(const field of ['privateNote','requestKey','payloadHash','seenAt'])assert.equal(field in valid.data.order,false);
 assert.match(valid.headers.get('cache-control'),/no-store/);
 assert.equal((await app.request('/api/customer/v1/track',{id:receipt.reference,token:receipt.trackingToken},{Origin:'https://evil.example'})).status,403);
 assert.equal((await app.request('/admin/api/order',{id:receipt.reference,action:'seen',version:1},{Authorization:'test-admin'})).status,403);
});
test('embedded-browser checkout proves the browser session and reaches the same administrator order list',{skip:!enabled},async t=>{
 const app=await setup(t),session=await app.request('/api/customer/v1/session'),headers={Origin:'null',Cookie:session.headers.get('set-cookie').split(';')[0],'Idempotency-Key':randomUUID()};
 assert.equal((await app.request('/api/customer/v1/customer-details',payload(),headers)).status,403);
 const submitted=await app.request('/api/customer/v1/customer-details',payload(),{...headers,'X-CSRF-Token':session.data.csrf});
 assert.equal(submitted.status,201);const list=await app.admin('orders');assert.equal(list.data.orders[0].id,submitted.data.reference);
});

test('admin state changes enforce preparation, payment, shipment and concurrent-edit safeguards',{skip:!enabled},async t=>{
 const app=await setup(t),receipt=(await app.submit()).data;let order=(await app.admin('orders')).data.orders[0];
 const change=async data=>{const result=await app.admin('order',{id:order.id,version:order.version,...data});if(result.status===200)order=result.data.order;return result;};
 assert.equal((await change({action:'status',status:'shipped'})).status,409);
 assert.equal((await change({action:'status',status:'reviewing'})).status,200);
 assert.equal((await change({action:'status',status:'awaiting_payment'})).status,409);
 assert.equal((await change({action:'review',stockConfirmed:true,preparationDays:4,shippingEstimateToman:80000,privateNote:'یادداشت محرمانه مدیریت'})).status,200);
 assert.equal((await change({action:'status',status:'awaiting_payment'})).status,200);
 assert.equal((await change({action:'status',status:'preparing'})).status,409);
 assert.equal((await change({action:'payment',amountToman:1,reference:'test-reference'})).status,409);
 assert.equal((await change({action:'payment',amountToman:100000,reference:'test-reference'})).status,200);
 assert.equal((await change({action:'payment',amountToman:100000,reference:'test-reference'})).status,409);
 assert.equal((await change({action:'status',status:'cancelled'})).status,409);
 assert.equal((await change({action:'status',status:'preparing'})).status,200);
 assert.equal((await change({action:'status',status:'shipped'})).status,400);
 assert.equal((await change({action:'status',status:'shipped',carrier:'پست',trackingCode:'1234567890'})).status,200);
 assert.equal((await app.admin('order',{id:order.id,version:1,action:'seen'})).status,409);
 assert.equal((await change({action:'status',status:'delivered'})).status,200);
 const tracked=(await app.request('/api/customer/v1/track',{id:receipt.reference,token:receipt.trackingToken})).data.order;assert.equal(tracked.status,'delivered');assert.equal(tracked.payment.method,'manual');assert.equal(tracked.privateNote,undefined);assert.equal(tracked.shipment.trackingCode,'1234567890');assert.ok(tracked.history.length>=7);
});

test('SMS disabled never pretends a code was sent, and credentials are never returned',{skip:!enabled},async t=>{
 const app=await setup(t),session=await app.request('/api/customer/v1/session'),browser=session.headers.get('set-cookie').split(';')[0];
 assert.equal(session.data.smsAvailable,false);
 assert.equal((await app.request('/api/customer/v1/otp/request',{phone:contact.phone},{Cookie:browser,'X-CSRF-Token':session.data.csrf})).status,503);assert.equal(app.sent.length,0);
 await app.admin('sms',{apiKey:'testonlykeyabcdefghijklmnopqrstuvwxyz',template:'hooyaLogin'});const config=(await app.admin('sms')).data;assert.equal(config.configured,true);assert.equal(config.apiKey,undefined);
});

test('OTP is single-use, browser-bound, expiring and grants only the verified phone orders',{skip:!enabled},async t=>{
 const app=await setup(t);app.config({apiKey:'test',template:'test'});await app.submit();const other=payload();other.billing.phone=other.shipping.phone='09120000001';await app.submit(other);
 const initial=await app.request('/api/customer/v1/session'),browser=initial.headers.get('set-cookie').split(';')[0],headers={Cookie:browser,'X-CSRF-Token':initial.data.csrf};
 assert.equal((await app.request('/api/customer/v1/otp/request',{phone:contact.phone})).status,403);
 const sent=await app.request('/api/customer/v1/otp/request',{phone:contact.phone},headers);assert.equal(sent.status,200);const code=app.sent[0].code;
 assert.equal(JSON.stringify(sent.data).includes(code),false);
 const second=await app.request('/api/customer/v1/session'),foreign={Cookie:second.headers.get('set-cookie').split(';')[0],'X-CSRF-Token':second.data.csrf};
 assert.equal((await app.request('/api/customer/v1/otp/verify',{challenge:sent.data.challenge,code},foreign)).status,401);
 assert.equal((await app.request('/api/customer/v1/otp/verify',{challenge:sent.data.challenge,code:'000000'},headers)).status,401);
 const login=await app.request('/api/customer/v1/otp/verify',{challenge:sent.data.challenge,code},headers);assert.equal(login.status,200);
 const auth={Cookie:browser+'; '+login.headers.get('set-cookie').split(';')[0],'X-CSRF-Token':login.data.csrf};
 assert.equal((await app.request('/api/customer/v1/otp/verify',{challenge:sent.data.challenge,code},headers)).status,401);
 const list=await app.request('/api/customer/v1/orders',null,auth);assert.equal(list.status,200);assert.equal(list.data.orders.length,1);assert.equal(list.data.orders[0].billing.phone,contact.phone);
 assert.equal((await app.request('/api/customer/v1/logout',{},auth)).status,200);assert.equal((await app.request('/api/customer/v1/orders',null,auth)).status,401);
 app.advance(61000);const again=await app.request('/api/customer/v1/otp/request',{phone:contact.phone},headers);assert.equal(again.status,200);app.advance(121000);assert.equal((await app.request('/api/customer/v1/otp/verify',{challenge:again.data.challenge,code:app.sent.at(-1).code},headers)).status,401);
});

test('OTP failed attempts and resend limits remain enforced by durable storage',{skip:!enabled},async t=>{
 const app=await setup(t);app.config({apiKey:'test',template:'test'});const session=await app.request('/api/customer/v1/session'),headers={Cookie:session.headers.get('set-cookie').split(';')[0],'X-CSRF-Token':session.data.csrf};
 const sent=await app.request('/api/customer/v1/otp/request',{phone:contact.phone},headers);assert.equal(sent.status,200);
 assert.equal((await app.request('/api/customer/v1/otp/request',{phone:contact.phone},headers)).status,429);
 for(let i=0;i<5;i++)assert.equal((await app.request('/api/customer/v1/otp/verify',{challenge:sent.data.challenge,code:'000000'},headers)).status,401);
 assert.equal((await app.request('/api/customer/v1/otp/verify',{challenge:sent.data.challenge,code:app.sent[0].code},headers)).status,401);
});


test('postage settings are private to write, durable, validated and protected from concurrent edits',{skip:!enabled},async t=>{
 const app=await setup(t),route='/admin/api/shipping';
 assert.deepEqual((await app.request('/api/customer/v1/shipping')).data,{postageToman:null,version:1});
 assert.equal((await app.request(route)).status,401);
 assert.equal((await app.request(route,{postageToman:80000,version:1},{Authorization:'test-admin'})).status,403);
 for(const value of [-1,1.5,100000001,'80000'])assert.equal((await app.admin('shipping',{postageToman:value,version:1})).status,400);
 assert.equal((await app.admin('shipping',{postageToman:80000,version:1})).status,200);
 assert.equal((await app.admin('shipping',{postageToman:90000,version:1})).status,409);
 const restored=createOrderStore(app.database,{python:process.env.HOOYA_TEST_PYTHON||'python3'});
 assert.deepEqual(await restored('shipping_get'),{postageToman:80000,version:2});
});

test('post orders capture the authoritative fee, reject stale quotes and include postage in payment',{skip:!enabled},async t=>{
 const app=await setup(t);await app.admin('shipping',{postageToman:80000,version:1});
 const data={...payload(),deliveryMethod:'post',shippingVersion:1,shippingFeeToman:1,totalToman:1};
 assert.equal((await app.submit(data)).status,409);assert.equal((await app.store('list')).length,0);
 data.shippingVersion=2;const key=randomUUID(),receipt=(await app.submit(data,key)).data;
 let order=await app.store('get',{id:receipt.reference});assert.equal(order.shippingFeeToman,80000);assert.equal(order.totalToman,180000);
 await app.admin('shipping',{postageToman:90000,version:2});assert.equal((await app.submit(data,key)).data.reference,order.id);
 assert.equal((await app.store('get',{id:order.id})).shippingFeeToman,80000);
 const change=async input=>{const response=await app.admin('order',{id:order.id,version:order.version,...input});if(response.status===200)order=response.data.order;return response;};
 await change({action:'review',stockConfirmed:true,preparationDays:2,shippingEstimateToman:1,privateNote:''});assert.equal(order.shippingFeeToman,80000);
 await change({action:'status',status:'reviewing'});assert.equal((await change({action:'status',status:'awaiting_payment'})).status,200);
 assert.equal((await change({action:'payment',amountToman:100000,reference:'test-payment'})).status,409);
 assert.equal((await change({action:'payment',amountToman:180000,reference:'test-payment'})).status,200);
 const tracked=(await app.request('/api/customer/v1/track',{id:order.id,token:receipt.trackingToken})).data.order;
 assert.equal(tracked.totalToman,180000);assert.equal(tracked.deliveryMethod,'post');
});

test('courier is Tehran city only, validates the actual recipient and never charges the courier fee to Hooya',{skip:!enabled},async t=>{
 const app=await setup(t),data={...payload(),deliveryMethod:'courier',shippingVersion:1};
 data.billing.city='شمیرانات';assert.equal((await app.submit(data)).status,422);
 data.billing.city='تهران';data.differentShipping=true;data.shipping.city='کرج';assert.equal((await app.submit(data)).status,422);
 data.shipping.city='تهران';data.shipping.province='البرز';assert.equal((await app.submit(data)).status,422);
 data.shipping.province='تهران';const receipt=(await app.submit(data)).data;let order=await app.store('get',{id:receipt.reference});
 assert.equal(order.shippingFeeToman,0);assert.equal(order.totalToman,100000);
 const change=async input=>{const response=await app.admin('order',{id:order.id,version:order.version,...input});if(response.status===200)order=response.data.order;return response;};
 await change({action:'review',stockConfirmed:true,preparationDays:0,shippingEstimateToman:null,privateNote:''});
 await change({action:'status',status:'reviewing'});assert.equal((await change({action:'status',status:'awaiting_payment'})).status,200);
 assert.equal((await change({action:'payment',amountToman:100000,reference:'test-payment'})).status,200);
});

test('unset postage is pending, deliberate zero is free, and fee checks are atomic with order creation',{skip:!enabled},async t=>{
 const app=await setup(t),data={...payload(),deliveryMethod:'post',shippingVersion:1};
 let receipt=(await app.submit(data)).data,order=await app.store('get',{id:receipt.reference});assert.equal(order.shippingFeeToman,null);assert.equal(order.totalToman,null);
 await app.admin('shipping',{postageToman:0,version:1});data.shippingVersion=2;receipt=(await app.submit(data)).data;order=await app.store('get',{id:receipt.reference});assert.equal(order.totalToman,100000);
 const stale={...order,id:randomUUID(),requestKey:randomUUID()};
 const result=await app.store('create',{key:stale.requestKey,hash:'test',order:stale,shippingVersion:1});
 assert.equal(result.shippingChanged,true);assert.equal(await app.store('get',{id:stale.id}),null);
});


const testCard={enabled:true,cardNumber:'6219860000000000',holderName:'حساب آزمایشی',bankName:'بانک آزمایشی'};
const testReceipt={mime:'image/png',data:(await fs.readFile(new URL('./fixtures/payment-receipt.png',import.meta.url))).toString('base64')};
async function paymentSetup(t){
 const app=await setup(t);await app.admin('shipping',{postageToman:80000,version:1});await app.admin('payment-settings',{...testCard,version:1});
 const session=await app.request('/api/customer/v1/session'),headers={Cookie:session.headers.get('set-cookie').split(';')[0],'X-CSRF-Token':session.data.checkoutCsrf};
 const data={...payload(),deliveryMethod:'post',shippingVersion:2},quote=(await app.request('/api/customer/v1/payment-quote',{items:data.items,deliveryMethod:'post',shippingVersion:2},headers)).data;
 const submit=(value,key=randomUUID())=>app.request('/api/customer/v1/customer-details',value,{...headers,'Idempotency-Key':key});
 return {...app,headers,data,quote,submit};
}
test('card configuration and upload endpoints require the correct role and browser proof',{skip:!enabled},async t=>{
 const app=await paymentSetup(t);
 assert.equal((await app.request('/admin/api/payment-settings')).status,401);
 assert.equal((await app.request('/admin/api/payment-settings',{...testCard,version:2},{Authorization:'test-admin'})).status,403);
 assert.equal((await app.admin('payment-settings',{...testCard,cardNumber:'invalid',version:2})).status,400);
 assert.equal((await app.request('/api/customer/v1/payment-quote',{items:app.data.items,deliveryMethod:'post',shippingVersion:2})).status,403);
 assert.equal((await app.submit(app.data)).status,422);assert.equal((await app.store('list')).length,0);
 assert.equal((await app.submit({...app.data,paymentQuote:app.quote.token,paymentReceipt:{mime:'image/svg+xml',data:testReceipt.data}})).status,422);
 const tampered=app.quote.token.slice(0,-1)+(app.quote.token.endsWith('A')?'B':'A');
 assert.equal((await app.submit({...app.data,paymentQuote:tampered,paymentReceipt:testReceipt})).status,422);assert.equal((await app.store('list')).length,0);
});
test('receipt, order and notification commit together; retry is idempotent and a receipt never automatically proves payment',{skip:!enabled},async t=>{
 const app=await paymentSetup(t),data={...app.data,paymentQuote:app.quote.token,paymentReceipt:testReceipt,totalToman:1},key=randomUUID();
 assert.equal(app.quote.totalToman,180000);
 const submitted=await app.submit(data,key);assert.equal(submitted.status,201);assert.equal(submitted.data.paymentStatus,'pending_review');
 const saved=await app.store('get',{id:submitted.data.reference});assert.equal(saved.status,'payment_review');assert.equal(saved.totalToman,180000);assert.equal(saved.payment.status,'pending_review');
 assert.ok(!JSON.stringify(saved).includes(testReceipt.data));assert.equal((await app.store('receipt_get',{id:saved.id})).data,testReceipt.data);
 assert.equal((await app.submit(data,key)).data.reference,saved.id);assert.equal((await app.store('list')).length,1);
 assert.equal((await fetch(app.origin+'/admin/api/payment-receipt?id='+saved.id)).status,401);
 const image=await fetch(app.origin+'/admin/api/payment-receipt?id='+saved.id,{headers:{Authorization:'test-admin'}});assert.equal(image.status,200);assert.equal(image.headers.get('content-type'),'image/png');assert.match(image.headers.get('cache-control'),/no-store/);assert.deepEqual(Buffer.from(await image.arrayBuffer()),Buffer.from(testReceipt.data,'base64'));
 const tracked=(await app.request('/api/customer/v1/track',{id:saved.id,token:submitted.data.trackingToken})).data.order;assert.equal(tracked.payment.status,'pending_review');assert.ok(!JSON.stringify(tracked).includes(testReceipt.data));
 let order=saved;const change=async input=>{const response=await app.admin('order',{id:order.id,version:order.version,...input});if(response.status===200)order=response.data.order;return response;};
 assert.equal((await change({action:'payment',amountToman:100000,reference:'technical-test'})).status,409);
 assert.equal((await change({action:'review',stockConfirmed:true,preparationDays:3,shippingEstimateToman:80000,privateNote:''})).status,200);
 assert.equal((await change({action:'payment',amountToman:180000,reference:'technical-test'})).status,200);assert.equal(order.payment.status,'paid');assert.equal(order.payment.method,'card_transfer');assert.equal(order.status,'reviewing');assert.ok(order.payment.receipt);
 assert.equal((await change({action:'status',status:'preparing'})).status,200);
});
test('an already paid signed quote remains recordable after postage/card changes and rejects another cart or recipient city',{skip:!enabled},async t=>{
 const app=await paymentSetup(t);await app.admin('shipping',{postageToman:90000,version:2});await app.admin('payment-settings',{...testCard,holderName:'حساب آزمایشی دوم',version:2});
 const data={...app.data,paymentQuote:app.quote.token,paymentReceipt:testReceipt};
 assert.equal((await app.submit({...data,items:[{...data.items[0],qty:2}]})).status,422);
 const submitted=await app.submit(data);assert.equal(submitted.status,201);const saved=await app.store('get',{id:submitted.data.reference});assert.equal(saved.totalToman,180000);assert.equal(saved.shippingFeeToman,80000);
 assert.equal(saved.payment.holderName,testCard.holderName);
 const fresh=await app.request('/api/customer/v1/payment-quote',{items:data.items,deliveryMethod:'post',shippingVersion:3},app.headers);const foreign={...data,deliveryMethod:'courier',shippingVersion:3,paymentQuote:fresh.data.token,billing:{...data.billing,city:'کرج'}};assert.equal((await app.submit(foreign)).status,422);
});


test('a failed receipt insert rolls back the order and never creates an incomplete registration',{skip:!enabled},async t=>{
 const app=await setup(t),key=randomUUID(),order={id:randomUUID(),requestKey:key,payloadHash:'test',billing:contact,createdAt:new Date().toISOString(),version:1};
 await assert.rejects(app.store('create',{key,hash:'test',order,receipt:{mime:'image/png',data:'not-base64!'}}));assert.equal((await app.store('list')).length,0);assert.equal(await app.store('receipt_get',{id:order.id}),null);
});
