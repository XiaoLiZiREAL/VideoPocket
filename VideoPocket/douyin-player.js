(() => {
  if(location.origin!=='https://open.douyin.com' || location.pathname!=='/player/video' || parent===window ||
     location.ancestorOrigins[0]!==chrome.runtime.getURL('').slice(0,-1))return;
  const q=new URLSearchParams(location.search),id=q.get('vid');
  if(q.getAll('vid').length!==1 || !/^\d{12,22}$/.test(id||'') || q.get('autoplay')!=='0')return;
  let protectedPlayer=false;document.addEventListener('encrypted',()=>{protectedPlayer=true;},{capture:true});
  const start=Date.now(),timer=setInterval(async()=>{
    if(Date.now()-start>25000 || protectedPlayer){clearInterval(timer);return;}
    const vs=document.querySelectorAll('video');if(vs.length!==1)return;
    const v=vs[0];if(v.mediaKeys || !v.paused || v.currentTime>0.25 || v.readyState<1 || !v.videoWidth || !v.videoHeight || !Number.isFinite(v.duration) || v.duration<=0)return;
    if(!/^https:\/\/v\d+[a-z0-9-]*\.douyinvod\.com\//.test(v.currentSrc))return;
    clearInterval(timer);
    const url=v.currentSrc, width=v.videoWidth, height=v.videoHeight,duration=v.duration;
    const msg={type:'VP_DOUYIN_PUBLIC_PLAYER',id,url,width,height,duration};
    const control=new AbortController();const stop=()=>control.abort();
    for(const event of ['encrypted','emptied','loadstart'])v.addEventListener(event,stop,{once:true,signal:control.signal});
    addEventListener('pagehide',stop,{once:true,signal:control.signal});
    try{
      const response=await fetch(url,{mode:'cors',credentials:'omit',redirect:'error',signal:control.signal});
      if(response.status!==200 || !response.body || response.url!==url || v.currentSrc!==url || v.mediaKeys || protectedPlayer ||
         !/^video\/mp4(?:\s*;|$)/i.test(response.headers.get('content-type')||''))throw Error();
      const length=response.headers.get('content-length');
      const size=length===null?null:Number(length);
      if(size!==null && (!Number.isSafeInteger(size) || size<32 || size>4*1024**3))throw Error();
      parent.postMessage({...msg,body:response.body,size},location.ancestorOrigins[0],[response.body]);
    }catch{stop();parent.postMessage({...msg,failed:true},location.ancestorOrigins[0]);}
  },180);
  addEventListener('pagehide',()=>clearInterval(timer),{once:true});
})();
