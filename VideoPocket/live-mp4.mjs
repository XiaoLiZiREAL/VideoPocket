// A mid-broadcast fMP4 can start millions of ticks into the live timeline.
// Rebase both tracks against the same instant so local playback starts near zero.
function check(value) {
  if (!value) throw new Error('这种直播 MP4 的时间轴或分段结构暂不支持，请使用标签页录制。');
}

function* boxes(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let at = 0;
  while (at < bytes.length) {
    check(at + 8 <= bytes.length);
    let size = view.getUint32(at), header = 8;
    if (size === 1) {
      check(at + 16 <= bytes.length);
      size = Number(view.getBigUint64(at + 8)); header = 16;
    }
    if (!size) size = bytes.length - at;
    check(size >= header && size <= bytes.length - at);
    const type = String.fromCharCode(...bytes.subarray(at + 4, at + 8));
    yield {type, bytes:bytes.subarray(at, at + size), data:bytes.subarray(at + header, at + size)};
    at += size;
  }
}
const view = data => new DataView(data.buffer, data.byteOffset, data.byteLength);
const ofType = (data, type) => [...boxes(data)].filter(box => box.type === type);
function one(data, type) {
  const found = ofType(data,type);
  check(found.length === 1);
  return found[0].data;
}
function zeroDuration(data, narrowOffset, wideOffset) {
  check(data[0] <= 1);
  const d = view(data);
  if (data[0] === 1) d.setBigUint64(wideOffset, 0n);
  else d.setUint32(narrowOffset, 0);
}

export function createLiveMp4Clock(init) {
  const movie = one(init, 'moov'), tracks = new Map();
  const mvhd = one(movie,'mvhd');
  zeroDuration(mvhd, 16, 24);
  const movieScale = view(mvhd).getUint32(mvhd[0] ? 20 : 12);
  for (const trak of ofType(movie,'trak')) {
    const tk = one(trak.data,'tkhd');
    zeroDuration(tk, 20, 28);
    const id = view(tk).getUint32(tk[0] ? 20 : 12);
    const md = one(one(trak.data,'mdia'),'mdhd');
    zeroDuration(md,16,24);
    const scale = view(md).getUint32(md[0] ? 20 : 12);
    check(id && scale && !tracks.has(id));
    tracks.set(id,{scale:BigInt(scale)});
    // Keep ordinary encoder priming but decline edit lists that refer to a
    // separate movie interval or a large absolute media epoch.
    for (const edts of ofType(trak.data,'edts')) {
      const elst = one(edts.data,'elst'), d = view(elst);
      const count = d.getUint32(4);
      check(elst[0] <= 1 && (count === 1 || count === 2));
      const wide = !!elst[0];
      const width = wide ? 8 : 4;
      for (let i = 0; i < count; i++) {
        const at = 8 + i * (2 * width + 4);
        const duration = wide ? d.getBigUint64(at) : BigInt(d.getUint32(at));
        const start = wide ? d.getBigInt64(at + width) : BigInt(d.getInt32(at + width));
        check(d.getUint32(at + 2 * width) === 65536);
        if (i < count - 1) check(start === -1n && duration <= 2n * BigInt(movieScale));
        else check(duration === 0n && start >= 0n && start <= 2n * BigInt(scale));
      }
    }
  }
  for (const mvex of ofType(movie,'mvex')) {
    for (const mehd of ofType(mvex.data,'mehd')) zeroDuration(mehd.data,4,4);
  }
  let origin, sequence = 0;
  return {
    fragment(bytes) {
      const refs = [], parts = [];
      let waitingForData = false;
      for (const box of boxes(bytes)) {
        if (box.type === 'moof') {
          check(!waitingForData);
          waitingForData = true;
          view(one(box.data,'mfhd')).setUint32(4, ++sequence);
          for (const traf of ofType(box.data,'traf')) {
            const header = view(one(traf.data,'tfhd'));
            check(!(header.getUint32(0) & 1)); // absolute original-file offset
            const track = tracks.get(header.getUint32(4)); check(track);
            const time = one(traf.data,'tfdt'), d = view(time);
            check(time[0] <= 1);
            const wide = time[0] === 1;
            refs.push({track, wide, d, start:wide ? d.getBigUint64(4) : BigInt(d.getUint32(4))});
          }
        } else if (box.type === 'mdat') {
          check(waitingForData && box.data.length); waitingForData = false;
        } else if (!['free','skip'].includes(box.type)) {
          check(!waitingForData && ['styp','sidx','ssix','prft','emsg','mfra'].includes(box.type));
          // Drop stale indexes and timing metadata with coordinates in the original stream.
          continue;
        }
        parts.push(box.bytes);
      }
      check(!waitingForData && refs.length);
      if (!origin) {
        check(new Set(refs.map(r => r.track)).size === tracks.size);
        origin = refs.reduce((a,b) => a.start * b.track.scale <= b.start * a.track.scale ? a : b);
        origin = {time:origin.start, scale:origin.track.scale};
      }
      for (const {track,wide,d,start} of refs) {
        check(track.last === undefined || start > track.last);
        const adjusted = start - origin.time * track.scale / origin.scale;
        check(adjusted >= 0n);
        if (wide) d.setBigUint64(4, adjusted);
        else d.setUint32(4, Number(adjusted));
        track.last = start;
      }
      return new Blob(parts, {type:'video/mp4'});
    }
  };
}
