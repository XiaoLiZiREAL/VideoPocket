export function biliTargetMatches(target,item){
  return !!item && item.bvid===target.bvid && item.part===target.part &&
    (!target.cid || item.url==='bili:'+target.bvid+':'+target.cid);
}

export function biliPage(url) {
  if(typeof url!=="string" || url.length>16384) return null;
  try {
    const u = new URL(url);
    if (u.protocol !== 'https:' || u.username || u.password || u.port) return null;
    const bvid = ['www.bilibili.com','m.bilibili.com','bilibili.com'].includes(u.hostname) ? /^\/video\/(BV[0-9A-Za-z]{10})\/?$/.exec(u.pathname)?.[1] :
      u.hostname === 'player.bilibili.com' && u.pathname === '/player.html' && !u.searchParams.has('cid') && !u.searchParams.has('aid') && u.searchParams.getAll('bvid').length===1 ? u.searchParams.get('bvid') : null;
    const parts=[...u.searchParams.getAll('p'),...u.searchParams.getAll('page')];
    if(parts.some(p=>!/^\d{1,6}$/.test(p) || Number(p)<1) || new Set(parts.map(Number)).size>1)return null;
    const part=Number(parts[0] || 1);
    return /^BV[0-9A-Za-z]{10}$/.test(bvid || '') && Number.isSafeInteger(part) && part > 0 ? {bvid, part,page:'https://www.bilibili.com/video/'+bvid+'/'+(part===1?'':'?p='+part)} : null;
  } catch { return null; }
}

// Runs in the current top-level player page. Return only the two declared,
// observed representation addresses and their public byte ranges.
function currentTracks({bvid, part}, identityOnly = false) {
  const state = window.__INITIAL_STATE__;
  const item = state?.videoData;
  const info = window.__playinfo__?.data;
  const dash = info?.dash;
  if (!item || (item.bvid || state.bvid) !== bvid || !Number.isSafeInteger(Number(item.aid)) || !Number(item.aid)) return null;
  if (info?.is_preview === true || Number(info?.is_preview) > 0 || Number(info?.is_drm) > 0 || Number(info?.drm_tech_type) > 0 ||
      Number(item.rights?.pay) > 0 || Number(item.is_upower_exclusive) > 0 || Number(item.is_upower_play) > 0) return null;
  if (state.bvid && state.bvid !== bvid || state.aid && Number(state.aid) !== Number(item.aid)) return null;
  const entry = item.pages?.find(p => Number(p.page) === part);
  const cid = Number(entry?.cid || (part === 1 && (item.cid || state.cid)));
  if (!Number.isSafeInteger(cid) || cid < 1 || (state.cid && Number(state.cid) !== cid)) return null;
  if (info?.cid && Number(info.cid) !== cid || state.p && Number(state.p) !== part) return null;
  const initial = performance.getEntriesByType('navigation')[0]?.name;
  if (!initial) return null;
  const nav = new URL(initial);
  const navId = /^\/video\/(BV[0-9A-Za-z]{10})(?:\/|$)/.exec(nav.pathname)?.[1] || nav.searchParams.get('bvid');
  if (navId !== bvid) return null;
  const changedPart=Number(nav.searchParams.get('p') || nav.searchParams.get('page') || 1)!==part;
  if (changedPart) {
    // After in-document episode navigation the initial playback declaration may still
    // describe the old episode. Require the selected row, state and observed CID tracks.
    const selected=document.querySelectorAll('.video-pod__item.active[data-key]');
    if (selected.length!==1 || selected[0].getAttribute('data-key')!==String(cid) ||
        Number(state.p)!==part || Number(state.cid)!==cid || !(Number(entry?.duration)>0)) return null;
  }
  const container = document.querySelector('.bpx-player-video-wrap, #bilibili-player');
  const media = [...(container || document).querySelectorAll('video')].filter(v => {
    const r = v.getBoundingClientRect();
    return r.width > 100 && r.height > 50 && v.readyState >= 2 && v.videoWidth && !v.error && !v.mediaKeys &&
      v.currentSrc.startsWith('blob:' + location.origin + '/') && (v.currentTime > 0 || v.getVideoPlaybackQuality?.().totalVideoFrames > 0);
  });
  if (media.length !== 1) return null;
  const v = media[0];
  const duration = Number(info?.timelength) / 1000 || Number(dash?.duration) || Number(entry?.duration);
  if (!Number.isFinite(v.duration) || !Number.isFinite(duration) || duration <= 0 || Math.abs(v.duration - duration) > 2) return null;
  if (Number(entry?.duration) > 0 && Math.abs(v.duration - Number(entry.duration)) > 2) return null;
  const summary = {bvid,cid,width:v.videoWidth,height:v.videoHeight,duration:v.duration,playerSrc:v.currentSrc};
  if (identityOnly) return summary;
  const title = typeof item.title === 'string' ? item.title.slice(0,140) : '哔哩哔哩视频';
  const partName = item.pages?.length>1 ? ' · P'+part+(typeof entry?.part==='string' ? ' '+entry.part.slice(0,65) : '') : '';
  summary.title = title + partName;
  if (!dash || changedPart) return summary;
  const seen = new Set();
  for (const e of performance.getEntriesByType('resource').slice(-800)) {
    try {
      const u = new URL(e.name);
      if (u.protocol === 'https:' && u.hostname.endsWith('.bilivideo.com')) seen.add(u.origin + u.pathname);
    } catch { /* unrelated non-HTTP resources */ }
  }
  const pick = (kind) => {
    if (!Array.isArray(dash[kind])) return null;
    const current = [];
    for (const r of dash[kind].slice(0,64)) {
      if (!r || r.contentProtection || r.content_protection || r.drm || r.mimeType && r.mimeType !== kind + '/mp4') continue;
      if (kind === 'video' && (Number(r.width) !== v.videoWidth || Number(r.height) !== v.videoHeight)) continue;
      const ranges = r.SegmentBase || r.segment_base;
      const init = ranges?.Initialization || ranges?.initialization;
      const index = ranges?.indexRange || ranges?.index_range;
      if (!/^\d{1,12}-\d{1,12}$/.test(init || '') || !/^\d{1,12}-\d{1,12}$/.test(index || '')) continue;
      const alternatives = r.backupUrl || r.backup_url;
      const urls = [r.baseUrl || r.base_url, ...(Array.isArray(alternatives) ? alternatives.slice(0,8) : [])];
      for (const raw of urls) {
        if (typeof raw !== 'string' || raw.length > 16384) continue;
        let u;
        try { u = new URL(raw); } catch { continue; }
        if (u.protocol !== 'https:' || !u.hostname.endsWith('.bilivideo.com') || u.port || u.username || u.password ||
            !seen.has(u.origin + u.pathname)) continue;
        current.push({url:u.href, init, index, rate:Number(r.bandwidth) || 0});
        break;
      }
    }
    return current.sort((a,b) => b.rate-a.rate)[0];
  };
  const video = pick('video'), audio = pick('audio');
  return video && audio && video.url !== audio.url ? {...summary,video,audio} : summary;
}

