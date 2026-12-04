// Verification is deliberately limited to the transport and fragment shapes
// the lossless H.264/ADTS path understands. Other segments stay in their TS container.
function check(value) {
  if (!value) throw new Error('Unverified TS/MP4 payload');
}

function u32(bytes, pos) {
  check(pos + 4 <= bytes.length);
  return bytes[pos] * 0x1000000 + (bytes[pos+1] << 16) + (bytes[pos+2] << 8) + bytes[pos+3];
}

const pidAt = (bytes, i) => ((bytes[i] & 31) << 8) | bytes[i+1];

function payloadOffset(ts, i) {
  const control = ts[i+3];
  check(ts[i] === 0x47 && !(ts[i+1] & 0x80) && !(control & 0xc0) && (control & 0x30));
  if (!(control & 0x10)) return i+188;
  const start = i + (control & 0x20 ? 5+ts[i+4] : 4);
  check(start < i+188);
  return start;
}

function section(ts, start, end, type) {
  // Multi-packet PSI is left to a full TS demuxer.
  check(ts[start] === 0);
  const p=start+1, size=((ts[p+1] & 15) << 8) | ts[p+2];
  const last=p+3+size;
  check(ts[p] === type && (ts[p+1] & 0xf0) === 0xb0 && size >= 9 && last <= end);
  check((ts[p+5] & 1) && ts[p+6] === 0 && ts[p+7] === 0);
  let crc = 0xffffffff;
  for (let i=p;i<last;i++) {
    crc ^= ts[i] << 24;
    for (let j=0;j<8;j++) crc = crc & 0x80000000 ? (crc << 1) ^ 0x04c11db7 : crc << 1;
  }
  check(crc === 0);
  for (let i=last;i<end;i++) check(ts[i] === 0xff);
  return ts.subarray(p,last-4);
}

function descriptors(table, pos, size) {
  const end=pos+size;
  check(end <= table.length);
  while (pos<end) {
    check(pos+2<=end && table[pos] !== 0x09);
    pos+=2+table[pos+1];
  }
  check(pos===end);
  return end;
}

function programs(ts, single) {
  let program, pmt, av;
  for (let i=0;i<ts.length;i+=188) {
    const pid=pidAt(ts,i+1), start=payloadOffset(ts,i);
    if (start===i+188 || pid===0x1fff) continue;
    if (pid===0 || pid===pmt) {
      check(ts[i+1] & 0x40);
      const t=section(ts,start,i+188,pid===0 ? 0 : 2);
      if (pid===0) {
        check(t.length===12);
        const number=t[8]*256+t[9], next=pidAt(t,10);
        check(number && next>=32 && next<0x1fff && (!pmt || (next===pmt && number===program)));
        program=number; pmt=next;
      } else {
        check(t.length>=12 && t[3]*256+t[4]===program);
        let pos=descriptors(t,12,((t[10]&15)<<8)|t[11]);
        const pair={};
        while (pos<t.length) {
          check(pos+5<=t.length);
          const kind=t[pos]===0x1b?'video':t[pos]===0x0f?'audio':undefined, id=pidAt(t,pos+1);
          check(kind && !pair[kind] && id>=32 && id<0x1fff && id!==pmt);
          pair[kind]=id;
          pos=descriptors(t,pos+5,((t[pos+3]&15)<<8)|t[pos+4]);
        }
        check(single ? pair[single] && Object.keys(pair).length === 1 : pair.audio && pair.video && pair.audio!==pair.video);
        check(!av || (av.audio===pair.audio && av.video===pair.video));
        av=pair;
      }
    } else if (pid<32) {
      // A service-information PID cannot carry another undeclared PES.
      check(pid!==1 && (!(ts[i+1]&0x40) || ts[start]!==0 || ts[start+1]!==0 || ts[start+2]!==1));
    }
    else check(av && (pid===av.audio || pid===av.video));
  }
  check(av);
  return av;
}

export function isAvcAacTransportPrefix(bytes) {
  const packets = bytes.subarray(0, bytes.byteLength - bytes.byteLength % 188);
  try { return !!programs(packets); } catch { return false; }
}

function pesClock(ts, p, prefix) {
  check((ts[p]>>4)===prefix && (ts[p]&ts[p+2]&ts[p+4]&1));
  return (ts[p]&14)*0x20000000 + ts[p+1]*0x400000 + (ts[p+2]>>1)*0x8000 + ts[p+3]*128 + (ts[p+4]>>1);
}

