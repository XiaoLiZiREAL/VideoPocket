const officialFrames = new Set([
  'https://x.com', 'https://www.x.com', 'https://mobile.x.com', 'https://platform.x.com',
  'https://twitter.com', 'https://www.twitter.com', 'https://mobile.twitter.com', 'https://platform.twitter.com'
]);

export function isXPlayerFrame(url) {
  try { return officialFrames.has(new URL(url).origin); } catch { return false; }
}

// Only the top-level X player that initiated this particular download
// can be offered recording. Nothing in this response starts capture.
export function xMissingFileResponse(sender,msg,protectedMedia){
  const error=protectedMedia?'这个播放器已启用内容保护。':'没能确认你点的这条视频。请让这段视频播放一下，再点下载。';
  const embedded=/^https:\/\/platform\.(?:x|twitter)\.com\/embed\/Tweet\.html\?/.test(sender.url);
  const fallback={ok:false,error,...(protectedMedia?{protectedPlayer:true}:{noMatchingXFile:true}),...(!protectedMedia && embedded && {widgetLookup:true})};
  if(protectedMedia || sender.frameId!==0 || !sender.documentId || msg.type!=='PAGE_SAVE_CURRENT' ||
      !/^[0-9a-f]{32}$/.test(msg.attemptId || '') || !isXPlayerFrame(sender.url))return fallback;
  const origin=new URL(sender.url).origin;
  if(origin.startsWith('https://platform.') || !msg.playerSrc?.startsWith('blob:'+origin+'/'))return fallback;
  return {...fallback,offerPlayerRecording:true};
}

function resourceAsset(address) {
  try {
    const url = new URL(address);
    if (url.origin !== 'https://video.twimg.com' || url.username || url.password) return '';
    const match = /^\/(amplify_video|ext_tw_video)\/(\d{1,22})\//.exec(url.pathname);
    return match ? match[1] + '/' + match[2] : '';
  } catch { return ''; }
}

// X's animated GIFs are complete MP4s keyed by the same token as the poster.
// They have no resolution directory and must not participate in quality ranking.
export function xGifAsset(address) {
  const url=officialUrl(address,'video.twimg.com');
  if(!url || url.hash || (url.search && !/^\?tag=\d{1,10}$/.test(url.search)))return '';
  const key=/^\/tweet_video\/([\w-]{1,128})\.mp4$/.exec(url.pathname)?.[1];
  return key?'tweet_video/'+key:'';
}

// Progressive files use a resolution directory. Init fragments and HLS tracks
// may also end in .mp4 but do not describe a complete rendition.
export function xProgressiveFile(address) {
  const url = officialUrl(address, 'video.twimg.com');
  if (!url || url.hash || [...url.searchParams.keys()].some(key => key !== 'tag')) return null;
  const size = /^\/(?:amplify_video|ext_tw_video)\/\d{1,22}\/(?:pu\/)?vid\/(?:avc1\/)?([1-9]\d{0,4})x([1-9]\d{0,4})\/[\w-]+\.mp4$/.exec(url.pathname);
  if (!size || /(?:^|[/_.-])(?:seg(?:ment)?|chunks?|fragment|init(?:ialization)?|part)(?:[._/-]|\d|$)/i.test(url.pathname)) return null;
  return {url:url.href,width:Number(size[1]),height:Number(size[2]),pixels:Number(size[1])*Number(size[2])};
}

export function xPlaybackFile(address,poster){
  const file=xProgressiveFile(address),asset=widgetPoster(poster)?.asset;
  return file && asset && resourceAsset(file.url)===asset?file:null;
}

// Animated GIF attachments play as a complete MP4 with no size in its URL.
// Keep this match exclusive to the remembered playback of the clicked cover.
export function xPlayedCoverFile(address,poster){
  const gif=xGifAsset(address);
  if(gif && gif===widgetPoster(poster)?.asset)return {url:address,animated:true};
  return xPlaybackFile(address,poster);
}

