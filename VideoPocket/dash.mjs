import {httpUrl, readBytes, matchesFragments} from './media-fetch.mjs';
import {muxFmp4} from './mp4-mux.mjs';
import {declaredUrl} from './bili.mjs';

const MiB = 1024 * 1024;
const maxSegments = 50_000;
const maxFile = 4 * 1024 * MiB;
const endUser = text => new Error(text + '，可尝试录制当前标签页。');
const protectedMedia = () => new DOMException('视频标有加密保护，请使用网站提供的离线功能。', 'NotAllowedError');

function nodes(parent, name) {
  const result = [];
  for (let n = parent?.firstChild; n; n = n.nextSibling) {
    if (n.nodeType === 1 && n.localName === name && n.namespaceURI === parent.namespaceURI) result.push(n);
  }
  return result;
}
function attr(node, name) {
  return node?.hasAttribute(name) ? node.getAttribute(name) : undefined;
}
function inherited(chain, name) {
  for (let i = chain.length - 1; i >= 0; i--) {
    const value = attr(chain[i], name);
    if (value !== undefined) return value;
  }
}
function childOverride(chain, name) {
  for (let i = chain.length - 1; i >= 0; i--) {
    const list = nodes(chain[i], name);
    if (list.length) return list;
  }
  return [];
}
function natural(value, min = 0) {
  if (!/^\d+$/.test(value ?? '') || !Number.isSafeInteger(Number(value)) || Number(value) < min) {
    throw endUser('DASH 分段编号或时间超出支持范围');
  }
  return Number(value);
}
function duration(value) {
  if (value === undefined) return undefined;
  const m = /^P(?:(\d+)D)?(?:T(?:(\d+)H)?(?:(\d+)M)?(?:(\d+(?:\.\d+)?)S)?)?$/.exec(value);
  if (!m || !m.slice(1).some(v => v !== undefined)) throw endUser('DASH 时长格式不受支持');
  return Number(m[1] || 0) * 86400 + Number(m[2] || 0) * 3600 + Number(m[3] || 0) * 60 + Number(m[4] || 0);
}
function range(value) {
  if (value === undefined) return undefined;
  const pair = value.split('-');
  if (pair.length !== 2) throw endUser('DASH 字节范围无效');
  const start = natural(pair[0]);
  const end = natural(pair[1], start);
  return {start, end};
}
function resource(url, base, bytes) {
  return {url: httpUrl(url || base, base), range: range(bytes)};
}

function expand(pattern, values) {
  if (!pattern) throw endUser('DASH 模板缺少文件名');
  return pattern.replace(/\$\$|\$([^$]*)\$|\$/g, (token, body) => {
    if (token === '$$') return '$';
    const m = /^(RepresentationID|Number|Time|Bandwidth)(?:%0(\d{1,2})([diuxXo]))?$/.exec(body || '');
    if (!m || values[m[1]] === undefined) throw endUser('DASH 地址模板不受支持');
    const val = values[m[1]];
    if (!m[2]) return String(val);
    if (m[1] === 'RepresentationID') throw endUser('DASH 清晰度编号格式异常');
    const radix = /x/i.test(m[3]) ? 16 : m[3] === 'o' ? 8 : 10;
    let str = natural(val).toString(radix).padStart(Number(m[2]), '0');
    if (m[3] === 'X') str = str.toUpperCase();
    return str;
  });
}

