import {readBytes} from './media-fetch.mjs';
const reserved=new Set(['login','logout','signup','register','terms','privacy','pricing','features','business','upload','videos','account','settings','support','blog','dashboard','about','forgot','reset','plans','legal']);

export function streamablePage(value) {
  if (typeof value !== 'string' || value.length > 4096) return null;
  const input=value.trim();
  try {
    const u=new URL(/^(?:www\.)?streamable\.com\//i.test(input) ? 'https://'+input : input);
    if (!['https://streamable.com','https://www.streamable.com'].includes(u.origin) || u.username || u.password) return null;
    const path=/^\/(?:e\/)?([a-z0-9]{1,24})\/?$/.exec(u.pathname);
    return path && !reserved.has(path[1]) ? 'https://streamable.com/'+path[1] : null;
  } catch { return null; }
}

export function streamableEmbed(raw,base){
  try{
    const u=new URL(raw,base);
    return /^\/e\/[a-z0-9]{1,24}\/?$/.test(u.pathname)?streamablePage(u.href):null;
  }catch{return null;}
}

export function streamableFile(page, root) {
  function single(selector,attribute) {
    const entries=root.querySelectorAll(selector);
    return entries.length === 1 ? entries[0].getAttribute(attribute) : null;
  }
  const meta=key=>single('meta[property="'+key+'"]','content');
  if (single('link[rel="canonical"]','href') !== page || meta('og:url') !== page ||
      meta('og:type') !== 'video.other' || meta('og:video:type') !== 'video/mp4') return null;
  const id=new URL(page).pathname.slice(1);
  if (meta('og:video:secure_url') !== 'https://api-f.streamable.com/api/v1/videos/'+id+'/mp4') return null;
  const address=meta('og:video');
  let url;
  try { url=new URL(address); } catch { return null; }
  if (!/^https:\/\/cdn-[a-z0-9-]+\.streamable\.com$/.test(url.origin) || url.username || url.password ||
      url.hash || !/^\/video\/[\w/-]+\.mp4$/.test(url.pathname)) return null;
  const videos=[];
  for (const tag of root.querySelectorAll('script[type="application/ld+json"]')) {
    try {
      const schema=JSON.parse(tag.textContent);
      if (schema?.['@type'] === 'VideoObject') videos.push(schema);
    } catch { /* Other page metadata may have a different format. */ }
  }
  if (videos.length !== 1 || videos[0].contentUrl !== address) return null;
  const title=(meta('og:title') || '').replace(/^Watch\s+|\s*\|\s*Streamable$/gi,'').trim();
  return {url:url.href,title:title.slice(0,160) || 'Streamable '+id};
}

export async function resolveStreamableFile(link) {
  const page=streamablePage(link);
  if (!page) throw Error('请输入完整的 Streamable 视频链接。');
  const request={signal:AbortSignal.timeout(18000),exactPublicUrl:true};
  const {bytes}=await readBytes(page,{...request,limit:1024*1024});
  // Detached template contents do not execute scripts or load page subresources.
  const template=document.createElement('template');
  template.innerHTML=new TextDecoder().decode(bytes);
  const file=streamableFile(page,template.content);
  if (!file) throw Error('这个 Streamable 页面没有提供可确认的公开 MP4。');
  return file;
}
