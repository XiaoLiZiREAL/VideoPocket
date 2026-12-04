export function weiboLink(value){
  if(typeof value!=='string' || value.length>4096)return null;
  try{
    const u=new URL(value);
    if(!['https://weibo.com','https://www.weibo.com'].includes(u.origin) || u.username || u.password)return null;
    const m=/^\/(\d{1,20})\/([a-zA-Z0-9]{5,22})\/?$/.exec(u.pathname);
    return m?{author:m[1],code:m[2],page:u.origin+'/'+m[1]+'/'+m[2]}:null;
  }catch{return null;}
}

// Executed in the isolated world of an existing, user-opened Weibo post.
export async function inspectWeiboPost(author,code){
  const same=()=>['https://www.weibo.com','https://weibo.com'].includes(location.origin) && location.pathname.replace(/\/$/,'')==='/'+author+'/'+code;
  if(!same())return null;
  const control=new AbortController(),stop=()=>control.abort();
  addEventListener('pagehide',stop,{once:true});
  try{
    const res=await fetch('/ajax/statuses/show?id='+encodeURIComponent(code),{credentials:'same-origin',redirect:'error',signal:AbortSignal.any([control.signal,AbortSignal.timeout(6000)])});
    if(res.status!==200 || !/^application\/json\b/i.test(res.headers.get('content-type')||'') || !res.body)return null;
    const reader=res.body.getReader(),decoder=new TextDecoder();let size=0,text='';
    for(;;){const {done,value}=await reader.read();if(done)break;if((size+=value.length)>1024*1024)return null;text+=decoder.decode(value,{stream:true});}
    const d=JSON.parse(text+decoder.decode()),info=d.page_info,media=info?.media_info;
    if(d.mblogid!==code || d.user?.idstr!==author || d.visible?.type!==0 || d.retweeted_status || info?.object_type!=='video' || !media || !same())return null;
    const asset=value=>{
      try{
        const u=new URL(value);
        return ['https:','http:'].includes(u.protocol) && !u.username && !u.password && !u.port && !u.hash &&
          u.hostname==='f.video.weibocdn.com' && /^\/o0\/[\w-]+\.mp4$/.test(u.pathname)?u.pathname:null;
      }catch{return null;}
    };
    const declared=new Set(['mp4_720p_mp4','mp4_hd_url','mp4_sd_url','stream_url_hd','stream_url'].map(k=>asset(media[k])).filter(Boolean));
    const players=[...document.querySelectorAll('article video')].filter(v=>!v.mediaKeys && /^https:\/\//.test(v.currentSrc) && declared.has(asset(v.currentSrc)));
    if(players.length!==1 || !Number.isFinite(Number(media.duration)) || Number(media.duration)<=0)return null;
    return {url:players[0].currentSrc,duration:Number(media.duration),title:'微博 '+(d.user.screen_name || author)+' '+code};
  }catch{return null;}finally{removeEventListener('pagehide',stop);control.abort();}
}
