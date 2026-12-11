(() => {
  if (globalThis.__videoPocketProbe) return;
  globalThis.__videoPocketProbe = true;
  const encrypted = new WeakSet();
  const watched = new WeakSet();
  const loadTimes = new WeakMap();
  const recordKeys = new WeakMap();
  const playerTargets = new WeakMap();
  const timelines = new WeakMap();
  let nextRecordKey = 1;
  let clearEndWatch;
  const blobChecks = new Map();
  let activeVideo;
  let overlay;
  let button;
  let rewindButton;
  let notice;
  let fileProgressText,progressView,progressTimer,progressPending=false,progressEpoch=0,progressErrors=0;
  let feedbackTimer;
  let pointerX;
  let pointerY;
  let scheduled = false;
  let hudKnown = false;
  let hudHidden = false;
  let hudQuery;
  const pageJobs=new WeakMap();
  const recordingOffers = new WeakMap();
  const captureDenied = new WeakMap();
  const downloadAttempts = new WeakMap();
  const pendingClicks = new WeakSet();
  const xPlayerClicks=new Map();
  const xResultPlayers=new Map();
  let xScroll=0;
  let xChoice,xChoiceTimer;
  const submittedXChoices=new Set();
  function clearXSelection(){
    clearTimeout(xChoiceTimer);
    if(!submittedXChoices.has(xChoice))xChoice?.loading?.declarations?.close();
    xChoice=undefined;
  }
  function forgetXChoice(){
    clearXSelection();
    for(const choice of submittedXChoices)choice.loading.declarations.close();
    submittedXChoices.clear();
  }
  function rememberXChoice(video,stamp,loading){
    const prior=xChoice;
    if(prior?.loading && pendingClicks.has(video) && prior.video.deref()===video && prior.page===location.href &&
       prior.stamp.xPost===stamp.xPost && prior.stamp.ordinal===stamp.ordinal && prior.stamp.poster===stamp.poster &&
       prior.loading.article===loading?.article && prior.loading.shell===loading?.shell && prior.loading.viewer===loading?.viewer)return prior;
    // A new toolbar selection must not revoke an earlier download click.
    // Submitted choices retain their own source watcher until they finish.
    clearXSelection();
    if(loading)loading.declarations=watchXPostPlayback(video);
    const choice={video:new WeakRef(video),stamp,page:location.href,at:performance.now(),loading};
    xChoice=choice;xChoiceTimer=setTimeout(clearXSelection,30000);return choice;
  }
  const isXFullscreenPage = /^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(location.origin) && window===window.top;
  const isXFilePage=/^https:\/\/(?:(?:www|mobile|platform)\.)?(?:x|twitter)\.com$/.test(location.origin);
  // Resource Timing's default buffer can fill before a video enters view.
  // Keep only a small in-document window of public X master and video fragment URLs.
  const xMasters=new Map(),xFragments=new Map();
  const xPlaybackTimeline=()=>/^\/(?:search|hashtag\/[^/]+|i\/history\/likes|(?:\w{1,15}|i\/web)\/status\/\d{1,22}(?:\/video\/[1-4])?|i\/videos\/tweet\/\d{1,22})\/?$/.test(location.pathname);
  if(isXFullscreenPage && typeof PerformanceObserver==='function'){
    const observer=new PerformanceObserver(list=>{
      if(!xPlaybackTimeline())return;
      for(const {name,responseStatus,startTime} of list.getEntries()){
        if(responseStatus && responseStatus!==200 && responseStatus!==206 || name.length>2048 ||
           !/^https:\/\/video\.twimg\.com\/(?:amplify_video|ext_tw_video)\/\d{1,22}\//.test(name))continue;
        const path=name.split('?',1)[0];
        const set=/\/pl\/[\w-]+\.m3u8$/.test(path)?xMasters:/\/vid\/(?:[\w-]+\/)+[\w-]+\.m4s$/.test(path)?xFragments:null;
        if(set){set.delete(name);set.set(name,startTime);if(set.size>128)set.delete(set.keys().next().value);}
      }
    });
    observer.observe({type:'resource',buffered:true});
  }
  if(isXFilePage)globalThis.videoPocketActiveXFile=async(downloadId,attemptId)=>{
    const result=await chrome.runtime.sendMessage({type:'PAGE_X_FILE_STATUS',downloadId,attemptId});
    return result?.active?result:null;
  };
  if(isXFullscreenPage){
    globalThis.videoPocketCoverVideoProtected=protectedVideo;
    globalThis.videoPocketCoverVideoPoster=playerPoster;
    let previews=new WeakMap();
    let slots=new WeakMap();
    function slotOf(node){
      const parent=node?.parentElement;
      if(!parent)return;
      const index=Array.prototype.indexOf.call(parent.children,node);
      if(index>=0)return {parent,index};
    }
    const posterKey=url=>typeof url==='string' && /^(https:\/\/pbs\.twimg\.com\/(?:(?:ext_tw_video|amplify_video)_thumb\/\d{1,22}\/(?:pu\/)?img\/|tweet_video_thumb\/)[\w-]+)(?:\.(?:jpe?g|png|webp)(?::(?:thumb|small|medium|large|orig))?)?$/i.exec(url)?.[1];
    const previousForVideo=new WeakMap(),observedPreview=new WeakSet();
    const cardArea=v=>v.closest('[data-testid="videoPlayer"],[data-testid="videoComponent"]');
    function revokePreview(event){const entry=previousForVideo.get(event.target);if(entry)entry.revoked=true;}
    function resetPreview(event){
      if(event.isTrusted && event.target instanceof HTMLVideoElement){
        revokePreview(event);
        const area=cardArea(event.target);if(area)previews.delete(area);
        for(let node=area || event.target;node && node.tagName!=='ARTICLE';node=node.parentElement){
          const map=slots.get(node.parentElement);if(!map)continue;
          const index=slotOf(node)?.index,prior=map.get(index);
          if(prior){prior.revoked=true;map.delete(index);}
        }
      }
    }
    document.addEventListener('loadstart',resetPreview,true);
    document.addEventListener('encrypted',resetPreview,true);
    function playedSegments(entry){
      const lists=new Set(),parts=new Set();
      for(const r of performance.getEntriesByType('resource')){
        if(!r.name.startsWith(entry.prefix) || r.name.length>2048 || !['fetch','xmlhttprequest','video'].includes(r.initiatorType) ||
           r.responseEnd>entry.end || (r.responseStatus && ![200,206].includes(r.responseStatus)))continue;
        const path=r.name.split('?',1)[0];
        if(path.endsWith('.m3u8') && r.startTime>=entry.start-30000)lists.add(r.name);
          else if((path.includes('/vid/') || (entry.includeAudio && path.includes('/aud/'))) && path.endsWith('.m4s') && r.startTime>=entry.start-1000 && parts.size<40)parts.add(r.name);
        if(lists.size>24)return;
      }
      if(lists.size && parts.size)return {kind:'played-hls',duration:entry.duration,urls:[...lists,...parts]};
    }
    document.addEventListener('timeupdate',e=>{
      const v=e.target,entry=e.isTrusted && previousForVideo.get(v);
      if(entry?.blob && !entry.revoked && v.isConnected && v.currentSrc===entry.blob && !v.paused){
        if(protectedVideo(v) || movingTimeline(v))entry.revoked=true;
        else{
          entry.end=performance.now();
          if(!entry.sampled && entry.end-entry.started>=3000){
            entry.sampled=true;entry.early=playedSegments(entry);
          }
        }
      }
    },true);
    document.addEventListener('playing',event=>{
      const v=event.target;
      if(!event.isTrusted || !(v instanceof HTMLVideoElement))return;
      resetPreview(event);
      if(!v.isConnected || v.paused || v.srcObject || protectedVideo(v) || !v.videoWidth ||
        !(v.duration>0) || !Number.isFinite(v.duration))return;
      const mse=v.currentSrc.startsWith('blob:'+location.origin+'/');
      if(mse?movingTimeline(v):!v.currentSrc.startsWith('https://video.twimg.com/'))return;
      const area=cardArea(v),article=v.closest('article');
      if(!area || !article || area.closest('article')!==article || area.querySelectorAll('video').length!==1)return;
      const poster=playerPoster(v).split(/[?#]/,1)[0],post=xPostForVideo(v);
      if(!post || !poster.startsWith('https://pbs.twimg.com/'))return;
      if(!observedPreview.has(v)){v.addEventListener('encrypted',revokePreview);observedPreview.add(v);}
      const entry={page:location.href,post,article,poster,ordinal:xHint(v,post).ordinal,url:v.currentSrc,video:new WeakRef(v)};
      if(mse){
        const match=/^https:\/\/pbs\.twimg\.com\/(ext_tw_video|amplify_video)_thumb\/(\d{1,22})\//.exec(poster);
        const start=loadTimes.get(v);if(!match || !start)return;
        const now=performance.now();
        Object.assign(entry,{blob:v.currentSrc,prefix:'https://video.twimg.com/'+match[1]+'/'+match[2]+'/',duration:v.duration,
          start:start-performance.timeOrigin,started:now,end:now});
      }
      const slot=slotOf(area);
      if(slot){
        let map=slots.get(slot.parent);if(!map){map=new Map();slots.set(slot.parent,map);}
        entry.shell=new WeakRef(area);map.set(slot.index,entry);
        if(map.size>8)map.delete(map.keys().next().value);
      }
      previews.set(area,entry);previousForVideo.set(v,entry);
    },true);
    globalThis.videoPocketClickedHls=(v,binding)=>{
      const entry=previousForVideo.get(v);
      if(!entry?.blob || entry.revoked || entry.video.deref()!==v || entry.blob!==v.currentSrc ||
         entry!==previews.get(cardArea(v)) || entry.article!==v.closest('article') || entry.page!==location.href ||
         entry.post!==binding.xPost || entry.poster!==binding.poster || entry.ordinal!==binding.ordinal ||
         !v.isConnected || protectedVideo(v) || movingTimeline(v) || entry.start!==loadTimes.get(v)-performance.timeOrigin)return;
      return playedSegments({...entry,includeAudio:true,end:performance.now()}) || entry.early;
    };
    globalThis.videoPocketMatchedPreviousPoster=(v,stamp,poster)=>{
      const e=previousForVideo.get(v);
      return !!e?.blob && !e.revoked && e.page===location.href && e.video.deref()===v &&
        e===previews.get(cardArea(v)) && e.article===v.closest('article') && e.post===stamp.xPost &&
        e.ordinal===stamp.ordinal && e.blob===stamp.url && e.start===stamp.since-performance.timeOrigin &&
        e.poster===poster.split(/[?#]/,1)[0];
    };
    globalThis.videoPocketPlayedCover=target=>{
      let entry=target?.area ? previews.get(target.area) : undefined;
      if(!entry){
        const node=target?.area || target?.img,slot=slotOf(node);
        if(!slot || !node.isConnected || node.closest('article')!==target.article)return;
        const candidate=slots.get(slot.parent)?.get(slot.index);
        if(!candidate || candidate.shell.deref()?.isConnected || candidate.video.deref()?.isConnected ||
           !posterKey(candidate.poster) || posterKey(candidate.poster)!==posterKey(target.poster))return;
        if(node!==target.img && (node.querySelectorAll('img').length!==1 || node.querySelector('img')!==target.img))return;
        if(node.querySelector('video,article,[data-testid="videoPlayer"],[data-testid="videoComponent"]'))return;
        entry=candidate;
      }
      const v=entry.video.deref();
      if(!(entry && !entry.revoked && (!v || !protectedVideo(v)) && entry.page===location.href &&
        entry.post===target.xPost && entry.article===target.article && (entry.poster===target.poster || (posterKey(entry.poster) && posterKey(entry.poster)===posterKey(target.poster))) &&
        (!target.ordinal || target.ordinal===entry.ordinal)))return;
      if(!entry.blob)return entry.url;
      if(entry.proof)return entry.proof;
      // Keep an early sample for long videos whose timing entries have expired.
      // Both confirmations use the same evidence from before the player left.
      entry.proof=entry.early || playedSegments(entry);
      return entry.proof;
    };
    addEventListener('pagehide',()=>{previews=new WeakMap();slots=new WeakMap();});
    function clickedXPlayer(event){
      const path=event.composedPath();
      let video=path.find(n=>n instanceof HTMLVideoElement);
      if(!video){
        const hit=event.target,area=hit?.closest?.(xPlayerArea);
        if(!area || area.querySelectorAll('video').length!==1 || hit.closest('a[href]'))return;
        video=area.querySelector('video');
        const control=hit.closest('button,[role="button"]');
        const surface=document.elementFromPoint(event.clientX,event.clientY)===hit &&
          xVideoUnderControl(hit,area,event.clientX,event.clientY,true)===video;
        if(control){
          if(!area.contains(control))return;
        }else{
          // Some X players receive the gesture on the visible video's wrapper.
          if(!hit.matches('div,span') || !hit.contains(video) || hit.matches('[role]:not([role="presentation"]):not([role="none"])') ||
             !surface)return;
        }
        if(!surface && atPoint(document,event.clientX,event.clientY,true)!==video)return;
      }
      return video.isConnected?video:null;
    }
    document.addEventListener('click',event=>{
      if(!event.isTrusted || event.button!==0 || event.target===overlay)return;
      // The cover HUD is a different extension-owned shadow host. A click
      // there selects a cover for saving, not a cancellation of earlier clicks.
      if(globalThis.__videoPocketControls?.has(event.target)){clearXSelection();return;}
      const video=clickedXPlayer(event);
      if(!video){forgetXChoice();return;}
      const stamp=sourceStamp(video);stamp.xPost=xPostForVideo(video);stamp.ordinal=xHint(video,stamp.xPost).ordinal;
      rememberXChoice(video,stamp,xLoadingTarget(video,stamp));
    },true);
    addEventListener('scroll',e=>{
      if(!e.isTrusted)return;
      xScroll++;
      for(const choice of submittedXChoices){
        const target=choice.loading;
        if(e.target===document || e.target===window || e.target?.contains?.(target.article))target.scrolled=true;
      }
      clearXSelection();
    },{capture:true,passive:true});
    addEventListener('pagehide',()=>{for(const pending of xPlayerClicks.values())pending.close();xResultPlayers.clear();forgetXChoice();});
    addEventListener('popstate',forgetXChoice);
  }
  let playerCapture;

  function httpAddress(value) {
    if (!value || value.length > 16384) return '';
    try {
      const url = new URL(value, document.baseURI);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return '';
      url.hash = '';
      return url.href;
    } catch { return ''; }
  }

  function protectedVideo(video) {
    return !!video.mediaKeys || encrypted.has(video);
  }

  function notifyProtected(event) {
    if (!(event.target instanceof HTMLVideoElement)) return;
    if (encrypted.has(event.target)) return;
    encrypted.add(event.target);
    const captureId = playerCapture?.video === event.target ? playerCapture.id : undefined;
    try { chrome.runtime.sendMessage({type:'PAGE_PROTECTED', captureId}).catch(() => {}); } catch {}
    if (activeVideo === event.target) dismiss();
  }
  document.addEventListener('encrypted', notifyProtected, true);
  document.addEventListener('emptied', event => encrypted.delete(event.target), true);
  function loadStarted(event) {
    if (event.isTrusted && event.target instanceof HTMLVideoElement) {
      loadTimes.set(event.target, performance.timeOrigin + event.timeStamp);
      recordKeys.delete(event.target);
      timelines.delete(event.target);
      if(event.target===activeVideo)syncFileProgress();
    }
  }
  document.addEventListener('loadstart', loadStarted, true);
  function rememberDuration(event) {
    const v = event.target;
    if (event.isTrusted && v instanceof HTMLVideoElement && v.readyState >= 2 &&
        Number.isFinite(v.duration) && v.duration > 0 && !timelines.has(v)) timelines.set(v, v.duration);
  }
  document.addEventListener('durationchange', rememberDuration, true);
  function movingTimeline(video) {
    if (!Number.isFinite(video.duration) || video.duration <= 0) return true;
    if (video.seekable.length && video.seekable.start(0) > 1) return true;
    const first = timelines.get(video);
    if (first == null) timelines.set(video, video.duration);
    return first != null && video.duration > first + 2;
  }

  function watch(video) {
    // Media events inside an open shadow tree may not cross its boundary.
    if (watched.has(video)) return;
    watched.add(video);
    video.addEventListener('encrypted', notifyProtected);
    video.addEventListener('loadstart', loadStarted);
    video.addEventListener('durationchange', rememberDuration);
    video.addEventListener('emptied', () => encrypted.delete(video));
  }

  function douyinTestVideo(video){
    return /^https:\/\/lf-douyin-pc-web\.douyinstatic\.com\/obj\/douyin-pc-web\/uuu_265\.mp4(?:[?#]|$)/.test(video.currentSrc || video.getAttribute('src') || '');
  }
  function mediaSource(video) {
    if (video.srcObject) return {url: '', type: ''};
    if(douyinTestVideo(video))return {url:'',type:''};
    const sources = Array.from(video.querySelectorAll(':scope > source[src]'));
    // A selected blob is a stream handle. Alternative <source> tags may describe a
    // different version, so only use a fallback before the browser has selected one.
    const selected = video.currentSrc || video.getAttribute('src') ||
      sources.find(s => !s.type || video.canPlayType(s.type))?.src ||
      sources.find(s => /dash\+xml|mpegurl/i.test(s.type) || /\.(?:mpd|m3u8)(?:[?#]|$)/i.test(s.src))?.src || '';
    let url = httpAddress(selected);
    if (!url && selected.startsWith('blob:')) url = selected;
    const type = sources.find(s => s.src === selected)?.type || '';
    const isManifest = /dash\+xml|mpegurl/i.test(type) || /\.(?:mpd|m3u8)(?:[?#]|$)/i.test(url);
    if (video.error && !isManifest) return {url: '', type: ''};
    return {url, type};
  }

  async function blobHeader(url) {
    // A real object-URL file can serve a bounded range. A MediaSource handle cannot.
    // Check the range size before reading, even if a browser ignores the Range header.
    const response = await fetch(url, {headers: {Range: 'bytes=0-63'}, signal: AbortSignal.timeout(1800)});
    const range = /^bytes 0-(\d+)\/(\d+)$/.exec(response.headers.get('content-range') || '');
    const length = Number(response.headers.get('content-length'));
    if (response.status !== 206 || !range || +range[1] >= 64 || +range[2] <= +range[1] ||
        length !== +range[1] + 1) {
      await response.body?.cancel();
      return {ext: '', videoMime: false};
    }
    const data = new Uint8Array(await response.arrayBuffer());
    const fourCC = offset => String.fromCharCode(...data.subarray(offset, offset + 4));
    const mime = (response.headers.get('content-type') || '').toLowerCase().split(';')[0].trim();
    if (mime.startsWith('audio/')) return {ext: '', videoMime: false};
    let ext;
    if (fourCC(4) === 'ftyp') ext = mime === 'video/quicktime' || fourCC(8) === 'qt  ' ? 'mov' : 'mp4';
    else if (data[0] === 0x1a && data[1] === 0x45 && data[2] === 0xdf && data[3] === 0xa3) {
      const headerText = String.fromCharCode(...data);
      if (mime === 'video/x-matroska' || headerText.includes('matroska')) ext = 'mkv';
      else if (mime === 'video/webm' || headerText.includes('webm')) ext = 'webm';
    } else if (fourCC(0) === 'OggS') ext = 'ogv';
    else if (fourCC(0) === 'RIFF' && fourCC(8) === 'AVI ') ext = 'avi';
    // A fetchable but unsupported file is still a file, not a MediaSource.
    return {ext: ext || '', videoMime: mime.startsWith('video/')};
  }

  async function blobFormat(video, url, recheck = false) {
    if (!url?.startsWith('blob:') || url.length > 2048 || protectedVideo(video)) return '';
    if (recheck) blobChecks.delete(url);
    if (!blobChecks.has(url)) {
      if (blobChecks.size >= 64) blobChecks.delete(blobChecks.keys().next().value);
      blobChecks.set(url, blobHeader(url).catch(() => null));
    }
    const header = await blobChecks.get(url);
    return header && (header.videoMime || video.videoWidth > 0) ? header.ext : '';
  }

  async function saveBlob({url, filename}) {
    const videos = [];
    videosIn(document, videos);
    const video = videos.find(v => mediaSource(v).url === url && !protectedVideo(v));
    if (!video || !await blobFormat(video, url, true) || mediaSource(video).url !== url || protectedVideo(video)) {
      throw new Error('视频文件地址已失效，请重新播放，或使用录制。');
    }
    const frame = window.frameElement;
    if (frame?.hasAttribute('sandbox') && !frame.sandbox?.contains('allow-downloads')) {
      throw new Error('这个嵌入播放器限制了下载，可以改用录制。');
    }
    // Resolve the page-owned URL in its own document, without copying its contents.
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.click();
    return {ok: true, message: '已请求浏览器保存，可在下载记录中查看'};
  }

  function explicitUrl(video) {
    if (protectedVideo(video)) return '';
    const {url, type} = mediaSource(video);
    const http = httpAddress(url);
    if (!http) return '';
    const source = new URL(http);
    const mime = type.toLowerCase().split(';')[0].trim();
    if (mime === 'application/dash+xml' || /mpegurl/.test(mime) || /\.(?:mpd|m3u8)$/i.test(source.pathname)) return http;
    if (mime && !/^video\//.test(mime) && !['application/mp4','application/octet-stream','binary/octet-stream'].includes(mime)) return '';
    if (/mp2t|mpegts|iso\.segment|^video\/(?:h264|h265|hevc|avc)$/.test(mime) ||
        /\.(?:m4s|ts|m4a|aac|cmfv|cmfa|ismv|isma|m4f|h?26[45]|hevc|avc|av1|ivf|opus|ac3|eac3|mp3|oga|flac|wav)(?:$|\/)/i.test(source.pathname)) return '';
    for (const name of source.searchParams.keys()) {
      if (/^(?:range|bytes?|byterange|bytestart|byteend|sq|fragment)$/i.test(name)) return '';
    }
    return http;
  }

  // Walk open component trees only when the toolbar requests a fresh inventory.
  function videosIn(root, result) {
    for (const video of root.querySelectorAll('video')) if(!douyinTestVideo(video))result.push(video);
    const elements = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT);
    while (elements.nextNode()) {
      const shadow = elements.currentNode.shadowRoot;
      if (shadow) videosIn(shadow, result);
    }
  }

  async function visiblePlayers(videos, includeRecovery = false) {
    const visible = new Set();
    const candidates = videos.filter(v => v.videoWidth > 0 && !v.error &&
      ((!v.paused && !v.ended) || (includeRecovery && needsTabRecording(v))));
    if (!candidates.length || document.hidden || !('isVisible' in IntersectionObserverEntry.prototype)) return visible;
    // With the implicit root Chromium clips through embedding frames up to the
    // top-level viewport. Its visibility check also accounts for transparent ancestors.
    await new Promise(resolve => {
      const waiting = new Set(candidates);
      const observer = new IntersectionObserver(entries => {
        for (const entry of entries) {
          waiting.delete(entry.target);
          const rect = entry.intersectionRect;
          if (rect.width >= 100 && rect.height >= 64 && (entry.isVisible || directlyVisible(entry.target, rect))) {
            visible.add(entry.target);
          }
        }
        if (!waiting.size) done();
      }, {trackVisibility: true, delay: 100});
      function done() { clearTimeout(timer); observer.disconnect(); resolve(); }
      const timer = setTimeout(done, 450);
      candidates.forEach(v => observer.observe(v));
    });
    return visible;
  }

  function directlyVisible(video, rect) {
    // Custom player controls can make Chromium's occlusion estimate inconclusive.
    // A direct hit at several points in the top document still identifies the picture.
    if (window !== window.top || video.getRootNode() !== document ||
        !video.checkVisibility({checkOpacity:true, checkVisibilityCSS:true})) return false;
    const points = [[.5,.5], [.25,.25], [.75,.25], [.25,.75], [.75,.75]];
    return points.filter(([x,y]) => document.elementFromPoint(rect.x + x*rect.width, rect.y + y*rect.height) === video).length >= 3;
  }

  function xViewerSelection(video) {
    const path=/^\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})\/video\/([1-4])\/?$/.exec(location.pathname);
    if(!path)return null;
    const full=document.fullscreenElement,dialog=video.closest('[role="dialog"]'),scope=dialog || (full?.contains(video)?full:null);
    if(!scope || (scope!==video && scope.querySelectorAll('video').length!==1))return null;
    const a=video.closest('a[href]'),linked=xNumberedLink(a);
    if((a || !dialog) && (linked?.id!==path[1] || linked.ordinal!==Number(path[2])))return null;
    return {id:path[1],ordinal:Number(path[2])};
  }
  function xPageLink(a){
    return a && !a.username && !a.password && /^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(a.origin);
  }
  function xNumberedLink(a){
    if(!xPageLink(a))return null;
    const m=/^\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})\/video\/([1-4])\/?$/.exec(a.pathname);
    return m?{id:m[1],ordinal:Number(m[2])}:null;
  }
  function xPostForVideo(video) {
    if(window!==window.top || !/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(location.origin))return null;
    const article=video.closest('article');
    const viewer=xViewerSelection(video);
    if(!article)return viewer?.id || null;
    const anchor=video.closest('a[href]'),linked=xNumberedLink(anchor);
    const inViewer=video.closest('[role="dialog"]') || document.fullscreenElement?.contains(video);
    if(inViewer && /\/status\/\d+\/video\/[1-4]\/?$/.test(location.pathname) && anchor && !viewer)return null;
    const scoped=globalThis.videoPocketSearchPostForNode?.(article,video);
    if(scoped===null)return null;
    if(scoped)return (linked && linked.id!==scoped || viewer && viewer.id!==scoped)?null:scoped;
    const ids=new Set();
    for(const time of article.querySelectorAll('a[href] time')){
      if(time.closest('article')!==article)continue;
      const link=time.closest('a');
      if(!xPageLink(link))continue;
      const id=/^\/(?:\w{1,15}|i\/web)\/status\/(\d{1,22})\/?$/.exec(link.pathname)?.[1];
      if(id)ids.add(id);
    }
    if(ids.size===1){
      const id=[...ids][0];return (linked && linked.id!==id || viewer && viewer.id!==id)?null:id;
    }
    if(!ids.size && linked){
      if(viewer)return viewer.id;
      const area=video.closest('[data-testid="videoPlayer"],[data-testid="videoComponent"]');
      if(!inViewer && area?.closest('article')===article && area.querySelectorAll('video').length===1 &&
          anchor.closest('article')===article && anchor.querySelectorAll('video').length===1)return linked.id;
    }
    return null;
  }

  function playerPoster(video) {
    if (video.poster) return video.poster;
    if (!/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(location.origin)) return '';
    const marker='[data-testid="videoPlayer"],[data-testid="videoComponent"]';
    const area=video.closest(marker);
    if (!area || area.querySelectorAll('video').length!==1) return '';
    const r=video.getBoundingClientRect();
    if (r.width<100 || r.height<64) return '';
    const visible=node=>node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
    const aligned=node=>{
      const b=node.getBoundingClientRect();
      return Math.max(Math.abs(b.top-r.top),Math.abs(b.left-r.left),Math.abs(b.bottom-r.bottom),Math.abs(b.right-r.right))<=3;
    };
    const officialCover=/^https:\/\/pbs\.twimg\.com\/(?:(?:amplify_video|ext_tw_video)_thumb\/\d{1,22}\/(?:pu\/)?img\/|tweet_video_thumb\/)[\w-]+(?:\.(?:jpe?g|png|webp)(?::(?:thumb|small|medium|large|orig))?)?$/;
    const images=area.querySelectorAll('img');
    if (!images.length) return globalThis.videoPocketCssCover?.(area,video) || '';
    let poster='';
    for (const img of images) {
      if (img.closest(marker)!==area || img.closest('[hidden],[inert],[aria-hidden="true"]') || !aligned(img)) continue;
      const path=img.currentSrc.split(/[?#]/,1)[0];
      if (!visible(img)) {
        // A transparent image can label the sibling that actually paints X's cover.
        if (!officialCover.test(path) || getComputedStyle(img).opacity!=='0' ||
            !img.checkVisibility({checkVisibilityCSS:true})) continue;
        const paints=[];
        for (const node of img.parentElement.children) {
          if (!['DIV','SPAN'].includes(node.tagName) || node.closest(marker)!==area ||
              node.closest('[hidden],[inert],[aria-hidden="true"]') || !aligned(node) || !visible(node)) continue;
          const paint=/^url\("([^"]+)"\)$/.exec(getComputedStyle(node).backgroundImage)?.[1]?.split(/[?#]/,1)[0];
          if (paint && officialCover.test(paint)) paints.push(paint);
        }
        if (!paints.length) continue;
        if (paints.length!==1 || paints[0]!==path) return '';
      }
      if (!img.complete || !img.naturalWidth) return '';
      if (!officialCover.test(path)) continue;
      if (poster && path!==poster) return '';
      poster=path;
    }
    return poster;
  }

  function xHint(video,id){
    if(!id)return {};
    const a=video.closest('a[href]'),article=video.closest('article'),viewer=xViewerSelection(video);
    const link=xNumberedLink(a);
    const n=(link?.id===id && link.ordinal) ||
      (viewer?.id===id && viewer.ordinal);
    if(n)return {ordinal:Number(n)};
    return !playerPoster(video) && article?.querySelectorAll('video').length===1 && !article.querySelector('article')?{solePlayer:true}:{};
  }

  function playerTitle(video) {
    const label = (video.title || video.getAttribute('aria-label') || '').trim().slice(0,160);
    if (location.protocol === 'https:' && /^(?:(?:www|mobile|platform)\.)?(?:x|twitter)\.com$/.test(location.hostname)) {
      const post = video.closest('article');
      const caption = post?.querySelector('[data-testid="tweetText"]')?.textContent?.trim();
      if (post) {
        let title = caption?.replace(/\s+/g,' ').slice(0,64);
        if (!title) {
          const link = post.querySelector('a[href] time')?.closest('a');
          const status = /^https:\/\/(?:www\.|mobile\.)?(?:x|twitter)\.com\/([a-zA-Z0-9_]+)\/status\/(\d+)\/?(?:[?#].*)?$/.exec(link?.href || '');
          if (status) title = '@' + status[1] + ' - ' + status[2];
        }
        title ||= label;
        const clips = [...post.querySelectorAll('video')];
        const part = clips.length > 1 ? ' - 视频 ' + (clips.indexOf(video) + 1) : '';
        if (title) return title + part;
      }
    }
    return label;
  }

  function tikTokPostLink(video, count) {
    if (location.origin !== 'https://www.tiktok.com') return;
    const postId = /^\/@[\w.-]+\/video\/(\d{8,22})\/?$/.exec(location.pathname)?.[1];
    if (postId) {
      const wrapper = video.closest('[id^="xgwrapper-"]');
      if (/^xgwrapper-\d+-\d+$/.test(wrapper?.id || '') && wrapper.id.endsWith('-'+postId)) return location.origin+location.pathname;
      return;
    }
    const id = /^\/player\/v1\/(\d{8,22})$/.exec(location.pathname)?.[1];
    if (!id || count !== 1) return;
    for (const link of document.querySelectorAll('a[href]')) {
      const href=link.href?.split?.(/[?#]/,1)[0];
      if (/^https:\/\/www\.tiktok\.com\/@[\w.-]+\/video\/\d+$/.test(href) && href.endsWith('/video/'+id)) return href;
    }
  }

  async function snapshot(since, checkRecording) {
    const videos = [];
    videosIn(document, videos);
    videos.forEach(watch);
    const visible = checkRecording ? await visiblePlayers(videos,true) : new Set();
    let blobCount = 0;
    const details = await Promise.all(videos.map(async video => {
      const source = mediaSource(video);
      const inspect = source.url.startsWith('blob:') && (blobChecks.has(source.url) || ++blobCount <= 32);
      const ext = inspect ? await blobFormat(video, source.url) : '';
      const decoded = video.readyState >= 2 && video.videoWidth > 0 && video.videoHeight > 0 && !video.error;
      if (decoded && Number.isFinite(video.duration) && video.duration > 0 && !timelines.has(video)) timelines.set(video, video.duration);
      const liveTimeline = decoded && (video.duration === Infinity || video.duration > (timelines.get(video) ?? Infinity) + 2);
      const handle = video.srcObject && Object.prototype.toString.call(video.srcObject) === '[object MediaSourceHandle]';
      const selected = source.url === video.currentSrc;
      const fileHeader = inspect ? await blobChecks.get(source.url) : undefined;
      const mseLike = !!(decoded && !protectedVideo(video) &&
        (handle || (!video.srcObject && selected && inspect && fileHeader === null)));
      const rect = video.getBoundingClientRect();
      const width = Math.max(0, Math.min(innerWidth, rect.right) - Math.max(0, rect.left));
      const height = Math.max(0, Math.min(innerHeight, rect.bottom) - Math.max(0, rect.top));
      const visiblePlayback = decoded && !video.paused && !video.ended && visible.has(video);
      const canWatchEnd = visiblePlayback && !video.loop && !protectedVideo(video) &&
        !movingTimeline(video) && width >= 100 && height >= 64;
      if (canWatchEnd && !recordKeys.has(video)) recordKeys.set(video, nextRecordKey++);
      let playerRecordKey = null;
      const denied = sameVideo(video,captureDenied.get(video));
      if (visiblePlayback && !denied && !protectedVideo(video) && globalThis.videoPocketPlayerRecording?.canOffer(video)) {
        let target = playerTargets.get(video);
        if (!target || !sameVideo(video,target.stamp)) {
          target = {key:nextRecordKey++, stamp:sourceStamp(video)};
          playerTargets.set(video,target);
        }
        playerRecordKey = target.key;
      }
      const poster=playerPoster(video);
      return {
        tikTokPost:decoded ? tikTokPostLink(video,videos.length) : undefined,
        visiblePlayback, liveTimeline, playerRecordKey, preferTabRecording:visible.has(video) && needsTabRecording(video),
        playerCanRewind:!!playerRecordKey && canRecordFromStart(video),
        recordKey: canWatchEnd ? recordKeys.get(video) : null,
        poster: (/^https:\/\/pbs\.twimg\.com\/(?:amplify_video|ext_tw_video|tweet_video)_thumb\//.test(poster) ||
          (location.origin === 'https://bsky.app' && poster.startsWith('https://video.bsky.app/watch/')))
          ? poster.split(/[?#]/,1)[0] : '',
        ...source, blobExt: ext && mediaSource(video).url === source.url ? ext : '', mseLike,
        sourceStarted: loadTimes.get(video) || 0,
        title: playerTitle(video),
        height: video.videoHeight || 0, duration: Number.isFinite(video.duration) ? video.duration : 0,
        area: width * height, playing: !video.paused && !video.ended,
        muted: video.muted || !video.volume, protected: protectedVideo(video)
      };
    }));
    const playlists = new Map();
    const evidence = new Map();
    const cctvInfo = new Set();
    const cctvArticle = location.origin === 'https://tv.cctv.com' && /^\/\d{4}\/\d{2}\/\d{2}\/VIDE[\w]+\.shtml$/.test(location.pathname);
    const players = details.filter(v => v.mseLike);
    if (players.length) {
      const lowerBound = Math.max(since, Math.min(...players.map(v => v.sourceStarted)));
      for (const entry of performance.getEntriesByType('resource')) {
        const stamp = performance.timeOrigin + entry.startTime;
        if (entry.responseStatus >= 400 || stamp < since || entry.responseEnd <= 0) continue;
        const url = httpAddress(entry.name);
        if (!url) continue;
        if (cctvArticle && url.startsWith('https://vdn.apps.cntv.cn/api/getHttpVideoInfo.do?')) {
          cctvInfo.add(url);
          continue;
        }
        const path = new URL(url).pathname;
        const type = entry.contentType || '';
        if (/\.(?:m3u8|mpd)$/i.test(path) || /dash\+xml|mpegurl/i.test(type)) {
          playlists.delete(url);
          playlists.set(url, {url, type, timeStamp: stamp});
          continue;
        }
        if (stamp < lowerBound || !['fetch','xmlhttprequest','video'].includes(entry.initiatorType)) continue;
        if (/(?:^|[/_.-])init(?:ialization)?(?:[._/-]|$)/i.test(path)) continue;
        if (!/\.(?:m4s|ts|mp4|m4a|cmf[av]|aac|webm)$/i.test(path) && !/^(?:video|audio)\//i.test(type)) continue;
        evidence.delete(url);
        // This document may have played the file before the extension worker
        // received its first network event. Preserve browser response facts.
        const xFile = players.length && [200,206].includes(entry.responseStatus) &&
          /^video\/mp4(?:\s*;|$)/i.test(type) && url.startsWith('https://video.twimg.com/');
        evidence.set(url, {url, timeStamp: stamp,...(xFile && {xFile:true})});
      }
    }
    return {
      title: document.title.trim().slice(0, 160),
      playlists: [...playlists.values()].slice(-32),
      mediaRequests: [...evidence.values()].slice(-48),
      ...(cctvInfo.size ? {cctvInfo:[...cctvInfo].slice(-4)} : {}),
      videos: details
    };
  }

  async function watchForEnd({key, captureId}) {
    const videos = [];
    videosIn(document, videos);
    const video = videos.find(v => recordKeys.get(v) === key);
    if (!video || video.loop || movingTimeline(video) || protectedVideo(video)) {
      return {ok: false};
    }
    const visible = await visiblePlayers([video]);
    if (protectedVideo(video) || !video.isConnected || recordKeys.get(video) !== key) return {ok: false};
    if (video.ended) return {ok: true, ended: true};
    if (!visible.has(video) || video.loop) return {ok: false};
    clearEndWatch?.();
    const controller = new AbortController();
    const options = {capture: true, signal: controller.signal};
    const source = video.currentSrc, stream = video.srcObject;
    function finish() {
      if (clearEndWatch !== cleanup) return;
      cleanup();
      chrome.runtime.sendMessage({type: 'PAGE_RECORD_END', captureId}).catch(() => {});
    }
    for (const event of ['ended','emptied','loadstart','error']) {
      video.addEventListener(event, e => {
        if (e.isTrusted && e.target === video && (e.type !== 'ended' || video.ended)) finish();
      }, options);
    }
    window.addEventListener('pagehide', e => { if (e.isTrusted) finish(); }, options);
    const timer = setInterval(() => {
      if (video.ended || !video.isConnected || video.currentSrc !== source || video.srcObject !== stream) finish();
    }, 400);
    function cleanup() {
      controller.abort();
      clearInterval(timer);
      clearEndWatch = null;
    }
    clearEndWatch = cleanup;
    return {ok: true};
  }

  // While a feed player is loading its source stamp is expected to change once.
  // Bind that transition to the original attachment, never to the other playing video.
  function bareSearchPlayer(v,id,ordinal,fileOwner){
    const article=v.closest('article'),shell=v.closest(xPlayerArea);
    if(location.pathname!=='/search' || !article || !shell || shell.closest('article')!==article ||
      !id || v.closest('[role="dialog"],[hidden],[inert],[aria-hidden="true"]') ||
      article.querySelector('article,[data-testid="quoteTweet"],[data-testid^="card."],iframe') ||
      shell.querySelector('img') ||
      v.poster || (!fileOwner && v.querySelector('source')) || v.srcObject || v.error || protectedVideo(v))return false;
    const link=v.closest('a[href]'),role=v.closest('[role="link"]');
    if(ordinal==null){
      if(link || role || (fileOwner?shell.querySelectorAll('video').length!==1:article.querySelectorAll('video').length!==1 || [...article.querySelectorAll(xPlayerArea)].some(area=>!area.contains(v))))return false;
    }else{
      const number=xNumberedLink(link);
      if(!number || number.id!==id || number.ordinal!==ordinal || link.origin!==location.origin || link.search || link.hash ||
        (role && role!==link) || link.parentElement.closest('[role="link"],a[href]') || link.querySelector('a[href],article') ||
        link.querySelectorAll('video').length!==1 || shell.querySelectorAll('video').length!==1 ||
        [...article.querySelectorAll('video')].some(other=>{if(other===v)return false;const n=xNumberedLink(other.closest('a[href]'));return n?.id===id && n.ordinal===ordinal;}))return false;
    }
    const times=[...article.querySelectorAll('a[href] time')];
    if(times.length!==1)return false;
    const a=times[0].closest('a');
    return a.origin===location.origin && !a.username && !a.password && new RegExp('^/(?:\\w{1,15}|i/web)/status/'+id+'/?$').test(a.pathname) &&
      (fileOwner?!!currentXSource(v,fileOwner):hasNoXPlayerSource(v) || !!v.src && v.src.startsWith('blob:'+location.origin+'/') && (!v.currentSrc || v.currentSrc===v.src));
  }
  function searchFileReceipt(v,stamp){
    if(location.pathname!=='/search' || !stamp.xPost || stamp.poster || !stamp.url?.startsWith('https://video.twimg.com/') || !/\.mp4(?:\?|$)/i.test(stamp.url))return;
    const owner=singleXSource(v),article=v.closest('article'),area=v.closest(xPlayerArea),link=v.closest('a[href]'),href=link?.href;
    if(!owner || currentXSource(v,owner)!==stamp.url || !bareSearchPlayer(v,stamp.xPost,stamp.ordinal,owner) || !xOnScreen(v,true))return;
    const watch=watchXPostPlayback(v),page=location.href,scroll=xScroll,rect=v.getBoundingClientRect();
    return {close:watch.close,valid(){
      const src=watch.current(),now=v.getBoundingClientRect();
      const away=scroll!==xScroll && now.width>0 && now.height>0 && (now.top!==rect.top || now.left!==rect.left) &&
        (now.bottom<=0 || now.top>=innerHeight || now.right<=0 || now.left>=innerWidth) && v.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
      return src?.owner===owner && src.url===stamp.url && page===location.href && !document.hidden &&
        v.closest('article')===article && v.closest(xPlayerArea)===area && v.closest('a[href]')===link && link?.href===href &&
        sameVideo(v,stamp) && bareSearchPlayer(v,stamp.xPost,stamp.ordinal,owner) && (away || xOnScreen(v,true)) &&
        v.duration!==Infinity && (!v.seekable?.length || v.seekable.start(0)<=1) && (v.readyState<2 || !movingTimeline(v));
    }};
  }
  function playingSoloReceipt(v,stamp){
    if(!stamp.xPost || stamp.poster || stamp.ordinal!=null || !stamp.url.startsWith('blob:'+location.origin+'/'))return;
    const article=v.closest('article'),area=v.closest(xPlayerArea),page=location.href;
    const current=()=>location.href===page && !document.hidden && !v.paused && !v.ended && v.readyState>=2 &&
      v.currentTime>0 && v.videoWidth>0 && v.videoHeight>0 && !movingTimeline(v) && sameVideo(v,stamp) &&
      v.closest('article')===article && v.closest(xPlayerArea)===area && xOnScreen(v) && bareSearchPlayer(v,stamp.xPost);
    if(!current())return;
    return candidate=>{
      if(!current() || !candidate || !Number.isFinite(candidate.duration) || Math.abs(v.duration-candidate.duration)>.25 ||
        !(candidate.width>0 && candidate.height>0) || Math.abs(v.videoWidth/v.videoHeight/(candidate.width/candidate.height)-1)>.015)return false;
      if(globalThis.videoPocketMatchedPreviousPoster(v,stamp,candidate.poster))return true;
      // Without a remembered poster, insist on a single mounted player and an
      // observed master and video fragment of just one CDN asset in this load.
      const videos=[];videosIn(document,videos);
      if(videos.length!==1 || videos[0]!==v || !Number.isFinite(stamp.since))return false;
      const start=stamp.since-performance.timeOrigin;
      const prefix=/^https:\/\/video\.twimg\.com\/(?:amplify_video|ext_tw_video)\/\d{1,22}\//.exec(candidate.master)?.[0];
      if(!prefix)return false;
      let master=false,fragment=false;
      for(const r of performance.getEntriesByType('resource')){
        if(r.startTime<start || !r.name.startsWith('https://video.twimg.com/') ||
          !['fetch','xmlhttprequest','video'].includes(r.initiatorType) || (r.responseStatus && ![200,206].includes(r.responseStatus)))continue;
        if(!r.name.startsWith(prefix))return false;
        if(r.name===candidate.master)master=true;
        if(/\/(?:pu\/)?vid\/(?:[\w-]+\/)+[\w-]+\.m4s(?:\?|$)/.test(r.name.slice(prefix.length-1)))fragment=true;
      }
      return master && fragment;
    };
  }
  function xLoadingTarget(v,stamp){
    if(!isXFullscreenPage || v.srcObject || protectedVideo(v) || !stamp.xPost)return null;
    const article=v.closest('article'),selected=!article && xViewerSelection(v);
    const viewer=selected && selected.id===stamp.xPost && selected.ordinal===stamp.ordinal &&
      (v.closest('[role="dialog"]') || document.fullscreenElement);
    const shell=v.closest(xPlayerArea) || article || viewer;
    if(!shell || (!article && (!viewer || !viewer.contains(shell))))return null;
    const link=viewer && !stamp.poster && hasNoXPlayerSource(v) && v.closest('a[href]');
    const bare=!stamp.poster && bareSearchPlayer(v,stamp.xPost,stamp.ordinal);
    if(v.currentSrc && v.readyState>=2 && v.videoWidth && !(bare && v.paused && !v.played.length && !movingTimeline(v)))return null;
    if(!bare && !link && !/^https:\/\/pbs\.twimg\.com\/(?:amplify_video_thumb|ext_tw_video_thumb|tweet_video_thumb)\//.test(stamp.poster))return null;
    return {article,shell,viewer:viewer || null,link,bare,bareLink:bare && stamp.ordinal?v.closest('a[href]'):null,stamp,page:location.href,scroll:xScroll,sourceWasPresent:!hasNoXPlayerSource(v)};
  }
  function xOnScreen(v,allowLoading=false){
    const r=v.getBoundingClientRect(),l=Math.max(0,r.left),t=Math.max(0,r.top),w=Math.min(innerWidth,r.right)-l,h=Math.min(innerHeight,r.bottom)-t;
    if(w<70 || h<45 || !v.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return false;
    const x=l+w/2,y=t+h/2,hit=document.elementFromPoint(x,y);
    if(isXFullscreenPage && !xViewerFront(v,x,y))return false;
    return atPoint(document,x,y,true)===v || !!(allowLoading && hit && xVideoUnderControl(hit,hit.closest(xPlayerArea),x,y,true)===v);
  }
  function hasNoXPlayerSource(v){
    return !v.currentSrc && !v.hasAttribute('src') && !v.querySelector('source[src]') &&
      !v.srcObject && !v.error && v.readyState===0 && !v.videoWidth;
  }

  function singleXSource(v){
    const children=v.querySelectorAll('source[src]');
    return v.hasAttribute('src') ? (children.length?null:v) :
      children.length===1 && children[0].parentElement===v ? children[0] : null;
  }
  function currentXSource(v,owner){
    if(!owner || v.error || singleXSource(v)!==owner)return '';
    const url=owner.src;
    if(!url?.startsWith('https://video.twimg.com/') || !/\.(?:mp4|m3u8)(?:\?|$)/i.test(url) ||
       (v.currentSrc && v.currentSrc!==url))return '';
    if(owner!==v){
      if(owner.media && !matchMedia(owner.media).matches)return '';
      const type=owner.getAttribute('type')?.trim() || '';
      const mime=type.split(';',1)[0].trim().toLowerCase();
      if(type && (/\.mp4(?:\?|$)/i.test(url) ? mime!=='video/mp4' || (/;\s*codecs\s*=/i.test(type) && !v.canPlayType(type)) :
          !['application/vnd.apple.mpegurl','application/x-mpegurl'].includes(mime)))return '';
    }
    return url;
  }
  // Track the original source node from the selection, even before a toolbar
  // click. Reading a declaration does not mean the video has played.
  function watchXPostPlayback(v){
    let owner=singleXSource(v),assigned=!!owner,invalid=!owner && !hasNoXPlayerSource(v),closed=false;
    const events=new AbortController();
    for(const type of ['encrypted','abort','error'])v.addEventListener(type,()=>{invalid=true;},{signal:events.signal});
    function claim(n){
      if(owner && owner!==n)invalid=true;
      owner=n;
    }
    function changes(records){
      for(const r of records){
        if(r.type==='attributes' && (r.target===v || r.target.localName==='source')){
          if(r.attributeName==='type' || r.attributeName==='media'){
            if(r.target===owner && r.target!==v)invalid=true;
            continue;
          }
          if(assigned || r.oldValue!==null || !r.target.hasAttribute('src'))invalid=true;
          assigned=true;claim(r.target);
        }
        if(r.type!=='childList')continue;
        for(const n of r.removedNodes){
          if(n===owner || n.nodeType===1 && (n.matches('source') || n.querySelector('source')))invalid=true;
        }
        for(const n of r.addedNodes){
          if(n.nodeType!==1)continue;
          if(n.matches('source[src]'))claim(n);
          if(n.querySelector('source[src]'))invalid=true;
        }
      }
    }
    const observer=new MutationObserver(changes);
    observer.observe(v,{subtree:true,childList:true,attributes:true,attributeFilter:['src','type','media'],attributeOldValue:true});
    const current=()=>{
      changes(observer.takeRecords());
      const url=!closed && !invalid && currentXSource(v,owner);
      return url?{owner,url}:null;
    };
    const read=async(sameTarget)=>{
      const deadline=performance.now()+2500;
      for(;;){
        const src=current()?.url;
        if(!src || !/\.mp4(?:\?|$)/i.test(src) || performance.now()>=deadline || !sameTarget())return '';
        if(v.currentSrc===src && v.readyState>=2 && v.videoWidth && v.videoHeight && !movingTimeline(v))return src;
        await new Promise(ok=>setTimeout(ok,60));
      }
    };
    return {read,current,pristine(){changes(observer.takeRecords());return !closed && !invalid && !owner;},
      close(){closed=true;events.abort();observer.disconnect();}};
  }

  async function saveStalledXPost(v,target,confirm,sameTarget,declared,confirmScrolled){
    if(!confirm() && !confirmScrolled?.())return {error:'视频已切换，请重新点选。'};
    const stamp={...target.stamp};
    if(v===activeVideo)showMessage('正在从 X 原帖查找这段视频…');
    return saveBoundVideo(v,declared?.url || '',null,stamp,stamp.xPost,false,confirm,
      ()=>target.declarations.read(sameTarget),declared,confirmScrolled);
  }
  async function saveLoadingX(v,choice){
    const stale={error:'视频已切换，请在想保存的视频上重新点下载。'};
    if(!choice?.loading || xChoice!==choice || choice.video.deref()!==v || submittedXChoices.has(choice))return stale;
    const target=choice.loading;
    if(!v.isConnected || xScroll!==target.scroll || !xOnScreen(v,true))return stale;
    // Snapshot what this click actually saw. A newly assigned source after
    // scrolling can never identify the file for an offscreen player.
    let declaredAtTarget=target.declarations.current();
    const poster=v.poster,originRect=v.getBoundingClientRect?.();
    const imgs=!poster && target.shell.querySelectorAll('img'),thumb=imgs?.length===1?imgs[0]:null;
    const thumbSrc=thumb?.src,thumbSet=thumb?.srcset,paintedThumb=thumb?.checkVisibility({checkOpacity:true,checkVisibilityCSS:true});
    submittedXChoices.add(choice);
    clearTimeout(xChoiceTimer);choice.at=performance.now();
    const deadline=performance.now()+4000, guard=new AbortController();
    let replaced=false,loads=0,seenSource=v.currentSrc || target.stamp.url;
    let sourceWasPresent=target.sourceWasPresent || !hasNoXPlayerSource(v);
    const empty=()=>{
      return !sourceWasPresent && !loads && !seenSource && !target.stamp.url && hasNoXPlayerSource(v) &&
        target.declarations.pristine();
    };
    const listen=(name,fn)=>v.addEventListener(name,fn,{signal:guard.signal});
    listen('loadstart',e=>{if(e.isTrusted && ++loads>1)replaced=true;});
    for(const name of ['encrypted','abort','error'])listen(name,()=>{replaced=true;});
    listen('emptied',()=>{if(loads || seenSource)replaced=true;});
    const sameIdentity=()=>!replaced && submittedXChoices.has(choice) && location.href===target.page &&
      v.closest('article')===target.article && (v.closest(xPlayerArea) || target.article || target.viewer)===target.shell &&
      (!target.viewer || (v.closest('[role="dialog"]') || document.fullscreenElement)===target.viewer &&
        target.viewer.isConnected && !v.closest('[hidden],[inert],[aria-hidden="true"]')) &&
      (!target.link || v.closest('a[href]')===target.link) &&
      xPostForVideo(v)===target.stamp.xPost && xHint(v,target.stamp.xPost).ordinal===target.stamp.ordinal &&
      !v.srcObject && !protectedVideo(v);
    const sameTarget=()=>{
      if(!v.isConnected || (!target.viewer && xScroll!==target.scroll) || !sameIdentity() ||
        playerPoster(v)!==target.stamp.poster || !xOnScreen(v,true))return false;
      // The first source may arrive while a public lookup is already waiting.
      // Pin it only while the submitted player is still visible and unchanged.
      declaredAtTarget ||= target.declarations.current();
      return true;
    };
    const confirmScrolled=()=>{
      if(!target.article || !target.scrolled || performance.now()-choice.at>90000 || !sameIdentity() || v.error || v.duration===Infinity ||
        (v.seekable?.length && v.seekable.start(0)>1) || (v.readyState>=2 && movingTimeline(v)) ||
        v.isConnected!==target.article.isConnected || v.isConnected!==target.shell.isConnected)return false;
      if(v.isConnected){
        const r=v.getBoundingClientRect();
        // A trackpad moves the card over several frames. The metadata reply
        // can arrive while its original player is still partly on screen.
        if(!originRect || !(r.width>0 && r.height>0) || (r.top===originRect.top && r.left===originRect.left))return false;
      }
      if(v.poster!==poster)return false;
      if(thumb && (target.shell.querySelectorAll('img').length!==1 || target.shell.querySelector('img')!==thumb ||
        thumb.src!==thumbSrc || thumb.srcset!==thumbSet || (thumb.currentSrc || thumb.src).split(/[?#]/,1)[0]!==target.stamp.poster))return false;
      // Connected cards can still recheck CSS or image alignment. A detached
      // subtree has no geometry to identify a decorative background.
      if(v.isConnected || poster){
        if(playerPoster(v)!==target.stamp.poster)return false;
      }else if(!paintedThumb)return false;
      if(!declaredAtTarget)return empty();
      const now=target.declarations.current();
      return now?.owner===declaredAtTarget.owner && now.url===declaredAtTarget.url &&
        (!target.stamp.url || target.stamp.url===declaredAtTarget.url);
    };
    try{
      if(target.bare){
        const article=target.article,time=article.querySelector('a[href] time'),perma=time?.closest('a'),href=perma?.href;
        const number=target.bareLink,numberHref=number?.href,source=v.getAttribute('src');
        const pinned=[v,target.shell,time,perma,number].filter(Boolean);
        const inspect=records=>{
          for(const m of records){
            if(m.type==='attributes' && pinned.includes(m.target) ||
              m.type==='childList' && [...m.removedNodes].some(n=>pinned.some(el=>n===el || n.contains(el))) ||
              m.type==='childList' && m.target===v && [...m.addedNodes,...m.removedNodes].some(n=>n.nodeName==='SOURCE'))replaced=true;
          }
        };
        const observer=new MutationObserver(inspect);
        observer.observe(article,{subtree:true,childList:true,attributes:true,attributeFilter:['src','poster','href','data-testid']});
        const current=()=>{
          inspect(observer.takeRecords());
          if(!time || !perma || time.closest('a')!==perma || perma.href!==href || article.querySelector('a[href] time')!==time ||
            number?.href!==numberHref || (number && v.closest('a[href]')!==number) || v.getAttribute('src')!==source ||
            !sameIdentity() || !bareSearchPlayer(v,target.stamp.xPost,target.stamp.ordinal) ||
            v.duration===Infinity || (v.seekable?.length && v.seekable.start(0)>1) || (v.readyState>=2 && movingTimeline(v)))return false;
          if(sameTarget())return true;
          if(!target.scrolled || document.hidden || performance.now()-choice.at>90000 || v.isConnected!==article.isConnected ||
            v.isConnected!==target.shell.isConnected || v.closest('[hidden],[inert],[aria-hidden="true"]'))return false;
          if(!v.isConnected)return true;
          const r=v.getBoundingClientRect();
          return r.width>0 && r.height>0 && (r.top!==originRect.top || r.left!==originRect.left) &&
            v.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}) && playerPoster(v)===target.stamp.poster;
        };
        try{return await saveStalledXPost(v,target,current,sameTarget);}
        finally{observer.disconnect();}
      }
      for(;;){
        if(!sameTarget()){
          if(!confirmScrolled())return stale;
          return await saveStalledXPost(v,target,()=>false,sameTarget,declaredAtTarget,confirmScrolled);
        }
        // Some expanded viewers expose only the numbered attachment link.
        // A source-less click can fetch exactly that public attachment.
        if(target.link){
          if(!empty())return stale;
          return await saveStalledXPost(v,target,()=>sameTarget() && empty(),sameTarget);
        }
        if(!hasNoXPlayerSource(v))sourceWasPresent=true;
        const expired=performance.now()>=deadline;
        if(location.pathname==='/search' && v.readyState<2 && sameTarget() && !v.error && !v.srcObject && v.duration!==Infinity &&
          (empty() || (v.currentSrc || v.src || '').startsWith('blob:'+location.origin+'/'))){
          const selectedSrc=v.currentSrc || v.src || '';
          return await saveStalledXPost(v,target,()=>sameTarget() && !v.error && v.duration!==Infinity &&
            (!v.seekable?.length || v.seekable.start(0)<=1) && (v.readyState<2 || !movingTimeline(v)) &&
            (v.currentSrc || v.src || '')===selectedSrc,sameTarget,undefined,confirmScrolled);
        }
        if((expired || v.preload==='none') && v.readyState<2 && !v.videoWidth){
          const declared=target.declarations.current();
          if(declared && (!target.stamp.url || target.stamp.url===declared.url)){
            const confirm=()=>{
              const now=target.declarations.current();
              return now?.owner===declared.owner && now.url===declared.url && sameTarget() && v.duration!==Infinity &&
                !(v.seekable?.length && v.seekable.start(0)>1) && (v.readyState<2 || !!v.videoWidth && !movingTimeline(v));
            };
            return await saveStalledXPost(v,target,confirm,sameTarget,declared,confirmScrolled);
          }
        }
        if(expired){
          if(empty())return await saveStalledXPost(v,target,()=>sameTarget() && empty(),sameTarget,undefined,confirmScrolled);
          return {error:'刚点的视频还没加载好，请播放后再点下载。'};
        }
        const src=v.currentSrc;
        if(src && ((target.stamp.url && src!==target.stamp.url) || (seenSource && src!==seenSource)))return stale;
        if(src)seenSource=src;
        if(src && v.readyState>=2 && v.videoWidth && xOnScreen(v)){
          const stamp=sourceStamp(v);stamp.xPost=target.stamp.xPost;stamp.ordinal=target.stamp.ordinal;
          if(stamp.url!==src || v.error || movingTimeline(v))return stale;
          // Preloading the first frame while paused does not prove playback.
          // Keep the ordinary on-screen file path and its original scroll guard.
          return await saveBoundVideo(v,src,null,stamp,stamp.xPost,true,undefined,undefined,undefined,undefined,
            (v.paused || target.viewer) && {sameTarget,confirmScrolled,paused:v.paused});
        }
        await new Promise(ok=>setTimeout(ok,100));
      }
    }finally{
      guard.abort();submittedXChoices.delete(choice);
      if(xChoice!==choice)target.declarations.close();
      else {
        const left=30000-(performance.now()-choice.at);
        if(left<=0)clearXSelection();else xChoiceTimer=setTimeout(clearXSelection,left);
      }
    }
  }

  chrome.runtime.onMessage.addListener((message, sender, respond) => {
    if (sender.id !== chrome.runtime.id) return;
    if(message?.type==='VP_X_VISIBLE_SAVE' || message?.type==='VP_X_CURRENT_RECEIPT'){
      if((sender.url?sender.url!==chrome.runtime.getURL('popup.html'):sender.origin!==new URL(chrome.runtime.getURL('/')).origin) || window!==window.top ||
        !/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(location.origin) || message.page!==location.href){
        respond({error:'网页已切换，请重新打开视频口袋。'});return;
      }
      const all=[];videosIn(document,all);
      const visible=all.filter(v=>{
        if(message.postId && (message.postId!==xPostForVideo(v) || message.photo ||
          message.ordinal && xHint(v,message.postId).ordinal!==message.ordinal))return false;
        return xOnScreen(v);
      });
      const playing=visible.filter(v=>!v.paused && !v.ended);
      const choice=xChoice?.page===location.href && (submittedXChoices.has(xChoice) || performance.now()-xChoice.at<=30000) ? xChoice : null;
      const recent=choice?.video.deref();
      if(message.type==='VP_X_CURRENT_RECEIPT'){
        const v=choice?(visible.includes(recent)?recent:null):playing.length===1?playing[0]:visible.length===1?visible[0]:null;
        const attempt=v && downloadAttempts.get(v);
        if(attempt && attempt.page===location.href && (attempt.stamp.xPost ?? null)===xPostForVideo(v) &&
           matchesSave(v,attempt.stamp,attempt.stalled)){
          respond({id:attempt.downloadId,jobId:attempt.jobId});
        }else respond({});
        return;
      }
      if(choice?.loading && recent){
        if(message.photo || (message.postId && message.postId!==choice.stamp.xPost) || (message.ordinal && message.ordinal!==choice.stamp.ordinal)){
          respond({error:'帖子已切换，请在想保存的视频上重新点下载。'});return;
        }
        if(pendingClicks.has(recent) || jobLabel(recent)){respond({error:'正在处理这条视频，请稍候。'});return;}
        pendingClicks.add(recent);
        saveLoadingX(recent,choice).then(r=>respond(r || {error:'播放器已切换，请再点一次。'}),
          e=>respond({error:e.message})).finally(()=>pendingClicks.delete(recent));
        return true;
      }
      if(recent?.isConnected && !recent.currentSrc && !protectedVideo(recent) && sameVideo(recent,choice.stamp)){
        respond({error:'刚点的视频还没加载好，请播放后再点下载。'});return;
      }
      if(choice && (!recent || !visible.includes(recent) || xPostForVideo(recent)!==choice.stamp.xPost || !sameVideo(recent,choice.stamp))){
        respond({error:'刚点过的视频已切换或不在画面上。请直接点想保存的视频上的「下载视频」。'});return;
      }
      const chosen=!!recent;
      if(!chosen && !playing.length && visible.length<=1){
        const cover=globalThis.videoPocketToolbarCover?.(message,visible.length===1);
        if(cover){Promise.resolve(cover).then(respond,()=>respond({error:'封面已变化，请再点一次下载。'}));return true;}
      }
      const video=chosen?recent:playing.length===1?playing[0]:visible.length===1?visible[0]:null;
      if(!video){respond({missing:!visible.length,...(visible.length>1 && message.postId && !message.ordinal && !message.photo &&
        !visible.some(protectedVideo) && {choosePost:true}),error:visible.length?'这页有多个视频。直接点想保存的画面上的「下载视频」即可。':'当前没有可确认的视频。请让想保存的视频出现在画面上，再点下载。'});return;}
      if(protectedVideo(video) || pendingClicks.has(video) || jobLabel(video)){
        respond({error:protectedVideo(video)?'这个播放器已启用内容保护。':'这段视频正在处理，请稍候。'});return;
      }
      pendingClicks.add(video);const stamp=sourceStamp(video);stamp.xPost=xPostForVideo(video);stamp.ordinal=xHint(video,stamp.xPost).ordinal;
      const loading=xLoadingTarget(video,stamp);
      const choiceAtClick=loading && rememberXChoice(video,stamp,loading);
      (loading?saveLoadingX(video,choiceAtClick):saveBoundVideo(video,stamp.url,stamp.stream,stamp,stamp.xPost))
        .then(r=>respond(r || {error:'播放器已切换，请再点一次。'}),e=>respond({error:e.message})).finally(()=>pendingClicks.delete(video));
      return true;
    }
    if(message?.type==='VP_X_FILE_RESULT'){
      const video=xResultPlayers.get(message.attemptId)?.deref() || activeVideo;
      const attempt=video && downloadAttempts.get(video);
      if(attempt && attempt.id===message.attemptId && (!attempt.page || attempt.page===location.href) && matchesSave(video,attempt.stamp,attempt.stalled)){
        attempt.fileResult=message.message;
        attempt.fileFailed=message.failed===true;
        if(video===activeVideo && !hudHidden){show(video);if(video===activeVideo)showMessage(message.message);}
      }
      return;
    }
    if (message?.type === 'VP_DOWNLOAD_FAILED') {
      const videos = [];
      videosIn(document,videos);
      const video = videos.find(v => downloadAttempts.get(v)?.id === message.attemptId);
      if (video) {
        const attempt = downloadAttempts.get(video);
        attempt.failed = true;
        if(isXFilePage){
          if(video===activeVideo && sameVideo(video,attempt.stamp))showMessage('下载中断了，可以再点一次下载。');
          respond({ok:true});return;
        }
        const offered = offerRecording(video,attempt.stamp,true);
        if (!offered && video.paused && sameVideo(video,attempt.stamp)) {
          video.addEventListener('playing', () => {
            if (downloadAttempts.get(video) === attempt) offerRecording(video,attempt.stamp,true);
          }, {once:true});
        }
      }
      respond({ok:true});
      return;
    }
    if (message?.type === 'VP_START_PLAYER') {
      const videos = [];
      videosIn(document,videos);
      const video = videos.find(v => playerTargets.get(v)?.key === message.key);
      if (!video) { respond({ok:false,error:'播放器已切换，请刷新后再录制。'}); return; }
      startPlayerCapture(video,playerTargets.get(video).stamp,message.videoOnly === true,message.fromStart === true).then(() => respond({ok:true}),
        error => respond({ok:false,error:error.message,code:error.code}));
      return true;
    }
    if (message?.type === 'VP_PLAYER_ALIVE') {
      const capture = playerCapture;
      respond({alive:!!capture && capture.id === message.captureId && sameVideo(capture.video,capture.stamp) &&
        !protectedVideo(capture.video)});
      return;
    }
    if (message?.type === 'VP_STOP_PLAYER') {
      if (!playerCapture || playerCapture.id !== message.captureId) { respond({ok:false}); return; }
      const capture = playerCapture;
      capture.stopRequested = true;
      capture.startController.abort(new DOMException('录制已取消。','AbortError'));
      capture.discardRequested ||= message.discard === true;
      if (capture.session) {
        if (capture.discardRequested) capture.session.discard();
        else capture.session.stop();
      }
      respond({ok:true});
      return;
    }
    if(message?.type==='VP_CONFIRM_X_STALLED'){
      const video=xResultPlayers.get(message.attemptId)?.deref(),attempt=video && downloadAttempts.get(video);
      const stamp=attempt?.stamp;
      const belongs=()=>attempt && attempt===downloadAttempts.get(video) && attempt.id===message.attemptId && attempt.page===location.href &&
        stamp.xPost===message.xPost && stamp.ordinal===message.ordinal && stamp.poster.split(/[?#]/,1)[0]===message.poster && !!attempt.confirmStalled;
      if(!belongs() || (message.quoteParent && globalThis.videoPocketQuoteParent?.(video.closest('article'),video)!==message.quoteParent)){respond({ok:false});return;}
      if(!stamp.poster){
        if(message.bareSearch===true){
          respond({ok:!!attempt.stalled?.bare && attempt.confirmStalled()});return;
        }
        respond({ok:!!attempt.stalled?.viewer && message.viewerPage===attempt.page &&
          message.declaredSrc==null && attempt.confirmStalled()});return;
      }
      if(attempt.confirmScrolled?.() && message.declaredSrc===attempt.stalled?.declared?.url){
        respond({ok:false,scrolledStalled:true});return;
      }
      if(attempt.stalled?.declared){
        const {url}=attempt.stalled.declared;
        respond(attempt.confirmStalled() && message.declaredSrc===url?{ok:true,declared:url}:{ok:false});return;
      }
      if(message.declaredSrc!=null){respond({ok:false});return;}
      if(attempt.confirmStalled()){respond({ok:true});return;}
      attempt.readPlayback().then(played=>{
        if(!belongs()){respond({ok:false});return;}
        if(attempt.confirmScrolled?.()){respond({ok:false,scrolledStalled:true});return;}
        respond(played?{ok:true,played}:{ok:false});
      },()=>respond({ok:false}));
      return true;
    }
    if (message?.type === 'VP_CONFIRM_PLAYER') {
      const bound=xResultPlayers.get(message.attemptId)?.deref(),waiting=bound && downloadAttempts.get(bound);
      if(message.playbackEvidence){
        const ok=isXFullscreenPage && xPlaybackTimeline() && !document.hidden &&
          waiting?.id===message.attemptId && waiting.page===location.href && bound?.isConnected &&
          message.playerSrc===waiting.stamp.url && sameVideo(bound,waiting.stamp) && bound.readyState>=2 &&
          !protectedVideo(bound) && !movingTimeline(bound) && xOnScreen(bound) && bound.videoWidth>0 &&
          Number.isFinite(bound.duration) && bound.duration>0;
        if(!ok){respond({ok:false});return;}
        const since=Math.max(0,(waiting.stamp.since || performance.timeOrigin)-performance.timeOrigin-2500);
        const asset=u=>u.split('/').slice(3,5).join('/');
        const fragments=[...xFragments].filter(([,time])=>time>=since).map(([u])=>u);
        const assets=new Set(fragments.map(asset));
        const masters=[...xMasters.keys()].filter(u=>assets.has(asset(u)));
        respond({ok:true,duration:bound.duration,masters:masters.length<=4?masters:[],
          fragments:assets.size===1?fragments.slice(-12):fragments.length<=12?fragments:[]});
        return;
      }
      if(message.playingSolo){
        respond({ok:!!waiting?.playingSolo && waiting.id===message.attemptId && waiting.stamp.xPost===message.xPost &&
          waiting.stamp.url===message.playerSrc && waiting.playingSolo(message.playingSolo)});return;
      }
      if(message.searchFile===true){
        const s=waiting?.stamp;
        respond({ok:!!waiting?.searchFile && waiting.id===message.attemptId && s.xPost===message.xPost && s.ordinal===message.ordinal &&
          s.url===message.playerSrc && waiting.searchFile.valid()});return;
      }
      if(message.quoteParent && (!bound || globalThis.videoPocketQuoteParent?.(bound.closest('article'),bound)!==message.quoteParent)){respond({ok:false});return;}
      if(waiting?.id===message.attemptId && waiting?.waitedGuard && !waiting.waitedGuard.sameTarget()){
        const stamp=waiting.stamp;
        const match=message.playerSrc===stamp.url && message.xPost===stamp.xPost && message.ordinal===stamp.ordinal &&
          message.poster===stamp.poster.split(/[?#]/,1)[0] && waiting.waitedGuard.confirmScrolled();
        respond(match?{ok:false,scrolledStalled:true}:{ok:false});return;
      }
      if(scrolledXPlayer(message)){respond({ok:false,scrolledPlayer:true,played:xPlayerClicks.get(message.attemptId).played});return;}
      const videos = [];
      videosIn(document, videos);
      const same = videos.filter(v => {
        if (mediaSource(v).url !== message.playerSrc || (message.poster && playerPoster(v).split(/[?#]/,1)[0] !== message.poster)) return false;
        const attempt = downloadAttempts.get(v);
        return !message.attemptId || (attempt?.id === message.attemptId && sameVideo(v,attempt.stamp));
      });
      // An explicit HLS source can be saved even if the browser has no native
      // HLS decoder. The original gesture and exact source still have to match.
      const hint=same.length===1?xHint(same[0],message.xPost):{};
      const feed = same.length===1 && !!message.attemptId && xPostForVideo(same[0])===message.xPost &&
        (!message.ordinal || hint.ordinal===message.ordinal) && (!message.solePlayer || hint.solePlayer) &&
        (!!message.poster || !!message.ordinal || !!message.solePlayer || !!message.explicit);
      const explicit = same.length === 1 && message.explicit && message.attemptId &&
        (explicitUrl(same[0]) === message.playerSrc || message.playerSrc.startsWith('blob:'));
      if(message.replay){
        const r=message.replay,v=same[0];
        const matches=downloadAttempts.get(v)?.page===message.page && location.href===message.page && window===top && !!message.attemptId && videos.length===1 && same.length===1 &&
          v.readyState>=2 && v.videoWidth>0 && !v.srcObject && !protectedVideo(v) && !movingTimeline(v) &&
          Math.abs(v.duration-r.duration)<=Math.min(2,Math.max(0.25,r.duration*0.01)) &&
          (v.currentSrc===r.url || (v.currentSrc.startsWith('blob:'+location.origin+'/') && !!r.poster && !!v.poster));
        respond(matches?{ok:true,poster:v.poster}:{ok:false});return;
      }
      if(message.vimeoId){
        if(!/^\d{1,22}$/.test(message.vimeoId) || same.length!==1 || !message.attemptId || protectedVideo(same[0]) || (!explicit && !same[0].videoWidth)){
          respond({ok:false});return;
        }
        const prefix='https://player.vimeo.com/progressive_redirect/download/'+message.vimeoId+'/rendition/';
        const links=new Set();
        for(const a of document.querySelectorAll('a[href^="https://player.vimeo.com/progressive_redirect/download/"]')){
          if(a.href.startsWith(prefix) && !a.closest('[hidden],[inert],[aria-hidden="true"],template,noscript'))links.add(a.href);
          if(links.size>64)break;
        }
        respond({ok:true,links:links.size<=64?[...links]:[],title:(same[0].getAttribute('aria-label') || same[0].title || '').slice(0,140)});return;
      }
      respond({ok: same.length === 1 && (message.xPost ? feed : explicit || (same[0].readyState >= 2 && !!same[0].videoWidth)) && !protectedVideo(same[0]) &&
        (!message.mangoVideoId || /^\/b\/\d+\/(\d+)\.html$/.exec(location.pathname)?.[1] === message.mangoVideoId) &&
        (!message.tikTokPost || message.tikTokPost === tikTokPostLink(same[0],videos.length))});
      return;
    }
    if (message?.type === 'VP_WATCH_END') {
      watchForEnd(message).then(respond, () => respond({ok:false}));
      return true;
    }
    if (message?.type === 'VP_CAPTURE_HUD') {
      hudKnown = true;
      hudHidden = !!message.hidden;
      if (hudHidden) {
        clearTimeout(feedbackTimer);
        feedbackTimer = null;
        dismiss();
      } else {
        clearEndWatch?.();
        schedulePointer(true);
      }
      respond({ok: true});
      return;
    }
    let task;
    if (message?.type === 'VP_SNAPSHOT') task = snapshot(message.since || 0, message.checkRecording);
    else if (message?.type === 'VP_SAVE_BLOB') task = saveBlob(message);
    else return;
    task.then(respond, err => respond({ok: false, error: err.message || '读取视频失败，请再试一次。'}));
    return true;
  });

  function dismiss() {
    activeVideo = null;
    syncFileProgress();
    if (overlay) overlay.style.setProperty('display', 'none', 'important');
  }

  function showMessage(message) {
    clearTimeout(feedbackTimer);
    notice.textContent = message;
    feedbackTimer = setTimeout(() => { notice.textContent = ''; feedbackTimer = null; schedulePointer(); }, 3300);
  }

  // Only the visible original player may ask for this click's native download.
  // This query reads progress; retry, resume and cancel remain separate actions.
  function visibleFileAttempt(){
    const v=activeVideo, a=v && downloadAttempts.get(v);
    if(!fileProgressText || !isXFilePage || document.hidden || hudHidden || !Number.isInteger(a?.downloadId) ||
        a.progressEnded || a.fileResult!==undefined || a.failed || a.page!==location.href ||
        !matchesSave(v,a.stamp,a.stalled) || protectedVideo(v) ||
        !v.checkVisibility({opacityProperty:true,visibilityProperty:true}))return null;
    const r=v.getBoundingClientRect();
    if(Math.min(innerWidth,r.right)-Math.max(0,r.left)<100 || Math.min(innerHeight,r.bottom)-Math.max(0,r.top)<64)return null;
    const keyboard=(document.activeElement===v && v.matches(':focus-visible')) ||
      (document.activeElement===overlay && button.matches(':focus-visible'));
    if(!keyboard && (pointerX==null || hudVideoAt(pointerX,pointerY,true)!==v))return null;
    return a;
  }
  function setFileProgress(text){
    if(fileProgressText && fileProgressText.textContent!==text)fileProgressText.textContent=text;
  }
  function syncFileProgress(){
    const a=visibleFileAttempt();
    if(a!==progressView){
      progressView=a;progressEpoch++;progressErrors=0;
      clearTimeout(progressTimer);progressTimer=null;setFileProgress('');
    }
    if(a && progressTimer==null && !progressPending && progressErrors<3)progressTimer=setTimeout(readFileProgress,0);
  }
  async function readFileProgress(){
    progressTimer=null;
    const a=visibleFileAttempt(),epoch=progressEpoch;
    if(!a || a!==progressView){syncFileProgress();return;}
    progressPending=true;
    let result;
    try{result=await chrome.runtime.sendMessage({type:'PAGE_X_FILE_PROGRESS',downloadId:a.downloadId,attemptId:a.id});}
    catch{ /* A closed extension context cannot refresh this label. */ }
    progressPending=false;
    if(epoch!==progressEpoch || a!==visibleFileAttempt()){syncFileProgress();return;}
    if(!result?.ok){
      setFileProgress('');
      if(++progressErrors<3)progressTimer=setTimeout(readFileProgress,2000);
      return;
    }
    progressErrors=0;
    if(!result.active){a.progressEnded=true;syncFileProgress();return;}
    setFileProgress(result?.active && typeof result.progressLabel==='string'?result.progressLabel:'');
    progressTimer=setTimeout(readFileProgress,1000);
  }

  function sourceStamp(video) {
    return {url:mediaSource(video).url, stream:video.srcObject, poster:playerPoster(video), since:loadTimes.get(video)};
  }

  function sameVideo(video, stamp) {
    return !!stamp && video.isConnected && mediaSource(video).url === stamp.url &&
      (!stamp.xFileFallback || (location.href===stamp.page && video.closest('article')===stamp.article)) &&
      video.srcObject === stamp.stream && playerPoster(video) === stamp.poster && loadTimes.get(video) === stamp.since &&
      (stamp.xPost==null || (stamp.xPost===xPostForVideo(video) && xHint(video,stamp.xPost).ordinal===stamp.ordinal));
  }

  function localId() {
    return Array.from(crypto.getRandomValues(new Uint8Array(16)), byte => byte.toString(16).padStart(2,'0')).join('');
  }

  // A saved public attachment may start playing on the formerly empty element.
  // Keep its receipt only when the new CDN source identifies that exact attachment.
  function matchesSave(v,stamp,stalled){
    if(!stalled)return sameVideo(v,stamp);
    if(!v.isConnected || stalled.page!==location.href || v.closest('article')!==stalled.article ||
       (v.closest(xPlayerArea) || stalled.article || stalled.viewer)!==stalled.shell ||
       (stalled.viewer && (v.closest('[role="dialog"]') || document.fullscreenElement)!==stalled.viewer) || v.srcObject || protectedVideo(v) ||
       playerPoster(v)!==stamp.poster || xPostForVideo(v)!==stamp.xPost || xHint(v,stamp.xPost).ordinal!==stamp.ordinal)return false;
    if(stalled.declared){
      const {owner,url}=stalled.declared;
      return currentXSource(v,owner)===url;
    }
    if(stalled.bareLink && (v.closest('a[href]')!==stalled.bareLink || stalled.bareLink.href!==stalled.bareHref))return false;
    if(sameVideo(v,stamp))return stalled.bare?bareSearchPlayer(v,stamp.xPost,stamp.ordinal) && v.getAttribute('src')===stalled.bareSource:hasNoXPlayerSource(v);
    if(!stalled.asset || !v.currentSrc || v.error)return false;
    const src=v.currentSrc.split(/[?#]/,1)[0];
    if(stalled.asset.startsWith('tweet_video/'))return src==='https://video.twimg.com/'+stalled.asset+'.mp4';
    return src.startsWith('https://video.twimg.com/'+stalled.asset+'/') && /\.(mp4|m3u8)$/i.test(src);
  }

  function xRetryFor(video){
    const attempt=downloadAttempts.get(video);
    return attempt?.fileFailed && attempt.page===location.href && matchesSave(video,attempt.stamp,attempt.stalled)?attempt:null;
  }

  function needsTabRecording(video) {
    const attempt = downloadAttempts.get(video);
    return attempt?.failed === true && sameVideo(video,attempt.stamp) && sameVideo(video,captureDenied.get(video));
  }

  function offerRecording(video, stamp, failed = false) {
    if (playerCapture || protectedVideo(video) || !sameVideo(video,stamp)) return false;
    const canRecord = !sameVideo(video,captureDenied.get(video)) && globalThis.videoPocketPlayerRecording?.canOffer(video);
    if (canRecord && !sameVideo(video,recordingOffers.get(video))) recordingOffers.set(video,stamp);
    if (activeVideo === video && (failed || canRecord)) {
      show(video);
      const hint = stamp.xFileFallback ? xRecordingHint(video) : canRecord ? '点画面上的录制按钮，从现在开始保存。' : '点工具栏里的「视频口袋」录制当前标签页。';
      showMessage((failed ? '下载失败。' : '') + hint);
    }
    return !!canRecord;
  }

  function xRecordingHint(video){
    const action=canRecordFromStart(video)?'从头录制':'从当前进度录制';
    return '未找到原视频文件。可在视频上重试下载，或点「'+action+'」。录制时请保持播放。';
  }

  async function recordingMessage(message) {
    const result = await chrome.runtime.sendMessage(message);
    if (!result?.ok) throw new Error(result?.error || '录制连接已断开，请重新播放后再试。');
    return result;
  }

  function canRecordFromStart(video) {
    return globalThis.videoPocketPlayerRecording?.canRewind(video) && !movingTimeline(video);
  }

  async function startPlayerCapture(video, stamp = recordingOffers.get(video), videoOnly = false, fromStart = false) {
    const recorder = globalThis.videoPocketPlayerRecording;
    if (!sameVideo(video,stamp) || sameVideo(video,captureDenied.get(video)) || !recorder?.canOffer(video) || playerCapture) {
      throw new Error('请重新选择正在播放的视频。');
    }
    if (videoOnly && (!recordingOffers.get(video)?.videoOnly || !sameVideo(video,recordingOffers.get(video)))) {
      throw new Error('播放器已变化，请重新选择录制方式。');
    }
    if (fromStart && !canRecordFromStart(video)) throw Object.assign(new Error('当前视频无法回到开头，可以从现在开始录制。'),{code:'PLAYER_REWIND_UNAVAILABLE'});
    recordingOffers.delete(video);
    const id = localId();
    const capture = {id, video, stamp, startController:new AbortController()};
    playerCapture = capture;
    let nextIndex = 0;
    try {
      capture.session = await recorder.start(video, {
        videoOnly,
        fromStart,
        startSignal:capture.startController.signal,
        rewindAllowed:() => canRecordFromStart(video),
        protectedVideo:() => protectedVideo(video),
        isCurrent:() => sameVideo(video,stamp),
        async onReady() {
          if (!sameVideo(video,stamp) || protectedVideo(video)) throw new Error('视频已切换，请重新选择。');
          await recordingMessage({type:'PAGE_PLAYER_BEGIN', captureId:capture.id, title:playerTitle(video) || document.title});
        },
        async onChunk(blob, elapsedMs) {
          const pieceSize = 192 * 1024;
          for (let offset = 0; offset < blob.size; offset += pieceSize) {
            const bytes = new Uint8Array(await blob.slice(offset,offset+pieceSize).arrayBuffer());
            let binary = '';
            for (let i=0; i<bytes.length; i+=16384) binary += String.fromCharCode(...bytes.subarray(i,i+16384));
            await recordingMessage({type:'PAGE_PLAYER_CHUNK', captureId:capture.id, index:nextIndex++,
              base64:btoa(binary), endOfBlob:offset+bytes.length===blob.size, elapsedMs});
          }
        },
        async onFinish({elapsedMs, discard, note}) {
          let message;
          try {
            const result = await recordingMessage({type:'PAGE_PLAYER_END', captureId:capture.id, elapsedMs, discard, note});
            message = note || (discard || !result.playerFinalized ? '录制已结束，可在视频口袋里查看结果。' : '录制已交给浏览器保存');
          } catch (error) { message = error.message; }
          finally {
            if (playerCapture === capture) playerCapture = null;
            if (activeVideo === video && !hudHidden) { show(video); showMessage(message); }
          }
        }
      });
      if (playerCapture === capture) {
        void recordingMessage({type:'PAGE_PLAYER_STARTED', captureId:capture.id}).catch(() => {});
      }
      if (capture.discardRequested) capture.session.discard();
      else if (capture.stopRequested) capture.session.stop();
    } catch (error) {
      if (playerCapture === capture) playerCapture = null;
      if (error.code === 'PLAYER_CAPTURE_DENIED' && sameVideo(video,stamp)) {
        captureDenied.set(video,stamp);
      } else if (error.code === 'PLAYER_VIDEO_ONLY_AVAILABLE' && sameVideo(video,stamp) && !protectedVideo(video)) {
        recordingOffers.set(video,{...stamp,videoOnly:true});
      } else if (error.code === 'PLAYER_AUDIO_AVAILABLE' && sameVideo(video,stamp) && !protectedVideo(video)) {
        recordingOffers.set(video,{...stamp,videoOnly:false});
      } else if (fromStart && sameVideo(video,stamp) && !protectedVideo(video)) {
        recordingOffers.set(video,{...stamp,videoOnly,noRewind:error.code === 'PLAYER_REWIND_UNAVAILABLE'});
      }
      if (activeVideo === video) show(video);
      throw error;
    }
    if (activeVideo === video && playerCapture === capture) {
      show(video);
      showMessage(fromStart ? '已从开头录制，播完自动保存。' : videoOnly ? '正在只录画面。要结束，点「停止并保存」。' : '只录这条视频，从现在开始。想提前结束，点「停止并保存」。');
    }
  }

  function jobLabel(video) {
    const pageJob=pageJobs.get(video);
    if (!pageJob || !matchesJob(video,pageJob)) return '';
    if (pageJob.phase === 'live') return '停止并保存';
    if (pageJob.phase === 'queued') return '已排队';
    if (pageJob.phase === 'saving' || pageJob.phase === 'finishing') return '正在保存…';
    return pageJob.total ? '保存中 ' + Math.floor(100 * pageJob.done / pageJob.total) + '%' : '正在读取…';
  }

  function matchesJob(video,watch){
    if(watch.stalled)return matchesSave(video,watch.stamp,watch.stalled);
    return video.isConnected && watch.source===mediaSource(video).url && watch.stream===video.srcObject &&
      (!watch.stamp || sameVideo(video,watch.stamp));
  }
  function trackJob(id, video, source, stream, stamp, stalled) {
    const watch = {id, video, source, stream, stamp, stalled, finalChecks:0};
    pageJobs.set(video,watch);
    async function poll() {
      if (pageJobs.get(video) !== watch) return;
      if (!matchesJob(video,watch)) {
        pageJobs.delete(video);
        // Public-post lookups only start finite files. Their download no
        // longer needs the player once the worker has accepted it.
        if(!watch.stalled)chrome.runtime.sendMessage({type:'PAGE_FINISH_LIVE', jobId:id, sourceClosed:true}).catch(() => {});
        return;
      }
      let result;
      try { result = await chrome.runtime.sendMessage({type:'PAGE_JOB', jobId:id}); }
      catch { /* A superseded extension context cannot receive further updates. */ }
      if (pageJobs.get(video) !== watch) return;
      if (!result?.job) {
        if (result?.ok && !result.message && ++watch.finalChecks <= 2) {
          setTimeout(poll, 350);
          return;
        }
        pageJobs.delete(video);
        if (activeVideo === video) {
          show(video);
          if ((result?.message || result?.error) && !sameVideo(video,recordingOffers.get(video))) showMessage(result.message || result.error);
        }
        return;
      }
      Object.assign(watch, result.job);
      if (activeVideo === video && !hudHidden) show(video);
      setTimeout(poll, 850);
    }
    void poll();
  }

  async function clicked(event) {
    if (hudHidden || !event.isTrusted || !activeVideo) return;
    if(button.dataset.retry && button.dataset.retry!==xRetryFor(activeVideo)?.id){show(activeVideo);return;}
    if (event.detail > 0 && /^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(location.origin)) {
      // A virtualized feed can move a different video underneath the fixed HUD
      // even when the pointer has never moved. Read the currently painted player.
      const hit = hudVideoAt(event.clientX,event.clientY,true);
      if (hit !== activeVideo) {
        const previous = activeVideo;
        const ordinarySave = v => !jobLabel(v) && playerCapture?.video !== v &&
          !sameVideo(v,recordingOffers.get(v)) && !needsTabRecording(v);
        const canRetarget = !button.dataset.retry && hit && !protectedVideo(hit) && event.currentTarget === button &&
          ordinarySave(previous) && ordinarySave(hit);
        show(hit);
        if (!canRetarget || activeVideo !== hit) return;
      }
    }
    if (!activeVideo?.isConnected || pendingClicks.has(activeVideo)) return;
    const video = activeVideo;
    const source = mediaSource(video).url;
    const stream = video.srcObject;
    const stamp = sourceStamp(video);
    const clickedPost=xPostForVideo(video);
    stamp.xPost=clickedPost;
    stamp.ordinal=xHint(video,clickedPost).ordinal;
    const secondary = event.currentTarget === rewindButton;
    const fromStart = secondary && rewindButton.dataset.mode==='start';
    if (secondary && (rewindButton.hidden || !sameVideo(video,recordingOffers.get(video)) ||
        (fromStart && !canRecordFromStart(video)) || playerCapture)) { show(video);return; }
    pendingClicks.add(video);
    button.setAttribute('aria-disabled','true');
    try {
      if (protectedVideo(video)) {
        showMessage('此视频使用了播放保护');
        return;
      }
      if (needsTabRecording(video)) {
        showMessage('点浏览器工具栏里的「视频口袋」，再点「录制整个标签页」。');
        return;
      }
      if (playerCapture?.video === video) {
        playerCapture.stopRequested = true;
        playerCapture.startController.abort(new DOMException('录制已取消。','AbortError'));
        playerCapture.session?.stop();
        show(video);
        return;
      }
      if (sameVideo(video,recordingOffers.get(video))) {
        const offer = recordingOffers.get(video);
        if (!offer.xFileFallback || secondary) {
          await startPlayerCapture(video,offer,offer.videoOnly === true,fromStart);
          return;
        }
        recordingOffers.delete(video); // The primary action retries the original file.
        show(video);
      }
      if (jobLabel(video)) {
        const pageJob=pageJobs.get(video);
        if (pageJob.phase === 'live') {
          const current = pageJob;
          const result = await chrome.runtime.sendMessage({type:'PAGE_FINISH_LIVE', jobId:current.id});
          if (result?.ok && pageJobs.get(video) === current) current.phase = 'finishing';
          if (video === activeVideo && sameVideo(video,stamp)) showMessage(result?.error || '正在生成直播文件…');
        } else showMessage(pageJob.phase==='queued'?'已排队，前一条保存后会自动下载':'正在保存，可在视频口袋里查看进度');
        return;
      }
      const loading=xLoadingTarget(video,stamp);
      const choice=isXFullscreenPage && rememberXChoice(video,stamp,loading);
      if(loading){
        showMessage('正在等这条视频加载…');
        const r=await saveLoadingX(video,choice);
        if(activeVideo===video && (r?.error || r?.playerChanged))showMessage(r.error || r.message);
      }else await saveBoundVideo(video,source,stream,stamp,clickedPost);
    } catch (error) {
      if (video === activeVideo && sameVideo(video,stamp)) showMessage(error?.message || '下载未开始，请重试。');
    } finally {
      pendingClicks.delete(video);
      if (video === activeVideo) button.removeAttribute('aria-disabled');
    }
  }

  function rememberXPlayer(video,attempt,binding){
    const {stamp}=attempt,article=video.closest('article');
    if(!binding.xPost || !article || !video.isConnected || video.srcObject || protectedVideo(video) ||
       !video.videoWidth || movingTimeline(video) || video.currentSrc!==stamp.url ||
       !(stamp.url.startsWith('https://video.twimg.com/') || stamp.url.startsWith('blob:'+location.origin+'/')) ||
       !/^https:\/\/pbs\.twimg\.com\/(?:(?:amplify_video|ext_tw_video)_thumb\/\d+\/|tweet_video_thumb\/)/.test(binding.poster))return;
    const area=video.closest('[data-testid="videoPlayer"],[data-testid="videoComponent"]');
    let thumb,css;
    if(!video.poster){
      const imgs=area?.querySelectorAll('img');
      if(imgs?.length===0){
        css=globalThis.videoPocketCssReceipt?.(area,video,binding.poster);
        if(!css)return;
      }else{
        if(imgs?.length!==1 || imgs[0].currentSrc.split(/[?#]/,1)[0]!==binding.poster)return;
        thumb=imgs[0];
      }
    }
    let closed=false;
    const close=()=>{
      if(closed)return;
      closed=true;css?.close();xPlayerClicks.delete(attempt.id);
      for(const type of ['loadstart','emptied','encrypted'])video.removeEventListener(type,close);
    };
    for(const type of ['loadstart','emptied','encrypted'])video.addEventListener(type,close);
    xPlayerClicks.set(attempt.id,{video,article,area,thumb,css,close,thumbSrc:thumb?.src,thumbSet:thumb?.srcset,poster:video.poster,
      src:video.getAttribute('src'),stamp,binding,page:location.href,at:performance.now(),scroll:xScroll,
      played:stamp.url.startsWith('blob:')?globalThis.videoPocketClickedHls?.(video,binding):undefined});
    return close;
  }
  function scrolledXPlayer(m){
    const c=xPlayerClicks.get(m.attemptId);
    if(!c || c.scroll===xScroll || c.page!==location.href || performance.now()-c.at>90000 ||
       m.playerSrc!==c.stamp.url || m.poster!==c.binding.poster || m.xPost!==c.binding.xPost || m.ordinal!==c.binding.ordinal)return false;
    const {video:v,article,area,thumb,stamp}=c;
    if(v.isConnected || article.isConnected || v.closest('article')!==article || protectedVideo(v) ||
       v.srcObject || v.poster!==c.poster || v.currentSrc!==stamp.url || v.getAttribute('src')!==c.src ||
       loadTimes.get(v)!==stamp.since || xPostForVideo(v)!==m.xPost || xHint(v,m.xPost).ordinal!==m.ordinal)return false;
    if(c.css)return c.css.valid();
    return !thumb || (thumb.closest('article')===article && v.closest('[data-testid="videoPlayer"],[data-testid="videoComponent"]')===area &&
      area.querySelectorAll('img').length===1 && area.querySelector('img')===thumb && thumb.src===c.thumbSrc && thumb.srcset===c.thumbSet &&
      (thumb.currentSrc || thumb.src).split(/[?#]/,1)[0]===m.poster);
  }
  async function saveBoundVideo(video,source,stream,stamp,clickedPost,waitedX=false,confirmStalled,readPlayback,declared,confirmScrolled,waitedGuard){
      const previous=downloadAttempts.get(video);
      if(isXFilePage && Number.isInteger(previous?.downloadId) && previous.page===location.href && matchesSave(video,previous.stamp,previous.stalled)){
        const running=await globalThis.videoPocketActiveXFile(previous.downloadId,previous.id);
        if(previous.page!==location.href || !sameVideo(video,stamp) || !matchesSave(video,previous.stamp,previous.stalled) || protectedVideo(video))return {error:'视频已切换，请重新下载。'};
        if(running){if(activeVideo===video && !hudHidden)showMessage(running.message);return running;}
      }
      const attempt = {id:localId(),stamp,confirmStalled,readPlayback,confirmScrolled,waitedGuard};
      if(recordingOffers.get(video)?.xFileFallback) {
        recordingOffers.delete(video);
        if(video===activeVideo && !hudHidden)show(video);
      }
      const fallbackStamp=isXFullscreenPage?{...stamp,xFileFallback:true,page:location.href,article:video.closest('article')}:null;
      if(confirmStalled){
        const article=video.closest('article'),viewer=!article && (video.closest('[role="dialog"]') || document.fullscreenElement);
        attempt.stalled={article,viewer,shell:video.closest(xPlayerArea) || article || viewer,page:location.href,declared};
        attempt.stalled.bare=!stamp.poster && bareSearchPlayer(video,stamp.xPost,stamp.ordinal);
        if(attempt.stalled.bare && stamp.ordinal){
          attempt.stalled.bareLink=video.closest('a[href]');attempt.stalled.bareHref=attempt.stalled.bareLink.href;
        }
        if(attempt.stalled.bare)attempt.stalled.bareSource=video.getAttribute('src');
      }
      if(isXFilePage)attempt.page=location.href;
      if(isXFilePage){
        const prior=downloadAttempts.get(video);
        if(prior)xResultPlayers.delete(prior.id);
        xResultPlayers.set(attempt.id,new WeakRef(video));
        if(xResultPlayers.size>128)xResultPlayers.delete(xResultPlayers.keys().next().value);
      }
      downloadAttempts.set(video,attempt);
      if(isXFullscreenPage && activeVideo===video && button?.dataset.retry)show(video);
      if(clickedPost!==xPostForVideo(video)){
        if(video===activeVideo)showMessage('帖子已切换，请在想保存的画面上再点一次。');
        return;
      }
      const xPost = clickedPost;
      const binding=xPost?{xPost,...(location.pathname==='/search' && {searchList:true,quoteParent:globalThis.videoPocketQuoteParent?.(video.closest('article'),video)}),...(waitedX && {waitedX:true}),...(waitedGuard?.paused && {waitedPaused:true}),...(confirmStalled ?
        {poster:stamp.poster.split(/[?#]/,1)[0],ordinal:stamp.ordinal} : {poster:playerPoster(video).split(/[?#]/,1)[0],...xHint(video,xPost)})}:{};
      const clear=!waitedGuard && xPost && rememberXPlayer(video,attempt,binding);
      const widgetSave=!confirmStalled && source?.startsWith('blob:'+location.origin+'/') &&
        globalThis.videoPocketWidgetPlayer?.(video,attempt.id,()=>downloadAttempts.get(video)===attempt &&
          sameVideo(video,stamp) && !protectedVideo(video) && !movingTimeline(video));
      let response;
      try{
        if(confirmStalled){
          if(!confirmStalled() && !confirmScrolled?.())return {error:'视频已切换，请重新点选。'};
          if(attempt.stalled.bare)video.dispatchEvent(new CustomEvent('vp-search-prepare',{bubbles:true,detail:xPost+'.'+attempt.id}));
          response=await chrome.runtime.sendMessage({type:'PAGE_X_STALLED_POST',attemptId:attempt.id,...binding,
            ...(attempt.stalled.bare && {bareSearch:true}),
            ...(!stamp.poster && attempt.stalled.viewer && {viewerPage:attempt.page}),...(declared && {declaredSrc:declared.url})});
        }else{
          let url=explicitUrl(video);
          if(!url){
            if(!waitedX && await blobFormat(video,source))url=source;
            if(!sameVideo(video,stamp)){
              if(!scrolledXPlayer({attemptId:attempt.id,playerSrc:source,...binding}))return;
              url='';
            }
          }
          if(!url && video===activeVideo)showMessage('正在查找这条视频…');
          if(isXFilePage && url && url===stamp.url && binding.searchList && !binding.quoteParent)attempt.searchFile=searchFileReceipt(video,stamp);
          if(!url && binding.searchList && binding.solePlayer && !binding.quoteParent)attempt.playingSolo=playingSoloReceipt(video,stamp);
          response=await chrome.runtime.sendMessage(url?{type:'PAGE_SAVE',url,attemptId:attempt.id,...binding,...(attempt.searchFile && {searchFile:true})}:
            {type:'PAGE_SAVE_CURRENT',playerSrc:source,attemptId:attempt.id,...binding,...(attempt.playingSolo && {playingSolo:true}),...(widgetSave?.widgetSource && {widgetSource:widgetSave.widgetSource})});
          if(!url && response?.widgetLookup && widgetSave)response=await widgetSave() || response;
        }
      }finally{attempt.searchFile?.close();delete attempt.searchFile;delete attempt.playingSolo;delete attempt.confirmStalled;delete attempt.confirmScrolled;delete attempt.readPlayback;delete attempt.waitedGuard;if(clear)clear();}
      if(attempt.stalled && response?.stalledAsset)attempt.stalled.asset=response.stalledAsset;
      if(isXFilePage && Number.isInteger(response?.id)){attempt.downloadId=response.id;syncFileProgress();}
      if(isXFilePage && response?.jobId)attempt.jobId=response.jobId;
      if (attempt.failed) return {error:'文件下载中断，请重试。'};
      if (response?.playerChanged && video === activeVideo && video.isConnected && !hudHidden && !protectedVideo(video)) {
        show(video);
        showMessage(response.message);
        return response;
      }
      if (response?.jobId) trackJob(response.jobId, video, source, stream,
        /^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(location.origin)?stamp:undefined,attempt.stalled);
      if (response?.offerPlayerRecording) {
        if(fallbackStamp && protectedVideo(video))return {ok:false,error:'这个播放器已启用内容保护。'};
        if(fallbackStamp && (downloadAttempts.get(video)!==attempt || !sameVideo(video,fallbackStamp)))
          return {ok:false,playerChanged:true,error:'播放器已切换，请在想保存的视频上再点一次。'};
        if(downloadAttempts.get(video)===attempt && offerRecording(video,fallbackStamp || stamp))
          return {ok:false,message:fallbackStamp?xRecordingHint(video):'可以点画面上的录制按钮，从现在开始保存。'};
      }
      if (video === activeVideo && matchesSave(video,stamp,attempt.stalled)) {
        showMessage(attempt.fileResult || response?.message || response?.error || (response?.ok ? '已提交' : '请打开工具栏中的扩展查看'));
      }
      if(attempt.fileFailed && attempt.page===location.href)return {ok:false,error:attempt.fileResult};
      return response;
  }

  function createControl() {
    overlay = document.createElement('div');
    (globalThis.__videoPocketControls??=new WeakSet()).add(overlay);
    // Isolate button styles from the page and keep the larger player area clickable.
    overlay.style.cssText =
      'all:initial!important;position:fixed!important;z-index:2147483647!important;pointer-events:none!important;' +
      'width:max-content!important;max-width:calc(100vw - 16px)!important;direction:ltr!important;';
    const root = overlay.attachShadow({mode: 'closed'});
    const style = document.createElement('style');
    style.textContent =
      ':host{color-scheme:light}.actions{display:flex;flex-direction:column;align-items:flex-end;gap:4px}button[hidden]{display:none} button{display:flex;align-items:center;gap:6px;pointer-events:auto;' +
      'background:#143e37;color:white;border:1px solid #ffffff55;border-radius:9px;padding:7px 11px;' +
      'font:600 13px/18px system-ui,"Microsoft YaHei",sans-serif;cursor:pointer;box-shadow:0 2px 8px #0003}' +
      'button:hover,button:focus-visible{background:#205e51;outline:2px solid white;outline-offset:1px}' +
      'button[aria-disabled="true"]{opacity:.65} .mark{font:700 16px/16px system-ui}' +
      'output,.file-progress{position:absolute;right:0;top:calc(100% + 5px);width:max-content;max-width:min(240px,80vw);' +
      'font:13px/1.5 system-ui,"Microsoft YaHei",sans-serif;color:white;background:#183631f5;' +
      'border-radius:6px;padding:5px 9px;overflow-wrap:anywhere}output:empty,.file-progress:empty,.file-progress:not(:empty)+output{display:none}';
    button = document.createElement('button');
    button.type = 'button';
    const icon = document.createElement('span');
    icon.className = 'mark';
    icon.setAttribute('aria-hidden', 'true');
    icon.textContent = '↓';
    const label = document.createElement('span');
    button.append(icon, label);
    rewindButton = document.createElement('button');
    rewindButton.type = 'button';
    rewindButton.hidden = true;
    const actions = document.createElement('div');
    actions.className = 'actions';
    actions.append(button,rewindButton);
    notice = document.createElement('output');
    notice.setAttribute('aria-live', 'polite');
    fileProgressText=document.createElement('span');
    fileProgressText.className='file-progress';
    root.append(style, actions, fileProgressText, notice);
    for (const control of [button,rewindButton]) {
      control.addEventListener('click',clicked);
      control.addEventListener('blur',event => {
        if (!feedbackTimer && !pendingClicks.has(activeVideo) && !actions.contains(event.relatedTarget)) dismiss();
      });
    }
    for (const eventName of ['click','pointerdown','pointerup','dblclick']) {
      root.addEventListener(eventName, e => e.stopPropagation());
    }
  }

  function restorableSearchPlayer(hit){
    if(pointerX!=null || activeVideo || hudHidden || document.hidden || !document.hasFocus() || location.pathname!=='/search' ||
      !hit?.isConnected || !hit.matches('article :hover') || hit.querySelector(':hover') || hit.closest('[inert],[hidden],[aria-hidden="true"]'))return;
    if(hit instanceof HTMLVideoElement)return xOnScreen(hit,true)?hit:null;
    const area=hit.closest(xPlayerArea),v=area?.querySelector('video');
    if(!v)return;
    // Without a pointer coordinate, accept a control only if its entire
    // visible hit box lies on this player. Wider wrappers remain ambiguous.
    const r=hit.getBoundingClientRect(),vr=v.getBoundingClientRect(),l=Math.max(0,r.left),t=Math.max(0,r.top),
      b=Math.min(innerHeight,r.bottom),end=Math.min(innerWidth,r.right);
    if(l>=end || t>=b || l<vr.left || end>vr.right || t<vr.top || b>vr.bottom)return;
    const x=(l+end)/2,y=(t+b)/2,front=document.elementFromPoint(x,y);
    return front && hit.contains(front) && xVideoUnderControl(hit,area,x,y,true);
  }
  if(isXFullscreenPage)globalThis.videoPocketResumeHoveredPlayer=hit=>{
    const v=restorableSearchPlayer(hit);if(v)show(v,hit);
  };
  function show(video,restoredHit) {
    if (hudHidden || !video?.isConnected || douyinTestVideo(video) || protectedVideo(video)) { dismiss(); return; }
    if (!hudKnown) {
      if (!hudQuery) {
        hudQuery = chrome.runtime.sendMessage({type: 'VP_QUERY_HUD'}).then(result => {
          // A newer broadcast wins if it arrived while this read was in flight.
          if (!hudKnown) hudHidden = !!result?.hidden;
        }).catch(() => {}).finally(() => {
          hudKnown = true;
          if (hudHidden) return;
          if (document.activeElement === video || (restoredHit && restorableSearchPlayer(restoredHit)===video)) show(video);
          else schedulePointer(true);
        });
      }
      return;
    }
    watch(video);
    const rect = video.getBoundingClientRect();
    const left = Math.max(0, rect.left), right = Math.min(innerWidth, rect.right);
    const top = Math.max(0, rect.top), bottom = Math.min(innerHeight, rect.bottom);
    if (right - left < 100 || bottom - top < 64) { dismiss(); return; }
    const mount = document.fullscreenElement || document.documentElement;
    if (mount instanceof HTMLVideoElement || !mount) { dismiss(); return; }
    if (!overlay) createControl();
    if (overlay.parentNode !== mount) mount.append(overlay);
    const entered=activeVideo!==video, retry=xRetryFor(video);
    if (entered || (button.dataset.retry && !retry)) {
      clearTimeout(feedbackTimer);
      feedbackTimer = null;
      notice.textContent = '';
    }
    activeVideo = video;
    if (pendingClicks.has(video)) button.setAttribute('aria-disabled','true');
    else button.removeAttribute('aria-disabled');
    let label = jobLabel(video) || (explicitUrl(video) || isXFilePage ? '下载视频' : '保存视频');
    const offer = recordingOffers.get(video);
    const offered=sameVideo(video,offer);
    const canRewind=offered && !offer.noRewind && canRecordFromStart(video);
    rewindButton.hidden = !!playerCapture || !offered || (!canRewind && !offer.xFileFallback);
    rewindButton.dataset.mode=canRewind?'start':'current';
    rewindButton.textContent = canRewind ? (offer?.videoOnly?'从头只录画面':'从头录制') :
      (offer?.videoOnly?'从当前进度只录画面':'从当前进度录制');
    if (offered) label = offer.xFileFallback?'重试下载原片':offer.videoOnly?'只录画面':'录制这条视频';
    if (needsTabRecording(video)) label = '去工具栏录制';
    if (playerCapture?.video === video) label = playerCapture.stopRequested ? '正在保存…' : '停止并保存';
    if(retry && label==='下载视频'){
      label='重试下载';button.dataset.retry=retry.id;
      if(entered)showMessage(retry.fileResult);
    }else delete button.dataset.retry;
    button.lastElementChild.textContent = label;
    if(label==='重试下载')button.title=retry.fileResult;
    else if(label==='下载视频' && isXFullscreenPage)button.title='原生全屏时，按住 Shift 点画面中间也能直接下载';
    else button.removeAttribute('title');
    overlay.style.setProperty('display', 'block', 'important');
    overlay.style.setProperty('max-width', Math.max(0,right-left-8) + 'px','important');
    overlay.style.setProperty('left', Math.max(left + 4, right - overlay.offsetWidth - 10) + 'px', 'important');
    overlay.style.setProperty('top', top + 10 + 'px', 'important');
    syncFileProgress();
  }

  const xPlayerArea='[data-testid="videoPlayer"],[data-testid="videoComponent"]';
  function xViewerFront(v,x,y){
    const dialog=v.closest('[role="dialog"]'),front=document.elementsFromPoint(x,y).find(el=>el!==overlay);
    if(!front || front.closest('[role="dialog"]')!==dialog)return false;
    const fullscreen=document.fullscreenElement;
    if(front===v || (!dialog && !fullscreen?.contains(v)))return true;
    // Do not follow a hit through an unrelated overlay into the modal below.
    const area=v.closest(xPlayerArea);
    return !!area && front.closest(xPlayerArea)===area && xVideoUnderControl(front,area,x,y,true)===v;
  }
  function xVideoUnderControl(hit,area,x,y,forChoice=false){
    if(!area || hit.closest('[hidden],[inert],[aria-hidden="true"]'))return null;
    const players=area.querySelectorAll('video');
    if(players.length!==1)return null;
    const v=players[0],play=hit.closest('[data-testid="playButton"],[data-testid="pauseButton"]');
    const article=area.closest('article'),link=hit.closest('a[href]');
    if(!article){
      // X may mount its numbered attachment viewer outside the feed article.
      const scope=v.closest('[role="dialog"]') || (typeof document!=='undefined' && document.fullscreenElement);
      if(!scope || !scope.contains(area) || !xViewerSelection(v) || (link && v.closest('a[href]')!==link))return null;
    }else if(link)return null;
    if((!hit.contains(v) && (!play || !area.contains(play))) || v.closest('article')!==area.closest('article') ||
       hit.closest('dialog,[role="dialog"]')!==v.closest('dialog,[role="dialog"]') ||
       v.closest('[hidden],[inert],[aria-hidden="true"]') || (!forChoice && (!v.currentSrc || v.readyState<2 || !v.videoWidth)) ||
       getComputedStyle(v).pointerEvents!=='none' || !v.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return null;
    const r=v.getBoundingClientRect();
    return x>=r.left && x<r.right && y>=r.top && y<r.bottom?v:null;
  }
  function atPoint(root, x, y, ignoreHud = false) {
    let front,area;
    for (const hit of root.elementsFromPoint?.(x, y) || []) {
      if (hit === overlay) {
        if (ignoreHud) continue;
        const rect = activeVideo?.getBoundingClientRect();
        if (rect && x >= rect.left && x < rect.right && y >= rect.top && y < rect.bottom) return activeVideo;
        continue;
      }
      if (!front) {front=hit;if(isXFullscreenPage)area=hit.closest(xPlayerArea);}
      if (hit instanceof HTMLVideoElement) {
        if (!area || area.contains(hit)) return hit;
        break;
      }
      if (hit.shadowRoot) {
        // Some engines include outer hosts in ShadowRoot.elementsFromPoint.
        if (hit.getRootNode() !== root) continue;
        const nested = atPoint(hit.shadowRoot, x, y, ignoreHud);
        if (nested) return nested;
      }
    }
    // Some players route pointer input to their controls; the video itself
    // is absent from elementsFromPoint even though it is visible and decoded.
    return area?xVideoUnderControl(front,area,x,y):null;
  }

  function hudVideoAt(x,y,ignoreHud=false){
    const painted=atPoint(document,x,y,ignoreHud);
    if(!isXFullscreenPage)return painted;
    if(painted)return xViewerFront(painted,x,y)?painted:null;
    const hit=document.elementsFromPoint(x,y).find(el=>el!==overlay);
    const v=hit && xVideoUnderControl(hit,hit.closest(xPlayerArea),x,y,true);
    if(!v || (v.currentSrc && v.readyState>=2 && v.videoWidth))return null;
    const stamp=sourceStamp(v);stamp.xPost=xPostForVideo(v);stamp.ordinal=xHint(v,stamp.xPost).ordinal;
    return xLoadingTarget(v,stamp)?v:null;
  }

  let reposition = false;
  let pointerMoved = false;
  function schedulePointer(forcePosition = false) {
    if (hudHidden) return;
    reposition ||= forcePosition === true;
    if (scheduled) return;
    scheduled = true;
    requestAnimationFrame(() => {
      scheduled = false;
      if (hudHidden) return;
      const force = reposition;
      reposition = false;
      const moved = pointerMoved;
      pointerMoved = false;
      const video = pointerX == null ? null : hudVideoAt(pointerX,pointerY);
      const keyboardFocus = document.activeElement === overlay && (button?.matches(':focus-visible') || rewindButton?.matches(':focus-visible'));
      if ((moved || (force && !keyboardFocus)) && video && video !== activeVideo) { show(video); return; }
      if(progressView || (video && video===activeVideo && downloadAttempts.has(video)))syncFileProgress();
      if (document.activeElement === overlay || (feedbackTimer && activeVideo)) {
        if (force || !activeVideo?.isConnected) show(activeVideo);
        return;
      }
      if (pointerX == null) { dismiss(); return; }
      if (video) {
        if (video !== activeVideo || force || !video.isConnected) show(video);
      }
      else dismiss();
    });
  }
  document.addEventListener('pointermove', event => {
    pointerMoved = true;
    pointerX = event.clientX; pointerY = event.clientY;
    schedulePointer();
  }, {capture: true, passive: true});
  document.addEventListener('pointerout', event => {
    if (!event.relatedTarget) { pointerX = null; schedulePointer(); }
  }, true);
  document.addEventListener('focusin', event => {
    const video = event.composedPath().find(node => node instanceof HTMLVideoElement);
    if (video) show(video);
    else if (event.target !== overlay && !feedbackTimer) dismiss();
  }, true);
  function saveXFullscreenGesture(event){
    const video=document.fullscreenElement;
    if(!event.isTrusted || event.defaultPrevented || !event.shiftKey || event.altKey || event.ctrlKey || event.metaKey ||
       !(video instanceof HTMLVideoElement) || !video.isConnected || !video.videoWidth || !video.currentSrc ||
       video.srcObject || hudHidden || protectedVideo(video) || pendingClicks.has(video) || jobLabel(video))return;
    if(event.type==='click'){
      if(event.button!==0 || event.detail!==1 || event.target!==video)return;
      const r=video.getBoundingClientRect(),x=event.clientX-r.left,y=event.clientY-r.top;
      if(x<r.width*.25 || x>r.width*.75 || y<r.height*.25 || y>r.height*.75)return;
    }else if(event.type!=='keydown' || !/^d$/i.test(event.key) || event.repeat || event.isComposing ||
             event.target?.isContentEditable || event.target?.closest?.('input,textarea,select'))return;
    event.preventDefault();event.stopImmediatePropagation();
    const stamp=sourceStamp(video);stamp.xPost=xPostForVideo(video);stamp.ordinal=xHint(video,stamp.xPost).ordinal;
    pendingClicks.add(video);
    (async()=>{
      if(!hudKnown){
        const state=await chrome.runtime.sendMessage({type:'VP_QUERY_HUD'});
        if(!state || (!hudKnown && state.hidden))return;
      }
      if(hudHidden || video!==document.fullscreenElement || !sameVideo(video,stamp) || protectedVideo(video))return;
      await saveBoundVideo(video,stamp.url,stamp.stream,stamp,stamp.xPost);
    })().catch(()=>{}).finally(()=>pendingClicks.delete(video));
  }
  if(isXFullscreenPage){
    document.addEventListener('click',saveXFullscreenGesture,true);
    document.addEventListener('keydown',saveXFullscreenGesture,true);
  }
  if(isXFilePage)document.addEventListener('visibilitychange',syncFileProgress);
  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && activeVideo) { dismiss(); return; }
    if (event.key === 'Tab' && !event.shiftKey && event.target === activeVideo && overlay?.isConnected) {
      event.preventDefault(); button.focus();
    }
  }, true);
  const repositionControl = () => schedulePointer(true);
  addEventListener('scroll', repositionControl, {capture: true, passive: true});
  addEventListener('resize', repositionControl, {passive: true});
  document.addEventListener('fullscreenchange', repositionControl);
  document.addEventListener('loadedmetadata', event => {
    if (event.target === activeVideo) repositionControl();
  }, true);
})();
