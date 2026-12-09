(() => {
  if (!/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(location.origin)) return;
  const marker='[data-testid="videoPlayer"],[data-testid="videoComponent"]';
  // A search result can have two author timestamps in a single article.
  // Partition them only when one quote card and its outer post are identifiable.
  function searchContext(article,node){
    if(location.pathname!=='/search' || !article || node?.closest('article')!==article)return;
    const times=[...article.querySelectorAll('a[href] time')].filter(t=>t.closest('article')===article);
    if(!times.length || times.length>12)return;
    const explicit=[...article.querySelectorAll('[data-testid="quoteTweet"]')].filter(q=>q.closest('article')===article);
    const candidates=explicit.length?explicit:[...new Set(times.map(t=>t.closest('div[role="link"]')).filter(q=>q?.closest('article')===article))];
    if(candidates.length!==1)return;
    const quote=candidates[0],outer=new Set(),inner=new Set();
    for(const t of times){
      const a=t.closest('a'),id=/^\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})\/?$/.exec(a?.pathname)?.[1];
      if(a?.origin!==location.origin || a.username || a.password || !id)return;
      (quote.contains(t)?inner:outer).add(id);
    }
    if(!inner.size && explicit.length===1){
      for(const a of quote.querySelectorAll('a[href]')){
        if(a.closest('article')!==article || a.origin!==location.origin || a.username || a.password)continue;
        const id=/^\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})(?:\/video\/[1-4])?\/?$/.exec(a.pathname)?.[1];
        if(id)inner.add(id);
      }
    }
    if(outer.size!==1 || inner.size!==1 || outer.has([...inner][0]))return explicit.length && quote.contains(node)?{blocked:true}:undefined;
    const parent=[...outer][0];return quote.contains(node)?{id:[...inner][0],parent}:{id:parent};
  }
  globalThis.videoPocketSearchPostForNode=(article,node)=>{const c=searchContext(article,node);return c?.blocked?null:c?.id;};
  globalThis.videoPocketQuoteParent=(article,node)=>searchContext(article,node)?.parent;
  const official=/^https:\/\/pbs\.twimg\.com\/(?:(?:amplify_video|ext_tw_video)_thumb\/\d{1,22}\/(?:pu\/)?img\/|tweet_video_thumb\/)[\w-]+(?:\.(?:jpe?g|png|webp)(?::(?:thumb|small|medium|large|orig))?)?$/;
  // Called only on a player without an image element. Use its own bounds and
  // decorative siblings, never a background found elsewhere in the post.
  function candidates(area,video){
    const reference=video || area, parent=video?video.parentElement:area;
    if (!parent || parent.children.length>32 || (!video && area.querySelector(marker))) return [];
    const nodes=new Set([reference,area,parent]);
    for (const node of parent.children) {
      if (['DIV','SPAN'].includes(node.tagName) && !node.childElementCount && !node.textContent.trim()) nodes.add(node);
    }
    return [...nodes];
  }
  function surface(area,video){
    const rect=(video || area).getBoundingClientRect();
    if (rect.width<100 || rect.height<64) return;
    let found;
    for (const node of candidates(area,video)) {
      if (node.closest(marker)!==area || node.closest('[hidden],[inert],[aria-hidden="true"],button,[role="button"]') ||
          !node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
      const b=node.getBoundingClientRect();
      if (Math.max(Math.abs(b.top-rect.top),Math.abs(b.left-rect.left),Math.abs(b.bottom-rect.bottom),Math.abs(b.right-rect.right))>3) continue;
      const paint=getComputedStyle(node).backgroundImage;
      if (!paint || paint==='none') continue;
      const path=/^url\("([^"]+)"\)$/.exec(paint)?.[1]?.split(/[?#]/,1)[0];
      if (found || !path || !official.test(path)) return;
      found={node,path};
    }
    return found;
  }
  globalThis.videoPocketCssCover=(area,video)=>surface(area,video)?.path || '';
  const offset='[+-]?(?:\\d+(?:\\.\\d+)?|\\.\\d+)(?:px|%)?',zero='[+-]?0(?:\\.0+)?(?:px|%)?';
  const translated=new RegExp('^(?:none|translate[xy]?\\(\\s*'+offset+'\\s*\\)|translate\\(\\s*'+offset+'\\s*,\\s*'+offset+'\\s*\\)|translate3d\\(\\s*'+offset+'\\s*,\\s*'+offset+'\\s*,\\s*'+zero+'\\s*\\))$','i');
  const offsets=new RegExp('^(?:none|'+offset+'(?:\\s+'+offset+'(?:\\s+'+zero+')?)?)$','i');
  function styleKey(raw,common){
    // The browser's CSS parser handles quoted URLs, shorthands, custom
    // properties and declaration priority without consulting layout.
    const s=document.createElement('span').style;s.cssText=raw;
    if(/^(?:auto|default|pointer|text|crosshair|move|grab|grabbing|wait|progress|not-allowed|none)$/.test(s.getPropertyValue('cursor')))s.removeProperty('cursor');
    if(common && translated.test(s.getPropertyValue('transform')))s.removeProperty('transform');
    if(common && offsets.test(s.getPropertyValue('translate')))s.removeProperty('translate');
    return s.cssText;
  }
  // A detached article has no paint box. Remember the exact element that
  // painted the clicked cover while it was visible, and watch that binding
  // only for the lifetime of this explicit download.
  globalThis.videoPocketCssReceipt=(area,video,poster)=>{
    const article=area?.closest('article'),roles=()=>area.querySelectorAll('video'),images=()=>area.querySelectorAll('img');
    if(!article?.isConnected || !area.isConnected || images().length ||
       (video?roles().length!==1 || roles()[0]!==video || video.closest(marker)!==area:roles().length))return;
    const found=surface(area,video);
    if(!found || found.path!==poster)return;
    const nodes=candidates(area,video),parents=new Map();
    for(const node of nodes){
      let part=node;
      while(part && part!==article && !parents.has(part)){parents.set(part,part.parentElement);part=part.parentElement;}
      if(!part)return;
    }
    const tracked=new Set([...parents.keys(),article]),baseline=new Map([...tracked].map(n=>[n,n.getAttribute('style') || '']));
    const parentOf=(n,ref)=>{for(let p=ref;p;p=parents.get(p))if(p===n)return true;return false;};
    const common=new Set([...tracked].filter(n=>parentOf(n,found.node) && parentOf(n,video || area)));
    const originalKeys=new Map();
    function sameStyle(node,value){
      const raw=value || '',initial=baseline.get(node);
      if(raw===initial)return true;
      if(initial===undefined || (raw.length+initial.length)>32768)return false;
      if(!originalKeys.has(node))originalKeys.set(node,styleKey(initial,common.has(node)));
      return styleKey(raw,common.has(node))===originalKeys.get(node);
    }
    let revoked=false,closed=false;
    // Moving the entire article off the feed is allowed. Moving any part
    // of the original paint/player binding, even out and back, revokes it.
    const changes=records=>{
      if(revoked)return;
      const styles=new Set();
      for(const r of records){
        if(r.type==='attributes' && r.attributeName==='style' && sameStyle(r.target,r.oldValue)){styles.add(r.target);continue;}
        if(r.type==='attributes' || [...r.removedNodes,...r.addedNodes].some(n=>parents.has(n))){revoked=true;return;}
      }
      for(const n of styles)if(!sameStyle(n,n.getAttribute('style'))){revoked=true;return;}
    };
    const observer=new MutationObserver(changes);
    const opts={childList:true,attributes:true,attributeOldValue:true,attributeFilter:['style','class','id','hidden','inert','aria-hidden','data-testid','role','src','poster']};
    for(const n of tracked)observer.observe(n,opts);
    return {
      valid(){
        changes(observer.takeRecords());
        if(revoked || images().length || (video?roles().length!==1 || roles()[0]!==video || video.closest(marker)!==area:roles().length) ||
           area.closest('article')!==article || found.node.closest(marker)!==area)return false;
        const now=candidates(area,video);
        return now.length===nodes.length && nodes.every((n,i)=>now[i]===n) && [...parents].every(([n,p])=>n.parentElement===p);
      },
      close(){if(!closed){closed=revoked=true;observer.disconnect();}}
    };
  };
})();
