import {readBytes} from './media-fetch.mjs';

const sites=new Set(['https://www.reddit.com','https://reddit.com','https://old.reddit.com','https://new.reddit.com','https://m.reddit.com']);
function address(value) {
  if(typeof value!=='string' || value.length>16384)return null;
  try{
    const text=value.trim();
    const url=new URL(/^(?:(?:v\.)?redd\.it|(?:www\.|old\.|new\.|m\.)?reddit\.com)\//i.test(text)?'https://'+text:text);
    return url.username || url.password ? null : url;
  }catch{return null;}
}
export function redditLink(value) {
  const url=address(value);
  if(!url)return null;
  const track=url.origin==='https://v.redd.it' && /^\/([a-z0-9]{5,32})\/(DASH_\d{2,4}\.mp4)$/.exec(url.pathname);
  if(track && [...url.searchParams].every(([k,v])=>k==='source' && v==='fallback' || /^utm_\w+$/.test(k))){
    return {asset:track[1],track:track[2]};
  }
  const asset=url.origin==='https://v.redd.it' ? /^\/([a-z0-9]{5,32})\/?$/.exec(url.pathname)?.[1] :
    sites.has(url.origin) ? /^\/video\/([a-z0-9]{5,32})\/?$/.exec(url.pathname)?.[1] ||
      /^\/link\/[a-z0-9]{2,12}\/video\/([a-z0-9]{5,32})\/player\/?$/.exec(url.pathname)?.[1] : null;
  if(asset && [...url.searchParams.keys()].every(k=>/^(?:utm_\w+|s|share_id|source|context|ref|ref_source|app|embed|autoplay|muted|playsinline)$/.test(k)))return {asset};
  const id=url.origin==='https://redd.it' ? /^\/([a-z0-9]{2,12})\/?$/.exec(url.pathname)?.[1] :
    sites.has(url.origin) ? /^\/(?:r\/[\w]{2,32}\/|user\/[\w-]{1,32}\/)?comments\/([a-z0-9]{2,12})(?:\/[^/]+)?\/?$/.exec(url.pathname)?.[1] : null;
  return id ? {id} : null;
}
function nativeSource(asset,raw,title) {
  if(!asset)return null;
  const url=address(raw || 'https://v.redd.it/'+asset+'/DASHPlaylist.mpd');
  if(!url || url.origin!=='https://v.redd.it' || url.pathname!=='/'+asset+'/DASHPlaylist.mpd')return null;
  url.hash='';
  return {kind:'dash',url:url.href,title:typeof title==='string' && title.trim()?title.trim().slice(0,180):'Reddit '+asset};
}

export function redditMetadata(payload,id) {
  const listing=Array.isArray(payload) && payload[0];
  const children=listing?.kind==='Listing' && listing.data?.children;
  if(!Array.isArray(children) || children.length!==1 || children[0]?.kind!=='t3')return null;
  const post=children[0].data;
  if(post?.id!==id || post.name!=='t3_'+id || post.is_video!==true || post.removed_by_category || post.crosspost_parent)return null;
  const primary=redditLink(post.url_overridden_by_dest || post.url);
  const declared=(post.secure_media || post.media)?.reddit_video?.dash_url;
  if(!primary?.asset || !declared)return null;
  return nativeSource(primary.asset,declared,post.title);
}

// Executed on the user-selected post document. Related posts elsewhere in the
// same infinite-scrolling page must never supply the selected card's asset.
function pagePost(id) {
  const cards=[...document.querySelectorAll('shreddit-post')].filter(p=>p.id==='t3_'+id);
  if(cards.length!==1)return null;
  const post=cards[0];
  if(post.getAttribute('post-type')!=='video' || post.matches('[removed],[is-removed],[removed-by-category],[crosspost-root-id]') || post.querySelector('shreddit-post,shreddit-crosspost'))return null;
  const player=[...post.querySelectorAll('shreddit-player,shreddit-player-2')].filter(n=>n.closest('shreddit-post')===post);
  if(player.length!==1 || !post.checkVisibility() || !player[0].checkVisibility())return null;
  return {link:post.getAttribute('content-href'),permalink:post.getAttribute('permalink'),title:post.getAttribute('post-title'),
    playerSource:player[0].getAttribute('src'),manifest:player[0].getAttribute('dash-url')};
}

export async function redditPageSource(id,tabId) {
  if(Number.isInteger(tabId)){
    const frame=await chrome.webNavigation.getFrame({tabId,frameId:0}).catch(()=>null);
    if(frame?.documentId && redditLink(frame.url)?.id===id) {
      const [entry]=await chrome.scripting.executeScript({target:{tabId,documentIds:[frame.documentId]},func:pagePost,args:[id]}).catch(()=>[]);
      const card=entry?.result;
      let same=false;
      if(card && typeof card.permalink==='string'){
        try{same=redditLink(new URL(card.permalink,frame.url).href)?.id===id;}catch{ /* Invalid declaration. */ }
      }
      if(same && entry.documentId===frame.documentId && entry.frameId===0){
        const asset=redditLink(card.link)?.asset;
        const playerUrl=address(card.playerSource);
        const playerAsset=playerUrl?.origin==='https://v.redd.it'?playerUrl.pathname.split('/')[1]:redditLink(card.playerSource)?.asset;
        if(playerAsset && playerAsset!==asset)return null;
        const found=nativeSource(asset,card.manifest,card.title);
        if(found)return {...found,documentId:frame.documentId};
      }
    }
  }
  return null;
}

export async function redditSource(link,tabId) {
  if(link.track){
    const root='https://v.redd.it/'+link.asset+'/';
    return {...nativeSource(link.asset),redditTrack:root+link.track,title:'Reddit '+link.asset+' - '+link.track.slice(0,-4)};
  }
  if(link.asset)return nativeSource(link.asset);
  const onPage=await redditPageSource(link.id,tabId);
  if(onPage)return onPage;
  try{
    const url='https://www.reddit.com/comments/'+link.id+'.json?raw_json=1&limit=1';
    const data=await readBytes(url,{signal:AbortSignal.timeout(12000),credentialOrigin:null,exactPublicUrl:true,limit:2*1024*1024});
    const found=redditMetadata(JSON.parse(new TextDecoder().decode(data.bytes)),link.id);
    if(found)return found;
  }catch{ /* The public post endpoint may be unavailable on this network. */ }
  throw Error('暂时读不到这条 Reddit 帖子的视频。可以粘贴 v.redd.it 视频链接，或在原帖里播放后点「保存视频」。');
}
