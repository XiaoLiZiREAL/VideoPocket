import {otherVideoPage,pageAddress,readPageVideos} from './page-link.mjs';

// Keep the first GET in the offscreen document so closing the popup after
// acceptance cannot lose a one-use response or start a second download.
export async function lookupPage(page,signal,playerOnly=false){
  const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
  const ready=await chrome.runtime.sendMessage({type:'PUBLIC_PAGE_ENGINE',tabId:tab?.id});
  signal.throwIfAborted();
  if(!ready?.ok)throw Error(ready?.error || '无法准备视频下载。');
  const port=chrome.runtime.connect({name:'vp-public-page'});
  return new Promise((resolve,reject)=>{
    const close=()=>port.disconnect();
    const abort=()=>{close();reject(signal.reason);};
    signal.addEventListener('abort',abort,{once:true});
    port.onDisconnect.addListener(()=>{
      signal.removeEventListener('abort',abort);
      reject(Error(chrome.runtime.lastError?.message || '视频查找已结束，请重试。'));
    });
    port.onMessage.addListener(reply=>{
      if(!reply.token){signal.removeEventListener('abort',abort);close();}
      if(reply.error)reject(Error(reply.error));else resolve(reply);
    });
    port.postMessage({page:page.href,playerOnly});
  });
}

export function listenForPages(){
  const pending=new Map();
  chrome.runtime.onConnect.addListener(port=>{
    if(port.name!=='vp-public-page' || port.sender?.id!==chrome.runtime.id ||
       port.sender?.url!==chrome.runtime.getURL('popup.html'))return;
    const control=new AbortController();let started=false,consumed=false,token,timer;
    function drop(){
      clearTimeout(timer);
      if(!consumed)control.abort();
      if(token)pending.delete(token);
    }
    port.onDisconnect.addListener(drop);
    port.onMessage.addListener(async msg=>{
      if(started)return;started=true;
      try{
        const playerOnly=msg.playerOnly===true;
        const page=playerOnly?pageAddress(msg.page):otherVideoPage(msg.page);
        if(!page)throw Error('网页链接无效。');
        const result=await readPageVideos(page,control.signal,(file,response,controller)=>{
          control.signal.throwIfAborted();
          token=crypto.randomUUID();
          pending.set(token,{file,response,controller,take(){
            consumed=true;clearTimeout(timer);pending.delete(token);port.disconnect();
          }});
          timer=setTimeout(()=>{drop();port.disconnect();},30000);
          return token;
        },playerOnly);
        control.signal.throwIfAborted();
        port.postMessage(result);
      }catch(error){drop();try{port.postMessage({error:error.message});}catch{}}
    });
  });
  return (token,url,kind)=>{
    const entry=pending.get(token);
    if(!entry || entry.file.url!==url || entry.file.kind!==kind)throw Error('临时文件已过期，请重新粘贴链接。');
    entry.take();return entry;
  };
}