function templateSegments(chain, descriptor) {
  const {base, seconds, timescale, presentationTimeOffset: pto, rep} = descriptor;
  const media = inherited(chain, 'media');
  const start = natural(inherited(chain, 'startNumber') ?? 1);
  const endNumber = inherited(chain, 'endNumber');
  const last = endNumber === undefined ? Infinity : natural(endNumber, start);
  const values = {RepresentationID: attr(rep, 'id'), Bandwidth: attr(rep, 'bandwidth')};
  const initialization = inherited(chain, 'initialization');
  const init = initialization ? resource(expand(initialization, values), base) : descriptor.init;
  if (!init) throw endUser('DASH 视频缺少初始化文件');
  const fragments = [];
  const append = time => {
    const number = start + fragments.length;
    if (!Number.isSafeInteger(time) || !Number.isSafeInteger(number) || fragments.length >= maxSegments) {
      throw endUser('DASH 分段数量或时间超出支持范围');
    }
    fragments.push(resource(expand(media, {...values, Time: time, Number: number}), base));
  };
  const timeline = childOverride(chain, 'SegmentTimeline')[0];
  if (timeline) {
    const points = nodes(timeline, 'S');
    let time = 0;
    for (let i = 0; i < points.length; i++) {
      const s = points[i];
      const explicit = attr(s, 't');
      if (explicit !== undefined) time = natural(explicit, time);
      const step = natural(attr(s, 'd'), 1);
      const repeat = attr(s, 'r') ?? '0';
      let count;
      if (repeat === '-1') {
        const next = points[i + 1];
        const bound = next ? natural(attr(next, 't')) : (seconds === undefined ? NaN : pto + seconds * timescale);
        count = Math.ceil((bound - time) / step);
        if ((!Number.isSafeInteger(count) || count < 1) && Number.isFinite(last) && !next) count = last - start - fragments.length + 1;
      } else count = natural(repeat) + 1;
      count = Math.min(count, last - start - fragments.length + 1);
      if (!Number.isSafeInteger(count) || count < 0 || count > maxSegments - fragments.length) throw endUser('DASH 时间线超出范围');
      for (let n = 0; n < count; n++, time += step) append(time);
    }
  } else {
    const step = natural(inherited(chain, 'duration'), 1);
    const byTime = seconds === undefined ? Infinity : Math.ceil(seconds * timescale / step - 1e-9);
    const count = Math.min(byTime, last - start + 1);
    if (!Number.isSafeInteger(count) || count < 1 || count > maxSegments) throw endUser('DASH 清单缺少有限的分段数量');
    for (let i = 0; i < count; i++) append(i * step);
  }
  return {init, fragments};
}

function address(candidate, manifest, seconds) {
  let base = manifest;
  let type = '';
  let chain = [];
  let explicitBase = false;
  for (const level of candidate.levels) {
    const baseTag = nodes(level, 'BaseURL')[0];
    if (baseTag?.textContent.trim()) {
      base = httpUrl(baseTag.textContent.trim(), base);
      explicitBase = true;
    }
    for (const name of ['SegmentTemplate', 'SegmentList', 'SegmentBase']) {
      const node = nodes(level, name)[0];
      if (!node) continue;
      if (type !== name) chain = [];
      type = name;
      chain.push(node);
    }
  }
  const timescale = natural(inherited(chain, 'timescale') ?? 1, 1);
  const presentationTimeOffset = natural(inherited(chain, 'presentationTimeOffset') ?? 0);
  const initTag = childOverride(chain, 'Initialization')[0];
  const init = initTag && resource(attr(initTag, 'sourceURL'), base, attr(initTag, 'range'));
  const descriptor = {base, init, timescale, presentationTimeOffset, seconds, rep: candidate.levels.at(-1)};
  let plan;
  if (type === 'SegmentTemplate') plan = templateSegments(chain, descriptor);
  else if (type === 'SegmentList') {
    const urls = childOverride(chain, 'SegmentURL');
    if (!init || !urls.length || urls.length > maxSegments) throw endUser('DASH 分段列表不完整');
    plan = {init, fragments: urls.map(n => resource(attr(n, 'media'), base, attr(n, 'mediaRange')))};
  } else if (explicitBase) {
    const index = childOverride(chain, 'RepresentationIndex')[0];
    if (index && attr(index, 'sourceURL')) throw endUser('DASH 使用独立的索引文件');
    plan = {base, init, index: range(attr(index, 'range') ?? inherited(chain, 'indexRange'))};
  } else throw endUser('DASH 表示层缺少媒体地址');
  return {...plan, presentationTimeOffset, presentationTimescale: timescale};
}