export function declaredUrl(raw) {
  if (typeof raw !== 'string' || raw.length > 16384) throw new Error('视频来源已变化，请重新播放。');
  const u = new URL(raw);
  if (u.protocol !== 'https:' || !u.hostname.endsWith('.bilivideo.com') || u.username || u.password || u.port ||
      [...u.searchParams.keys()].some(k => /^(?:range|bytes?|byterange|bytestart|byteend)$/i.test(k))) {
    throw new Error('视频来源已变化，请重新播放。');
  }
  u.hash = '';
  return u.href;
}
function declaredRange(value, limit) {
  if (typeof value !== 'string' || !/^\d{1,12}-\d{1,12}$/.test(value)) return null;
  const [start,end] = value.split('-').map(Number);
  return end >= start && end - start + 1 <= limit ? {start,end} : null;
}
function sanitize(raw) {
  if (!raw) return null;
  const url = declaredUrl(raw.url);
  const init = declaredRange(raw.init, 16 * 1024 * 1024);
  const index = declaredRange(raw.index, 4 * 1024 * 1024);
  if (!init || !index || init.start !== 0 || init.end >= index.start) return null;
  return {url,init,index};
}

// Serialized by chrome.scripting into the isolated world. This is a normal
// page-origin CORS request with the browser's own referrer and no credentials.
async function pageResources(identity, target, range, prefix, expectedSize, token) {
  const {cid,bvid,part} = identity;
  if (token && globalThis.__videoPocketLastReleasedRead===token) return null;
  function eligible(raw) {
    try {
      if (typeof raw !== 'string' || raw.length > 16384) return false;
      const u = new URL(raw);
      const path = u.pathname.split('/');
      const marker = path.indexOf('upgcxcode');
      return u.protocol === 'https:' && u.hostname.endsWith('.bilivideo.com') && !u.port && !u.username && !u.password &&
        marker >= 0 && /^\d+$/.test(path[marker+1]) && /^\d+$/.test(path[marker+2]) && path[marker+3]===String(cid) && marker+4<path.length && /\.m4s$/i.test(u.pathname) && !u.hash &&
        ![...u.searchParams.keys()].some(k=>/^(?:range|bytes?|byterange|bytestart|byteend)$/i.test(k));
    } catch { return false; }
  }
  const here = new URL(location.href);
  const actualId = /^\/video\/(BV[0-9A-Za-z]{10})\/?$/.exec(here.pathname)?.[1] || here.searchParams.get('bvid');
  if (actualId !== bvid || Number(here.searchParams.get('p') || here.searchParams.get('page') || 1) !== part) return null;
  const key = bvid + ':' + cid + ':' + part;
  const seen = new Map();
  for (const e of performance.getEntriesByType('resource').slice(-1000)) {
    if (!eligible(e.name) || performance.now() - (e.responseEnd || e.startTime) > 180000) continue;
    const u = new URL(e.name);
    // Multiple CDN hosts can serve exactly the same track path. Keep the
    // latest actually requested signed URL and never synthesize a new one.
    seen.set(u.pathname,u.href);
  }
  if (!target) return [...seen.values()].slice(-5);
  const cached = globalThis.__videoPocketObservedTrackUrls;
  const observed = [...seen.values()].includes(target) ||
    (cached?.key === key && cached.expires > Date.now() && cached.urls?.includes(target));
  if (!eligible(target) || !observed || !range || !Number.isSafeInteger(range.start) || !Number.isSafeInteger(range.end) ||
      range.start < 0 || range.end < range.start || range.end-range.start+1 > 2*1024*1024) return null;
  async function readExact(response,size) {
    if(!response.body) throw Error();
    const bytes=new Uint8Array(size), reader=response.body.getReader();
    let offset=0;
    for (;;) {
      const {value,done}=await reader.read();
      if(done)break;
      if(value.length>size-offset){await reader.cancel();throw Error();}
      bytes.set(value,offset);offset+=value.length;
    }
    if(offset!==size)throw Error();
    return bytes;
  }
  async function wholeTrack(first) {
    // Some CDNs allow a complete anonymous CORS download but do not expose
    // Content-Range. Slice only a verified complete response in that case.
    if(!Number.isSafeInteger(expectedSize) || expectedSize<first.length || expectedSize>48*1024*1024 || range.end>=expectedSize)throw Error();
    let map=globalThis.__videoPocketCompleteTracks;
    if(!map) globalThis.__videoPocketCompleteTracks=map=new Map();
    for (const [url,old] of map) {
      if (old.token===token) continue;
      clearTimeout(old.timer);old.control.abort();map.delete(url);
    }
    let entry=map.get(target);
    if(!entry || entry.key!==key || entry.size!==expectedSize) {
      if(map.size>=2 && !entry)throw Error();
      entry={key,size:expectedSize,token,control:new AbortController()};
      map.set(target,entry);
      entry.data=(async()=>{
        const res=await fetch(target,{credentials:'omit',redirect:'error',signal:AbortSignal.any([entry.control.signal,AbortSignal.timeout(30000)])});
        if(res.status!==200 || res.url!==target || Number(res.headers.get('Content-Length'))!==expectedSize){
          await res.body?.cancel();throw Error();
        }
        const bytes=await readExact(res,expectedSize);
        return bytes;
      })();
    }
    clearTimeout(entry.timer);
    const forget=()=>{if(map.get(target)===entry)map.delete(target);};
    entry.timer=setTimeout(forget,45000);
    try {
      const bytes=await entry.data;
      if(!first.every((byte,i)=>bytes[i]===byte))throw Error();
      if(range.end===expectedSize-1){clearTimeout(entry.timer);forget();}
      return bytes.subarray(range.start,range.end+1);
    } catch(error){clearTimeout(entry.timer);forget();throw error;}
  }
  try {
    let dest, needsWhole=false;
    const first=cached?.key===key && cached.prefixes?.get(target);
    if(!prefix && first) {
      dest=await wholeTrack(first);
    } else {
      const response=await fetch(target,{headers:{Range:'bytes='+range.start+'-'+range.end},
        credentials:'omit',redirect:'error',signal:AbortSignal.timeout(prefix?5000:30000)});
      const header=response.headers.get('Content-Range');
      const details=/^bytes (\d+)-(\d+)\/(\d+)$/i.exec(header || '');
      const length=Number(response.headers.get('Content-Length'));
      const opaquePrefix=prefix && range.start===0 && header===null && Number.isSafeInteger(length) && length>=8 && length<=range.end+1;
      const start=Number(details?.[1]),end=Number(details?.[2]),total=Number(details?.[3]);
      const shortPrefix=prefix && range.start===0 && end===total-1 && end<range.end;
      const valid=details && start===range.start && end>=start && end<total && (shortPrefix || end===range.end);
      if(response.status!==206 || response.url!==target || (!opaquePrefix && !valid)){
        await response.body?.cancel();return null;
      }
      needsWhole=opaquePrefix;
      dest=await readExact(response,opaquePrefix?length:end-start+1);
      if(prefix) {
        const previous=globalThis.__videoPocketObservedTrackUrls;
        const saved=previous?.key===key?previous.urls:[];
        const urls=[...new Set([...saved,target])].slice(-4);
        const prefixes=new Map((previous?.key===key?[...(previous.prefixes || [])]:[]).filter(([url])=>urls.includes(url)));
        if(opaquePrefix)prefixes.set(target,dest);
        else prefixes.delete(target);
        globalThis.__videoPocketObservedTrackUrls={key,urls,prefixes,expires:Date.now()+2*3600000};
      }
    }
    if(location.href!==here.href)return null;
    const parts = [];
    for (let i=0;i<dest.length;i+=16384) parts.push(String.fromCharCode(...dest.subarray(i,i+16384)));
    const data=btoa(parts.join(''));
    return prefix ? {data,needsWhole} : data;
  } catch { return null; }
}

