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

export function cctvPage(value){
  const url=webUrl(value);
  return url && ['tv.cctv.com','v.cctv.com'].includes(url.hostname) &&
    /^\/\d{4}\/\d{2}\/\d{2}\/VIDE[A-Za-z0-9]{8,64}\.shtml$/.test(url.pathname)?url.origin+url.pathname:null;
}

export function cctvArticle(page,title,scripts){
  const canonical=cctvPage(page);
  if(!canonical || typeof title!=='string' || !title.trim() || title.length>200 || !Array.isArray(scripts))return null;
  const text=scripts.join('\n');
  const one=pattern=>{const found=new Set([...text.matchAll(pattern)].map(m=>m[1]));return found.size===1?[...found][0]:null;};
  const pid=one(/^\s*var guid\s*=\s*"([a-f0-9]{32})"\s*;/gm);
  const image=one(/^\s*(?:var\s+)?flvImgUrl\s*=\s*"((?:https:)?\/\/[^"]+)"\s*;/gm);
  if(!pid || !image || one(/^\s*var commentUrl\s*=\s*"([^"]+)"\s*;/gm)!==canonical ||
    one(/^\s*var itemid1\s*=\s*"(VIDE[A-Za-z0-9]+)"\s*;/gm)!==canonical.split('/').at(-1).slice(0,-6))return null;
  const cover=webUrl(image,canonical),date=new URL(canonical).pathname.split('/').slice(1,4).join('/');
  if(!cover || !/^p\d+\.img\.cctvpic\.com$/.test(cover.hostname))return null;
  const old=cover.pathname==='/fmspic/'+date+'/'+pid+'-180.jpg';
  const other=cover.pathname.match(/^\/photoAlbum\/vms\/standard\/img\/(\d{4}\/\d{1,2}\/\d{1,2})\/VIDE[A-Za-z0-9]+\.jpg$/);
  if(!old && !(other && other[1].split('/').map(Number).join('/')===date.split('/').map(Number).join('/')))return null;
  return {page:canonical,pid,title:title.trim(),...(!old && {image:cover.href})};
}

export async function currentCctvArticle(tabId,page,expectedDocument,api=chrome){
  const canonical=cctvPage(page);
  if(!canonical || !Number.isInteger(tabId))return null;
  try{
    const [tab]=await api.tabs.query({active:true,lastFocusedWindow:true});
    if(tab?.id!==tabId || cctvPage(tab.url)!==canonical || tab.pendingUrl && tab.pendingUrl!==tab.url)return null;
    const frame=await api.webNavigation.getFrame({tabId,frameId:0});
    if(!frame?.documentId || expectedDocument && frame.documentId!==expectedDocument || cctvPage(frame.url)!==canonical)return null;
    const [row]=await api.scripting.executeScript({world:'ISOLATED',target:{tabId,documentIds:[frame.documentId]},func:()=>{
      if([...document.querySelectorAll('video')].some(v=>v.mediaKeys))return null;
      const lines=[];
      for(const s of document.querySelectorAll('script:not([src])')){
        if(s.textContent.length>512*1024)continue;
        for(const line of s.textContent.split('\n')){
          if(!/^\s*(?:var\s+(?:guid|commentUrl|itemid1)|(?:var\s+)?flvImgUrl)\s*=/.test(line))continue;
          if(lines.length>=24 || line.length>2048)return null;
          lines.push(line);
        }
      }
      return {url:location.href,title:document.querySelector('title')?.textContent,lines};
    }});
    if(row?.documentId!==frame.documentId || row.frameId!==0 || !row.result || cctvPage(row.result.url)!==canonical)return null;
    const proof=cctvArticle(canonical,row.result.title,row.result.lines);
    return proof && {...proof,documentId:frame.documentId};
  }catch{return null;}
}

export function sameCctvSelection(a,b){
  return !!a?.documentId && !!b && ['page','pid','title','image','documentId'].every(k=>a[k]===b[k]);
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
  return resolvePublished(infoUrl,signedInPlayer,duration);
}