function copyElementary(ts, pid, video, dest, start) {
  let write=start, remaining=0, counter;
  const anchors=[];
  for (let i=0;i<ts.length;i+=188) {
    if (pidAt(ts,i+1)!==pid) continue;
    let p=payloadOffset(ts,i);
    if (p===i+188) continue;
    const cc=ts[i+3]&15;
    check(counter===undefined || cc===((counter+1)&15));
    counter=cc;
    if (ts[i+1]&0x40) {
      check(remaining<=0 && p+9<=i+188 && ts[p]===0 && ts[p+1]===0 && ts[p+2]===1);
      check(video ? (ts[p+3]&0xf0)===0xe0 : (ts[p+3]&0xe0)===0xc0);
      check((ts[p+6]&0xf0)===0x80); // PES header and no PES scrambling
      const length=ts[p+4]*256+ts[p+5], header=ts[p+8];
      check(length===0 ? video : length>=header+3);
      const timing=ts[p+7]>>6;
      check((timing===2 || timing===3) && header>=(timing===3?10:5) && p+9+header<=i+188);
      const pts=pesClock(ts,p+9,timing);
      anchors.push({offset:write-start,pts,dts:timing===3?pesClock(ts,p+14,1):pts});
      remaining=length ? length-header-3 : -1;
      p+=9+header;
      check(p<=i+188);
    }
    const n=i+188-p;
    check(remaining<0 || remaining>=n);
    dest.set(ts.subarray(p,i+188),write);
    write+=n;
    if (remaining>=0) remaining-=n;
  }
  check(write>start && remaining<=0);
  return {bytes:dest.subarray(start,write),anchors};
}

function* videoNals(bytes) {
  let start, prefix, zeros=0;
  for (let i=0;i<bytes.length;i++) {
    if (bytes[i]===0) { zeros++; continue; }
    if (bytes[i]===1 && zeros>=2) {
      if (start!==undefined) {
        // Longer zero runs may contain CABAC padding from the previous NAL.
        // Without parsing its slice we cannot prove those bytes were preserved.
        check(zeros<=3 && i-zeros>start);
        yield {data:bytes.subarray(start,i-zeros),offset:prefix};
      } else check(i===zeros);
      prefix=i-zeros; start=i+1;
    } else check(start!==undefined);
    zeros=0;
  }
  check(start!==undefined && start<bytes.length);
  yield {data:bytes.subarray(start),offset:prefix};
}

const audioRates=[96000,88200,64000,48000,44100,32000,24000,22050,16000,12000,11025,8000,7350];
function* audioFrames(bytes, scale) {
  let configuration;
  for (let i=0;i<bytes.length;) {
    check(i+7<=bytes.length && bytes[i]===0xff && (bytes[i+1]&0xf6)===0xf0 && !(bytes[i+6]&3));
    const rate=(bytes[i+2]>>2)&15, channels=((bytes[i+2]&1)<<2)|(bytes[i+3]>>6);
    const config=((bytes[i+2]>>6)<<8)|(rate<<3)|channels;
    check(audioRates[rate]===scale && channels && (configuration===undefined || config===configuration));
    configuration=config;
    const size=((bytes[i+3]&3)<<11)|(bytes[i+4]<<3)|(bytes[i+5]>>5);
    const header=bytes[i+1]&1 ? 7 : 9;
    check(size>header && i+size<=bytes.length);
    yield {data:bytes.subarray(i+header,i+size),offset:i};
    i+=size;
  }
}

function* boxes(bytes) {
  for (let i=0;i<bytes.length;) {
    const size=u32(bytes,i);
    check(size>=8 && i+size<=bytes.length);
    yield {name:String.fromCharCode(...bytes.subarray(i+4,i+8)),size,data:bytes.subarray(i+8,i+size)};
    i+=size;
  }
}

function uniqueBox(parent, name) {
  let found;
  for (const child of boxes(parent)) if (child.name===name) { check(!found); found=child.data; }
  check(found);
  return found;
}

function trackScales(init, ids) {
  const scales=new Map();
  for (const trak of boxes(uniqueBox(init,'moov'))) {
    if (trak.name!=='trak') continue;
    const tkhd=uniqueBox(trak.data,'tkhd'), mdia=uniqueBox(trak.data,'mdia');
    const mdhd=uniqueBox(mdia,'mdhd'), handler=uniqueBox(mdia,'hdlr');
    check(tkhd[0]<=1 && mdhd[0]<=1);
    const id=u32(tkhd,tkhd[0]?20:12), scale=u32(mdhd,mdhd[0]?20:12);
    const type=String.fromCharCode(...handler.subarray(8,12));
    check(scale && !scales.has(id) && (id===ids.audio ? type==='soun' : id===ids.video && type==='vide' && scale===90000));
    scales.set(id,scale);
  }
  check(scales.size===Object.keys(ids).length);
  return scales;
}