function* spans(b, partial = false) {
  const view = new DataView(b.buffer,b.byteOffset,b.byteLength);
  for (let i=0;i+8<=b.length;) {
    const size=view.getUint32(i);
    const type=String.fromCharCode(...b.subarray(i+4,i+8));
    if (size < 8 || size > b.length-i) {
      if(partial) return;
      throw new Error('无效的 MP4 元数据');
    }
    if (['pssh','sinf','senc','encv','enca'].includes(type)) throw new Error('受保护的视频');
    yield {type,start:i,end:i+size-1,data:b.subarray(i+8,i+size)};
    i+=size;
  }
}
function trackPrefix(value, source) {
  if (typeof value !== 'string' || value.length > 88000) return null;
  const bytes = Uint8Array.from(atob(value), c=>c.charCodeAt(0));
  const top=[...spans(bytes,true)];
  const moov=top.find(b=>b.type==='moov'), index=top.find(b=>b.type==='sidx');
  if(top[0]?.type!=='ftyp' || !moov || !index || moov.end>=index.start) return null;
  let width=0,height=0;
  const handlers=[];
  function walk(data, path) {
    for(const b of spans(data)) {
      const name=path+'/'+b.type;
      if(name==='/trak/tkhd' && b.data.length>=8) {
        const d=new DataView(b.data.buffer,b.data.byteOffset+b.data.length-8,8);
        width=d.getUint32(0)>>>16; height=d.getUint32(4)>>>16;
      } else if(name==='/trak/mdia/hdlr') {
        handlers.push(String.fromCharCode(...b.data.subarray(8,12)));
      } else if(name==='/trak/mdia/minf/stbl/stsd') {
        for (const entry of spans(b.data.subarray(8))) { if(!entry.data.length)return; }
      } else if(['/trak','/trak/mdia','/trak/mdia/minf','/trak/mdia/minf/stbl'].includes(name)) walk(b.data,name);
    }
  }
  walk(moov.data,'');
  const d=new DataView(index.data.buffer,index.data.byteOffset,index.data.length);
  if(d.byteLength<24 || d.getUint8(0)>1) return null;
  const scale=d.getUint32(8), at=d.getUint8(0)===0?20:28;
  if(!scale || at+4>d.byteLength) return null;
  const count=d.getUint16(at+2);
  if (!count || at+4+12*count>d.byteLength) return null;
  let ticks=0,total=index.end+1+(at===20 ? d.getUint32(16) : Number(d.getBigUint64(20)));
  for(let i=0;i<count;i++) {
    const size=d.getUint32(at+4+12*i);
    if(!size || size>=0x80000000) return null;
    total+=size;
    ticks+=d.getUint32(at+8+12*i);
  }
  const kind=handlers.length===1 && (handlers[0]==='vide'?'video':handlers[0]==='soun'?'audio':'');
  if (!kind || Math.abs(source.duration-ticks/scale)>2 ||
      kind==='video' && (source.width!==width || source.height!==height)) return null;
  if(!Number.isSafeInteger(total) || total>4*1024**3) return null;
  return {kind,total,init:{start:0,end:moov.end},index:{start:index.start,end:index.end}};
}

