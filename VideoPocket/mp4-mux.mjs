// ISO BMFF fragments keep their original moof-to-mdat distances. The two input
// streams only need one fragment of lookahead each, even for a long programme.
const MiB = 1024 * 1024;
const maxOutput = 4 * 1024 * MiB;
const large = 0xffffffffn;
const videoFormats = new Set(['avc1','avc3','hvc1','hev1','av01','vp09','vp08','mp4v','dvhe','dvh1']);
const audioFormats = new Set(['mp4a','Opus','ac-3','ec-3','alac','fLaC']);

function reject(reason = '视频分段结构暂不支持') {
  throw new Error(reason + '。可尝试录制当前标签页。');
}

function protectedMedia() {
  throw new DOMException('视频使用了内容保护，请使用网站提供的离线功能。', 'NotAllowedError');
}

function view(bytes) { return new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength); }
function u32(bytes, p) {
  check(p + 4 <= bytes.length);
  return view(bytes).getUint32(p);
}
function text(bytes, p) { return String.fromCharCode(...bytes.subarray(p, p + 4)); }
function set32(bytes, p, n) { view(bytes).setUint32(p, Number(n)); }
function full(box) { return u32(box.data, 0) & 0xffffff; }
function check(ok, message) { if (!ok) reject(message); }

function boxes(bytes, start = 0) {
  const result = [];
  for (let p = start; p < bytes.length;) {
    check(p + 8 <= bytes.length && result.length < 65000);
    let size = u32(bytes, p), header = 8;
    if (size === 1) {
      check(p + 16 <= bytes.length);
      size = Number(view(bytes).getBigUint64(p + 8));
      header = 16;
    } else if (!size) size = bytes.length - p;
    check(size >= header && size <= bytes.length - p);
    const type = text(bytes, p + 4);
    const data = bytes.subarray(p + header, p + size);
    if (['pssh','sinf','senc','tenc','encv','enca','saiz','saio','uuid'].includes(type) ||
        (['sgpd','sbgp'].includes(type) && text(data, 4) === 'seig')) protectedMedia();
    result.push({type, start:p, end:p + size, bytes:bytes.subarray(p, p + size), data});
    p += size;
  }
  return result;
}

function one(list, type, optional = false) {
  const found = list.filter(b => b.type === type);
  check(found.length === 1 || (optional && !found.length));
  return found[0];
}

