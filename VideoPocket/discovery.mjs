import {bindXPlayer,isXPlayerFrame,xProgressiveFile,xGifAsset,xObservedFile} from './x-player.mjs';
import {bindBlueskyVideo} from './bsky.mjs';
import {bindCctvPlayback} from './cctv.mjs';
import {bindWeiboPost} from './weibo.mjs';
import {bindTikTokPost} from './tiktok.mjs';

// Only completed media responses are kept, in this browser session and scoped to their tab.
const pending = new Map();
const memoryFallback = new Map();
const keyFor = id => 'vp.media.' + id;
const hudKey = id => 'vp.hideHud.' + id;
const maxResponses = 48;
const fragmentExtension = /\.(?:m4s|m4a|cmf[av]|ts|aac|ismv|isma|m4f|h?26[45]|hevc|avc|av1|ivf|opus|ac3|eac3|mp3|oga|flac|wav)(?:$|\/)/i;
const chunkName = /(?:^|[/_.-])(?:seg(?:ment)?|chunks?|fragment|init(?:ialization)?|part)(?:[._/-]|\d|$)/i;
const formats = {
  'video/mp4': 'mp4', 'application/mp4': 'mp4', 'video/x-m4v': 'm4v',
  'video/webm': 'webm', 'video/ogg': 'ogv', 'video/quicktime': 'mov',
  'video/x-matroska': 'mkv', 'video/x-msvideo': 'avi', 'video/mpeg': 'mpeg',
  'video/3gpp': '3gp', 'video/x-flv': 'flv'
};

function cleanHttp(value) {
  if (typeof value !== 'string' || value.length > 16384) return null;
  try {
    const url = new URL(value);
    if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) return null;
    url.hash = '';
    return url;
  } catch { return null; }
}