function parseManifest(bytes) {
  const xml = new TextDecoder().decode(bytes);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw endUser('DASH 清单含有外部文档声明');
  const doc = new DOMParser().parseFromString(xml, 'application/xml');
  const root = doc.documentElement;
  if (root?.localName !== 'MPD' || doc.getElementsByTagName('parsererror').length) throw endUser('网站返回的内容不是有效的 DASH 清单');
  const signaledProtection = doc.getElementsByTagNameNS('*', 'ContentProtection').length > 0;
  if (attr(root, 'type') && attr(root, 'type') !== 'static') {
    if (signaledProtection) throw protectedMedia();
    throw endUser('此 DASH 视频是直播');
  }
  const periods = nodes(root, 'Period');
  if (periods.length !== 1) {
    if (signaledProtection) throw protectedMedia();
    throw endUser('暂时无法合并含多个时段的 DASH 视频');
  }
  const period = periods[0];
  const linked = [period, ...nodes(period, 'AdaptationSet')].some(n => n.hasAttributeNS('http://www.w3.org/1999/xlink', 'href'));
  if (linked) throw signaledProtection ? protectedMedia() : endUser('DASH 清单使用了外部时段或音视频轨道');
  const total = duration(attr(root, 'mediaPresentationDuration'));
  const seconds = duration(attr(period, 'duration')) ?? (total === undefined ? undefined : total - (duration(attr(period, 'start')) || 0));
  const candidates = {video: [], audio: []};
  for (const group of nodes(period, 'AdaptationSet')) {
    if (nodes(group, 'EssentialProperty').some(n => /trickmode/i.test(attr(n, 'schemeIdUri') || ''))) continue;
    const primary = nodes(group, 'Role').some(n => attr(n, 'value') === 'main');
    for (const rep of nodes(group, 'Representation')) {
      const levels = [root, period, group, rep];
      const mime = (inherited(levels, 'mimeType') || '').toLowerCase();
      const codecs = (inherited(levels, 'codecs') || '').toLowerCase();
      const family = mime.split('/')[0];
      const kind = inherited(levels, 'contentType') || (
        family === 'video' || family === 'audio' ? family :
          /(?:avc|hev|hvc|av01|vp09|dvhe|mp4v)/.test(codecs) ? 'video' :
            /(?:mp4a|ac-3|ec-3|opus|flac)/.test(codecs) ? 'audio' : ''
      );
      if (!Object.hasOwn(candidates, kind)) continue;
      const locked = levels.some(level => nodes(level, 'ContentProtection').length);
      candidates[kind].push({
        levels, locked, primary, supported: !mime || mime.endsWith('/mp4'),
        pixels: Number(inherited(levels, 'height') || 0) * Number(inherited(levels, 'width') || 0),
        bitrate: Number(inherited(levels, 'bandwidth') || 0)
      });
      if (candidates[kind].length > 512) throw endUser('DASH 视频轨道数量超出范围');
    }
  }
  for (const list of Object.values(candidates)) {
    list.sort((a,b) => Number(b.primary) - Number(a.primary) || b.pixels - a.pixels || b.bitrate - a.bitrate);
  }
  return {candidates, seconds};
}

