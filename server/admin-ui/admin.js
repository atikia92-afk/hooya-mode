'use strict';
function adminTimeout(ms){
  if(typeof AbortSignal.timeout==='function')return AbortSignal.timeout(ms);
  const controller=new AbortController();
  setTimeout(()=>controller.abort(),ms);
  return controller.signal;
}
(() => {
  const H = window.Hooya, $ = s => document.querySelector(s), esc = H.escape, num = H.number;
  const STORAGE = 'hooya-catalog-workspace-v1';
  const API = '/admin/api/catalog';
  let catalog, baseline, websiteCatalog, deploymentPending=false, statusFilter = 'all', inventoryOnly = false, view = 'table', selected = new Set(), toastTimer;
  let editingId = null, editingImage = '', editingImages = [], editorSnapshot = '', uploading = false, publishing = false, publishedMessage = '';
  let pendingImages=[];
  let editorBaseProduct=null, conflicts=[], syncing=null, serverSynced=false, syncIssue='', lastSync='', catalogEtag='', generation=0;
  let acceptsChanges=false;
  const clone = value => JSON.parse(JSON.stringify(value));
  const formNumber=value=>{
    const text=String(value??'').trim();if(!text)return null;
    let normalized=text.replace(/[۰-۹]/g,c=>String(c.charCodeAt(0)-1776)).replace(/[٠-٩]/g,c=>String(c.charCodeAt(0)-1632)).replace(/٫/g,'.');
    if(/[\s,٬]/.test(normalized)){if(!/^[+-]?\d{1,3}(?:[\s,٬]\d{3})+(?:\.\d+)?$/.test(normalized))return NaN;normalized=normalized.replace(/[\s,٬]/g,'');}
    return /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)$/.test(normalized)?Number(normalized):NaN;
  };
  const icon = name => `<svg aria-hidden="true"><use href="#i-${name}"/></svg>`;
  const lowStock = p => p.status !== 'archived' && (p.stock === null || p.stock < 3);
  const price = p => p.price === null ? '<span class="unset">تعیین نشده</span>' : `${num(p.price)} <small>تومان</small>`;
  const sameProducts=(a,b)=>!!a&&!!b&&a.products.length===b.products.length&&a.products.every(p=>JSON.stringify(p)===JSON.stringify(b.products.find(x=>x.id===p.id)));
  const stable=value=>Array.isArray(value)?value.map(stable):value&&typeof value==='object'?Object.fromEntries(Object.keys(value).sort().map(k=>[k,stable(value[k])])):value;
  const sameValue=(a,b)=>JSON.stringify(stable(a))===JSON.stringify(stable(b));
  const sameProduct=(a,b)=>sameValue(a?Object.fromEntries(Object.entries(a).filter(([k])=>k!=='updatedAt')):null,b?Object.fromEntries(Object.entries(b).filter(([k])=>k!=='updatedAt')):null);
  function connectionMessage(error,action){
    if(['AbortError','TimeoutError'].includes(error?.name)||/fetch is aborted|aborted|timed? out/i.test(error?.message||''))return 'زمان '+action+' تمام شد. قیمت و تغییرهای شما در این مرورگر محفوظ است؛ اتصال را بررسی و دوباره تلاش کنید.';
    if(error instanceof TypeError||/failed to fetch|network|load failed/i.test(error?.message||''))return 'ارتباط هنگام '+action+' قطع شد. قیمت و تغییرهای شما محفوظ است؛ اتصال را بررسی و دوباره تلاش کنید.';
    return error?.message||'ارتباط برقرار نشد. تغییرهای شما محفوظ است.';
  }
  function catalogChanges(){
    const before=new Map(baseline.products.map(p=>[p.id,p])),after=new Set(catalog.products.map(p=>p.id)),result=[];
    for(const p of catalog.products){
      const old=before.get(p.id);if(!old){result.push({id:p.id,product:p});continue;}
      const set=Object.fromEntries(Object.entries(p).filter(([key,value])=>key!=='id'&&!sameValue(value,old[key]))),unset=Object.keys(old).filter(key=>key!=='id'&&!Object.hasOwn(p,key));
      if(Object.keys(set).length||unset.length)result.push({id:p.id,set,...(unset.length?{unset}:{})});
    }
    for(const p of baseline.products)if(!after.has(p.id))result.push({id:p.id,remove:true});
    return result;
  }
  function acceptRevision(result){
    if(!baseline||result.version!==baseline.version||typeof result.liveVersion!=='string')throw Error('پاسخ نسخه محصولات معتبر نیست. دوباره تلاش کنید.');
    acceptsChanges=result.acceptsChanges===true;serverSynced=true;syncIssue='';
    deploymentPending=result.liveVersion!==baseline.version;
    if(!deploymentPending)websiteCatalog={...clone(baseline),products:baseline.products.filter(p=>p.status==='published').map(clone)};
    lastSync=new Intl.DateTimeFormat('fa-IR',{timeStyle:'short',timeZone:'Asia/Tehran'}).format(new Date());render();
  }
  // Rebase local edits onto the manager's shared catalog. Conflicting products
  // display the server copy; the local copy remains recoverable until reviewed.
  function acceptServer(target,live){
    const before=new Map((baseline?.products||[]).map(p=>[p.id,p])),local=new Map((catalog?.products||[]).map(p=>[p.id,p])),remote=new Map(target.products.map(p=>[p.id,p]));
    const previous=new Map(conflicts.map(c=>[c.id,c])),next=[],reviews=[];
    for(const id of new Set([...local.keys(),...remote.keys(),...previous.keys()])){
      const base=before.get(id),mine=previous.has(id)?previous.get(id).local:local.get(id),theirs=remote.get(id);
      let product;
      if(previous.has(id)&&!sameProduct(mine,theirs))reviews.push({id,local:mine||null,remote:theirs||null}),product=theirs;
      else if(sameProduct(mine,theirs)||sameProduct(mine,base))product=theirs;
      else if(sameProduct(theirs,base))product=mine;
      else reviews.push({id,local:mine||null,remote:theirs||null}),product=theirs;
      if(product)next.push(clone(product));
    }
    // Two offline devices can assign the same automatic code to new products.
    const codes=new Set(target.products.map(p=>H.normalize(p.sku)));
    for(const p of next)if(!remote.has(p.id)&&!before.has(p.id)){
      if(codes.has(H.normalize(p.sku)))p.sku=H.nextSku([...target.products,...next]);
      codes.add(H.normalize(p.sku));
    }
    catalog=H.validate({...clone(target),products:sameProducts({products:next},target)?clone(target.products):next});baseline=clone(target);websiteCatalog=live;conflicts=reviews;
    deploymentPending=live.version!==target.version;serverSynced=true;syncIssue='';lastSync=new Intl.DateTimeFormat('fa-IR',{timeStyle:'short',timeZone:'Asia/Tehran'}).format(new Date());
    saveLocal();render();
  }
  const fieldLabels={name:'نام محصول',sku:'کد محصول',kind:'دسته‌بندی',type:'زیرعنوان',collection:'کالکشن',story:'روایت',tag:'کلیدواژه',description:'توضیحات',price:'قیمت (تومان)',stock:'موجودی کل',sizeStock:'موجودی هر سایز',sizes:'سایزها',colors:'رنگ‌ها',status:'وضعیت',madeToOrder:'دوخت سفارشی',productionDays:'زمان دوخت',dispatchDays:'زمان آماده‌سازی',narrative:'قصه لباس',details:'مشخصات لباس',text:'متن قصه',quote:'جمله برجسته',verse:'شعر',technique:'تکنیک دوخت',embroideryMaterials:'متریال گلدوزی',fabric:'پارچه',lining:'آستر',finishing:'جزئیات تکمیل',fit:'تن‌خور',sizeNotes:'راهنمای سایز',embroideryHours:'زمان هنر دست',lengthCm:'قد لباس',customization:'سفارش‌سازی',care:'نگهداری'};
  function describe(value,key){
    if(value==null||value==='')return 'ثبت نشده';
    if(typeof value==='boolean')return value?'بله':'خیر';
    if(key==='status')return H.statuses[value]||value;if(key==='kind')return H.kinds[value]||value;if(key==='collection')return H.collections[value]||value;
    if(Array.isArray(value))return value.join('، ');
    if(typeof value==='object')return Object.entries(value).map(([k,v])=>(fieldLabels[k]||k)+': '+describe(v,k)).join(' · ');
    return typeof value==='number'?num(value):String(value);
  }
  function renderConflicts(){
    $('#sync-conflicts').hidden=!conflicts.length;
    $('#conflict-list').innerHTML=conflicts.map(c=>{
      const keys=[...new Set([...Object.keys(c.local||{}),...Object.keys(c.remote||{})])].filter(k=>!['id','createdAt','updatedAt','image','images','thumbnail','photo'].includes(k)&&!sameValue(c.local?.[k],c.remote?.[k]));
      const photographs=!sameValue(c.local&&H.images(c.local),c.remote&&H.images(c.remote));
      const copy=(p,title)=>`<div class="conflict-version"><h4>${title}</h4>${p?`<dl>${keys.map(k=>`<div><dt>${esc(fieldLabels[k]||k)}</dt><dd>${esc(describe(p[k],k))}</dd></div>`).join('')}</dl>${photographs?`<div class="conflict-photos">${H.images(p).map(src=>`<img src="${esc(H.imageUrl(src))}" alt="عکس ${esc(p.name)}">`).join('')||'<p>بدون عکس اختصاصی</p>'}</div>`:''}`:'<p>این محصول در این نسخه حذف شده است.</p>'}</div>`;
      return `<article class="conflict-card"><h3>${esc(c.remote?.name||c.local?.name||'محصول')}</h3><div class="conflict-versions">${copy(c.remote,'نسخه فعلی سرور')}${copy(c.local,'تغییرهای این مرورگر')}</div><div class="conflict-actions"><button class="button primary" data-resolve="server" data-conflict="${esc(c.id)}">استفاده از نسخه سرور</button><button class="button secondary" data-resolve="local" data-conflict="${esc(c.id)}">حفظ تغییر من برای انتشار</button></div></article>`;
    }).join('');
  }
  function resolveConflict(id,choice){
    const review=conflicts.find(c=>c.id===id);if(!review)return;
    const product=choice==='local'?review.local:review.remote,next=clone(catalog);next.products=next.products.filter(p=>p.id!==id);if(product)next.products.push(clone(product));
    H.validate(next);catalog=next;conflicts=conflicts.filter(c=>c.id!==id);saveLocal();render();toast(choice==='local'?'تغییر شما برای انتشار حفظ شد.':'نسخه سرور انتخاب شد.');
  }
  function badge(p){
    const live=(websiteCatalog||baseline)?.products.find(x=>x.id===p.id),base=baseline?.products.find(x=>x.id===p.id);
    const local=JSON.stringify(p)!==JSON.stringify(base);
    let label=H.statuses[p.status],style=p.status;
    if(p.status==='published'&&live?.status!=='published'){label=local?'آماده انتشار':'در حال انتشار';style='draft';}
    else if(local)label+=' · تغییرات ارسال نشده';
    return `<span class="badge ${esc(style)}"><i class="dot"></i>${esc(label)}</span>`;
  }
  function formError(message) {
    const error=$('#form-error');error.textContent=message;error.scrollIntoView?.({block:'center',behavior:'smooth'});error.focus?.({preventScroll:true});
  }
  function setGallery(images) {
    editingImages=[...new Set(images)];editingImage=editingImages[0]||'';
    renderGallery();updatePreview();
  }
  function renderGallery() {
    $('#retry-images').hidden=uploading||!pendingImages.length;
    $('#retry-images').textContent='ادامه آپلود '+num(pendingImages.length)+' عکس';
    $('#gallery-preview').innerHTML=editingImages.length?`<ol class="gallery-list" aria-label="تصاویر محصول">${editingImages.map((src,index)=>`<li><button type="button" class="gallery-photo ${index===0?'is-cover':''}" data-gallery-cover="${index}" aria-label="${index===0?'عکس اصلی':'انتخاب عکس '+num(index+1)+' به عنوان عکس اصلی'}" ${uploading?'disabled':''}><img src="${esc(H.imageUrl(src))}" alt="عکس ${num(index+1)} محصول"><span>${index===0?'عکس اصلی':'اصلی شود'}</span></button><button type="button" class="gallery-remove" data-gallery-remove="${index}" aria-label="حذف عکس ${num(index+1)}" ${uploading?'disabled':''}>حذف</button></li>`).join('')}</ol>`:'<p class="gallery-empty">می‌توانید تا ۱۲ عکس برای این محصول اضافه کنید.</p>';
    $('#gallery-count').textContent=num(editingImages.length)+' از ۱۲ عکس';
    $('#remove-image').hidden=!editingImages.length;
    $('.sample-label').hidden=!!editingImages.length;
  }
  const changes = () => {
    if (!catalog || !baseline) return [];
    const before = new Map(baseline.products.map(p => [p.id,p]));
    const after = new Map(catalog.products.map(p => [p.id,p]));
    const result = catalog.products.filter(p => !before.has(p.id) || JSON.stringify(p) !== JSON.stringify(before.get(p.id))).map(p => ({product:p, label:before.has(p.id)?'ویرایش محصول':'محصول جدید'}));
    for (const p of baseline.products) if (!after.has(p.id)) result.push({product:p,label:'حذف از کاتالوگ'});
    return result;
  };
  function toast(message) { $('#toast').textContent = message; $('#toast').classList.add('show'); clearTimeout(toastTimer); toastTimer = setTimeout(() => $('#toast').classList.remove('show'), 4200); }
  function saveLocal() {
    try { localStorage.setItem(STORAGE, JSON.stringify({catalog,baseline,conflicts})); return true; }
    catch { toast('فضای ذخیره مرورگر کافی نیست. نسخه پشتیبان دریافت کنید و حجم تصاویر را کاهش دهید.'); return false; }
  }
  function filtered() {
    const term = H.normalize($('#search').value.trim()), kind = $('#kind-filter').value, collection = $('#collection-filter').value;
    const list = catalog.products.filter(p => (statusFilter === 'all' || p.status === statusFilter) && (!inventoryOnly || lowStock(p)) && (kind === 'all' || p.kind === kind) && (collection === 'all' || H.collectionOf(p) === collection) && (!term || H.normalize(p.name+' '+p.sku+' '+p.type+' '+(H.collections[H.collectionOf(p)]||'')).includes(term)));
    const sort = $('#sort').value;
    list.sort((a,b) => sort === 'name' ? a.name.localeCompare(b.name,'fa') : sort === 'price' ? (a.price ?? Infinity)-(b.price ?? Infinity) : b.updatedAt.localeCompare(a.updatedAt));
    return list;
  }
  function render() {
    if (!catalog) return;
    const all = catalog.products, list = filtered(), pending = changes().length;
    $('#stat-total').textContent = num(all.length); $('#stat-published').textContent = num((websiteCatalog||baseline).products.filter(p=>p.status==='published').length);
    $('#stat-drafts').textContent = num(all.filter(p=>p.status==='draft').length); $('#stat-stock').textContent = num(all.filter(lowStock).length);
    $('#nav-count').textContent = num(all.length); $('#catalog-count').textContent = num(all.length)+' محصول'; $('#tab-total').textContent = num(all.length);
    $('#sync-title').textContent = pending ? num(pending)+' محصول با تغییرهای منتشرنشده' : deploymentPending ? 'در انتظار نمایش تغییرها روی سایت' : publishedMessage ? 'انتشار در سایت تایید شد' : 'کاتالوگ شما به‌روز است';
    $('#sync-copy').textContent = pending ? 'تغییرها در فضای کار ذخیره شده‌اند. برای به‌روزرسانی ویترین، آن‌ها را منتشر کنید.' : publishedMessage || 'می‌توانید محصول جدید اضافه کنید یا جزئیات مجموعه را ویرایش کنید.';
    $('#open-publish').disabled = !pending||!!conflicts.length||!serverSynced; $('#dirty-count').hidden = !pending; $('#dirty-count').textContent = num(pending);
    renderSyncStatus();
    if(conflicts.length){$('#sync-title').textContent=num(conflicts.length)+' محصول نیازمند بررسی دو نسخه';$('#sync-copy').textContent='نسخه سرور در فهرست نمایش داده می‌شود. تغییرهای این مرورگر در بخش زیر محفوظ است؛ پیش از انتشار، نسخه هر محصول را انتخاب کنید.';}
    renderConflicts();if($('#publish-dialog').open)renderPublishSummary();
    $('#catalog-title').childNodes[0].textContent = inventoryOnly ? 'بررسی موجودی ' : 'کاتالوگ محصولات ';
    document.querySelectorAll('[data-status]').forEach(b => { b.setAttribute('aria-selected', String(b.dataset.status===statusFilter)); b.tabIndex = b.dataset.status===statusFilter ? 0 : -1; });
    $('#nav-inventory').classList.toggle('active', inventoryOnly);
    $('#nav-drafts').classList.toggle('active', !inventoryOnly&&statusFilter==='draft');
    $('#nav-products').classList.toggle('active', !inventoryOnly&&statusFilter!=='draft');
    selected = new Set([...selected].filter(id=>list.some(p=>p.id===id)));
    $('#bulk-bar').hidden = !selected.size; $('#selected-count').textContent = num(selected.size)+' محصول انتخاب شده';
    $('#results-count').textContent = 'نمایش '+num(list.length)+' از '+num(all.length)+' محصول';
    if (!list.length) {
      $('#products-region').innerHTML = `<div class="empty-state">${icon('bag')}<h3>${all.length?'محصولی با این فیلتر پیدا نشد':'قصه اولین محصول را شروع کنید'}</h3><p>${all.length?'جست‌وجو یا فیلترها را تغییر دهید.':'نام، تصویر و مشخصات محصول را وارد کنید.'}</p><button class="button secondary" id="empty-action">${all.length?'پاک کردن فیلترها':'افزودن محصول'}</button></div>`;
      $('#empty-action').onclick = () => all.length ? resetFilters() : openEditor();
      return;
    }
    if (view === 'grid') {
      $('#products-region').innerHTML = `<div class="cards">${list.map(p=>`<article class="catalog-card"><div class="card-image">${H.photo(p)}${badge(p)}</div><div class="card-copy"><h3>${esc(p.name)}</h3><p>${esc(p.type || H.kinds[p.kind])}</p><div><span>${price(p)}</span><button data-edit="${p.id}">ویرایش ←</button></div></div></article>`).join('')}</div>`;
    } else {
      $('#products-region').innerHTML = `<div class="product-table-wrap"><table class="product-table"><thead><tr><th><input type="checkbox" id="select-all" aria-label="انتخاب همه نتایج" ${selected.size===list.length?'checked':''}></th><th>محصول</th><th>دسته‌بندی</th><th>قیمت</th><th>موجودی</th><th>وضعیت</th><th><span class="unset">ویرایش</span></th></tr></thead><tbody>${list.map(p=>`<tr><td><input type="checkbox" data-select="${p.id}" aria-label="انتخاب ${esc(p.name)}" ${selected.has(p.id)?'checked':''}></td><td><button class="product-cell" data-edit="${p.id}"><span class="thumb">${H.photo(p)}</span><span><strong>${esc(p.name)}</strong><small>${esc(p.sku || p.id)}</small></span></button></td><td class="category-cell">${H.kinds[p.kind]}</td><td class="price-cell">${price(p)}</td><td>${p.stock===null?'<span class="unset">ثبت نشده</span>':`<span class="stock-value ${p.stock<3?'low':''}"><i class="dot ${p.stock<3?'amber':'green'}"></i>${num(p.stock)} <small>عدد</small></span>`}</td><td>${badge(p)}</td><td><button class="edit-button" data-edit="${p.id}" aria-label="ویرایش ${esc(p.name)}">${icon('edit')}</button></td></tr>`).join('')}</tbody></table></div>`;
      const selectAll = $('#select-all'); selectAll.indeterminate = selected.size>0 && selected.size<list.length;
      selectAll.onchange = () => { selected = selectAll.checked ? new Set(list.map(p=>p.id)) : new Set(); render(); };
    }
  }
  function renderSyncStatus(){
    $('#sync-status').textContent=syncIssue||(!serverSynced?'در حال دریافت نسخه مشترک از سرور…':'آخرین دریافت از سرور: '+lastSync+' · بررسی خودکار هر ۵ ثانیه');
  }
  function resetFilters() { statusFilter='all'; inventoryOnly=false; $('#search').value=''; $('#kind-filter').value='all'; $('#collection-filter').value='all'; selected.clear(); render(); }
  function ask(title, copy, accept='ادامه') {
    $('#confirm-title').textContent=title; $('#confirm-copy').textContent=copy; $('#confirm-yes').textContent=accept;
    $('#confirm-dialog').showModal();
    return new Promise(resolve => {
      const dialog=$('#confirm-dialog');
      function done(value) { dialog.oncancel=null; $('#confirm-no').onclick=null; $('#confirm-yes').onclick=null; dialog.close(); resolve(value); }
      $('#confirm-yes').onclick=()=>done(true); $('#confirm-no').onclick=()=>done(false); dialog.oncancel=e=>{e.preventDefault();done(false);};
    });
  }
  function readEditor() {
    const f = new FormData($('#product-form')), existing = editorBaseProduct||catalog.products.find(p=>p.id===editingId);
    const sizes=f.getAll('size'), sizeStock=Object.fromEntries(sizes.map(s=>[s,formNumber(f.get(sizes.length===1?'stock':'stock-'+s))]));
    const days=key=>formNumber(f.get(key));
    return {
      id:editingId || 'product-'+crypto.randomUUID(), sku:existing?.sku||String(f.get('sku')||'').trim(), name:String(f.get('name')).trim(),
      kind:f.get('kind'), type:String(f.get('type')).trim(), story:existing?.story||'iran', collection:String(f.get('collection')||''), tag:String(f.get('tag')).trim(),
      ...(existing?.thumbnail&&editingImage===existing.image?{thumbnail:existing.thumbnail}:{}),
      photo:Number($('#sample-photo').value), image:editingImage, images:editingImages.slice(), colors:String(f.get('colors')).split(/[,،]/).map(s=>s.trim()).filter(Boolean),
      description:String(f.get('description')).trim(), price:formNumber(f.get('price')),
      stock:sizes.length&&Object.values(sizeStock).every(n=>n!==null)?Object.values(sizeStock).reduce((a,b)=>a+b,0):null,
      sizeStock, madeToOrder:f.get('madeToOrder')==='on', productionDays:days('productionDays'), dispatchDays:days('dispatchDays'),
      narrative:{text:String(f.get('narrativeText')||'').trim(),quote:String(f.get('narrativeQuote')||'').trim(),verse:String(f.get('narrativeVerse')||'').trim()},
      details:{...Object.fromEntries(Object.keys(H.detailFields).map(key=>[key,String(f.get(key)||'').trim()])),embroideryHours:days('embroideryHours'),lengthCm:days('lengthCm'),sizeNotes:Object.fromEntries(sizes.map(size=>[size,String(f.get('fit-'+size)||'').trim()]))},
      sizes, status:f.get('status'), createdAt:existing?.createdAt||existing?.updatedAt||'', updatedAt:existing?.updatedAt || ''
    };
  }
  function editorFingerprint() { const p=readEditor(); delete p.id; return JSON.stringify(p); }
  function updatePreview() {
    const p=readEditor(); $('#preview-name').textContent=p.name||'نام محصول شما'; $('#preview-type').textContent=p.type||'جنس و هنر دوخت';
    if(p.sizes.length!==1)$('#stock').value=Number.isFinite(p.stock)?p.stock:'';
    $('#stock').readOnly=p.sizes.length!==1;
    $('#stock-label').textContent=p.sizes.length>1?'موجودی کل (جمع سایزها)':'موجودی آماده (عدد)';
    $('#stock-help').textContent=p.sizes.length===1?'تعداد موجود برای '+H.sizeLabel(p.sizes[0])+'؛ صفر یعنی ناموجود و مقدار خالی یعنی نامشخص.':p.sizes.length?'موجودی هر سایز را جدا ثبت کنید؛ جمع تعدادها اینجا نمایش داده می‌شود.':'ابتدا حداقل یک سایز را انتخاب کنید.';
    $('#size-inventory').hidden=p.sizes.length<2;
    $('#edit-size-stock').hidden=p.sizes.length<2;
    $('#preview-price').textContent=p.price===null?'قیمت تعیین نشده':Number.isFinite(p.price)?num(p.price)+' تومان':'قیمت معتبر وارد کنید';
    $('#save-product').innerHTML=(p.status==='published'?'ذخیره و ادامه انتشار':'ذخیره محصول')+' '+icon('check');
    $('#editor-photo').innerHTML=H.photo({...p,name:p.name||'پیش‌نمایش محصول'});
  }
  function openEditor(id) {
    if (!catalog || publishing) return;
    if(conflicts.some(c=>c.id===id)){toast('ابتدا نسخه این محصول را در بخش بررسی ویرایش هم‌زمان انتخاب کنید.');return;}
    const p=catalog.products.find(p=>p.id===id) || {name:'',sku:'',kind:'vest',type:'',story:'iran',collection:'',tag:'',description:'',price:null,stock:null,sizes:['M'],colors:[],status:'draft',photo:0,image:''};
    pendingImages=[];
    editingId=id||null;editorBaseProduct=id?clone(p):null; editingImage=p.image; editingImages=H.images(p).slice();
    $('#product-form').reset(); $('#product-form').classList.remove('was-validated'); $('#editor-title').textContent=id?'ویرایش '+p.name:'محصول جدید';
    for (const field of ['name','sku','kind','type','collection','tag','description','price','stock','status']) $('#'+field).value=p[field]??'';
    $('#sku').value=p.sku||H.nextSku(catalog.products);$('#sku').readOnly=true;
    const content=H.contentOf(p);for(const key of Object.keys(H.detailFields))$('#'+key).value=content.details[key];
    $('#embroideryHours').value=content.details.embroideryHours??'';$('#lengthCm').value=content.details.lengthCm??'';
    for(const [field,key] of [['narrativeText','text'],['narrativeQuote','quote'],['narrativeVerse','verse']])$('#'+field).value=content.narrative[key];
    $('#colors').value=p.colors.join(', '); $('#sample-photo').value=p.photo; $('#image-url').value='';
    document.querySelectorAll('[name=size]').forEach(i=>i.checked=p.sizes.includes(i.value));
    $('#madeToOrder').checked=!!p.madeToOrder; $('#productionDays').value=p.productionDays??''; $('#dispatchDays').value=p.dispatchDays??'';
    renderSizeStock(p.sizeStock||(p.sizes.length===1?{[p.sizes[0]]:p.stock}:{}));renderSizeNotes(content.details.sizeNotes);
    $('#form-error').textContent=''; $('#gallery-status').textContent=''; $('#image-file').value=''; renderGallery(); updatePreview(); editorSnapshot=editorFingerprint(); $('#editor').showModal();
  }
  async function closeEditor() {
    if (uploading) return toast('لطفا تا پایان آماده‌سازی تصویر صبر کنید.');
    if ((pendingImages.length||editorFingerprint()!==editorSnapshot) && !await ask('بستن بدون ذخیره؟','تغییرهای ذخیره‌نشده و عکس‌های در انتظار آپلود از این فرم حذف می‌شوند.','بستن ویرایشگر')) return;
    pendingImages=[];
    $('#editor').close();
  }
  $('#product-form').addEventListener('input',e=>{if(!e.target.matches('[name=size]'))updatePreview();});
  function renderSizeNotes(values){
    const sizes=[...document.querySelectorAll('[name=size]:checked')].map(i=>i.value);
    $('#size-notes').innerHTML=sizes.map(size=>`<div class="field"><label for="fit-${esc(size)}">راهنمای ${esc(H.sizeLabel(size))}</label><input id="fit-${esc(size)}" name="fit-${esc(size)}" maxlength="300" value="${esc(values[size]||'')}" placeholder="مثلا مناسب تا سایز ۴۴"></div>`).join('');
  }
  function renderSizeStock(values) {
    const sizes=[...document.querySelectorAll('[name=size]:checked')].map(i=>i.value);
    $('#size-stock').innerHTML=sizes.map(size=>`<label class="size-stock-row"><span dir="ltr">${esc(H.sizeLabel(size))}</span><input name="stock-${esc(size)}" aria-label="موجودی آماده سایز ${esc(size)}" type="text" inputmode="numeric" dir="ltr" maxlength="32" value="${esc(values[size]??'')}" placeholder="نامشخص"></label>`).join('');
    if(sizes.length===1)$('#stock').value=values[sizes[0]]??'';
  }
  document.querySelectorAll('[name=size]').forEach(input=>input.addEventListener('change',()=>{const stocks=[...document.querySelectorAll('#size-stock input')];const values=Object.fromEntries(stocks.map(i=>[i.name.slice(6),i.value]));if(stocks.length===1)values[stocks[0].name.slice(6)]=$('#stock').value;const notes=Object.fromEntries([...document.querySelectorAll('#size-notes input')].map(i=>[i.name.slice(4),i.value]));renderSizeStock(values);renderSizeNotes(notes);updatePreview();}));
  $('#edit-size-stock').onclick=()=>{$('#size-inventory').scrollIntoView({block:'center',behavior:'smooth'});document.querySelector('#size-stock input')?.focus({preventScroll:true});};
  $('#product-form').onsubmit=e=>{
    e.preventDefault(); if(uploading){formError('عکس‌ها هنوز در حال آماده سازی هستند. کمی صبر کنید.');return;} $('#form-error').textContent='';
    $('#product-form').classList.add('was-validated');
    try {
      if($('#product-form').checkValidity&&!$('#product-form').checkValidity()){
        const invalid=$('#product-form').querySelector(':invalid');const details=invalid?.closest('details');if(details)details.open=true;
        const label=invalid?.labels?.[0]?.textContent.replace(/\*/g,'').trim()||'فیلد مشخص شده';
        formError(invalid?.validity.valueMissing?label+' را وارد کنید.':'مقدار «'+label+'» معتبر نیست. عدد و محدوده مجاز آن را بررسی کنید.');invalid?.focus();return;
      }
      if($('#image-url').value.trim()&&!appendImageUrl())return;
      const p=readEditor(); p.updatedAt=new Date().toISOString();p.createdAt=p.createdAt||p.updatedAt;
      if(!editingId||!p.sku){p.sku=H.nextSku(catalog.products);$('#sku').value=p.sku;}
      if (p.sku && catalog.products.some(x=>x.id!==p.id && H.normalize(x.sku)===H.normalize(p.sku))) throw Error('این کد قبلا برای محصول دیگری ثبت شده است.');
      const next=clone(catalog), index=next.products.findIndex(x=>x.id===p.id);
      if(index<0)next.products.unshift(p);else next.products[index]=p;
      H.validate(next);
      const current=catalog.products.find(x=>x.id===p.id);
      pendingImages=[];
      if(editingId&&!sameProduct(current,editorBaseProduct)&&!sameProduct(current,p)){
        conflicts=conflicts.filter(c=>c.id!==p.id);conflicts.push({id:p.id,local:p,remote:current||null});saveLocal();render();$('#editor').close();toast('این محصول هنگام ویرایش شما در سیستم دیگری تغییر کرد. هر دو نسخه برای بررسی نمایش داده شدند.');return;
      }
      catalog=next;editingId=p.id;editorBaseProduct=clone(p);editorSnapshot=editorFingerprint(); publishedMessage=''; const persisted=saveLocal(); render(); $('#editor').close(); toast(persisted?'محصول ذخیره شد. برای به‌روزرسانی سایت، تغییرها را منتشر کنید.':'ذخیره در مرورگر ممکن نشد. پیش از بستن این صفحه نسخه پشتیبان دریافت کنید.');
      if(p.status==='published')$('#open-publish').onclick();
    } catch(error) { formError(error.message); }
  };
  function appendImageUrl(){
    const value=$('#image-url').value.trim();
    if(!value)return true;
    if(!H.safeImage(value)||!value.startsWith('https://')){formError('لینک تصویر باید با https:// شروع شود.');return false;}
    if(editingImages.includes(value)){$('#image-url').value='';return true;}
    if(editingImages.length>=12){formError('هر محصول حداکثر ۱۲ عکس دارد. ابتدا یکی از عکس‌ها را حذف کنید.');return false;}
    $('#form-error').textContent='';setGallery([...editingImages,value]);$('#image-url').value='';return true;
  }
  $('#add-image-url').onclick=()=>{if(!uploading)appendImageUrl();};
  $('#image-url').addEventListener('keydown',e=>{if(e.key==='Enter'){e.preventDefault();if(!uploading)appendImageUrl();}});
  $('#gallery-preview').addEventListener('click',e=>{
    if(uploading)return;
    const remove=e.target.closest('[data-gallery-remove]'),cover=e.target.closest('[data-gallery-cover]');
    if(remove){const index=Number(remove.dataset.galleryRemove);setGallery(editingImages.filter((_,i)=>i!==index));}
    else if(cover){const index=Number(cover.dataset.galleryCover);if(editingImages[index])setGallery([editingImages[index],...editingImages.filter((_,i)=>i!==index)]);}
  });
  $('#remove-image').onclick=async()=>{if(!uploading&&await ask('استفاده از تصویر نمونه؟','همه عکس‌های این ویرایش از محصول کنار گذاشته می‌شوند.','استفاده از نمونه')){pendingImages=[];setGallery([]);$('#image-url').value='';$('#image-file').value='';$('#gallery-status').textContent='';$('#form-error').textContent='';}};
  $('#sample-photo').onchange=updatePreview;
  let canvasType;
  async function encodeImage(file){
    const label='«'+file.name+'»: ';
    if(!file.size)throw Error(label+'فایل خالی است. عکس اصلی را دوباره انتخاب کنید.');
    if(file.size>20*1024*1024)throw Error(label+'حجم فایل بیشتر از ۲۰ مگابایت است. نسخه کوچک‌تری انتخاب کنید.');
    let bytes;try{bytes=new Uint8Array(await file.slice(0,12).arrayBuffer());}catch{throw Error(label+'فایل از روی دستگاه خوانده نشد. عکس را روی دستگاه ذخیره و دوباره انتخاب کنید.');}
    const ascii=(start,end)=>String.fromCharCode(...bytes.slice(start,end));
    const supported=(bytes[0]===255&&bytes[1]===216&&bytes[2]===255)||[137,80,78,71,13,10,26,10].every((b,i)=>bytes[i]===b)||(ascii(0,4)==='RIFF'&&ascii(8,12)==='WEBP');
    const heif=ascii(4,8)==='ftyp'&&/^(heic|heix|heim|heis|mif1)$/.test(ascii(8,12));
    if(!supported&&!heif)throw Error(label+'فایل عکس JPG، PNG، WebP یا HEIC نیست. فایل اصلی عکس را انتخاب کنید.');
    // Let the device decode HEIF locally. Only the re-encoded photo is uploaded.
    const source=heif&&!/^image\/hei[cf]$/i.test(file.type)?file.slice(0,file.size,'image/heic'):file;
    const url=URL.createObjectURL(source),image=new Image();
    let canvas;
    try{
      image.src=url;
      try{await image.decode();}catch{
        if(heif)throw Error(label+'مرورگر نتوانست این عکس HEIC را باز کند. آن را به JPG تبدیل و دوباره انتخاب کنید.');
        throw Error(label+'مرورگر نتوانست عکس را باز کند. فایل ممکن است ناقص یا خراب باشد. عکس را دوباره به JPG یا PNG ذخیره کنید.');
      }
      if(!image.width||!image.height||image.width*image.height>100000000)throw Error(label+'ابعاد عکس بیش از حد بزرگ یا نامعتبر است. نسخه کوچک‌تری انتخاب کنید.');
      canvas=document.createElement('canvas');
      const ctx=canvas.getContext('2d');
      if(!ctx)throw Error(label+'آماده‌سازی عکس در این مرورگر ممکن نشد. مرورگر را به‌روز کنید و دوباره تلاش کنید.');
      // Probe once at one pixel to avoid encoding full-size PNGs on JPEG-only devices.
      if(!canvasType){
        canvas.width=canvas.height=1;
        canvasType=canvas.toDataURL('image/webp').startsWith('data:image/webp;')?'image/webp':'image/jpeg';
      }
      for(const dimension of [1800,1400,1000]){
        const scale=Math.min(1,dimension/Math.max(image.width,image.height));canvas.width=Math.max(1,Math.round(image.width*scale));canvas.height=Math.max(1,Math.round(image.height*scale));
        ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
        for(const quality of [.86,.76,.64]){
          const encoded=canvas.toDataURL(canvasType,quality);
          if(encoded.length<=1300000&&/^data:image\/(webp|jpeg);base64,/.test(encoded))return encoded;
        }
      }
      throw Error('«'+file.name+'»: حجم تصویر هنوز زیاد است. عکس کوچک‌تری انتخاب کنید یا لینک آن را وارد کنید.');
    }catch(error){if(error.message?.startsWith(label))throw error;throw Error(label+'آماده‌سازی عکس انجام نشد. نسخه JPG یا PNG دیگری انتخاب کنید؛ اطلاعات فرم محفوظ است.');}
    finally{
      if(canvas)canvas.width=canvas.height=0;
      image.removeAttribute?.('src');
      URL.revokeObjectURL(url);
    }
  }
  const uploadPath='/admin/api/product-images',partBytes=64*1024;
  function prepareUpload(name,image){
    if(image.length+12<=partBytes)return {name,body:JSON.stringify({image}),type:'application/json'};
    const split=image.indexOf(','),raw=atob(image.slice(split+1));
    const bytes=new Uint8Array(raw.length);
    for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);
    return {name,bytes,type:image.slice(5,image.indexOf(';')),id:crypto.randomUUID(),offset:0};
  }
  async function sendPart(url,type,body,progress){
    for(let attempt=0;attempt<3;attempt++){
      if(attempt){
        $('#gallery-status').textContent=progress+' · تلاش دوباره '+num(attempt)+' از ۲';
        await new Promise(resolve=>setTimeout(resolve,attempt*750));
      }
      let response,result;
      try{
        response=await fetch(url,{method:'POST',credentials:'same-origin',headers:{'Content-Type':type,'X-CSRF-Token':$('#admin-csrf').value},body,signal:adminTimeout(30000)});
        result=await response.json();
      }catch(error){
        // A lost response may be a successful write. Replay exactly these bytes.
        if(response&&!response.ok&&response.status<500&&response.status!==408){
          throw Object.assign(Error(response.status===413?'سرور حجم این عکس را نپذیرفت.':'پاسخ معتبر از سرور عکس دریافت نشد.'),{status:response.status});
        }
        if(attempt<2&&window.navigator?.onLine!==false)continue;
        const message=['TimeoutError','AbortError'].includes(error.name)?'مهلت ارسال این بخش از عکس تمام شد.':response?'پاسخ کامل آپلود دریافت نشد.':'ارتباط هنگام آپلود قطع شد.';
        throw Object.assign(Error(message),{retryable:true});
      }
      if(response.ok)return result;
      if(response.status===409&&result?.nextOffset===0)return result;
      const retryable=response.status===408||response.status>=500;
      if(retryable&&attempt<2)continue;
      throw Object.assign(Error(result?.error||'ذخیره عکس روی سرور انجام نشد.'),{status:response.status,retryable});
    }
  }
  async function uploadImage(job,label){
    let restarted=false;
    while(true){
      const {bytes,offset}=job;
      const body=bytes?bytes.subarray(offset,offset+partBytes):job.body;
      const url=bytes?uploadPath+'?upload='+job.id+'&offset='+offset+'&total='+bytes.length:uploadPath;
      const progress=label+(bytes?' · '+num(Math.floor(100*offset/bytes.length))+'٪':'');
      $('#gallery-status').textContent=progress;
      const result=await sendPart(url,job.type,body,progress);
      if(bytes&&result?.nextOffset===0&&offset>0&&!restarted){
        // The server expired this unfinished photo while the phone was away.
        restarted=true;job.offset=0;continue;
      }
      if(bytes&&offset+body.length<bytes.length){
        if(result?.nextOffset!==offset+body.length)throw Error('پاسخ ادامه آپلود معتبر نیست.');
        job.offset=result.nextOffset;
        continue;
      }
      if(typeof result?.image!=='string'||!/^assets\/products\/uploads\/[a-f0-9]{64}\.(webp|jpg|png)$/.test(result.image))throw Error('پاسخ آپلود عکس معتبر نیست. عکس را دوباره انتخاب کنید.');
      return result.image;
    }
  }
  async function uploadBatch(items,resuming=false){
    if(!items.length||uploading)return;
    uploading=true;$('#save-product').disabled=true;$('#image-file').disabled=true;$('#add-image-url').disabled=true;$('#image-url').disabled=true;$('#remove-image').disabled=true;$('#form-error').textContent='';renderGallery();
    try {
      if(editingImages.length+items.length>12)throw Error('هر محصول حداکثر ۱۲ عکس دارد. اکنون '+num(editingImages.length)+' عکس ثبت شده است.');
      const next=editingImages.slice(),failed=[],errors=[];
      let completed=0;
      for(const [index,item] of items.entries()){
        const label='آپلود عکس '+num(index+1)+' از '+num(items.length);
        $('#gallery-status').textContent=label;
        let job;
        try{
          job=resuming?item:prepareUpload(item.name,await encodeImage(item));
          const ref=await uploadImage(job,label);
          completed++;
          if(!next.includes(ref)){
            // Restore selection order unless the manager has since changed the gallery.
            if(resuming&&job.gallery.length===editingImages.length&&job.gallery.every((src,i)=>src===editingImages[i]))next.splice(job.position,0,ref);
            else next.push(ref);
          }
        }catch(error){
          if(job&&error.retryable){
            job.position=job.position??next.length+failed.length;
            failed.push(job);
          }
          errors.push((job?'«'+job.name+'»: ':'')+error.message);
          if(error.status===401||error.status===403)break;
        }
      }
      if(resuming)pendingImages=[];
      for(const job of failed)job.gallery=next;
      pendingImages=[...pendingImages,...failed].slice(-12);
      const missing=items.length-completed;
      const failure=(missing>1?num(missing)+' عکس اضافه نشد. ':'')+(errors[0]||'')+
        (failed.length?' پیش از ذخیره «ادامه آپلود» را بزنید. نیازی به انتخاب دوباره نیست.':'');
      if(!completed)throw Error(failure);
      const candidate=readEditor();candidate.image=next[0]||'';candidate.images=next;delete candidate.thumbnail;
      const current=clone(catalog);current.products=current.products.filter(p=>p.id!==editingId);current.products.push(candidate);
      if(new TextEncoder().encode(JSON.stringify(current)).length>H.catalogByteLimit)throw Error('حجم اطلاعات محصولات بیشتر از ۴ مگابایت است. عکس‌ها روی سرور محفوظ‌اند؛ اطلاعات محصول را بررسی کنید.');
      const count=next.length-editingImages.length,duplicates=completed-count;
      setGallery(next);
      $('#gallery-status').textContent=[
        count?num(count)+' عکس به گالری اضافه شد.':'',
        duplicates?num(duplicates)+' عکس تکراری بود.':'',
        missing?num(missing)+' عکس اضافه نشد.':'',
        count&&!missing&&!pendingImages.length?'محصول را ذخیره و تغییرها را منتشر کنید.':''
      ].filter(Boolean).join(' ');
      if(missing)formError(failure);
    } catch(error) { $('#gallery-status').textContent='افزودن عکس انجام نشد؛ عکس‌های قبلی حفظ شدند.';formError(error.message); }
    finally { uploading=false;$('#save-product').disabled=false;$('#image-file').disabled=false;$('#image-file').value='';$('#add-image-url').disabled=false;$('#image-url').disabled=false;$('#remove-image').disabled=false;renderGallery(); }
  }
  $('#image-file').onchange=()=>uploadBatch(Array.from($('#image-file').files||[]));
  $('#retry-images').onclick=()=>uploadBatch(pendingImages,true);
  document.addEventListener('click',async e=>{
    const resolution=e.target.closest('[data-resolve]');if(resolution&&!publishing){resolveConflict(resolution.dataset.conflict,resolution.dataset.resolve);return;}
    const edit=e.target.closest('[data-edit]'); if(edit)openEditor(edit.dataset.edit);
    const close=e.target.closest('[data-close]'); if(close){ const id=close.dataset.close; if(id==='editor')await closeEditor();else if(!publishing)$('#'+id).close(); }
    const bulk=e.target.closest('[data-bulk]');
    if(bulk && !publishing){if(conflicts.some(c=>selected.has(c.id))){toast('ابتدا نسخه محصولات هم‌زمان ویرایش‌شده را انتخاب کنید.');return;} const state=bulk.dataset.bulk; if(!await ask('تغییر وضعیت محصولات',`وضعیت ${num(selected.size)} محصول به «${state==='published'?'آماده انتشار':H.statuses[state]}» تغییر کند؟`,'ذخیره وضعیت'))return;
      catalog.products.forEach(p=>{if(selected.has(p.id)){p.status=state;p.updatedAt=new Date().toISOString();}}); selected.clear(); const persisted=saveLocal(); render(); toast(persisted?'وضعیت محصولات ذخیره شد. تغییرها هنوز منتشر نشده‌اند.':'ذخیره در مرورگر ممکن نشد. پیش از بستن صفحه نسخه پشتیبان بگیرید.');if(state==='published')$('#open-publish').onclick(); }
  });
  document.addEventListener('change', e=>{ if(e.target.matches('[data-select]')){ if(e.target.checked)selected.add(e.target.dataset.select);else selected.delete(e.target.dataset.select); render(); } });
  $('#editor').addEventListener('cancel',e=>{e.preventDefault();closeEditor();});
  $('#publish-dialog').addEventListener('cancel',e=>{ if(publishing)e.preventDefault(); });
  $('#add-product').onclick=()=>openEditor(); $('#side-add').onclick=()=>openEditor();
  $('#search').oninput=render; $('#kind-filter').onchange=render; $('#collection-filter').onchange=render; $('#sort').onchange=render;
  document.querySelectorAll('[data-status]').forEach(b=>b.onclick=()=>{statusFilter=b.dataset.status;inventoryOnly=false;selected.clear();render();});
  $('.tabs').addEventListener('keydown',e=>{if(!['ArrowLeft','ArrowRight','Home','End'].includes(e.key))return;e.preventDefault();const tabs=[...document.querySelectorAll('[data-status]')];let i=tabs.indexOf(document.activeElement);i=e.key==='Home'?0:e.key==='End'?tabs.length-1:(i+(e.key==='ArrowLeft'?1:-1)+tabs.length)%tabs.length;tabs[i].click();tabs[i].focus();});
  $('#nav-inventory').onclick=()=>{resetFilters();inventoryOnly=true;render();}; $('#nav-drafts').onclick=()=>{resetFilters();statusFilter='draft';render();};
  $('#nav-products').onclick=resetFilters;
  $('#table-view').onclick=()=>setView('table'); $('#grid-view').onclick=()=>setView('grid');
  function setView(next){view=next;selected.clear();for(const v of ['table','grid']){$('#'+v+'-view').classList.toggle('selected',v===view);$('#'+v+'-view').setAttribute('aria-pressed',String(v===view));}render();}
  $('#clear-selection').onclick=()=>{selected.clear();render();};
  $('#export').onclick=()=>{
    if(!catalog)return; const url=URL.createObjectURL(new Blob([JSON.stringify(catalog,null,2)],{type:'application/json'}));const a=document.createElement('a');a.href=url;a.download='hooya-products-'+new Date().toISOString().slice(0,10)+'.json';a.click();setTimeout(()=>URL.revokeObjectURL(url),1000);toast('نسخه پشتیبان دریافت شد.');
  };
  $('#import').onclick=()=>{if(catalog&&!publishing)$('#import-file').click();};
  $('#import-file').onchange=async()=>{
    const file=$('#import-file').files[0];if(!file)return;
    try { if(file.size>H.catalogByteLimit)throw Error('فایل پشتیبان باید کوچک‌تر از ۴ مگابایت باشد.');const imported=H.validate(JSON.parse(await file.text()));
      if(!await ask('بازیابی کاتالوگ',`فهرست فعلی با ${num(imported.products.length)} محصول فایل جایگزین می‌شود. این تغییر تا انتشار، روی سایت اعمال نمی‌شود.`,'بازیابی فایل'))return;
      catalog={...clone(imported),version:baseline.version};const persisted=saveLocal();resetFilters();toast(persisted?'فایل بازیابی شد. تغییرها را بررسی و منتشر کنید.':'ذخیره در مرورگر ممکن نشد. پیش از بستن صفحه نسخه پشتیبان بگیرید.');
    } catch(error){toast(error.message);} finally{$('#import-file').value='';}
  };
  function renderPublishSummary(){
    $('#publish-summary').innerHTML=`<div class="change-list">${changes().map(c=>`<div><strong>${esc(c.product.name)}</strong><span>${esc(c.label)} · ${c.product.status==='published'?'نمایش در سایت':H.statuses[c.product.status]}</span></div>`).join('')}</div>`;
    $('#publish-submit').disabled=publishing||!!conflicts.length||!changes().length||!serverSynced;
  }
  $('#open-publish').onclick=()=>{
    if(conflicts.length){toast('ابتدا نسخه محصولات هم‌زمان ویرایش‌شده را انتخاب کنید.');return;}
    renderPublishSummary();
    $('#publish-error').textContent='';$('#publish-login').hidden=true;$('#publish-dialog').showModal();
  };
  async function confirmWebsiteVersion(expected,attempt=0){
    if(baseline.version!==expected)return;
    try{
      const response=await fetch(API+'?baseVersion='+encodeURIComponent(expected),{cache:'no-store',credentials:'same-origin',signal:adminTimeout(45000)});
      if(response.ok){const result=await response.json();if(baseline.version!==expected)return;const live=result.unchanged&&result.version===expected&&result.liveVersion===expected?{...clone(baseline),products:baseline.products.filter(p=>p.status==='published').map(clone)}:result.liveCatalog;if(live&&H.validate(live).version===expected){websiteCatalog=live;deploymentPending=false;publishedMessage='انتشار این تغییرها در سایت تایید شد.';render();toast('انتشار در سایت تایید شد.');return;}}
    }catch{}
    if(attempt<29)setTimeout(()=>confirmWebsiteVersion(expected,attempt+1),3000);
    else{publishedMessage='ارسال انجام شده، اما انتشار در سایت هنوز تایید نشده است. کمی بعد صفحه را دوباره باز کنید.';render();}
  }
  $('#publish-form').onsubmit=async e=>{
    e.preventDefault();if(publishing)return;publishing=true;$('#publish-submit').disabled=true;$('#publish-error').textContent='';
    try {
      const previousVersion=baseline.version;
      await refreshCatalog(true);
      if(conflicts.length)throw Error('نسخه جدید سرور دریافت شد. ابتدا دو نسخه محصول را در داشبورد بررسی و انتخاب کنید.');
      if(!changes().length){$('#publish-dialog').close();toast('تغییرهای شما قبلا روی سرور ثبت شده‌اند.');if(deploymentPending)confirmWebsiteVersion(baseline.version);return;}
      if(baseline.version!==previousVersion)throw Error('تغییرهای سیستم دیگر دریافت و به فهرست اضافه شد. فهرست به‌روز را بررسی و دوباره ارسال کنید.');
      H.validate(catalog);
      generation++;
      const submitted=clone(catalog),body=acceptsChanges?{changes:catalogChanges(),baseVersion:baseline.version}:{catalog:submitted,baseVersion:baseline.version};
      const response=await fetch(API,{method:'POST',credentials:'same-origin',headers:{'Content-Type':'application/json','X-CSRF-Token':$('#admin-csrf').value},body:JSON.stringify(body),signal:adminTimeout(60000)});
      if(response.status===401||(response.redirected&&new URL(response.url,location.href).pathname==='/admin/login')){$('#publish-login').hidden=false;throw Error('نشست مدیریت منقضی شده است. دوباره وارد شوید؛ تغییرهای محلی شما محفوظ است.');}
      let result;
      try{result=await response.json();}catch(error){
        if(['AbortError','TimeoutError'].includes(error.name))throw error;
        if(response.status===413)throw Error('حجم اطلاعات محصولات بیش از حد مجاز است. تعداد یا حجم عکس‌ها را کاهش دهید؛ تغییرهای محلی شما محفوظ است.');
        if([502,503,504].includes(response.status))throw Error('سرور موقتا پاسخ نمی‌دهد. کمی بعد دوباره ارسال کنید؛ تغییرهای محلی شما محفوظ است.');
        throw Error('پاسخ معتبر از سرور دریافت نشد. دوباره ارسال کنید؛ تغییرهای محلی شما محفوظ است.');
      }
      if(!response.ok){if(response.status===401)$('#publish-login').hidden=false;if(response.status===409)await refreshCatalog(true);throw Error(result.error||'ارسال انجام نشد. تغییرهای محلی شما محفوظ است.');}
      const next=H.validate(result.catalog||{...submitted,version:result.version});if(result.liveCatalog)websiteCatalog=H.validate(result.liveCatalog);else if(result.liveVersion===next.version)websiteCatalog={...clone(next),products:next.products.filter(p=>p.status==='published').map(clone)};catalog=next;baseline=clone(next);conflicts=[];catalogEtag='';saveLocal();deploymentPending=result.status!=='live';publishedMessage=deploymentPending?'تغییرها روی سرور ذخیره شدند؛ نمایش آن‌ها در سایت در حال بررسی است.':'انتشار این تغییرها در سایت تایید شد.';render();$('#publish-dialog').close();toast(deploymentPending?'تغییرها ثبت شدند. منتظر تایید انتشار روی سایت باشید.':'انتشار در سایت تایید شد.');if(deploymentPending)confirmWebsiteVersion(next.version);
    }catch(error){$('#publish-error').textContent=connectionMessage(error,'ثبت تغییرها');}
    finally{publishing=false;renderPublishSummary();}
  };
  window.addEventListener('beforeunload',e=>{if(publishing || uploading || ($('#editor').open&&(pendingImages.length||editorFingerprint()!==editorSnapshot))){e.preventDefault();e.returnValue='';}});
  async function refreshCatalog(required=false){
    if(!required&&(document.hidden||publishing))return;
    if(syncing)return syncing;
    const requestGeneration=generation;
    syncing=(async()=>{
      try{
        const url=baseline?API+'?baseVersion='+encodeURIComponent(baseline.version):API;
        const response=await fetch(url,{cache:'no-store',credentials:'same-origin',headers:catalogEtag?{'If-None-Match':catalogEtag}:{},signal:adminTimeout(45000)});
        if(response.status===401){$('#publish-login').hidden=false;throw Error('نشست مدیریت منقضی شده است؛ دوباره وارد شوید. تغییرهای این مرورگر محفوظ است.');}
        if(response.status===304){syncIssue='';lastSync=new Intl.DateTimeFormat('fa-IR',{timeStyle:'short',timeZone:'Asia/Tehran'}).format(new Date());renderSyncStatus();return;}
        if(!response.ok)throw Error('دریافت نسخه مشترک انجام نشد. اتصال را بررسی و «دریافت آخرین تغییرها» را بزنید.');
        let result;try{result=await response.json();}catch(error){if(['AbortError','TimeoutError'].includes(error.name))throw error;throw Error('پاسخ معتبر از سرور محصولات دریافت نشد. دوباره تلاش کنید؛ تغییرهای شما محفوظ است.');}
        if(requestGeneration!==generation)return;
        if(result.unchanged){acceptRevision(result);return;}
        const target=H.validate(result.catalog),live=H.validate(result.liveCatalog);acceptsChanges=result.acceptsChanges===true;
        acceptServer(target,live);catalogEtag=response.headers?.get('ETag')||'';
      }catch(error){syncIssue=connectionMessage(error,'دریافت آخرین تغییرها');if(catalog)render();if(required)throw Error(syncIssue);}
      finally{syncing=null;}
    })();
    return syncing;
  }
  $('#refresh-catalog').onclick=()=>refreshCatalog();
  async function boot() {
    $('#today').textContent=new Intl.DateTimeFormat('fa-IR',{dateStyle:'long',timeZone:'Asia/Tehran'}).format(new Date());
    try {
      let saved;try{const raw=localStorage.getItem(STORAGE);if(raw){saved=JSON.parse(raw);H.validate(saved.catalog);H.validate(saved.baseline);for(const c of saved.conflicts||[])for(const p of [c.local,c.remote])if(p){H.validate({...saved.catalog,products:[p]});if(p.id!==c.id)throw Error('Invalid saved review');}}}catch{saved=null;}
      let snapshot;try{snapshot=H.validate(JSON.parse($('#admin-catalog-snapshot')?.textContent||'null'));}catch{}
      if(saved){catalog=saved.catalog;baseline=saved.baseline;conflicts=saved.conflicts||[];websiteCatalog=snapshot||baseline;render();}
      else if(snapshot){catalog=clone(snapshot);baseline=clone(snapshot);websiteCatalog=snapshot;render();}
      await refreshCatalog(true);
      if(deploymentPending)confirmWebsiteVersion(baseline.version);
    }catch(error){if(catalog){render();return;}$('#sync-title').textContent='دریافت کاتالوگ انجام نشد';$('#sync-copy').textContent=error.message;$('#products-region').innerHTML='<div class="error-state"><h3>ارتباط با کاتالوگ برقرار نشد</h3><p>صفحه را دوباره بارگذاری کنید. تغییرهای ذخیره‌شده شما در مرورگر محفوظ‌اند.</p><button class="button secondary" onclick="location.reload()">تلاش دوباره</button></div>';}
  }
  boot();
  setInterval(()=>refreshCatalog(),5000);document.addEventListener('visibilitychange',()=>refreshCatalog());window.addEventListener('focus',()=>refreshCatalog());
})();

