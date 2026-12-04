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
async function prepareFile(post, source, lease, declaredDuration) {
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
    const response = await fetch(source,{mode:'cors', credentials:'omit', redirect:'error', signal:controller.signal});
    const size = Number(response.headers.get('content-length'));
    if (response.status !== 200 || response.url !== source || !response.body ||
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
    objectUrl = URL.createObjectURL(blob);
    const check = document.createElement('video');
    try {
      const metadata = new Promise(resolve => {
        const deadline = setTimeout(() => resolve(false),8000);
        const finish = ok => {clearTimeout(deadline);resolve(ok);};
        check.onloadedmetadata = () => finish(check.videoWidth>0 && check.videoHeight>0 && ((!width && fromLink) || (check.videoWidth === width && check.videoHeight === height)) &&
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
    leases.set(lease, filename => {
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
        return true;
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

function publishFile(lease, filename) {
  return globalThis.__videoPocketWeiboLeases?.get(lease)?.(filename) === true;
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
    return row?.frameId === frameId && row.documentId === documentId && row.result === true;
  };
  const lease = crypto.randomUUID();
  const confirm = async () => Number.isFinite(item.shareDuration) ? await run((post,source)=>{
    const players=[...document.querySelectorAll('video')].filter(v=>v.currentSrc===source);
    return location.origin+location.pathname.replace(/\/$/,'')===post && players.length===1 && !!players[0].closest('article') && !players[0].mediaKeys;
  },[weiboPost,url]) : (await chrome.tabs.sendMessage(tabId,
    {type:'VP_CONFIRM_PLAYER',playerSrc:url,attemptId},{documentId}))?.ok === true;
  let prepared = false;
  try {
    if (!await confirm()) throw error();
    prepared = await run(prepareFile,[weiboPost,url,lease,...(item.shareDuration?[item.shareDuration]:[])]);
    if (!prepared) throw error();
    if (!await confirm() || !await run(publishFile,[lease,filename])) throw error();
    prepared = false;
    return {ok:true,message:'微博原片已交给浏览器保存，可在下载记录中查看。'};
  } catch { throw error(); }
  finally { if (prepared) await run(publishFile,[lease,'']).catch(() => {}); }
}
