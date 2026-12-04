import {alignAdjacentAac, normalizePackedAudioId, verifyTransmuxedSegment} from './ts-payload.mjs';
import {createLiveMp4Clock} from './live-mp4.mjs';
import {liveTrackProbe} from './mp4-mux.mjs';

function requireMatch(ok) {
  if (!ok) throw Error('无法核实独立音画分段的格式或时间轴，可尝试其他清晰度。');
}

function convert(kind, bytes, previousEnd) {
  requireMatch(globalThis.muxjs?.Transmuxer && bytes.length > 0 && bytes.length <= 32*1024*1024);
  const muxer=new globalThis.muxjs.Transmuxer({remux:false,keepOriginalTimestamps:true});
  let event;
  try {
    muxer.on('data', candidate => {
      requireMatch(!event && candidate.type===kind);
      event=candidate;
    });
    muxer.push(bytes);
    muxer.flush();
    requireMatch(event);
    if (kind==='audio') event.audioEnd=alignAdjacentAac(event.data,previousEnd);
    requireMatch(verifyTransmuxedSegment(bytes,event.data,event.initSegment,kind));
    if (kind==='audio' && bytes[0]===0x49) normalizePackedAudioId(event.initSegment,event.data);
    // The computed finite duration comes from the verified samples when muxFmp4
    // writes the final header. Discard the library's streaming sentinel durations.
    createLiveMp4Clock(event.initSegment);
    return event;
  } finally { muxer.dispose(); }
}

export async function splitVodTrack(kind, segments) {
  const first=await segments.next();
  requireMatch(!first.done);
  const initial=convert(kind,first.value);
  const {initSegment:init,data}=initial;
  let previousEnd=initial.audioEnd;
  const measure=liveTrackProbe(kind,init);
  const span=await measure(data);
  async function* fragments() {
    yield data;
    for await (const bytes of segments) {
      const event=convert(kind,bytes,previousEnd);
      previousEnd=event.audioEnd;
      requireMatch(event.initSegment.length===init.length && init.every((v,i)=>event.initSegment[i]===v));
      const next=await measure(event.data);
      // Track timestamps are absolute MPEG clock values, independent of each
      // playlist's media sequence. Never collapse a timing discontinuity.
      requireMatch(Math.abs(next.start-span.end)<0.075);
      span.end=next.end;
      yield event.data;
    }
  }
  return {kind,init,span,fragments:fragments()};
}
