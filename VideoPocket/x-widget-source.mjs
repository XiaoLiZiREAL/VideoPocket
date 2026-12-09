import {matchesPost,xWidgetItems,xPostItems,widgetPoster,xChoiceThumbnail,xDeclaredSource} from './x-player.mjs';
import {xChatPostUrl,officialTextPost} from './x-chat-link.mjs';
import {selectSearchMedia} from './x-search-item.mjs';

const embedOrigins = new Set(['https://platform.twitter.com', 'https://platform.x.com']);
const maxMetadataBytes = 512 * 1024;

function endpoint(value) {
  if (typeof value !== 'string' || value.length > 16384) return null;
  try {
    const url = new URL(value);
    return !url.username && !url.password ? url : null;
  } catch { return null; }
}

// Keep the exact request made by this widget, including its site-supplied query.
function widgetPost(frameUrl) {
  const frame = endpoint(frameUrl);
  const postId = frame?.searchParams.get('id');
  return frame && embedOrigins.has(frame.origin) && frame.pathname === '/embed/Tweet.html' &&
    frame.searchParams.getAll('id').length === 1 && /^\d{1,22}$/.test(postId || '') ? postId : null;
}

export function parseXPostLink(value) {
  if (typeof value !== 'string') return null;
  const input = value.trim();
  const url = endpoint(/^(?:www\.|mobile\.)?(?:x|twitter)\.com\//i.test(input) ? 'https://' + input : input);
  if(url && embedOrigins.has(url.origin)){
    const pathId=/^\/widgets\/video\/(\d{1,22})\/?$/.exec(url.pathname)?.[1];
    const ids=url.searchParams.getAll('id');
    if(pathId && ids.length && (ids.length!==1 || ids[0]!==pathId))return null;
    const id=widgetPost(url.href) || pathId;
    return id?{postId:id,ordinal:null}:null;
  }
  if (!url || !/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(url.origin)) return null;
  const legacy=/^\/i\/videos\/tweet\/(\d{1,22})\/?$/.exec(url.pathname);
  if(legacy)return {postId:legacy[1],ordinal:null};
  const link = /^\/(?:[\w]{1,15}|i\/web)\/status\/(\d{1,22})(?:\/video\/([1-4]))?\/?$/.exec(url.pathname);
  return link ? {postId:link[1], ordinal:link[2] ? Number(link[2]) : null} : null;
}

export function publicWidgetUrl(postId) {
  if (typeof postId !== 'string' || !/^\d{1,22}$/.test(postId)) throw Error('请输入 X 帖子的完整链接。');
  return 'https://platform.twitter.com/embed/Tweet.html?id=' + postId + '&dnt=true&lang=zh-cn';
}

// Keep photo URLs out of the strict video parser used for attachment order.
export function parseXShareLink(value) {
  const video=parseXPostLink(value);
  if(video || typeof value!=='string')return video;
  const input=value.trim();
  const url=endpoint(/^(?:www\.|mobile\.)?(?:x|twitter)\.com\//i.test(input)?'https://'+input:input);
  if(!url || !/\/photo\/[1-4]\/?$/.test(url.pathname))return null;
  url.pathname=url.pathname.replace(/\/photo\/([1-4])\/?$/,'/video/$1');
  const post=parseXPostLink(url.href);
  return post?.ordinal?{...post,photo:true}:null;
}

export function canonicalXShareLink(raw){
  const post=parseXShareLink(raw);
  return post?'https://x.com/i/status/'+post.postId+(post.ordinal?(post.photo?'/photo/':'/video/')+post.ordinal:''):null;
}
// Only UI input uses chat aliases. Validation of publisher metadata and
// official short-link redirects keeps its own strict X-origin parser.
export function parseXUserLink(raw){return parseXShareLink(xChatPostUrl(raw) || officialTextPost(raw) || raw);}

function widgetRequest(frameUrl, source) {
  const postId = widgetPost(frameUrl), request = endpoint(source);
  if (!postId || request?.origin !== 'https://cdn.syndication.twimg.com' || request.pathname !== '/tweet-result' || request.hash ||
      request.searchParams.getAll('id').length !== 1 || request.searchParams.get('id') !== postId) {
    throw new Error('这张 X 视频卡片已变化，请刷新页面后重试。');
  }
  return {postId, url: request.href};
}

// In mixed posts X numbers every attachment, including photos. The official
// expanded link on a photo may also end in /video/N.
function verifiedPositions(media, postId) {
  if (!media.length || media.length > 4) return [];
  const allVideos = media.every(m => m?.type === 'video' || m?.type === 'animated_gif');
  const positions = [];
  for (const [index,m] of media.entries()) {
    if (!m || !['photo','video','animated_gif'].includes(m.type)) return [];
    // Some mixed galleries omit a neighbor's permalink. Its own position
    // remains unknown, while an explicit canonical link still identifies
    // the selected attachment. A contradictory link invalidates all slots.
    if (m.expanded_url === undefined) { positions.push(allVideos); continue; }
    const url = endpoint(m.expanded_url);
    if (!url) return [];
    if (m.type === 'photo') url.pathname = url.pathname.replace(/\/photo\/([1-4])\/?$/, '/video/$1');
    const link = parseXPostLink(url.href);
    if (link?.postId !== postId || link.ordinal !== index+1) return [];
    positions.push(true);
  }
  return positions;
}

function retryDelay(header,limit=3000){
  if(header===null)return 500;
  const value=header.trim();
  const oldDate=/^(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday), \d{2}-[A-Z][a-z]{2}-\d{2} \d\d:\d\d:\d\d GMT$/.test(value);
  const asctime=/^[A-Z][a-z]{2} [A-Z][a-z]{2} (?: \d|\d\d) \d\d:\d\d:\d\d \d{4}$/.test(value);
  const date=Date.parse(asctime?value+' GMT':value);
  const ms=/^\d+$/.test(value)?Number(value)*1000:Number.isFinite(date) &&
    (oldDate || asctime || new Date(date).toUTCString()===value)?date-Date.now():NaN;
  return Number.isFinite(ms) && ms<=limit?Math.max(500,ms):undefined;
}

// Recheck the clicked document after the delay. Each click can make at most
// one extra request to the exact same official metadata URL.
export async function readOnXClick(read,confirm,waitingCover){
  try{return await read();}catch(error){
    if(error?.coverRetryMs>3000 && error.coverRetryMs<=10000 && waitingCover){
      if(!await waitingCover(true))throw error;
      await new Promise(done=>setTimeout(done,error.coverRetryMs));
      if(!await waitingCover(false))throw error;
      return read();
    }
    if(!Number.isFinite(error?.retryMs))throw error;
    await new Promise(done=>setTimeout(done,error.retryMs));
    if(!(await confirm())?.ok)throw Error('视频卡片已切换，请在想下载的那一段上再点一次。');
    return read();
  }
}

// X stores some promotional videos in website and app cards, outside mediaDetails.
// Use the declared layout. Destination links and unreferenced media are
// unrelated to the clicked cover and must never supply a download URL.
const cardPost=Symbol('X card');
const promoPair=Symbol('X conversation card clips');
function legacyVideoCard(name){
  return name==='appplayer' || (typeof name==='string' && /^\d{1,22}:video_direct_message$/.test(name));
}
function withCardSources(post,item){
  const type=post?.[cardPost];
  if(!item || (type!=='poll' && type!=='legacy-video'))return item;
  // Even when X omits duration, this public card can only save an ended
  // playlist belonging to the media ID validated with its poster below.
  if(type==='legacy-video')item={...item,queueAsset:widgetPoster(item.poster).asset};
  const field=post.card.binding_values.player_stream_url;
  const match=/^https:\/\/video\.twimg\.com\/(ext_tw_video|amplify_video)\/vmap\/(\d{1,22})\.vmap$/.exec(field?.type==='STRING' && field.string_value);
  return match && match[2]===item.mediaId && item.hlsUrl?.startsWith('https://video.twimg.com/'+match[1]+'/'+item.mediaId+'/')?
    {...item,pollMap:field.string_value}:item;
}
function withSinglePlayerMedia(post,type){
  const fields=post.card.binding_values;
  const val=k=>fields?.[k]?.type==='STRING' && fields[k].string_value;
  const rawId=val('player_content_id'),url=val('player_hls_url');
  const id=type==='legacy-video' && typeof rawId==='string'?rawId.replace(/^13_/,''):rawId;
  const m=typeof url==='string' && /^https:\/\/video\.twimg\.com\/(amplify_video|ext_tw_video)\/(\d{1,22})\/(?:pu\/)?pl\/[\w-]+\.m3u8(?:\?tag=\d{1,10})?$/.exec(url);
  const img=fields?.player_image,poster=img?.type==='IMAGE' && widgetPoster(img.image_value?.url);
  if(!m || m[2]!==id || !poster || ((type==='legacy-video' || poster.asset) && poster.asset!==m[1]+'/'+id))return post;
  const seconds=val('content_duration_seconds');
  const info={variants:[{content_type:'application/x-mpegURL',url}]};
  if(typeof seconds==='string' && /^\d{1,6}$/.test(seconds))info.duration_millis=Number(seconds)*1000;
  return {...post,[cardPost]:type,mediaDetails:[{type:'video',id_str:id,media_url_https:poster.url,video_info:info}]};
}
function withConversationClips(post){
  if((post.__typename!=null && post.__typename!=='Tweet') || post.quoted_tweet || post.video ||
      (post.mediaDetails!==undefined && !(Array.isArray(post.mediaDetails) && !post.mediaDetails.length)) ||
      post.photos?.length || post.entities?.media?.length || post.extended_entities?.media?.length)return post;
  const fields=post.card.binding_values,items=[];
  for(const [prefix,promoRole] of [['cover_','cover'],['','main']]){
    const field=k=>fields?.[prefix+k], str=k=>field(k)?.type==='STRING' && field(k).string_value;
    const url=str('player_stream_url'),image=field('player_image');
    const map=typeof url==='string' && /^https:\/\/video\.twimg\.com\/(amplify_video|ext_tw_video)\/vmap\/(\d{1,22})\.vmap$/.exec(url);
    const poster=image?.type==='IMAGE' && widgetPoster(image.image_value?.url);
    if(!map || !poster || !xChoiceThumbnail(poster.url) || poster.asset!==map[1]+'/'+map[2])return post;
    const mediaId=map[2], extraId=str('player_content_id'), hls=str('player_hls_url');
    if((field('player_content_id')!==undefined && ![mediaId,'13_'+mediaId,'7_'+mediaId].includes(extraId)) ||
        (field('player_hls_url')!==undefined && !(typeof hls==='string' && hls.includes('.m3u8') && xDeclaredSource(hls,poster.url))))return post;
    const rawSeconds=str('content_duration_seconds');
    const duration=typeof rawSeconds==='string' && /^\d{1,6}$/.test(rawSeconds)?Number(rawSeconds):0;
    items.push({index:items.length,kind:'vmap',url,pollMap:url,mediaId,poster:poster.url,promoRole,queueAsset:poster.asset,
      ...(duration>0 && {duration})});
  }
  if(items[0].mediaId===items[1].mediaId)return post;
  return {...post,[promoPair]:items};
}
function withCardMedia(post){
  if(post.card?.name==='promo_video_convo')return withConversationClips(post);
  if(legacyVideoCard(post.card?.name)){
    if((post.__typename!=null && post.__typename!=='Tweet') || post.video ||
        (post.mediaDetails!==undefined && !(Array.isArray(post.mediaDetails) && !post.mediaDetails.length)) ||
        post.photos?.length || post.entities?.media?.length || post.extended_entities?.media?.length ||
        Object.keys(post.card.binding_values || {}).some(key=>key.startsWith('cover_player_')))return post;
    return withSinglePlayerMedia(post,'legacy-video');
  }
  if(post.mediaDetails!==undefined || post.video)return post;
  if(/^poll[234]choice_video$/.test(post.card?.name))return withSinglePlayerMedia(post,'poll');
  if(post.card?.name!=='unified_card')return post;
  const raw=post.card.binding_values?.unified_card?.string_value;
  if(typeof raw!=='string')return post;
  let card;try{card=JSON.parse(raw);}catch{return post;}
  const components=card?.component_objects,entities=card?.media_entities;
  if(!components || !entities)return post;
  let slides;
  if(card.type==='video_multi_dest_carousel_website' && card.layout?.type==='swipeable'){
    slides=card.layout.data?.slides;
    if(!Array.isArray(slides) || slides.length<2 || slides.length>12)return post;
  }else if(['video_website','video_app'].includes(card.type) && card.layout===undefined){
    slides=[card.components];
  }else return post;
  const mediaDetails=[],used=new Set();
  for(const slide of slides){
    if(!Array.isArray(slide) || !slide.length || slide.length>16 ||
        !slide.every(key=>typeof key==='string' && Object.hasOwn(components,key)))return post;
    const media=slide.map(key=>components[key]).filter(c=>c?.type==='media');
    if(media.length!==1)return post;
    const key=media[0].data?.id;
    if(typeof key!=='string' || !/^13_\d{1,22}$/.test(key) || used.has(key) || !Object.hasOwn(entities,key))return post;
    const item=entities[key];
    if(item?.type!=='video' || item.media_key!==key || item.id_str!==key.slice(3) ||
        widgetPoster(item.media_url_https)?.asset!=='amplify_video/'+item.id_str)return post;
    used.add(key);mediaDetails.push(item);
  }
  return {...post,mediaDetails,[cardPost]:true};
}

async function readWidgetPost(frameUrl, source, revalidate, cancel, renderedCover=false) {
  const {postId, url} = widgetRequest(frameUrl, source);
  const controller = new AbortController();
  cancel?.throwIfAborted();
  const signal=cancel?AbortSignal.any([cancel,controller.signal]):controller.signal;
  const timeout = setTimeout(() => controller.abort(), 10000);
  let readingBody=false;
  try {
    const response = await fetch(url, {credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      signal, cache: revalidate ? 'no-cache' : 'default'});
    if([408,500,502,503,504].includes(response.status) && !response.redirected && (!response.url || response.url===url)){
      const header=response.headers.get('retry-after'),delay=retryDelay(header,response.status===503?10000:3000);
      throw Object.assign(Error(),{temporary:true,...(delay>3000?{coverRetryMs:delay}:{retryMs:delay})});
    }
    if (response.status !== 200 || response.redirected || (response.url && response.url !== url) || !response.body ||
        !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '') ||
        Number(response.headers.get('content-length')) > maxMetadataBytes) throw new Error();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0, text = '';
    while (true) {
      readingBody=true;
      const {done, value} = await reader.read();
      readingBody=false;
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxMetadataBytes) throw new Error();
      text += decoder.decode(value, {stream: true});
    }
    const post = JSON.parse(text + decoder.decode());
    if(matchesPost(post,postId)){
      const quote=post.quoted_tweet;
      const quoteId=quote?.id_str ?? (typeof quote?.id==='string' || Number.isSafeInteger(quote?.id)?String(quote.id):null);
      // A direct quote carries its own card and attachment table. Normalize
      // that card under its own ID so it participates in counts and choices.
      const outer=withCardMedia(post);
      return quoteId!==postId && matchesPost(quote,quoteId)
        ? {...outer,quoted_tweet:withCardMedia(quote)} : outer;
    }
    // Only the rendered widget can independently match an original permalink
    // and cover. Pasted links and background lookups require the requested ID.
    if(renderedCover && post?.__typename==='Tweet' && matchesPost(post,post.id_str) &&
      /^[a-z0-9_]{1,15}$/i.test(post.user?.screen_name || '') && Array.isArray(post.mediaDetails))return post;
    return null;
  } catch (e) {
    cancel?.throwIfAborted();
    throw Object.assign(new Error('暂时未能读取 X 提供的视频信息，请稍后重试。'),{temporary:e?.temporary===true || controller.signal.aborted ||
      (readingBody && e instanceof TypeError),
      retryMs:controller.signal.aborted || e instanceof TypeError?500:e?.retryMs,coverRetryMs:e?.coverRetryMs});
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

function countVideos(post) {
  if(post?.[promoPair])return post[promoPair].length;
  return Array.isArray(post?.mediaDetails)
    ? post.mediaDetails.filter(m => m?.type === 'video' || m?.type === 'animated_gif').length : 0;
}

function describeVideos(post, postId, onlyVideo, fromPost=false) {
  const author = typeof post?.user?.screen_name === 'string' && /^[a-z0-9_]{1,15}$/i.test(post.user.screen_name)
    ? '@' + post.user.screen_name : '';
  if(post?.[promoPair])return post[promoPair].map(item=>({...item,postId,onlyVideo:false,videoOrder:false,
    label:(author || 'X 帖子 '+postId)+' · '+(item.promoRole==='cover'?'封面片段':'正文片段'),
    detail:item.duration?item.duration+' 秒':'视频'}));
  const media = Array.isArray(post?.mediaDetails) ? post.mediaDetails : [];
  const positions = post?.[cardPost] ? [] : verifiedPositions(media,postId);
  // xPostItems only uses position as a fallback for rows with expanded_url.
  // Every such URL was checked above before any positions were returned.
  return (fromPost?xPostItems(post,postId,positions.includes(true)):xWidgetItems(post,postId)).map(item => {
    const videoOrder = positions[item.index] === true;
    const duration = post.mediaDetails[item.index].video_info?.duration_millis;
    const seconds = Number.isSafeInteger(duration) && duration > 0 ? Math.round(duration / 1000) : 0;
    const label = (author || 'X 帖子 ' + postId) + ' · ' + (item.mixedClipName || '第 ' + (item.index + 1) + ' 段');
    const durationLabel = seconds ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') : '';
    const dimensions = item.width && item.height ? item.width + '×' + item.height : '';
    const detail = [durationLabel,dimensions,item.kind==='hls'?'分段视频':'MP4'].filter(Boolean).join(' · ');
    return {...withCardSources(post,item), label, detail, onlyVideo, videoOrder};
  });
}

export async function readXWidgetItems(frameUrl, source, revalidate = false, signal, renderedCover=false) {
  const post = await readWidgetPost(frameUrl,source,revalidate,signal,renderedCover);
  const postId=widgetPost(frameUrl),quote=post?.quoted_tweet,quoteId=quote?.id_str;
  if(post && !matchesPost(post,postId)){
    return describeVideos(post,post.id_str,false).filter(i=>widgetPoster(i.poster)?.asset).map(i=>({...i,onlyVideo:soleRenderedVideo(post,i),renderedPost:post.id_str,renderedAuthor:post.user.screen_name}));
  }
  const includeQuote=quoteId!==postId && matchesPost(quote,quoteId);
  const onlyVideo=countVideos(post)+(includeQuote?countVideos(quote):0)===1;
  const items=describeVideos(post,postId,onlyVideo);
  if(post?.[promoPair])for(const item of items)item.textVideoCard=true;
  if(post?.[cardPost]===true && post.mediaDetails.length===1 && items.length===1)items[0].linkedCover=true;
  if(post?.[cardPost]==='poll' && !post.quoted_tweet && items.length===1)items[0].pollVideo=true;
  if(post?.[cardPost]==='legacy-video' && !post.quoted_tweet && items.length===1)items[0].textVideoCard=true;
  if(!post?.quoted_tweet && post?.mediaDetails?.length===1 && items.length===1){
    items[0].soleAttachment=true;
    const millis=post.mediaDetails[0].video_info?.duration_millis;
    if(Number.isSafeInteger(millis) && millis>0)items[0].soleDuration=millis/1000;
  }
  if(includeQuote){
    for(const item of describeVideos(quote,quoteId,onlyVideo)){
      if(item.poster)items.push({...item,quoteId,label:'引用帖 '+item.label});
    }
  }
  return items;
}

// The primary toolbar action has no selected attachment. Count declarations,
// including clips for which X did not provide a downloadable file.
function soleRenderedVideo(post,item){
  const media=post.mediaDetails,quote=post.quoted_tweet;
  const selected=media[item.index];
  const photos=list=>list==null || Array.isArray(list) && list.every(m=>m?.type==='photo');
  if(post.card || !media.every((m,index)=>index===item.index || m?.type==='photo'))return false;
  if(post.video!=null){
    const v=post.video,variants=selected.video_info?.variants;
    if(widgetPoster(v.poster)?.key!==widgetPoster(item.poster)?.key ||
      (v.videoId && (v.videoId.type!=='tweet' || v.videoId.id!==post.id_str)) ||
      (v.mediaAvailability && v.mediaAvailability.status!=='available') ||
      !Array.isArray(v.variants) || !v.variants.length || !v.variants.every(entry=>
        endpoint(entry?.src)?.origin==='https://video.twimg.com' && typeof entry.type==='string' &&
        variants?.some(m=>m?.url===entry.src && typeof m.content_type==='string' && m.content_type.toLowerCase()===entry.type.toLowerCase())))return false;
  }
  for(const list of [post.entities?.media,post.extended_entities?.media]){
    if(list!=null && (!Array.isArray(list) || !list.every(m=>{
      if(!m)return false;
      if(m.expanded_url!=null){
        const link=parseXShareLink(m.expanded_url),index=(link?.ordinal || 0)-1,target=media[index];
        return link?.postId===post.id_str && !!target && target.expanded_url===m.expanded_url &&
          (!link.photo || target.type==='photo') && (m.type==null || m.type===target.type) &&
          (m.id_str==null || m.id_str===(index===item.index?item.mediaId:target.id_str));
      }
      return m.type==='photo' || m.type===selected.type && m.id_str===item.mediaId;
    })))return false;
  }
  return quote==null || (matchesPost(quote,quote.id_str) && quote.id_str!==post.id_str &&
    (quote.__typename==null || quote.__typename==='Tweet') && typeof quote.text==='string' &&
    !quote.quoted_tweet && !quote.card && !quote.video && photos(quote.mediaDetails) &&
    photos(quote.entities?.media) && photos(quote.extended_entities?.media));
}

// Numbered links address the outer post. A plain post link can also show
// the video published inside the directly quoted post, with its own author.
export async function readXPostLinkItems(postId,source,ordinal,revalidate = false,cancel,photoOrdinal) {
  const post = await readWidgetPost(publicWidgetUrl(postId),source,revalidate,cancel);
  return postLinkItems(post,postId,ordinal,photoOrdinal);
}

// A gallery can include a direct quote. Each clickable preview must still
// name an item returned for this post and show distinct artwork.
export function hasXVisualChoices(link,items){
  if(link.ordinal!==null || link.photo || items.length<2)return false;
  const seen=new Set();
  return items.every(item=>{
    if((item.parentPostId ?? item.postId)!==link.postId || item.promoRole || !xChoiceThumbnail(item.poster))return false;
    const key=widgetPoster(item.poster).key;
    if(seen.has(key))return false;
    seen.add(key);return true;
  });
}

// External pages are offered in the popup only. An explicit attachment link
// must never silently resolve to a different video on another website.
export async function readXShareResult(link,source,signal){
  const {postId,ordinal,photo}=link;
  const post=await readWidgetPost(publicWidgetUrl(postId),source,false,signal);
  if(!post)throw Error('X 没有返回能核对到这条帖子的公开信息。如果你能在原帖播放，可以点画面上的保存按钮。');
  const items=postLinkItems(post,postId,ordinal,photo?ordinal:undefined);
  const external=Array.isArray(post.entities?.urls)?post.entities.urls:[];
  const pages=!items.length && ordinal==null && !legacyVideoCard(post.card?.name) && post.card?.name!=='promo_video_convo' && !post.quoted_tweet && !post.video && !post.mediaDetails?.length &&
    !post.entities?.media?.length ? external.slice(0,32).map(e=>e?.expanded_url).filter(u=>typeof u==='string'):[];
  const photosOnly=Array.isArray(post.mediaDetails) && post.mediaDetails.length>0 &&
    post.mediaDetails.every(m=>m?.type==='photo') && !post.video && !post.quoted_tweet;
  return {items,pages,photosOnly};
}

function postLinkItems(post,postId,ordinal,photoOrdinal){
  if(photoOrdinal!==undefined){
    const media=post?.mediaDetails;
    const positions=Array.isArray(media)?verifiedPositions(media,postId):[];
    if(!Number.isInteger(photoOrdinal) || photoOrdinal<1 || photoOrdinal>4 || !Array.isArray(media) ||
      media[photoOrdinal-1]?.type!=='photo' || !positions[photoOrdinal-1] || !positions.every(Boolean))
      throw Error('无法确认链接指向的图片位置，请使用帖子的完整链接。');
    return describeVideos(post,postId,false,true).map(item=>({...item,photoOrdinal}));
  }
  // These named clips have no native /video/N positions.
  if(post?.[promoPair] && ordinal!=null)return [];
  const quoted = post?.quoted_tweet;
  const quoteId = quoted?.id_str ?? (typeof quoted?.id === 'string' || Number.isSafeInteger(quoted?.id) ? String(quoted.id) : null);
  const includeQuote = ordinal == null && quoteId !== postId && matchesPost(quoted,quoteId);
  const onlyVideo = countVideos(post) + (ordinal == null ? countVideos(quoted) : 0) === 1;
  const items = describeVideos(post,postId,onlyVideo,true);
  if (includeQuote) {
    for (const clip of describeVideos(quoted,quoteId,onlyVideo,true)) {
      items.push({...clip,parentPostId:postId,label:'引用帖 '+clip.label});
    }
  }
  return items;
}

// A clicked cover must belong to exactly one attachment, even when another
// attachment sharing that image has no downloadable MP4.
export async function readXNumberedCard(postId,source,ordinal,poster){
  if(!Number.isInteger(ordinal) || ordinal<1 || ordinal>4)return null;
  const items=await readXPostLinkItems(postId,source,ordinal,true);
  const match=items.find(i=>i.videoOrder && i.postId===postId && !i.parentPostId && i.index===ordinal-1);
  if(!match)return null;
  if(poster){
    const asset=widgetPoster(poster)?.asset;
    if(!asset)return null;
    if(asset.startsWith('tweet_video/')){if(widgetPoster(match.poster)?.asset!==asset)return null;}
    else if(!new URL(match.url).pathname.startsWith('/'+asset+'/'))return null;
  }
  return match;
}
export async function readXCardVideo(postId,source,poster,signal) {
  const key=widgetPoster(poster)?.key;
  if(!key)return null;
  const post=await readWidgetPost(publicWidgetUrl(postId),source,true,signal);
  if(post?.[promoPair])return describeVideos(post,postId,false).find(item=>widgetPoster(item.poster)?.key===key) || null;
  const candidates=[];
  for(const entry of [post,post?.quoted_tweet]){
    if(!Array.isArray(entry?.mediaDetails))continue;
    for(const [index,media] of entry.mediaDetails.entries()){
      if(widgetPoster(media?.media_url_https)?.key===key)candidates.push({entry,index});
    }
  }
  if(candidates.length!==1)return null;
  const {entry,index}=candidates[0];
  const id=entry===post ? postId : entry.id_str ?? String(entry.id);
  if(entry!==post && id===postId)return null;
  const item=withCardSources(entry,xWidgetItems(entry,id).find(item=>item.index===index));
  return item && entry!==post?{...item,parentPostId:postId}:item || null;
}

export async function readXSolePlayerVideo(postId,source){
  const post=await readWidgetPost(publicWidgetUrl(postId),source,true);
  if(!post || post.quoted_tweet || post.card || countVideos(post)!==1)return null;
  const items=postLinkItems(post,postId,null);
  return items.length===1 && items[0].postId===postId?items[0]:null;
}
// A posterless search click has no independent artwork. Accept only a public
// original's own native media, with either one video or an explicit ordered slot.
export async function readMissingSearchVideo(postId,source,ordinal,expectedType){
  const post=await readWidgetPost(publicWidgetUrl(postId),source,true);
  if(!post || post.__typename!=='Tweet' || post.id_str!==postId || !/^[\w]{1,15}$/.test(post.user?.screen_name || '') ||
    post.user.__typename && post.user.__typename!=='User' || post.user.protected || post.user.privacy?.protected || post.user.legacy?.protected || post.user.reason || post.user.unavailable_reason ||
    post.withheld_copyright || post.withheld_in_countries?.length || post.legacy?.withheld_in_countries?.length || post.legacy?.withheld_copyright || post.tombstone || post.tweetInterstitial || post.interstitial ||
    post.limitedActionResults || post.quoted_tweet || post.quoted_status_result || post.quoted_status_id_str || post.is_quote_status || post.retweeted_status || post.retweeted_status_result ||
    post.retweeted_status_id_str || post.card || !Array.isArray(post.mediaDetails) || post.mediaDetails.length>4 ||
    post.mediaDetails.some(m=>!['video','animated_gif','photo'].includes(m?.type)))return null;
  const slots=post.mediaDetails;
  const index=ordinal==null?(countVideos(post)===1?slots.findIndex(m=>m.type!=='photo'):-1):
    Number.isInteger(ordinal) && ordinal>=1 && ordinal<=4 && verifiedPositions(slots,postId)[ordinal-1]?ordinal-1:-1;
  const m=slots[index];
  if(!m || m.type==='photo' || (expectedType && m.type!==expectedType) || (m.source_status_id_str!=null && m.source_status_id_str!==postId) ||
    (m.ext_media_availability!=null && m.ext_media_availability.status?.toLowerCase?.()!=='available'))return null;
  return selectSearchMedia(post,postId,m.media_url_https,index+1) || null;
}

// Popup selections name a particular embedded document and post, even if another
// card on the same page displays exactly the same title and ordinal.
export async function widgetPopupChoices(tabId) {
  const frames = await chrome.webNavigation.getAllFrames({tabId}).catch(() => []);
  const groups = await Promise.all((frames || []).filter(f => f.documentId && widgetPost(f.url)).map(async frame => {
    const postId = widgetPost(frame.url);
    const reply = await chrome.tabs.sendMessage(tabId, {type:'VP_X_WIDGET_CHOICES'}, {documentId:frame.documentId}).catch(() => null);
    if (reply?.postId !== postId || !Array.isArray(reply.items)) return [];
    return reply.items.map(({index,mediaId,label,detail,quoteId}) => ({
      url:['vp-x-widget',frame.documentId,postId,index,mediaId,...(quoteId?[quoteId]:[])].join(':'),
      kind:'x-widget', ext:'mp4', title:label, detail
    }));
  }));
  return groups.flat();
}

export async function saveWidgetPopupChoice(tabId, key) {
  const match = /^vp-x-widget:([\w-]{1,128}):(\d{1,22}):(\d{1,3}):([\w-]{1,128})(?::(\d{1,22}))?$/.exec(key);
  const message = '这条 X 视频已切换，请重新打开视频口袋。';
  if (!match) throw new Error(message);
  const [,documentId,postId,index,mediaId,quoteId] = match;
  const result = await chrome.tabs.sendMessage(tabId, {type:'VP_X_WIDGET_PICK', postId, index:Number(index), mediaId,...(quoteId && {quoteId})},
    {documentId}).catch(() => null);
  if (!result?.ok || !(Number.isInteger(result.id) || result.jobId)) throw new Error(result?.error || message);
  return result;
}
