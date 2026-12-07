const MiB = 1024 * 1024;
const MAX_RANGE_SKIP = 128 * MiB;
const IDLE_TIMEOUT = 45_000;

function unsupported(message) {
  return new Error(message + '，可尝试录制当前标签页。');
}

export function httpUrl(value, base) {
  try {
    const url = new URL(value, base);
    if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) {
      return url.href;
    }
  } catch { /* Report malformed URLs without exposing signed media links. */ }
  throw unsupported('视频地址格式不受支持');
}

// A single URL can serve an init box, a segment index and many actual video
// fragments. For byte-range playlists only count ranges the page really read.
export function matchesFragments(fragments, initUrl, requestedUrls, requestedRanges = new Map()) {
  const found = new Set();
  const needed = Math.min(2, fragments.length);
  for (const part of fragments) {
    if (part.range) {
      const {start, end} = part.range;
      const seen = requestedRanges.get(part.url) || [];
      if (seen.some(r => r.start <= start && r.end >= end)) found.add(part.url + "#" + start + "-" + end);
    } else if (part.url !== initUrl && requestedUrls.has(part.url)) {
      found.add(part.url);
    }
    if (found.size >= needed) return true;
  }
  return false;
}

async function fetchMedia(url, request, credentialOrigin) {
  if (new URL(url).origin === credentialOrigin) {
    // Fetch exposes an opaque redirect in a browser. Do not carry a signed-in
    // request to an origin chosen by the redirect or try to read Location.
    const response = await fetch(url, {...request, credentials: 'include', redirect: 'manual'});
    const redirected = response.type === 'opaqueredirect' || [301, 302, 303, 307, 308].includes(response.status);
    if (!redirected) return response;
    await response.body?.cancel();
  }
  return fetch(url, {...request, credentials: 'omit', redirect: 'follow', referrerPolicy:'no-referrer'});
}

export async function readBytes(url, { signal, limit, range, credentialOrigin, cache, exactPublicUrl, requireJson }) {
  signal?.throwIfAborted();
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal?.addEventListener('abort', abort, { once: true });
  let timer;
  const heartbeat = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), IDLE_TIMEOUT);
  };
  heartbeat();
  let readingBody=false;
  try {
    const headers = range ? { Range: 'bytes=' + range.start + '-' + range.end } : {};
    const request = {signal: controller.signal, headers, cache};
    const response = exactPublicUrl
      ? await fetch(url, {...request, credentials:'omit', redirect:'error', referrerPolicy:'no-referrer'})
      : await fetchMedia(url, request, credentialOrigin);
    if(requireJson && (response.status!==200 || !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '')))throw unsupported('网站未提供完整的视频信息');
    if (!response.ok || !response.body) {
      const error=unsupported('网站未返回可用的视频数据（HTTP ' + response.status + '）');
      error.httpStatus=response.status;
      if([408,500,502,503,504].includes(response.status)){
        const after=response.headers.get('Retry-After');
        const ms=after==null?0:/^\d+$/.test(after)?Number(after)*1000:Date.parse(after)-Date.now();
        if(Number.isFinite(ms) && ms<=5000)error.retryAfterMs=Math.max(0,ms);
      }
      throw error;
    }
    const finalUrl = httpUrl(response.url || url);
    const expectedLength = range && range.end - range.start + 1;
    let skip = 0;
    if (range && response.status === 206) {
      const returned = /^bytes (\d+)-(\d+)\/(\d+|\*)$/i.exec(response.headers.get('Content-Range') || '');
      if (!returned || Number(returned[1]) !== range.start || Number(returned[2]) !== range.end) {
        throw unsupported('网站返回的分段范围与播放列表不符');
      }
    } else if (range && response.status === 200) {
      // Some servers ignore Range. Read only the requested slice, with a
      // bounded skip so repeated reads cannot re-download huge files.
      skip = range.start;
      if (skip > MAX_RANGE_SKIP) throw unsupported('该网站未提供大文件的按范围读取');
    } else if (response.status === 206) {
      throw unsupported('网站只返回了部分视频数据');
    }
    if (!range && Number(response.headers.get('Content-Length')) > limit) {
      throw unsupported('视频分段或索引文件过大');
    }
    const reader = response.body.getReader();
    const parts = [];
    let size = 0;
    readingBody=true;
    for (;;) {
      heartbeat();
      const { done, value } = await reader.read();
      if (done) break;
      const offset = Math.min(skip, value.byteLength);
      skip -= offset;
      let chunk = value.subarray(offset);
      if (range && response.status === 200) chunk = chunk.subarray(0, expectedLength - size);
      size += chunk.byteLength;
      if (size > limit || (range && size > expectedLength)) throw unsupported('视频分段大小异常');
      if (chunk.byteLength) parts.push(chunk);
      if (range && response.status === 200 && size === expectedLength) break;
    }
    if (!size || (range && size !== expectedLength)) throw unsupported('视频分段不完整');
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const part of parts) {
      bytes.set(part, offset);
      offset += part.byteLength;
    }
    return { bytes, finalUrl };
  } catch (err) {
    signal?.throwIfAborted();
    if (controller.signal.aborted) throw unsupported('读取视频超时');
    if (err instanceof TypeError) {
      const error=unsupported('网络连接失败或网站限制了读取');
      if(readingBody)error.retryAfterMs=0;
      throw error;
    }
    throw err;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
    controller.abort();
  }
}

// Retry only a complete on-demand media part, before the caller appends any
// bytes. Manifest probes, live windows and access-denied replies stay single-shot.
export async function readVodPart(url,options) {
  for(let attempt=0;;attempt++){
    try{return await readBytes(url,attempt?{...options,cache:'no-cache'}:options);}
    catch(error){
      const {signal}=options;
      signal?.throwIfAborted();
      if(attempt>=2 || !Number.isFinite(error.retryAfterMs)){
        if(Number.isFinite(error.retryAfterMs) || [404,410].includes(error.httpStatus))error.vodPartUnavailable=true;
        throw error;
      }
      await new Promise((resolve,reject)=>{
        const abort=()=>{clearTimeout(timer);reject(signal.reason);};
        const timer=setTimeout(()=>{
          signal?.removeEventListener('abort',abort);resolve();
        },Math.max(error.retryAfterMs,attempt===0?400:1000));
        signal?.addEventListener('abort',abort,{once:true});
      });
    }
  }
}
