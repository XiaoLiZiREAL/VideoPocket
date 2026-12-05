import {weiboLink,weiboCode} from './weibo-link.mjs';

const tabs=new Map(),pending=new Set();
const wait=ms=>new Promise(resolve=>setTimeout(resolve,ms));
export function matchesWeiboSource(post,url){
  const actual=weiboLink(url);
  return !!actual?.author && actual.code===post.code && (!post.author || actual.author===post.author);
}
export function helperRoute(row,url){
  if(!url || url===row.blank || url===row.start || matchesWeiboSource(row.post,url))return true;
  try{
    const u=new URL(url);
    if(row.post.object && weiboLink(url)?.object===row.post.object)return true;
    if(row.post.mid && ['https://weibo.com','https://www.weibo.com'].includes(u.origin) && weiboLink(url)?.mid===row.post.mid)return true;
    // The normal guest navigation sometimes visits these official pages.
    // Never enter information or interact with those pages.
    return !u.username && !u.password && ['https://passport.weibo.com','https://login.sina.com.cn'].includes(u.origin);
  }catch{return false;}
}
// Runs in a video share document. The destination post must separately confirm
// this object's identity before its player can be used.
export function tvPostLink(object){
  if(!['https://weibo.com','https://www.weibo.com'].includes(location.origin) || location.pathname.replace(/\/$/,'')!=='/tv/show/'+object)return null;
  const pairs=new Map();
  for(const a of document.links){
    let u;try{u=new URL(a.href);}catch{continue;}
    if(!['https://weibo.com','https://www.weibo.com'].includes(u.origin) || u.username || u.password)continue;
    const m=/^\/(\d{1,20})\/([1-9]\d{11,19})\/?$/.exec(u.pathname);
    if(m)pairs.set(m[1]+'/'+m[2],{author:m[1],mid:m[2]});
    if(pairs.size>1)return null;
  }
  return pairs.values().next().value || null;
}
export function trackWeiboHelpers(api=chrome){
  const drop=id=>tabs.delete(id);
  api.tabs.onActivated?.addListener(e=>drop(e.tabId));api.tabs.onDetached?.addListener(drop);
  api.tabs.onMoved?.addListener(drop);api.tabs.onRemoved?.addListener(drop);
  api.tabs.onUpdated?.addListener((id,c)=>{
    const row=tabs.get(id);
    if(row && (c.pinned===true || c.groupId>=0 || c.mutedInfo?.muted===false || (c.url && !helperRoute(row,c.url))))drop(id);
  });
  api.webNavigation.onCommitted?.addListener(e=>{
    const r=tabs.get(e.tabId);
    if(r && e.frameId===0 && (e.transitionQualifiers?.includes('forward_back') || !helperRoute(r,e.url)))drop(e.tabId);
  });
  api.downloads?.onChanged?.addListener(delta=>{
    if(!['complete','interrupted'].includes(delta.state?.current))return;
    for(const [id,row] of tabs)if(row.deferred)void closeFinished(id,row).catch(()=>{});
  });
}
export const isWeiboHelper=id=>tabs.has(id);
async function owned(id,row){
  if(tabs.get(id)!==row)return false;
  const t=await chrome.tabs.get(id).catch(()=>null);
  return !!t && tabs.get(id)===row && !t.active && !t.pinned && !(t.groupId>=0) && t.incognito===row.incognito &&
    t.windowId===row.windowId && helperRoute(row,t.url) && helperRoute(row,t.pendingUrl);
}
async function closeFinished(id,row){
  const [d]=await chrome.downloads.search({url:row.deferred});
  if(d?.url!==row.deferred || !['complete','interrupted'].includes(d.state) || !await owned(id,row))return;
  tabs.delete(id);await chrome.tabs.remove(id).catch(()=>{});
}
export async function withWeiboSource(origin,post,inspect){
  const key=origin.windowId+'|'+(post.object || post.code);
  if(pending.has(key))throw Error('正在读取这条微博，请稍候。');
  pending.add(key);
  let id,row,mayClose=true;
  try{
    const blank='about:blank#video-pocket-'+crypto.randomUUID(),start=post.desktop || post.page;
    row={post,blank,start,windowId:origin.windowId,incognito:origin.incognito};
    const tab=await chrome.tabs.create({active:false,windowId:origin.windowId,url:blank});id=tab.id;tabs.set(id,row);
    if(!await owned(id,row))return null;
    await chrome.tabs.update(id,{url:start,muted:true});
    let end=Date.now()+35000,last=0;
    while(Date.now()<end && await owned(id,row)){
      const f=await chrome.webNavigation.getFrame({tabId:id,frameId:0}).catch(()=>null);
      if(post.object && !row.post.code && f?.documentId && weiboLink(f.url)?.object===post.object){
        const [result]=await chrome.scripting.executeScript({target:{tabId:id,documentIds:[f.documentId]},world:'ISOLATED',func:tvPostLink,args:[post.object]}).catch(()=>[]);
        const ref=result?.result,code=weiboCode(ref?.mid);
        if(result?.documentId===f.documentId && code && /^\d{1,20}$/.test(ref.author) && await owned(id,row)){
          row.post={...post,author:ref.author,mid:ref.mid,code};
          await chrome.tabs.update(id,{url:'https://weibo.com/'+ref.author+'/'+code});
          end=Date.now()+35000;
        }
      }
      if(f?.documentId && matchesWeiboSource(row.post,f.url) && Date.now()-last>1300){
        const target={tabId:id,documentIds:[f.documentId]};
        const [ready]=await chrome.scripting.executeScript({target,world:'ISOLATED',func:()=>[...document.querySelectorAll('article video')].some(v=>!v.mediaKeys && /^https:\/\/f\.video\.weibocdn\.com\//.test(v.currentSrc))}).catch(()=>[]);
        if(ready?.result && ready.documentId===f.documentId && await owned(id,row)){
          last=Date.now();
          const reply=await inspect(id,f,()=>owned(id,row),row.post);
          if(reply?.blobUrl){
            // Publishing the object URL starts an asynchronous browser download.
            // Never close the owning document while that transfer is still active.
            mayClose=false;
            for(let i=0;i<100 && await owned(id,row);i++){
              const hits=await chrome.downloads.search({url:reply.blobUrl});
              const terminal=hits.find(d=>d.url===reply.blobUrl && ['complete','interrupted'].includes(d.state));
              if(terminal){mayClose=true;if(terminal.state==='interrupted')throw Error('浏览器中断了微博文件传输，请在下载记录中查看。');break;}
              await wait(350);
            }
            if(!mayClose && await owned(id,row)){
              row.deferred=reply.blobUrl;
              // Recheck after installing the watch so a just-finished download
              // cannot slip between the last poll and the terminal event.
              void closeFinished(id,row).catch(()=>{});
            }
          }
          if(reply)return reply;
        }
      }
      await wait(450);
    }
    return null;
  }finally{
    try{if(id!==undefined && mayClose && await owned(id,row))await chrome.tabs.remove(id).catch(()=>{});}
    finally{if(!row?.deferred)tabs.delete(id);pending.delete(key);}
  }
}