// Notify the owner while working on products without downloading customer data.
(()=>{
 let fetchingOrders=false;
 async function refreshOrderBadge(){
  if(document.hidden||fetchingOrders)return;fetchingOrders=true;
  try{const response=await fetch('/admin/api/order-counts',{cache:'no-store',credentials:'same-origin',signal:adminTimeout(5000)});if(!response.ok)throw Error('Orders unavailable');const {unread,counts={}}=await response.json();if(!Number.isSafeInteger(unread))return;
   for(const id of ['nav-orders','top-orders']){const link=document.getElementById(id);if(link)link.textContent=unread?'سفارش ها · '+new Intl.NumberFormat('fa-IR').format(unread)+' تازه':'سفارش ها';}
   const notice=document.getElementById('dashboard-orders-copy');if(notice)notice.textContent=new Intl.NumberFormat('fa-IR').format((counts.received||0)+(counts.payment_review||0))+' سفارش ثبت شده برای بررسی · '+new Intl.NumberFormat('fa-IR').format(unread)+' سفارش دیده نشده';
  }catch{const notice=document.getElementById?.('dashboard-orders-copy');if(notice)notice.textContent='ارتباط با سفارش ها برقرار نشد؛ برای بررسی یا تلاش دوباره، بخش سفارش ها را باز کنید.';}finally{fetchingOrders=false;}
 }
 refreshOrderBadge();setInterval(refreshOrderBadge,5000);document.addEventListener('visibilitychange',refreshOrderBadge);window.addEventListener('focus',refreshOrderBadge);
})();
