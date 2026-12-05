import {biliPage,biliTargetMatches,getBiliMedia} from './bili.mjs';

const prefix='biliSource:';
const preparing=new Set();
const key=id=>prefix+id;
const sleep=ms=>new Promise(resolve=>setTimeout(resolve,ms));
const samePage=(url,target)=>biliPage(url)?.page===target;

// A slow navigation should leave time for the actual player to load. Each
// milestone may extend the wait once, even if the tab reloads or emits events
// repeatedly. Use elapsed time, independent of wall-clock adjustments.
export function biliPreparation(start){
  let phase=0,end=start+30000;
  return {
    waiting:now=>now<end,
    advance(next,now){
      if(next<=phase || (next!==1 && next!==2) || now>=end)return;
      phase=next;
      end=Math.min(start+55000,Math.max(end,now+(next===1?18000:15000)));
    }
  };
}

const relinquished=new Set();
const helpers=new Map();
const earlyUrls=new Map();
let restored=false;
function navigated(id,url) {
  const row=helpers.get(id);
  if(row){if(!belongs(url,row))relinquish(id);return;}
  if(restored || !url)return;
  const seen=earlyUrls.get(id) || new Set();
  if(seen.size>=4){relinquish(id);return;}
  seen.add(url);earlyUrls.set(id,seen);
}
function belongs(url,row) {
  return !url || url===row.bootstrap || samePage(url,row.page);
}
function compatible(tab,row) {
  return tab && !tab.active && !tab.pinned && !(tab.groupId>=0) && tab.windowId===row.windowId &&
    belongs(tab.url,row) && belongs(tab.pendingUrl,row);
}
function relinquish(id) {
  if(helpers.has(id))relinquished.add(id);
  helpers.delete(id);
  void chrome.storage.session.remove(key(id)).catch(()=>{});
}
async function stillOwned(id,row) {
  if(relinquished.has(id))return false;
  const [entry,tab]=await Promise.all([chrome.storage.session.get(key(id)),chrome.tabs.get(id).catch(()=>null)]);
  return entry[key(id)]?.token===row.token && compatible(tab,row) && !relinquished.has(id);
}

export async function biliTabAvailable(id,token) {
  const row=(await chrome.storage.session.get(key(id)))[key(id)];
  if(token)return row?.token===token && await stillOwned(id,row);
  return !row;
}

export async function releaseBiliTab(id,token) {
  const row=(await chrome.storage.session.get(key(id)))[key(id)];
  if(!row || row.token!==token)return;
  try{
    if(await stillOwned(id,row))await chrome.tabs.remove(id).catch(()=>{});
  } finally{
    helpers.delete(id);relinquished.delete(id);
    await chrome.storage.session.remove(key(id));
  }
}

export function installBiliTabTracking() {
  chrome.tabs.onActivated?.addListener(({tabId})=>relinquish(tabId));
  chrome.tabs.onRemoved.addListener(id=>{relinquish(id);relinquished.delete(id);});
  chrome.tabs.onMoved?.addListener(id=>relinquish(id));
  chrome.tabs.onDetached?.addListener(id=>relinquish(id));
  chrome.tabs.onUpdated?.addListener((id,change)=>{
    if(change.pinned===true || change.groupId>=0 || change.mutedInfo?.muted===false){relinquish(id);return;}
    if(!change.url)return;
    navigated(id,change.url);
  });
  chrome.webNavigation.onCommitted.addListener(details=>{
    if(details.frameId!==0)return;
    if(details.transitionQualifiers?.includes('forward_back'))relinquish(details.tabId);
    else navigated(details.tabId,details.url);
  });
}

export async function recoverBiliTabs(entries,getState) {
  const rows=Object.entries(entries).filter(([k])=>k.startsWith(prefix));
  for(const [k,row] of rows){
    const id=Number(k.slice(prefix.length));
    if([...earlyUrls.get(id) || []].some(url=>!belongs(url,row))){
      await chrome.storage.session.remove(k);
    } else if(!relinquished.has(id))helpers.set(id,row);
  }
  restored=true;earlyUrls.clear();
  if(!rows.length)return;
  const state=await getState();
  for(const [k,row] of rows) {
    const id=Number(k.slice(prefix.length));
    if(!preparing.has(id) && state?.assembly?.tabId!==id)await releaseBiliTab(id,row.token);
  }
}

export async function downloadBiliInBackground(origin,target,start) {
  const token=crypto.randomUUID();
  const row={token,page:target.page,windowId:origin.windowId,bootstrap:origin.incognito?'about:blank#video-pocket-'+token:chrome.runtime.getURL('bili-start.html')+'#'+token};
  const source=await chrome.tabs.create({windowId:origin.windowId,active:false,url:row.bootstrap}),id=source.id;
  helpers.set(id,row);preparing.add(id);
  let accepted=false;
  try {
    await chrome.storage.session.set({[key(id)]:row});
    if(source.incognito!==origin.incognito || !await stillOwned(id,row))return null;
    await chrome.tabs.update(id,{muted:true,url:target.page});
    const prep=biliPreparation(performance.now());
    let playerDocument=null;
    while(prep.waiting(performance.now())) {
      await sleep(550);
      const current=await chrome.tabs.get(id).catch(()=>null);
      if(!compatible(current,row) || !await stillOwned(id,row))return null;
      if(!samePage(current.url,target.page)){
        if(!current.url || current.url===row.bootstrap)continue;
        return null;
      }
      const frame=await chrome.webNavigation.getFrame({tabId:id,frameId:0}).catch(()=>null);
      if(!frame?.documentId || !samePage(frame.url,target.page))continue;
      if(!await stillOwned(id,row))return null;
      prep.advance(1,performance.now());
      if(frame.documentId!==playerDocument) {
        const [r]=await chrome.scripting.executeScript({target:{tabId:id,documentIds:[frame.documentId]},func:()=>{
          const video=document.querySelector('.bpx-player-video-wrap video');
          if(!video || video.mediaKeys)return false;
          video.muted=true;
          video.play().catch(()=>{});
          return true;
        }}).catch(()=>[]);
        if(r?.result!==true)continue;
        playerDocument=frame.documentId;
        prep.advance(2,performance.now());
      }
      const item=await getBiliMedia(id);
      if(!biliTargetMatches(target,item) || frame.documentId!==item.documentId)continue;
      if(!await stillOwned(id,row))return null;
      const result=await start(id,item,token,()=>stillOwned(id,row));
      accepted=!!result.jobId;
      return accepted?result:null;
    }
    return null;
  } finally {
    preparing.delete(id);
    if(!accepted){await releaseBiliTab(id,token);helpers.delete(id);relinquished.delete(id);}
  }
}
