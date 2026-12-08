import {parseXPostLink,publicWidgetUrl,readXWidgetItems,readOnXClick} from './x-widget-source.mjs';
import {widgetPoster} from './x-player.mjs';

function attachments(items,xPost){
  if(!items.every(i=>i.textVideoCard===true && i.postId===xPost && !i.parentPostId && !i.quoteId))return [];
  if(items.length===1 && items[0].onlyVideo && !items[0].promoRole && items[0].kind!=='vmap')return items;
  if(items.length!==2 || !items.every(i=>i.kind==='vmap' && widgetPoster(i.poster)?.asset?.split('/')[1]===i.mediaId))return [];
  const cover=items.find(i=>i.promoRole==='cover'),main=items.find(i=>i.promoRole==='main');
  return cover && main && cover.mediaId!==main.mediaId?[cover,main]:[];
}

// Only the public detail page currently open in the sending top-level
// document may look up its own attachment. The feed never enumerates posts.
export function createXTextCardHandler({tabs,frames,sourceFor,download}){
  const pending=new Set(),recent=new Map();
  return async function handle(msg,sender){
    const {page,xPost,attemptId,mediaId,poster,promoRole}=msg,tabId=sender.tab?.id,doc=sender.documentId;
    const saving=msg.type==='PAGE_X_TEXT_CARD_SAVE';
    const changed={ok:false,error:'帖子或视频已切换，请重新点下载。'};
    if((!saving && msg.type!=='PAGE_X_TEXT_CARD_INFO') || sender.frameId!==0 || !doc || !Number.isInteger(tabId) ||
       typeof page!=='string' || page.length>16384 || !/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\//.test(page) ||
       !/^\d{1,22}$/.test(xPost) || parseXPostLink(page)?.postId!==xPost || parseXPostLink(page).ordinal!==null ||
       !sender.url?.startsWith(new URL(page).origin+'/'))return changed;
    if(saving && (!/^[0-9a-f]{32}$/.test(attemptId || '') || !/^\d{1,22}$/.test(mediaId || '') ||
        !widgetPoster(poster)?.asset || (promoRole!==undefined && !['cover','main'].includes(promoRole))))return changed;
    const key=JSON.stringify([tabId,doc,page]),lock=saving?JSON.stringify(['save',tabId,doc,page,mediaId]):'info'+key;
    if(pending.has(lock))return {ok:false,error:'这条视频正在处理，请稍候。'};
    const current=async()=>{
      const [tab,frame]=await Promise.all([tabs.get(tabId),frames.getFrame({tabId,frameId:0})]);
      return tab?.url===page && !tab.discarded && (!tab.pendingUrl || tab.pendingUrl===page) &&
        frame?.documentId===doc && frame.url===page && (!frame.documentLifecycle || frame.documentLifecycle==='active');
    };
    const confirm=async()=>{
      if(!await current())return {ok:false};
      const r=await tabs.sendMessage(tabId,{type:'VP_CONFIRM_X_TEXT_CARD',page,xPost,attemptId,mediaId,poster,...(promoRole && {promoRole})},{documentId:doc}).catch(()=>null);
      return {ok:r?.ok===true};
    };
    pending.add(lock);
    try{
      if(saving?!(await confirm()).ok:!await current())return changed;
      // Reuse the metadata request observed during discovery, never a chosen
      // media URL. Saving always re-reads the official attachment list.
      const previous=recent.get(key);
      const source=saving && previous && Date.now()-previous.at<60000?previous.source:await sourceFor(xPost);
      const read=()=>readXWidgetItems(publicWidgetUrl(xPost),source,saving);
      const items=attachments(saving?await readOnXClick(read,confirm):await read(),xPost);
      if(!saving){
        if(!await current())return changed;
        if(!items.length){recent.delete(key);return {ok:true,hasVideo:false};}
        recent.set(key,{source,at:Date.now()});
        if(recent.size>32)recent.delete(recent.keys().next().value);
        if(items.length===2)return {ok:true,hasVideo:true,clips:items.map(({mediaId,poster,promoRole,duration})=>({mediaId,poster,promoRole,duration}))};
        return {ok:true,hasVideo:true,mediaId:items[0].mediaId,poster:items[0].poster};
      }
      const item=items.find(i=>mediaId===i.mediaId && poster===i.poster && promoRole===i.promoRole);
      if(!item || !(await confirm()).ok)return changed;
      return await download(tabId,item,{documentId:doc,attemptId},confirm);
    }finally{pending.delete(lock);}
  };
}
