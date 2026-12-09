// Runs in X's page world. Observe completed SearchTimeline responses only.
// Retain identifiers, posters and public CDN renditions, never request data.
(()=>{
  if(window!==window.top || globalThis.__vpSearchPartial1)return;
  const previous=globalThis.__vpSearchMedia1;
  const previousNative=globalThis.__vpSearchBareMedia2,previousMissing=globalThis.__vpSearchMissing1;
  const posts=new Map(),quotes=new Map(),num=s=>typeof s==='string' && /^\d{1,22}$/.test(s);
  const nativePosts=new Map();
  // Never turn a cached rejection or an evicted record into a public lookup.
  // Retain only a bounded set of IDs for this document, including bfcache restores.
  const observed=new Set();let saturated=false;
  function note(id){
    if(!num(id) || observed.has(id) || saturated)return;
    if(observed.size>=4096){saturated=true;observed.clear();return;}
    observed.add(id);
  }
  function cdn(value,host){
    if(typeof value!=='string'||value.length>2048)return '';
    try{const u=new URL(value);return u.origin==='https://'+host && !u.username && !u.password && !u.hash?u.href:'';}catch{return '';}
  }
  const limited=t=>!!(t && (t.interstitial || t.limitedActionResults || t.tweetInterstitial || t.tombstone ||
    t.legacy?.withheld_copyright || t.legacy?.withheld_in_countries?.length || t.withheld_in_countries?.length ||
    t.core?.user_results?.result?.legacy?.protected || t.core?.user_results?.result?.privacy?.protected ||
    t.user?.protected || t.user?.legacy?.protected));
  const plain=t=>t?.__typename==='TweetWithVisibilityResults' && Object.keys(t).every(k=>['__typename','tweet'].includes(k))?t.tweet:t;
  function unpack(t,id){
    t=plain(t);
    if(limited(t))return;
    if(!t || t.__typename && t.__typename!=='Tweet' || t.rest_id && t.rest_id!==id)return;
    const v=t.legacy || t;
    if(v.id_str && v.id_str!==id || !num(id) || !(v.id_str===id || t.rest_id===id))return;
    const media=v.extended_entities?.media || v.mediaDetails;
    if(!Array.isArray(media)||!media.length||media.length>4)return;
    const rows=[];
    for(const m of media){
      if(!['video','photo','animated_gif'].includes(m?.type))return;
      const poster=cdn(m.media_url_https,'pbs.twimg.com');
      if(m.type==='photo' || m.ext_media_availability && m.ext_media_availability.status?.toLowerCase?.()!=='available'){
        rows.push({type:'photo',media_url_https:poster});continue;
      }
      const variants=m.video_info?.variants;
      if(!Array.isArray(variants)||variants.length>32)return;
      if(m.id_str!=null && !num(m.id_str) || m.media_key!=null && !(typeof m.media_key==='string' && /^\d{1,3}_\d{1,22}$/.test(m.media_key)))return;
      rows.push({type:m.type,media_url_https:poster,...(m.id_str && {id_str:m.id_str}),...(m.media_key && {media_key:m.media_key}),
        video_info:{duration_millis:Number.isSafeInteger(m.video_info.duration_millis)?m.video_info.duration_millis:0,
          variants:variants.filter(q=>typeof q?.content_type==='string' && q.content_type.length<=40).map(q=>({content_type:q.content_type,
            bitrate:Number.isSafeInteger(q.bitrate)?q.bitrate:0,url:cdn(q.url,'video.twimg.com')})).filter(q=>q.url)}});
    }
    return {id_str:id,mediaDetails:rows};
  }
  function quoteId(t){
    const id=t?.legacy?.quoted_status_id_str;
    return t?.__typename==='Tweet' && !limited(t) && num(t.rest_id) && (!t.legacy?.id_str || t.legacy.id_str===t.rest_id) &&
      t.legacy?.is_quote_status===true && num(id) && id!==t.rest_id?id:null;
  }
  function store(id,p){
    posts.delete(id);posts.set(id,p || null);
    if(posts.size>160)posts.delete(posts.keys().next().value);
  }
  function ordinary(t,id,p){
    const v=t?.legacy,user=t?.core?.user_results?.result,slots=v?.extended_entities?.media;
    return p && t.__typename==='Tweet' && t.rest_id===id && v && (!Object.hasOwn(v,'id_str') || v.id_str===id) &&
      (!user?.__typename || user.__typename==='User') && !user?.unavailable_reason && !user?.reason &&
      (user?.privacy?.protected===false || user?.legacy?.protected===false) && !limited(t) &&
      !t.card && !v.card && !t.quoted_status_result && !v.is_quote_status && !v.quoted_status_id_str &&
      !v.retweeted_status_result && !v.retweeted_status_id_str &&
      Array.isArray(slots)?{record:{...p,playingSoloPublic:slots.length===1 && slots[0]?.type==='video' &&
        !user?.protected && !t.withheld_copyright && !v.withheld_copyright && !v.withheld_in_countries?.length &&
        !t.retweeted_status_result && !v.retweeted_status && !v.quoted_status_result &&
        (!slots[0].source_status_id_str || slots[0].source_status_id_str===id) && orderedSlots(slots,id)},
        count:slots.filter(m=>m?.type==='video' || m?.type==='animated_gif').length,ordered:orderedSlots(slots,id)}:null;
  }
  function orderedSlots(slots,id){
    const allVideo=slots.every(m=>m.type!=='photo');
    return slots.every((m,i)=>{
      if(m.expanded_url===undefined)return allVideo;
      if(typeof m.expanded_url!=='string' || m.expanded_url.length>2048)return false;
      try{
        const u=new URL(m.expanded_url),link=/^\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})\/(photo|video)\/([1-4])\/?$/.exec(u.pathname);
        return /^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(u.origin) && !u.username && !u.password &&
          !u.hash && !u.search && link?.[1]===id && (link[2]==='video' || m.type==='photo') && Number(link[3])===i+1;
      }catch{return false;}
    });
  }
  // A basic media list may show just one attachment from a carousel. Keep
  // evidence for an independent official lookup; never infer a file from it.
  const partialPosts=new Map();
  function partialEntry(t,id){
    const v=t?.legacy;
    if(!v)return;
    const slots=Object.hasOwn(v,'extended_entities')?v.extended_entities?.media:v.entities?.media;
    if(!Array.isArray(slots) || !slots.length || slots.length>4 ||
       slots.some(m=>!['photo','video','animated_gif'].includes(m?.type)))return;
    const normalized={...t,legacy:{...v,extended_entities:{media:slots}}};
    if(!ordinary(normalized,id,true) || t.core?.user_results?.result?.protected)return;
    const list=slots.map((m,index)=>{
      if(m.type==='photo' || (m.source_status_id_str!=null && m.source_status_id_str!==id) ||
        m.ext_media_availability!=null && m.ext_media_availability.status?.toLowerCase?.()!=='available')return null;
      if(m.expanded_url!==undefined){
        try{const u=new URL(m.expanded_url);
          if(!/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(u.origin) || u.username || u.password || u.search || u.hash ||
            !new RegExp('^/(?:\\w{1,15}|i/web)/status/'+id+'/video/'+(index+1)+'/?$').test(u.pathname))return null;
        }catch{return null;}
      }
      if(Object.hasOwn(m,'video_info') && (!m.video_info || typeof m.video_info!=='object' || Array.isArray(m.video_info) ||
        Object.hasOwn(m.video_info,'variants') && (!Array.isArray(m.video_info.variants) || m.video_info.variants.length)))return null;
      const poster=cdn(m.media_url_https,'pbs.twimg.com');
      if(!poster || slots.filter(s=>cdn(s.media_url_https,'pbs.twimg.com').split('?')[0]===poster.split('?')[0]).length!==1)return null;
      if(m.id_str!=null && !num(m.id_str) || m.media_key!=null && (typeof m.media_key!=='string' || !/^\d{1,3}_\d{1,22}$/.test(m.media_key)))return null;
      const mediaId=m.id_str || m.media_key?.split('_')[1] || '';
      if(m.media_key && m.media_key.split('_')[1]!==mediaId)return null;
      return {index,poster,mediaId,type:m.type};
    });
    if(list.some(Boolean))return {list,count:slots.filter(m=>m.type!=='photo').length,ordered:orderedSlots(slots,id)};
  }
  function remember(result,outer=true){
    const t=plain(result),id=t?.rest_id || t?.legacy?.id_str || t?.id_str || result?.tweet?.rest_id;if(!num(id))return;
    note(id);note(t.legacy?.quoted_status_id_str);
    const original=t.legacy?.retweeted_status_result?.result;
    if(outer && t.__typename==='Tweet' && !limited(t) && original)remember(original,false);
    const q=quoteId(t),child=t.quoted_status_result?.result;
    quotes.delete(id);quotes.set(id,q && child?unpack(child,q) || null:null);
    if(quotes.size>160)quotes.delete(quotes.keys().next().value);
    const p=unpack(t,id);
    partialPosts.delete(id);
    const partial=partialEntry(t,id);
    if(partial){partialPosts.set(id,partial);if(partialPosts.size>160)partialPosts.delete(partialPosts.keys().next().value);}
    // A native player without artwork needs stronger ownership evidence. Count
    // all original video slots, even if the second one is currently unavailable.
    nativePosts.delete(id);nativePosts.set(id,ordinary(t,id,p));
    if(nativePosts.size>160)nativePosts.delete(nativePosts.keys().next().value);
    if(!p && !limited(t) && (!t.__typename || t.__typename==='Tweet'))return;
    store(id,p);
  }
  function consume(response){
    const timeline=response?.data?.search_by_raw_query?.search_timeline?.timeline;
    if(!Array.isArray(timeline?.instructions))return;
    function content(c,entryId){
      // Tombstones can omit their own ID. Timeline entries and module items
      // still identify the post whose content the page declined to show.
      const id=typeof entryId==='string' && /(?:^|-)tweet-(\d{1,22})$/.exec(entryId)?.[1],result=c?.tweet_results?.result;
      note(id);
      if(id)partialPosts.delete(id);
      if(id && (limited(result) || /Unavailable|Tombstone/.test(result?.__typename || ''))){
        // Invalidate a formerly valid result even when the replacement has
        // no Snowflake of its own. Use the same bounded maps as a normal tweet.
        remember({__typename:'TweetUnavailable',rest_id:id});
      }else remember(result);
    }
    for(const step of timeline.instructions.slice(0,64)){
      for(const entry of (step.entries || (step.entry?[step.entry]:[])).slice(0,160)){
        content(entry.content?.itemContent,entry.entryId);
        for(const i of (entry.content?.items||[]).slice(0,32))content(i.item?.itemContent,i.entryId);
      }
      for(const i of (step.moduleItems||[]).slice(0,32))content(i.item?.itemContent,i.entryId);
    }
  }
  function endpoint(url){
    try{const u=new URL(url,location.href);return ['https://x.com','https://twitter.com','https://api.x.com','https://api.twitter.com'].includes(u.origin) &&
      !u.username && !u.password && /^\/(?:i\/api\/)?(?:graphql)\/[\w-]+\/SearchTimeline$/.test(u.pathname);}
    catch{return false;}
  }
  // An already open result page may predate installation of this observer.
  // Inspect only React props of the exact article selected by its permalink.
  const pendingMissing=new Map();
  function rendered(id,parentId,bare=false,missing=false,attempt){
    const authorId=parentId || id;
    const matches=a=>[...a.querySelectorAll('time')].some(t=>{
      if(t.closest('article')!==a)return false;
      const link=t.closest('a');return link?.origin===location.origin && new RegExp('^/(?:\\w{1,15}|i/web)/status/'+authorId+'/?$').test(link.pathname);
    });
    const found=[...document.querySelectorAll('article')].filter(matches);
    const pin=attempt && pendingMissing.get(attempt);
    if(pin){
      const article=pin.ref.deref();
      if(pin.id!==id || pin.page!==location.href || performance.now()-pin.at>90000 || !article)return;
      if(!found.length && !article.isConnected && matches(article))found.push(article);
      if(found[0]!==article)return;
    }
    if(found.length!==1)return;
    for(const el of [found[0],...Array.from(found[0].querySelectorAll('video,[data-testid="videoComponent"],[data-testid="tweetText"]')).slice(0,12)]){
      if(el.closest('article')!==found[0])continue;
      let f=el[Object.keys(el).find(k=>k.startsWith('__reactFiber$'))];
      for(let n=0;f && n<32;n++,f=f.return){
        const props=f.memoizedProps;
        for(const t of [props?.tweet,props?.result,props?.content?.itemContent?.tweet_results?.result]){
          const parent=plain(t);
          if(bare){
            const rid=parent?.rest_id || parent?.legacy?.id_str || parent?.id_str || t?.tweet?.rest_id;
            if(missing && t && (!rid && (limited(t) || /Unavailable|Tombstone|Visibility/.test(t.__typename || '')) ||
              [parent?.id,parent?.id_str,parent?.rest_id,parent?.legacy?.id_str,t?.tweet?.rest_id].includes(id)))return false;
            if(rid===id)return missing?false:ordinary(parent,id,unpack(t,id));
            continue;
          }
          if(parentId && (parent?.rest_id===parentId || t?.tweet?.rest_id===parentId)){
            if(quoteId(parent)!==id || !(parent.core?.user_results?.result || parent.user))return;
            return unpack(parent.quoted_status_result?.result,id);
          }
          if(!parentId && parent?.__typename && (parent.core?.user_results?.result || parent.user)){
            const p=unpack(parent,id);if(p)return p;
          }
        }
      }
    }
    if(missing){
      if(attempt && !pin){
        pendingMissing.set(attempt,{id,page:location.href,ref:new WeakRef(found[0]),at:performance.now()});
        if(pendingMissing.size>64)pendingMissing.delete(pendingMissing.keys().next().value);
      }
      return true;
    }
  }
  const missing=(id,attempt)=>!saturated && !observed.has(id) &&
    (attempt===undefined || /^[0-9a-f]{32}$/.test(attempt)) && location.pathname==='/search' && num(id) &&
    (!previous || previousMissing?.(id)===true) && rendered(id,null,true,true,attempt)===true;
  if(!globalThis.__vpSearchMissing2)Object.defineProperty(globalThis,'__vpSearchMissing2',{value:missing});
  if(!previousMissing)Object.defineProperty(globalThis,'__vpSearchMissing1',{value:missing});
  // Remember the connected article during the click, before the worker's
  // first asynchronous lookup. This event cannot start a download or fetch.
  addEventListener('vp-search-prepare',e=>{
    const parts=typeof e.detail==='string' && /^(\d{1,22})\.([0-9a-f]{32})$/.exec(e.detail);
    const article=e.target?.closest?.('article');
    if(!parts || e.target?.tagName!=='VIDEO' || !article?.isConnected || pendingMissing.has(parts[2]) ||
      !missing(parts[1],parts[2]))return;
    if(pendingMissing.get(parts[2])?.ref.deref()!==article)pendingMissing.delete(parts[2]);
  },true);
  const read=(id,parentId)=>{
    if(location.pathname!=='/search' || !num(id))return null;
    if(parentId!=null){
      if(!num(parentId) || id===parentId || posts.has(id) && !posts.get(id))return null;
      const q=quotes.has(parentId)?quotes.get(parentId):
        (!previous || previous(id))?rendered(id,parentId):null;
      return q?.id_str===id?structuredClone({...q,quoteParent:parentId}):null;
    }
    return structuredClone((posts.has(id)?posts.get(id):previous?previous(id):rendered(id)) || null);
  };
  function nativeRecord(id,ordinal){
    if(location.pathname!=='/search' || !num(id) || ordinal!=null && (!Number.isInteger(ordinal) || ordinal<1 || ordinal>4))return null;
    if(!nativePosts.has(id) && previousNative){
      const saved=previousNative(id,ordinal);if(saved)return saved;
      // A null legacy result may mark an unavailable post. Only new search
      // batches can reinterpret compact tweets in an upgraded document.
      return null;
    }
    const entry=nativePosts.has(id)?nativePosts.get(id):(!previous || previous(id)) && rendered(id,null,true);
    if(!entry || (ordinal==null?entry.count!==1:!entry.ordered || !['video','animated_gif'].includes(entry.record.mediaDetails[ordinal-1]?.type)))return null;
    return structuredClone(entry.record);
  }
  Object.defineProperty(globalThis,'__vpSearchPartial1',{value:(id,ordinal)=>{
    if(location.pathname!=='/search' || !num(id))return null;
    const e=partialPosts.get(id);if(!e)return null;
    const row=ordinal==null?(e.count===1 && e.list.find(Boolean)):
      Number.isInteger(ordinal) && ordinal>=1 && ordinal<=4 && e.ordered && e.list[ordinal-1];
    return row?{...row}:null;
  }});
  if(!globalThis.__vpSearchBareMedia3)Object.defineProperty(globalThis,'__vpSearchBareMedia3',{value:nativeRecord});
  if(!previousNative)Object.defineProperty(globalThis,'__vpSearchBareMedia2',{value:nativeRecord});
  if(!globalThis.__vpSearchBareMedia1)Object.defineProperty(globalThis,'__vpSearchBareMedia1',{value:id=>nativeRecord(id)});
  if(!globalThis.__vpSearchMedia2)Object.defineProperty(globalThis,'__vpSearchMedia2',{value:read});
  // v1 is immutable in an older live document. It cannot parse quotes.
  // New search batches are authoritative; v1 is only a legacy direct lookup.
  if(!previous)Object.defineProperty(globalThis,'__vpSearchMedia1',{value:read});
  const limit=3*1024*1024;
  const open=XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open=function(method,url,...rest){
    const result=Reflect.apply(open,this,[method,url,...rest]);
    if(endpoint(url))this.addEventListener('load',()=>{
      try{if(this.status!==200 || !endpoint(this.responseURL))return;
        if(this.responseType==='json'){consume(this.response);return;}
        if((!this.responseType || this.responseType==='text') && this.responseText.length<=limit)consume(JSON.parse(this.responseText));
      }catch{}
    },{once:true});return result;
  };
  const fetch=globalThis.fetch;
  globalThis.fetch=function(...args){
    const result=Reflect.apply(fetch,this,args);
    if(endpoint(typeof args[0]==='string'?args[0]:args[0]?.url || args[0]?.href))
      result.then(async r=>{
        if(r.status!==200 || !endpoint(r.url) || Number(r.headers.get('content-length'))>limit)return;
        const reader=r.clone().body?.getReader();if(!reader)return;
        const decoder=new TextDecoder();let count=0,s='';
        try{for(;;){const {done,value}=await reader.read();if(done)break;count+=value.byteLength;
          if(count>limit){void reader.cancel().catch(()=>{});return;}s+=decoder.decode(value,{stream:true});}
          consume(JSON.parse(s+decoder.decode()));
        }finally{reader.releaseLock();}
      }).catch(()=>{});
    return result;
  };
  addEventListener('pagehide',()=>{posts.clear();quotes.clear();nativePosts.clear();partialPosts.clear();pendingMissing.clear();});
})();
