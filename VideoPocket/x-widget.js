(() => {
  // Multi-video widgets can display covers linking to X without creating any video elements.
  const postId = new URL(location.href).searchParams.get('id');
  if (location.pathname !== '/embed/Tweet.html' || !/^\d{1,22}$/.test(postId || '')) return;

  const controls = new Map();
  const transfers = new Map();
  const ownButtons = new WeakSet();
  let pairGallery = null;
  let items = [], source = '', scheduled = false, hidden = true, hudVersion = 0;
  let loading = false, failures = 0, pendingSource = '', retryTimer, nextGestureRetry = 0;

  function posterKey(address) {
    try {
      const url = new URL(address);
      if (url.origin !== 'https://pbs.twimg.com' || url.username || url.password) return '';
      return url.pathname.replace(/\.(?:jpe?g|png|webp)(?::(?:thumb|small|medium|large|orig))?$/i, '');
    } catch { return ''; }
  }

  function metadataResource(entry) {
    if (!['xmlhttprequest', 'fetch'].includes(entry.initiatorType)) return false;
    try {
      const url = new URL(entry.name);
      return url.origin === 'https://cdn.syndication.twimg.com' && url.pathname === '/tweet-result' &&
        !url.username && !url.password && url.searchParams.get('id') === postId;
    } catch { return false; }
  }

  const extensionOrigin = chrome.runtime.getURL('').slice(0,-1);
  if (window.parent !== window && location.ancestorOrigins[0] === extensionOrigin) {
    // Our link form embeds the ordinary public player. Only the extension
    // parent receives the metadata request that this player actually made.
    const nav=performance.getEntriesByType('navigation')[0];
    const widgetOK=nav?.responseStatus===200 && nav.name===location.href && nav.redirectCount===0 && document.contentType==='text/html';
    const linkResources = new PerformanceObserver(list => {
      const entry = list.getEntries().find(metadataResource);
      if (!entry) return;
      linkResources.disconnect();
      window.parent.postMessage({type:'VP_PUBLIC_X_SOURCE',postId,source:entry.name,status:entry.responseStatus,widgetOK},extensionOrigin);
    });
    linkResources.observe({type:'resource', buffered:true});
    return;
  }

  function samePost() {
    const url = new URL(location.href);
    return url.pathname === '/embed/Tweet.html' && url.searchParams.get('id') === postId;
  }

  async function load() {
    if (loading || source || !pendingSource || !samePost()) return;
    const address = pendingSource;
    clearTimeout(retryTimer);
    loading = true;
    try {
      const result = await chrome.runtime.sendMessage({type:'PAGE_X_WIDGET_LIST', source:address, retry:failures>0});
      if (!result?.ok) throw Error();
      if (!samePost()) return;
      source = address;
      items = result.items;
      resources.disconnect();
      if (items.length) {
        new MutationObserver(changes => {
          if (changes.some(change => !ownButtons.has(change.target))) schedule();
        }).observe(document.documentElement, {
          subtree:true, childList:true, attributes:true, attributeFilter:['src','srcset','href','hidden','aria-hidden','class','style']
        });
        resize.observe(document.documentElement);
        schedule();
      }
    } catch {
      failures++;
      if (failures <= 2) retryTimer = setTimeout(() => {
        if (failures === 1 || (!hidden && !document.hidden)) void load();
      }, failures === 1 ? 1500 : 6000);
      if (failures >= 3) nextGestureRetry = Date.now()+10000;
    } finally { loading = false; }
  }

  const visible = node => node.checkVisibility({opacityProperty:true, visibilityProperty:true});
  function posterSurface(image, key, slide, link) {
    if (image.closest('[hidden],[inert]')) return null;
    const concealed=image.closest('[aria-hidden="true"]');
    if(concealed){
      // In X's carousel the active slide also marks its decorative artwork
      // aria-hidden. Only this one wrapper may be hidden from assistive tech.
      const wrapper=image.closest('[data-testid="mediaWrapper"]');
      const carousel=slide && wrapper?.parentElement===concealed && slide.contains(concealed);
      const linked=link && link.parentElement===concealed && link.closest('article') && link.querySelectorAll('img').length===1;
      if(!(carousel || linked) || concealed.parentElement?.closest('[aria-hidden="true"]'))return null;
    }
    if (visible(image)) return image;
    // X pairs its transparent img with a sibling that paints the same cover.
    const matches = Array.from(image.parentElement.children).filter(node => {
      if (node === image || !visible(node)) return false;
      const paint = /^url\("([^"]+)"\)$/.exec(getComputedStyle(node).backgroundImage);
      return paint && posterKey(paint[1]) === key;
    });
    return matches.length === 1 ? matches[0] : null;
  }

  function visibleBox(surface) {
    const rect = surface.getBoundingClientRect();
    let left = Math.max(0, rect.left), top = Math.max(0, rect.top);
    let right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom);
    for (let node = surface.parentElement; node && right > left && bottom > top; node = node.parentElement) {
      const style = getComputedStyle(node);
      if (style.overflowX === 'visible' && style.overflowY === 'visible') continue;
      const clip = node.getBoundingClientRect();
      if (style.overflowX !== 'visible') { left = Math.max(left, clip.left); right = Math.min(right, clip.right); }
      if (style.overflowY !== 'visible') { top = Math.max(top, clip.top); bottom = Math.min(bottom, clip.bottom); }
    }
    return right - left >= 84 && bottom - top >= 42 ? {left, top, right, bottom} : null;
  }

  const cardKey=item=>item.quoteId?item.quoteId+'.'+item.index:item.index;
  function officialPost(anchor,id){
    return !!anchor && !anchor.username && !anchor.password && ['https://x.com','https://twitter.com'].includes(anchor.origin) &&
      new RegExp('^/(?:[a-zA-Z0-9_]{1,15}|i/web)/status/'+id+'/?$').test(anchor.pathname);
  }
  function renderedOriginal(article,item){
    if(!article || article.parentElement?.closest('article'))return false;
    const roots=[...document.querySelectorAll('article')].filter(a=>!a.parentElement?.closest('article'));
    if(roots.length!==1 || roots[0]!==article)return false;
    const times=[...article.querySelectorAll('a[href] time')].filter(t=>t.closest('article')===article);
    const time=times.length===1 && times[0],a=time && time.closest('a');
    if(!officialPost(a,item.renderedPost) || !visible(time) || time.closest('[hidden],[inert],[aria-hidden="true"]') ||
      a.pathname.split('/')[1].toLowerCase()!==item.renderedAuthor.toLowerCase())return false;
    const refs=new URL(a.href).searchParams.getAll('ref_src');
    return refs.length===1 && refs[0].split('|').filter(s=>s.startsWith('twterm^')).join('|')==='twterm^'+postId;
  }
  // A widget may replace its cover with a decoded MediaSource. Retain the
  // exact clicked element and article while ordinary playback matching runs.
  const playerAttempts=new Map();
  // A public embed may hydrate its cover into a player during metadata lookup.
  // Retain the exact outer post and cover identity until that click returns.
  const coverAttempts=new Map();
  function coverHandoff(card){
    const item=card.item,article=card.img.closest('article'),key=posterKey(item.poster),address=source;
    if(!article || item.quoteId || item.renderedPost || item.promoRole || card.inlineText || card.watch || !key ||
      article.parentElement.closest('article') || items.filter(i=>posterKey(i.poster)===key).length!==1)return;
    const ownLinks=()=>[...article.querySelectorAll('a[href] time')].filter(t=>t.closest('article')===article);
    const times=ownLinks(),link=times.length===1 && times[0].closest('a');
    if(!officialPost(link,postId))return;
    return message=>{
      if(hidden || !samePost() || source!==address || !article.isConnected || article.parentElement.closest('article') ||
        message.quoteId!==undefined || message.promoRole!==undefined || message.index!==item.index ||
        message.mediaId!==item.mediaId || message.poster!==item.poster || !officialPost(link,postId))return false;
      const now=ownLinks();if(now.length!==1 || now[0].closest('a')!==link)return false;
      const match=[...article.querySelectorAll('video')].filter(v=>v.closest('article')===article && posterKey(v.poster)===key);
      if(match.length!==1)return false;
      const v=match[0],area=v.closest('[data-testid="videoComponent"]');
      return !!area && area.closest('article')===article && area.querySelectorAll('video').length===1 &&
        !area.querySelector('article') && !v.mediaKeys && !v.srcObject && !v.error &&
        !v.closest('[hidden],[inert],[aria-hidden="true"]') && visible(v) && !!visibleBox(v) &&
        (!v.currentSrc || v.currentSrc.startsWith('blob:'+location.origin+'/'));
    };
  }
  function playingAttachment(video,stillPlaying){
    if(hidden || !source || !samePost() || !stillPlaying() || !video.isConnected || video.srcObject || video.mediaKeys ||
       video.error || video.readyState<2 || !video.videoWidth || !video.currentSrc.startsWith('blob:'+location.origin+'/') ||
       video.closest('[hidden],[inert],[aria-hidden="true"]') || !visible(video))return;
    const area=video.closest('[data-testid="videoComponent"]'),article=video.closest('article');
    if(!area || !article || area.closest('article')!==article || article.parentElement?.closest('article') ||
       area.querySelectorAll('video').length!==1 || area.querySelector('article'))return;
    const times=[...article.querySelectorAll('a[href] time')].filter(t=>t.closest('article')===article);
    const link=times.length===1 && times[0].closest('a');
    if(!officialPost(link,postId))return;
    const key=posterKey(video.poster);
    const matches=key?items.filter(i=>posterKey(i.poster)===key):[];
    const sole=!video.poster && items.length===1 && items[0].soleAttachment &&
      !article.querySelector('article') && article.querySelectorAll('video').length===1 &&
      article.querySelectorAll('[data-testid="videoComponent"]').length===1 && items[0].soleDuration>0 &&
      Math.abs(video.duration-items[0].soleDuration)<=Math.min(2,Math.max(.25,items[0].soleDuration*.01));
    const item=sole?items[0]:matches.length===1?matches[0]:null;
    if(!item || item.quoteId || item.renderedPost)return;
    return {area,article,link,item,sole};
  }
  globalThis.videoPocketWidgetPlayer=(video,attemptId,stillPlaying)=>{
    const initial=playingAttachment(video,stillPlaying);
    if(!initial)return;
    const {item,sole}=initial,key=cardKey(item),address=source;
    function current(){
      const next=playingAttachment(video,stillPlaying);
      return !!next && next.area===initial.area && next.article===initial.article && next.link===initial.link &&
        next.item===item && next.sole===sole && source===address;
    }
    const save=async()=>{
      const stale={ok:false,playerChanged:true,message:'视频已切换，请在想保存的画面上再点一次。'};
      if(!current())return stale;
      const record=transfers.get(key) || {};transfers.set(key,record);
      if(record.pending)return {ok:false,error:'这段视频正在核对中，请稍后再试。'};
      if(record.job)return record.job;
      record.pending=true;
      try{
        if(Number.isInteger(record.downloadId)){
          const running=await globalThis.videoPocketActiveXFile(record.downloadId,record.latestId);
          if(!current())return stale;
          if(running)return running;
        }
        record.latestId=attemptId;record.result=null;record.downloadId=null;
        playerAttempts.set(attemptId,m=>current() && m.index===item.index && m.mediaId===item.mediaId &&
          m.poster===item.poster && m.promoRole===item.promoRole && m.quoteId===undefined);
        const result=await chrome.runtime.sendMessage({type:'PAGE_X_WIDGET_SAVE',source:address,index:item.index,
          mediaId:item.mediaId,poster:item.poster,attemptId,...(sole && {soleAttachment:true,soleDuration:item.soleDuration}),
          ...(item.promoRole && {promoRole:item.promoRole})});
        if(!result?.ok || !(Number.isInteger(result.id) || result.jobId))throw Error(result?.error || '下载未开始，请重试。');
        if(!record.result){
          if(Number.isInteger(result.id))record.downloadId=result.id;
          if(result.jobId)record.job=result;
        }
        return result;
      }catch(error){
        if(!current())return stale;
        if(!record.result){record.result=error.message;record.failed=true;}
        return {ok:false,error:error.message};
      }finally{playerAttempts.delete(attemptId);record.pending=false;controls.get(key)?.paint();}
    };
    save.widgetSource=address;
    return save;
  };
  function currentCards() {
    const cards = new Map();
    if (hidden || !source || new URL(location.href).searchParams.get('id') !== postId) return cards;
    // A single video widget may replace its poster with a "Watch on X" link.
    // The official component and exact post permalink survive that transition.
    if(items.length===1 && items[0].soleAttachment){
      const components=document.querySelectorAll('[data-testid="videoComponent"]');
      const surface=components.length===1 && components[0];
      if(surface && visible(surface) && !surface.closest('[hidden],[aria-hidden="true"]')){
        const links=[...surface.querySelectorAll('a[href]')].filter(a=>{
          if(!visible(a) || a.closest('[hidden],[aria-hidden="true"]'))return false;
          let u;try{u=new URL(a.href);}catch{return false;}
          return ['https://x.com','https://twitter.com'].includes(u.origin) && !u.username && !u.password &&
            new RegExp('^/(?:[a-zA-Z0-9_]{1,15}|i/web)/status/'+postId+'/?$').test(u.pathname);
        });
        const box=links.length===1 && visibleBox(surface);
        if(box){
          const a=links[0],r=a.getBoundingClientRect();
          if(r.width>0 && r.height>0 && r.left>=box.left+94 && r.right<=box.right+1 && r.top>=box.top && r.top<box.bottom-30){
            cards.set(items[0].index,{item:items[0],img:a,surface,box:{...box,right:r.left-4},watch:true});
            return cards;
          }
        }
      }
    }
    const videos = Array.from(document.querySelectorAll('video'), v => v.getBoundingClientRect());
    const covers = [];
    for (const img of document.images) {
      const key = posterKey(img.currentSrc || img.src);
      if (!key) continue;
      const article=img.closest('article'),outer=article?.parentElement?.closest('article'),anchor=img.closest('a[href]');
      const item = items.find(i => posterKey(i.poster) === key && (i.quoteId ?
        outer && !outer.parentElement.closest('article') && officialPost(anchor,i.quoteId) && anchor.closest('article')===article &&
        anchor.querySelectorAll('img').length===1 && !anchor.querySelector('article') &&
        [...outer.querySelectorAll('a[href] time')].some(t=>t.closest('article')===outer && officialPost(t.closest('a'),postId)) : !outer));
      if (!item || item.renderedPost && !renderedOriginal(article,item)) continue;
      const slide=img.closest('[data-testid="LayoutCardCarousel-slide"]');
      const link=(item.linkedCover || item.quoteId) && anchor;
      const surface = posterSurface(img, key, slide, link);
      const box = surface && visibleBox(surface);
      if (!box) continue;
      covers.push(box);
      // The ordinary player HUD takes over when X replaces a cover with a player.
      const x = (box.left + box.right) / 2, y = (box.top + box.bottom) / 2;
      if(item.renderedPost){
        const hit=document.elementFromPoint(x,y);
        if(!hit || hit.closest('article')!==article || !(slide || anchor || img.parentElement).contains(hit))continue;
        // The widget puts its play triangle over the artwork. A different
        // image or an opaque overlay inside the same slide must not qualify.
        const glyph=hit.closest('svg');
        const play=glyph && glyph.querySelectorAll('path').length===1 &&
          glyph.querySelector('path').getAttribute('d')==='M21 12L4 2v20l17-10z';
        if(hit!==img && hit!==surface && !play)continue;
      }
      if((slide || link) && !(slide || link).contains(document.elementFromPoint(x,y)))continue;
      if (videos.some(v => x >= v.left && x < v.right && y >= v.top && y < v.bottom)) continue;
      cards.set(cardKey(item), cards.has(cardKey(item)) ? null : {item, img, surface, box});
    }
    // During a carousel transition two distinct covers can occupy the same space.
    for (const [index, card] of cards) {
      if (card && covers.some(box => box !== card.box &&
          Math.min(box.right, card.box.right) - Math.max(box.left, card.box.left) > 1 &&
          Math.min(box.bottom, card.box.bottom) - Math.max(box.top, card.box.top) > 1)) cards.delete(index);
    }
    const pair=items.length===2 && items.every(i=>i.textVideoCard && !i.quoteId) &&
      items.some(i=>i.promoRole==='cover') && items.some(i=>i.promoRole==='main') &&
      items[0].mediaId!==items[1].mediaId && posterKey(items[0].poster)!==posterKey(items[1].poster);
    if(!cards.size && !covers.length && !videos.length && (pair || items.length===1 && (items[0].pollVideo || items[0].textVideoCard))){
      const articles=document.querySelectorAll('article');
      const article=articles.length===1 && articles[0];
      if(!article || article.closest('[hidden],[inert],[aria-hidden="true"]'))return cards;
      const texts=article.querySelectorAll('[data-testid="tweetText"]'),times=article.querySelectorAll('a[href] time');
      const surface=texts.length===1 && texts[0],link=times.length===1 && times[0].closest('a');
      if(surface && !surface.closest('a,button,[hidden],[inert],[aria-hidden="true"]') && visible(surface) &&
         link && visible(link) && officialPost(link,postId))
        for(const item of items)cards.set(item.index,{item,surface,img:link,inlineText:true,pair});
    }
    return cards;
  }

  function stillOnCard(state, card) {
    if (!card || card.img !== state.img || card.surface !== state.surface || !state.button.isConnected) return false;
    const rect = state.button.getBoundingClientRect();
    if(card.pair)return pairGallery?.host.previousElementSibling===card.surface &&
      state.button.parentNode===pairGallery.root && visible(state.button) && rect.width>0 && rect.height>0;
    if(card.inlineText)return state.button.previousElementSibling===card.surface && visible(state.button) && rect.width>0 && rect.height>0;
    const box = card.box;
    return rect.width > 0 && rect.height > 0 && rect.left >= box.left && rect.right <= box.right &&
      rect.top >= box.top && rect.bottom <= box.bottom;
  }

  function attachPairButton(surface,button,item) {
    if(!pairGallery || pairGallery.host.previousElementSibling!==surface || !pairGallery.host.isConnected){
      pairGallery?.host.remove();
      const host=document.createElement('div');
      host.dataset.vpXPair='';host.style.cssText='display:block;width:100%;margin:6px 0;';
      const root=host.attachShadow({mode:'open'}),style=document.createElement('style');
      style.textContent=':host{color-scheme:light dark}section{display:grid;grid-template-columns:repeat(2,minmax(0,1fr));gap:8px}button{appearance:none;min-width:0;overflow:hidden;padding:0 0 5px;cursor:pointer;border:1px solid #839991;border-radius:10px;background:#173f36;color:white;font:600 13px/1.4 system-ui,sans-serif}button:focus-visible{outline:3px solid #52a9ff;outline-offset:1px}button:hover{background:#205048}img{display:block;width:100%;aspect-ratio:16/9;object-fit:contain;background:#15242b}small,span{display:block}small{font-weight:400;margin:4px 0 1px}';
      const group=document.createElement('section');group.setAttribute('aria-label','帖子里的两段视频');
      root.append(style,group);surface.after(host);
      pairGallery={host,root:group};
    }
    button.style.cssText='';button.dataset.vpPromoRole=item.promoRole;
    const img=document.createElement('img'),caption=document.createElement('small'),action=document.createElement('span');
    img.alt='';img.referrerPolicy='no-referrer';img.crossOrigin='anonymous';img.decoding='async';img.src=item.poster;
    caption.textContent=(item.promoRole==='cover'?'封面片段':'正文片段')+(item.duration?' · '+item.duration+' 秒':'');
    button.append(img,caption,action);pairGallery.root.append(button);
    return action;
  }

  function createControl(card) {
    const {item, img, surface} = card;
    const key=cardKey(item),record=transfers.get(key) || {};
    transfers.set(key,record);
    const button = document.createElement('button');
    const state = {button, img, surface, attemptId:null};
    ownButtons.add(button);
    button.type = 'button';
    button.dataset.vpXDownload = String(cardKey(item));
    let action=button;
    function label(text) {
      action.textContent = text;
      button.setAttribute('aria-label', (item.promoRole?(item.promoRole==='cover'?'封面片段':'正文片段'):item.mixedClipName || '第 ' + (item.index + 1) + ' 个视频')+'，'+text);
    }
    button.setAttribute('aria-live', 'polite');
    state.paint=()=>{
      label(record.result?(record.failed?'重试下载':'已保存'):record.job?.queued?'已排队':record.job || Number.isInteger(record.downloadId)?'已开始下载':record.pending?'正在获取':'下载视频');
      button.title=record.result || record.job?.message || (Number.isInteger(record.downloadId)?'按 Ctrl+J 查看下载进度':'');
    };
    button.style.cssText = 'position:fixed;z-index:2147483647;box-sizing:border-box;padding:5px 10px;border:1px solid #ffffff75;border-radius:16px;background:#173f36;color:white;font:600 13px/18px system-ui,sans-serif;cursor:pointer;white-space:nowrap;';
    state.save = async (soleVideo=false) => {
      if (record.pending) return {ok:false, error:'这段视频正在核对中，请稍后再试。'};
      if (!stillOnCard(state, currentCards().get(cardKey(item)))) {
        schedule();
        return {ok:false, error:'视频封面已移动，请重新选择要下载的那一段。'};
      }
      if(record.job){state.paint();return record.job;}
      const attemptId = crypto.randomUUID().replaceAll('-', '');
      state.attemptId = attemptId;record.pending=true;
      try {
        if(Number.isInteger(record.downloadId)){
          const running=await globalThis.videoPocketActiveXFile(record.downloadId,record.latestId);
          if(!stillOnCard(state,currentCards().get(cardKey(item))))return {ok:false,error:'视频已切换，请重新下载。'};
          if(running){if(!record.result){label(running.paused?'已暂停':running.queued?'已排队':'正在下载');button.title=running.message;}return running;}
        }
        record.latestId=attemptId;record.result=null;record.downloadId=null;
        const handoff=coverHandoff(card);
        if(handoff)coverAttempts.set(attemptId,handoff);
        label('正在获取');
        const result = await chrome.runtime.sendMessage({type:'PAGE_X_WIDGET_SAVE', source,...(soleVideo && {soleVideo:true}),
          ...(item.renderedPost && {renderedPost:item.renderedPost,renderedAuthor:item.renderedAuthor}),
          index:item.index, mediaId:item.mediaId, poster:item.poster, attemptId,...(item.quoteId && {quoteId:item.quoteId}),...(card.watch && {soleAttachment:true}),
          ...(item.promoRole && {promoRole:item.promoRole}),...(card.inlineText && (item.pollVideo?{pollVideo:true}:{textVideoCard:true}))});
        if (!result?.ok || !(Number.isInteger(result.id) || result.jobId)) throw Error(result?.error || '下载未开始，请重试');
        if(!record.result){
          if(Number.isInteger(result.id))record.downloadId=result.id;
          if(result.jobId)record.job=result;
          label(result.queued?'已排队':'已开始下载');
          button.title = result.jobId?'打开视频口袋查看分段下载进度':'按 Ctrl+J 查看下载进度';
        }
        return result;
      } catch (error) {
        if(!record.result){record.result=error.message;record.failed=true;state.paint();}
        return {ok:false, error:error.message};
      } finally {
        coverAttempts.delete(attemptId);
        state.attemptId = null;record.pending=false;
        const mounted=controls.get(key);if(mounted && mounted!==state)mounted.paint();
        setTimeout(() => { if (button.isConnected && record.latestId===attemptId && !record.result && !record.job && action.textContent === '已开始下载') label('下载视频'); }, 2600);
      }
    };
    button.addEventListener('click', event => {
      event.stopPropagation();
      if (event.isTrusted) void state.save();
    });
    resize.observe(surface);
    if(card.pair)action=attachPairButton(surface,button,item);
    else if(card.inlineText){
      button.style.position='relative';button.style.alignSelf='flex-start';button.style.margin='4px 0';surface.after(button);
    }else document.body.append(button);
    state.paint();
    return state;
  }

  function finishTransfer(message){
    for(const [key,r] of transfers)if(r.latestId && r.latestId===message.attemptId){
      r.result=message.message || (message.failed?'下载失败':'已保存');r.failed=!!message.failed;
      r.job=null;r.downloadId=null;controls.get(key)?.paint();return;
    }
  }

  function render() {
    scheduled = false;
    const cards = currentCards();
    if(pairGallery && ![...cards.values()].some(c=>c?.pair && pairGallery.host.previousElementSibling===c.surface)){
      pairGallery.host.remove();pairGallery=null;
    }
    for (const [index, state] of controls) {
      const card = cards.get(index);
      if (card?.img === state.img && card.surface === state.surface && state.button.isConnected &&
          (card.pair?state.button.parentNode===pairGallery?.root:!card.inlineText || state.button.previousElementSibling===card.surface)) continue;
      resize.unobserve(state.surface);
      state.button.remove();
      controls.delete(index);
    }
    for (const [index, card] of cards) {
      if (!card) continue;
      if (!controls.has(index)) controls.set(index, createControl(card));
      if(card.inlineText)continue;
      const {button} = controls.get(index);
      button.style.right = Math.round(innerWidth - card.box.right + 5) + 'px';
      button.style.top = Math.round(card.box.top + 5) + 'px';
    }
  }

  function schedule() {
    if (!scheduled) { scheduled = true; requestAnimationFrame(render); }
  }

  const resize = new ResizeObserver(schedule);
  const resources = new PerformanceObserver(list => {
    const found = list.getEntries().findLast(metadataResource);
    if (found) {
      pendingSource = found.name;
      if (!failures) void load();
    }
  });
  function retryVisible(event) {
    if (!event.isTrusted || source || loading || failures<2 || hidden || document.hidden ||
        Date.now()<nextGestureRetry) return;
    void load();
  }
  document.addEventListener('pointerover', retryVisible, {passive:true});
  document.addEventListener('focusin', retryVisible);
  document.addEventListener('visibilitychange', retryVisible);
  addEventListener('online', retryVisible);
  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if(message?.type==='VP_X_FILE_RESULT'){
      finishTransfer(message);
    }else if (message?.type === 'VP_CAPTURE_HUD') {
      ++hudVersion;
      hidden = !!message.hidden;
      render();
    } else if (message?.type === 'VP_X_WIDGET_CURRENT') {
      if((sender.url?sender.url!==chrome.runtime.getURL('popup.html'):sender.origin!==extensionOrigin) ||
          window!==window.top || message.page!==location.href || !samePost()){
        respond({error:'网页已切换，请重新打开视频口袋。'});return;
      }
      const cards=currentCards();
      const matches=[...cards].filter(([key,c])=>controls.has(key) && stillOnCard(controls.get(key),c));
      // A focused download control identifies the intended clip, even on a
      // four-video post. With no selection, only a known sole video qualifies.
      const focused=matches.filter(([key])=>{
        const b=controls.get(key).button;
        return b.getRootNode().activeElement===b;
      });
      const sole=matches.length===1 && matches[0][1].item.onlyVideo && items.length===1;
      const target=focused.length===1?focused[0]:sole?matches[0]:null;
      if(!target){respond({lookup:true,...(items.length>1 && {visualOnly:true})});return;}
      controls.get(target[0]).save(!focused.length).then(respond,()=>respond({error:'下载未开始，请重试。'}));return true;
    } else if (message?.type === 'VP_X_WIDGET_CHOICES') {
      const choices = [];
      for (const [index, card] of currentCards()) {
        const state = controls.get(index);
        if (!state || !stillOnCard(state, card)) continue;
        const {mediaId, label, detail} = card.item;
        choices.push({index:card.item.index, mediaId, label, detail,...(card.item.quoteId && {quoteId:card.item.quoteId})});
      }
      respond({postId, items:choices.sort((a,b) => a.index - b.index)});
    } else if (message?.type === 'VP_X_WIDGET_PICK') {
      const card = currentCards().get(cardKey(message));
      const state = controls.get(cardKey(message));
      if (!state || card?.item.mediaId !== message.mediaId || message.postId !== postId) {
        respond({ok:false, error:'这条 X 视频已切换，请重新打开视频口袋。'});
      } else {
        state.save().then(respond, () => respond({ok:false, error:'下载未开始，请重试。'}));
        return true;
      }
    } else if (message?.type === 'VP_X_WIDGET_CONFIRM') {
      const playing=playerAttempts.get(message.attemptId);
      if(playing){respond({ok:playing(message)});return;}
      const card = currentCards().get(cardKey(message));
      const state = controls.get(cardKey(message));
      respond({ok:!!state?.attemptId && state.attemptId === message.attemptId && stillOnCard(state, card) &&
        card.item.mediaId === message.mediaId && card.item.poster === message.poster && card.item.promoRole === message.promoRole ||
        coverAttempts.get(message.attemptId)?.(message)===true});
    }
  });
  chrome.runtime.sendMessage({type:'VP_QUERY_HUD'}).then(result => {
    if (!hudVersion) { hidden = !!result?.hidden; schedule(); }
  }).catch(() => {});
  addEventListener('resize', schedule, {passive:true});
  addEventListener('scroll', schedule, {capture:true, passive:true});
  document.addEventListener('transitionend', schedule, true);
  document.addEventListener('animationend', schedule, true);
  document.addEventListener('load', e => { if (e.target instanceof HTMLImageElement) schedule(); }, true);
  resources.observe({type:'resource', buffered:true});
})();