// Return bounded top-level box spans. SIDX offsets are measured from the end
// of its own box, even when indexRange starts before the box.
function* boxes(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let pos = 0;
  while (pos < bytes.length) {
    if (pos + 8 > bytes.length) throw endUser('DASH MP4 结构不完整');
    let size = view.getUint32(pos), header = 8;
    if (size === 1) {
      if (pos + 16 > bytes.length) throw endUser('DASH MP4 长度无效');
      size = Number(view.getBigUint64(pos + 8)); header = 16;
    }
    if (size === 0) size = bytes.length - pos;
    if (size < header || size > bytes.length - pos) throw endUser('DASH MP4 长度无效');
    const type = String.fromCharCode(...bytes.subarray(pos + 4, pos + 8));
    yield {type, pos, end: pos + size, data: bytes.subarray(pos + header, pos + size)};
    pos += size;
  }
}
function* boxData(bytes, type) {
  for (const b of boxes(bytes)) if (b.type === type) yield b.data;
}
function trackKinds(init) {
  const result = new Set();
  for (const moov of boxData(init, 'moov')) for (const trak of boxData(moov, 'trak')) {
    for (const mdia of boxData(trak, 'mdia')) for (const h of boxData(mdia, 'hdlr')) {
      result.add(String.fromCharCode(...h.subarray(8, 12)));
    }
  }
  return result;
}
function indexFragments(bytes, base, start) {
  const box = [...boxes(bytes)].find(b => b.type === 'sidx');
  if (!box || box.data.length < 24) throw endUser('DASH 视频缺少有效的分段索引');
  const d = new DataView(box.data.buffer, box.data.byteOffset, box.data.byteLength);
  const version = d.getUint8(0);
  if (version > 1 || (version === 1 && d.byteLength < 32)) throw endUser('DASH 索引版本不受支持');
  let pos = version === 1 ? 28 : 20;
  const skip = version === 1 ? Number(d.getBigUint64(20)) : d.getUint32(16);
  let first = start + box.end + skip;
  const count = d.getUint16(pos + 2);
  pos += 4;
  if (!count || count > maxSegments || pos + 12 * count > d.byteLength) throw endUser('DASH 分段索引长度无效');
  const list = [];
  for (let i = 0; i < count; i++, pos += 12) {
    const size = d.getUint32(pos);
    if (!size || size >= 0x80000000 || !Number.isSafeInteger(first + size)) throw endUser('DASH 包含多级索引或无效位置');
    list.push({url: base, range: {start: first, end: first + size - 1}});
    first += size;
  }
  return list;
}

async function prepare(plan, read) {
  let {init, fragments} = plan;
  if (plan.index) {
    const r = plan.index;
    const index = await read({url: plan.base, range: r}, 4 * MiB);
    fragments = indexFragments(index, plan.base, r.start);
    if (!init && r.start) init = {url: plan.base, range: {start: 0, end: r.start - 1}};
    if (!init) throw endUser('DASH 索引缺少初始化信息');
  } else if (!fragments) {
    const all = await read({url: plan.base}, 128 * MiB);
    let first;
    for (const b of boxes(all)) if (b.type === 'moof') { first = b.pos; break; }
    if (first === undefined) throw endUser('该 DASH 地址未提供分片 MP4');
    const initBytes = init ? await read(init, 16 * MiB) : all.subarray(0, first);
    return {...plan, init: initBytes, fragments: [all.subarray(first)], kinds: trackKinds(initBytes)};
  }
  if (!fragments?.length || !init) throw endUser('DASH 视频分段不完整');
  const initBytes = await read(init, 16 * MiB);
  return {...plan, init: initBytes, fragments, kinds: trackKinds(initBytes)};
}

function mediaReader(signal, credentialOrigin, readPage, allow) {
  let transferred = 0;
  return async (r, limit) => {
    signal?.throwIfAborted();
    if(allow && !allow(r.url))throw new Error('音视频轨道没有指向同一个 Reddit 视频。');
    const budget = Math.min(limit, maxFile - transferred);
    if (budget <= 0 || (r.range && r.range.end - r.range.start + 1 > budget)) throw endUser('DASH 视频或单个分段过大');
    const data = readPage ? await readPage(r,budget) :
      (await readBytes(r.url, {signal, credentialOrigin, range: r.range, limit: budget,exactPublicUrl:!!allow})).bytes;
    signal?.throwIfAborted();
    if (!(data instanceof Uint8Array) || !data.length || data.length > budget ||
        (r.range && data.length !== r.range.end-r.range.start+1)) throw endUser('DASH 文件数据不完整');
    transferred += data.length;
    if (transferred > maxFile) throw endUser('DASH 视频过大');
    return data;
  };
}

