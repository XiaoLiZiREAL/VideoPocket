(() => {
  if (globalThis.videoPocketPlayerRecording) return;

  const queueLimit = 12 * 1024 * 1024;
  const fallback = '请点工具栏里的「视频口袋」录制当前标签页。';

  function canOffer(video) {
    if (!(video instanceof HTMLVideoElement) || !video.isConnected || video.mediaKeys ||
        !video.videoWidth || video.readyState < 2 || video.paused || video.ended || video.error ||
        typeof video.captureStream !== 'function' || typeof MediaRecorder !== 'function') return false;
    // captureStream on a media-stream-backed element can expose the original
    // input tracks. Only own and stop tracks produced by the media decoder.
    if (video.srcObject?.getTracks) return false;
    if (!video.currentSrc) return !!video.srcObject;
    try {
      const address = new URL(video.currentSrc);
      return address.origin === location.origin || (['http:', 'https:'].includes(address.protocol) && video.crossOrigin !== null);
    } catch { return false; }
  }

  function canRewind(video) {
    return !video.loop && Number.isFinite(video.duration) && video.duration > 0 &&
      video.seekable.length > 0 && video.seekable.start(0) <= 0.05;
  }

  async function rewind(video, signal) {
    const unavailable = () => Object.assign(new Error('播放器未能回到开头，可以选择从当前进度录制。'),{code:'PLAYER_REWIND_UNAVAILABLE'});
    signal.throwIfAborted();
    if (!canRewind(video)) throw unavailable();
    const listeners = new AbortController();
    let timer;
    try {
      await new Promise((resolve, reject) => {
        const failed = () => reject(unavailable());
        const positioned = () => {
          // A quality switch can report seeked before a decoded opening frame is ready.
          if (video.seeking || video.readyState < 2) return;
          if (video.currentTime <= 0.15) resolve();
          else failed();
        };
        signal.addEventListener('abort',() => reject(signal.reason),{signal:listeners.signal});
        for (const name of ['seeked','loadeddata','canplay','playing']) {
          video.addEventListener(name,positioned,{signal:listeners.signal});
        }
        timer = setTimeout(failed,5000);
        video.currentTime = 0;
        if (!video.seeking) positioned();
      });
    } finally { clearTimeout(timer); listeners.abort(); }
  }

  async function start(video, {protectedVideo, isCurrent, onReady, onChunk, onFinish, videoOnly = false, fromStart = false, startSignal, rewindAllowed}) {
    const protectedNow = () => !!video.mediaKeys || protectedVideo(video);
    if (protectedNow()) throw new Error('这个播放器已启用播放保护。');
    if (!canOffer(video)) throw new Error('浏览器无法单独录制当前播放器。' + fallback);
    const source = video.currentSrc, sourceObject = video.srcObject;
    const sameSource = () => video.isConnected && video.currentSrc === source && video.srcObject === sourceObject &&
      (!isCurrent || isCurrent());
    let stream;
    try { stream = video.captureStream(); }
    catch (cause) {
      const error = new Error('浏览器限制了单独录制这个播放器。' + fallback);
      if (cause?.name === 'SecurityError') error.code = 'PLAYER_CAPTURE_DENIED';
      throw error;
    }

    const releaseTracks = () => stream.getTracks().forEach(track => track.stop());
    const videos = stream.getVideoTracks(), audios = stream.getAudioTracks();
    const usable = t => t.readyState === 'live' && t.enabled && !t.muted;
    const hasAudioEvidence = () => video.webkitAudioDecodedByteCount > 0 || video.audioTracks?.length > 0;
    const missingAudio = audios.length === 0 && !hasAudioEvidence();
    if (videos.length !== 1 || !usable(videos[0]) || audios.length > 1 || !audios.every(usable) ||
        (!audios.length && !missingAudio)) {
      releaseTracks();
      throw new Error('播放器没有提供可录制的画面和声音。' + fallback);
    }
    if (missingAudio && !videoOnly) {
      releaseTracks();
      const error = new Error('这个播放器没有提供音轨。可选「只录画面」，或从工具栏录制整个标签页的画面和声音。');
      error.code = 'PLAYER_VIDEO_ONLY_AVAILABLE';
      throw error;
    }
    if (videoOnly && !missingAudio) {
      releaseTracks();
      const error = new Error('播放器现在带有声音，点「录制这条视频」即可一起保存。');
      error.code = 'PLAYER_AUDIO_AVAILABLE';
      throw error;
    }
    let recorder;
    for (const codec of ['vp8','vp9']) {
      const mimeType = 'video/webm;codecs=' + codec + (videoOnly ? '' : ',opus');
      if (!MediaRecorder.isTypeSupported(mimeType)) continue;
      const videoBitsPerSecond = Math.max(2e6, Math.min(24e6, video.videoWidth * video.videoHeight * 3.5));
      try { recorder = new MediaRecorder(stream,{mimeType,videoBitsPerSecond}); break; }
      catch { /* Try another available web encoder. */ }
    }
    if (!recorder) {
      releaseTracks();
      throw new Error('浏览器暂时无法编码这个播放器的画面。' + fallback);
    }

    const events = new AbortController();
    const listen = (target,type,fn) => target.addEventListener(type,fn,{signal:events.signal});
    let timer, started = 0, stoppedAt = 0, pausedAt = 0, pausedMs = 0, lastData = 0;
    let reserved = false, stopped = false, finishing = false, discard = false, dropTail = false, writeFailed = false;
    let queued = 0, savedMs = 0, note = '', writes = Promise.resolve();
    let settle;
    const done = new Promise(resolve => { settle = resolve; });
    function noOutput() {
      if (videoOnly) return '播放器没有输出可保存的画面。' + fallback;
      if (video.muted || video.volume === 0) return '播放器没有输出录制数据。请打开视频声音后重新录制。';
      return '播放器没有输出可保存的画面和声音。' + fallback;
    }

    function elapsed() {
      return started ? Math.max(0,(stoppedAt || pausedAt || performance.now()) - started - pausedMs) : 0;
    }

    async function finish() {
      if (finishing || !reserved) return;
      finishing = true;
      clearInterval(timer);
      releaseTracks();
      await writes;
      if (protectedNow()) discard = true;
      const empty = savedMs <= 0;
      // When a source switches or storage stalls, the sink owns exactly the
      // prefix through the last acknowledged dataavailable event.
      const result = {elapsedMs: dropTail ? savedMs : elapsed(), discard:discard || empty,
        note:note || (empty ? noOutput() : '')};
      try { await onFinish(result); }
      catch (error) { result.error = error.message || '录制文件未能保存。'; }
      finally { events.abort(); settle(result); }
    }

    function stop({discardFile=false, incomplete=false, reason=''} = {}) {
      discard ||= discardFile;
      dropTail ||= incomplete;
      if (reason) note = reason;
      if (!stopped) {
        stopped = true;
        stoppedAt = pausedAt || performance.now();
        if (recorder.state !== 'inactive') recorder.stop();
        else if (reserved) void finish();
      }
      return done;
    }

    const protection = () => stop({discardFile:true,reason:'播放器已启用播放保护，录制已结束。'});
    const switched = () => stop({incomplete:true,reason:'播放器已切换，已结束这次录制。'});
    const audioAppeared = () => videoOnly && (stream.getAudioTracks().length > 0 || hasAudioEvidence());
    const endVideoOnly = () => stop({incomplete:true,reason:'播放器出现音轨，纯画面录制已结束。'});
    const lostTrack = () => {
      if (!stopped && !video.ended) stop({incomplete:true,reason:'播放器的画面或声音已中断。'});
    };
    listen(video,'encrypted',protection);
    listen(video,'waitingforkey',protection);
    listen(video,'emptied',switched);
    listen(video,'loadstart',switched);
    listen(video,'ended',() => stop());
    listen(globalThis,'pagehide',() => stop({incomplete:true,reason:'视频页已关闭，录制提前结束。'}));
    // Chromium queues the initial addtrack events even though getTracks()
    // already returned those same tracks before MediaRecorder started.
    const initialTracks = new Set([...videos,...audios]);
    const tracksChanged = () => {
      if (audioAppeared()) { endVideoOnly(); return; }
      const current = stream.getTracks();
      if (current.length !== initialTracks.size || current.some(t => !initialTracks.has(t))) lostTrack();
    };
    listen(stream,'addtrack',tracksChanged);
    listen(stream,'removetrack',tracksChanged);
    for (const track of [...videos,...audios]) {
      listen(track,'ended',lostTrack);
      listen(track,'mute',() => { if (track.muted && !video.paused && !video.seeking) lostTrack(); });
    }
    listen(video,'pause',() => {
      if (recorder.state === 'recording' && !video.ended && !stopped) {
        recorder.pause(); pausedAt = performance.now();
      }
    });
    listen(video,'playing',() => {
      if (recorder.state === 'paused' && !stopped) {
        pausedMs += performance.now()-pausedAt; pausedAt = 0; lastData = performance.now(); recorder.resume();
      }
    });
    listen(recorder,'error',() => stop({reason:'浏览器编码提前结束。'}));
    listen(recorder,'stop',() => {
      if (!stopped) {stopped = true; stoppedAt = pausedAt || performance.now();}
      void finish();
    });
    listen(recorder,'dataavailable',({data}) => {
      if (discard || dropTail || !data.size) return;
      if (protectedNow()) { protection(); return; }
      if (!sameSource()) { switched(); return; }
      if (audioAppeared()) { endVideoOnly(); return; }
      lastData = performance.now();
      if (queued + data.size > queueLimit) {
        stop({incomplete:true,reason:'写入速度跟不上播放，录制提前结束。'});
        return;
      }
      const end = elapsed();
      queued += data.size;
      writes = writes.then(async () => {
        if (discard || writeFailed) return;
        await onChunk(data,end);
        savedMs = end;
      }).catch(() => {
        writeFailed = true;
        stop({incomplete:true,reason:'录制写入中断，请检查可用空间。'});
      }).finally(() => { queued -= data.size; });
    });
    try {
      await onReady();
      reserved = true;
      startSignal?.throwIfAborted();
      if (stopped || protectedNow() || !sameSource() || audioAppeared() || video.paused || video.ended) {
        throw new Error('播放器状态已变化，请在要保存的视频上重新点击。');
      }
      if (fromStart) {
        if (rewindAllowed && !rewindAllowed()) throw Object.assign(new Error('视频已无法回到开头，可以从当前进度录制。'),{code:'PLAYER_REWIND_UNAVAILABLE'});
        const signal = startSignal ? AbortSignal.any([events.signal,startSignal]) : events.signal;
        await rewind(video,signal);
        startSignal?.throwIfAborted();
        if (stopped || protectedNow() || !sameSource() || audioAppeared() || video.paused || video.ended) {
          throw new Error('播放器状态已变化，请重新选择视频。');
        }
      }
      started = lastData = performance.now();
      recorder.start(500);
      timer = setInterval(() => {
        if (protectedNow()) { protection(); return; }
        if (!sameSource()) { switched(); return; }
        if (audioAppeared()) { endVideoOnly(); return; }
        if (stopped || video.paused || video.seeking) return;
        if (![...videos,...audios].every(usable)) { lostTrack(); return; }
        if (performance.now() - lastData > 5000) {
          stop({reason:noOutput()});
        }
      },350);
      return {stop:() => stop(), discard:() => stop({discardFile:true}), done};
    } catch (error) {
      discard = true;
      if (!note) note = startSignal?.aborted ? '录制已取消。' : error.message;
      if (reserved) await finish();
      else {events.abort(); releaseTracks();}
      throw error;
    }
  }
  globalThis.videoPocketPlayerRecording = Object.freeze({canOffer,canRewind,start});
})();
