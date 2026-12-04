const formats = new Map([['mp4','mp4'],['m4v','mp4'],['webm','webm'],['m3u8','hls'],['mpd','dash']]);

export function mediaLink(value) {
  if (typeof value !== 'string' || value.length > 16384) return null;
  try {
    const url = new URL(value.trim());
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password) return null;
    const name = url.pathname.split('/').pop();
    const suffix = /\.([a-z0-9]+)$/i.exec(name);
    const kind = suffix && formats.get(suffix[1].toLowerCase());
    if (!kind) return null;
    let title = name.slice(0,suffix.index);
    try { title = decodeURIComponent(title); } catch { /* Keep the URL spelling. */ }
    url.hash = '';
    return {url:url.href,title:title || '网页视频',kind};
  } catch { return null; }
}