export async function saveDash(url, {signal, onProgress, anonymous = false,redditTrack} = {}) {
  const selected = httpUrl(url);
  const credentialOrigin = anonymous ? null : new URL(selected).origin;
  const track=redditTrack && new URL(redditTrack),folder=track && new URL('.',track);
  if(track && (!/^https:\/\/v\.redd\.it\/[a-z0-9]{5,32}\/DASH_\d{2,4}\.mp4$/.test(track.href) || selected!==folder.href+'DASHPlaylist.mpd'))throw Error('Reddit 视频与播放清单不匹配。');
  const allow=track && (raw=>{
    const u=new URL(raw);
    return !u.username && !u.password && !u.hash && new URL('.',u).href===folder.href && /^DASH_[\w.-]+\.mp4$/i.test(u.pathname.split('/').pop());
  });
  let manifest;
  try{manifest=await readBytes(selected,{signal,credentialOrigin,limit:4*MiB,exactPublicUrl:!!track});}
  catch(e){
    signal?.throwIfAborted();
    if(track && (e instanceof TypeError || /HTTP (?:404|410|5\d\d)\b/.test(e.message)))throw Object.assign(Error('Reddit 音轨清单暂不可用。'),{name:'RedditManifestUnavailable'});
    throw e;
  }
  const {bytes,finalUrl}=manifest;
  const {candidates, seconds} = parseManifest(bytes);
  const read = mediaReader(signal, credentialOrigin,undefined,allow);
  async function choose(kind) {
    let list = candidates[kind];
    if(track && kind==='video'){
      list=list.filter(c=>{
        try{const spec=address(c,finalUrl,seconds);return spec.base===track.href && (!spec.init || spec.init.url===track.href);}catch{return false;}
      });
      if(!list.length){
        if([...candidates.video,...candidates.audio].some(c=>c.locked))throw protectedMedia();
        throw Object.assign(Error('Reddit 播放清单没有列出选中的画面文件。'),{name:'RedditTrackUnlisted'});
      }
      if(list.length!==1)throw Error('Reddit 播放清单无法唯一确认选中的画面。');
    }
    let firstError;
    let attempts = 0;
    for (const item of list) {
      if (item.locked || !item.supported) continue;
      if (++attempts > 12) break;
      try {
        const plan = await prepare(address(item, finalUrl, seconds), read);
        if (!plan.kinds.has(kind === 'video' ? 'vide' : 'soun')) throw endUser('DASH 清单和实际音视频轨道不一致');
        if (kind === 'audio' && plan.kinds.has('vide')) throw endUser('独立音频轨道包含额外画面');
        return {...plan, kind: plan.kinds.has('vide') && plan.kinds.has('soun') ? 'muxed' : kind};
      } catch (err) {
        signal?.throwIfAborted();
        firstError ??= err;
      }
    }
    if (list.some(item => item.locked)) throw protectedMedia();
    throw firstError || endUser(kind === 'video' ? '未找到可保存的 MP4 视频轨道' : '未找到可合并的 MP4 声音轨道');
  }
  const tracks = [await choose('video')];
  if (tracks[0].kind !== 'muxed' && candidates.audio.length) tracks.push(await choose('audio'));
  return mergeTracks(tracks, read, signal, onProgress);
}

// A player-declared pair has no originating MPD. Public CDN requests always
// omit ambient credentials, including on redirects (credentialOrigin is null).
export async function canReadDeclaredPair(pair, {signal} = {}) {
  const timeout = AbortSignal.timeout(4000);
  const scoped = signal ? AbortSignal.any([signal,timeout]) : timeout;
  const limit = 256 * 1024;
  try {
    for (const kind of ['video','audio']) {
      const r = pair?.[kind];
      const url = declaredUrl(r?.url);
      const range = r.init;
      if (!range || range.start !== 0 || !Number.isSafeInteger(range.end) || range.end < 7 || range.end >= limit) return false;
      const {bytes} = await readBytes(url, {signal:scoped, credentialOrigin:null, range, limit});
      const kinds = trackKinds(bytes);
      if (!kinds.has(kind === 'video' ? 'vide' : 'soun') || kinds.has(kind === 'video' ? 'soun' : 'vide')) return false;
    }
    return true;
  } catch { return false; }
}

