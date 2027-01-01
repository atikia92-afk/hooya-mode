import {postLink} from './instagram-replies.mjs';

const base='https://graph.instagram.com/';
const version='v27.0/';
export const validToken=value=>typeof value==='string'&&/^[\x21-\x7e]{32,4096}$/.test(value);

export function createInstagramClient(request=fetch){
 // Only the refresh endpoint requires a token parameter. Never forward URLs,
 // bearer tokens, raw fetch errors, paging links or Graph diagnostics to the UI.
 async function graph(route,token,body){
  let result;
  try{
   const refresh=route==='refresh_access_token';
   const url=refresh?base+route+'?'+new URLSearchParams({grant_type:'ig_refresh_token',access_token:token}):base+version+route;
   const response=await request(url,{
    method:body?'POST':'GET',redirect:'error',signal:AbortSignal.timeout(5500),
    headers:refresh?{}:{Authorization:'Bearer '+token,...(body?{'Content-Type':'application/json'}:{})},
    ...(body?{body:JSON.stringify(body)}:{})
   });
   const data=await response.json();
   if(response.ok&&data&&!data.error)return data;
   result=data?.error?.code===190||response.status===401?'token':
    response.status===429||[4,17,32,613].includes(data?.error?.code)?'limit':
    response.status===403||[10,200].includes(data?.error?.code)?'permission':'rejected';
  }catch{result='network';}
  throw Object.assign(Error('Instagram request failed'),{reason:result});
 }
 return {
  async connect(token,username){
   const profile=await graph('me?fields=user_id,username',token);
   if(typeof profile.user_id!=='string'||!/^\d{1,32}$/.test(profile.user_id)||profile.username?.toLowerCase()!==username)
    throw Object.assign(Error('Different Instagram account'),{reason:'account'});
   const subscription=await graph(profile.user_id+'/subscribed_apps?subscribed_fields=comments',token,{});
   if(subscription.success!==true)throw Error('Subscription failed');
   return {id:profile.user_id,username,token};
  },
  async media(account,cursor){
   const params=new URLSearchParams({fields:'id,permalink,caption',limit:'50'});
   if(cursor)params.set('after',cursor);
   const data=await graph(account.id+'/media?'+params,account.token);
   const posts=[];
   for(const item of data.data){
    const link=postLink(item.permalink);
    if(link&&typeof item.id==='string'&&/^\d{1,32}$/.test(item.id))
     posts.push({...link,mediaId:item.id,label:String(item.caption||'').replace(/\s+/g,' ').slice(0,72)});
   }
   return {posts,cursor:data.paging?.next?data.paging?.cursors?.after||'':''};
  },
  async refresh(account){
   const data=await graph('refresh_access_token',account.token);
   if(!validToken(data.access_token))throw Error('No new token');
   return data.access_token;
  },
  async send(account,comment,text){
   const data=await graph(account.id+'/messages',account.token,{recipient:{comment_id:comment},message:{text}});
   if(!data.message_id)throw Error('Missing message confirmation');
  },
  async reply(account,comment){
   const data=await graph(comment+'/replies',account.token,{message:'مشخصات این مدل رو برات دایرکت کردیم 🤍'});
   if(!data.id)throw Error('Missing reply confirmation');
  }
 };
}