function classify(value, contentType, dom = false) {
  const url = cleanHttp(value);
  if (!url || (url.hostname==='lf-douyin-pc-web.douyinstatic.com' && url.pathname==='/obj/douyin-pc-web/uuu_265.mp4')) return null;
  const type = (contentType || '').split(';')[0].trim().toLowerCase();
  const path = url.pathname;
  if (type === 'application/dash+xml' || (/\.mpd$/i.test(path) && !/html|json/.test(type))) {
    return {url: url.href, kind: 'dash', ext: 'mpd'};
  }
  if (/mpegurl/.test(type) || /\.m3u8$/i.test(path)) {
    return {url: url.href, kind: 'hls', ext: 'm3u8'};
  }
  if (/^audio\/|mpegts|mp2t|iso\.segment|^video\/(?:h264|h265|hevc|avc)$/.test(type) || fragmentExtension.test(path)) return null;
  if (!dom && chunkName.test(path)) return null;
  for (const name of url.searchParams.keys()) {
    if (/^(?:range|bytes?|byterange|bytestart|byteend|sq|fragment)$/i.test(name)) return null;
  }
  const suffix = path.match(/\.(mp4|m4v|webm|ogv|mov|mkv|avi|mpg|mpeg|3gp|flv)$/i)?.[1].toLowerCase();
  if (type && !/^video\//.test(type) && !['application/mp4','application/octet-stream','binary/octet-stream'].includes(type)) return null;
  const ext = formats[type] || suffix || '';
  return (dom || ext) ? {url: url.href, kind: 'direct', ext} : null;
}

async function readState(id) {
  if (memoryFallback.has(id)) return memoryFallback.get(id);
  const key = keyFor(id);
  return (await chrome.storage.session.get(key))[key] || {entries: [], cutoffs: {}};
}

// Serialize the read/modify/write cycle. Concurrent segment/iframe responses often overlap.
function change(id, transform) {
  if (id < 0) return;
  const task = (pending.get(id) || Promise.resolve()).then(async () => {
    const state = await readState(id);
    const next = transform(state);
    if (!next) {
      memoryFallback.delete(id);
      await chrome.storage.session.remove(keyFor(id));
      return;
    }
    try {
      await chrome.storage.session.set({[keyFor(id)]: next});
      memoryFallback.delete(id);
    } catch {
      memoryFallback.set(id, next);
    }
  }).catch(() => {});
  pending.set(id, task);
  task.finally(() => { if (pending.get(id) === task) pending.delete(id); });
}

function observe(response) {
  if (response.tabId < 0 || ![200,206].includes(response.statusCode)) return;
  const type = response.responseHeaders?.find(h => h.name.toLowerCase() === 'content-type')?.value;
  const item = classify(response.url, type);
  if (!item || (item.kind === 'direct' && response.type !== 'media')) return;
  const {frameId, documentId, timeStamp} = response;
  change(response.tabId, state => {
    if (timeStamp < (state.cutoffs[frameId] || 0)) return state;
    const prior = item.kind === 'hls' && state.entries.find(e => e.frameId === frameId &&
      e.documentId === documentId && e.url === item.url);
    const others = state.entries.filter(e => !(e.frameId === frameId && e.url === item.url));
    const entry = {...item, frameId, documentId, timeStamp};
    if (prior) {
      const previous = timeStamp - prior.timeStamp >= 250 ? prior.timeStamp : prior.previousTimeStamp;
      if (Number.isFinite(previous)) entry.previousTimeStamp = previous;
    }
    return {...state, entries: [...others, entry].slice(-maxResponses)};
  });
}

function completedRange(response) {
  if (response.tabId < 0 || response.frameId < 0 || !response.documentId || response.statusCode !== 206) return;
  const url = cleanHttp(response.url);
  if (!url) return;
  const header = name => response.responseHeaders?.find(h => h.name.toLowerCase() === name)?.value || '';
  const type = header('content-type').toLowerCase().split(';')[0].trim();
  if (!/^(?:video|audio)\//.test(type) && !(['application/mp4','application/octet-stream','binary/octet-stream',''].includes(type) &&
      /\.(?:mp4|m4[asv]|webm|ts|cmf[av])$/i.test(url.pathname))) return;
  const part = /^bytes\s+(\d+)-(\d+)\/(\d+|\*)$/i.exec(header('content-range').trim());
  if (!part) return;
  const start = Number(part[1]), end = Number(part[2]), size = Number(part[3]);
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start ||
      (part[3] !== '*' && (!Number.isSafeInteger(size) || size <= end))) return;
  const {tabId,frameId,documentId,timeStamp} = response;
  change(tabId, state => {
    if (timeStamp < Math.max(state.cutoffs[0] || 0,state.cutoffs[frameId] || 0)) return state;
    const entry = {url:url.href,range:{start,end},frameId,documentId,timeStamp};
    const others = (state.ranges || []).filter(e => !(e.frameId === frameId && e.url === url.href &&
      e.range.start === start && e.range.end === end));
    return {...state,ranges:[...others,entry].slice(-maxResponses)};
  });
}

function navigated({tabId, frameId, timeStamp}) {
  change(tabId, state => {
    if (frameId === 0) return {entries: [], ranges: [], cutoffs: {0: timeStamp}};
    return {
      entries: state.entries.filter(item => item.frameId !== frameId),
      ranges: (state.ranges || []).filter(item => item.frameId !== frameId),
      cutoffs: {...state.cutoffs, [frameId]: timeStamp}
    };
  });
}