export async function resolveCctvShare(proof){
  if(!proof?.page || cctvPage(proof.page)!==proof.page || !/^[a-f0-9]{32}$/.test(proof.pid) ||
    typeof proof.title!=='string' || !proof.title.trim() || proof.title.length>200)return null;
  return resolvePublished('https://vdn.apps.cntv.cn/api/getHttpVideoInfo.do?pid='+proof.pid,proof);
}

function completeMp4(info,identity,duration){
  const candidates=[],date=new URL(identity.page).pathname.split('/').slice(1,4).join('/');
  for(const [key,chapters] of Object.entries(info.video)){
    if(!/^chapters\d*$/.test(key) || !Array.isArray(chapters) || chapters.length!==1)continue;
    const c=chapters[0],u=webUrl(c?.url);
    if(u?.origin!=='https://vod.cntv.lxdns.com' || !Number.isFinite(Number(c.duration)) || Math.abs(Number(c.duration)-duration)>1.25)continue;
    const m=/^\/flash\/mp4video\d+\/TMS\/(\d{4}\/\d{2}\/\d{2})\/([a-f0-9]{32})_(\d{2,5})_h264_(\d{2,5})_aac_(\d{1,4})\.mp4$/.exec(u.pathname);
    if(m && m[1]===date && m[2]===identity.pid && Number(m[3])>0 && Number(m[4])>0 && Number(m[5])>0)candidates.push({url:u.href,rate:Number(m[4]),audio:Number(m[5])});
  }
  return candidates.sort((a,b)=>b.rate-a.rate || b.audio-a.audio);
}

async function isMp4File(url,signal){
  const r=await fetch(url,{credentials:'omit',referrerPolicy:'no-referrer',redirect:'error',signal,headers:{Range:'bytes=0-31'}});
  try{
    if(r.redirected || r.url && r.url!==url || r.status!==206 || !/^video\/mp4(?:;|$)/i.test(r.headers.get('content-type') || '') ||
      Number(r.headers.get('content-length'))!==32 || !/^bytes 0-31\/[1-9]\d{2,}$/.test(r.headers.get('content-range') || ''))return false;
    const reader=r.body.getReader(),prefix=new Uint8Array(32);let n=0;
    try{while(n<32){const {value,done}=await reader.read();if(done || value.length>32-n)return false;prefix.set(value,n);n+=value.length;}}
    finally{await reader.cancel().catch(()=>{});}
    return String.fromCharCode(...prefix.subarray(4,8))==='ftyp';
  }finally{if(!r.bodyUsed)await r.body?.cancel().catch(()=>{});}
}

async function resolvePublished(infoUrl,identity,duration) {
  const signal = AbortSignal.timeout(16000);
  try {
    const bytes = await readPublished(infoUrl, 256 * 1024, signal);
    if (!bytes) return null;
    const raw = new TextDecoder().decode(bytes).trim();
    const wrapped = /^[\w$.]+\s*\((\{[\s\S]*\})\)\s*;?$/.exec(raw);
    const info = JSON.parse(wrapped ? wrapped[1] : raw);
    if (info.ack !== 'yes' || info.status !== '001' || String(info.public) !== '1' ||
        [info.is_preview,info.is_invalid_copyright,info.is_protected].some(flag => String(flag) !== '0') ||
        !(Number(info.video?.totalLength)>0) || !Number.isFinite(Number(info.video.totalLength)) ||
        (duration!==undefined && Math.abs(Number(info.video.totalLength)-duration)>1.5) ||
        (identity.title && info.title?.trim()!==identity.title) || (identity.image && info.image!==identity.image)) return null;
    duration??=Number(info.video.totalLength);
    if(identity.page){
      const candidates=completeMp4(info,identity,duration);
      for(const f of candidates.slice(0,8)){
        if(await isMp4File(f.url,AbortSignal.any([signal,AbortSignal.timeout(2500)])).catch(()=>false))
          return {kind:'mp4',pid:identity.pid,title:identity.title,url:f.url,duration};
      }
    }
    const master = cctvAsset(info.hls_url,'standard');
    if (!master?.list || master.rate !== 'main' || (identity.channel && master.channel !== identity.channel) || master.pid !== identity.pid) return null;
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
