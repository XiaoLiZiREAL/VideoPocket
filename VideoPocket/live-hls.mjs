import {createLiveMp4Clock} from './live-mp4.mjs';

const byteLimit = 4 * 1024 ** 3;
let directoryReady;

export class LiveStorageError extends Error {}

async function spoolDirectory() {
  const root = await navigator.storage.getDirectory();
  const dir = await root.getDirectoryHandle('video-pocket-live', {create:true});
  // The offscreen document is the sole writer. Clean files left by a browser exit.
  for await (const name of dir.keys()) {
    if (/^live-[a-f0-9-]{36}\.(?:mp4|ts)$/.test(name)) await dir.removeEntry(name);
  }
  return dir;
}

export async function createSpool(ext) {
  let dir, name;
  try {
    directoryReady ??= spoolDirectory().catch(error => { directoryReady = undefined; throw error; });
    dir = await directoryReady;
    name = 'live-' + crypto.randomUUID() + '.' + ext;
    const handle = await dir.getFileHandle(name, {create:true});
    const writer = await handle.createWritable();
    const cleanup = () => dir.removeEntry(name).catch(() => {});
    return {
      async write(data) {
        try { await writer.write(data); }
        catch { throw new LiveStorageError('直播临时文件写入失败，请检查磁盘剩余空间。'); }
      },
      async finish() {
        try {
          await writer.close();
          const file = await handle.getFile();
          const type = ext === 'ts' ? 'video/mp2t' : 'video/mp4';
          return {blob:file.slice(0, file.size, type), ext, cleanup};
        } catch { throw new LiveStorageError('直播临时文件未能保存，请检查磁盘剩余空间。'); }
      },
      async abort() {
        await writer.abort().catch(() => {});
        await cleanup();
      }
    };
  } catch {
    if (dir && name) await dir.removeEntry(name).catch(() => {});
    throw new LiveStorageError('浏览器无法建立直播临时文件，请检查磁盘剩余空间。');
  }
}

export function wait(ms, signal) {
  signal.throwIfAborted();
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {signal.removeEventListener('abort', abort); resolve();}, ms);
    function abort() { clearTimeout(timer); reject(signal.reason); }
    signal.addEventListener('abort', abort, {once:true});
  });
}

export function sameInit(a, b) {
  return a?.url === b?.url && a?.range?.start === b?.range?.start && a?.range?.end === b?.range?.end;
}

export async function captureLiveHls(first, options) {
  const {signal, finishSignal, onLive, onProgress, verifyInit, verifySegment, read, refresh} = options;
  const active = AbortSignal.any([signal,finishSignal].filter(Boolean));
  const startIndex = first.startIndex ?? first.segments.length - 1;
  const newest = first.segments[startIndex];
  const ext = newest.init ? 'mp4' : 'ts';
  let next = first.sequence + startIndex;
  let window = first, done = 0, bytes = 0, seconds = 0, warning = first.startWarning, lastProgress = Date.now();
  let sink, clock, writing = false;
  async function append(data) {
    const size = data.size ?? data.byteLength;
    if (bytes + size > byteLimit) throw new Error('达到本次直播保存的 4 GiB 容量上限。');
    writing = true;
    await sink.write(data);
    writing = false;
    bytes += size;
  }
  try {
    active.throwIfAborted();
    if (newest.gap) throw new Error('直播当前的分段缺失，请稍后再试。');
    sink = await createSpool(ext);
    if (newest.init) {
      const init = await read(newest.init, active);
      verifyInit(init);
      clock = createLiveMp4Clock(init);
      await append(init);
    }
    try {
      for (;;) {
        active.throwIfAborted();
        if (window.sequence > next) throw new Error('网络延迟导致部分直播分段已过期。');
        for (let i = Math.max(0, next - window.sequence); i < window.segments.length; i++) {
          active.throwIfAborted();
          const segment = window.segments[i];
          if (segment.gap || segment.discontinuity !== newest.discontinuity || !sameInit(segment.init,newest.init)) {
            throw new Error('直播出现缺失分段或切换了音画格式。');
          }
          const data = await read(segment, active);
          await verifySegment(data, segment, !done);
          const part = clock ? clock.fragment(data) : data;
          active.throwIfAborted();
          await append(part);
          done++; next++; seconds += segment.seconds;
          lastProgress = Date.now();
          if (done === 1) onLive?.({ext});
          onProgress?.({done, total:0, bytes, seconds});
        }
        if (window.ended) break;
        if (Date.now() - lastProgress > Math.max(30000, window.targetDuration * 5000)) {
          throw new Error('直播播放列表已停止更新。');
        }
        await wait(Math.max(500, Math.min(15000, window.targetDuration * 500)), active);
        window = await refresh(active);
      }
    } catch (error) {
      signal?.throwIfAborted();
      if (writing || error.name === 'NotAllowedError') throw error;
      if (!done) {
        if (finishSignal.aborted) throw new Error('尚未收到第一个完整直播分段，请重新开始。');
        throw error;
      }
      if (!finishSignal.aborted) warning = '已保存连续收到的 ' + Math.round(seconds) + ' 秒。' + error.message;
    }
    signal?.throwIfAborted();
    const file = await sink.finish();
    if (signal?.aborted) {await file.cleanup(); signal.throwIfAborted();}
    return {...file, warning};
  } catch (error) {
    await sink?.abort();
    // A master must not silently restart a long-running capture on another rendition.
    if (done) error.liveStarted = true;
    throw error;
  }
}