// A preloaded declaration identifies the attachment only. The worker must get
// the actual download URL independently from the clicked public post.
export function xDeclaredSource(address,poster){
  if(typeof address!=='string' || address.length>2048)return false;
  const source=officialUrl(address,'video.twimg.com');
  if(!source || source.hash || (source.search && !/^\?tag=\d{1,10}$/.test(source.search)))return false;
  if(xPlayedCoverFile(address,poster))return true;
  return /^\/(?:amplify_video|ext_tw_video)\/\d{1,22}\/(?:pu\/)?pl\/[\w-]+\.m3u8$/.test(source.pathname) &&
    resourceAsset(address)===widgetPoster(poster)?.asset;
}

export function xPlayedCoverHls(proof,poster){
  const asset=widgetPoster(poster)?.asset;
  if(!asset || proof?.kind!=='played-hls' || !Number.isFinite(proof.duration) || proof.duration<=0 ||
      !Array.isArray(proof.urls) || !proof.urls.length || proof.urls.length>64)return null;
  const masters=new Set(),evidence=[];
  let child=false,fragment=false;
  for(const raw of proof.urls){
    const u=typeof raw==='string' && raw.length<=2048 && officialUrl(raw,'video.twimg.com');
    if(!u || u.hash || resourceAsset(raw)!==asset)return null;
    const path=u.pathname.slice(asset.length+2).replace(/^pu\//,'');
    if(/^pl\/[\w-]+\.m3u8$/.test(path))masters.add(u.href);
    else if(/^pl\/(?:[\w-]+\/)+[\w-]+\.m3u8$/.test(path))child=true;
    else if(/^vid\/(?:[\w-]+\/)+[\w-]+\.m4s$/.test(path))fragment=true;
    else if(!/^aud\/(?:[\w-]+\/)+[\w-]+\.m4s$/.test(path))return null;
    evidence.push({url:u.href});
  }
  return masters.size===1 && child && fragment?{url:[...masters][0],duration:proof.duration,evidence,asset}:null;
}

// Only a completed VOD match from the clicked X player can wait off-page.
export function xQueuedAsset(frame,item) {
  if (!isXPlayerFrame(frame) || item.kind!=='hls' || !item.soleFrameManifest || item.live || item.liveTimeline ||
      item.pageTransport || !item.documentId || !(item.mediaDuration>0) || !Number.isFinite(item.mediaDuration)) return '';
  const key=widgetPoster(item.boundPoster)?.asset;
  return key && resourceAsset(item.url)===key ? key : '';
}

export function canQueueXAssets(activeAsset,activeScope,asset,scope){
  return !!(activeAsset && asset && (scope==='normal' || scope==='private') && activeScope===scope);
}

export function xPlayingFeedPost(sender,msg,selected){
  if(sender.frameId!==0 || !sender.documentId || selected.documentId!==sender.documentId || selected.frameId!==0 ||
    !/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com(?:\/|$)/.test(sender.url || '') ||
    typeof msg.xPost!=='string' || !/^\d{1,22}$/.test(msg.xPost) ||
    (msg.ordinal!=null && (!Number.isInteger(msg.ordinal) || msg.ordinal<1 || msg.ordinal>4)) ||
    !msg.poster || msg.poster!==selected.boundPoster || typeof msg.playerSrc!=='string' ||
    !msg.playerSrc.startsWith('blob:'+new URL(sender.url).origin+'/') || msg.playerSrc!==selected.playerSrc)return '';
  return xQueuedAsset(sender.url,selected)?msg.xPost:'';
}
// A longer VOD can take substantially longer to assemble than to download
// as one file. Give its independent public player time to finish loading.
export function xFeedLookupTimeouts(duration){
  return Number.isFinite(duration) && duration>=60 ? {player:16000,total:19500} : {player:8000,total:9000};
}
export function xPlayingWidgetFile(items,selected,postId,ordinal){
  const poster=widgetPoster(selected.boundPoster);
  if(!poster?.asset || !Array.isArray(items))return null;
  const matches=items.filter(i=>!i.quoteId && !i.promoRole && (!postId || i.postId===postId &&
    (ordinal==null || (i.videoOrder && i.index===ordinal-1))) && i.hlsUrl===selected.url &&
    widgetPoster(i.poster)?.key===poster.key && xPlaybackFile(i.url,selected.boundPoster));
  return matches.length===1?matches[0]:null;
}

// The content script checks the original click, document, player, post,
// poster and ordinal before it reports that scrolling removed the article.
export function confirmPlayingXFile(reply,file,selected,feedPost,ordinal){
  if(reply?.ok===true)return true;
  return reply?.ok===false && reply.scrolledPlayer===true && /^\d{1,22}$/.test(feedPost || '') &&
    !!file && xPlayingWidgetFile([file],selected,feedPost,ordinal)===file;
}

// checkedMedia already matched this VOD to the player before the article
// left the document. Require the original scroll receipt and the same master,
// child playlist and video fragment before keeping that match off screen.
export function confirmScrolledXStream(reply,sender,msg,selected){
  if(reply?.ok!==false || reply.scrolledPlayer!==true || !xPlayingFeedPost(sender,msg,selected) ||
      selected.inferred!==true || selected.ambiguous || selected.protected || selected.unavailable ||
      !Array.isArray(selected.manifestEvidence))return false;
  const urls=[...new Set(selected.manifestEvidence.map(e=>e?.url).filter(u=>typeof u==='string' && /\.(?:m3u8|m4s)(?:\?|$)/.test(u)))];
  const stream=xPlayedCoverHls({kind:'played-hls',duration:selected.mediaDuration,urls},msg.poster);
  if(!stream || stream.url!==selected.url)return false;
  if(reply.played==null)return true;
  const fromClick=xPlayedCoverHls(reply.played,msg.poster);
  return !!fromClick && fromClick.url===stream.url && Math.abs(fromClick.duration-stream.duration)<=.25;
}

// The player may already have a larger progressive file than the widget lists.
export function withXPlaybackFile(item,file){
  if(!file)return item;
  // The selected role points to a catalogue. Resolve it before choosing
  // quality; its own URL is never a progressive video rendition.
  if(item?.kind==='vmap')return xPlaybackFile(file.url,item.poster)?item:null;
  if(!item || resourceAsset(file.url)!==resourceAsset(item.url))return null;
  return item.width*item.height>file.pixels?item:{...item,kind:'mp4',url:file.url,width:file.width,height:file.height};
}

export function xObservedFile(bound, entries, cutoff) {
  if (!bound || bound.video.liveTimeline || !(bound.video.duration>0) || !(bound.video.height>0)) return null;
  const observed = entries.filter(e => e.xFile && e.timeStamp >= cutoff && bound.accepts(e.url));
  if(bound.gifAsset){
    const urls=new Set(observed.filter(e=>xGifAsset(e.url)===bound.gifAsset).map(e=>e.url));
    return urls.size===1?[...urls][0]:null;
  }
  const files = observed.map(e => xProgressiveFile(e.url)).filter(Boolean).sort((a,b) => b.pixels-a.pixels);
  if (!files.length || files.some(f => f.pixels===files[0].pixels && f.url!==files[0].url)) return null;
  return files[0].url;
}

// A tweet ID may differ from its media ID. The player's own poster identifies
// the asset, including on feeds and on posts containing more than one video.
export function bindXPlayer(frame, current, clicked) {
  if (!clicked?.playerSrc?.startsWith('blob:') || clicked.documentId !== frame.documentId ||
      clicked.frameId !== frame.frameId || !frame.documentId || current.videos.some(v => v.protected)) return null;
  if (!isXPlayerFrame(frame.url)) return null;
  const matching = current.videos.filter(v => v.url === clicked.playerSrc);
  if (matching.length !== 1 || !matching[0].mseLike) return null;
  const video = matching[0];
  try {
    const poster = new URL(video.poster);
    if (poster.origin !== 'https://pbs.twimg.com' || poster.username || poster.password) return null;
    const match = /^\/(amplify_video|ext_tw_video)_thumb\/(\d{1,22})\//.exec(poster.pathname);
    if (!match) {
      const gifAsset=widgetPoster(poster.href)?.asset;
      if(!gifAsset?.startsWith('tweet_video/'))return null;
      return {video,gifAsset,accepts:url=>xGifAsset(url)===gifAsset};
    }
    const asset = match[1] + '/' + match[2];
    return {video, accepts: url => resourceAsset(url) === asset};
  } catch { return null; }
}

const numericId = /^\d{1,22}$/;

function officialUrl(value, host) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    return url.origin === `https://${host}` && !url.username && !url.password ? url : null;
  } catch { return null; }
}

