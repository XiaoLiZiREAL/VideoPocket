import {readBytes} from './media-fetch.mjs';
import {readCompleteMp4} from './mp4-file.mjs';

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

// Keep the CDN's MP4 bytes intact, even when the browser's download manager
// receives a different redirect from an ordinary extension fetch.
export async function readTikTokFile(url,size,makeSink) {
  const address = new URL(url);
  if (address.origin !== 'https://www.tiktok.com' || address.pathname !== '/aweme/v1/play/' ||
      address.username || address.password || !Number.isSafeInteger(size) || size < 32) throw Error('视频地址无效。');
  return readCompleteMp4(url,makeSink,{headers:{Range:'bytes=0-'}},size);
}
