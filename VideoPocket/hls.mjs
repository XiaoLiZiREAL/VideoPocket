import {httpUrl, readBytes, readVodPart, matchesFragments} from './media-fetch.mjs';
import {muxFmp4} from './mp4-mux.mjs';
import {isKnownHlsProbeUrl, rejectsStandaloneAvc} from './ts-compatibility.mjs';
import {captureLiveHls, LiveStorageError} from './live-hls.mjs';
import {captureSplitLive} from './split-live.mjs';
import {splitVodTrack} from './split-ts-vod.mjs';

const MiB = 1024 * 1024;
const MAX_PLAYLIST = 4 * MiB;
const MAX_SEGMENT = 128 * MiB;
const MAX_OUTPUT = 4 * 1024 * MiB;
const MAX_SEGMENTS = 50_000;

function unsupported(message) {
  return new Error(message + '，可尝试录制当前标签页。');
}

function protectedMedia() {
  return new DOMException('视频标有加密保护，请使用网站提供的离线功能。', 'NotAllowedError');
}

function incompatible() {
  return new DOMException('这个视频的分段需要网页播放器处理，请打开视频口袋录制当前播放的画面。', 'IncompatibleMediaError');
}

// These CDN endpoints have returned standard-looking TS playlists whose raw
// AVC elementary streams cannot be decoded by the browser. The hostname only
// opts into a small probe; it is never evidence of incompatibility by itself.
const compatibilityChecks = new Map();
const providerManifestChecks = new Map();

async function readTsPrefix(url,range,signal) {
  const response=await fetch(url,{
    credentials:'omit',redirect:'error',signal,headers:{Range:'bytes='+range.start+'-'+range.end}
  });
  let limit=range.end-range.start+1;
  if(response.status===206) {
    const cr=/^bytes (\d+)-(\d+)\/(\d+)$/i.exec(response.headers.get('Content-Range')||'');
    const start=Number(cr?.[1]),end=Number(cr?.[2]),total=Number(cr?.[3]);
    if(!cr || start!==range.start || end<start || end>=total || end>range.end || (end!==range.end && end!==total-1)) {
      await response.body?.cancel(); return null;
    }
    limit=end-start+1;
  } else if(response.status!==200 || range.start!==0) {
    // Never re-read a huge single-file resource just to reach a far offset.
    await response.body?.cancel(); return null;
  }
  if(!response.body)return null;
  const out=new Uint8Array(limit),reader=response.body.getReader();
  let count=0;
  try {
    while(count<limit) {
      const {value,done}=await reader.read();
      if(done)break;
      const part=value.subarray(0,limit-count);out.set(part,count);count+=part.length;
    }
  } finally {await reader.cancel().catch(()=>{});}
  return response.status===206 && count!==limit ? null : out.subarray(0,count);
}

async function checkKnownTs(plan, options) {
  const first = plan.segments[0];
  if (plan.init || !first || (!options.cctvPlayer && !isKnownHlsProbeUrl(first.url))) return;
  const start = first.range?.start ?? 0;
  const range = {start, end:Math.min(start + 128 * 1024 - 1, first.range?.end ?? Infinity)};
  const key = [!!options.cctvPlayer,options.credentialOrigin,first.url,start,range.end].join('|');
  let check = compatibilityChecks.get(key);
  if (!check || Date.now()-check.at > 90000) {
    const result = (async () => {
      const bytes = await readTsPrefix(first.url,range,options.signal);
      return bytes ? rejectsStandaloneAvc(bytes,first.url,options.cctvPlayer) : false;
    })().catch(() => false);
    check = {at:Date.now(),result};
    if (compatibilityChecks.size >= 24) compatibilityChecks.delete(compatibilityChecks.keys().next().value);
    compatibilityChecks.set(key,check);
  }
  if (await check.result) throw incompatible();
}

// Quoted attribute values (notably CODECS and signed URIs) can contain commas.
function attributes(line) {
  const result = Object.create(null);
  const source = line.slice(line.indexOf(':') + 1);
  const pattern = /\s*([A-Z0-9-]+)\s*=\s*(?:"([^"]*)"|([^,]*?))\s*(?:,|$)/gy;
  let next = 0;
  while (next < source.length) {
    const match = pattern.exec(source);
    if (!match || Object.hasOwn(result, match[1])) throw unsupported('播放列表属性格式异常');
    result[match[1]] = match[2] ?? match[3];
    next = pattern.lastIndex;
  }
  return result;
}

function byteRange(spec, url, previous) {
  if (!spec) return null;
  const match = /^(\d+)(?:@(\d+))?$/.exec(spec);
  if (!match) throw unsupported('分段字节范围格式异常');
  const length = Number(match[1]);
  const start = match[2] === undefined
    ? (previous?.url === url && previous.range ? previous.range.end + 1 : NaN)
    : Number(match[2]);
  const end = start + length - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || length < 1 || length > MAX_SEGMENT) {
    throw unsupported('分段字节范围超出支持范围');
  }
  return { start, end };
}

function variants(lines, base) {
  const media = lines.filter(line => line.startsWith('#EXT-X-MEDIA:')).map(attributes);
  const choices = [];
  for (let i = 0; i < lines.length; i++) {
    if (!lines[i].startsWith('#EXT-X-STREAM-INF:')) continue;
    const info = attributes(lines[i]);
    const uri = lines[i + 1];
    if (!uri || uri.startsWith('#')) throw unsupported('清晰度列表缺少视频地址');
    let audioUrl;
    if (info.AUDIO) {
      const group = media.filter(m => m.TYPE === 'AUDIO' && m['GROUP-ID'] === info.AUDIO);
      if (!group.length) continue;
      const audio = group.find(m => m.DEFAULT === 'YES') || group.find(m => m.AUTOSELECT === 'YES') || group[0];
      if (audio.URI) audioUrl = httpUrl(audio.URI, base);
    }
    const codecs = (info.CODECS || '').toLowerCase();
    const hasAudio = /(?:mp4a|ac-3|ec-3|opus|flac|alac|aac|mp3)/.test(codecs);
    const hasVideo = /(?:avc|hev|hvc|av01|vp0?9|dv[ah]|theora)/.test(codecs);
    if (hasAudio && !hasVideo && !info.RESOLUTION) continue;
    const resolution = /^(\d+)x(\d+)$/.exec(info.RESOLUTION || '');
    choices.push({
      url: httpUrl(uri, base), audioUrl, codecs,
      width:resolution?Number(resolution[1]):0,height:resolution?Number(resolution[2]):0,
      likelySilent: hasVideo && !hasAudio && !info.AUDIO,
      pixels: resolution ? Number(resolution[1]) * Number(resolution[2]) : 0,
      bitrate: Number(info['AVERAGE-BANDWIDTH'] || info.BANDWIDTH) || 0
    });
  }
  if (!choices.length) throw unsupported('该播放列表使用独立音轨或只含音频');
  choices.sort((a, b) => Number(a.likelySilent) - Number(b.likelySilent) ||
    b.pixels - a.pixels || b.bitrate - a.bitrate);
  const declaresSilentVideo = choices.every(choice => choice.likelySilent) && !media.some(m => m.TYPE === 'AUDIO');
  return choices.map(choice => ({...choice,allowSilent: declaresSilentVideo}));
}