export function matchesPost(payload, postId) {
  if (!payload || typeof postId !== 'string' || !numericId.test(postId)) return false;
  const {id, id_str} = payload;
  if (id_str !== undefined && id_str !== postId) return false;
  if (typeof id === 'string') return id === postId;
  // The numeric copy of a Snowflake in JSON may already have been rounded.
  if (typeof id === 'number') return id_str === postId ? id === Number(postId) : Number.isSafeInteger(id) && String(id) === postId;
  return id === undefined && id_str === postId;
}

export function widgetPoster(address) {
  const url = officialUrl(address, 'pbs.twimg.com');
  if (!url) return null;
  const path = url.pathname.replace(/\.(?:jpe?g|png|webp)(?::(?:thumb|small|medium|large|orig))?$/i, '');
  const numbered = /^\/(amplify_video|ext_tw_video)_thumb\/(\d{1,22})\/(?:pu\/)?img\/[\w-]+$/.exec(path);
  const gif = /^\/tweet_video_thumb\/([\w-]+)$/.exec(path);
  if (!numbered && !gif && !/^\/media\/[\w-]+$/.test(path)) return null;
  return {url: url.href, key: path, asset: numbered ? `${numbered[1]}/${numbered[2]}` : gif ? `tweet_video/${gif[1]}` : ''};
}

