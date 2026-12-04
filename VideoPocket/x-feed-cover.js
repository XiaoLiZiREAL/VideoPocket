(() => {
  if(window!==window.top)return;
  const marker='[data-testid="videoPlayer"],[data-testid="videoComponent"]';
  let shown,host,button,pending,epoch=0,hideTimer;
  function poster(img){
    try{
      const u=new URL(img.currentSrc || img.src);
      if(u.origin!=='https://pbs.twimg.com' || u.username || u.password)return null;
      return /^\/(?:(?:amplify_video|ext_tw_video)_thumb\/\d{1,22}\/(?:pu\/)?img\/|tweet_video_thumb\/)[\w-]+(?:\.(?:jpe?g|png|webp)(?::(?:thumb|small|medium|large|orig))?)?$/i.test(u.pathname)?u.origin+u.pathname:null;
    }catch{return null;}
  }
  function identify(img){
    const article=img?.closest('article'),area=img?.closest(marker);
    if(!article || !img.isConnected || area?.querySelector('video') || img.closest('a[href*="/photo/"]') ||
       img.closest('[hidden],[inert],[aria-hidden="true"]'))return null;
    const image=poster(img);if(!image)return null;
    const r=img.getBoundingClientRect();
    if(r.width<100 || r.height<65 || r.bottom<1 || r.right<1 || r.top>=innerHeight || r.left>=innerWidth ||
       !img.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return null;
    const ids=new Set();
    for(const time of article.querySelectorAll('a[href] time')){
      const a=time.closest('a');
      if(time.closest('article')!==article || a.origin!==location.origin)continue;
      const id=/^\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})\/?$/.exec(a.pathname)?.[1];if(id)ids.add(id);
    }
    return ids.size===1?{img,article,poster:image,xPost:[...ids][0]}:null;
  }
  function same(a,b){return !!a && !!b && a.img===b.img && a.article===b.article && a.poster===b.poster && a.xPost===b.xPost;}
  function remove(){clearTimeout(hideTimer);epoch++;pending=null;shown=null;host?.remove();host=null;button=null;}
  function later(){if(!host)return;clearTimeout(hideTimer);if(!pending)hideTimer=setTimeout(remove,210);}
  function display(target){
    if(same(target,shown))return;
    remove();shown=target;
    host=document.createElement('div');
    host.style.cssText='all:initial;position:fixed;z-index:2147483647';
    const r=target.img.getBoundingClientRect();host.style.left=Math.max(0,r.left+8)+'px';host.style.top=Math.max(0,r.top+8)+'px';
    const shadow=host.attachShadow({mode:'closed'});
    button=document.createElement('button');button.type='button';button.textContent='下载视频';
    button.style.cssText='border:1px solid #fff8;border-radius:16px;background:#18232c;color:white;padding:6px 12px;font:600 13px/18px system-ui;cursor:pointer;box-shadow:0 1px 5px #0005';
    host.addEventListener('pointerenter',()=>clearTimeout(hideTimer));
    host.addEventListener('pointerleave',later);
    button.addEventListener('click',async e=>{
      e.preventDefault();e.stopPropagation();
      if(!e.isTrusted || pending || !same(shown,identify(target.img)))return;
      const now=target.img.getBoundingClientRect();
      if(Math.abs(now.left-r.left)>3 || Math.abs(now.top-r.top)>3){remove();return;}
      const id=crypto.randomUUID().replaceAll('-',''),v=epoch;pending={id,target};button.disabled=true;button.textContent='正在查找…';
      try{
        const reply=await chrome.runtime.sendMessage({type:'PAGE_X_FEED_COVER',xPost:target.xPost,poster:target.poster,attemptId:id});
        if(epoch===v)button.textContent=Number.isInteger(reply?.id)?'已开始下载':'请播放后重试';
      }catch{if(epoch===v)button.textContent='请播放后重试';}
      finally{if(epoch===v){pending=null;hideTimer=setTimeout(remove,1800);}}
    });
    shadow.append(button);document.documentElement.append(host);
  }
  document.addEventListener('pointerover',e=>{
    if(e.target===host){clearTimeout(hideTimer);return;}
    if(pending)return;
    const area=e.target?.closest?.(marker);
    let img=e.target instanceof HTMLImageElement?e.target:null;
    if(!img && area && !area.querySelector('video')){
      const imgs=[...area.querySelectorAll('img')].filter(im=>poster(im) && im.checkVisibility());
      if(imgs.length===1)img=imgs[0];
    }
    const target=img && identify(img);
    if(!target){later();return;}clearTimeout(hideTimer);display(target);
  },{capture:true,passive:true});
  document.addEventListener('pointerout',()=>{if(host)later();},{capture:true,passive:true});
  addEventListener('scroll',()=>{if(host)remove();},{capture:true,passive:true});
  addEventListener('resize',remove);addEventListener('pagehide',remove);
  chrome.runtime.onMessage.addListener((m,_s,reply)=>{
    if(m?.type!=='VP_CONFIRM_X_COVER')return;
    const p=pending;
    reply({ok:!!p && p.id===m.attemptId && p.target.xPost===m.xPost && p.target.poster===m.poster && same(p.target,identify(p.target.img))});
  });
})();
