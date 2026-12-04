import {stampDuration} from './webm-duration.mjs';

const MiB = 1024 * 1024;
const filePattern = /^capture-[0-9a-f-]{36}\.webm$/;
let directoryReady;

async function recordingDirectory() {
  const root = await navigator.storage.getDirectory();
  const directory = await root.getDirectoryHandle('video-pocket-recordings', {create: true});
  // Only this offscreen document writes here. A previous process may have exited mid-recording.
  for await (const name of directory.keys()) {
    if (filePattern.test(name)) await directory.removeEntry(name);
  }
  return directory;
}

export async function createRecordingSink() {
  let dir, name;
  try {
    directoryReady ??= recordingDirectory();
    dir = await directoryReady;
    name = `capture-${crypto.randomUUID()}.webm`;
    const handle = await dir.getFileHandle(name, {create: true});
    const writer = await handle.createWritable();
    const remove = () => dir.removeEntry(name).catch(() => {});
    return {
      memory: false,
      write: blob => writer.write(blob),
      async finish() {
        await writer.close();
        return {blob: await handle.getFile(), clean: remove};
      },
      async abort() {
        await writer.abort().catch(() => {});
        await remove();
      }
    };
  } catch {
    if (dir && name) await dir.removeEntry(name).catch(() => {});
    // Some private profiles disable origin-private files. Cap their in-memory recording.
    const chunks = [];
    return {
      memory: true,
      write(blob) { chunks.push(blob); },
      finish() { return {blob: new Blob(chunks, {type: 'video/webm'}), clean() { chunks.length = 0; }}; },
      abort() { chunks.length = 0; }
    };
  }
}

function makeRecorder(stream) {
  const hasAudio = stream.getAudioTracks().length > 0;
  const codecs = hasAudio ? ['vp8,opus', 'vp9,opus'] : ['vp8', 'vp9'];
  const formats = codecs.map(codec => `video/webm;codecs=${codec}`);
  formats.push('video/webm');
  const {width = 1280, height = 720} = stream.getVideoTracks()[0].getSettings();
  const videoBitsPerSecond = Math.round(Math.max(2e6, Math.min(24e6, width * height * 3.5)));
  for (const mimeType of formats) {
    if (!MediaRecorder.isTypeSupported(mimeType)) continue;
    try {
      return new MediaRecorder(stream, {mimeType, videoBitsPerSecond});
    } catch {
      // A supported container can still lack a working encoder on this device.
    }
  }
  throw new Error('浏览器没有可用的 WebM 录制编码器。');
}

export class TabRecording {
  constructor({tabId, title}) {
    this.tabId = tabId;
    this.title = title;
    this.phase = 'starting';
    this.startedAt = Date.now();
    this.queuedBytes = 0;
    this.bytes = 0;
    this.writes = Promise.resolve();
    this.done = new Promise(resolve => { this.settle = resolve; });
  }

  status() {
    return {tabId: this.tabId, title: this.title, startedAt: this.startedAt, phase: this.phase};
  }

  async start(streamId, {width = 1280, height = 720} = {}) {
    try {
      // Consume the short-lived stream ID before doing any file housekeeping.
      const mandatory = {chromeMediaSource: 'tab', chromeMediaSourceId: streamId};
      this.stream = await navigator.mediaDevices.getUserMedia({
        audio: {mandatory},
        video: {mandatory: {...mandatory, maxWidth: width, maxHeight: height, maxFrameRate: 30}}
      });
      if (!this.stream.getVideoTracks().length) throw new Error('浏览器没有提供标签页画面。');
      if (this.stream.getAudioTracks().length) {
        this.audio = new AudioContext();
        this.source = this.audio.createMediaStreamSource(this.stream);
        this.source.connect(this.audio.destination);
        if (this.audio.state === 'suspended') void this.audio.resume().catch(() => {});
      }
      this.sink = await createRecordingSink();
      if (this.stopRequested) {
        this.discarded = true;
        await this.finish();
        return;
      }
      this.recorder = makeRecorder(this.stream);
      this.recorder.ondataavailable = event => this.enqueue(event.data);
      this.recorder.onstop = () => { void this.finish(); };
      this.recorder.onerror = () => {
        this.note = '编码器提前结束，正在保存已录到的内容。';
        // MediaRecorder queues final dataavailable and stop after the error event.
        this.stop();
      };
      this.stream.addEventListener('inactive', () => this.stop(), {once: true});
      for (const track of this.stream.getVideoTracks()) {
        track.addEventListener('ended', () => this.stop(), {once: true});
      }
      if (this.stream.getVideoTracks()[0].readyState === 'ended') throw new Error('标签页录制已结束，请重新开始。');
      this.recorder.start(1000);
      this.startedTick = performance.now();
      this.startedAt = Date.now();
      this.phase = 'recording';
    } catch (error) {
      this.failure = error?.name === 'NotAllowedError'
        ? '浏览器拒绝了录制请求，请切回视频标签页，点击扩展图标重新开始。'
        : error?.name === 'NotReadableError'
          ? '浏览器暂时无法录制这个标签页，请切回页面重试。'
          : error?.message || '无法启动录制，请重新播放视频后再试。';
      await this.finish();
      throw new Error(this.failure);
    }
  }

  enqueue(blob) {
    if (!blob?.size || this.discarded || this.failure) return;
    this.bytes += blob.size;
    this.queuedBytes += blob.size;
    this.writes = this.writes.then(async () => {
      try {
        if (!this.discarded && !this.failure) await this.sink.write(blob);
      } catch {
        this.failure = '录制文件写入失败，请检查可用磁盘空间。';
        this.stop();
      } finally {
        this.queuedBytes -= blob.size;
      }
    });
    if (this.sink.memory && this.bytes >= 120 * MiB) {
      this.note = '浏览器的临时录制空间已满，正在保存本段。';
      this.stop();
    } else if (this.queuedBytes > 32 * MiB) {
      this.note = '磁盘写入速度较慢，正在保存本段。';
      this.stop();
    }
  }

  stop(discard = false) {
    this.stoppedTick ??= performance.now();
    this.discarded ||= discard;
    this.stopRequested = true;
    this.phase = 'saving';
    if (this.recorder?.state === 'recording') this.recorder.stop();
  }

  async finish() {
    if (this.finishing) return;
    this.finishing = true;
    this.stoppedTick ??= performance.now();
    this.phase = 'saving';
    this.stream?.getTracks().forEach(track => track.stop());
    this.source?.disconnect();
    if (this.audio) void this.audio.close().catch(() => {});
    await this.writes;
    try {
      if (this.discarded) {
        await this.sink?.abort();
        this.settle({discarded: true});
      } else {
        if (this.failure) throw new Error(this.failure);
        if (!this.bytes) throw new Error('没有录到画面。请先播放视频，再录制几秒。');
        const file = await this.sink.finish();
        file.blob = await stampDuration(file.blob, this.stoppedTick - this.startedTick);
        this.settle({...file, note: this.note});
      }
    } catch (error) {
      await this.sink?.abort();
      this.settle({error: this.failure || error?.message || '无法生成录制文件，请检查磁盘空间。'});
    }
  }
}