export function installDiscovery() {
  chrome.webRequest.onCompleted.addListener(r => {
    if (r.tabId<0 || !r.documentId || !isXPlayerFrame(r.initiator) || ![200,206].includes(r.statusCode) ||
        (!xProgressiveFile(r.url) && !xGifAsset(r.url)) || !r.responseHeaders?.some(h => h.name.toLowerCase()==='content-type' &&
          /^video\/mp4(?:\s*;|$)/i.test(h.value || ''))) return;
    change(r.tabId, state => {
      if (r.timeStamp < Math.max(state.cutoffs[0] || 0,state.cutoffs[r.frameId] || 0)) return state;
      const entry = {url:r.url,frameId:r.frameId,documentId:r.documentId,timeStamp:r.timeStamp,xFile:true,kind:'direct',ext:'mp4'};
      return {...state,entries:[...state.entries.filter(e => e.frameId!==r.frameId || e.url!==r.url),entry].slice(-maxResponses)};
    });
  }, {urls:['https://video.twimg.com/*'],types:['xmlhttprequest','media']}, ['responseHeaders']);
  chrome.webRequest.onHeadersReceived.addListener(observe, {
    urls: ['http://*/*', 'https://*/*'], types: ['media', 'xmlhttprequest', 'other', 'main_frame', 'sub_frame']
  }, ['responseHeaders']);
  chrome.webRequest.onCompleted.addListener(completedRange, {
    urls: ['http://*/*','https://*/*'], types: ['media','xmlhttprequest']
  }, ['responseHeaders']);
  chrome.webNavigation.onCommitted.addListener(navigated);
  chrome.webNavigation.onHistoryStateUpdated.addListener(navigated);
  chrome.webNavigation.onReferenceFragmentUpdated.addListener(navigated);
  chrome.tabs.onRemoved.addListener(id => {
    change(id, () => null);
    chrome.storage.session.remove(hudKey(id)).catch(() => {});
  });
  // New frames and navigations may appear during a recording. They ask once,
  // on their first video hover or focus, before displaying any control.
  chrome.runtime.onMessage.addListener((msg, sender, respond) => {
    if (sender.id !== chrome.runtime.id || msg?.type !== 'VP_QUERY_HUD' || !Number.isInteger(sender.tab?.id)) return;
    const key = hudKey(sender.tab.id);
    chrome.storage.session.get(key).then(data => respond({hidden: !!data[key]}), () => respond({hidden: false}));
    return true;
  });
}

export async function setCaptureHud(tabId, hidden) {
  if (!Number.isInteger(tabId)) return;
  const key = hudKey(tabId);
  if (hidden) await chrome.storage.session.set({[key]: true});
  else await chrome.storage.session.remove(key);
  const message = {type: 'VP_CAPTURE_HUD', hidden: !!hidden};
  const frames = await chrome.webNavigation.getAllFrames({tabId}).catch(() => []);
  if (!frames?.length) {
    await chrome.tabs.sendMessage(tabId, message).catch(() => {});
    return;
  }
  await Promise.allSettled(frames.map(frame =>
    chrome.tabs.sendMessage(tabId, message,
      frame.documentId ? {documentId: frame.documentId} : {frameId: frame.frameId})
  ));
}

async function snapshot(tabId, frame, since, checkRecording) {
  const target = frame.documentId ? {documentId: frame.documentId} : {frameId: frame.frameId};
  const read = () => chrome.tabs.sendMessage(tabId, {type: 'VP_SNAPSHOT', since, checkRecording}, target);
  try {
    const current = await read();
    if (current?.videos) return current;
  } catch { /* A tab open before installation may still need its first probe. */ }
  if (!cleanHttp(frame.url) || !chrome.scripting) return null;
  try {
    await chrome.scripting.executeScript({
      target: {tabId, ...(frame.documentId ? {documentIds: [frame.documentId]} : {frameIds: [frame.frameId]})},
      files: ['player-recording.js','x-cover-css.js','probe.js']
    });
    return await read();
  } catch { return null; }
}

function videoRank(video) {
  const area = Math.min(2000000, Math.max(0, video.area || 0));
  return (video.playing ? 700 : 0) + (area >= 12000 ? 350 : 0)
    + (video.playing && !video.muted ? 220 : 0) + Math.round(Math.sqrt(area) / 5);
}

function displayName(url, fallback) {
  let name = new URL(url).pathname.split('/').pop() || '';
  try { name = decodeURIComponent(name); } catch { /* Retain the printable portion. */ }
  name = name.split('?')[0].slice(0, 120);
  return name && !/^(?:[a-f\d-]{20,}|index|master|manifest|playlist)(?:\.|$)/i.test(name) ? name : fallback;
}

