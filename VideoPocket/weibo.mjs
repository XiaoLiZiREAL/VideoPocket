import {weiboLink,inspectWeiboPost} from './weibo-link.mjs';
const postOrigins = new Set(['https://weibo.com', 'https://www.weibo.com']);

export function bindWeiboPost(frameUrl, source) {
  try {
    const page = new URL(frameUrl), file = new URL(source);
    if (!postOrigins.has(page.origin) || page.username || page.password ||
        !/^\/\d{1,20}\/[a-zA-Z0-9]{5,22}\/?$/.test(page.pathname) ||
        file.origin !== 'https://f.video.weibocdn.com' || file.username || file.password || file.hash ||
        !/^\/o0\/[a-zA-Z0-9_-]+\.mp4$/.test(file.pathname)) return null;
    return page.origin + page.pathname.replace(/\/$/, '');
  } catch { return null; }
}

// Runs in this extension's isolated world in the exact document that selected the file.
// Pass only the prepared file's lease between the worker and the document.
async function prepareFile(post, source, lease, declaredDuration, higher) {
  const candidates = () => Array.from(document.querySelectorAll('video')).filter(v => v.currentSrc === source);
  const video = candidates()[0];
  const fromLink=Number.isFinite(declaredDuration) && declaredDuration>0;
  const sameSource = () => (!fromLink || !!video?.closest('article')) && video?.isConnected && video.currentSrc === source && !video.mediaKeys &&
    location.origin + location.pathname.replace(/\/$/, '') === post;
  const current = () => sameSource() && candidates().length === 1 && (fromLink ||
    (video.videoWidth > 0 && Number.isFinite(video.duration) && video.duration > 0));
  if (!current()) return false;
  const duration = fromLink ? declaredDuration : video.duration, width = video.videoWidth, height = video.videoHeight;
  const controller = new AbortController();
  const abort = () => controller.abort();
  for (const event of ['encrypted','emptied','loadstart']) video.addEventListener(event, abort, {signal:controller.signal});
  addEventListener('pagehide', abort, {signal:controller.signal});
  let timer;
  const heartbeat = () => { clearTimeout(timer); timer = setTimeout(abort, 45000); };
  let objectUrl;
  try {
    heartbeat();
    const requested=higher || source;
    const response = await fetch(requested,{mode:'cors', credentials:'omit', redirect:'error', signal:controller.signal});
    const size = Number(response.headers.get('content-length'));
    if (response.status !== 200 || response.url !== requested || !response.body ||
        !/^video\/mp4(?:\s*;|$)/i.test(response.headers.get('content-type') || '') ||
        !Number.isSafeInteger(size) || size < 32 || size > 4 * 1024 ** 3) return false;
    let received = 0;
    const checked = response.body.pipeThrough(new TransformStream({transform(chunk, writer) {
      if (!sameSource()) abort();
      controller.signal.throwIfAborted();
      heartbeat();
      received += chunk.byteLength;
      if (received > size) throw Error();
      writer.enqueue(chunk);
    }}));
    // Let Chromium manage Blob backing storage, without assembling large JS buffers.
    const blob = await new Response(checked,{headers:{'Content-Type':'video/mp4'}}).blob();
    if (received !== size || blob.size !== size || !current() || controller.signal.aborted) return false;
    const head = new Uint8Array(await blob.slice(0,12).arrayBuffer());
    if (String.fromCharCode(...head.subarray(4,8)) !== 'ftyp') return false;
    if(higher){
      // A higher resolution is useful only when it also preserves the sound.
      // Read box headers in place. Only the small handler identifiers are needed.
      const box=async(at,end)=>{
        const b=new Uint8Array(await blob.slice(at,Math.min(end,at+16)).arrayBuffer());if(b.length<8)throw Error();
        const dv=new DataView(b.buffer),n=dv.getUint32(0),head=n===1?16:8;
        const len=n===1?Number(dv.getBigUint64(8)):n || end-at;
        if(!Number.isSafeInteger(len) || len<head || len>end-at)throw Error();
        return {type:String.fromCharCode(...b.slice(4,8)),begin:at+head,end:at+len};
      };
      let count=0;const scan=async(start,end,path)=>{
        for(let i=start;i<end;){if(++count>4096)throw Error();controller.signal.throwIfAborted();
          const b=await box(i,end);i=b.end;if(b.type!==path[0])continue;
          if(path.length>1){if(await scan(b.begin,b.end,path.slice(1)))return true;}
          else if(b.end-b.begin>=12 && await blob.slice(b.begin+8,b.begin+12).text()==='soun')return true;
        }
        return false;
      };
      if(!await scan(0,size,['moov','trak','mdia','hdlr']))return false;
    }
    objectUrl = URL.createObjectURL(blob);
    const check = document.createElement('video');
    try {
      const metadata = new Promise(resolve => {
        const deadline = setTimeout(() => resolve(false),8000);
        const finish = ok => {clearTimeout(deadline);resolve(ok);};
        check.onloadedmetadata = () => finish(check.videoWidth>0 && check.videoHeight>0 && (higher?
          ((Math.min(check.videoWidth,check.videoHeight)>=720 || Math.max(check.videoWidth,check.videoHeight)>=1280) && (!width || (check.videoWidth*check.videoHeight>width*height && Math.abs(check.videoWidth/check.videoHeight/(width/height)-1)<0.035))):
          ((!width && fromLink) || (check.videoWidth === width && check.videoHeight === height))) &&
          Number.isFinite(check.duration) && Math.abs(check.duration - duration) <= (fromLink?1.1:0.15));
        check.onerror = () => finish(false);
      });
      check.preload = 'metadata';
      check.src = objectUrl;
      if (!await metadata || !current() || controller.signal.aborted) return false;
    } finally {
      check.onloadedmetadata = check.onerror = null;
      check.removeAttribute('src');
      check.load();
    }
    const saved = objectUrl;
    const leases = globalThis.__videoPocketWeiboLeases ??= new Map();
    const discard = () => { leases.delete(lease); URL.revokeObjectURL(saved); abort(); };
    const expiry = setTimeout(discard,30000);
    leases.set(lease, (filename,trackTransfer) => {
      leases.delete(lease);
      clearTimeout(expiry);
      if (!filename || !current() || controller.signal.aborted) { discard(); return false; }
      try {
        const anchor = document.createElement('a');
        anchor.href = saved;
        anchor.download = filename;
        anchor.click();
        // Chromium resolves the object URL asynchronously when accepting the download.
        setTimeout(discard,60000);
        return trackTransfer?{blobUrl:saved}:true;
      } catch { discard(); return false; }
    });
    objectUrl = null;
    return true;
  } catch { return false; }
  finally {
    clearTimeout(timer);
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    if (!globalThis.__videoPocketWeiboLeases?.has(lease)) abort();
  }
}

