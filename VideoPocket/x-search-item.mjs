import {widgetPoster,xWidgetItems,xPlaybackFile,xProgressiveFile,xGifAsset,xDeclaredSource} from './x-player.mjs';

// Some public master playlists carry a CDN version as well as a tag. A
// declaration with either value must still exactly match the post's variant.
export function searchDeclaration(url,poster){
  if(xDeclaredSource(url,poster))return true;
  if(typeof url!=='string' || url.length>2048)return false;
  try{
    const u=new URL(url),v=u.searchParams.getAll('v'),tag=u.searchParams.getAll('tag');
    if(!u.pathname.endsWith('.m3u8') || v.length!==1 || !/^[a-f\d]{1,16}$/i.test(v[0]) ||
      tag.length>1 || (tag.length && !/^\d{1,10}$/.test(tag[0])) || [...u.searchParams.keys()].some(k=>k!=='tag' && k!=='v'))return false;
    u.search='';return xDeclaredSource(u.href,poster);
  }catch{return false;}
}

export function selectSearchMedia(post,id,poster,ordinal,declared){
  const cover=widgetPoster(poster),media=post?.mediaDetails;
  if(!cover?.asset || post?.id_str!==id || !Array.isArray(media) || !media.length || media.length>4 ||
    media.some(m=>!m || !['photo','video','animated_gif'].includes(m.type) ||
      typeof m.media_url_https!=='string' || m.media_url_https.length>2048 ||
      (m.type!=='photo' && (!Array.isArray(m.video_info?.variants) || m.video_info.variants.length>32 ||
        m.video_info.variants.some(v=>!v || typeof v.url!=='string' || v.url.length>2048 ||
          typeof v.content_type!=='string' || v.content_type.length>40)))))return;
  if(media.filter(m=>widgetPoster(m?.media_url_https)?.key===cover.key).length!==1)return;
  const item=xWidgetItems(post,id).find(i=>widgetPoster(i.poster)?.key===cover.key && (ordinal==null || i.index===ordinal-1));
  if(!item || !(xPlaybackFile(item.url,poster) || xGifAsset(item.url)===cover.asset || item.kind==='hls' && item.queueAsset===cover.asset))return;
  if(declared!=null){
    if(!searchDeclaration(declared,poster))return;
    const match=media[item.index].video_info.variants.some(v=>v.url===declared &&
      (v.content_type==='video/mp4'?(xPlaybackFile(v.url,poster) || xGifAsset(v.url)===cover.asset):
        ['application/x-mpegurl','application/vnd.apple.mpegurl'].includes(v.content_type.toLowerCase()) && item.hlsUrl===v.url));
    if(!match)return;
  }
  return {...item,searchMediaType:media[item.index].type};
}
export async function currentSearchItem(api,sender,msg){
  const solo=msg.type==='PAGE_SAVE_CURRENT' && msg.playingSolo===true && msg.solePlayer===true &&
    msg.ordinal==null && msg.playerSrc?.startsWith('blob:'+new URL(sender.url).origin+'/');
  const direct=msg.searchFile===true && msg.type==='PAGE_SAVE',bare=msg.bareSearch===true || direct || solo;
  if(msg.searchList!==true || sender.frameId!==0 || !sender.documentId || !/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\//.test(sender.url||'') ||
    !/^\d{1,22}$/.test(msg.xPost||'') || !/^[a-f0-9]{32}$/.test(msg.attemptId||'') ||
    (bare?((direct?!xProgressiveFile(msg.url):!solo && msg.type!=='PAGE_X_STALLED_POST') || msg.poster!=='' || (msg.ordinal!=null && (!Number.isInteger(msg.ordinal) || msg.ordinal<1 || msg.ordinal>4)) || msg.quoteParent!=null || msg.declaredSrc!=null):!widgetPoster(msg.poster)?.asset))return;
  const target={tabId:sender.tab.id,documentIds:[sender.documentId]};
  const parent=msg.quoteParent??null;
  if(parent!==null && (typeof parent!=='string' || !/^\d{1,22}$/.test(parent) || parent===msg.xPost))return;
  const read=async()=>{const [r]=await api.scripting.executeScript({target,world:'MAIN',func:(id,parent,bare,ordinal,direct)=>{
    if(location.pathname!=='/search')return null;
    if(bare){
      const native=globalThis.__vpSearchBareMedia3;
      if(typeof native==='function'){
        const item=native(id,ordinal);
        if(item || !direct || ordinal!=null)return item;
        for(let n=1;n<=4;n++){const record=native(id,n);if(record)return record;}
        return null;
      }
      if(ordinal==null && typeof globalThis.__vpSearchBareMedia1==='function'){
        const single=globalThis.__vpSearchBareMedia1(id);if(single || !direct)return single;
        // A validated numbered attachment exposes the ordinary post's media table.
        // Selection below requires the actual player URL to occur in exactly one row.
        if(typeof globalThis.__vpSearchBareMedia2==='function'){
          for(let n=1;n<=4;n++){const record=globalThis.__vpSearchBareMedia2(id,n);if(record)return record;}
          return null;
        }
      }
      return typeof globalThis.__vpSearchBareMedia2==='function'?globalThis.__vpSearchBareMedia2(id,ordinal):false;
    }
    return typeof globalThis.__vpSearchMedia2==='function'?globalThis.__vpSearchMedia2(id,parent):false;
  },args:[msg.xPost,parent,bare,msg.ordinal??null,direct]});return r?.documentId===sender.documentId && r.frameId===0?r.result:null;};
  try{
    let record=await read();
    if(record===false){await api.scripting.executeScript({target,world:'MAIN',files:['x-search-page.js']});record=await read();}
    if((record?.quoteParent??null)!==parent)return;
    if(bare){
      if(solo){
        if(record?.playingSoloPublic!==true || record.mediaDetails?.length!==1 || record.mediaDetails[0]?.type!=='video')return;
        const row=record.mediaDetails[0],duration=row.video_info?.duration_millis;
        const item=selectSearchMedia(record,msg.xPost,row.media_url_https,1);
        if(!item || !xPlaybackFile(item.url,item.poster) || !item.hlsUrl || !Number.isSafeInteger(duration) || duration<=0 ||
          ![row.id_str,row.media_key?.split('_')[1]].includes(item.mediaId))return;
        return {...item,playingSoloMs:duration};
      }
      if(direct){
        const media=record?.mediaDetails;if(!Array.isArray(media) || media.length>4)return;
        const matches=media.filter(m=>Array.isArray(m?.video_info?.variants) && m.video_info.variants.length<=32 &&
          m.video_info.variants.some(v=>v?.url===msg.url));
        if(matches.length!==1)return;
        return selectSearchMedia(record,msg.xPost,matches[0].media_url_https,msg.ordinal,msg.url);
      }
      if(msg.ordinal!=null){
        const attachment=record?.mediaDetails?.[msg.ordinal-1];
        return selectSearchMedia(record,msg.xPost,attachment?.media_url_https,msg.ordinal);
      }
      const slots=record?.mediaDetails?.filter(m=>m?.type==='video' || m?.type==='animated_gif');
      if(slots?.length!==1)return;
      return selectSearchMedia(record,msg.xPost,slots[0].media_url_https);
    }
    return selectSearchMedia(record,msg.xPost,msg.poster,msg.ordinal,msg.declaredSrc);
  }catch{return;}
}
const sameRendition=(now,chosen)=>now && now.url===chosen.url && now.hlsUrl===chosen.hlsUrl && now.mediaId===chosen.mediaId && now.index===chosen.index;
export async function searchLookupEvidence(api,sender,msg){
  if(sender.frameId!==0 || !sender.documentId || !/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\//.test(sender.url||'') ||
    msg.type!=='PAGE_X_STALLED_POST' || msg.bareSearch!==true || msg.searchList!==true || msg.poster!=='' || msg.quoteParent!=null ||
    msg.declaredSrc!=null || msg.viewerPage!=null || !/^\d{1,22}$/.test(msg.xPost||'') || !/^[0-9a-f]{32}$/.test(msg.attemptId||'') ||
    (msg.ordinal!=null && (!Number.isInteger(msg.ordinal) || msg.ordinal<1 || msg.ordinal>4)))return false;
  try{
    const [r]=await api.scripting.executeScript({target:{tabId:sender.tab.id,documentIds:[sender.documentId]},world:'MAIN',
      func:(id,attempt,ordinal)=>location.pathname==='/search' && (globalThis.__vpSearchPartial1?.(id,ordinal) ||
        (globalThis.__vpSearchMissing2 || globalThis.__vpSearchMissing1)?.(id,attempt)===true),args:[msg.xPost,msg.attemptId,msg.ordinal??null]});
    if(r?.documentId!==sender.documentId || r.frameId!==0)return false;
    if(r.result===true)return true;
    const h=r.result,cover=typeof h?.poster==='string' && h.poster.length<=2048 && widgetPoster(h.poster);
    if(!cover?.asset || !Number.isInteger(h.index) || h.index<0 || h.index>3 || (msg.ordinal!=null && msg.ordinal!==h.index+1) ||
      !['video','animated_gif'].includes(h.type) || typeof h.mediaId!=='string' || !/^(?:\d{1,22})?$/.test(h.mediaId) ||
      (h.mediaId && !cover.asset.startsWith('tweet_video/') && cover.asset.split('/')[1]!==h.mediaId))return false;
    return {key:cover.key,index:h.index,mediaId:h.mediaId,type:h.type};
  }catch{return false;}
}
export const sameLookupEvidence=(a,b)=>!!a && !!b && (a===true || b===true?a===b:
  a.key===b.key && a.index===b.index && a.mediaId===b.mediaId && a.type===b.type);
