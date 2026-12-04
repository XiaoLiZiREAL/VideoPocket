import {isAvcAacTransportPrefix} from './ts-payload.mjs';

const hosts = new Set(['newcntv.qcloudcdn.com', 'hls.cntv.lxdns.com']);
const tsBytes = 188 * 256;

function webUrl(value, base) {
  if (typeof value !== 'string' || !value || value.length > 16384) return null;
  try {
    const url = new URL(value, base);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && !url.hash ? url : null;
  } catch { return null; }
}

function cctvAsset(value, branch) {
  const url = webUrl(value);
  if (!url || !(hosts.has(url.hostname) || url.hostname.endsWith('.v.cntv.cn') ||
      (branch === 'h5e' && url.hostname === 'dh5wx.cntv.kfcbest.com'))) return null;
  const path = /^\/asp\/(h5e\/)?hls\/(main|\d{2,6})\/([\w-]+\/\d+\/default)\/([0-9a-f]{32})\/(main\.m3u8|\d{1,8}\.(?:ts|m3u8))$/.exec(url.pathname);
  if (!path || !!path[1] !== (branch === 'h5e')) return null;
  const [, , rate, channel, pid, leaf] = path;
  const list = leaf === rate + '.m3u8';
  if (!list && (rate === 'main' || !leaf.endsWith('.ts'))) return null;
  return {pid, channel, rate, list, url:url.href};
}

function requestBinding(frameUrl, infoUrl, privatePlaylist) {
  const page = webUrl(frameUrl), info = webUrl(infoUrl), asset = cctvAsset(privatePlaylist, 'h5e');
  if (!page || !['tv.cctv.com','v.cctv.com'].includes(page.hostname) ||
      !/^\/\d{4}\/\d{2}\/\d{2}\/VIDE[a-zA-Z0-9]+\.shtml$/.test(page.pathname) ||
      info?.origin !== 'https://vdn.apps.cntv.cn' || info.pathname !== '/api/getHttpVideoInfo.do' ||
      !asset?.list || info.searchParams.getAll('pid').length !== 1 || info.searchParams.get('pid') !== asset.pid) return null;
  return asset;
}

export function bindCctvPlayback(frameUrl, infoUrl, privatePlaylist, segmentUrl) {
  const list = requestBinding(frameUrl, infoUrl, privatePlaylist), part = cctvAsset(segmentUrl, 'h5e');
  return list && part && !part.list && part.channel === list.channel && part.pid === list.pid &&
    (list.rate === 'main' || list.rate === part.rate) ? list.pid : null;
}

async function readPublished(url, limit, signal, prefix = false) {
  const headers = prefix ? {Range:'bytes=0-' + (limit-1)} : {};
  const response = await fetch(url, {credentials:'omit', referrerPolicy:'no-referrer', redirect:'error', signal, headers});
  const partial = prefix && response.status === 206;
  if (!response.body || response.redirected || (response.status !== 200 && !partial) ||
      (response.url && response.url !== url) || (!prefix && Number(response.headers.get('content-length')) > limit)) {
    await response.body?.cancel(); return null;
  }
  if (partial && !/^bytes 0-\d+\/\d+$/i.test(response.headers.get('content-range') || '')) {
    await response.body.cancel(); return null;
  }
  const reader = response.body.getReader(), parts = [];
  let size = 0;
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      if (!prefix && value.length > limit-size) return null;
      const part = value.subarray(0, limit-size);
      parts.push(part); size += part.length;
      if (prefix && size === limit) break;
    }
  } finally { await reader.cancel().catch(() => {}); }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const part of parts) { bytes.set(part, offset); offset += part.length; }
  return bytes;
}