function baseTime(tfdt) {
  check((u32(tfdt,0)===0 && tfdt.length===8) || (u32(tfdt,0)===0x01000000 && tfdt.length===12));
  return tfdt[0] ? u32(tfdt,4)*0x100000000+u32(tfdt,8) : u32(tfdt,4);
}

function sameBytes(expected, actual) {
  check(expected && expected.length===actual.length);
  for (let i=0;i<actual.length;i++) check(expected[i]===actual[i]);
}

function compareRun(trun, media, offset, source, video, scale, base, splitVideo=false) {
  const full=u32(trun,0), flags=full&0xffffff, count=u32(trun,4);
  check((full>>>24)<=1 && !(flags & ~0xf05) && (flags&0x301)===0x301 && count && u32(trun,8)===offset);
  check(Number.isSafeInteger(base) && base<=0x1ffffffff); // Ambiguous 33-bit TS wrap stays in TS.
  const expected=video ? videoNals(source.bytes) : audioFrames(source.bytes,scale);
  let p=12+(flags&4 ? 4 : 0), pos=0, dts=base, anchorIndex=0;
  function compareAnchor(byteOffset,pts) {
    let next=source.anchors[anchorIndex];
    // A split video track can repeat the next picture's clock in multiple PES
    // headers before its access-unit delimiter. All of those anchors must
    // describe the very same PTS and DTS before comparing them to the MP4.
    if (splitVideo) {
      let following=source.anchors[anchorIndex+1];
      while (following && following.offset<=byteOffset && next.dts===following.dts && next.pts===following.pts) {
        next=following;
        anchorIndex++;
        following=source.anchors[anchorIndex+1];
      }
    }
    const withinPES = splitVideo && next && next.offset<=byteOffset &&
      (!source.anchors[anchorIndex+1] || source.anchors[anchorIndex+1].offset>byteOffset);
    // A PES timestamp identifies the first access unit commencing within it.
    // Some HLS encoders begin that PES with the tail of the previous picture.
    if (!next || (next.offset!==byteOffset && !withinPES)) {
      check(!video && anchorIndex>0 && (!next || next.offset>byteOffset));
      return; // AAC frames between PES anchors have exactly 1024 sample periods.
    }
    // A new fragment's first AU and every video AU must agree to clock rounding.
    // Inside audio PES groups, encoders can stagger AAC clocks within an audio
    // frame. Never tolerate more than a single AAC frame or 20ms at an anchor.
    const roundoff=Math.ceil(90000/scale);
    const tolerance=video || !anchorIndex ? roundoff : Math.min(1800,1024*90000/scale);
    check(Math.abs(next.dts-dts/scale*90000)<=tolerance && Math.abs(next.pts-pts/scale*90000)<=tolerance);
    anchorIndex++;
  }
  for (let i=0;i<count;i++) {
    const duration=u32(trun,p);
    check(video ? duration>0 : duration===1024);
    p+=4;
    const end=pos+u32(trun,p);
    p+=4+(flags&0x400 ? 4 : 0);
    let cts=0;
    if (flags&0x800) {
      cts=u32(trun,p); p+=4;
      if (full>>>24) cts|=0;
    }
    check(pos<end && end<=media.length && p<=trun.length);
    if (video) {
      let first=true, picture=false;
      while (pos<end) {
        const length=u32(media,pos);
        pos+=4;
        check(length && pos+length<=end);
        const type=media[pos]&31;
        check(!(media[pos]&0x80) && type>0 && type<24 && (type===9)===first);
        const unit=expected.next().value;
        check(unit);
        if (first) compareAnchor(unit.offset,dts+cts);
        first=false;
        if (type>=1 && type<=5) picture=true;
        sameBytes(unit.data,media.subarray(pos,pos+length));
        pos+=length;
      }
      check(picture);
    } else {
      const unit=expected.next().value;
      check(unit);
      compareAnchor(unit.offset,dts+cts);
      sameBytes(unit.data,media.subarray(pos,end));
      pos=end;
    }
    dts+=duration;
  }
  check(p===trun.length && pos===media.length && expected.next().done && anchorIndex===source.anchors.length);
}

