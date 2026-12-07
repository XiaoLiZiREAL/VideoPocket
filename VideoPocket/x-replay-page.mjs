// Can execute in an isolated world using chrome.scripting.executeScript.
// Return only the fields required to bind a public, finished replay.
export function readReplayPage(){
  const one=(selector,key)=>{
    const rows=document.head.querySelectorAll(selector);
    return rows.length===1?rows[0].getAttribute(key):null;
  };
  const meta=(attr,key)=>one('meta['+attr+'="'+key+'"]','content');
  return {page:location.href,canonical:one('link[rel="canonical"]','href'),share:meta('property','og:url'),
    id:meta('name','twitter:text:broadcast_id'),state:meta('name','twitter:string:broadcast_state'),
    start:meta('name','twitter:string:broadcast_start_time'),end:meta('name','twitter:string:broadcast_end_time'),
    poster:meta('property','og:image'),thumbnail:meta('name','twitter:image:broadcast_thumbnail:src'),
    type:meta('property','og:video:type'),stream:meta('property','og:video:url'),secure:meta('property','og:video:secure_url')};
}

// Only X's known image representations can vary. Unknown parameters retain
// the exact-URL behavior used by older releases.
export function sameReplayPoster(left,right){
  const official=/^https:\/\/pbs\.twimg\.com\/media\/([\w-]+)(?:\.(?:jpe?g|png|webp))?(?:\?[^#]*)?$/;
  if(typeof left!=='string' || typeof right!=='string')return false;
  const a=official.exec(left),b=official.exec(right);
  if(!a || !b || a[1]!==b[1])return false;
  if(left===right)return true;
  if(left.length>2048 || right.length>2048)return false;
  const rendition=url=>{
    const query=new URL(url).searchParams,seen=new Set();
    for(const [key,value] of query){
      if(seen.has(key) || !(key==='format' && /^(?:jpe?g|png|webp)$/.test(value) ||
         key==='name' && /^(?:thumb|small|medium|large|orig|[1-9]\d{0,3}x[1-9]\d{0,3})$/.test(value)))return false;
      seen.add(key);
    }
    return true;
  };
  return rendition(left) && rendition(right);
}

export function publicReplaySource(address,tags){
  let page,source;try{page=new URL(address);source=new URL(tags?.stream);}catch{return null;}
  const id=/^\/i\/broadcasts\/([a-zA-Z0-9]{13})\/?$/.exec(page.pathname)?.[1];
  if(!id || page.origin!=='https://x.com' || page.username || page.password || tags.page!==page.href ||
     tags.id!==id || tags.state!=='ENDED' || tags.canonical!=='https://x.com/i/broadcasts/'+id || tags.share!==tags.canonical ||
     tags.secure!==source.href || tags.stream!==source.href || !/^application\/(x-mpegurl|vnd\.apple\.mpegurl)$/i.test(tags.type) ||
     source.protocol!=='https:' || source.username || source.password || source.port || source.hash || !/^[a-z0-9-]+\.video\.pscp\.tv$/.test(source.hostname) ||
     !/^\/Transcoding\/v1\/hls\/[A-Za-z0-9_/-]+\/master_dynamic_\d+\.m3u8$/.test(source.pathname) ||
     !/^\d{13}$/.test(tags.start) || !/^\d{13}$/.test(tags.end) || Number(tags.end)<=Number(tags.start))return null;
  const poster=sameReplayPoster(tags.poster,tags.thumbnail)?tags.poster:'';
  return {id,url:source.href,poster,duration:(Number(tags.end)-Number(tags.start))/1000};
}
