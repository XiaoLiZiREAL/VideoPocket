function rendition(raw,kind){
  if(typeof raw!=='string' || raw.length>16384 || !raw.startsWith('https://player.vimeo.com/') || /[\s\\]/.test(raw))return null;
  try{
    const u=new URL(raw);
    if(u.origin!=='https://player.vimeo.com' || u.username || u.password || u.hash)return null;
    const m=/^\/progressive_redirect\/(playback|download)\/(\d{1,22})\/rendition\/(\d{2,4})p\/[^/]+\.mp4$/i.exec(u.pathname);
    return m && m[1]===kind && Number(m[3])>0?{id:m[2],height:Number(m[3]),url:u.href}:null;
  }catch{return null;}
}
export const vimeoPlayback=url=>rendition(url,'playback');
export function publisherVimeoFile(source,links){
  const p=vimeoPlayback(source);
  if(!p || !Array.isArray(links) || links.length>64)return null;
  const choices=[...new Set(links)].map(s=>rendition(s,'download')).filter(f=>f?.id===p.id && f.height>=p.height).sort((a,b)=>b.height-a.height);
  return choices[0] && choices[0].height!==choices[1]?.height?choices[0]:null;
}