function publishFile(lease, filename, trackTransfer) {
  return globalThis.__videoPocketWeiboLeases?.get(lease)?.(filename,trackTransfer) || false;
}

export async function saveWeiboFile(tabId, item, filename, attemptId) {
  if (!item.weiboPost) return null;
  const error = () => Error('微博视频已切换或未能读到完整原片，请回到原帖再点一次。');
  const {documentId, frameId, url, weiboPost} = item;
  if (!Number.isInteger(frameId) || !documentId || !Number.isInteger(tabId) ||
      bindWeiboPost(weiboPost,url) !== weiboPost) throw error();
  const frame = await chrome.webNavigation.getFrame({tabId,frameId}).catch(() => null);
  if (frame?.documentId !== documentId || bindWeiboPost(frame.url,url) !== weiboPost) throw error();
  const target = {tabId, documentIds:[documentId]};
  const run = async (func,args) => {
    const [row] = await chrome.scripting.executeScript({target,world:'ISOLATED',func,args});
    return row?.frameId === frameId && row.documentId === documentId && row.result;
  };
  const lease = crypto.randomUUID();
  const confirm = async () => Number.isFinite(item.shareDuration) ? await run((post,source)=>{
    const players=[...document.querySelectorAll('video')].filter(v=>v.currentSrc===source);
    return location.origin+location.pathname.replace(/\/$/,'')===post && players.length===1 && !!players[0].closest('article') && !players[0].mediaKeys;
  },[weiboPost,url]) : (await chrome.tabs.sendMessage(tabId,
    {type:'VP_CONFIRM_PLAYER',playerSrc:url,attemptId},{documentId}))?.ok === true;
  let prepared = false;
  try {
    if ((item.canContinue && !await item.canContinue()) || !await confirm()) throw error();
    let higher=item.higher;
    if(!Number.isFinite(item.shareDuration)){
      const p=weiboLink(weiboPost);
      const [row]=p?await chrome.scripting.executeScript({target,world:'ISOLATED',func:inspectWeiboPost,args:[p.author,p.code,{source:url}]}).catch(()=>[]):[];
      if(row?.frameId===frameId && row.documentId===documentId && row.result?.url===url)higher=row.result.higher;
    }
    const offered=!!higher && higher!==url && bindWeiboPost(weiboPost,higher)===weiboPost;
    if(offered)prepared=await run(prepareFile,[weiboPost,url,lease,item.shareDuration || null,higher]);
    const upgraded=prepared;
    if(!prepared && (!offered || await confirm()))prepared=await run(prepareFile,[weiboPost,url,lease,...(item.shareDuration?[item.shareDuration]:[])]);
    if (!prepared) throw error();
    if ((item.canContinue && !await item.canContinue()) || !await confirm()) throw error();
    const published=await run(publishFile,[lease,filename,...(item.trackTransfer?[true]:[])]);
    if (!published)throw error();
    prepared = false;
    return {ok:true,...(item.trackTransfer && {blobUrl:published.blobUrl}),message:upgraded?'已开始保存微博提供的高清 MP4。':offered?'高清文件未能确认，已保存当前播放版本。':'微博视频已交给浏览器保存，可在下载记录中查看。'};
  } catch { throw error(); }
  finally { if (prepared) await run(publishFile,[lease,'']).catch(() => {}); }
}
