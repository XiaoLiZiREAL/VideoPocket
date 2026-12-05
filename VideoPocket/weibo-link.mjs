const alphabet='0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ';
export function weiboCode(mid){
  if(typeof mid!=='string' || !/^[1-9]\d{11,19}$/.test(mid))return null;
  const result=[];
  for(let end=mid.length;end>0;end-=7){
    let n=Number(mid.slice(Math.max(0,end-7),end)),s='';
    do{s=alphabet[n%62]+s;n=Math.floor(n/62);}while(n);
    result.unshift(end>7?s.padStart(4,'0'):s);
  }
  return result.join('');
}
export function weiboMid(code){
  if(typeof code!=='string' || !/^[0-9A-Za-z]{5,12}$/.test(code))return null;
  const parts=[];
  for(let end=code.length;end>0;end-=4){
    const n=[...code.slice(Math.max(0,end-4),end)].reduce((v,c)=>v*62+alphabet.indexOf(c),0);
    if(n>=10000000)return null;parts.unshift(end>4?String(n).padStart(7,'0'):String(n));
  }
  const mid=parts.join('');return weiboCode(mid)===code?mid:null;
}
export function weiboLink(value){
  if(typeof value!=='string' || value.length>4096)return null;
  try{
    const u=new URL(value);
    if(u.username || u.password)return null;
    const mobile=u.origin==='https://m.weibo.cn',desktop=['https://weibo.com','https://www.weibo.com'].includes(u.origin);
    if(!mobile && !desktop)return null;
    const a=/^\/(detail|status)\/([a-zA-Z0-9]+)\/?$/.exec(u.pathname);
    if(a && (mobile || a[1]==='detail')){
      const mid=/^[1-9]\d{11,19}$/.test(a[2])?a[2]:a[1]==='status'?weiboMid(a[2]):null;
      const code=weiboCode(mid);
      return code?{mid,code,page:u.origin+'/'+a[1]+'/'+a[2],desktop:'https://weibo.com/detail/'+mid}:null;
    }
    if(!desktop)return null;
    const tv=/^\/tv\/show\/(1034:\d{12,22})\/?$/.exec(u.pathname);
    if(tv)return {object:tv[1],page:u.origin+'/tv/show/'+tv[1]};
    const m=/^\/(\d{1,20})\/([a-zA-Z0-9]{5,22})\/?$/.exec(u.pathname);
    return m?{author:m[1],code:m[2],page:u.origin+'/'+m[1]+'/'+m[2]}:null;
  }catch{return null;}
}

// Executed in the isolated world of an existing, user-opened Weibo post.
export async function inspectWeiboPost(author,code,selection,mid,object){
  const same=()=>['https://www.weibo.com','https://weibo.com'].includes(location.origin) && location.pathname.replace(/\/$/,'')==='/'+author+'/'+code;
  if(!same())return null;
  const control=new AbortController(),stop=()=>control.abort();
  addEventListener('pagehide',stop,{once:true});
  try{
    const res=await fetch('/ajax/statuses/show?id='+encodeURIComponent(code),{credentials:'same-origin',redirect:'error',signal:AbortSignal.any([control.signal,AbortSignal.timeout(6000)])});
    if(res.status!==200 || !/^application\/json\b/i.test(res.headers.get('content-type')||'') || !res.body)return null;
    const reader=res.body.getReader(),decoder=new TextDecoder();let size=0,text='';
    for(;;){const {done,value}=await reader.read();if(done)break;if((size+=value.length)>1024*1024)return null;text+=decoder.decode(value,{stream:true});}
    const d=JSON.parse(text+decoder.decode()),info=d.page_info,mix=d.mix_media_info?.items;
    if(d.mblogid!==code || (mid && d.idstr!==mid) || d.user?.idstr!==author || d.visible?.type!==0 || d.retweeted_status || !same())return null;
    const asset=value=>{
      try{
        const u=new URL(value);
        return ['https:','http:'].includes(u.protocol) && !u.username && !u.password && !u.port && !u.hash &&
          u.hostname==='f.video.weibocdn.com' && /^\/o0\/[\w-]+\.mp4$/.test(u.pathname)?u.pathname:null;
      }catch{return null;}
    };
    const multiple=Array.isArray(mix) && mix.length>0;
    if(object && (!multiple && info?.object_id!==object || multiple && mix.filter(e=>e?.type==='video' && e.id===object).length!==1))return null;
    if(multiple && mix.length>32)return null;
    const rows=multiple?mix.map((entry,index)=>({id:entry?.id,index,media:entry?.type==='video'?entry.data?.media_info:null})):
      [{media:info?.object_type==='video'?info.media_info:null}];
    const existing=[...document.querySelectorAll('article video')].filter(v=>!v.mediaKeys && /^https:\/\//.test(v.currentSrc));
    for(const r of rows)r.declared=new Set(['mp4_720p_mp4','mp4_hd_url','mp4_sd_url','stream_url_hd','stream_url'].map(k=>asset(r.media?.[k])).filter(Boolean));
    const choices=[];
    for(const row of rows){
      const {id,index,media,declared}=row;
      if(object && multiple && id!==object)continue;
      if(!media || (multiple && (typeof id!=='string' || !/^[\w:-]{1,100}$/.test(id) || rows.some(r=>r!==row && r.id===id))))continue;
      if(rows.some(r=>r!==row && [...declared].some(u=>r.declared.has(u))))continue;
      const players=existing.filter(v=>declared.has(asset(v.currentSrc)));
      if(players.length!==1 || !Number.isFinite(Number(media.duration)) || Number(media.duration)<=0)continue;
      const v=players[0],current=asset(v.currentSrc),best=asset(media.mp4_720p_mp4);
      const known=v.videoWidth>0 && v.videoHeight>0;
      const lower=known?Math.min(v.videoWidth,v.videoHeight)<720:
        (current===asset(media.mp4_sd_url) || current===asset(media.stream_url)) && current!==asset(media.mp4_hd_url) && current!==asset(media.stream_url_hd);
      let higher;
      if(best && best!==current && lower){const u=new URL(media.mp4_720p_mp4);u.protocol='https:';higher=u.href;}
      choices.push({url:v.currentSrc,duration:Number(media.duration),title:'微博 '+(d.user.screen_name || author)+' '+code+(multiple?' 第 '+(index+1)+' 项':''),...(multiple && {id,index}),...(higher && {higher})});
    }
    if(selection?.source)return choices.find(i=>i.url===selection.source) || null;
    if(selection)return multiple?choices.find(i=>i.id===selection.id && i.index===selection.index &&
      (!selection.asset || rows[i.index].declared.has(selection.asset)) && (selection.duration===undefined || selection.duration===i.duration)) || null:null;
    if(multiple && !object)return choices.length?{choices:choices.map(({id,index,duration,url})=>({id,index,duration,asset:asset(url)}))}:null;
    return choices[0] || null;
  }catch{return null;}finally{removeEventListener('pagehide',stop);control.abort();}
}
