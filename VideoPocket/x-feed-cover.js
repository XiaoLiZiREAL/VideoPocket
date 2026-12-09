(() => {
  if(window!==window.top || globalThis.__videoPocketXFeedCover)return;
  globalThis.__videoPocketXFeedCover=true;
  const marker='[data-testid="videoPlayer"],[data-testid="videoComponent"]';
  const requests=new Map();
  // Store only card identifiers and outcomes, never DOM nodes from a scrolled feed.
  const receipts=new Map();
  let scrollCount=0,captureHidden=false,captureEpoch=0;
  const key=t=>JSON.stringify([t.xPost,t.poster,t.ordinal]);
  function paintResult(record){
    if(!record?.message || !button)return false;
    button.textContent=record.failed?'重试下载':'已保存';button.title=record.message;
    if(record.failed && !requests.has(record.id))button.disabled=false;
    return true;
  }
  let shown,host,button,epoch=0,hideTimer,pointer,frame=0,coverFrame=0;
  const officialLink=a=>a && !a.username && !a.password && /^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(a.origin);
  function poster(img){
    try{
      const u=new URL(img.currentSrc || img.src);
      if(u.origin!=='https://pbs.twimg.com' || u.username || u.password)return null;
      return /^\/(?:(?:amplify_video|ext_tw_video)_thumb\/\d{1,22}\/(?:pu\/)?img\/|tweet_video_thumb\/)[\w-]+(?:\.(?:jpe?g|png|webp)(?::(?:thumb|small|medium|large|orig))?)?$/i.test(u.pathname)?u.origin+u.pathname:null;
    }catch{return null;}
  }
  function paintedCover(node,area,anchor,article,visible){
    const root=area || anchor;
    if(!root || !article || (anchor && !/^https?:$/.test(anchor.protocol)) || root.closest('article')!==article ||
       root.querySelector('video,article,'+marker) || root.querySelectorAll('img').length!==1)return;
    const thumb=root.querySelector('img'),image=poster(thumb);
    if(!image || !thumb.complete || !thumb.naturalWidth || getComputedStyle(thumb).opacity!=='0' ||
       thumb.closest('a[href]')!==anchor || thumb.closest('[hidden],[inert]'))return;
    const concealed=thumb.closest('[aria-hidden="true"]');
    if(concealed && (!anchor || concealed!==anchor.parentElement || concealed.parentElement?.closest('[aria-hidden="true"]')))return;
    const key=u=>u?.replace(/\.(?:jpe?g|png|webp)(?::(?:thumb|small|medium|large|orig))?$/i,'');
    const mates=[...thumb.parentElement.children].filter(el=>['DIV','SPAN'].includes(el.tagName) &&
      !el.closest('[hidden],[inert]') && el.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) &&
      getComputedStyle(el).backgroundImage!=='none');
    if(mates.length!==1)return;
    const img=mates[0],r=img.getBoundingClientRect(),t=thumb.getBoundingClientRect();
    if(key(poster({src:/^url\("([^"]+)"\)$/.exec(getComputedStyle(img).backgroundImage)?.[1]}))!==key(image) ||
       img.closest('[aria-hidden="true"]')!==concealed)return;
    if(['left','top','width','height'].some(k=>Math.abs(r[k]-t[k])>1) || r.width<100 || r.height<65)return;
    const owns=(x,y)=>{const el=document.elementsFromPoint(x,y).find(el=>el!==host);return !!el && root.contains(el) && el.closest('a[href]')===anchor;};
    const left=Math.max(0,r.left+8),top=Math.max(0,r.top+8);
    if(visible && (left+80>r.right || top+28>r.bottom || !owns(left+4,top+4) || !owns(left+78,top+25)))return;
    // X places a play glyph above the artwork. The pointer may hit that glyph,
    // but text or another destination outside the painted rectangle is ineligible.
    if(node!==img && (!pointer || pointer[0]<r.left || pointer[0]>=r.right || pointer[1]<r.top || pointer[1]>=r.bottom ||
       !owns(...pointer)))return;
    return {img,thumb,anchor,image};
  }
  function articlePosts(article,node){
    const scoped=globalThis.videoPocketSearchPostForNode?.(article,node);
    if(scoped===null)return null;
    if(scoped)return new Set([scoped]);
    const ids=new Set();
    for(const time of article.querySelectorAll('a[href] time')){
      const a=time.closest('a');
      if(time.closest('article')!==article || !officialLink(a))continue;
      const id=/^\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})\/?$/.exec(a.pathname)?.[1];if(id)ids.add(id);
    }
    return ids;
  }
  function scrolledAway(t){
    if(t.clickScroll===scrollCount || t.page!==location.href || Date.now()-t.at>90000 ||
       t.article.isConnected!==false || t.img.isConnected || t.img.closest('article')!==t.article)return false;
    if(t.clickThumb){
      if(t.clickThumb.isConnected || t.clickThumb.closest('article')!==t.article || t.clickThumb.src!==t.src ||
         t.clickThumb.srcset!==t.srcset || poster(t.clickThumb)!==t.poster)return false;
    }else if(t.img!==t.area || !t.css?.valid())return false;
    if(t.thumb && (t.img.parentElement!==t.thumb.parentElement || t.img.closest('a[href]')!==t.anchor ||
       t.img.style.backgroundImage!==t.paint))return false;
    if(t.ordinal && (t.img.href!==t.href || t.img.querySelectorAll('img').length!==1 || t.img.querySelector('img')!==t.clickThumb))return false;
    const posts=articlePosts(t.article,t.img);
    return posts?.size===1 && posts.has(t.xPost);
  }
  function identify(node,visible=true){
    const article=node?.closest?.('article'),anchor=node?.closest?.('a[href]');
    const area=node?.closest?.(marker) || (anchor?.querySelectorAll(marker).length===1 ? anchor.querySelector(marker) : null);
    if(!article || !node.isConnected || area && (area.querySelector('video') || area.closest('article')!==article) || node.closest('a[href*="/photo/"]'))return null;
    const match=anchor && /^\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})\/video\/([1-4])\/?$/.exec(anchor.pathname);
    const numbered=match && area && officialLink(anchor);
    if(match && !numbered)return null;
    const paint=!match && (area || anchor) &&
      (!(node instanceof HTMLImageElement) || !node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) &&
      paintedCover(node,area,anchor,article,visible);
    if(!paint && node.closest('[hidden],[inert],[aria-hidden="true"]'))return null;
    const img=numbered?anchor:paint?paint.img:node;
    const css=!numbered && img===area && !anchor && !area.querySelector('img') && globalThis.videoPocketCssCover?.(area);
    if(!numbered && !(img instanceof HTMLImageElement) && !css && !paint)return null;
    if(numbered && (anchor.querySelector('video') || area.closest('[hidden],[inert],[aria-hidden="true"]')))return null;
    const thumb=numbered?(anchor.querySelectorAll('img').length===1?anchor.querySelector('img'):null):img;
    const image=paint?.image || css || (thumb?poster(thumb):null);if(!image && !numbered)return null;
    const r=img.getBoundingClientRect();
    if(visible && (r.width<100 || r.height<65 || r.bottom<1 || r.right<1 || r.top>=innerHeight || r.left>=innerWidth ||
       !img.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})))return null;
    const ids=articlePosts(article,img);
    if(!ids)return null;
    if(numbered){
      // When no timestamp is rendered, the numbered link must belong directly
      // to this article's player, without enclosing another player or article.
      const nested=anchor.querySelectorAll(marker);
      const bound=anchor.closest('article')===article && !anchor.querySelector('article') &&
        ((!nested.length && anchor.closest(marker)===area) || nested.length===1 && nested[0]===area);
      return (ids.size?ids.has(match[1]):bound)?{img,area,article,poster:image || '',xPost:match[1],ordinal:Number(match[2])}:null;
    }
    return ids.size===1?{img,area,article,poster:image,xPost:[...ids][0],...(paint && {thumb:paint.thumb,anchor})}:null;
  }
  function same(a,b){return !!a && !!b && a.img===b.img && a.area===b.area && a.article===b.article && a.poster===b.poster && a.xPost===b.xPost && a.ordinal===b.ordinal && a.thumb===b.thumb && a.anchor===b.anchor;}
  // X may replace a cover with a paused player before the public post lookup
  // finishes. Keep the original component and first video for this click only.
  function watchMount(t){
    const area=t.area;
    if(!area || !t.poster || !globalThis.MutationObserver || area.querySelector('video'))return;
    let player,invalid=false;
    const revoke=()=>{invalid=true;};
    const select=v=>{
      if(player && player!==v)revoke();
      if(!player){
        player=v;
        for(const event of ['encrypted','error','abort'])v.addEventListener(event,revoke);
      }
    };
    const changes=rows=>{
      for(const row of rows){
        if(row.type==='attributes'){
          const n=row.target;
          if(player && (n===player || n.localName==='source' && n.parentElement===player) &&
              row.oldValue && row.oldValue!==n.getAttribute(row.attributeName))revoke();
          continue;
        }
        for(const n of row.addedNodes){
          if(n.nodeType!==1)continue;
          if(n.matches('video'))select(n);else for(const v of n.querySelectorAll('video'))select(v);
        }
        for(const n of row.removedNodes)if(player && (n===player || n.contains?.(player) ||
            n.localName==='source' && row.target===player))revoke();
      }
    };
    const observer=new MutationObserver(changes);
    observer.observe(area,{childList:true,subtree:true,attributes:true,attributeOldValue:true,attributeFilter:['src','poster']});
    const expected=/^https:\/\/pbs\.twimg\.com\/(ext_tw_video|amplify_video)_thumb\/(\d+)\//.exec(t.poster);
    const gif=/^https:\/\/pbs\.twimg\.com\/tweet_video_thumb\/([\w-]+)/.exec(t.poster);
    function sourceMatches(raw){
      if(!raw)return true;
      if(raw.startsWith('blob:'+location.origin+'/'))return true;
      let u;try{u=new URL(raw);}catch{return false;}
      if(u.origin!=='https://video.twimg.com' || u.username || u.password || u.hash)return false;
      return expected?u.pathname.startsWith('/'+expected[1]+'/'+expected[2]+'/') && /\.(mp4|m3u8)$/i.test(u.pathname):
        !!gif && u.pathname==='/tweet_video/'+gif[1]+'.mp4';
    }
    return {
      player(){changes(observer.takeRecords());return player;},
      valid(){
        const v=player,thumb=t.clickThumb;
        if(invalid || !v?.isConnected || !area.isConnected || !t.article.isConnected || area.closest('article')!==t.article ||
            v.closest('article')!==t.article || area.querySelector('article') || !area.contains(v) || area.querySelectorAll('video').length!==1 ||
            globalThis.videoPocketCoverVideoProtected?.(v)!==false || v.mediaKeys || v.srcObject || v.error || v.duration===Infinity ||
            (v.seekable?.length && v.seekable.start(0)>1) || Date.now()-t.at>90000)return false;
        if(thumb && (thumb.src!==t.src || thumb.srcset!==t.srcset || (thumb.isConnected && (poster(thumb)!==t.poster ||
            thumb.closest('article')!==t.article || !(area.contains(thumb) || t.ordinal && t.img.contains(thumb))))))return false;
        if(v.poster){
          if(poster({src:v.poster})!==t.poster)return false;
        }else{
          // With no native poster, require the original paint to remain in
          // this component and to match what is actually drawn for the video.
          if(thumb?(!thumb.isConnected || area.querySelectorAll('img').length!==1 || area.querySelector('img')!==thumb ||
              t.thumb && (!t.img.isConnected || t.img.parentElement!==thumb.parentElement || t.img.style.backgroundImage!==t.paint)):
              (t.img!==area || area.querySelector('img')))return false;
          if(poster({src:globalThis.videoPocketCoverVideoPoster?.(v)})!==t.poster)return false;
        }
        const posts=articlePosts(t.article,v),anchor=v.closest('a[href]'),number=anchor && /^\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})\/video\/([1-4])\/?$/.exec(anchor.pathname);
        if(t.ordinal && (!t.img.isConnected || t.img.href!==t.href || !officialLink(t.img) || !t.img.contains(v) ||
            anchor!==t.img || number?.[1]!==t.xPost || Number(number[2])!==t.ordinal))return false;
        if(!posts || (!t.ordinal && number) || (posts.size?posts.size!==1 || !posts.has(t.xPost):!t.ordinal))return false;
        const sources=v.querySelectorAll('source[src]');
        return sources.length<=1 && !(sources.length && v.hasAttribute('src')) && sourceMatches(v.currentSrc) &&
          sourceMatches(v.src) && (!sources.length || sourceMatches(sources[0].src));
      },
      close(){observer.disconnect();if(player)for(const e of ['encrypted','error','abort'])player.removeEventListener(e,revoke);}
    };
  }
  function remove(){clearTimeout(hideTimer);if(coverFrame)cancelAnimationFrame(coverFrame);coverFrame=0;epoch++;shown=null;host?.remove();host=null;button=null;}
  function later(){if(!host)return;clearTimeout(hideTimer);hideTimer=setTimeout(remove,210);}
  function closeClick(t){t.mount?.close();t.css?.close();t.mount=t.css=null;}
  async function saveTarget(target){
    if(!same(target,identify(target.img)))return {error:'视频已切换，请重新下载。'};
    if([...requests.values()].some(p=>key(p)===key(target)))return {error:'这段视频正在处理，请稍候。'};
    const id=crypto.randomUUID().replaceAll('-',''),v=same(shown,target)?epoch:-1;
    const clickThumb=target.thumb || (target.img instanceof HTMLImageElement?target.img:target.ordinal && target.img.querySelector('img'));
    const pending={...target,quoteParent:globalThis.videoPocketQuoteParent?.(target.article,target.img),clickThumb,src:clickThumb?.src,srcset:clickThumb?.srcset,href:target.img.href,
      paint:target.img.style?.backgroundImage,clickScroll:scrollCount,page:location.href,at:Date.now()};
    if(!clickThumb && target.img===target.area && !target.ordinal)
      pending.css=globalThis.videoPocketCssReceipt?.(target.area,null,target.poster);
    pending.mount=watchMount(pending);requests.set(id,pending);
    if(epoch===v){button.disabled=true;button.textContent='正在查找…';}
    const k=key(target),previous=receipts.get(k),record={id};
    if(epoch===v)button.title='';
    try{
      if(Number.isInteger(previous?.downloadId) && previous.page===location.href){
        const running=await globalThis.videoPocketActiveXFile(previous.downloadId,previous.id);
        if(!same(target,identify(target.img)) || previous.page!==location.href)return {error:'视频已切换，请重新下载。'};
        if(running){if(epoch===v && !paintResult(previous)){button.textContent=running.paused?'已暂停':running.queued?'已排队':'正在下载';button.title=running.message;}return running;}
      }
      receipts.delete(k);receipts.set(k,record);
      if(receipts.size>64)receipts.delete(receipts.keys().next().value);
      const reply=await chrome.runtime.sendMessage({type:'PAGE_X_FEED_COVER',xPost:target.xPost,poster:target.poster,ordinal:target.ordinal,attemptId:id,
        ...(location.pathname==='/search' && {searchList:true,quoteParent:pending.quoteParent})});
      if(Number.isInteger(reply?.id)){record.downloadId=reply.id;record.page=requests.get(id)?.page;}
      record.accepted=Number.isInteger(reply?.id) || !!reply?.jobId;
      if(!record.accepted && reply?.temporary && reply.error){record.message=reply.error;record.failed=true;}
      if(epoch===v && !paintResult(record)){
        button.textContent=reply?.queued?'已排队':record.accepted?'已开始下载':reply?.playerChanged?'视频已切换，请重新点选':
          pending.quoteParent?'未能确认引用视频':'请播放后重试';
        if(reply?.error)button.title=reply.error;
      }
      return reply || {error:'下载没有开始，请稍后再试。'};
    }catch{if(epoch===v)button.textContent='请播放后重试';return {error:'下载没有开始，请稍后再试。'};}
    finally{closeClick(pending);requests.delete(id);if(epoch===v){button.disabled=!!record.accepted && !record.failed;clearTimeout(hideTimer);hideTimer=setTimeout(remove,1800);}}
  }
  // Called only from the authenticated popup handler in the same isolated world.
  globalThis.videoPocketToolbarCover=(message,hasPausedPlayer)=>{
    if(message.photo)return null;
    const found=new Map();
    const accept=node=>{
      const target=identify(node);
      if(!target || message.postId && target.xPost!==message.postId || message.ordinal && target.ordinal!==message.ordinal)return;
      const r=target.img.getBoundingClientRect(),l=Math.max(0,r.left),t=Math.max(0,r.top),w=Math.min(innerWidth,r.right)-l,h=Math.min(innerHeight,r.bottom)-t;
      if(w<100 || h<65)return;
      const top=document.elementsFromPoint(l+w/2,t+h/2).find(el=>el!==host);
      const root=target.area || target.anchor || target.img;
      if(!top || !(target.img.contains(top) || root.contains(top)) || top.closest('article')!==target.article)return;
      found.set(key(target),target);
    };
    for(const node of document.querySelectorAll('article img,article [data-testid="videoComponent"],article [data-testid="videoPlayer"]')){
      if(!node.getClientRects().length)continue;
      const r=node.getBoundingClientRect();
      if(r.bottom<=0 || r.right<=0 || r.top>=innerHeight || r.left>=innerWidth)continue;
      if(node instanceof HTMLImageElement){
        if(!poster(node) && !node.closest('a[href*="/video/"]'))continue;
        accept(node);
        if(poster(node) && getComputedStyle(node).opacity==='0')for(const mate of node.parentElement.children)if(mate!==node)accept(mate);
      }else accept(node);
      if(found.size>1)break;
    }
    if(!found.size)return null;
    if(found.size>1 || hasPausedPlayer)return {...(found.size>1 && !hasPausedPlayer && message.postId && !message.ordinal && {choosePost:true}),error:'这页有多个视频。请直接点想保存的画面上的「下载视频」。'};
    return saveTarget(found.values().next().value);
  };
  function display(target){
    if(same(target,shown))return;
    remove();shown=target;
    host=document.createElement('div');
    (globalThis.__videoPocketControls??=new WeakSet()).add(host);
    host.style.cssText='all:initial;position:fixed;z-index:2147483647';
    let r=target.img.getBoundingClientRect();
    function place(){host.style.left=Math.max(0,r.left+8)+'px';host.style.top=Math.max(0,r.top+8)+'px';}
    place();
    // An image loading above this card can move it without scrolling, resizing,
    // or firing a pointer event. Track only the currently visible button.
    function follow(){
      if(!target.img.isConnected || !host?.isConnected || host.inert){remove();return;}
      const next=target.img.getBoundingClientRect();
      if(next.left!==r.left || next.top!==r.top || next.width!==r.width || next.height!==r.height){
        if(!pointer || pointer[0]<next.left || pointer[0]>=next.right || pointer[1]<next.top || pointer[1]>=next.bottom ||
           !same(target,identify(target.img))){remove();return;}
        r=next;place();
      }
      coverFrame=requestAnimationFrame(follow);
    }
    const shadow=host.attachShadow({mode:'closed'});
    button=document.createElement('button');button.type='button';button.textContent='下载视频';
    paintResult(receipts.get(key(target)));
    button.style.cssText='border:1px solid #fff8;border-radius:16px;background:#18232c;color:white;padding:6px 12px;font:600 13px/18px system-ui;cursor:pointer;box-shadow:0 1px 5px #0005';
    host.addEventListener('pointerenter',()=>clearTimeout(hideTimer));
    host.addEventListener('pointerleave',later);
    button.addEventListener('click',async e=>{
      e.preventDefault();e.stopPropagation();
      if(!e.isTrusted || !same(shown,identify(target.img)) || [...requests.values()].some(p=>p.xPost===target.xPost && p.poster===target.poster && p.ordinal===target.ordinal))return;
      const now=target.img.getBoundingClientRect();
      if(Math.abs(now.left-r.left)>3 || Math.abs(now.top-r.top)>3){remove();return;}
      await saveTarget(target);
    });
    shadow.append(button);document.documentElement.append(host);
    coverFrame=requestAnimationFrame(follow);
  }
  function hover(node){
    if(captureHidden)return;
    if(node===host){clearTimeout(hideTimer);return;}
    const area=node?.closest?.(marker);
    let img=node?.closest?.('a[href]') || (node instanceof HTMLImageElement?node:null);
    if(img?.tagName==='A' && !/\/video\/[1-4]\/?$/.test(img.pathname))img=node instanceof HTMLImageElement?node:null;
    if(!img && area && !area.querySelector('video')){
      const imgs=[...area.querySelectorAll('img')].filter(im=>poster(im) && im.checkVisibility());
      if(imgs.length===1)img=imgs[0];
      else if(!imgs.length && !node.closest('a[href]') && node.closest('article')===area.closest('article'))img=area;
    }
    const target=(img && identify(img)) || (node!==img && (area || node?.closest?.('a[href]')) && identify(node));
    if(!target){later();return;}clearTimeout(hideTimer);display(target);
  }
  document.addEventListener('pointerover',e=>{
    pointer=[e.clientX,e.clientY];hover(e.target);
  },{capture:true,passive:true});
  globalThis.videoPocketResumeHoveredCover=async node=>{
    const page=location.href,epoch=captureEpoch;
    if(captureHidden || pointer || shown || location.pathname!=='/search' || !node?.matches('article :hover'))return;
    const state=await chrome.runtime.sendMessage({type:'VP_QUERY_HUD'}).catch(()=>null);
    if(epoch===captureEpoch && state?.hidden===true)captureHidden=true;
    if(epoch===captureEpoch && state?.hidden===false && !captureHidden && !pointer && !shown && !document.hidden && document.hasFocus() && location.href===page &&
      node.isConnected && node.matches('article :hover') && !node.querySelector(':hover'))hover(node);
  };
  document.addEventListener('pointermove',e=>{
    const first=!pointer;pointer=[e.clientX,e.clientY];if(first)hover(e.target);
  },{capture:true,passive:true});
  document.addEventListener('pointerout',e=>{if(!e.relatedTarget)pointer=null;if(host)later();},{capture:true,passive:true});
  function refreshAtPointer(){
    if(pointer && !frame)frame=requestAnimationFrame(()=>{frame=0;if(pointer)hover(document.elementFromPoint(...pointer));});
  }
  // A timeline can replace a placeholder without another pointerover event.
  document.addEventListener('load',e=>{
    const img=e.target;
    if(!pointer || !(img instanceof HTMLImageElement) || !poster(img) || !img.closest('article'))return;
    const r=img.getBoundingClientRect(),[x,y]=pointer;
    if(x>=r.left && x<r.right && y>=r.top && y<r.bottom)refreshAtPointer();
  },{capture:true,passive:true});
  addEventListener('scroll',e=>{
    if(e?.isTrusted)scrollCount++;
    if(host)remove();
    refreshAtPointer();
  },{capture:true,passive:true});
  addEventListener('resize',remove);addEventListener('pagehide',()=>{pointer=null;for(const t of requests.values())closeClick(t);requests.clear();receipts.clear();remove();});
  chrome.runtime.onMessage.addListener((m,_s,reply)=>{
    if(m?.type==='VP_CAPTURE_HUD' && _s?.id===chrome.runtime.id){
      captureEpoch++;captureHidden=!!m.hidden;if(captureHidden)remove();else refreshAtPointer();return;
    }
    if(m?.type==='VP_X_FILE_RESULT' && _s?.id===chrome.runtime.id){
      for(const [k,r] of receipts)if(r.id===m.attemptId){
        r.message=m.message;r.failed=m.failed;
        if(shown && key(shown)===k && same(shown,identify(shown.img)))paintResult(r);
        break;
      }
      return;
    }
    if(m?.type!=='VP_CONFIRM_X_COVER')return;
    const target=requests.get(m.attemptId);
    const matches=!!target && target.xPost===m.xPost && target.poster===m.poster && target.ordinal===m.ordinal && target.page===location.href &&
      (!m.quoteParent || target.quoteParent===m.quoteParent &&
        globalThis.videoPocketQuoteParent?.(target.article,target.area || target.img)===m.quoteParent);
    if(m.waitingCover==='begin' || m.waitingCover==='end'){
      let current=matches && !document.hidden && !target.mount?.player() && same(target,identify(target.img)) &&
        !globalThis.videoPocketPlayedCover?.(target);
      if(current){
        const r=target.img.getBoundingClientRect(),left=Math.max(0,r.left),top=Math.max(0,r.top);
        const right=Math.min(innerWidth,r.right),bottom=Math.min(innerHeight,r.bottom);
        const hit=document.elementsFromPoint((left+right)/2,(top+bottom)/2).find(el=>el!==host);
        current=right-left>=84 && bottom-top>=42 && hit?.closest('article')===target.article &&
          (target.img.contains(hit) || (target.area || target.anchor)?.contains?.(hit));
      }
      if(current && same(shown,target) && button?.disabled)
        button.textContent=m.waitingCover==='begin'?'稍后自动重试…':'正在查找…';
      reply({waitingCover:!!current});return;
    }
    if(m.mountedFile===true){
      const v=matches && target.mount?.player();
      const file=v && target.mount.valid() && !v.paused && v.readyState>=2 && v.videoWidth>0 &&
        v.currentTime>0 && v.duration>0 && Number.isFinite(v.duration) && v.played?.length>0 &&
        v.played.end(0)>v.played.start(0) && v.currentSrc && (!v.src || v.src===v.currentSrc) &&
        globalThis.videoPocketPlayedCover?.(target)===v.currentSrc && v.currentSrc;
      reply(file?{mountedFile:file}:{ok:false});return;
    }
    if(matches && target.mount?.player()){
      reply(target.mount.valid()?{ok:false,mountedPlayer:true}:{ok:false});return;
    }
    const ok=matches && same(target,identify(target.img,false));
    const played=ok && globalThis.videoPocketPlayedCover?.(target);
    reply({ok,...(played && {played}),...(!ok && matches && scrolledAway(target) && {scrolledAway:true})});
  });
})();