export function lookupReceipt(initial){
  let hint=initial;
  return {get hint(){return hint;},accept(next){
    if(hint===true && next && next!==true)hint=next;
    return sameLookupEvidence(hint,next);
  },async confirm(fromPublic,read,item,check,confirmLocal){
    if(fromPublic && this.accept(await read()) && matchesLookupItem(hint,item))return check();
    return confirmLocal(hint);
  }};
}
export const matchesLookupItem=(hint,item)=>!!item && (hint===true || !!hint && hint.index===item.index &&
  hint.type===item.searchMediaType && hint.key===widgetPoster(item.poster)?.key && (!hint.mediaId || hint.mediaId===item.mediaId));
export async function confirmSearchQuote(api,sender,msg,chosen,check,hint=true){
  const now=await currentSearchItem(api,sender,msg);
  if(!sameRendition(now,chosen) || !matchesLookupItem(hint,now))return {ok:false};
  return check();
}
export async function upgradeSearchFile(url,read,check,transfer){
  const from=xProgressiveFile(url);if(!from)return;
  let chosen=await read();
  for(let n=0;n<2;n++){
    if(!(xProgressiveFile(chosen?.url)?.pixels>from.pixels))return;
    let replacement;
    const result=await transfer(chosen,async()=>{
      const now=await read();
      if(!sameRendition(now,chosen)){
        replacement=now?.mediaId===chosen.mediaId && now.index===chosen.index?now:null;
        return {ok:false};
      }
      return check();
    });
    // Only a refused handoff may retry. Loss of permission, a new attachment,
    // a changed player, or an uncertain transfer must never start another job.
    if(!result?.playerChanged || !replacement)return result;
    if(!(await check())?.ok)return result;
    chosen=replacement;
  }
  // Both refreshes still listed the same original source, but their preferred
  // rendition kept changing. The caller rechecks the click before saving it.
}
