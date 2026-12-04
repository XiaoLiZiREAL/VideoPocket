import {readBytes} from './media-fetch.mjs';
import {readCompleteMp4} from './mp4-file.mjs';

const postPattern = /^https:\/\/www\.tiktok\.com\/@[\w.-]+\/video\/(\d{8,22})\/?$/;

export function tikTokPostLink(value){
  if(typeof value!=='string' || value.length>4096)return null;
  try{
    const u=new URL(value);
    if(u.origin!=='https://www.tiktok.com' || u.username || u.password)return null;
    const page=u.origin+u.pathname.replace(/\/$/,'');
    const match=/^https:\/\/www\.tiktok\.com\/@([a-z0-9._-]{1,32})\/video\/(\d{8,22})$/i.exec(page);
    return match && postPattern.test(page)?{page,creator:match[1],id:match[2]}:null;
  }catch{return null;}
}

export function bindTikTokPost(frameUrl, postLink) {
  const id = postPattern.exec(postLink)?.[1];
  if (!id) return;
  let frame;
  try { frame = new URL(frameUrl); } catch { return; }
  if (frame.origin !== 'https://www.tiktok.com' || frame.username || frame.password) return;
  if (frame.pathname === '/player/v1/'+id || (frame.origin+frame.pathname).match(postPattern)?.[1] === id) return postLink;
}

export function tikTokFile(html, postUrl, duration) {
  if(!Number.isFinite(duration) || duration<=0)return;
  return extractFile(html,postUrl,duration);
}
export function tikTokShareFile(html,page){
  const post=tikTokPostLink(page);
  if(post)return extractFile(html,post.page,undefined,post.creator);
}
function extractFile(html,postUrl,duration,creatorCheck) {
  const id = postPattern.exec(postUrl)?.[1];
  if (!id) return;
  const script = /<script\b[^>]*\bid=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!script) return;
  let detail;
  try { detail = JSON.parse(script[1]).__DEFAULT_SCOPE__?.['webapp.video-detail']; } catch { return; }
  const post = detail?.itemInfo?.itemStruct;
  if (detail?.statusCode !== 0 || post?.id !== id || !post.video ||
      !Number.isFinite(post.video.duration) || post.video.duration<=0 ||
      (creatorCheck ? typeof post.author?.uniqueId!=='string' || post.author.uniqueId.toLowerCase()!==creatorCheck.toLowerCase() ||
        (post.video.id!==undefined && post.video.id!==id) || post.privateItem===true || !!post.imagePost :
        Math.abs(post.video.duration-duration)>1.1)) return;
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
export async function readTikTokFile(url,size,makeSink,signal,onProgress) {
  const address = new URL(url);
  if (address.origin !== 'https://www.tiktok.com' || address.pathname !== '/aweme/v1/play/' ||
      address.username || address.password || !Number.isSafeInteger(size) || size < 32) throw Error('视频地址无效。');
  return readCompleteMp4(url,makeSink,{headers:{Range:'bytes=0-'},signal,referrerPolicy:'no-referrer'},size,onProgress);
}

export async function saveTikTokShare(page,makeSink,signal,onProgress){
  const post=tikTokPostLink(page);
  if(!post || page!==post.page)throw Error('请输入完整的 TikTok 视频帖子链接。');
  const {bytes}=await readBytes(post.page,{signal:AbortSignal.any([signal,AbortSignal.timeout(15000)]),limit:3*1024*1024,exactPublicUrl:true});
  const media=tikTokShareFile(new TextDecoder().decode(bytes),post.page);
  if(!media)throw Error('这个 TikTok 帖子没有提供可验证的公开视频文件，请打开原帖播放后尝试保存。');
  return readTikTokFile(media.url,media.size,makeSink,signal,onProgress);
}