function describe(video, item) {
  const bits = [];
  if (video?.playing) bits.push('播放中');
  if (video?.height && item.kind !== 'bsky') bits.push(video.height + 'p');
  if (video?.duration > 0) {
    const seconds = Math.floor(video.duration);
    bits.push(Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'));
  }
  bits.push(item.kind === 'bsky' ? '原始 MP4' : item.kind === 'dash' ? 'DASH' : item.kind === 'hls' ? 'HLS' : (item.ext.toUpperCase() || '视频'));
  return bits.join(' · ');
}

function playlistRole(value) {
  const url = new URL(value);
  const labels = [url.pathname.split('/').pop()];
  for (const [name, data] of url.searchParams) {
    if (/^(?:type|track|kind|playlist|filename|file|manifest|rendition|media_type)$/i.test(name)) labels.push(data);
  }
  const path = [url.pathname, ...labels].join('/');
  if (/(?:^|[/_.-])(?:audio(?:[-_]?only)?|video[-_]?only)(?:[./_-]|\d|$)/i.test(path)) return 'track';
  if (/(?:^|[/_.-])(?:master|multivariant)(?:[./_-]|$)/i.test(labels.join('/'))) return 'master';
  return 'unknown';
}

function sourceLabel(value) {
  const url = new URL(value);
  const parts = url.pathname.split('/').filter(Boolean);
  const readable = parts.filter(part =>
    /^[\p{L}\p{N}_ .-]{1,28}$/u.test(part) && !/[0-9a-f]{10}/i.test(part) &&
    !/^(?:index|master|manifest|playlist|multivariant|stream|hls|dash)(?:\.(?:m3u8|mpd))?$/i.test(part)
  );
  return [url.hostname, ...readable.slice(-2)].join(' / ');
}

function hlsOptions(items) {
  // A master for an advertisement says nothing about the film's separate index.
  // Only hide explicitly separate tracks. Preserve unknown playlist relationships
  // for the matcher, along with the actual URLs observed in this document.
  const audioFamilies = new Set(items.flatMap(item => {
    const url = new URL(item.url);
    const root = url.pathname.match(/^(.*\/)audio(?:[-_]?only)?\//i)?.[1];
    return root ? [url.origin + root] : [];
  }));
  return items.filter(item => {
    if (playlistRole(item.url) === 'track') return false;
    const url = new URL(item.url);
    const root = url.pathname.match(/^(.*\/)video(?:[-_]?only)?\//i)?.[1];
    return !root || !audioFamilies.has(url.origin + root);
  });
}

export async function savePageBlob(tabId, item, filename = '网页视频.' + item.ext) {
  if (item?.kind !== 'blob' || !item.url?.startsWith('blob:') || !Number.isInteger(item.frameId)) {
    throw new Error('视频地址已变化，请重新播放后再试。');
  }
  const target = item.documentId ? {documentId: item.documentId} : {frameId: item.frameId};
  let result;
  try {
    result = await chrome.tabs.sendMessage(tabId, {type: 'VP_SAVE_BLOB', url: item.url, filename}, target);
  } catch { /* A navigated frame no longer owns its original object URL. */ }
  if (!result?.ok) throw new Error(result?.error || '播放器已切换，请重新选择视频。');
  return result;
}

// Runs in the official player's document. fragPlaying is the displayed fragment;
// fragCurrent can already refer to another rendition that is only being buffered.
export function readMangoPlayback(videoId, playerSrc) {
  if (!['https://w.mgtv.com','https://www.mgtv.com'].includes(location.origin) ||
      /^\/b\/\d+\/(\d+)\.html$/.exec(location.pathname)?.[1] !== videoId) return null;
  const player = window.vplayer;
  if (String(player?.config?.video_id) !== videoId || String(window.VIDEOINFO?.vid) !== videoId) return null;
  const hls = player.__dispatcher?.kernel?.videoKernel?.hlsKernel;
  const video = hls?.media;
  if (!(video instanceof HTMLVideoElement) || !video.isConnected || video.currentSrc !== playerSrc ||
      video.mediaKeys || video.error || video.seeking || video.readyState < 2 || !video.videoWidth) return null;
  const frag = hls.streamController?.fragPlaying;
  if (!frag || frag.type !== 'main' || !Number.isFinite(frag.start) || !(frag.duration > 0) ||
      !Number.isFinite(frag.duration) || video.currentTime < frag.start-.15 ||
      video.currentTime > frag.start+frag.duration+.15) return null;
  const manifest = frag.baseurl, segment = frag.url;
  if (typeof manifest !== 'string' || typeof segment !== 'string' || manifest.length > 16384 || segment.length > 16384) return null;
  return {manifest,segment,start:frag.start,seconds:frag.duration};
}

export async function findMangoPlayback(tabId, group) {
  const owner = group[0];
  if (!owner?.mangoVideoId || !owner.documentId || !owner.playerSrc) return null;
  const [reply] = await chrome.scripting.executeScript({target:{tabId,documentIds:[owner.documentId]},
    world:'MAIN',func:readMangoPlayback,args:[owner.mangoVideoId,owner.playerSrc]});
  const playing = reply?.result;
  const item = group.find(i => i.url === playing?.manifest && i.documentId === owner.documentId &&
    i.playerSrc === owner.playerSrc && i.mangoVideoId === owner.mangoVideoId);
  if (!item || reply.documentId !== owner.documentId || !item.manifestEvidence.some(e =>
      !e.playlist && e.url === playing.segment)) return null;
  return {item,playing};
}

export async function getMedia(tabId, checkRecording = false, clicked) {
  const frames = (await chrome.webNavigation.getAllFrames({tabId}).catch(() => [])) || [];
  await pending.get(tabId);
  const state = await readState(tabId);
  const result = {items: [], protected: false, hasVideo: false};
  const candidates = new Map();
  function add(item, title, video, score) {
    if (!item) return;
    const previous = candidates.get(item.url);
    if (previous && !previous.inferred && item.inferred) return;
    if (previous && !!previous.inferred === !!item.inferred && previous.score >= score) return;
    candidates.set(item.url, {...item, title, detail: describe(video, item), score});
  }
  const snapshots = await Promise.all(frames.map(frame =>
    snapshot(tabId, frame, Math.max(state.cutoffs[0] || 0, state.cutoffs[frame.frameId] || 0), checkRecording)
  ));
  const playing = snapshots.flatMap((snapshot, index) =>
    (snapshot?.videos || []).filter(v => v.visiblePlayback).map(video => ({video, frame: frames[index]})));
  if (!playing.length && snapshots.flatMap(s => s?.videos || []).filter(v => v.preferTabRecording).length === 1) {
    result.preferTabRecording = true;
  }
  if (playing.length === 1 && playing[0].frame.documentId) {
    const {video, frame} = playing[0];
    const owner = {documentId:frame.documentId, frameId:frame.frameId};
    if (video.recordKey) result.recordTarget = {...owner,key:video.recordKey};
    if (video.preferTabRecording) result.preferTabRecording = true;
    if (video.playerRecordKey) result.playerRecordTarget = {...owner,key:video.playerRecordKey,...(video.playerCanRewind ? {canRewind:true} : {})};
  }
  for (const [i, snapshot] of snapshots.entries()) {
    if (!snapshot?.videos?.length) continue;
    const frame = frames[i];
    const cctvPlayer = cleanHttp(frame.url)?.origin === 'https://tv.cctv.com';
    if (clicked && (frame.documentId !== clicked.documentId || frame.frameId !== clicked.frameId)) continue;
    const bound = bindXPlayer(frame, snapshot, clicked);
    const current = bound ? {...snapshot, videos:[bound.video],
      playlists:(snapshot.playlists || []).filter(item => bound.accepts(typeof item === 'string' ? item : item.url)),
      mediaRequests:(snapshot.mediaRequests || []).filter(item => bound.accepts(item.url))
    } : snapshot;
    result.hasVideo = true;
    const entries = state.entries.filter(e => e.frameId === frame.frameId
      && (!e.documentId || !frame.documentId || e.documentId === frame.documentId)
      && (!bound || (e.documentId === frame.documentId && bound.accepts(e.url))));
    const observed = new Map(entries.map(e => [e.url, e]));
    if (bound) {
      const url = xObservedFile(bound,[...entries,...(current.mediaRequests || [])],Math.max(bound.video.sourceStarted || 0,state.cutoffs[0] || 0,state.cutoffs[frame.frameId] || 0));
      if (url) result.xObserved = {url,poster:bound.video.poster,title:bound.video.title || current.title || 'X 视频'};
    }
    const unknown = [];
    for (const video of current.videos) {
      if (video.protected) { result.protected = true; continue; }
      if (video.url?.startsWith('blob:') && ['mp4','mov','webm','mkv','ogv','avi'].includes(video.blobExt)) {
        const item = {url: video.url, kind: 'blob', ext: video.blobExt, frameId: frame.frameId, documentId: frame.documentId};
        add(item, video.title || current.title || '网页视频', video, videoRank(video) + 200);
        continue;
      }
      const hint = observed.get(cleanHttp(video.url)?.href);
      const item = hint ? {url: hint.url, ext: hint.ext, kind: hint.kind} : classify(video.url, video.type, true);
      const post = frame.documentId && video.duration > 0 ? bindTikTokPost(frame.url,video.tikTokPost) : undefined;
      if (frame.url.startsWith('https://www.tiktok.com/') &&
          /^https:\/\/[\w.-]+\.tiktokcdn(?:-us)?\.com\/obj\/[^/]+\/tiktok\/webapp\/main\/webapp-desktop\/playback\d+\.mp4(?:[?#]|$)/.test(video.url)) continue;
      if (!item) {
        if (video.mseLike && video.url?.startsWith('blob:') && video.duration > 0 && video.height > 0 &&
            frame.documentId && frame.url.startsWith('https://bsky.app/') && (!clicked || video.url === clicked.playerSrc)) {
          const playlists = [...entries.filter(e => e.kind === 'hls' && e.documentId === frame.documentId).map(e => e.url),
            ...(current.playlists || []).map(e => typeof e === 'string' ? e : e.url)];
          const variants = playlists.map(url => bindBlueskyVideo(frame.url, video.poster, url)).filter(Boolean);
          const original = variants.find(v => new URL(v.playlist).pathname.endsWith('/playlist.m3u8')) || variants[0];
          if (original) add({kind:'bsky', ext:'mp4', url:'vp-bsky:' + frame.documentId + '/' + original.did + '/' + original.cid,
            original, frameUrl:frame.url, boundPoster:video.poster, playerSrc:video.url,
            documentId:frame.documentId,frameId:frame.frameId}, video.title || current.title || 'Bluesky 视频', video, videoRank(video)+250);
        }
        if (post && video.url?.startsWith('blob:') && video.mseLike) {
          add({kind:'tiktok',url:post,ext:'mp4',tikTokPost:post,playerDuration:video.duration,
            playerSrc:video.url,documentId:frame.documentId,frameId:frame.frameId},
          video.title || current.title || 'TikTok 视频',video,videoRank(video)+200);
        }
        if (video.mseLike === true) unknown.push(video);
        continue;
      }
      const fallback = current.title || '网页视频';
      const title = video.title || (current.videos.length === 1 ? fallback : displayName(item.url, fallback));
      if (item.kind === 'hls' && video.liveTimeline === true) item.live = true;
      if (item.kind === 'hls' && cctvPlayer) item.cctvPlayer = true;
      if (item.kind === 'direct' && post) Object.assign(item,{tikTokPost:post,playerDuration:video.duration,
        documentId:frame.documentId,frameId:frame.frameId});
      const weiboPost = item.kind === 'direct' && frame.documentId &&
        bindWeiboPost(frame.url, item.url);
      if (weiboPost) Object.assign(item, {weiboPost, documentId:frame.documentId, frameId:frame.frameId});
      add(item, title, video, videoRank(video) + 200);
    }
    // Inference belongs to this document. A manifest entry alone cannot distinguish
    // the current video from a preloaded one. The worker verifies actual segments.
    if (!unknown.length || current.videos.some(v => v.protected)) continue;
    const sole = unknown.length === 1 ? unknown[0] : null;
    const fromNetwork = entries.filter(e => e.kind === 'hls' || e.kind === 'dash');
    const distinct = new Map(fromNetwork.map(item => [item.url, item]));
    for (const observation of current.playlists || []) {
      const item = classify(typeof observation === 'string' ? observation : observation.url, observation.type);
      if (!item || (item.kind !== 'hls' && item.kind !== 'dash')) continue;
      const network = distinct.get(item.url);
      const timeStamp = Math.max(observation.timeStamp || 0, network?.timeStamp || 0);
      distinct.set(item.url, {...network, ...item, timeStamp});
    }
    const manifests = [...distinct.values()];
    const cutoff = Math.max(sole?.sourceStarted || 0,state.cutoffs[0] || 0,state.cutoffs[frame.frameId] || 0);
    const segmentRequests = (current.mediaRequests || []).filter(e => cleanHttp(e.url) &&
      Number.isFinite(e.timeStamp) && e.timeStamp >= cutoff).slice(-48);
    if (cctvPlayer && frame.frameId === 0 && frame.documentId && current.videos.length === 1 &&
        sole?.mseLike && sole.height > 0 && sole.duration > 0 && !sole.liveTimeline &&
        (!clicked || clicked.playerSrc === sole.url)) {
      for (const infoUrl of current.cctvInfo || []) {
        for (const list of manifests) {
          const part = segmentRequests.find(s => bindCctvPlayback(frame.url,infoUrl,list.url,s.url));
          if (!part) continue;
          const pid = bindCctvPlayback(frame.url,infoUrl,list.url,part.url);
          result.cctvPlayback = {pid,infoUrl,playlist:list.url,frameUrl:frame.url,documentId:frame.documentId,
            duration:sole.duration,playerSrc:sole.url};
          break;
        }
        if (result.cctvPlayback) break;
      }
    }
    const ranges = (state.ranges || []).filter(e => e.frameId === frame.frameId &&
      e.documentId && e.documentId === frame.documentId && e.timeStamp >= cutoff && (!bound || bound.accepts(e.url)))
      .map(({url,timeStamp,range}) => ({url,timeStamp,range}));
    const manifestEvidence = [
      ...manifests.map(({url,timeStamp,previousTimeStamp}) =>
        ({url,timeStamp,playlist:true,previousTimeStamp:previousTimeStamp >= cutoff ? previousTimeStamp : undefined})),
      ...segmentRequests, ...ranges
    ];
    const choices = [
      ...hlsOptions(manifests.filter(item => item.kind === 'hls')),
      ...manifests.filter(item => item.kind === 'dash' && playlistRole(item.url) !== 'track')
    ].sort((a, b) => b.timeStamp - a.timeStamp);
    const checkHlsGroup = current.videos.length === 1 && sole && (segmentRequests.length || ranges.length) &&
      choices.length > 1 && choices.length <= 8 && choices.every(item => item.kind === 'hls');
    for (const [index, {url, ext, kind}] of choices.entries()) {
      const ambiguous = choices.length > 1 || unknown.length > 1;
      const title = ambiguous
        ? '来源 ' + (index + 1) + ' · ' + sourceLabel(url)
        : (sole?.title || current.title || '网页视频');
      const scope = {inferred:true, frameId:frame.frameId, documentId:frame.documentId, manifestEvidence};
      if (kind === 'hls' && cctvPlayer) scope.cctvPlayer = true;
      if (kind === 'hls' && current.videos.length === 1 && sole?.url?.startsWith('blob:') &&
          sole.duration > 0 && !sole.liveTimeline && frame.documentId &&
          /^https:\/\/pcvideo[\w-]*\.titan\.mgtv\.com\/[^?#]+\.m3u8(?:\?|$)/.test(url)) {
        const id = /^https:\/\/(?:w|www)\.mgtv\.com\/b\/\d+\/(\d+)\.html(?:[?#]|$)/.exec(frame.url)?.[1];
        if (id) { scope.mangoVideoId=id; scope.playerTitle=sole.title || current.title || '网页视频'; }
      }
      if (kind === 'hls' && current.videos.length === 1 && sole?.playing && sole.liveTimeline === true) {
        scope.liveTimeline = true;
      }
      if (sole?.url) scope.playerSrc = sole.url;
      if (bound) scope.boundPoster = bound.video.poster;
      if (index === 0 && checkHlsGroup) {
        scope.hlsGroup = choices.map(item => item.url);
        scope.playerTitle = sole.title || current.title || '网页视频';
      }
      if (sole && Number.isFinite(sole.duration) && sole.duration > 0) scope.mediaDuration = sole.duration;
      if (!ambiguous && current.videos.length === 1 && (segmentRequests.length || ranges.length)) scope.soleFrameCandidate = true;
      add({url, ext, kind, ...(ambiguous ? {ambiguous} : {}), ...scope}, title, null, sole ? videoRank(sole) : 0);
    }
  }
  result.items = [...candidates.values()].sort((a, b) => b.score - a.score)
    .map(({score, ...item}) => item);
  return result;
}
