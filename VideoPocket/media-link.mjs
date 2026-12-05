const formats = new Map([['mp4','mp4'],['m4v','mp4'],['mov','mov'],['webm','webm'],['m3u8','hls'],['mpd','dash']]);
export const isFileKind = kind => ['mp4','mov','webm','ogv'].includes(kind);

const declaredTypes=new Map([['video/mp4','mp4'],['video/quicktime','mov'],['video/webm','webm'],['application/vnd.apple.mpegurl','hls'],
  ['application/x-mpegurl','hls'],['application/dash+xml','dash']]);

export function mediaLink(value,declaredType) {
  if (typeof value !== 'string' || value.length > 16384) return null;
  try {
    const url = new URL(value.trim());
    if (!['https:','http:'].includes(url.protocol) || url.username || url.password) return null;
    const name = url.pathname.split('/').pop();
    const suffix = /\.([a-z0-9]+)$/i.exec(name);
    const extensionKind = suffix && formats.get(suffix[1].toLowerCase());
    const mime=typeof declaredType==='string' ? declaredType.split(';',1)[0].trim().toLowerCase() : '';
    const typedKind=declaredTypes.get(mime);
    if(mime && mime!=='application/octet-stream' && (!typedKind || (extensionKind && typedKind!==extensionKind)))return null;
    const kind=extensionKind || typedKind;
    if (!kind) return null;
    let title = extensionKind ? name.slice(0,suffix.index) : name;
    try { title = decodeURIComponent(title); } catch { /* Keep the URL spelling. */ }
    url.hash = '';
    return {url:url.href,title:title || '网页视频',kind};
  } catch { return null; }
}
