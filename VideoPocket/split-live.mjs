import {createSpool, sameInit, wait} from './live-hls.mjs';
import {livePairMux, liveTrackProbe} from './mp4-mux.mjs';

const tolerance = 0.08;
const limit = 4 * 1024 ** 3;
function unsupported(message) {
  return new Error(message + '。可使用标签页录制。');
}

export async function captureSplitLive(windows, options) {
  const {signal, finishSignal, read, refresh, onProgress, onLive} = options;
  const active = AbortSignal.any([signal,finishSignal].filter(Boolean));
  const tracks = windows.map((window, i) => ({
    kind:i ? 'audio' : 'video', window, next:window.sequence + (window.startIndex ?? window.segments.length - 1)
  }));
  const end = t => t.window.sequence + t.window.segments.length;
  const current = t => t.window.segments[t.next - t.window.sequence];
  const fail = () => unsupported('这两条直播音画轨的时间轴无法可靠对齐');
  let done = 0, written = 0, elapsed = 0, lastProgress = Date.now();
  let header, warning = windows.find(w => w.startWarning)?.startWarning, sink, writing = false;

  async function load(t) {
    if (t.cached?.sequence === t.next) return t.cached;
    const segment = current(t);
    if (!segment || segment.gap || !sameInit(segment.init,t.init) ||
        segment.discontinuity !== t.epoch) throw unsupported('直播出现缺段或切换了轨道格式');
    const bytes = await read(segment,active);
    const span = await t.probe(bytes);
    if (!(span.end > span.start) || Math.abs(span.end - span.start - segment.seconds) > 0.25) throw fail();
    return t.cached = {sequence:t.next,bytes,span,segment};
  }
  async function pair() {
    const pieces = await Promise.all(tracks.map(load));
    const [v,a] = pieces;
    const delta = v.span.start - a.span.start;
    if (Math.abs(delta) > tolerance) return {earlier:delta < 0 ? 0 : 1};
    if (Math.abs(v.span.end - a.span.end) > tolerance ||
        v.segment.discontinuity !== a.segment.discontinuity) throw fail();
    if (Number.isFinite(v.segment.programTime) && Number.isFinite(a.segment.programTime) &&
        Math.abs(v.segment.programTime - a.segment.programTime) > tolerance * 1000) throw fail();
    if (!done && !v.span.sync && !options.independent) throw unsupported('直播当前分段不能独立解码');
    for (const [i,t] of tracks.entries()) {
      if (done && Math.abs(pieces[i].span.start - t.lastEnd) > tolerance) throw fail();
    }
    return {pieces};
  }
  try {
    active.throwIfAborted();
    const inits = await Promise.all(tracks.map(async t => {
      const last = current(t);
      if (!last.init || last.gap) throw unsupported('直播音画轨没有可用的 MP4 初始化分段');
      t.init = last.init;
      t.epoch = last.discontinuity;
      const init = await read(last.init,active);
      t.probe = liveTrackProbe(t.kind,init);
      return init;
    }));
    const pack = livePairMux(...inits);
    sink = await createSpool('mp4');
    try {
      let backsteps = 0;
      for (;;) {
        active.throwIfAborted();
        if (tracks.some(t => t.next < t.window.sequence)) throw unsupported('部分直播分段已过期');
        while (tracks.every(t => t.next < end(t))) {
          const {pieces,earlier} = await pair();
          if (!pieces) {
            // One rendition may be published a few segments ahead of its
            // peer. Seek backwards only before the first committed pair.
            const ahead = tracks[1 - earlier];
            if (done || ++backsteps > 4 || ahead.next <= ahead.window.sequence) throw fail();
            ahead.next--;
            continue;
          }
          const packet = await pack(pieces[0].bytes,pieces[1].bytes);
          if (written + packet.body.size + packet.header.size > limit) throw unsupported('达到 4 GiB 容量上限');
          active.throwIfAborted();
          writing = true;
          await sink.write(packet.body);
          writing = false;
          header = packet.header;
          written += packet.body.size;
          elapsed += pieces[0].span.end - pieces[0].span.start;
          for (const [i,t] of tracks.entries()) {
            t.lastEnd = pieces[i].span.end; t.next++; t.cached = null;
          }
          done++;
          lastProgress = Date.now();
          if (done === 1) onLive?.({ext:'mp4'});
          onProgress?.({done,total:0,bytes:written+header.size,seconds:elapsed});
          active.throwIfAborted();
        }
        if (tracks.every(t => t.window.ended)) {
          if (tracks.some(t => t.next < end(t))) throw unsupported('某一轨先结束，剩余分段无法配对');
          break;
        }
        if (tracks.some(t => t.window.ended && t.next >= end(t)) && tracks.some(t => t.next < end(t))) {
          throw unsupported('某一轨先结束，剩余分段无法配对');
        }
        const period = Math.min(...tracks.map(t => t.window.targetDuration));
        if (Date.now()-lastProgress > Math.max(30000,period*5000)) throw unsupported('直播的音轨或画轨停止更新');
        await wait(Math.max(500,Math.min(15000,period*500)),active);
        await Promise.all(tracks.map(async(t,i) => {if (!t.window.ended) t.window = await refresh(i,active);}));
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (writing || error.name === 'NotAllowedError' || !done) throw error;
      if (!finishSignal.aborted) warning = '已保存连续收到的 ' + Math.round(elapsed) + ' 秒。' + error.message;
    }
    signal?.throwIfAborted();
    const file = await sink.finish();
    if (signal?.aborted) {await file.cleanup(); signal.throwIfAborted();}
    // The payload stays file-backed. A small finalized movie header carries
    // the exact duration of the last complete pair, including after a stop.
    const blob = new File([header,file.blob],file.blob.name || '直播.mp4',{type:'video/mp4'});
    return {...file,blob,warning};
  } catch (error) {
    await sink?.abort();
    if (done) error.liveStarted = true;
    throw error;
  }
}
