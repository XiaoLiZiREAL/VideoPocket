export function mp4Link(value) {
  if (typeof value !== 'string' || value.length > 16384) return null;
  try {
    const url=new URL(value.trim());
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password ||
        !/\.(?:mp4|m4v)$/i.test(url.pathname)) return null;
    url.hash='';
    let title=url.pathname.split('/').pop();
    try { title=decodeURIComponent(title); } catch { /* Use the URL spelling. */ }
    return {url:url.href,title:title.replace(/\.(?:mp4|m4v)$/i,'') || '网页视频'};
  } catch { return null; }
}
