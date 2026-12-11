// Attribute two or more distinct video samples appended to a clicked player's
// SourceBuffer to a single observed public X master. Document timing alone
// cannot do this on a feed with multiple players or speculative preloading.
import {readBytes} from './media-fetch.mjs';
import {liveTrackProbe} from './mp4-mux.mjs';
import {mp4Boxes, mp4Tracks} from './hls.mjs';

const MiB = 1024 * 1024;
function requireValid(ok) { if (!ok) throw new Error('视频分段证据不完整'); }
function vector(value, min, max) {
  return Array.isArray(value) && value.length >= min && value.length <= max;
}
const forms = {
  master: /^pl\/[\w-]+\.m3u8$/,
  child: /^pl\/(?:[\w-]+\/)+[\w-]+\.m3u8$/,
  vide: /^vid\/(?:[\w-]+\/)+[\w-]+\.m4s$/,
  soun: /^aud\/(?:[\w-]+\/)+[\w-]+\.m4s$/,
  videInit: /^vid\/(?:[\w-]+\/)+[\w-]+\.mp4$/,
  sounInit: /^aud\/(?:[\w-]+\/)+[\w-]+\.mp4$/,
};
function address(raw, type, parent) {
  requireValid(typeof raw === 'string' && raw.length > 0 && raw.length <= 2048 && !/[\s\\#%]/.test(raw));
  const u = new URL(raw, parent?.url);
  const match = /^\/((?:amplify_video|ext_tw_video)\/\d{1,22})\/((?:pu\/)?)(.+)$/.exec(u.pathname);
  requireValid(u.origin === 'https://video.twimg.com' && !u.username && !u.password && !u.hash &&
    match && forms[type].test(match[3]) && (!parent || (match[1] === parent.asset && match[2] === parent.layout)));
  const params = [...u.searchParams];
  requireValid(params.length <= 2 && new Set(params.map(([key])=>key)).size === params.length &&
    params.every(([key,v])=>(key === 'v' && /^[a-f0-9]{1,16}$/i.test(v)) || (key === 'tag' && /^\d{1,10}$/.test(v))));
  return {url:u.href,asset:match[1],layout:match[2]};
}
function attrs(line) {
  const out = Object.create(null), text = line.slice(line.indexOf(':')+1);
  const re = /([A-Z0-9-]+)=(?:"([^"]*)"|([^,"\s]+))(?:,|$)/gy;
  let pos = 0;
  while(pos < text.length) {
    const m = re.exec(text);
    requireValid(m && !Object.hasOwn(out,m[1]));
    out[m[1]] = m[2] ?? m[3]; pos = re.lastIndex;
  }
  return out;
}
function playlist(bytes) {
  const lines = new TextDecoder('utf-8',{fatal:true}).decode(bytes).split(/\r?\n/).map(l=>l.trim()).filter(Boolean);
  requireValid(lines[0] === '#EXTM3U' && lines.length <= 10000 &&
    !lines.some(l=>/^#EXT-X-(?:KEY|SESSION-KEY|DEFINE|CONTENT-STEERING|SKIP|PART|PRELOAD-HINT|GAP|DISCONTINUITY(?=:|$)|I-FRAMES-ONLY|BYTERANGE)(?:$|:|-)/.test(l) || l.includes('{$')));
  return lines;
}
function pairs(lines, parent) {
  const audio = new Map(), tracks = [];
  for (const l of lines.filter(l=>l.startsWith('#EXT-X-MEDIA:'))) {
    const a = attrs(l);
    if (a.TYPE !== 'AUDIO') {requireValid(!a.URI); continue;}
    requireValid(a['GROUP-ID'] && a.URI && !audio.has(a['GROUP-ID']));
    audio.set(a['GROUP-ID'],address(a.URI,'child',parent));
  }
  for (let i=1; i<lines.length; i++) {
    if (lines[i].startsWith('#EXT-X-STREAM-INF:')) {
      const a = attrs(lines[i]), video = address(lines[++i],'child',parent);
      if (!a.RESOLUTION && /^mp4a\.[\da-f.]+$/i.test(a.CODECS || '')) continue;
      const codecs = (a.CODECS || '').toLowerCase().split(',').map(c=>c.trim());
      requireValid(/^\d+x\d+$/.test(a.RESOLUTION || '') && codecs.some(c=>/^avc[13]\.[a-f\d]{6}$/.test(c)) &&
        (!codecs.some(c=>c.startsWith('mp4a')) || codecs.includes('mp4a.40.2')) && audio.has(a.AUDIO));
      const sound = audio.get(a.AUDIO);
      requireValid(sound.url !== video.url && tracks.length < 8);
      tracks.push({video,sound});
    } else requireValid(lines[i].startsWith('#'));
  }
  requireValid(tracks.length > 0);
  return tracks;
}
function vod(lines, parent, kind) {
  let pending=false, seconds=0, init;
  const urls=new Set();
  requireValid(lines.at(-1) === '#EXT-X-ENDLIST' && !lines.some(l=>l.startsWith('#EXT-X-STREAM-INF:')));
  for (const line of lines) {
    if (line.startsWith('#EXT-X-MAP:')) {
      const a=attrs(line);
      requireValid(!init && !urls.size && !pending && !a.BYTERANGE);
      init=address(a.URI,kind+'Init',parent);
    } else if (line.startsWith('#EXTINF:')) {
      const n = /^#EXTINF:(\d+(?:\.\d+)?),/.exec(line);
      requireValid(!pending && n && Number(n[1]) > 0);
      seconds+=Number(n[1]); pending=true;
    } else if (!line.startsWith('#')) {
      const {url}=address(line,kind,parent);
      requireValid(init && pending && !urls.has(url)); urls.add(url); pending=false;
    }
  }
  requireValid(init && !pending && urls.size && Number.isFinite(seconds));
  return {init,urls,seconds};
}
function trackId(bytes, kind) {
  // Use the same initialization/codec checks as the eventual muxer.
  liveTrackProbe(kind === 'vide' ? 'video' : 'audio', bytes);
  let id;
  for(const {name,data} of mp4Boxes(bytes)) if(name === 'moov') {
    const tracks=mp4Tracks(data);
    requireValid(id === undefined && tracks.size === 1);
    const [[n,type]] = tracks;
    requireValid(n>0 && type === kind); id=n;
  }
  requireValid(id !== undefined); return id;
}
function fragmentPayload(bytes, videoId) {
  let seen=false, payload;
  for (const {name,data} of mp4Boxes(bytes)) {
    requireValid(!['uuid','saio','saiz','moov'].includes(name));
    if (name==='moof') {
      requireValid(!seen && !payload); seen=true;
      let traf=false;
      for (const box of mp4Boxes(data)) if (box.name==='traf') {
        requireValid(!traf); traf=true;
        let header=false, run=false;
        for (const b of mp4Boxes(box.data)) {
          requireValid(!['uuid','saio','saiz','sgpd','sbgp'].includes(b.name));
          if (b.name==='tfhd' || b.name==='trun') {
            requireValid(b.data.length>=8);
            const n=new DataView(b.data.buffer,b.data.byteOffset,b.data.byteLength).getUint32(4);
            if (b.name==='tfhd') {requireValid(!header && n===videoId);header=true;}
            else {requireValid(n>0);run=true;}
          }
        }
        requireValid(header && run);
      }
      requireValid(traf);
    } else if(name==='mdat') {
      requireValid(seen && !payload && data.length>0);
      payload=data;
    } else requireValid(!seen || payload);
  }
  requireValid(payload); return payload;
}

// Inputs are fail-closed. Do not truncate a candidate collection here: a
// discarded candidate could have been a second match.
export async function matchXPlaybackSegments({masters,fragments,proofs,duration}={},signal) {
  signal?.throwIfAborted();
  try {
    requireValid(vector(masters,1,4) && vector(fragments,2,12) && vector(proofs,2,3) &&
      proofs.every(p=>typeof p==='string' && /^[a-f0-9]{64}$/.test(p)) && new Set(proofs).size>=2 &&
      Number.isFinite(duration) && duration>0);
    const roots=[...new Set(masters)].map(u=>address(u,'master'));
    const seen=[...new Set(fragments)].map(u=>address(u,'vide'));
    const scope = signal ? AbortSignal.any([signal,AbortSignal.timeout(16000)]) : AbortSignal.timeout(16000);
    let calls=0, budget=32*MiB;
    const memo=new Map();
    async function read(resource,limit) {
      requireValid(++calls <= 40 && budget>0);
      const {bytes,finalUrl}=await readBytes(resource.url,{signal:scope,limit:Math.min(limit,budget),exactPublicUrl:true});
      requireValid(finalUrl===resource.url); budget-=bytes.length; return bytes;
    }
    async function cached(key,load) {
      if(!memo.has(key))memo.set(key,await load());
      return memo.get(key);
    }
    async function plan(child,kind) {
      return cached(kind+child.url,async()=>vod(playlist(await read(child,384*1024)),child,kind));
    }
    async function idFor(child,kind) {
      return cached(kind+child.init.url,async()=>trackId(await read(child.init,256*1024),kind));
    }
    const winners=[];
    for (const root of roots) {
      const possible=seen.filter(f=>f.asset===root.asset && f.layout===root.layout);
      if(possible.length<2) continue;
      const options=pairs(playlist(await read(root,128*1024)),root), hits=new Set();
      for(const option of options) {
        const tolerance=Math.min(1,Math.max(.3,duration*.01));
        const v=await plan(option.video,'vide');
        if(Math.abs(v.seconds-duration)>tolerance)continue;
        const a=await plan(option.sound,'soun');
        if(Math.abs(a.seconds-duration)>tolerance)continue;
        requireValid(Math.abs(v.seconds-a.seconds)<=1);
        const members=possible.filter(f=>v.urls.has(f.url));
        if(!members.length)continue;
        const id=await idFor(v,'vide'); await idFor(a,'soun');
        for(const file of members) {
          const digest=await cached(id+'|'+file.url,async()=>{
            const payload=fragmentPayload(await read(file,6*MiB),id);
            const hash=new Uint8Array(await crypto.subtle.digest('SHA-256',payload));
            return [...hash].map(n=>n.toString(16).padStart(2,'0')).join('');
          });
          if(proofs.includes(digest))hits.add(digest);
        }
      }
      if(hits.size>=2) winners.push({url:root.url,asset:root.asset});
    }
    scope.throwIfAborted();
    return winners.length===1 ? winners[0] : null;
  } catch {
    signal?.throwIfAborted();
    return null;
  }
}

