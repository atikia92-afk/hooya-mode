'use strict';
(async()=>{
  const H=window.Hooya,C=window.HooyaCart,V=window.HooyaCustomer,$=s=>document.querySelector(s),esc=H.escape;
  const config=window.HooyaCheckoutConfig||{},endpoints=config.endpoints||(config.endpoint?[config.endpoint]:[]),form=$('#billing-form'),button=$('#save-customer');
  let endpoint='',browserCsrf='',shippingSettings=null,paymentSettings=null,paymentQuote=null,paymentImage=null,receiptBusy=false,quoteSequence=0,quoteFingerprint='',requestedFingerprint='',receiptSequence=0;
  $('#delivery-method').value='post';
  let products=[],lines=[],available=false,submitting=false,requestKey='',lastPayload='';
  const keys=['firstName','lastName','country','province','city','address','unit','postcode','phone'];
  const money=value=>value===null?'در انتظار تعیین قیمت':H.number(value)+' تومان';
  for(const prefix of ['billing','shipping'])for(const name of V.provinces){const option=document.createElement('option');option.value=option.textContent=name;$('#'+prefix+'-province').append(option);}
  function error(message){$('#billing-error').hidden=false;$('#billing-error').textContent=message;$('#billing-error').focus();}
  function clearErrors(){
    $('#billing-error').hidden=true;$('#billing-error').textContent='';
    document.querySelectorAll('.billing-error').forEach(el=>el.textContent='');
    document.querySelectorAll('[aria-invalid]').forEach(el=>el.removeAttribute('aria-invalid'));
  }
  function showErrors(errors){
    let first;
    for(const [path,message] of Object.entries(errors)){
      const id=path==='shippingConsent'?'shipping-consent':path==='deliveryMethod'?'delivery-method':path.replace('.','-'),input=$('#'+id),label=$('#error-'+id);
      if(label)label.textContent=message;
      if(input){input.setAttribute('aria-invalid','true');first ||= input;}
    }
    if(first)first.focus();else error(errors.form||'اطلاعات فرم را بررسی کنید.');
  }
  function snapshot(){
    const contact=prefix=>Object.fromEntries(keys.map(key=>[key,$('#'+prefix+'-'+key).value]));
    return {billing:contact('billing'),differentShipping:$('#different-shipping').checked,shipping:contact('shipping'),notes:$('#notes').value,shippingConsent:$('#shipping-consent').checked,deliveryMethod:$('#delivery-method').value,shippingVersion:shippingSettings?.version};
  }
  const paymentSelection=()=>JSON.stringify({items:lines.map(({id,size,mode,qty})=>({id,size,mode,qty})),deliveryMethod:$('#delivery-method').value,shippingVersion:shippingSettings?.version});
  async function preparePayment(){
    const fingerprint=paymentSelection();requestedFingerprint=fingerprint;const sequence=++quoteSequence;
    paymentQuote=null;paymentImage=null;receiptSequence++;receiptBusy=false;quoteFingerprint='';$('#payment-receipt').value='';$('#receipt-preview').hidden=true;$('#receipt-status').textContent='';
    $('#payment-quote-status').textContent='در حال محاسبه مبلغ نهایی…';render();
    try{
      const response=await fetch(endpoint+'/v1/payment-quote',{method:'POST',headers:{'Content-Type':'application/json','X-CSRF-Token':browserCsrf},credentials:'same-origin',body:fingerprint,signal:AbortSignal.timeout(12000)}),data=await response.json();
      if(sequence!==quoteSequence||fingerprint!==paymentSelection())return;
      if(!response.ok){if(data.shippingSettings)shippingSettings=data.shippingSettings;throw Error(data.message||'محاسبه مبلغ ممکن نشد.');}
      if(typeof data.token!=='string'||!Number.isSafeInteger(data.totalToman)||!data.card?.cardNumber)throw Error('دریافت اطلاعات پرداخت انجام نشد.');
      paymentQuote=data;quoteFingerprint=fingerprint;paymentSettings=data.card;$('#payment-quote-status').textContent='پیش از واریز، موجودی و زمان آماده سازی را با پشتیبانی هماهنگ کنید. هزینه پیک جداگانه به پیک پرداخت می‌شود.';
    }catch(err){if(sequence===quoteSequence)$('#payment-quote-status').textContent=err.message||'ارتباط برقرار نشد؛ دوباره تلاش کنید.';}
    finally{if(sequence===quoteSequence)render();}
  }
  $('#retry-payment-quote').onclick=()=>{requestedFingerprint='';render();};
  $('#copy-payment-iban').onclick=async()=>{try{await navigator.clipboard.writeText(paymentSettings.iban);$('#copy-iban-status').textContent='شماره شبا کپی شد.';}catch{$('#copy-iban-status').textContent='شماره شبا را انتخاب و کپی کنید.';}};
  $('#copy-payment-card').onclick=async()=>{try{await navigator.clipboard.writeText(paymentSettings.cardNumber);$('#copy-card-status').textContent='شماره کارت کپی شد.';}catch{$('#copy-card-status').textContent='شماره کارت را انتخاب و کپی کنید.';}};
  $('#payment-receipt').onchange=async()=>{
    const sequence=++receiptSequence;paymentImage=null;$('#receipt-preview').hidden=true;$('#error-payment-receipt').textContent='';const file=$('#payment-receipt').files?.[0];if(!file){render();return;}
    receiptBusy=true;$('#receipt-status').textContent='در حال آماده کردن تصویر…';render();
    try{const image=await window.HooyaReceipt.read(file);if(sequence!==receiptSequence)return;paymentImage=image;$('#receipt-preview').src='data:'+image.mime+';base64,'+image.data;$('#receipt-preview').hidden=false;$('#receipt-status').textContent='تصویر آماده ارسال است؛ برای ثبت سفارش دکمه زیر را بزنید.';}
    catch(err){if(sequence===receiptSequence){$('#payment-receipt').value='';$('#error-payment-receipt').textContent=err.message;$('#receipt-status').textContent='';}}
    finally{if(sequence===receiptSequence){receiptBusy=false;render();}}
  };
  function render(){
    const total=C.totals(lines,products),hasItems=lines.length>0;
    $('#bag-count').textContent=H.number(total.count);$('#bag-open').setAttribute('aria-label','سبد خرید، '+H.number(total.count)+' لباس');
    $('#billing-layout').hidden=!hasItems;$('#billing-empty').hidden=hasItems;button.disabled=!hasItems||!available||submitting||receiptBusy||(paymentSettings?.enabled&&!paymentQuote);
    const values=snapshot(),address=values.differentShipping?values.shipping:values.billing,eligible=V.isTehran(address);
    $('#courier-option').disabled=!eligible;
    if(values.deliveryMethod==='courier'&&!eligible){$('#delivery-method').value='post';$('#error-delivery-method').textContent='پیک فقط برای شهر تهران است؛ روش ارسال به پست تغییر کرد.';}
    const courier=$('#delivery-method').value==='courier',fee=courier?0:shippingSettings?.postageToman??null;
    $('#bill-subtotal').textContent=money(paymentQuote&&quoteFingerprint===paymentSelection()?paymentQuote.subtotalToman:total.subtotal);
    $('#bill-shipping-cost').textContent=courier?'پرداخت مستقیم به پیک':!shippingSettings?'در حال دریافت':fee===null?'هزینه پست در انتظار تعیین':fee===0?'رایگان':money(fee);
    $('#bill-total').textContent=money(paymentQuote&&quoteFingerprint===paymentSelection()?paymentQuote.totalToman:total.subtotal===null||fee===null?null:total.subtotal+fee);
    $('#delivery-help').textContent=courier?'هویا پیک را هماهنگ می‌کند؛ هزینه را هنگام تحویل مستقیم به پیک می‌پردازید و در جمع سفارش نیست.':fee===null?'هزینه پست هنوز تعیین نشده است؛ مبلغ نهایی قبل از هماهنگی پرداخت به شما اعلام می‌شود.':'هزینه ثابت پست به جمع سفارش اضافه می‌شود. پیک فقط برای نشانی داخل شهر تهران در دسترس است.';
    $('#card-payment').hidden=!paymentSettings?.enabled;$('#coordination-payment').hidden=false;$('#coordination-payment h3').textContent=paymentSettings?.enabled?'ثبت سفارش و بررسی رسید':'ثبت اطلاعات برای هماهنگی خرید';$('#coordination-payment>p').textContent=paymentSettings?.enabled?'پس از واریز و بارگذاری تصویر رسید، سفارش ثبت می‌شود. تایید نهایی پرداخت پس از بررسی واریز توسط هویا انجام می‌شود.':'پرداخت آنلاین هنوز فعال نیست. مشخصات و انتخاب های شما برای هماهنگی خرید ثبت می‌شود.';$('#payment-receipt').required=paymentSettings?.enabled===true;$('#payment-receipt').disabled=!paymentQuote||submitting||receiptBusy;
    if(paymentSettings?.enabled){$('#payment-card-number').textContent=paymentSettings.cardNumber.replace(/(.{4})(?=.)/g,'$1 ');$('#payment-iban-details').hidden=!paymentSettings.iban;$('#payment-iban-number').textContent=(paymentSettings.iban||'').replace(/(.{4})(?=.)/g,'$1 ');$('#payment-bank').textContent=paymentSettings.bankName;$('#payment-holder').textContent='به نام '+paymentSettings.holderName;$('#payment-amount').textContent=paymentQuote?money(paymentQuote.totalToman):'در انتظار محاسبه';}
    $('#bill-products').innerHTML=lines.map(line=>{const p=products.find(p=>p.id===line.id),quoteItem=paymentQuote?.items?.find(x=>x.id===line.id&&x.size===line.size&&x.mode===line.mode),price=quoteItem?.unitPriceToman??p.price,choice=C.options(p,line.size).find(x=>x.id===line.mode);return `<tr><th scope="row">${esc(p.name)} <b>× ${H.number(line.qty)}</b><small>${esc(H.sizeLabel(line.size))} · ${esc(choice?.label||'')}</small></th><td>${money(price===null?null:price*line.qty)}</td></tr>`;}).join('');
    if(available&&hasItems&&paymentSettings?.enabled&&requestedFingerprint!==paymentSelection())void preparePayment();
  }
  $('#different-shipping').onchange=event=>{
    const enabled=event.target.checked;$('#shipping-fields').hidden=!enabled;$('#shipping-fields').disabled=!enabled;event.target.setAttribute('aria-expanded',String(enabled));render();
  };
  form.oninput=()=>{if(products.length&&!submitting)render();};
  $('#delivery-method').onchange=()=>{clearErrors();render();};
  form.onsubmit=async event=>{
    event.preventDefault();if(submitting)return;clearErrors();
    const result=V.validate(snapshot());if(Object.keys(result.errors).length){showErrors(result.errors);return;}
    if(!available||!endpoint){error('ثبت اطلاعات فعلا در دسترس نیست. لطفا کمی بعد تلاش کنید یا با پشتیبانی واتساپ در ارتباط باشید.');return;}
    const latest=C.read(products);if(JSON.stringify(latest)!==JSON.stringify(lines)){lines=latest;render();error('سبد خرید تغییر کرده است. انتخاب های خود را بررسی و دوباره ثبت کنید.');return;}
    if(!lines.length){render();return;}
    if(paymentSettings?.enabled&&(!paymentQuote||quoteFingerprint!==paymentSelection()||!paymentImage||receiptBusy)){error('مبلغ پرداخت را بررسی و تصویر رسید را بارگذاری کنید.');return;}
    const payload=JSON.stringify({...result.data,items:lines.map(({id,size,mode,qty})=>({id,size,mode,qty})),website:$('#company-website').value,...(paymentSettings?.enabled?{paymentQuote:paymentQuote.token,paymentReceipt:paymentImage}:{})});
    submitting=true;button.disabled=true;button.textContent='در حال ثبت سفارش…';form.setAttribute('aria-busy','true');
    if(payload!==lastPayload){
      requestKey=crypto.randomUUID();lastPayload=payload;
      // Recover the same attempt after a lost response/reload, without retaining
      // a name, address, phone, or the form itself in browser storage.
      try{const fingerprint=[...new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(payload)))].map(n=>n.toString(16).padStart(2,'0')).join(''),saved=JSON.parse(sessionStorage.getItem('hooya-checkout-attempt')||'null');if(saved?.fingerprint===fingerprint&&/^[a-f0-9-]{36}$/.test(saved.key)&&Date.now()-saved.at<86400000)requestKey=saved.key;sessionStorage.setItem('hooya-checkout-attempt',JSON.stringify({fingerprint,key:requestKey,at:Date.now()}));}catch{}
    }
    try{
      const response=await fetch(endpoint+'/v1/customer-details',{method:'POST',headers:{'Content-Type':'application/json','Idempotency-Key':requestKey,'X-CSRF-Token':browserCsrf},body:payload,credentials:'same-origin',signal:AbortSignal.timeout(60000)});
      const data=await response.json();
      if(!response.ok){if(data.shippingSettings){shippingSettings=data.shippingSettings;render();}if(data.errors)showErrors(data.errors);else error(data.message||'ثبت اطلاعات انجام نشد. اطلاعات فرم حفظ شده؛ دوباره تلاش کنید.');return;}
      if(data.status!=='received'||typeof data.reference!=='string'||!/^[a-f0-9-]{36}$/.test(data.reference))throw Error('Invalid confirmation');
      $('#customer-reference').textContent=data.reference;$('#billing-layout').hidden=true;$('#billing-status').textContent='';$('#billing-success').hidden=false;form.reset();$('#shipping-fields').disabled=true;$('#shipping-fields').hidden=true;$('#success-title').focus();if(data.paymentStatus==='pending_review'){$('#success-title').textContent='سفارش و رسید شما ثبت شد';$('#billing-success p').textContent='رسید پرداخت دریافت شد. سفارش شما در انتظار بررسی و تایید واریز توسط هویا است.';}paymentImage=null;
      if(typeof data.trackingToken==='string'&&/^[A-Za-z0-9_-]{43}$/.test(data.trackingToken)){
        const link=document.createElement('a');link.className='outline-button';link.textContent='پیگیری سفارش و حساب من';link.href='account.html#'+new URLSearchParams({order:data.reference,key:data.trackingToken});
        const note=document.createElement('p');note.textContent=data.paymentStatus==='pending_review'?'لینک پیگیری خصوصی را نگه دارید؛ نتیجه بررسی پرداخت و وضعیت سفارش از همین لینک قابل مشاهده است.':'لینک پیگیری خصوصی را نزد خود نگه دارید. سفارش ثبت شده و هنوز پرداخت نشده است.';
        $('#billing-success').append(note,link);
        if(JSON.stringify(C.read(products))===JSON.stringify(lines)){C.save([]);$('#bag-count').textContent=H.number(0);}
        try{sessionStorage.removeItem('hooya-checkout-attempt');}catch{}
      }
    }catch{error('تایید ثبت اطلاعات دریافت نشد. اطلاعات فرم حفظ شده؛ دوباره تلاش کنید. تلاش مجدد، ثبت تکراری ایجاد نمی‌کند.');}
    finally{submitting=false;button.textContent='ثبت سفارش';button.disabled=!available||receiptBusy||(paymentSettings?.enabled&&!paymentQuote);form.removeAttribute('aria-busy');}
  };
  try{products=H.validate(JSON.parse($('#catalog-snapshot')?.textContent||'null')).products;lines=C.read(products);render();$('#billing-status').textContent='';}catch{}
  async function prepareService(){
    try{
      const ready=await Promise.any(endpoints.map(async url=>{
        const [response,session,shipping,payment]=await Promise.all(['/health','/v1/session','/v1/shipping','/v1/payment-settings'].map(path=>fetch(url+path,{cache:'no-store',credentials:'same-origin',signal:AbortSignal.timeout(8000)})));
        if(!response.ok||(await response.json()).available!==true)throw Error('Service unavailable');
        const data=await session.json();
        if(!session.ok||typeof data.csrf!=='string')throw Error('Session unavailable');
        const settings=await shipping.json();
        if(!shipping.ok||!Number.isSafeInteger(settings.version)||settings.postageToman!==null&&(!Number.isSafeInteger(settings.postageToman)||settings.postageToman<0))throw Error('Shipping unavailable');
        const card=await payment.json();if(!payment.ok||typeof card.enabled!=='boolean')throw Error('Payment settings unavailable');
        return {url,csrf:data.checkoutCsrf||data.csrf,settings,card};
      }));endpoint=ready.url;browserCsrf=ready.csrf;shippingSettings=ready.settings;paymentSettings=ready.card;return true;
    }catch{return false;}
  }
  const serviceReady=prepareService();
  function unavailable(){
    $('#billing-status').innerHTML='ارتباط با سرویس سفارش برقرار نشد. اطلاعات شما حفظ شده است. <button type="button" id="retry-checkout">تلاش دوباره</button> یا از <a href="https://wa.me/989010490260" target="_blank" rel="noopener noreferrer">پشتیبانی واتساپ</a> کمک بگیرید.';
    $('#retry-checkout').onclick=async()=>{
      $('#retry-checkout').disabled=true;
      try{products=(await H.loadCatalog()).products.filter(p=>p.status==='published');lines=C.read(products);available=await prepareService();if(!available)throw Error('Service unavailable');$('#billing-status').textContent='';render();}catch{unavailable();}
    };
  }
  try{
    products=(await H.loadCatalog()).products.filter(p=>p.status==='published');lines=C.read(products);render();$('#billing-status').textContent='';
    if(!await serviceReady)throw Error('Service unavailable');available=true;render();
  }catch{
    unavailable();
    if(!products.length){$('#billing-empty').hidden=false;$('#billing-empty').querySelector('h2').textContent='دریافت سبد خرید ممکن نشد';$('#billing-empty').querySelector('p').textContent='انتخاب های قبلی شما حفظ شده‌اند. لطفا صفحه را دوباره بارگذاری کنید.';}
  }
  window.addEventListener('storage',event=>{if(event.key==='hooya-demo-bag'&&products.length&&!submitting&&$('#billing-success').hidden){lines=C.read(products);render();$('#billing-status').textContent='سبد خرید به‌روز شد. انتخاب ها را پیش از ثبت بررسی کنید.';}});
  // Only a verified customer session can restore saved contact information.
  try{const response=await fetch('/api/customer/v1/orders',{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(4000)});if(response.ok){const {orders}=await response.json(),last=orders?.[0];if(last&&!keys.some(key=>!['country','province'].includes(key)&&$('#billing-'+key).value)){for(const key of keys)$('#billing-'+key).value=last.billing[key]||'';render();}}}catch{}
})();
