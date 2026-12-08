(() => {
  if(window!==top || globalThis.__videoPocketXTextCard)return;
  globalThis.__videoPocketXTextCard=true;
  const cache=new Map(),transfers=new Map(),official=/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/;
  const route=/^\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})\/?$/;
  let state,frame,hidden=true,hudVersion=0;
  const idOf=u=>official.test(u.origin) && !u.username && !u.password && route.exec(u.pathname)?.[1];
  const visible=n=>n?.isConnected && !n.closest('[hidden],[inert],[aria-hidden="true"]') &&
    n.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && n.getClientRects().length>0;
  const inView=n=>{const r=n.getBoundingClientRect();return r.bottom>0 && r.right>0 && r.top<innerHeight && r.left<innerWidth;};
  // Only inspect the post explicitly opened by the user. Replies and the
  // home feed do not start a metadata lookup when they are scrolled past.
  function current(inViewport){
    const xPost=idOf(location);
    if(!xPost || hidden || (inViewport && document.hidden) || [...document.querySelectorAll('[role="dialog"]')].some(visible))return;
    let result;
    for(const time of document.querySelectorAll('article a[href] time')){
      const link=time.closest('a'),article=time.closest('article');
      if(!article || !link || idOf(link)!==xPost || !visible(time))continue;
      if(result || article.parentElement.closest('article') || article.querySelector('article,[data-testid="quoteTweet"],video,[data-testid="videoPlayer"],[data-testid="videoComponent"],[data-testid="tweetPhoto"],a[href*="/photo/"],img[src*="video_thumb/"],img[src*="tweet_video_thumb/"]'))return;
      const texts=article.querySelectorAll('[data-testid="tweetText"]'),text=texts[0];
      if(texts.length!==1 || !visible(text) || text.closest('button,a,[role="button"]') ||
         (inViewport && !inView(article)))return;
      result={xPost,page:location.href,link,text,article};
    }
    return result;
  }
  const same=(a,b)=>!!a && !!b && a.page===b.page && a.article===b.article && a.text===b.text && a.link===b.link;
  function clear(){state?.host?.remove();state=null;}
  function schedule(){
    if(!frame && (state || idOf(location)))frame=requestAnimationFrame(()=>{frame=0;render();});
  }
  function mounted(s){return state===s && s.host.isConnected && s.host.previousElementSibling===s.text && same(s,current(false));}
  function paint(s,r){
    const button=s?.controls?.get(r.key)?.button;
    if(!button)return;
    button.disabled=!r.done;button.textContent=r.label;button.title=r.title || '';
  }
  function finish(r,failed,title){
    r.done=true;r.label=failed?'重试下载':'已保存';r.title=title;paint(state,r);
    // Keep active transfers across SPA remounts. Limit only old outcomes.
    if(transfers.size>32)for(const [k,v] of transfers){if(v.done && v!==r)transfers.delete(k);if(transfers.size<=32)break;}
  }
  function show(s,items){
    const pair=items.length===2,host=document.createElement('span');
    (globalThis.__videoPocketControls??=new WeakSet()).add(host);
    host.style.cssText='display:block;max-width:100%;margin:6px 0;width:'+(pair?'min(100%, 460px)':'max-content');
    const root=host.attachShadow({mode:'closed'});
    let gallery=root;
    if(pair){
      gallery=document.createElement('span');
      gallery.style.cssText='display:grid;grid-template-columns:repeat(auto-fit,minmax(min(130px,100%),1fr));gap:8px';
      root.append(gallery);
    }
    s.controls=new Map();s.host=host;
    for(const item of items){
      let slot=gallery,label;
      if(pair){
        slot=document.createElement('span');slot.style.cssText='display:flex;min-width:0;align-items:start;flex-direction:column;gap:4px';
        const image=document.createElement('img');image.referrerPolicy='no-referrer';image.alt='';image.src=item.poster;
        image.style.cssText='display:block;width:100%;aspect-ratio:16/9;object-fit:contain;background:#16181c;border-radius:8px';
        label=document.createElement('span');label.id='vp-'+item.promoRole;
        label.textContent=(item.promoRole==='cover'?'封面片段':'正文片段')+(Number.isInteger(item.duration) && item.duration>0?' · '+item.duration+' 秒':'');
        label.style.cssText='font:600 13px/18px system-ui,sans-serif';slot.append(image,label);gallery.append(slot);
      }
      addButton(s,item,slot,label);
    }
    s.text.after(host);
  }
  function addButton(s,item,slot,label){
    const button=document.createElement('button');
    button.type='button';button.textContent='下载视频';button.setAttribute('aria-live','polite');
    if(label)button.setAttribute('aria-describedby',label.id);
    button.style.cssText='appearance:none;cursor:pointer;color:white;background:#173f36;border:1px solid #ffffff66;border-radius:16px;padding:5px 11px;font:600 13px/18px system-ui,sans-serif';
    const key=JSON.stringify([s.xPost,item.mediaId,item.poster,item.promoRole]),control={button,item};
    slot.append(button);s.controls.set(key,control);
    if(transfers.has(key))paint(s,transfers.get(key));
    button.addEventListener('click',async e=>{
      e.stopPropagation();e.preventDefault();
      if(!e.isTrusted || control.pending || button.disabled || !mounted(s) || transfers.get(key)?.done===false)return;
      const attemptId=crypto.randomUUID().replaceAll('-','');
      const record={key,attemptId,done:false,label:'正在获取…'};
      transfers.set(key,record);paint(s,record);control.pending=attemptId;
      try{
        const r=await chrome.runtime.sendMessage({type:'PAGE_X_TEXT_CARD_SAVE',page:s.page,xPost:s.xPost,attemptId,
          mediaId:item.mediaId,poster:item.poster,...(item.promoRole && {promoRole:item.promoRole})});
        if(record.done)return;
        if(!r?.ok || !(Number.isInteger(r.id) || r.jobId))throw Error(r?.error || '下载未开始，请重试。');
        record.label=r.queued?'已排队':'已开始下载';record.title=r.message || '按 Ctrl+J 查看下载进度';paint(state,record);
      }catch(error){
        if(!record.done)finish(record,true,error.message);
      }finally{control.pending=null;}
    });
  }
  function clips(r){
    if(!r.hasVideo)return [];
    if(!Array.isArray(r.clips))return r.mediaId && r.poster?[r]:[];
    const clips=r.clips;
    if(clips.length!==2 || !clips.every(i=>i?.mediaId && i.poster) ||
       clips[0].promoRole!=='cover' || clips[1].promoRole!=='main' ||
       clips[0].mediaId===clips[1].mediaId || clips[0].poster===clips[1].poster)return [];
    return clips;
  }
  function render(){
    const now=current(!state?.host);
    if(!same(state,now) || (state?.host && (!state.host.isConnected || state.host.previousElementSibling!==state.text)))clear();
    if(!now || state?.host)return;
    const s=state ||= now,k=now.page;
    let entry=cache.get(k);
    if(!entry){
      entry={};cache.set(k,entry);
      if(cache.size>24)cache.delete(cache.keys().next().value);
      chrome.runtime.sendMessage({type:'PAGE_X_TEXT_CARD_INFO',page:k,xPost:now.xPost}).then(r=>{
        if(r?.ok){entry.done=true;entry.items=clips(r);}
      }).catch(()=>{}).finally(()=>{
        if(entry.done){schedule();return;}
        entry.retryAt=Date.now()+15000;
      });
    }
    if(entry.done && entry.items.length)show(s,entry.items);
  }
  chrome.runtime.onMessage.addListener((m,sender,reply)=>{
    if(sender.id!==chrome.runtime.id)return;
    if(m?.type==='VP_CAPTURE_HUD'){hudVersion++;hidden=!!m.hidden;if(hidden)clear();else schedule();return;}
    if(m?.type==='VP_X_FILE_RESULT'){
      for(const r of transfers.values())if(r.attemptId===m.attemptId){finish(r,!!m.failed,m.message || '');break;}
      return;
    }
    if(m?.type==='VP_CONFIRM_X_TEXT_CARD'){
      const s=state;
      const c=s?.controls?.get(JSON.stringify([m.xPost,m.mediaId,m.poster,m.promoRole]));
      reply({ok:!!c?.pending && m.attemptId===c.pending && m.xPost===s.xPost && m.page===s.page && mounted(s)});
    }
  });
  new MutationObserver(schedule).observe(document.documentElement,{childList:true,subtree:true,attributes:true,
    attributeFilter:['href','src','hidden','inert','aria-hidden','data-testid','role']});
  function retry(e){
    const entry=cache.get(location.href);
    if(e.isTrusted && entry?.retryAt && Date.now()>=entry.retryAt)cache.delete(location.href);
    schedule();
  }
  globalThis.navigation?.addEventListener('currententrychange',retry);
  for(const e of ['popstate','pageshow','online'])addEventListener(e,retry,{passive:true});
  for(const e of ['resize','scroll'])addEventListener(e,schedule,{passive:true});
  document.addEventListener('visibilitychange',schedule,{passive:true});
  for(const e of ['focusin','pointerover'])document.addEventListener(e,retry,{passive:true});
  addEventListener('pagehide',()=>{clear();cache.clear();});
  chrome.runtime.sendMessage({type:'VP_QUERY_HUD'}).then(r=>{if(!hudVersion){hidden=!!r?.hidden;schedule();}}).catch(()=>{});
})();