function encoded(type, parts) {
  const size = 8 + parts.reduce((n, p) => n + p.length, 0);
  const out = new Uint8Array(size);
  set32(out, 0, size);
  for (let i = 0; i < 4; i++) out[4+i] = type.charCodeAt(i);
  let at = 8;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

function longValue(data, p, wide) {
  return wide ? view(data).getBigUint64(p) : BigInt(u32(data,p));
}

function setLong(data, p, wide, n) {
  check(n >= 0n && (wide ? n <= 0xffffffffffffffffn : n <= large), '时间长度超出当前视频格式范围');
  if (wide) view(data).setBigUint64(p,n);
  else set32(data,p,n);
}

function scale(value, from, to) { return (value * to + from / 2n) / from; }

function timeHeader(box, type) {
  const d = box.data, wide = d[0] === 1;
  check(d[0] <= 1);
  const main = wide ? 20 : 12;
  const durationAt = type === 'tkhd' ? main + 8 : main + 4;
  check(d.length >= durationAt + (wide ? 8 : 4));
  const value = longValue(d,durationAt,wide);
  const unknown = wide ? 0xffffffffffffffffn : large;
  return {d, wide, main, durationAt, first:u32(d,main), duration:value === unknown ? 0n : value};
}

function checkSampleTable(stbl, kind) {
  const list = boxes(stbl.data);
  for (const box of list) {
    if (['stco','co64','stsc','stts','ctts','stss'].includes(box.type)) {
      check(box.data.length >= 8 && u32(box.data,4) === 0, '该文件不是可合并的分段 MP4');
    } else if (box.type === 'stsz' || box.type === 'stz2') {
      check(box.data.length >= 12 && u32(box.data,8) === 0, '该文件不是可合并的分段 MP4');
    }
  }
  const stsd = one(list,'stsd').data;
  check(stsd.length >= 8 && u32(stsd,4) === 1);
  const entries = boxes(stsd,8);
  check(entries.length === 1);
  const [{type, data}] = entries;
  check((kind === 'video' ? videoFormats : audioFormats).has(type), '当前音视频编码暂不支持');
  check(data.length >= 28 && view(data).getUint16(6) === 1);
  const version = kind === 'audio' ? view(data).getUint16(8) : 0;
  check(version <= 1);
  const body = kind === 'video' ? 78 : 28 + version * 16;
  check(data.length >= body);
  for (const child of boxes(data,body)) {
    if (child.type === 'wave') boxes(child.data);
  }
}

function readEdits(edts, movieScale, targetScale) {
  const result = {lead:0n, media:0n, mediaDuration:0n};
  if (!edts) return result;
  const elst = one(boxes(edts.data),'elst').data;
  const wide = elst[0] === 1, width = wide ? 8 : 4, stride = width * 2 + 4;
  check(elst.length >= 8 && elst[0] <= 1);
  const count = u32(elst,4);
  check(count >= 1 && count <= 2 && elst.length === 8 + stride * count, '影片使用了复杂的剪辑时间线');
  for (let n = 0, p = 8; n < count; n++, p += stride) {
    const duration = scale(longValue(elst,p,wide),movieScale,targetScale);
    const media = wide ? view(elst).getBigInt64(p+width) : BigInt(view(elst).getInt32(p+width));
    check(u32(elst,p+2*width) === 0x10000 && (n === count-1 ? media >= 0n : media === -1n), '影片使用了复杂的剪辑时间线');
    setLong(elst,p,wide,duration);
    if (media === -1n) result.lead += duration;
    else {
      result.media = media;
      result.mediaDuration = duration;
      result.writeDuration = n => setLong(elst,p,wide,n);
      result.writeMedia = n => setLong(elst,p+width,wide,n);
    }
  }
  return result;
}

function inspectInit(source, targetScale, newIds) {
  check(source.init instanceof Uint8Array && source.init.length <= 4 * MiB);
  const top = boxes(Uint8Array.from(source.init));
  check(top.every(b => ['ftyp','moov','free','skip','sidx','styp','wide','pdin'].includes(b.type)), '初始化文件含有额外的媒体数据');
  const brand = one(top,'ftyp'), movie = boxes(one(top,'moov').data);
  check(brand.data.length >= 8 && brand.data.length % 4 === 0);
  const mvhd = one(movie,'mvhd'), mh = timeHeader(mvhd,'mvhd');
  check(mh.first > 0 && mh.d.length >= (mh.wide ? 112 : 100));
  const scaleIn = BigInt(mh.first);
  const outputScale = targetScale || scaleIn;
  const ext = boxes(one(movie,'mvex').data);
  check(ext.every(b => ['trex','mehd','trep'].includes(b.type)));
  const defaults = new Map();
  for (const box of ext.filter(b=>b.type === 'trex')) {
    check(box.data.length === 24);
    const id = u32(box.data,4);
    check(!defaults.has(id));
    defaults.set(id,box);
  }
  const propertyTracks = new Set();
  for (const box of ext.filter(b=>b.type === 'trep')) {
    // ISO BMFF permits an empty Track Extension Properties box. It has no
    // properties to carry into the new mvex once its source track is verified.
    check(box.data.length >= 8 && u32(box.data,0) === 0);
    const id = u32(box.data,4);
    check(defaults.has(id) && !propertyTracks.has(id));
    check(boxes(box.data,8).length === 0, '当前轨道使用了不支持的扩展属性');
    propertyTracks.add(id);
  }
  const tracks = new Map();
  for (const trak of movie.filter(b => b.type === 'trak')) {
    check(newIds.size < 2, '当前视频含有多余的音轨或画轨');
    const children = boxes(trak.data);
    check(!children.some(b => b.type === 'tref'), '当前视频使用了相互引用的轨道');
    const tk = timeHeader(one(children,'tkhd'),'tkhd');
    const originalId = tk.first;
    check(originalId && !tracks.has(originalId));
    const newId = newIds.size + 1;
    newIds.add(newId);
    set32(tk.d,tk.main,newId);
    const mdia = boxes(one(children,'mdia').data);
    const handler = text(one(mdia,'hdlr').data,8);
    const kind = handler === 'vide' ? 'video' : handler === 'soun' ? 'audio' : '';
    check(kind, '当前文件含有不支持的轨道');
    const md = timeHeader(one(mdia,'mdhd'),'mdhd');
    check(md.first > 0);
    const minf = boxes(one(mdia,'minf').data);
    const dref = one(boxes(one(minf,'dinf').data),'dref').data;
    check(dref.length >= 8 && u32(dref,4) === 1);
    const refs = boxes(dref,8);
    check(refs.length === 1 && refs[0].type === 'url ' && refs[0].data.length >= 4 && (full(refs[0]) & 1), '该文件引用了外部媒体');
    checkSampleTable(one(minf,'stbl'),kind);
    const trex = defaults.get(originalId);
    check(trex && u32(trex.data,8) === 1);
    set32(trex.data,4,newId);
    const edits = readEdits(one(children,'edts',true),scaleIn,outputScale);
    const mediaScale = BigInt(md.first);
    const pto = source.presentationTimeOffset ?? 0;
    const ptoScale = source.presentationTimescale ?? 1;
    check(Number.isSafeInteger(pto) && pto >= 0 && Number.isSafeInteger(ptoScale) && ptoScale > 0);
    check(!pto || (!edits.lead && !edits.media), '视频时间偏移与剪辑列表无法合并');
    const offset = scale(BigInt(pto),BigInt(ptoScale),mediaScale);
    tracks.set(originalId,{kind,newId,trak,trex,tk,md,edits,mediaScale,offset,
      declaredDuration:scale(tk.duration,scaleIn,outputScale),end:0n,displayEnd:0n,seen:false});
  }
  check(defaults.size === tracks.size && tracks.size > 0);
  const kinds = [...tracks.values()].map(t => t.kind);
  check(source.kind === 'muxed' ? kinds.length === 2 && new Set(kinds).size === 2 :
    kinds.length === 1 && kinds[0] === source.kind, '实际音画轨道与播放列表不符');
  return {mvhd,mh,brand,tracks,outputScale};
}

function readTfhd(box, track) {
  const d = box.data, flags = full(box);
  check(d.length >= 8 && d[0] === 0 && !(flags & ~0x02003a), '该分段含有绝对偏移或不支持的寻址方式');
  let p = 8;
  function field(bit, index) {
    if (!(flags & bit)) return u32(track.trex.data,index);
    check(p + 4 <= d.length);
    p += 4;
    return u32(d,p-4);
  }
  check(field(2,8) === 1);
  const duration = field(8,12), size = field(16,16);
  const sampleFlags = field(32,20);
  check(p === d.length);
  set32(d,4,track.newId);
  return {duration,size,sampleFlags,moofBase:!!(flags & 0x020000)};
}

function readRun(box, defaults, run, payloadStart, payloadEnd, base) {
  const d = box.data, flags = full(box);
  check(d.length >= 8 && d[0] <= 1 && !(flags & ~0xf05));
  const count = u32(d,4);
  check(count > 0 && count <= 1000000, '视频分段包含异常的样本数');
  let p = 8;
  if (flags & 1) {
    check(p + 4 <= d.length);
    run.byte = base + view(d).getInt32(p); p += 4;
  }
  if ((flags & 4) && (flags & 0x400)) reject();
  let firstFlags = defaults.sampleFlags;
  if (flags & 4) {firstFlags = u32(d,p); p += 4;}
  const fields = [0x100,0x200,0x400,0x800].filter(bit => flags & bit).length;
  check(d.length === p + fields * 4 * count);
  if (flags & 0x400) firstFlags = u32(d,p + (flags & 0x100 ? 4 : 0) + (flags & 0x200 ? 4 : 0));
  run.firstFlags ??= firstFlags;
  check(run.byte >= payloadStart && run.byte < payloadEnd, '媒体样本不在声明的文件范围内');
  const begin = run.byte;
  if (!(flags & 0xb00)) {
    check(defaults.size > 0 && defaults.duration > 0);
    if (run.displayStart === null || run.time < run.displayStart) run.displayStart = run.time;
    run.byte += defaults.size * count;
    run.time += BigInt(defaults.duration) * BigInt(count);
    if (run.time > run.displayEnd) run.displayEnd = run.time;
  } else {
    let durationSum = 0, lastDisplay = 0, firstDisplay = Infinity;
    const dv = view(d);
    for (let i = 0; i < count; i++) {
      let dt = defaults.duration, size = defaults.size, cto = 0;
      if (flags & 0x100) { dt = dv.getUint32(p); p += 4; }
      if (flags & 0x200) { size = dv.getUint32(p); p += 4; }
      if (flags & 0x400) p += 4;
      if (flags & 0x800) { cto = d[0] ? dv.getInt32(p) : dv.getUint32(p); p += 4; }
      check(size > 0 && dt > 0);
      run.byte += size;
      firstDisplay = Math.min(firstDisplay,durationSum + cto);
      durationSum += dt;
      lastDisplay = Math.max(lastDisplay,durationSum + cto);
    }
    const displayEnd = run.time + BigInt(lastDisplay);
    const displayStart = run.time + BigInt(firstDisplay);
    if (run.displayStart === null || displayStart < run.displayStart) run.displayStart = displayStart;
    if (displayEnd > run.displayEnd) run.displayEnd = displayEnd;
    run.time += BigInt(durationSum);
  }
  check(run.byte <= payloadEnd, '视频分段缺少媒体数据');
  return [begin,run.byte];
}

function before(a,b) { return a.num * b.den < b.num * a.den; }

function examine(moof, attached, mdat, input) {
  const copy = Uint8Array.from(moof.bytes);
  const children = boxes(boxes(copy)[0].data);
  const mfhd = one(children,'mfhd');
  check(mfhd.data.length === 8 && mfhd.data[0] === 0);
  const trafs = children.filter(b => b.type === 'traf');
  check(trafs.length > 0 && trafs.length <= input.tracks.size);
  const payloadEnd = mdat.end - moof.start;
  const payloadStart = payloadEnd - mdat.data.length;
  const ranges = [];
  let time, priorEnd = 0;
  const seen = new Set();
  for (const traf of trafs) {
    const entries = boxes(traf.data);
    const head = one(entries,'tfhd');
    check(head.data.length >= 8);
    const track = input.tracks.get(u32(head.data,4));
    check(track && !seen.has(track));
    const defaults = readTfhd(head,track);
    const base = defaults.moofBase || !seen.size ? 0 : priorEnd;
    seen.add(track);
    const tfdt = one(entries,'tfdt').data, wide = tfdt[0] === 1;
    check(tfdt[0] <= 1 && tfdt.length === (wide ? 12 : 8));
    const start = longValue(tfdt,4,wide) - track.offset;
    check(start >= 0n && (!track.seen || start >= track.end), '音画分段时间不连续');
    setLong(tfdt,4,wide,start);
    const timer = {num:(start - track.edits.media) * input.outputScale + track.edits.lead * track.mediaScale,
      den:track.mediaScale * input.outputScale};
    if (!time || before(timer,time)) time = timer;
    const run = {byte:base,time:start,displayEnd:start,displayStart:null};
    const runs = entries.filter(b => b.type === 'trun');
    check(runs.length > 0);
    for (const trun of runs) ranges.push(readRun(trun,defaults,run,payloadStart,payloadEnd,base));
    if (input.span) {
      // Inside one live segment, tfdt and the preceding samples' durations
      // use the same integer clock. An unfilled interval is missing media.
      check(!track.seen || start === track.end, '直播分段内部缺失音频或视频样本');
      const seconds = ticks => {
        const value = Number(ticks - track.edits.media);
        check(Number.isSafeInteger(value), '直播轨道的时钟超出支持范围');
        return value / Number(track.mediaScale) + Number(track.edits.lead) / Number(input.outputScale);
      };
      input.span.start = Math.min(input.span.start, seconds(run.displayStart));
      input.span.end = Math.max(input.span.end, seconds(run.displayEnd));
      input.span.sync ??= !(run.firstFlags & 0x10000) && (run.firstFlags >>> 24 & 3) === 2;
    }
    priorEnd = run.byte;
    if (input.normalizeOrigin && !track.seen) track.first = {start,displayStart:run.displayStart,tfdt,wide};
    track.seen = true;
    track.end = run.time;
    if (run.displayEnd > track.displayEnd) track.displayEnd = run.displayEnd;
  }
  ranges.sort((a,b) => a[0]-b[0]);
  check(ranges.every((r,i) => !i || ranges[i-1][1] <= r[0]), '视频分段样本范围重叠');
  let payload = [attached];
  if (u32(mdat.bytes,0) === 0) {
    // A zero length extends to EOF. Give it an explicit size before adding
    // later fragments; the media offset and header length stay unchanged.
    const header = Uint8Array.from(mdat.bytes.subarray(0,8));
    set32(header,0,mdat.bytes.length);
    payload = [attached.subarray(0,attached.length-mdat.bytes.length),header,mdat.data];
  }
  return {copy,payload,size:copy.length+attached.length,sequence:mfhd.data,time};
}

async function* fragments(source,input) {
  for await (const bytes of source.fragments) {
    check(bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= 128 * MiB, '单个视频分段太大或为空');
    const top = boxes(bytes);
    let count = 0;
    for (let i = 0; i < top.length; i++) {
      const moof = top[i];
      if (['styp','sidx','ssix','mfra','free','skip','emsg','prft'].includes(moof.type)) continue;
      check(moof.type === 'moof', '当前视频不是可合并的分段 MP4');
      while (['free','skip'].includes(top[i+1]?.type)) i++;
      const mdat = top[++i];
      check(mdat?.type === 'mdat' && mdat.data.length > 0, 'MP4 分段缺少媒体数据');
      count++;
      yield examine(moof,bytes.subarray(moof.end,mdat.end),mdat,input);
    }
    check(count > 0, 'MP4 分段缺少画面或声音');
  }
}

function normalizePair(inputs, firstParts) {
  // HLS does not provide a DASH-style presentationTimeOffset. Compare both
  // first fragments in seconds, retaining track delays and decoder preroll.
  const members = inputs.map(input=>[...input.tracks.values()][0]);
  let origin, decodeOrigin;
  for (const t of members) {
    check(t.first, '收到了空的音轨或画轨');
    const editedStart = t.first.displayStart - t.edits.media;
    const available = editedStart < t.first.start ? editedStart : t.first.start;
    const time = {num:available > 0n ? available : 0n,den:t.mediaScale};
    const decodeTime = {num:t.first.start,den:t.mediaScale};
    if (!origin || before(time,origin)) origin = time;
    if (!decodeOrigin || before(decodeTime,decodeOrigin)) decodeOrigin = decodeTime;
  }
  members.forEach((t,i)=>{
    const first = t.first;
    const common = scale(origin.num,origin.den,t.mediaScale);
    const commonDecode = scale(decodeOrigin.num,decodeOrigin.den,t.mediaScale);
    // An edit can already subtract a media epoch. Shift that edit with
    // its media to avoid applying it twice. The movie's leading edit stays.
    const limit = common + t.edits.media;
    const shift = commonDecode < limit ? commonDecode : limit;
    if (shift) {
      t.originAdjusted = true;
      t.offset += shift;
      t.end -= shift;
      t.displayEnd -= shift;
      t.edits.media -= shift - common;
      t.edits.writeMedia?.(t.edits.media);
      setLong(first.tfdt,4,first.wide,first.start-shift);
      const part = firstParts[i].value;
      part.time.num -= common * inputs[i].outputScale;
    }
    delete t.first;
  });
}

function initFile(inputs, tracks) {
  const root = inputs[0], scaleOut = root.outputScale;
  let movieDuration = 0n;
  for (const t of tracks) {
    check(t.seen, '收到了空的音轨或画轨');
    const effective = t.displayEnd > t.edits.media ? t.displayEnd - t.edits.media : 0n;
    const observed = scale(effective,t.mediaScale,scaleOut);
    let included = t.edits.mediaDuration || observed;
    if (t.originAdjusted && observed < included) included = observed;
    t.edits.writeDuration?.(included);
    const duration = (!t.offset && t.declaredDuration) || (included + t.edits.lead);
    setLong(t.tk.d,t.tk.durationAt,t.tk.wide,duration);
    // mdhd uses the media clock. Composition offsets and leading empty edits
    // are accounted for in tkhd/mvhd and must not inflate the media duration.
    const mediaDuration = t.offset ? t.end : (t.md.duration || t.end);
    setLong(t.md.d,t.md.durationAt,t.md.wide,mediaDuration);
    if (duration > movieDuration) movieDuration = duration;
  }
  setLong(root.mh.d,root.mh.durationAt,root.mh.wide,movieDuration);
  set32(root.mh.d,root.mh.wide ? 108 : 96,tracks.length+1);
  function finite(box) {
    if (u32(box.bytes,0) === 0) set32(box.bytes,0,box.bytes.length);
    return box.bytes;
  }
  const mvex = encoded('mvex',tracks.map(t=>finite(t.trex)));
  const moov = encoded('moov',[finite(root.mvhd),...tracks.map(t=>finite(t.trak)),mvex]);
  return [finite(root.brand),moov];
}

// Probe each rendition on its original presentation clock. A rolling HLS
// media sequence number is local to its playlist, never an A/V time stamp.
export function liveTrackProbe(kind, init) {
  const input = inspectInit({kind,init}, undefined, new Set());
  const track = [...input.tracks.values()][0];
  return async bytes => {
    track.seen = false;
    track.end = 0n;
    track.displayEnd = 0n;
    input.span = {start:Infinity,end:-Infinity};
    for await (const _part of fragments({fragments:[bytes]},input)) { /* verify all samples */ }
    return input.span;
  };
}

// A pair is staged until every sample of both renditions validates. The
// caller writes its payload to disk and keeps only the most recent header.
export function livePairMux(videoInit, audioInit) {
  const ids = new Set();
  const video = inspectInit({kind:'video',init:videoInit},undefined,ids);
  const audio = inspectInit({kind:'audio',init:audioInit},video.outputScale,ids);
  const inputs = [video,audio], tracks = inputs.flatMap(input => [...input.tracks.values()]);
  for (const input of inputs) input.normalizeOrigin = true;
  for (const t of tracks) {
    t.declaredDuration = 0n;
    t.md.duration = 0n;
    t.edits.mediaDuration = 0n;
  }
  let sequence = 0;
  return async (videoBytes, audioBytes) => {
    const streams = [videoBytes,audioBytes].map((bytes,i) => fragments({fragments:[bytes]},inputs[i]));
    const next = await Promise.all(streams.map(stream => stream.next()));
    if (!sequence) normalizePair(inputs,next);
    const parts = [];
    while (!next.every(part => part.done)) {
      const i = next[0].done || (!next[1].done && before(next[1].value.time,next[0].value.time)) ? 1 : 0;
      const part = next[i].value;
      check(++sequence <= 100000, '直播分段数过多');
      set32(part.sequence,4,sequence);
      parts.push(part.copy,...part.payload);
      next[i] = await streams[i].next();
    }
    return {header:new Blob(initFile(inputs,tracks)), body:new Blob(parts)};
  };
}

export async function muxFmp4(tracks, {normalizeCommonOrigin = false, expectedPairDuration, onError} = {}) {
  check(Array.isArray(tracks) && tracks.length >= 1 && tracks.length <= 2);
  check(tracks.every(s=>s && ['muxed','video','audio'].includes(s.kind) &&
    (s.fragments?.[Symbol.asyncIterator] || s.fragments?.[Symbol.iterator])));
  const sources = [...tracks].sort((a,b) => Number(a.kind === 'audio') - Number(b.kind === 'audio'));
  const ids = new Set(), inputs = [];
  for (const source of sources) inputs.push(inspectInit(source,inputs[0]?.outputScale,ids));
  if(expectedPairDuration!==undefined){
    check(inputs.length===2 && Number.isFinite(expectedPairDuration) && expectedPairDuration>0);
    for(const input of inputs)input.span={start:Infinity,end:-Infinity};
  }
  const media = inputs.flatMap(input=>[...input.tracks.values()]);
  check(media.filter(t=>t.kind === 'video').length === 1 && media.filter(t=>t.kind === 'audio').length <= 1, '未找到可保存的画面或配对音轨');
  const normalize = normalizeCommonOrigin && sources.length === 2 && sources.every(s=>!s.presentationTimeOffset);
  for (const input of inputs) input.normalizeOrigin = normalize;
  const iterators = sources.map((s,i)=>fragments(s,inputs[i]));
  const parts = [];
  let size = 0;
  try {
    const next = await Promise.all(iterators.map(i=>i.next()));
    if (normalize) normalizePair(inputs,next);
    while (next.some(item => !item.done)) {
      let index = next.findIndex(item => !item.done);
      for (let i = index+1; i < next.length; i++) {
        if (!next[i].done && before(next[i].value.time,next[index].value.time)) index=i;
      }
      const part = next[index].value;
      size += part.size;
      check(size <= maxOutput && parts.length < 100000, '视频超过可合并的大小');
      set32(part.sequence,4,parts.length+1);
      parts.push(new Blob([part.copy,...part.payload]));
      next[index] = await iterators[index].next();
    }
    if(expectedPairDuration!==undefined){
      const [a,b]=inputs.map(i=>i.span);
      check([a,b].every(s=>Math.abs(s.start)<1 && Math.abs(s.end-expectedPairDuration)<=1.1) &&
        Math.abs(a.start-b.start)<=0.3 && Math.abs(a.end-b.end)<=0.5,'音视频时间与发布方声明不一致');
    }
    const init = initFile(inputs,media);
    return new Blob([...init,...parts],{type:'video/mp4'});
  } catch (error) {
    // Stop a prefetched peer before waiting for its pending iterator to close.
    onError?.(error);
    if (error instanceof RangeError || error instanceof TypeError && /DataView/.test(error.message)) reject('MP4 初始化或分段数据不完整');
    throw error;
  } finally {
    await Promise.allSettled(iterators.map(iterator=>iterator.return()));
  }
}