function playlistLines(bytes) {
  if (!bytes) return null;
  const lines = new TextDecoder().decode(bytes).trim().split(/\r?\n/).map(line => line.trim()).filter(Boolean);
  if (lines[0] !== '#EXTM3U' || lines.some(line => /^#EXT-X-(?:KEY|SESSION-KEY|GAP|DISCONTINUITY|I-FRAMES-ONLY|MAP|BYTERANGE|DEFINE)(?:$|:)/.test(line))) return null;
  return lines;
}

function chooseVariant(master, body) {
  const choices = [];
  for (let i=0; i<body.length; i++) {
    if (!body[i].startsWith('#EXT-X-STREAM-INF:')) continue;
    const size = /\bRESOLUTION=(\d{2,5})x(\d{2,5})(?:\s*,|\s*$)/.exec(body[i]);
    const uri = webUrl(body[i+1], master.url), variant = uri && cctvAsset(uri.href,'standard');
    if (size && variant?.list && variant.rate !== 'main' && variant.pid === master.pid && variant.channel === master.channel)
      choices.push({...variant,width:Number(size[1]),height:Number(size[2])});
  }
  return choices.sort((a,b) => b.height-a.height || b.width-a.width)[0];
}

// Only a complete VOD made up of the same program's own TS segments is eligible.
function programSegments(variant, lines) {
  if (lines.at(-1) !== '#EXT-X-ENDLIST') return null;
  let duration=0, first=null, pending=false;
  for (const line of lines) {
    if (line.startsWith('#EXTINF:')) {
      const seconds = /^#EXTINF:(\d+(?:\.\d+)?)(?:,|$)/.exec(line);
      if (!seconds || !Number.isFinite(Number(seconds[1])) || Number(seconds[1]) <= 0 || pending) return null;
      duration += Number(seconds[1]); pending=true;
    } else if (!line.startsWith('#')) {
      const url = webUrl(line,variant.url), part = url && cctvAsset(url.href,'standard');
      if (!pending || !part || part.list || part.pid !== variant.pid || part.rate !== variant.rate || part.channel !== variant.channel) return null;
      first ??= part.url; pending=false;
    }
  }
  return first && !pending ? {duration,first} : null;
}

export async function resolveCctvPublicSource(frameUrl, infoUrl, privatePlaylist, duration) {
  const signedInPlayer = requestBinding(frameUrl, infoUrl, privatePlaylist);
  if (!signedInPlayer || !Number.isFinite(duration) || duration <= 0) return null;
  const signal = AbortSignal.timeout(16000);
  try {
    const bytes = await readPublished(infoUrl, 256 * 1024, signal);
    if (!bytes) return null;
    const raw = new TextDecoder().decode(bytes).trim();
    const wrapped = /^[\w$.]+\s*\((\{[\s\S]*\})\)\s*;?$/.exec(raw);
    const info = JSON.parse(wrapped ? wrapped[1] : raw);
    if (info.ack !== 'yes' || info.status !== '001' || String(info.public) !== '1' ||
        [info.is_preview,info.is_invalid_copyright,info.is_protected].some(flag => String(flag) !== '0') ||
        !(Number(info.video?.totalLength)>0) || Math.abs(Number(info.video.totalLength)-duration)>1.5) return null;
    const master = cctvAsset(info.hls_url,'standard');
    if (!master?.list || master.rate !== 'main' || master.channel !== signedInPlayer.channel || master.pid !== signedInPlayer.pid) return null;
    const declared = playlistLines(await readPublished(master.url, 512 * 1024, signal));
    const variant = declared && chooseVariant(master,declared);
    if (!variant) return null;
    const lines = playlistLines(await readPublished(variant.url, 1024 * 1024, signal));
    const clips = lines && programSegments(variant, lines);
    if (!clips || Math.abs(clips.duration-duration)>1.25) return null;
    const prefix = await readPublished(clips.first, tsBytes, signal, true);
    if (!prefix || !isAvcAacTransportPrefix(prefix)) return null;
    const title = typeof info.title === 'string' ? info.title.trim().slice(0,160) : '';
    return {pid:master.pid,title:title || '央视视频',url:variant.url,width:variant.width,height:variant.height,duration:clips.duration,lines};
  } catch { return null; }
}