// RFC 8216 packed AAC carries its first sample's 33-bit MPEG timestamp in
// an ID3 PRIV frame. A naked ADTS file or an unrelated ID3 tag cannot align it.
function packedAudio(input) {
  const tagSize = p => {
    check(p+4<=input.length && !(0x80 & (input[p]|input[p+1]|input[p+2]|input[p+3])));
    return ((input[p]*128 + input[p+1])*128 + input[p+2])*128 + input[p+3];
  };
  const text=(p,n)=>String.fromCharCode(...input.subarray(p,p+n));
  check(text(0,3)==='ID3' && [3,4].includes(input[3]) && !input[4] && !input[5]);
  const end=10+tagSize(6);
  check(end < input.length && text(10,4)==='PRIV' && input[18]===0 && input[19]===0);
  const length=input[3]===4?tagSize(14):u32(input,14);
  const owner='com.apple.streaming.transportStreamTimestamp';
  check(length===owner.length+9 && 20+length===end && text(20,owner.length)===owner && input[end-9]===0);
  const high=u32(input,end-8);
  check(high<=1);
  const dts=high*0x100000000+u32(input,end-4);
  return {bytes:input.subarray(end),anchors:[{offset:0,dts,pts:dts}]};
}

export function verifyTransmuxedSegment(input, output, init, single) {
  try {
    check(input instanceof Uint8Array && output instanceof Uint8Array && input.length &&
      (!single || single==='video' || single==='audio'));
    const packed=single==='audio' && input[0]===0x49;
    check(packed || input.length%188===0);
    const ids=packed?{audio:0}:programs(input,single), storage=packed?null:new Uint8Array(input.length);
    const video=ids.video!==undefined ? copyElementary(input,ids.video,true,storage,0) : null;
    const audio=packed ? packedAudio(input) : ids.audio!==undefined ? copyElementary(input,ids.audio,false,storage,video?.bytes.length||0) : null;
    const scales=trackScales(init,ids);
    const packets=boxes(output), seen=new Set();
    for (const moof of packets) {
      check(moof.name==='moof');
      const mdat=packets.next().value;
      check(mdat?.name==='mdat');
      const traf=uniqueBox(moof.data,'traf'), header=uniqueBox(traf,'tfhd'), id=u32(header,4);
      check(u32(header,0)===0x3a && header.length===24 && u32(header,8)===1 &&
        !seen.has(id) && (id===ids.audio || id===ids.video));
      seen.add(id);
      const isVideo=id===ids.video;
      compareRun(uniqueBox(traf,'trun'),mdat.data,moof.size+8,isVideo?video:audio,isVideo,scales.get(id),baseTime(uniqueBox(traf,'tfdt')),single==='video');
    }
    return seen.size===Object.keys(ids).length;
  } catch { return false; }
}

// mux.js represents packed AAC with the internal track ID zero. Replace that
// placeholder in all three MP4 references after the fragment was verified.
export function normalizePackedAudioId(init, fragment) {
  const movie=uniqueBox(init,'moov');
  const header=uniqueBox(uniqueBox(movie,'trak'),'tkhd');
  const defaults=uniqueBox(uniqueBox(movie,'mvex'),'trex');
  const track=uniqueBox(uniqueBox(uniqueBox(fragment,'moof'),'traf'),'tfhd');
  const idAt=header[0]?20:12;
  for (const [field,pos] of [[header,idAt],[defaults,4],[track,4]]) {
    check(u32(field,pos)===0);
    new DataView(field.buffer,field.byteOffset,field.byteLength).setUint32(pos,2);
  }
}

export function alignAdjacentAac(fragment, previousEnd) {
  const traf=uniqueBox(uniqueBox(fragment,'moof'),'traf');
  const tfdt=uniqueBox(traf,'tfdt');
  let start=baseTime(tfdt);
  // TSAAC is timed at 90 kHz; its MP4 track is timed at the sample rate.
  // One sample tick can round downward when a new PES starts a segment.
  if (start+1===previousEnd) {
    start=previousEnd;
    const view=new DataView(tfdt.buffer,tfdt.byteOffset,tfdt.byteLength);
    if (tfdt[0]) view.setBigUint64(4,BigInt(start));
    else { check(start<=0xffffffff); view.setUint32(4,start); }
  }
  return start+u32(uniqueBox(traf,'trun'),4)*1024;
}
