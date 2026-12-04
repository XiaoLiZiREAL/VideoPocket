import {readBytes} from './media-fetch.mjs';
import {mp4Tracks} from './hls.mjs';

const postPattern = /^https:\/\/www\.tiktok\.com\/@[\w.-]+\/video\/(\d{8,22})\/?$/;

export function bindTikTokPost(frameUrl, postLink) {
  const id = postPattern.exec(postLink)?.[1];
  if (!id) return;
  let frame;
  try { frame = new URL(frameUrl); } catch { return; }
  if (frame.origin !== 'https://www.tiktok.com' || frame.username || frame.password) return;
  if (frame.pathname === '/player/v1/'+id || (frame.origin+frame.pathname).match(postPattern)?.[1] === id) return postLink;
}

export function tikTokFile(html, postUrl, duration) {
  const id = postPattern.exec(postUrl)?.[1];
  if (!id || !Number.isFinite(duration) || duration <= 0) return;
  const script = /<script\b[^>]*\bid=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!script) return;
  let detail;
  try { detail = JSON.parse(script[1]).__DEFAULT_SCOPE__?.['webapp.video-detail']; } catch { return; }
  const post = detail?.itemInfo?.itemStruct;
  if (detail?.statusCode !== 0 || post?.id !== id || !post.video ||
      !Number.isFinite(post.video.duration) || Math.abs(post.video.duration-duration) > 1.1) return;
  const variants = Array.isArray(post.video.bitrateInfo) ? post.video.bitrateInfo : [];
  const choices = [];
  for (const variant of variants) {
    const size = Number(variant?.PlayAddr?.DataSize);
    if (!Number.isSafeInteger(size) || size < 32 || !Array.isArray(variant.PlayAddr.UrlList)) continue;
    for (const address of variant.PlayAddr.UrlList) {
      let url;
      try { url = new URL(address); } catch { continue; }
      if (url.origin !== 'https://www.tiktok.com' || url.username || url.password || url.pathname !== '/aweme/v1/play/') continue;
      choices.push({url:url.href,size,compatible:variant.CodecType === 'h264',rate:Number(variant.Bitrate) || 0});
      break;
    }
  }
  choices.sort((a,b) => Number(b.compatible)-Number(a.compatible) || b.rate-a.rate || b.size-a.size);
  if (!choices.length) return;
  const creator = /^https:\/\/www\.tiktok\.com\/(@[\w.-]+)\//.exec(postUrl)[1];
  return {...choices[0],title:typeof post.desc === 'string' && post.desc.trim() ? post.desc.trim().slice(0,120) : creator+' - '+id};
}

export async function resolveTikTokFile(postUrl, duration) {
  if (!postPattern.test(postUrl)) return;
  const {bytes,finalUrl} = await readBytes(postUrl,{signal:AbortSignal.timeout(12000),limit:3*1024*1024});
  if (new URL(finalUrl).origin !== 'https://www.tiktok.com') return;
  return tikTokFile(new TextDecoder().decode(bytes),postUrl,duration);
}

async function verifyVideo(file) {
  let media=false, video=false, offset=0, boxes=0;
  while (offset < file.size) {
    const head = new Uint8Array(await file.slice(offset,offset+16).arrayBuffer());
    if (head.length < 8 || ++boxes > 32000) break;
    const view = new DataView(head.buffer);
    const name = String.fromCharCode(...head.subarray(4,8));
    const short = view.getUint32(0);
    const header = short === 1 ? 16 : 8;
    if (head.length < header) break;
    const length = short === 1 ? Number(view.getBigUint64(8)) : short || file.size-offset;
    if (!Number.isSafeInteger(length) || length < header || length > file.size-offset || name === 'pssh') break;
    if (name === 'mdat' && length > header) media=true;
    if (name === 'moov' && length <= 32*1024*1024) {
      const moov = new Uint8Array(await file.slice(offset+header,offset+length).arrayBuffer());
      video = [...mp4Tracks(moov).values()].includes('vide');
    }
    offset += length;
  }
  if (offset !== file.size || !media || !video) throw Error('文件没有完整的 MP4 视频轨道。');
}

// Keep the CDN's MP4 bytes intact, even when the browser's download manager
// receives a different redirect from an ordinary extension fetch.
export async function readTikTokFile(url,size,makeSink) {
  const address = new URL(url);
  if (address.origin !== 'https://www.tiktok.com' || address.pathname !== '/aweme/v1/play/' ||
      address.username || address.password || !Number.isSafeInteger(size) || size < 32) throw Error('视频地址无效。');
  const sink = await makeSink();
  const controller = new AbortController();
  let timer;
  const heartbeat = () => { clearTimeout(timer); timer=setTimeout(()=>controller.abort(),40000); };
  try {
    if (sink.memory && size > 96*1024*1024) throw Error('该视频需要浏览器的临时磁盘空间。');
    heartbeat();
    const response = await fetch(url,{credentials:'omit',headers:{Range:'bytes=0-'},signal:controller.signal});
    if (!response.body || !(response.status === 200 || (response.status === 206 &&
        response.headers.get('Content-Range') === 'bytes 0-'+(size-1)+'/'+size))) throw Error('网站未提供完整的 MP4 文件。');
    const reader = response.body.getReader();
    const header = new Uint8Array(8);
    let count=0;
    for (;;) {
      heartbeat();
      const {done,value} = await reader.read();
      if (done) break;
      if (count+value.length > size) throw Error('视频文件大小与网站信息不符。');
      if (count < header.length) header.set(value.subarray(0,header.length-count),count);
      if (count < 8 && count+value.length >= 8 && String.fromCharCode(...header.subarray(4)) !== 'ftyp') throw Error('网站返回的文件不是 MP4。');
      count += value.length;
      await sink.write(new Blob([value]));
    }
    if (count !== size) throw Error('视频下载不完整，请再试一次。');
    const file = await sink.finish();
    try { await verifyVideo(file.blob); }
    catch (error) { await file.clean?.(); throw error; }
    return file;
  } catch (error) {
    await sink.abort();
    throw error;
  } finally { clearTimeout(timer); controller.abort(); }
}
