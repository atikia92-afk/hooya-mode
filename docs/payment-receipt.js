'use strict';
window.HooyaReceipt={async read(file){
 if(!file||!['image/jpeg','image/png','image/webp'].includes(file.type))throw Error('فقط تصویر JPG، PNG یا WebP انتخاب کنید.');
 if(file.size>10*1024*1024)throw Error('حجم تصویر باید کمتر از ۱۰ مگابایت باشد.');
 const url=URL.createObjectURL(file),image=new Image();
 try{
  image.src=url;await image.decode();if(image.naturalWidth<100||image.naturalHeight<100||image.naturalWidth*image.naturalHeight>48000000)throw Error('یک تصویر خوانا از رسید انتخاب کنید.');
  const scale=Math.min(1,2200/Math.max(image.naturalWidth,image.naturalHeight)),canvas=document.createElement('canvas');canvas.width=Math.round(image.naturalWidth*scale);canvas.height=Math.round(image.naturalHeight*scale);const ctx=canvas.getContext('2d');ctx.fillStyle='#fff';ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(image,0,0,canvas.width,canvas.height);
  const dataUrl=canvas.toDataURL('image/jpeg',.88),data=dataUrl.split(',')[1];if(!data||data.length>4194304)throw Error('حجم تصویر رسید زیاد است؛ تصویر کوچک‌تری انتخاب کنید.');return{mime:'image/jpeg',data};
 }catch(error){throw Error(error.message?.includes('تصویر')?error.message:'تصویر باز نشد؛ عکس دیگری انتخاب کنید.');}finally{URL.revokeObjectURL(url);}
}};