export async function saveDeclaredPair(pair, {signal, onProgress, readPage} = {}) {
  const read = mediaReader(signal, null, readPage);
  const tracks = [];
  for (const kind of ['video','audio']) {
    const track = pair?.[kind];
    const base = declaredUrl(track?.url);
    const {init,index} = track;
    const valid = (r, limit) => r && Number.isSafeInteger(r.start) && Number.isSafeInteger(r.end) &&
      r.start >= 0 && r.end >= r.start && r.end - r.start + 1 <= limit;
    if (!valid(init,16*MiB) || !valid(index,4*MiB) || init.start !== 0 || init.end >= index.start) throw endUser('播放器提供的分段索引无效');
    const plan = await prepare({base,index,init:{url:base,range:init},presentationTimeOffset:0,presentationTimescale:1}, read);
    if (!plan.kinds.has(kind === 'video' ? 'vide' : 'soun') || plan.kinds.has(kind === 'video' ? 'soun' : 'vide')) {
      throw endUser('播放器提供的音视频轨道与文件不一致');
    }
    tracks.push({...plan,kind});
  }
  return mergeTracks(tracks, read, signal, onProgress);
}

async function mergeTracks(tracks, read, signal, onProgress) {
  const total = tracks.reduce((n, t) => n + t.fragments.length, 0);
  let done = 0;
  onProgress?.({done, total});
  async function* fragments(list) {
    for (const part of list) {
      signal?.throwIfAborted();
      const data = part instanceof Uint8Array ? part : await read(part, 128 * MiB);
      onProgress?.({done: ++done, total});
      yield data;
    }
  }
  const blob = await muxFmp4(tracks.map(t => ({
    kind: t.kind, init: t.init, fragments: fragments(t.fragments),
    presentationTimeOffset: t.presentationTimeOffset, presentationTimescale: t.presentationTimescale
  })));
  signal?.throwIfAborted();
  return {blob, ext: 'mp4'};
}

export async function matchDashEvidence(url, evidence, playerSeconds, signal, ranges = new Map()) {
  if (!(playerSeconds > 0) || !Number.isFinite(playerSeconds)) return false;
  const selected = httpUrl(url);
  const {bytes, finalUrl} = await readBytes(selected, {
    signal, limit: 4 * MiB, credentialOrigin: new URL(selected).origin
  });
  const {candidates, seconds} = parseManifest(bytes);
  if (candidates.video.length && candidates.video.every(item => item.locked)) throw protectedMedia();
  if (!seconds || Math.abs(seconds - playerSeconds) > Math.min(3, Math.max(0.6, seconds * 0.01))) return false;
  const indexed = [];
  for (const rep of candidates.video.filter(r => !r.locked && r.supported).slice(0, 12)) {
    let plan;
    try { plan = address(rep, finalUrl, seconds); } catch { continue; }
    if (plan.fragments?.length) {
      if (matchesFragments(plan.fragments, plan.init?.url, evidence, ranges)) return true;
    } else if (plan.index) {
      // Adaptive players often load the index of every quality before playing one.
      // Only a byte span beyond this SIDX can include a referenced video fragment.
      const init = plan.init?.url === plan.base ? plan.init.range : null;
      const observations = (ranges.get(plan.base) || []).filter(r =>
        r.end > plan.index.end && !(init && r.start >= init.start && r.end <= init.end));
      if (observations.length) indexed.push({plan, count: observations.length});
    }
  }
  // Check the rendition that actually transferred media first. Download quality
  // ranking is unrelated to the rendition the player was using at this moment.
  indexed.sort((a,b) => b.count - a.count);
  for (const {plan} of indexed) {
    try {
      const data = await readBytes(plan.base, {
        range: plan.index, signal, limit: 4 * MiB, credentialOrigin: new URL(selected).origin
      });
      const fragments = indexFragments(data.bytes, plan.base, plan.index.start);
      if (matchesFragments(fragments, plan.init?.url, evidence, ranges)) return true;
    } catch {
      signal?.throwIfAborted();
    }
  }
  return false;
}