async function inject(tabId, documentId, func, args, world) {
  const [read] = await chrome.scripting.executeScript({target:{tabId,documentIds:[documentId]},world,func,args});
  return read?.frameId===0 && read.documentId===documentId ? read.result : null;
}

async function verifiedTracks(tabId,frame,identity,raw) {
  const scope={...identity,cid:raw.cid};
  const probe=(url,range,prefix)=>inject(tabId,frame.documentId,pageResources,[scope,url,range,prefix],'ISOLATED');
  const urls=await probe(null,null,false);
  if(!Array.isArray(urls)||urls.length<2||urls.length>4) return null;
  const tracks={};
  for(const candidate of urls) {
    const url=declaredUrl(candidate);
    const bytes=await probe(url,{start:0,end:65535},true);
    if(!bytes) return null;
    const parsed=trackPrefix(bytes.data,raw);
    if(!parsed || (bytes.needsWhole && parsed.total>48*1024*1024)) continue;
    if(tracks[parsed.kind]) return null;
    tracks[parsed.kind]={url,init:parsed.init,index:parsed.index,size:parsed.total};
  }
  return tracks.video && tracks.audio ? tracks : null;
}

export async function releaseBiliRead(tabId,documentId,token) {
  await inject(tabId,documentId,function release(captureToken) {
    globalThis.__videoPocketLastReleasedRead=captureToken;
    const map=globalThis.__videoPocketCompleteTracks;
    if (!map)return;
    for(const [url,entry] of map) {
      if(entry.token!==captureToken)continue;
      clearTimeout(entry.timer);entry.control.abort();map.delete(url);
    }
  },[token],'ISOLATED').catch(()=>{});
}

