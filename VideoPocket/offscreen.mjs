import {saveHls} from './hls.mjs';
import {TabRecording} from './tab-recording.mjs';

let recordingJob = null;
let hlsJob = null;
const files = new Map();

function status() {
  return {
    recording: recordingJob?.capture.status() ?? null,
    hls: hlsJob ? {...hlsJob.progress} : null
  };
}

function tellWorker(message) {
  return chrome.runtime.sendMessage({to: 'worker', ...message});
}

function notice(tabId, message, failed = false) {
  void tellWorker({type: 'ENGINE_NOTICE', tabId, message, failed}).catch(() => {});
}

async function release(url) {
  const file = files.get(url);
  if (!file) return;
  files.delete(url);
  URL.revokeObjectURL(url);
  await file.clean?.();
}

async function handOff({blob, clean}, tabId, title, ext) {
  if (!blob?.size) throw new Error('视频文件为空，请重新播放后重试。');
  const url = URL.createObjectURL(blob);
  files.set(url, {clean});
  try {
    const reply = await tellWorker({type: 'ENGINE_FILE', tabId, title, url, ext});
    if (!reply?.ok) throw new Error(reply?.error || '浏览器未接受保存请求，请检查下载设置。');
  } catch (error) {
    await release(url);
    throw error;
  }
}

async function finishRecording(job, result) {
  let message, error;
  try {
    if (result.error) throw new Error(result.error);
    if (result.discarded || job.capture.discarded) {
      await result.clean?.();
      message = '已结束录制。';
    } else {
      if (result.note) notice(job.tabId, result.note);
      await handOff(result, job.tabId, job.title, 'webm');
    }
  } catch (cause) {
    error = cause.message || '录制文件保存失败。';
  } finally {
    if (recordingJob === job) recordingJob = null;
    // A textless success clears the REC badge. Downloads owns the final user message.
    notice(job.tabId, error || message || '', Boolean(error));
  }
  return {error};
}

async function startRecording({tabId, title, streamId, width, height, protected: protectedMedia}) {
  if (protectedMedia) throw new Error('浏览器已标记此内容为受保护视频。');
  if (recordingJob) throw new Error('已有录制正在进行，请先结束当前录制。');
  if (!Number.isInteger(tabId) || !streamId) throw new Error('请在视频所在的标签页重新开始录制。');
  const capture = new TabRecording({tabId, title});
  const job = {tabId, title, capture};
  recordingJob = job;
  job.finished = capture.done.then(result => finishRecording(job, result));
  await capture.start(streamId, {width, height});
}

async function stopRecording({tabId}, discard) {
  const job = recordingJob;
  if (!job) return;
  if (Number.isInteger(tabId) && tabId !== job.tabId) throw new Error('当前录制来自另一个标签页。');
  job.capture.stop(discard);
  const {error} = await job.finished;
  if (error) throw new Error(error);
}

async function runHls(job, url) {
  const {signal} = job.control;
  const {tabId, title} = job.progress;
  let message, failed = false;
  try {
    const file = await saveHls(url, {
      signal,
      onProgress({done, total}) { Object.assign(job.progress, {done, total}); }
    });
    if (signal.aborted) {
      await file.cleanup?.();
      throw new DOMException('已取消', 'AbortError');
    }
    job.progress.phase = 'saving';
    await handOff({blob: file.blob, clean: file.cleanup}, tabId, title, file.ext);
  } catch (error) {
    failed = !signal.aborted;
    message = failed ? error.message || '分段视频保存失败。' : '已取消分段视频下载。';
  } finally {
    if (hlsJob === job) hlsJob = null;
    if (message) notice(tabId, message, failed);
  }
}

function startHls({tabId, title, url}) {
  if (hlsJob) throw new Error('正在合并另一个视频，请等待完成或先取消。');
  if (!Number.isInteger(tabId) || !/^https?:\/\//i.test(url)) throw new Error('视频地址无效，请重新播放后重试。');
  const job = {control: new AbortController(), progress: {tabId, title, done: 0, total: 0, phase: 'fetching'}};
  hlsJob = job;
  void runHls(job, url);
}

async function handle(message) {
  switch (message.action) {
    case 'status': break;
    case 'record': await startRecording(message); break;
    case 'stop': await stopRecording(message, false); break;
    case 'discard': await stopRecording(message, true); break;
    case 'hls': startHls(message); break;
    case 'cancelHls':
      if (hlsJob && Number.isInteger(message.tabId) && message.tabId !== hlsJob.progress.tabId) {
        throw new Error('当前下载来自另一个标签页。');
      }
      if (hlsJob?.progress.phase === 'saving') throw new Error('文件已交给浏览器，请在下载记录中取消。');
      hlsJob?.control.abort();
      break;
    case 'release': await release(message.url); break;
    default: throw new Error('未知的保存操作。');
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.to !== 'engine' || sender.id !== chrome.runtime.id || sender.tab) return;
  handle(message).then(
    () => respond({ok: true, ...status()}),
    error => respond({ok: false, error: error.message || '保存操作失败。', ...status()})
  );
  return true;
});
