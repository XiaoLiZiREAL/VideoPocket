import {createLiveMp4Clock} from './live-mp4.mjs';
import {verifyTransmuxedSegment} from './ts-payload.mjs';

// Keep the downloaded TS if a track, an encoded sample or a configuration
// change cannot be represented by the standalone MP4.
export async function transmuxTs(segments, signal, videoOnly=false) {
  if (!globalThis.muxjs?.Transmuxer || !segments.length) return;
  const muxer = new globalThis.muxjs.Transmuxer({remux:true,keepOriginalTimestamps:true});
  const output = [];
  let init, clock, event;
  muxer.on('data',value => {
    if (event) throw Error('Unexpected extra fragment');
    event = value;
  });
  try {
    for (const segment of segments) {
      signal?.throwIfAborted();
      // Bound the temporary encoded-sample buffers even on unusually large segments.
      if (segment.size > 32*1024*1024) return;
      const bytes = new Uint8Array(await segment.arrayBuffer());
      event = null;
      muxer.push(bytes);
      muxer.flush();
      // For a declared silent stream the PMT must name exactly one AVC track.
      // The verifier also checks every encoded sample and its presentation time.
      if (event?.type !== (videoOnly?'video':'combined') || event.metadata?.length || event.captions?.length ||
          !verifyTransmuxedSegment(bytes,event.data,event.initSegment,videoOnly?'video':undefined)) return;
      if (!init) {
        init = event.initSegment.slice();
        const header = init.slice();
        clock = createLiveMp4Clock(header);
        output.push(new Blob([header]));
      } else if (init.length !== event.initSegment.length || !init.every((byte,i)=>byte===event.initSegment[i])) {
        return;
      }
      output.push(clock.fragment(event.data));
    }
    signal?.throwIfAborted();
    return new Blob(output,{type:'video/mp4'});
  } catch {
    signal?.throwIfAborted();
    return;
  } finally { muxer.dispose(); }
}