export function xChoiceThumbnail(address){
  const poster=widgetPoster(address);
  if(!poster)return null;
  const u=new URL(poster.url);
  if(u.hash || [...u.searchParams.keys()].some(k=>!['format','name'].includes(k)))return null;
  u.pathname=u.pathname.replace(/:(?:thumb|small|medium|large|orig)$/i,'');
  u.searchParams.set('name','small');return u.href;
}

function mediaKeyId(key){
  return typeof key==='string' ? /^\d+_(\d{1,22})$/.exec(key)?.[1] || '' : '';
}
function widgetSelection(media, poster, byId=false) {
  if (!['video', 'animated_gif'].includes(media?.type) || (!poster && !byId) || !Array.isArray(media.video_info?.variants)) return null;
  const assets = new Set(poster?.asset ? [poster.asset] : []);
  const choices = [],playlists=new Set();
  for (const variant of media.video_info.variants) {
    const source = officialUrl(variant?.url, 'video.twimg.com');
    if (!source) continue;
    const path = source.pathname;
    const numbered = /^\/(amplify_video|ext_tw_video)\/(\d{1,22})\//.exec(path);
    const gif = /^\/tweet_video\/([\w-]+)\.mp4$/.exec(path);
    if (!numbered && !gif) continue;
    assets.add(numbered ? `${numbered[1]}/${numbered[2]}` : `tweet_video/${gif[1]}`);
    if(numbered && !source.hash && ['application/x-mpegurl','application/vnd.apple.mpegurl'].includes(variant.content_type?.toLowerCase?.()) &&
        /^\/(?:amplify_video|ext_tw_video)\/\d{1,22}\/(?:pu\/)?pl\/[\w-]+\.m3u8$/.test(path))playlists.add(source.href);
    const size = /^\/(?:amplify_video|ext_tw_video)\/\d+\/(?:pu\/)?vid\/(?:[\w-]+\/)?(\d{1,5})x(\d{1,5})\/[\w.-]+\.mp4$/.exec(path);
    if (variant.content_type !== 'video/mp4' || (!size && !gif)) continue;
    if (byId && !xProgressiveFile(source.href)) continue;
    const bitrate = Number.isSafeInteger(variant.bitrate) && variant.bitrate > 0 ? variant.bitrate : 0;
    choices.push({url: source.href, bitrate, width: size ? Number(size[1]) : 0, height: size ? Number(size[2]) : 0});
  }
  const hlsUrl=playlists.size===1?[...playlists][0]:null;
  if (assets.size !== 1 || !choices.length && !hlsUrl) return null;
  const [family, sourceId] = [...assets][0].split('/');
  const declared = [media.id_str, media.media_key === undefined ? undefined : mediaKeyId(media.media_key)].filter(id => id !== undefined);
  if(byId){
    // Some public posts omit id_str and media_key. Distinct full MP4 renditions
    // in this numbered attachment must independently point to the same asset.
    const sizes=new Set(choices.map(c=>xProgressiveFile(c.url)).filter(Boolean).map(f=>f.width+'x'+f.height));
    if(family==='tweet_video' || (!declared.length && sizes.size<2))return null;
  }
  if (declared.some(id => typeof id !== 'string' || !numericId.test(id)) || new Set(declared).size > 1 ||
      (family !== 'tweet_video' && declared.some(id => id !== sourceId))) return null;
  choices.sort((a, b) => b.width * b.height - a.width * a.height || b.bitrate - a.bitrate);
  return {mediaId: declared[0] || sourceId,...(hlsUrl && {hlsUrl}),...(choices[0] || {kind:'hls',url:hlsUrl,width:0,height:0,bitrate:0})};
}

