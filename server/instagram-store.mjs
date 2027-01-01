import fs from 'node:fs/promises';
import path from 'node:path';
import {createCipheriv,createDecipheriv,hkdfSync,randomBytes,randomUUID} from 'node:crypto';

// One writer (hooya-admin). The directory and master key already live outside
// the web root. Use a separate key and a new nonce for every atomic snapshot.
export function createInstagramStore(directory,secret){
 const file=path.join(directory,'instagram.enc');
 const key=hkdfSync('sha256',secret,'hooya','instagram-state-v1',32);
 let tail=Promise.resolve(),current;
 function serial(work){
  const operation=tail.then(work);
  tail=operation.catch(()=>{});
  return operation;
 }
 async function read(){
  if(current)return current;
  try{
   const bytes=await fs.readFile(file);
   const decipher=createDecipheriv('aes-256-gcm',key,bytes.subarray(0,12));
   decipher.setAuthTag(bytes.subarray(12,28));
   current=JSON.parse(Buffer.concat([decipher.update(bytes.subarray(28)),decipher.final()]).toString('utf8'));
  }catch(error){
   if(error.code!=='ENOENT')throw error;
   current={revision:0,rules:[],seen:{},pending:[],enabledAt:0};
  }
  return current;
 }
 async function save(state){
  const iv=randomBytes(12),cipher=createCipheriv('aes-256-gcm',key,iv);
  const data=Buffer.concat([cipher.update(JSON.stringify(state),'utf8'),cipher.final()]);
  const temporary=file+'.'+randomUUID()+'.tmp';
  try{
   const handle=await fs.open(temporary,'wx',0o600);
   try{
    await handle.writeFile(Buffer.concat([iv,cipher.getAuthTag(),data]));
    await handle.sync();
   }finally{await handle.close();}
   await fs.rename(temporary,file);
   current=state;
  }finally{await fs.unlink(temporary).catch(()=>{});}
 }
 return {
  read(select=state=>state){return serial(async()=>structuredClone(select(await read())));},
  update(change){
   // Never wait on a network call inside the lock. A false result skips the write.
   return serial(async()=>{
    const state=structuredClone(await read()),result=change(state);
    if(result!==false)await save(state);
    return result;
   });
  }
 };
}
