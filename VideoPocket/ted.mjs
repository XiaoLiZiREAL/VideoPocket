function talkPage(address) {
  try {
    const url = new URL(address);
    if (url.origin !== 'https://www.ted.com' || url.username || url.password) return null;
    const path = /^\/talks\/([a-z0-9][a-z0-9_-]*)\/?$/.exec(url.pathname);
    return path && {canonical:url.origin + '/talks/' + path[1], slug:path[1]};
  } catch { return null; }
}

export function tedShare(address){
  try{
    const u=new URL(address);
    if(u.username || u.password || !['https://www.ted.com','https://embed.ted.com'].includes(u.origin))return null;
    const m=/^\/talks\/([a-z0-9][a-z0-9_-]{0,240})(?:\/(transcript))?\/?$/.exec(u.pathname);
    return m && !(m[2] && u.hostname==='embed.ted.com')?'https://www.ted.com/talks/'+m[1]:null;
  }catch{return null;}
}

function officialResource(address, origin, path) {
  if (typeof address !== 'string' || address.length > 16384) return null;
  try {
    const url = new URL(address);
    return url.origin === origin && !url.username && !url.password && !url.hash && path.test(url.pathname) ? url.href : null;
  } catch { return null; }
}

// Read only the main talk's data. Related talks, translated streams and advertising
// resources are separate from the original-language MP4 in this publisher's player.
export function readTedPage(root=document,pageUrl=location.href) {
  const next = root.querySelector('script#__NEXT_DATA__[type="application/json"]')?.textContent;
  if (!next || next.length > 6 * 1024 * 1024) return null;
  try {
    const props = JSON.parse(next).props?.pageProps;
    const v = props?.videoData, p = v?.videoPlayerData;
    if (props?.preview || !p || v.__typename !== 'Video' || p.__typename !== 'VideoPlayerData') return null;
    const schemas = [];
    for (const tag of root.querySelectorAll('script[type="application/ld+json"]')) {
      if (!tag.textContent || tag.textContent.length > 4 * 1024 * 1024) continue;
      let j;
      try { j = JSON.parse(tag.textContent); } catch { continue; }
      if (j?.['@type'] === 'VideoObject') schemas.push({id:j['@id'], stream:j.contentUrl});
    }
    const link=root.querySelector('link[rel="canonical"]');
    return {pageUrl, canonical:link?.getAttribute?.('href') ?? link?.href,
      outerCanonical:v.canonicalUrl, playerCanonical:p.canonical, slug:v.slug, playerSlug:p.slug, title:p.name || v.title,
      duration:p.duration, stream:p.resources?.hls?.stream, project:v.hlsUrl, schemas,
      files:Array.isArray(p.resources?.h264) ? p.resources.h264.slice(0,32).map(f=>({file:f?.file,bitrate:f?.bitrate})) : []};
  } catch { return null; }
}

export function tedFile(pageUrl, metadata) {
  const page = talkPage(pageUrl);
  if (!page || !metadata || talkPage(metadata.pageUrl)?.canonical !== page.canonical ||
      [metadata.canonical, metadata.outerCanonical, metadata.playerCanonical].some(url => url !== page.canonical) ||
      metadata.slug !== page.slug || metadata.playerSlug !== page.slug || !(metadata.duration > 0) ||
      !Number.isFinite(metadata.duration) || !Array.isArray(metadata.files) || !Array.isArray(metadata.schemas)) return null;
  const stream = officialResource(metadata.stream, 'https://hls.ted.com', /^\/project_masters\/\d+\/manifest\.m3u8$/);
  const declarations = metadata.schemas.filter(s => s?.id === page.canonical + '#video');
  if (!stream || declarations.length !== 1 || declarations[0].stream !== stream ||
      (metadata.project && metadata.project !== stream)) return null;
  const files = metadata.files.flatMap(f => {
    const url = officialResource(f?.file, 'https://py.tedcdn.com', /^\/consus\/projects\/[\w/.-]+\.mp4$/i);
    return url && Number.isFinite(f.bitrate) && f.bitrate > 0 ? [{url,rate:f.bitrate}] : [];
  });
  files.sort((a,b) => b.rate-a.rate);
  if (!files.length) return null;
  return {kind:'ted', url:files[0].url, title:String(metadata.title || 'TED 演讲').trim().slice(0,160),
    detail:'TED · 原声 MP4', ext:'mp4', tedTalk:page.canonical, tedManifest:stream, tedDuration:metadata.duration};
}

export async function getTedMedia(tabId, pageUrl) {
  const page = talkPage(pageUrl);
  if (!page || !Number.isInteger(tabId)) return null;
  try {
    const frame = await chrome.webNavigation.getFrame({tabId,frameId:0});
    if (!frame?.documentId || talkPage(frame.url)?.canonical !== page.canonical) return null;
    const [row] = await chrome.scripting.executeScript({target:{tabId,documentIds:[frame.documentId]},world:'ISOLATED',func:readTedPage});
    if (row?.frameId !== 0 || row.documentId !== frame.documentId) return null;
    const item = tedFile(pageUrl,row.result);
    return item && {...item,frameId:0,documentId:frame.documentId};
  } catch { return null; }
}
