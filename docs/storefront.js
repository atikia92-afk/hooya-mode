'use strict';
(async () => {
  const H=window.Hooya, esc=H.escape, $=s=>document.querySelector(s);
  const legacyProduct=new URLSearchParams(window.location.search).get('product');
  if(legacyProduct){window.location.replace('product.html?product='+encodeURIComponent(legacyProduct));return;}
  const C=window.HooyaCart,isCatalog=$('#main').dataset.catalog==='full';
  let products=[], bag=[], currentFilter='all',currentCollection='',query='',loadError=false;
  const productHref=id=>'product.html?product='+encodeURIComponent(id);
  const price=p=>p.price===null?'برای اطلاعات بیشتر با هویا در ارتباط باشید':H.number(p.price)+' تومان';
  function render(){
    const matching=products.filter(p=>(currentFilter==='all'||p.kind===currentFilter)&&(!currentCollection||H.collectionOf(p)===currentCollection)&&(!query||H.normalize(p.name+' '+p.type+' '+p.tag+' '+p.description+' '+JSON.stringify(H.contentOf(p))+' '+(H.collections[H.collectionOf(p)]||'')).includes(H.normalize(query))));
    const list=isCatalog?H.newest(matching):H.latest(products,4);
    $('#product-grid').innerHTML=list.map(p=>`<article class="product-card"><div class="product-image-wrap"><a class="product-view" data-product="${p.id}" href="${productHref(p.id)}" aria-label="مشاهده ${esc(p.name)}">${H.photo(p)}</a><a class="product-quick" data-product="${p.id}" href="${productHref(p.id)}" aria-label="انتخاب ${esc(p.name)}">+</a></div><div class="product-meta"><div><a class="product-name" data-product="${p.id}" href="${productHref(p.id)}">${esc(p.name)}</a></div></div><div class="product-bottom"><span class="catalog-price">${p.price!==null?esc(price(p)):''}${p.stock===0?' · ناموجود':''}</span><a data-product="${p.id}" href="${productHref(p.id)}">داستان این لباس ←</a></div></article>`).join('');
    $('#empty-state').hidden=!!list.length;
    $('#empty-state').textContent=loadError?'دریافت محصولات ممکن نشد. لطفا صفحه را دوباره بارگذاری کنید.':currentCollection&&!query&&currentFilter==='all'?'در حال حاضر لباسی در این کالکشن برای نمایش نیست.':products.length?'لباسی با این انتخاب پیدا نشد. واژه یا فیلتر دیگری را امتحان کنید.':'مجموعه تازه هویا به‌زودی در اینجا قرار می‌گیرد.';
    $('#collection-title').textContent=isCatalog?(currentCollection?H.collections[currentCollection]:'جهان هویا'):'تازه های هویا';
    let status=currentCollection?`کالکشن ${H.collections[currentCollection]}`:'';
    if(query)status+=(status?' · ':'')+`جست‌وجو: «${query}»`;$('#filter-status').textContent=status;
    if(status){const clear=document.createElement('button');clear.className='filter-clear';clear.textContent='نمایش همه';clear.onclick=resetFilters;$('#filter-status').append(clear);}
    document.querySelectorAll('[data-filter]').forEach(b=>{b.hidden=b.dataset.filter!=='all'&&!products.some(p=>p.kind===b.dataset.filter);b.classList.toggle('selected',b.dataset.filter===currentFilter);b.setAttribute('aria-pressed',String(b.dataset.filter===currentFilter));});
    document.querySelectorAll('[data-category]').forEach(a=>{a.hidden=a.dataset.category!=='all'&&!products.some(p=>p.kind===a.dataset.category);});
    document.querySelectorAll('.collection-tabs [data-collection]').forEach(b=>{const selected=b.dataset.collection===(currentCollection||'all');b.classList.toggle('selected',selected);b.setAttribute('aria-pressed',String(selected));});
    document.querySelectorAll('[data-collection-count]').forEach(span=>{span.textContent=H.number(span.dataset.collectionCount==='all'?products.length:products.filter(p=>H.collectionOf(p)===span.dataset.collectionCount).length);});
    window.HooyaProductMotion?.sync($('#product-grid'));
  }
  function syncCollectionUrl(){const url=new URL(window.location.href);if(currentCollection)url.searchParams.set('collection',currentCollection);else url.searchParams.delete('collection');if(currentFilter!=='all')url.searchParams.set('kind',currentFilter);else url.searchParams.delete('kind');if(query)url.searchParams.set('q',query);else url.searchParams.delete('q');url.hash='collection';window.history.pushState(null,'',url);}
  function chooseCollection(id){if(!isCatalog){window.location.href='products.html'+(id==='all'?'':'?collection='+encodeURIComponent(id))+'#collection';return;}if(id!=='all'&&!Object.hasOwn(H.collections,id))return;currentCollection=id==='all'?'':id;currentFilter='all';query='';$('#search-input').value='';syncCollectionUrl();render();$('#collection').scrollIntoView({behavior:'smooth'});}
  function resetFilters(){chooseCollection('all');}
  function updateBag(){
    bag=C.normalize(bag,products);const stored=C.save(bag),count=C.totals(bag,products).count;
    $('#bag-count').textContent=H.number(count);$('#bag-open').setAttribute('aria-label',`سبد خرید، ${H.number(count)} لباس`);return stored;
  }
  document.addEventListener('click',e=>{
    if(e.target.closest('#menu-dialog a'))$('#menu-dialog').close();
    const collection=e.target.closest('[data-collection]');if(collection&&!e.metaKey&&!e.ctrlKey&&!e.shiftKey&&!e.altKey){e.preventDefault();chooseCollection(collection.dataset.collection);}
    const filter=e.target.closest('[data-filter]');if(filter){currentFilter=filter.dataset.filter;query='';syncCollectionUrl();render();}
    const category=e.target.closest('[data-category]');if(category){if(!isCatalog)return;e.preventDefault();currentFilter=category.dataset.category;currentCollection='';query='';syncCollectionUrl();render();}
  });
  $('#search-open').onclick=()=>$('#search-dialog').showModal();if($('#craft-more'))$('#craft-more').onclick=()=>$('#craft-dialog').showModal();$('#menu-open').onclick=()=>$('#menu-dialog').showModal();
  $('#search-form').onsubmit=e=>{e.preventDefault();query=$('#search-input').value.trim();if(!isCatalog){window.location.href='products.html?q='+encodeURIComponent(query)+'#collection';return;}currentFilter='all';currentCollection='';syncCollectionUrl();render();$('#search-dialog').close();$('#collection').scrollIntoView({behavior:'smooth'});};
  document.querySelectorAll('dialog').forEach(d=>d.addEventListener('click',e=>{if(e.target===d){const r=d.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)d.close();}}));
  $('#filter-status').textContent='';
  try{const snapshot=H.validate(JSON.parse($('#catalog-snapshot')?.textContent||'null'));products=snapshot.products.filter(p=>p.status==='published');}catch{}
  // Activate the embedded collection immediately; refreshing it must not block browsing.
  bag=C.read(products);
  const action=new URLSearchParams(window.location.search);
  if(!isCatalog&&(action.has('collection')||action.has('kind')||action.has('q')||action.get('search')==='1')){window.location.replace('products.html?'+action.toString()+'#collection');return;}
  if(action.get('bag')==='1'){window.location.replace('cart.html');return;}
  currentFilter=Object.hasOwn(H.kinds,action.get('kind'))?action.get('kind'):'all';query=action.get('q')||'';$('#search-input').value=query;
  currentCollection=Object.hasOwn(H.collections,action.get('collection'))?action.get('collection'):'';
  render();if(!loadError)updateBag();
  window.addEventListener('popstate',()=>{const id=new URLSearchParams(window.location.search).get('collection');currentCollection=Object.hasOwn(H.collections,id)?id:'';const params=new URLSearchParams(window.location.search);currentFilter=Object.hasOwn(H.kinds,params.get('kind'))?params.get('kind'):'all';query=params.get('q')||'';$('#search-input').value=query;render();});
  if(action.get('search')==='1')$('#search-dialog').showModal();
  window.addEventListener('storage',e=>{if(e.key==='hooya-demo-bag'&&!loadError){bag=C.read(products);updateBag();}});
  if(action.has('search')||action.has('bag')){action.delete('search');action.delete('bag');const suffix=action.toString();window.history.replaceState(null,'',window.location.pathname+(suffix?'?'+suffix:'')+window.location.hash);}
  try{
    const catalog=await H.loadCatalog();products=catalog.products.filter(p=>p.status==='published');
    bag=C.read(products);render();updateBag();
  }catch{
    loadError=true;
    if(!products.length)render();
    $('#filter-status').textContent='به‌روزرسانی قیمت و موجودی انجام نشد. ';
    const retry=document.createElement('button');retry.className='filter-clear';retry.textContent='تلاش مجدد';retry.onclick=()=>window.location.reload();$('#filter-status').append(retry);
  }
})();