export async function readBiliPageRange(tabId,documentId,sourceKey,url,range,expectedSize,token) {
  const failure = () => new Error('当前视频或读取权限已变化，请在原视频页面重新播放后保存。');
  try {
    if (!Number.isInteger(tabId) || !documentId || declaredUrl(url)!==url) throw failure();
    const frame=await chrome.webNavigation.getFrame({tabId,frameId:0});
    const identity=biliPage(frame?.url);
    if(!identity || frame.documentId!==documentId) throw failure();
    const current=await inject(tabId,documentId,currentTracks,[identity,true],'MAIN');
    if(!current || current.bvid!==identity.bvid || 'bili:'+identity.bvid+':'+current.cid!==sourceKey) throw failure();
    const value=await inject(tabId,documentId,pageResources,[{...identity,cid:current.cid},url,range,false,expectedSize,token],'ISOLATED');
    if(typeof value!=='string' || value.length!==4*Math.ceil((range.end-range.start+1)/3)) throw failure();
    return value;
  } catch {throw failure();}
}

export async function getBiliMedia(tabId) {
  if (!Number.isInteger(tabId)) return null;
  try {
    const frame = await chrome.webNavigation.getFrame({tabId, frameId:0});
    const identity = biliPage(frame?.url);
    if (!identity || !frame.documentId) return null;
    const [read] = await chrome.scripting.executeScript({
      target:{tabId,documentIds:[frame.documentId]}, world:'MAIN', func:currentTracks, args:[identity]
    });
    const raw = read?.result;
    if (!raw || read.frameId !== 0 || read.documentId !== frame.documentId || raw.bvid !== identity.bvid ||
        !Number.isSafeInteger(raw.cid) || raw.cid < 1) return null;
    const checked=await verifiedTracks(tabId,frame,identity,raw).catch(()=>null);
    const video = checked?.video || sanitize(raw.video), audio = checked?.audio || sanitize(raw.audio);
    if (!video || !audio || video.url === audio.url) return null;
    // A history-state navigation does not change documentId. Re-read its URL
    // before exposing a candidate for this particular BV and part.
    const after = await chrome.webNavigation.getFrame({tabId,frameId:0});
    const active = biliPage(after?.url);
    if (!active || after.documentId !== frame.documentId || active.bvid !== identity.bvid || active.part !== identity.part) return null;
    const width = Math.min(16384, Math.max(0, Number(raw.width) || 0));
    const height = Math.min(16384, Math.max(0, Number(raw.height) || 0));
    return {
      url:'bili:' + identity.bvid + ':' + raw.cid, kind:'bili', title:String(raw.title || '哔哩哔哩视频').slice(0,210),
      ext:'mp4', bvid:identity.bvid,part:identity.part,detail:'P'+identity.part+' · '+width + ' × ' + height + ' · 画面和声音', score:10000, frameId:0, documentId:frame.documentId,
      playerSrc:typeof raw.playerSrc==='string' && raw.playerSrc.length<=4096 ? raw.playerSrc : '',
      pageTransport:!!checked, pair:{video,audio}
    };
  } catch { return null; }
}
