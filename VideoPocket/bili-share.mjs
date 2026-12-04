import {biliPage} from './bili.mjs';

function partParam(url) {
  const values=[...url.searchParams.getAll('p'),...url.searchParams.getAll('page')];
  if (values.some(x=>!/^\d{1,6}$/.test(x) || Number(x)<1) || new Set(values.map(Number)).size>1) return false;
  return values.length ? Number(values[0]) : null;
}

function legacyVideo(url) {
  if(!['https://www.bilibili.com','https://m.bilibili.com','https://bilibili.com'].includes(url.origin) || url.username || url.password)return null;
  const match=/^\/video\/av([1-9]\d{0,14})\/?$/i.exec(url.pathname);
  const part=partParam(url);
  return match && part!==false ? {aid:match[1],part} : null;
}

export function biliShare(value) {
  if (typeof value!=='string' || value.length>16384) return null;
  const text=value.trim();
  if (/^BV[a-zA-Z0-9]{10}$/.test(text)) return {target:biliPage('https://www.bilibili.com/video/'+text)};
  const av=/^av([1-9]\d{0,14})$/i.exec(text);
  if(av)return {aid:av[1],part:null};
  const direct=biliPage(text);
  if(direct)return {target:direct};
  let url;
  try { url=new URL(/^b23\.tv\//i.test(text)?'https://'+text:text); } catch { return null; }
  const legacy=legacyVideo(url);
  if(legacy)return legacy;
  if(url.origin!=='https://b23.tv' || url.username || url.password) return null;
  const path=/^\/([a-zA-Z0-9]{1,32})\/?$/.exec(url.pathname);
  const part=partParam(url);
  if(!path || part===false)return null;
  if(/^BV[a-zA-Z0-9]{10}$/.test(path[1])) {
    return {target:biliPage('https://www.bilibili.com/video/'+path[1]+'/'+(part?'?p='+part:''))};
  }
  const old=/^av([1-9]\d{0,14})$/i.exec(path[1]);
  if(old)return {aid:old[1],part};
  return {short:'https://b23.tv/'+path[1],part};
}

async function shortDestination(address,signal) {
  let timer,reportLocation;
  const observed=new Promise(resolve=>{reportLocation=resolve;});
  const extensionOrigin=chrome.runtime.getURL('').slice(0,-1);
  const event=chrome.webRequest.onHeadersReceived;
  const redirects=[301,302,303,307,308];
  function observe(details) {
    if(details.url!==address || details.initiator!==extensionOrigin || details.method!=='HEAD' || !redirects.includes(details.statusCode))return;
    const locations=details.responseHeaders?.filter(h=>h.name.toLowerCase()==='location');
    reportLocation(locations?.length===1 ? locations[0].value : null);
  }
  // Read our own anonymous HEAD response and leave its redirect unfollowed.
  event.addListener(observe,{urls:['https://b23.tv/*'],types:['xmlhttprequest']},['responseHeaders']);
  try {
    const response=await fetch(address,{method:'HEAD',redirect:'manual',cache:'no-store',credentials:'omit',referrerPolicy:'no-referrer',signal});
    if(redirects.includes(response.status)){
      const location=response.headers.get('location');
      if(location)return location;
    } else if(response.type!=='opaqueredirect')return null;
    // The webRequest event and fetch resolution can arrive in either order.
    timer=setTimeout(()=>reportLocation(null),1200);
    return await observed;
  } finally { clearTimeout(timer); event.removeListener(observe); }
}

const pendingShorts=new Map();
function readShort(address){
  if(!pendingShorts.has(address)){
    const request=shortDestination(address,AbortSignal.timeout(10000)).finally(()=>pendingShorts.delete(address));
    pendingShorts.set(address,request);
  }
  return pendingShorts.get(address);
}

async function resolveLegacy(aid,part,signal) {
  const address='https://api.bilibili.com/x/web-interface/view?aid='+aid;
  const response=await fetch(address,{credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',signal}).catch(()=>{throw Error('暂时无法读取 B 站视频信息，请重试。');});
  if(response.status!==200 || !response.body || !/^application\/json\b/i.test(response.headers.get('content-type') || ''))
    throw Error('B 站暂未提供这个 AV 号的视频信息。');
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let bytes=0,text='';
  for(;;){
    const {done,value}=await reader.read();
    if(done)break;
    bytes+=value.length;
    if(bytes>1024*1024){await reader.cancel();throw Error('B 站返回的视频信息过大。');}
    text+=decoder.decode(value,{stream:true});
  }
  let result;
  try { result=JSON.parse(text+decoder.decode()); } catch { throw Error('B 站返回的视频信息无法识别。'); }
  if(result?.code!==0 || String(result.data?.aid)!==aid || !/^BV[a-zA-Z0-9]{10}$/.test(result.data?.bvid || ''))
    throw Error('B 站暂未提供这个 AV 号的视频信息。');
  const wanted=part || 1;
  if(!Array.isArray(result.data.pages) || !result.data.pages.some(p=>p?.page===wanted))throw Error('这个视频没有指定的分 P。');
  return biliPage('https://www.bilibili.com/video/'+result.data.bvid+'/?p='+wanted);
}

export async function resolveBiliShare(value) {
  const parsed=biliShare(value);
  if(parsed?.target)return parsed.target;
  const signal=AbortSignal.timeout(10000);
  if(parsed?.aid)return resolveLegacy(parsed.aid,parsed.part,signal);
  if(!parsed?.short)throw Error('请输入哔哩哔哩视频链接。');
  let address;
  try { address=await readShort(parsed.short); }
  catch { throw Error('暂时无法读取 B 站短链接，请重试或粘贴视频页面地址。'); }
  let resolved;
  try { resolved=new URL(address); } catch { /* No public redirect was available. */ }
  const target=biliPage(address),legacy=resolved && legacyVideo(resolved);
  if(!target && !legacy)throw Error('这个短链接没有返回可识别的 B 站视频页面，请粘贴完整视频链接。');
  const destPart=partParam(resolved);
  if(parsed.part && destPart && parsed.part!==destPart)throw Error('短链接和视频页的分 P 不一致，请粘贴想下载的分 P 页面地址。');
  if(legacy)return resolveLegacy(legacy.aid,parsed.part || destPart,signal);
  if(!parsed.part || parsed.part===target.part)return target;
  return biliPage('https://www.bilibili.com/video/'+target.bvid+'/?p='+parsed.part);
}
