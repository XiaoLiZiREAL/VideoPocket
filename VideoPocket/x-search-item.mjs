import {widgetPoster,xWidgetItems,xPlaybackFile,xGifAsset} from './x-player.mjs';

export function selectSearchMedia(post,id,poster,ordinal){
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
  return item;
}
export async function currentSearchItem(api,sender,msg){
  if(msg.searchList!==true || sender.frameId!==0 || !sender.documentId || !/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\//.test(sender.url||'') ||
    !/^\d{1,22}$/.test(msg.xPost||'') || !/^[a-f0-9]{32}$/.test(msg.attemptId||'') || !widgetPoster(msg.poster)?.asset)return;
  const target={tabId:sender.tab.id,documentIds:[sender.documentId]};
  const read=async()=>{const [r]=await api.scripting.executeScript({target,world:'MAIN',func:id=>{
    if(location.pathname!=='/search')return null;
    return typeof globalThis.__vpSearchMedia1==='function'?globalThis.__vpSearchMedia1(id):false;
  },args:[msg.xPost]});return r?.documentId===sender.documentId && r.frameId===0?r.result:null;};
  try{
    let record=await read();
    if(record===false){await api.scripting.executeScript({target,world:'MAIN',files:['x-search-page.js']});record=await read();}
    return selectSearchMedia(record,msg.xPost,msg.poster,msg.ordinal);
  }catch{return;}
}
