// Only completed media responses are kept, in this browser session and scoped to their tab.
const pending = new Map();
const memoryFallback = new Map();
const keyFor = id => 'vp.media.' + id;
const maxResponses = 48;
const fragmentExtension = /\.(?:m4s|m4a|cmf[av]|ts|aac|mpd|ismv|isma|m4f)(?:$|\/)/i;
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
  if (!url) return null;
  const type = (contentType || '').split(';')[0].trim().toLowerCase();
  const path = url.pathname;
  if (/mpegurl/.test(type) || /\.m3u8$/i.test(path)) {
    return {url: url.href, kind: 'hls', ext: 'm3u8'};
  }
  if (/^audio\/|dash\+xml|mpegts|mp2t/.test(type) || fragmentExtension.test(path)) return null;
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
    const others = state.entries.filter(e => !(e.frameId === frameId && e.url === item.url));
    const entry = {...item, frameId, documentId, timeStamp};
    return {...state, entries: [...others, entry].slice(-maxResponses)};
  });
}

function navigated({tabId, frameId, timeStamp}) {
  change(tabId, state => {
    if (frameId === 0) return {entries: [], cutoffs: {0: timeStamp}};
    return {
      entries: state.entries.filter(item => item.frameId !== frameId),
      cutoffs: {...state.cutoffs, [frameId]: timeStamp}
    };
  });
}

export function installDiscovery() {
  chrome.webRequest.onHeadersReceived.addListener(observe, {
    urls: ['http://*/*', 'https://*/*'], types: ['media', 'xmlhttprequest', 'other', 'main_frame', 'sub_frame']
  }, ['responseHeaders']);
  chrome.webNavigation.onCommitted.addListener(navigated);
  chrome.webNavigation.onHistoryStateUpdated.addListener(navigated);
  chrome.webNavigation.onReferenceFragmentUpdated.addListener(navigated);
  chrome.tabs.onRemoved.addListener(id => change(id, () => null));
}

async function snapshot(tabId, frame, since) {
  const target = frame.documentId ? {documentId: frame.documentId} : {frameId: frame.frameId};
  const read = () => chrome.tabs.sendMessage(tabId, {type: 'VP_SNAPSHOT', since}, target);
  try {
    const current = await read();
    if (current?.videos) return current;
  } catch { /* A tab open before installation may still need its first probe. */ }
  if (!cleanHttp(frame.url) || !chrome.scripting) return null;
  try {
    await chrome.scripting.executeScript({
      target: {tabId, ...(frame.documentId ? {documentIds: [frame.documentId]} : {frameIds: [frame.frameId]})},
      files: ['probe.js']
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
  if (video?.height) bits.push(video.height + 'p');
  if (video?.duration > 0) {
    const seconds = Math.floor(video.duration);
    bits.push(Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0'));
  }
  bits.push(item.kind === 'hls' ? 'HLS' : (item.ext.toUpperCase() || '视频'));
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
    !/^(?:index|master|manifest|playlist|multivariant|stream|hls)(?:\.m3u8)?$/i.test(part)
  );
  return [url.hostname, ...readable.slice(-2)].join(' / ');
}

function playlistOptions(distinct) {
  const classified = [...distinct.values()].map(item => ({item, role: playlistRole(item.url)}));
  const masters = classified.filter(value => value.role === 'master');
  if (masters.length) return masters.map(value => value.item);
  // Without a known master, a sibling of an audio/video-only rendition may hold just
  // the complementary track. The toolbar can still offer recording for this player.
  if (classified.some(value => value.role === 'track')) return [];
  return classified.map(value => value.item);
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

export async function getMedia(tabId) {
  const frames = (await chrome.webNavigation.getAllFrames({tabId}).catch(() => [])) || [];
  await pending.get(tabId);
  const state = await readState(tabId);
  const result = {items: [], protected: false, hasVideo: false};
  const candidates = new Map();
  function add(item, title, video, score) {
    if (!item || (candidates.get(item.url)?.score ?? -Infinity) >= score) return;
    candidates.set(item.url, {...item, title, detail: describe(video, item), score});
  }
  const snapshots = await Promise.all(frames.map(frame =>
    snapshot(tabId, frame, Math.max(state.cutoffs[0] || 0, state.cutoffs[frame.frameId] || 0))
  ));
  for (const [i, current] of snapshots.entries()) {
    if (!current?.videos?.length) continue;
    const frame = frames[i];
    result.hasVideo = true;
    const entries = state.entries.filter(e => e.frameId === frame.frameId
      && (!e.documentId || !frame.documentId || e.documentId === frame.documentId));
    const observed = new Map(entries.map(e => [e.url, e]));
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
      if (!item) {
        if (!video.url || video.url.startsWith('blob:')) unknown.push(video);
        continue;
      }
      const fallback = current.title || '网页视频';
      const title = video.title || (current.videos.length === 1 ? fallback : displayName(item.url, fallback));
      add(item, title, video, videoRank(video) + 200);
    }
    // Network-only playlists cannot be reliably assigned to individual videos. Keep them
    // as options in the same frame with an opaque player. Never bind them to a page button.
    if (!unknown.length || current.videos.some(v => v.protected)) continue;
    const sole = unknown.length === 1 ? unknown[0] : null;
    const fromNetwork = entries.filter(e => e.kind === 'hls');
    const distinct = new Map(fromNetwork.map(item => [item.url, item]));
    for (const observation of current.playlists || []) {
      const item = classify(typeof observation === 'string' ? observation : observation.url, '');
      if (item?.kind !== 'hls') continue;
      const timeStamp = Math.max(observation.timeStamp || 0, distinct.get(item.url)?.timeStamp || 0);
      distinct.set(item.url, {...item, timeStamp});
    }
    const choices = playlistOptions(distinct).sort((a, b) => b.timeStamp - a.timeStamp);
    for (const [index, {url, ext, kind}] of choices.entries()) {
      const ambiguous = choices.length > 1;
      const title = ambiguous
        ? '来源 ' + (index + 1) + ' · ' + sourceLabel(url)
        : (sole?.title || current.title || '网页视频');
      add({url, ext, kind, ...(ambiguous ? {ambiguous} : {})}, title, null, sole ? videoRank(sole) : 0);
    }
  }
  result.items = [...candidates.values()].sort((a, b) => b.score - a.score)
    .map(({score, ...item}) => item);
  return result;
}
