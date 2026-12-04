import {createRecordingSink} from './tab-recording.mjs';
import {stampDuration} from './webm-duration.mjs';
import {WebmPrefix} from './webm-prefix.mjs';

const maxPieceBytes = 192 * 1024;
const idleMs = 90_000;
const partial = '播放器录制已中断，只保存了完整收到的部分。';

// Only the extension's offscreen document opens the underlying file. A single
// dataavailable event can span wire messages: commit a checkpoint on its last
// piece so a lost document or full disk cannot publish half of that event.
export class PlayerRecordingSink {
  constructor({tabId, title, frameId, documentId, confirmAlive}, open = createRecordingSink) {
    Object.assign(this, {tabId, title, frameId, documentId});
    this.startedAt = Date.now();
    this.phase = 'starting';
    this.next = 0;
    this.size = 0;
    this.committed = 0;
    this.parser = new WebmPrefix();
    this.activity = 0;
    this.confirmAlive = confirmAlive;
    this.ready = open();
    this.done = new Promise(resolve => { this.settle = resolve; });
  }

  async start() {
    try {
      this.sink = await this.ready;
      if (this.ending) return;
      this.phase = 'recording';
      this.watch();
    } catch (error) {
      this.settle({error:'浏览器无法建立录制临时文件，请检查磁盘空间。'});
      throw error;
    }
  }

  status() {
    const {tabId, title, frameId, documentId, startedAt, phase} = this;
    return {tabId, title, frameId, documentId, startedAt,
      phase:phase === 'recording' && !this.nativeStarted ? 'starting' : phase, mode:'player'};
  }

  markStarted() {
    if (!this.nativeStarted && this.phase === 'recording') {
      this.nativeStarted = true;
      this.startedAt = Date.now();
    }
  }

  watch() {
    clearTimeout(this.timer);
    const activity = ++this.activity;
    this.timer = setTimeout(() => { void this.checkIdle(activity); }, idleMs);
  }

  async checkIdle(activity) {
    if (this.ending || this.activity !== activity) return;
    let timeout, alive;
    try {
      alive = await Promise.race([
        this.confirmAlive?.(),
        new Promise(resolve => { timeout = setTimeout(() => resolve(false), 6500); })
      ]);
    } catch { alive = false; }
    finally { clearTimeout(timeout); }
    if (this.ending || this.activity !== activity) return;
    if (alive === true) this.watch();
    else await this.end({note:'与播放器的连接已中断，已保存完整收到的部分。'});
  }

  async append({index, base64, endOfBlob, elapsedMs}) {
    if (this.phase !== 'recording' || this.ending) throw new Error('这次播放器录制已经结束。');
    if (!Number.isSafeInteger(index) || index < 0 || typeof base64 !== 'string' ||
        !base64.length || base64.length > Math.ceil(maxPieceBytes / 3) * 4 ||
        base64.length % 4 || typeof endOfBlob !== 'boolean') throw new Error('录制分块格式异常。');
    if (index === this.next-1 && this.last?.base64 === base64 && this.last.endOfBlob === endOfBlob) return;
    if (index !== this.next || this.writing) throw new Error('录制分块顺序发生变化。');
    const data = Uint8Array.from(atob(base64), c => c.charCodeAt(0));
    if (!data.length || data.length > maxPieceBytes) throw new Error('录制分块过大。');
    this.markStarted();
    const limit = this.sink.memory ? 120 * 1024 ** 2 : 4 * 1024 ** 3;
    if (this.size + data.length > limit) {
      const note = '录制达到浏览器临时空间上限，已保存收到的部分。';
      this.end({note});
      throw new Error(note);
    }
    this.watch();
    this.writing = Promise.resolve().then(() => this.sink.write(new Blob([data])));
    try {
      await this.writing;
      this.size += data.length;
      this.parser.add(data);
      this.last = {base64,endOfBlob};
      this.next++;
      if (endOfBlob) {
        this.committed = this.size;
        this.completeBlocks = this.parser.mediaEnd;
        this.committedMs = elapsedMs;
      }
    } catch (error) {
      this.end({note:'录制文件写入中断，请检查磁盘剩余空间。'});
      throw error;
    } finally {
      this.writing = null;
    }
  }

  stop(discard) {
    return this.end({discard, note:partial});
  }

  end({discard = false, elapsedMs, note} = {}) {
    this.discarded ||= discard;
    if (!this.ending) {
      this.phase = 'saving';
      clearTimeout(this.timer);
      this.ending = this.finalize(elapsedMs, note).then(this.settle);
    }
    return this.done;
  }

  async finalize(elapsedMs, note) {
    let file;
    try {
      const sink = await this.ready;
      await this.writing?.catch(() => {});
      if (this.discarded) {
        await sink.abort();
        return {discarded:true,note};
      }
      if (!this.committed) throw new Error('还没有录到完整画面，请重新播放后再试。');
      file = await sink.finish();
      if (file.blob.size < this.committed) throw new Error('录制临时文件不完整，请检查磁盘空间。');
      const header = new Uint8Array(await file.blob.slice(0, 4).arrayBuffer());
      if (header.length !== 4 || ![0x1a,0x45,0xdf,0xa3].every((b,i) => header[i] === b)) {
        throw new Error('没有收到可播放的 WebM 录制文件。');
      }
      const truncated = this.committed !== file.blob.size;
      const mediaEnd = truncated || note ? this.completeBlocks : this.committed;
      if (!mediaEnd) throw new Error('录制中断前没有收到完整的媒体块，请重新录制。');
      const boundedMs = truncated || note ? this.committedMs : elapsedMs ?? this.committedMs;
      const blob = await stampDuration(file.blob.slice(0,mediaEnd,'video/webm'),boundedMs);
      return {blob, clean:file.clean, note:note || (truncated ? partial : undefined)};
    } catch (error) {
      await file?.clean?.();
      if (!file && this.sink) await Promise.resolve(this.sink.abort()).catch(() => {});
      return {error:error.message || '无法保存播放器录制。'};
    } finally {
      this.last = null;
    }
  }
}
