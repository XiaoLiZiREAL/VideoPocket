import {widgetPoster,xWidgetItems,xPlaybackFile,xGifAsset,xDeclaredSource} from './x-player.mjs';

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
  return item;
}
export async function currentSearchItem(api,sender,msg){
  const bare=msg.bareSearch===true;
  if(msg.searchList!==true || sender.frameId!==0 || !sender.documentId || !/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\//.test(sender.url||'') ||
    !/^\d{1,22}$/.test(msg.xPost||'') || !/^[a-f0-9]{32}$/.test(msg.attemptId||'') ||
    (bare?(msg.type!=='PAGE_X_STALLED_POST' || msg.poster!=='' || (msg.ordinal!=null && (!Number.isInteger(msg.ordinal) || msg.ordinal<1 || msg.ordinal>4)) || msg.quoteParent!=null || msg.declaredSrc!=null):!widgetPoster(msg.poster)?.asset))return;
  const target={tabId:sender.tab.id,documentIds:[sender.documentId]};
  const parent=msg.quoteParent??null;
  if(parent!==null && (typeof parent!=='string' || !/^\d{1,22}$/.test(parent) || parent===msg.xPost))return;
  const read=async()=>{const [r]=await api.scripting.executeScript({target,world:'MAIN',func:(id,parent,bare,ordinal)=>{
    if(location.pathname!=='/search')return null;
    if(bare){
      if(ordinal==null && typeof globalThis.__vpSearchBareMedia1==='function')return globalThis.__vpSearchBareMedia1(id);
      return typeof globalThis.__vpSearchBareMedia2==='function'?globalThis.__vpSearchBareMedia2(id,ordinal):false;
    }
    return typeof globalThis.__vpSearchMedia2==='function'?globalThis.__vpSearchMedia2(id,parent):false;
  },args:[msg.xPost,parent,bare,msg.ordinal??null]});return r?.documentId===sender.documentId && r.frameId===0?r.result:null;};
  try{
    let record=await read();
    if(record===false){await api.scripting.executeScript({target,world:'MAIN',files:['x-search-page.js']});record=await read();}
    if((record?.quoteParent??null)!==parent)return;
    if(bare){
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
export async function confirmSearchQuote(api,sender,msg,chosen,check){
  const now=await currentSearchItem(api,sender,msg);
  if(!now || now.url!==chosen.url || now.hlsUrl!==chosen.hlsUrl || now.mediaId!==chosen.mediaId || now.index!==chosen.index)return {ok:false};
  return check();
}