export function xHigherPair(item,text){
  if(!item?.width || !item.height || !item.hlsUrl || !item.url || typeof text!=='string')return null;
  const origin='https://video.twimg.com',mp4=new URL(item.url),master=new URL(item.hlsUrl);
  const prefix=/^\/(?:amplify_video|ext_tw_video)\/\d{1,22}\/(?:pu\/)?/.exec(mp4.pathname)?.[0];
  if(!prefix || mp4.origin!==origin || master.origin!==origin || mp4.username || mp4.password || master.username || master.password ||
     !mp4.pathname.startsWith(prefix+'vid/') || !master.pathname.startsWith(prefix+'pl/'))return null;
  const lines=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if(lines[0]!=='#EXTM3U' || lines.some(l=>/^#EXT-X-(?:SESSION-KEY|KEY):/.test(l) || l.includes('{$')))return null;
  const same=url=>{const u=new URL(url);return u.origin===origin && !u.username && !u.password && !u.hash && u.pathname.startsWith(prefix+'pl/') && u.pathname.endsWith('.m3u8');};
  const v=variants(lines,master.href).find(v=>v.width>=item.width && v.height>=item.height && v.pixels>item.width*item.height &&
    v.width<=16384 && v.height<=16384 && /(?:^|,)\s*avc1\./.test(v.codecs) && /(?:^|,)\s*mp4a\./.test(v.codecs) &&
    v.audioUrl && same(v.audioUrl) && same(v.url) && v.audioUrl!==v.url);
  return v?{url:v.url,audioUrl:v.audioUrl,width:v.width,height:v.height,independent:lines.includes('#EXT-X-INDEPENDENT-SEGMENTS')}:null;
}
export async function inspectXQuality(item){
  if(!item?.width || !item.height || !item.hlsUrl)return null;
  try{
    const {bytes}=await readBytes(item.hlsUrl,{exactPublicUrl:true,signal:AbortSignal.timeout(5000),limit:192*1024});
    return xHigherPair(item,new TextDecoder().decode(bytes));
  }catch{return null;}
}
// For a verified playing VOD, keep the selected HLS route unless all
// advertised renditions fit the official file. Unknown quality stays on HLS.
export function xMasterFitsFile(text,item){
  if(!item?.width || !item.height || !item.bitrate || !item.hlsUrl || typeof text!=='string')return false;
  const lines=text.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  if(lines[0]!=='#EXTM3U' || lines.some(l=>/^#EXT-X-(?:KEY|SESSION-KEY):/.test(l) || l.includes('{$')))return false;
  try{
    const infos=lines.filter(l=>l.startsWith('#EXT-X-STREAM-INF:')).map(attributes);
    const all=variants(lines,item.hlsUrl);
    return infos.length===all.length && infos.every(i=>/^\d+x\d+$/.test(i.RESOLUTION) &&
      (!i['FRAME-RATE'] || Number(i['FRAME-RATE'])>0 && Number(i['FRAME-RATE'])<=30) &&
      (!i['VIDEO-RANGE'] || i['VIDEO-RANGE']==='SDR') && /(?:^|,)\s*avc1\./i.test(i.CODECS || '')) &&
      all.every(v=>v.width>0 && v.height>0 && v.width<=item.width && v.height<=item.height &&
        v.bitrate>0 && v.bitrate<=item.bitrate);
  }catch{return false;}
}
export async function checkPlayingXFile(item,signal){
  const {bytes}=await readBytes(item.hlsUrl,{exactPublicUrl:true,signal,limit:192*1024});
  return xMasterFitsFile(new TextDecoder().decode(bytes),item);
}
export async function saveXHigherPair(pair,options){
  return downloadPair(pair.url,pair.audioUrl,{...options,credentialOrigin:null,finishSignal:undefined,independent:pair.independent});
}

function sameResource(a, b) {
  return a?.url === b?.url && a?.range?.start === b?.range?.start && a?.range?.end === b?.range?.end;
}

function mediaPlan(lines, base) {
  if (!lines.includes('#EXT-X-ENDLIST')) throw unsupported('这种音画分离的直播需要录制标签页');
  return segmentPlan(lines, base, false);
}

function liveWindow(lines, base) {
  return segmentPlan(lines, base, true);
}

function initialLiveWindow(list, edge) {
  const window = liveWindow(list.lines,list.finalUrl);
  if (!edge) return window;
  const index = edge.sequence - window.sequence;
  if (index < 0) {
    const first = window.segments[0];
    if (first.discontinuity !== edge.segment.discontinuity || !sameResource(first.init,edge.segment.init)) {
      throw unsupported('点击后直播源已切换，请重新选择');
    }
    window.startIndex = 0;
    window.startWarning = '最早的直播分段已过期，已从仍可读取的位置开始保存。';
    return window;
  }
  const segment = window.segments[index];
  if (!segment || !sameResource(segment,edge.segment) || segment.discontinuity !== edge.segment.discontinuity ||
      !sameResource(segment.init,edge.segment.init)) throw unsupported('点击后直播源已切换，请重新选择');
  window.startIndex = index;
  return window;
}

function segmentPlan(lines, base, live) {
  const numberTag = (tag, fallback) => {
    const matches = lines.filter(line => line.startsWith(tag));
    if (!matches.length) return fallback;
    const value = matches[0].slice(tag.length);
    if (matches.length !== 1 || !/^\d+$/.test(value) || !Number.isSafeInteger(Number(value))) {
      throw unsupported('直播序号或时长格式异常');
    }
    return Number(value);
  };
  const sequence = live ? numberTag('#EXT-X-MEDIA-SEQUENCE:', 0) : 0;
  const targetDuration = live ? numberTag('#EXT-X-TARGETDURATION:', 0) : 0;
  let discontinuity = live ? numberTag('#EXT-X-DISCONTINUITY-SEQUENCE:', 0) : 0;
  if (live && (!targetDuration || lines.some(line => line.startsWith('#EXT-X-SKIP:')))) {
    throw unsupported('直播缺少完整的分段列表或目标时长');
  }
  let gap = false;
  let programTime;
  let seconds = 0;
  let init = null;
  let pendingRange = null;
  let pendingSegment = false;
  let duration = 0;
  const segments = [];
  for (const line of lines) {
    if (line === '#EXT-X-I-FRAMES-ONLY' || (!live && (line === '#EXT-X-GAP' ||
        (line === '#EXT-X-DISCONTINUITY' && segments.length)))) {
      throw unsupported('该播放列表含有缺失分段、预览帧或时间线切换');
    }
    if (line === '#EXT-X-DISCONTINUITY') {discontinuity++; programTime = undefined;}
    if (live && line.startsWith('#EXT-X-PROGRAM-DATE-TIME:')) {
      programTime = Date.parse(line.slice('#EXT-X-PROGRAM-DATE-TIME:'.length));
      if (!Number.isFinite(programTime)) throw unsupported('直播节目时钟无效');
    }
    if (line === '#EXT-X-GAP') gap = true;
    if (line.startsWith('#EXT-X-MAP:')) {
      const map = attributes(line);
      if (!map.URI) throw unsupported('播放列表缺少初始化分段地址');
      const url = httpUrl(map.URI, base);
      const next = { url, range: byteRange(map.BYTERANGE, url, init) };
      if (!live && segments.length && !sameResource(init, next)) throw unsupported('视频中途切换了初始化分段');
      init = next;
    } else if (line.startsWith('#EXT-X-BYTERANGE:')) {
      pendingRange = line.slice('#EXT-X-BYTERANGE:'.length);
    } else if (line.startsWith('#EXTINF:')) {
      if (pendingSegment) throw unsupported('播放列表中缺少视频分段');
      seconds = Number(line.slice(8).split(',')[0]);
      if (!Number.isFinite(seconds) || seconds < 0) throw unsupported('播放列表中的视频时长无效');
      duration += seconds;
      pendingSegment = true;
    } else if (!line.startsWith('#')) {
      if (!pendingSegment) throw unsupported('视频分段格式不受支持');
      const url = httpUrl(line, base);
      const range = byteRange(pendingRange, url, segments.at(-1));
      segments.push(live ? {url, range, seconds, init, discontinuity, gap, programTime} : {url, range});
      if (programTime !== undefined) programTime += seconds * 1000;
      gap = false;
      if (segments.length > MAX_SEGMENTS) throw unsupported('播放列表分段过多');
      pendingRange = null;
      pendingSegment = false;
    }
  }
  if (!segments.length || pendingSegment || pendingRange !== null) throw unsupported('播放列表中的视频分段不完整');
  if (!Number.isSafeInteger(sequence + segments.length) || !Number.isSafeInteger(discontinuity)) throw unsupported('分段序号过大');
  return {init, segments, duration, targetDuration, sequence, ended:lines.includes('#EXT-X-ENDLIST')};
}

// Definitions belong to one playlist. A child must IMPORT values explicitly.
// Bound expansion before allocating strings containing repeated long values.
function expandPlaylist(lines, parentVariables) {
  const variables = new Map();
  if (!lines.some(line => line.startsWith('#EXT-X-DEFINE:') || line.includes('{$'))) {
    return {lines, variables};
  }
  let remaining = MAX_PLAYLIST;
  function expand(value) {
    const pieces = [];
    let start = 0;
    for (const match of value.matchAll(/\{\$([a-zA-Z0-9_-]+)\}/g)) {
      const replacement = variables.get(match[1]);
      if (replacement === undefined) throw unsupported('播放列表引用了未定义的地址变量');
      remaining -= Math.max(0, replacement.length - match[0].length);
      if (remaining < 0) throw unsupported('展开后的播放列表过大');
      pieces.push(value.slice(start, match.index), replacement);
      start = match.index + match[0].length;
    }
    return start ? pieces.join('') + value.slice(start) : value;
  }
  const expanded = lines.map(line => {
    remaining -= line.length;
    if (remaining < 0) throw unsupported('展开后的播放列表过大');
    if (line.startsWith('#EXT-X-DEFINE:')) {
      const info = attributes(line);
      const name = info.IMPORT ?? info.NAME ?? info.QUERYPARAM;
      if (!/^[a-zA-Z0-9_-]+$/.test(name ?? '') || variables.has(name) || variables.size >= 256 ||
          [info.IMPORT,info.NAME,info.QUERYPARAM].filter(v => v !== undefined).length !== 1) {
        throw unsupported('播放列表变量声明不受支持');
      }
      // Do not copy request query parameters into new addresses.
      if (info.QUERYPARAM !== undefined) {variables.set(name, undefined); return line;}
      const value = info.IMPORT !== undefined ? parentVariables?.get(name) :
        (info.VALUE === undefined ? undefined : expand(info.VALUE));
      if (value === undefined || /["\u0000-\u001f\u007f]/.test(value)) throw unsupported('播放列表地址变量无效');
      variables.set(name, value);
      return line;
    }
    if (!line.includes('{$')) return line;
    if (!line.startsWith('#')) return expand(line);
    if (!/^#EXT-X-(?:MEDIA|MAP|STREAM-INF):/.test(line)) return line;
    return line.replace(/"([^"]*)"/g, (_, value) => '"' + expand(value) + '"');
  });
  return {lines: expanded, variables};
}

async function readPlaylist(url, {signal, credentialOrigin, cache, parentVariables},exactPublicUrl=false) {
  const { bytes, finalUrl } = await readBytes(url, {signal, limit: MAX_PLAYLIST, credentialOrigin, cache,exactPublicUrl});
  const lines = new TextDecoder().decode(bytes).split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U') throw unsupported('网站返回的内容不是 HLS 播放列表');
  if (lines.some(line => line.startsWith('#EXT-X-SESSION-KEY:') ||
      (line.startsWith('#EXT-X-KEY:') && attributes(line).METHOD !== 'NONE'))) {
    throw protectedMedia();
  }
  return {...expandPlaylist(lines, parentVariables), finalUrl};
}

function checkReplayDuration(plan,expected){
  if(expected!==undefined && Math.abs(plan.duration-expected)>Math.min(2,Math.max(.25,expected*.01)))
    throw unsupported('下载清单和这场回放的时长不一致，请刷新回放后重试。');
  return plan;
}

async function downloadPair(videoUrl, audioUrl, options) {
  const urls = [videoUrl,audioUrl];
  const edges = urls.map(url => options.liveEdges?.find(edge => edge.playlist === url));
  const lists = [];
  for (const url of urls) {
    const list = await readPlaylist(url,options);
    lists.push(list);
  }
  if (edges.some(Boolean) || lists.some(list => !list.lines.includes('#EXT-X-ENDLIST'))) {
    if(options.vodOnly)throw unsupported('播放列表已变为直播，请回到当前视频重新选择');
    if (lists.some(list => !list.lines.some(line => line.startsWith('#EXT-X-MAP:')))) {
      throw unsupported('这种独立音轨的直播采用了其他分段格式');
    }
    if (!options.finishSignal) throw unsupported('直播需要从直播保存入口开始');
    const windows = lists.map((list,i) => initialLiveWindow(list,edges[i]));
    return captureSplitLive(windows,{
      ...options, independent:options.independent || lists[0].lines.includes('#EXT-X-INDEPENDENT-SEGMENTS'),
      async read(resource,signal) {
        const {bytes} = await readBytes(resource.url,{signal,range:resource.range,limit:MAX_SEGMENT,
          credentialOrigin:options.credentialOrigin});
        return bytes;
      },
      async refresh(i,signal) {
        const list = await readPlaylist(urls[i],{...options,signal,cache:'no-store'});
        return liveWindow(list.lines,list.finalUrl);
      }
    });
  }
  const plans = [];
  for (const {lines, finalUrl} of lists) {
    const plan = mediaPlan(lines, finalUrl);
    plans.push(checkReplayDuration(plan,options.replayDuration));
  }
  const [video, audio] = plans;
  if (!!video.init !== !!audio.init) throw unsupported('这种独立音轨采用了不同的分段格式');
  const splitTs = !video.init;
  if (Math.abs(video.duration - audio.duration) > 2) throw unsupported('画面和独立音轨的时长不一致');
  const total = video.segments.length + audio.segments.length;
  const control = new AbortController();
  const signal = options.signal ? AbortSignal.any([options.signal,control.signal]) : control.signal;
  const active = new Set();
  let done = 0, size = 0, reserved = 0;
  const read = async resource => {
    // Reserve a maximum size for each outstanding response. Near the output
    // limit wait for earlier reads to release their unused reservations.
    const cap = splitTs ? 32*MiB : MAX_SEGMENT;
    const maximum = resource.range ? resource.range.end - resource.range.start + 1 : cap;
    if (maximum > cap) throw unsupported('独立音画分段过大');
    while (active.size && (active.size >= 3 || MAX_OUTPUT - size - reserved < maximum)) {
      await Promise.race(active);
    }
    signal.throwIfAborted();
    const limit = Math.min(maximum,MAX_OUTPUT-size-reserved);
    if (!limit) throw unsupported('视频超过分段合并的容量上限');
    reserved += limit;
    const request = readVodPart(resource.url, {
      signal, credentialOrigin:options.credentialOrigin, range:resource.range, limit
    });
    active.add(request);
    try {
      const {bytes} = await request;
      size += bytes.length;
      return bytes;
    } catch (error) {
      control.abort(error);
      throw error;
    } finally {
      active.delete(request);
      reserved -= limit;
    }
  };
  async function* fragments(plan) {
    const pending = [];
    let next = 0;
    while (pending.length || next < plan.segments.length) {
      // Each track has at most two queued results, even if the other track
      // is stalled. Observe rejection immediately, then yield in source order.
      while (pending.length < 2 && next < plan.segments.length) {
        pending.push(read(plan.segments[next++]).then(bytes=>({bytes}),error=>({error})));
      }
      const result = await pending.shift();
      if (result.error) throw result.error;
      signal.throwIfAborted();
      options.onProgress?.({done: ++done, total});
      yield result.bytes;
    }
  }
  try {
    options.onProgress?.({done, total});
    const tracks = await Promise.all(plans.map(async (plan,index) => {
      const kind=index===0?'video':'audio';
      return splitTs ? splitVodTrack(kind,fragments(plan)) : {kind,init:await read(plan.init),fragments:fragments(plan)};
    }));
    if (splitTs && Math.abs(tracks[0].span.start-tracks[1].span.start)>2) throw unsupported('两条独立音画轨的起点不一致');
    const blob = await muxFmp4(tracks,{
      normalizeCommonOrigin:true, onError:error=>control.abort(error)
    });
    signal.throwIfAborted();
    if (splitTs && (Math.abs(tracks[0].span.end-tracks[1].span.end)>2 ||
        tracks.some((t,i)=>Math.abs(t.span.end-t.span.start-plans[i].duration)>2))) {
      throw unsupported('独立音画分段与节目时长不一致');
    }
    return {blob, ext:'mp4'};
  } finally {
    control.abort();
    await Promise.allSettled(active);
  }
}

async function downloadPlaylist(url, options, seen = new Set(), depth = 0, allowSilent = false) {
  const {signal} = options;
  if (depth > 4 || seen.has(url) || seen.size >= 24) throw unsupported('清晰度播放列表层级异常');
  seen.add(url);
  const {lines, finalUrl, variables} = await readPlaylist(url, options);
  if (!lines.some(line => line.startsWith('#EXT-X-STREAM-INF:'))) {
    const edge = options.liveEdges?.find(entry => entry.playlist === url);
    if (edge || !lines.includes('#EXT-X-ENDLIST')) {
      if(options.vodOnly)throw unsupported('播放列表已变为直播，请回到当前视频重新选择');
      const first = initialLiveWindow({lines,finalUrl},edge);
      if (!options.finishSignal) throw unsupported('直播需要从直播保存入口开始');
      const state = {seen:new Set(), tracks:new Map(), privatePids:new Set(), allowSilent};
      return captureLiveHls(first, {
        ...options,
        async refresh(signal) {
          const current = await readPlaylist(url, {...options, signal, cache:'no-store'});
          return liveWindow(current.lines, current.finalUrl);
        },
        async read(resource, signal) {
          const {bytes} = await readBytes(resource.url, {signal, range:resource.range,
            limit:MAX_SEGMENT, credentialOrigin:options.credentialOrigin});
          return bytes;
        },
        verifyInit(bytes) { verifyMp4(bytes, true, state); },
        async verifySegment(bytes, segment, firstSegment) {
          if (segment.init) verifyMp4(bytes, false, state);
          else {
            verifyTs(bytes, state);
            if ((options.cctvPlayer || (firstSegment && isKnownHlsProbeUrl(segment.url))) &&
                await rejectsStandaloneAvc(bytes,segment.url,options.cctvPlayer)) throw incompatible();
          }
          if (firstSegment) requireTracks(state.seen, allowSilent);
        },
      });
    }
    return downloadMedia(checkReplayDuration(mediaPlan(lines, finalUrl),options.replayDuration), options, allowSilent);
  }
  let firstError, unavailablePixels=0;
  for (const variant of variants(lines, finalUrl).slice(0, 24)) {
    try {
      const file=variant.audioUrl ? await downloadPair(variant.url, variant.audioUrl, {
        ...options, parentVariables:variables, independent:lines.includes('#EXT-X-INDEPENDENT-SEGMENTS')
      }) : await downloadPlaylist(variant.url, {...options,parentVariables:variables}, seen, depth + 1, variant.allowSilent);
      if(unavailablePixels>variant.pixels && variant.pixels && !file.warning)
        file.warning='更高清的版本未能下载，已保存 '+variant.width+'×'+variant.height+' 的同一段视频。';
      return file;
    } catch (err) {
      signal?.throwIfAborted();
      if (err instanceof LiveStorageError || err.liveStarted || options.finishSignal?.aborted) throw err;
      if (!firstError || err.name === 'NotAllowedError') firstError = err;
      if(options.replayDuration && variant.pixels)unavailablePixels=Math.max(unavailablePixels,variant.pixels);
      if(err.vodPartUnavailable && firstError.name!=='NotAllowedError' && variant.pixels && options.trySameQualityFile){
        unavailablePixels=Math.max(unavailablePixels,variant.pixels);
        const file=await options.trySameQualityFile(variant);
        if(file)return file;
      }
      if (seen.size >= 24) break;
    }
  }
  throw firstError;
}

const protectedBoxes = new Set(['pssh', 'senc', 'encv', 'enca', 'sinf', 'tenc']);
export function* mp4Boxes(bytes,quickTimeTerminator=false) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;
  while (offset + 8 <= bytes.length) {
    let length = view.getUint32(offset);
    let header = 8;
    if (length === 1 && offset + 16 <= bytes.length) {
      length = Number(view.getBigUint64(offset + 8));
      header = 16;
    } else if (length === 0) {
      length = bytes.length - offset;
    }
    if (length < header || length > bytes.length - offset) break;
    const name = String.fromCharCode(...bytes.subarray(offset + 4, offset + 8));
    if (protectedBoxes.has(name)) throw protectedMedia();
    yield {name, data: bytes.subarray(offset + header, offset + length)};
    offset += length;
  }
  // Classic QuickTime image descriptions can terminate the extension list
  // with a four-byte zero after the final complete child atom.
  if (quickTimeTerminator && bytes.length-offset===4 && view.getUint32(offset)===0) return;
  if (offset !== bytes.length) throw unsupported('MP4 分段数据不完整');
}

function* children(bytes, type) {
  for (const box of mp4Boxes(bytes)) if (box.name === type) yield box.data;
}

function uint32(bytes, offset) {
  if (offset + 4 > bytes.length) throw unsupported('MP4 音视频轨道信息不完整');
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getUint32(0);
}

function requireTracks(types, allowSilent) {
  if (!types.has('vide') && types.has('soun')) throw unsupported('这个播放地址只含声音');
  if (!types.has('vide')) throw unsupported('未找到可确认的视频轨道');
  if (!types.has('soun') && !allowSilent) throw unsupported('这个播放地址只含画面，声音可能由另一条地址提供');
}

const videoEntries = new Set(['avc1', 'avc3', 'hvc1', 'hev1', 'av01', 'vp09', 'mp4v']);
const audioEntries = new Set(['mp4a', 'ac-3', 'ec-3', 'Opus', 'fLaC', 'alac']);
function checkSampleDescriptions(mdia,quickTime) {
  for (const minf of children(mdia, 'minf')) {
    for (const stbl of children(minf, 'stbl')) {
      for (const stsd of children(stbl, 'stsd')) {
        for (const {name, data} of mp4Boxes(stsd.subarray(8))) {
          let header;
          if (videoEntries.has(name)) header = 78;
          if (audioEntries.has(name)) header = [28, 44, 64][(data[8] << 8) | data[9]];
          if (header !== undefined) {
            // Walking the defined child boxes checks for protection metadata
            // without interpreting arbitrary codec-specific bytes as boxes.
            for (const box of mp4Boxes(data.subarray(header),quickTime && videoEntries.has(name))) {
              if (box.name === 'wave') {
                for (const _entry of mp4Boxes(box.data)) { /* inspect headers */ }
              }
            }
          }
        }
      }
    }
  }
}

export function mp4Tracks(moov,quickTime=false) {
  const tracks = new Map();
  for (const trak of children(moov, 'trak')) {
    const header = children(trak, 'tkhd').next().value;
    if (!header) continue;
    const id = uint32(header, header[0] === 1 ? 20 : 12);
    for (const mdia of children(trak, 'mdia')) {
      checkSampleDescriptions(mdia,quickTime);
      for (const handler of children(mdia, 'hdlr')) {
        tracks.set(id, String.fromCharCode(...handler.subarray(8, 12)));
      }
    }
  }
  return tracks;
}

function verifyMp4(bytes, init, state) {
  let hasMediaData = false;
  let hasFragment = false;
  for (const {name, data} of mp4Boxes(bytes)) {
    if (name === 'moov' && init) state.tracks = mp4Tracks(data);
    if (name === 'mdat' && data.length) hasMediaData = true;
    if (name !== 'moof' || init) continue;
    hasFragment = true;
    for (const traf of children(data, 'traf')) {
      const header = children(traf, 'tfhd').next().value;
      if (header && [...children(traf, 'trun')].some(run => uint32(run, 4) > 0)) {
        state.seen.add(state.tracks.get(uint32(header, 4)));
      }
    }
  }
  if (init) requireTracks(new Set(state.tracks.values()), state.allowSilent);
  else if (!hasFragment || !hasMediaData) throw unsupported('MP4 分段结构不受支持');
}

// HLS MPEG-TS places PES starts on packet boundaries. Standard video and
// audio PES IDs distinguish elementary streams without assuming PID numbers.
// A PMT resolves private-stream AC-3 / E-AC-3 / DTS carried under PES ID 0xbd.
const standardVideo = new Set([0x01, 0x02, 0x10, 0x1b, 0x24]);
const standardAudio = new Set([0x03, 0x04, 0x0f, 0x11]);
const privateAudio = new Set([0x81, 0x84, 0x87, 0x8a]);
function* pmtDescriptors(packet, start, end) {
  for (let offset = start; offset + 2 <= end; offset += 2 + packet[offset + 1]) {
    const size = packet[offset + 1];
    if (offset + 2 + size > end) return;
    if (packet[offset] === 0x09 && size >= 4) throw protectedMedia();
    yield packet[offset];
  }
}

function readPmt(packet, start, state) {
  const section = start + 1 + packet[start];
  if (section + 12 > 188 || packet[section] !== 2 || (packet[section + 1] & 0xf0) !== 0xb0) return;
  const end = section + 3 + ((packet[section + 1] & 15) << 8 | packet[section + 2]) - 4;
  if (end > 184 || packet[section + 6] !== 0 || packet[section + 7] !== 0) return;
  const types = new Set();
  let unknown = false;
  let cursor = section + 12 + ((packet[section + 10] & 15) << 8 | packet[section + 11]);
  if (cursor > end) return;
  for (const _tag of pmtDescriptors(packet, section + 12, cursor)) { /* inspect program descriptors */ }
  while (cursor + 5 <= end) {
    const streamType = packet[cursor];
    const pid = (packet[cursor + 1] & 31) << 8 | packet[cursor + 2];
    const next = cursor + 5 + ((packet[cursor + 3] & 15) << 8 | packet[cursor + 4]);
    if (next > end) return;
    let audio = privateAudio.has(streamType);
    for (const tag of pmtDescriptors(packet, cursor + 5, next)) {
      if (streamType === 6 && [0x6a, 0x7a, 0x7b, 0x7c].includes(tag)) audio = true;
    }
    if (audio) state.privatePids.add(pid);
    if (audio || standardAudio.has(streamType)) types.add('soun');
    else if (standardVideo.has(streamType)) types.add('vide');
    else if (streamType !== 0x15) unknown = true;
    cursor = next;
  }
  if (cursor === end && !unknown && types.size) state.declared = types;
}

function verifyTs(bytes, state) {
  if (bytes.length % 188 !== 0) throw unsupported('视频分段格式不受支持');
  for (let offset = 0; offset < bytes.length; offset += 188) {
    if (bytes[offset] !== 0x47) throw unsupported('视频分段格式不受支持');
    if (!(bytes[offset + 3] & 0x10)) continue;
    if (bytes[offset + 3] & 0xc0) throw protectedMedia();
    if (!(bytes[offset + 1] & 0x40)) continue;
    const packet = bytes.subarray(offset, offset + 188);
    const start = packet[3] & 0x20 ? 5 + packet[4] : 4;
    if (start + 4 > 188) continue;
    if (packet[start] || packet[start + 1] || packet[start + 2] !== 1) {
      readPmt(packet, start, state);
      continue;
    }
    const pes = packet[start + 3];
    const pid = (packet[1] & 31) << 8 | packet[2];
    if (pes >= 0xe0 && pes <= 0xef) state.seen.add('vide');
    if ((pes >= 0xc0 && pes <= 0xdf) || (pes === 0xbd && state.privatePids.has(pid))) state.seen.add('soun');
  }
  // Avoid downloading hours of a clearly identified single-track rendition.
  if (state.declared && state.seen.size < 2) requireTracks(state.declared, state.allowSilent);
}

// The caller owns its object URL and must revoke it once the download finishes.
export async function saveHls(url, options = {}) {
  const selected = httpUrl(url);
  if (options.cctvPlaylist) {
    const plan = mediaPlan(options.cctvPlaylist,selected);
    return downloadMedia(plan,{...options,exactPublicUrl:true},false);
  }
  return downloadPlaylist(selected, {...options, credentialOrigin: options.anonymous ? null : new URL(selected).origin});
}

export async function checkHlsCompatibility(url, signal, cctvPlayer = false) {
  const selected = httpUrl(url);
  if (!cctvPlayer && !isKnownHlsProbeUrl(selected)) return;
  const key = String(cctvPlayer) + '|' + selected;
  const previous=providerManifestChecks.get(key);
  if(previous && Date.now()-previous.time<previous.ttl) return previous.result;
  const value={time:Date.now(),ttl:12000};
  value.result=checkProviderManifest(selected,signal,cctvPlayer).catch(error=>{
    if(error?.name==='IncompatibleMediaError')value.ttl=90000;
    throw error;
  });
  if(providerManifestChecks.size>=32)providerManifestChecks.delete(providerManifestChecks.keys().next().value);
  providerManifestChecks.set(key,value);
  return value.result;
}

async function checkProviderManifest(selected,signal,cctvPlayer) {
  const options = {signal, cctvPlayer, cache:'no-store'};
  async function check({lines, finalUrl}) {
    if (lines.includes('#EXT-X-ENDLIST')) return checkKnownTs(mediaPlan(lines,finalUrl),options);
    const newest = liveWindow(lines,finalUrl).segments.at(-1);
    if (!newest.gap) await checkKnownTs({init:newest.init,segments:[newest]},options);
  }
  const master = await readPlaylist(selected,options);
  if (!master.lines.some(line=>line.startsWith('#EXT-X-STREAM-INF:'))) return check(master);
  const listed = variants(master.lines,master.finalUrl);
  if (listed.length > 4 || listed.some(v=>v.audioUrl)) return;
  const results = await Promise.allSettled(listed.map(async v=>check(await readPlaylist(v.url,{...options,parentVariables:master.variables}))));
  if (results.length && results.every(r=>r.status==='rejected' && r.reason?.name==='IncompatibleMediaError')) {
    throw incompatible();
  }
}

// Mere presence of a playlist on the page can also mean a preloaded advert.
// Only auto-select it when its timeline and requested media segments agree.
async function matchesPlaylist(master, evidence, duration, ranges, options, read) {
  function planFor({lines, finalUrl}, url) {
    if (!options.liveObservations) return mediaPlan(lines, finalUrl);
    const plan = liveWindow(lines,finalUrl);
    if (!plan.ended) options.onLiveEdge?.({playlist:url,sequence:plan.sequence+plan.segments.length-1,
      segment:plan.segments.at(-1)});
    return {...plan,playlistUrl:url};
  }
  async function matches(plan, family = [plan]) {
    if (options.liveObservations) {
      if (plan.ended) return false;
      const last = plan.segments.at(-1);
      let first = plan.segments.length;
      while (first > 0) {
        const part = plan.segments[first - 1];
        if (part.gap || part.discontinuity !== last.discontinuity || !sameResource(part.init, last.init)) break;
        first--;
      }
      const tail = plan.segments.slice(first);
      if (tail.length < 2) return false;
      // Rolling names or byte ranges can recur on long-lived tabs. Only count
      // recent completed requests within this playlist's current continuity.
      const since = Date.now() - Math.min(90000, Math.max(6000, plan.targetDuration * 4000));
      // A one-time preview preload can request several valid media segments.
      // The page itself must have refreshed the same rolling media playlist.
      if (!options.liveObservations.some(item => item.playlist && item.url === plan.playlistUrl &&
          item.previousTimeStamp >= since && item.timeStamp - item.previousTimeStamp >= 250)) return false;
      const observations = options.liveObservations.filter(item => !item.playlist && item.timeStamp >= since);
      const contents = new Set();
      for (const rendition of family) {
        for (const part of rendition.segments) {
          contents.add(part.url);
          if (part.init) contents.add(part.init.url);
        }
      }
      // The first fetches of a real stream arrive together. As its oldest
      // segments drop off the playlist, treat them as unknown. Require two
      // distinct declared fragments after the last unknown request burst.
      const lastUnknown = Math.max(-Infinity,...observations.filter(item => !contents.has(item.url)).map(item => item.timeStamp));
      const cleanSince = lastUnknown + Math.min(1200, plan.targetDuration * 450);
      const urls = new Set(), received = new Map();
      for (const item of observations) {
        if (item.timeStamp <= cleanSince) continue;
        urls.add(item.url);
        if (item.range) {
          if (!received.has(item.url)) received.set(item.url, []);
          received.get(item.url).push(item.range);
        }
      }
      if (!matchesFragments(tail, last.init?.url, urls, received)) return false;
      await checkKnownTs({segments: tail, init: last.init}, options);
      return true;
    }
    if (Math.abs(plan.duration - duration) > Math.min(3, Math.max(0.6, duration * 0.01))) return false;
    await checkKnownTs(plan, options);
    return matchesFragments(plan.segments, plan.init?.url, evidence, ranges);
  }
  if (!master.lines.some(line => line.startsWith('#EXT-X-STREAM-INF:'))) return matches(planFor(master, options.selectedUrl));
  const declared = variants(master.lines, master.finalUrl);
  const children = declared.filter(v => evidence.has(v.url) &&
    (!options.liveObservations || !v.audioUrl || evidence.has(v.audioUrl))).slice(0, 4);
  const plans = await Promise.allSettled(children.map(async child => {
    const urls = options.liveObservations && child.audioUrl ? [child.url,child.audioUrl] : [child.url];
    return Promise.all(urls.map(async url => planFor(await read(url,{...options,parentVariables:master.variables}),url)));
  }));
  const family = plans.flatMap(entry => entry.status === 'fulfilled' ? entry.value : []);
  const results = await Promise.allSettled(plans.map(async entry => {
    if (entry.status === 'rejected') throw entry.reason;
    if (entry.value.length === 2 && entry.value.some(plan => !plan.segments.at(-1)?.init)) return false;
    return (await Promise.all(entry.value.map(plan => matches(plan,family)))).every(Boolean);
  }));
  if (results.some(r => r.status === 'fulfilled' && r.value)) return true;
  if (children.length === declared.length && results.length &&
      results.every(r => r.status === 'rejected' && r.reason?.name === 'IncompatibleMediaError')) throw incompatible();
  if (children.length === declared.length && results.length &&
      results.every(r => r.status==='rejected' && r.reason?.name==='NotAllowedError')) throw protectedMedia();
  return false;
}

export async function matchHlsEvidence(url, evidence, duration, signal, ranges, liveObservations, cctvPlayer = false, onLiveEdge,anonymous=false) {
  if (!liveObservations && (!(duration > 0) || !Number.isFinite(duration))) return false;
  const selected = httpUrl(url);
  const options = {signal, selectedUrl:selected, credentialOrigin: anonymous?null:new URL(selected).origin, liveObservations, cctvPlayer, onLiveEdge,
    cache: liveObservations ? 'no-store' : undefined};
  return matchesPlaylist(await readPlaylist(selected, options), evidence, duration, ranges, options, readPlaylist);
}

// At playback start X may have delivered one picture fragment and one audio
// fragment. Check both first fragments against the exact declared VOD pair.
export async function matchXPlaybackStart({url,asset,evidence,duration},signal){
  if(!Number.isFinite(duration) || duration<=0 || !/^(?:ext_tw_video|amplify_video)\/\d{1,22}$/.test(asset) ||
     !Array.isArray(evidence) || evidence.length>64)return false;
  const path='https://video.twimg.com/'+asset+'/',u=new URL(url);
  if(!u.href.startsWith(path) || !/^(?:pu\/)?pl\/[\w-]+\.m3u8$/.test(u.pathname.slice(asset.length+2)) || u.hash)return false;
  const seen=new Set(evidence.map(e=>e.url));
  if(!seen.has(url) || [...seen].some(s=>typeof s!=='string' || !s.startsWith(path)))return false;
  const options={signal};
  const master=await readPlaylist(url,options,true);
  const pairs=variants(master.lines,master.finalUrl).filter(v=>v.audioUrl && v.url!==v.audioUrl && seen.has(v.url) && seen.has(v.audioUrl));
  if(pairs.length!==1)return false;
  const tracks=await Promise.all([pairs[0].url,pairs[0].audioUrl].map(async address=>{
    const list=await readPlaylist(address,{...options,parentVariables:master.variables},true);return mediaPlan(list.lines,list.finalUrl);
  }));
  return tracks.every((t,i)=>{
    const first=t.segments[0],prefix=path+(u.pathname.slice(asset.length+2).startsWith('pu/')?'pu/':'')+(i?'aud/':'vid/');
    return t.init && !first.range && first.url.startsWith(prefix) && first.url.split('?',1)[0].endsWith('.m4s') &&
      seen.has(first.url) && Math.abs(duration-t.duration)<=Math.min(3,Math.max(.6,duration*.01));
  });
}

export async function matchMangoFragment(url, playing, duration, signal) {
  if (!Number.isFinite(duration) || duration <= 0 || url !== playing?.manifest) return false;
  const {lines,finalUrl} = await readPlaylist(url,{signal});
  if (!lines.includes('#EXT-X-ENDLIST') || !lines.includes('#EXT-MGTV-X-FORMAT:HLS-TS')) return false;
  const plan = mediaPlan(lines,finalUrl);
  if (Math.abs(plan.duration-duration) > Math.min(3,Math.max(.6,duration*.01))) return false;
  const index = plan.segments.findIndex(s => s.url === playing.segment && !s.range);
  if (index < 0 || plan.init) return false;
  const times = lines.filter(line => line.startsWith('#EXTINF:')).map(line => Number(line.slice(8).split(',')[0]));
  const start = times.slice(0,index).reduce((total,t) => total+t,0);
  // hls.js refines EXTINF timings using decoded PTS, e.g. 5.08 s becomes 5.04 s.
  return Math.abs(start-playing.start) <= .35 && Math.abs(times[index]-playing.seconds) <= .35;
}

// A player can load a master and several ABR/audio renditions for one video.
// Accept only a master that explicitly accounts for every other candidate.
export async function matchHlsGroup(urls, evidence, duration, signal, ranges, liveObservations, cctvPlayer = false, onLiveEdge) {
  if (!Array.isArray(urls) || urls.length < 2 || urls.length > 8 ||
      (!liveObservations && (!Number.isFinite(duration) || duration <= 0))) return null;
  const cached = new Map();
  function read(url, options) {
    const key = options.credentialOrigin + '\n' + url;
    const scope = options.parentVariables?.size ? options.parentVariables : null;
    if (!cached.has(scope)) cached.set(scope, new Map());
    const cache = cached.get(scope);
    if (!cache.has(key)) cache.set(key, readPlaylist(url, options));
    return cache.get(key);
  }
  const optionsFor = url => ({signal, selectedUrl:url, credentialOrigin: new URL(url).origin, liveObservations, cctvPlayer, onLiveEdge,
    cache: liveObservations ? 'no-store' : undefined});
  const candidates = urls.map(url => httpUrl(url));
  const results = await Promise.allSettled(candidates.map(async url => {
    const playlist = await read(url, optionsFor(url));
    if (!playlist.lines.some(line => line.startsWith('#EXT-X-STREAM-INF:'))) return null;
    const declared = new Set(variants(playlist.lines, playlist.finalUrl).flatMap(v => [v.url, v.audioUrl]));
    if (!candidates.every(candidate => candidate === url || declared.has(candidate))) return null;
    return {url, playlist};
  }));
  const roots = results.flatMap(result => result.status === 'fulfilled' && result.value ? [result.value] : []);
  if (roots.length !== 1) return null;
  const {url, playlist} = roots[0];
  return await matchesPlaylist(playlist, evidence, duration, ranges, optionsFor(url), read) ? url : null;
}

async function downloadMedia({init, segments}, {signal, onProgress, credentialOrigin, cctvPlayer, transmuxTs, exactPublicUrl}, allowSilent) {
  const ext = init ? 'mp4' : 'ts';
  const blobs = [];
  const state = {seen: new Set(), tracks: new Map(), privatePids: new Set(), allowSilent};
  let totalBytes = 0;
  const append = async (resource, kind) => {
    const { bytes } = await readVodPart(resource.url, {
      signal, credentialOrigin, exactPublicUrl, range: resource.range, limit: Math.min(MAX_SEGMENT, MAX_OUTPUT - totalBytes)
    });
    if (kind === 'ts') {
      verifyTs(bytes, state);
      if (!blobs.length && (cctvPlayer || isKnownHlsProbeUrl(resource.url)) &&
          await rejectsStandaloneAvc(bytes,resource.url,cctvPlayer)) throw incompatible();
    }
    else verifyMp4(bytes, kind === 'init', state);
    totalBytes += bytes.length;
    blobs.push(new Blob([bytes]));
  };
  onProgress?.({ done: 0, total: segments.length });
  if (init) await append(init, 'init');
  for (const [i, segment] of segments.entries()) {
    await append(segment, ext);
    onProgress?.({ done: i + 1, total: segments.length });
  }
  signal?.throwIfAborted();
  requireTracks(state.seen, allowSilent);
  if (!init && transmuxTs) {
    const videoOnly=allowSilent && state.seen.has('vide') && !state.seen.has('soun');
    const mp4 = await transmuxTs(blobs,signal,videoOnly);
    if (mp4) return {blob:mp4,ext:'mp4'};
  }
  return { blob: new Blob(blobs, { type: init ? 'video/mp4' : 'video/mp2t' }), ext };
}