// The official embed can render only covers for a multi-video post. Each
// mediaDetails entry owns its cover and variants. A quoted post or a neighbor
// with the same dimensions cannot provide a missing variant for this entry.
function mediaItems(payload, postId, byPosition) {
  if (!payload || !matchesPost(payload, postId) || !Array.isArray(payload.mediaDetails)) return [];
  const posters = payload.mediaDetails.map(media => widgetPoster(media?.media_url_https));
  // /video/N counts every attachment. Display numbering counts every video,
  // even if another video's file cannot be downloaded.
  const mixed=payload.mediaDetails.some(m=>m?.type==='photo');
  const videoSlots=payload.mediaDetails.map((m,i)=>['video','animated_gif'].includes(m?.type)?i:-1).filter(i=>i>=0);
  const items = payload.mediaDetails.flatMap((media, index) => {
    const poster = posters[index];
    const needsId=!poster || posters.some((other,i)=>i!==index && other?.key===poster.key);
    if(needsId && (!byPosition || !media?.expanded_url || (media.media_url_https && !poster)))return [];
    const selected=widgetSelection(media,poster,needsId);
    if(!selected)return [];
    if(needsId && payload.mediaDetails.some((other,i)=>i!==index && (
      other?.id_str===selected.mediaId || mediaKeyId(other?.media_key)===selected.mediaId ||
      (Array.isArray(other?.video_info?.variants) && other.video_info.variants.some(v=>resourceAsset(v?.url).split('/')[1]===selected.mediaId))
    )))return [];
    const duration=media.video_info?.duration_millis;
    const asset=resourceAsset(selected.hlsUrl);
    const queueAsset=asset && Number.isSafeInteger(duration) && duration>0 && asset.split('/')[1]===selected.mediaId ? asset : '';
    const mixedClipName=mixed && videoSlots.includes(index) && (videoSlots.length===1?'视频':'第 '+(videoSlots.indexOf(index)+1)+' 段');
    return [{postId,index,poster:needsId?'':poster.url,...selected,...(mixedClipName && {mixedClipName}),...(queueAsset && {queueAsset})}];
  });
  return items.filter(item => !items.some(other => other.index !== item.index &&
    (other.mediaId === item.mediaId || other.url === item.url)));
}

export function xWidgetItems(payload,postId){return mediaItems(payload,postId,false);}
export function xPostItems(payload,postId,ordered){return mediaItems(payload,postId,ordered);}
