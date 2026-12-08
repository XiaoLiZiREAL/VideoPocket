import {isFileKind} from './media-link.mjs';
import {savePeerPair} from './peer-pair.mjs';
import {canQueueXAssets,widgetPoster,xPlaybackFile,xProgressiveFile,xPlayedCoverFile,xDeclaredSource,xFeedLookupTimeouts} from './x-player.mjs';
import {readXCardVideo} from './x-widget-source.mjs';
import {offscreenTemporary} from './temporary-files.mjs';
import {readPollFile,readPromoVariants} from './x-poll-file.mjs';
import {saveDouyinPost} from './douyin.mjs';
import {listenForPages} from './page-lookup.mjs';
const takeResponse=listenForPages();
import {waitForPublicPlayer} from './x-public-player.mjs';
import {saveHls,saveXHigherPair, matchHlsEvidence, matchHlsGroup, matchXPlaybackStart, checkHlsCompatibility} from './hls.mjs';
import {saveDash, saveDeclaredPair, canReadDeclaredPair, matchDashEvidence} from './dash.mjs';
import {TabRecording,createRecordingSink} from './tab-recording.mjs';
import {readTikTokFile,saveTikTokShare} from './tiktok.mjs';
import {resolveCommons} from './commons.mjs';
import {resolveStreamableFile} from './streamable.mjs';
import {verifyBlueskyBlob,saveBlueskyWithFallback} from './bsky.mjs';
import {readCompleteMp4,readVideoFile} from './mp4-file.mjs';
import {transmuxTs} from './ts-mp4.mjs';
import {PlayerRecordingSink} from './player-recording-sink.mjs';
import {LiveStorageError} from './live-hls.mjs';

let recordingJob = null;
let assembly = null;
const waiting = [];
const files = new Map();
const streamableTransfers = new Set();

function status() {
  return {
    transferring: streamableTransfers.size > 0 || files.size > 0,
    recording: recordingJob ? {...recordingJob.capture.status(), captureId: recordingJob.captureId,
      target: recordingJob.target} : null,
    assembly: assembly ? {...assembly.progress,...(assembly.control.signal.aborted && {canceling:true})} : null,
    waiting:waiting.map(({job})=>({...job.progress}))
  };
}

function tellWorker(message) {
  return chrome.runtime.sendMessage({to: 'worker', ...message});
}

function notice(tabId, message, failed = false, jobId, owner, linkScope,xReceipt) {
  void tellWorker({type: 'ENGINE_NOTICE', tabId, message, failed, jobId, owner, linkScope,...(xReceipt && {xReceipt})}).catch(() => {});
}

async function release(url) {
  const file = files.get(url);
  if (!file) return;
  files.delete(url);
  URL.revokeObjectURL(url);
  await file.clean?.();
}

async function handOff({blob, clean}, tabId, title, ext, jobId, warning, linkScope, xReceipt) {
  if (!blob?.size) {
    await clean?.();
    throw new Error('视频文件为空，请重新播放后重试。');
  }
  let url;
  try { url = URL.createObjectURL(blob); }
  catch (error) { await clean?.(); throw error; }
  files.set(url, {clean});
  try {
    const reply = await tellWorker({type: 'ENGINE_FILE', tabId, title, url, ext, jobId, warning, linkScope,...(xReceipt && {xReceipt})});
    if (!reply?.ok) throw new Error(reply?.error || '浏览器未接受保存请求，请检查下载设置。');
    return reply.id;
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
      message = result.note || '已结束录制。';
    } else {
      if (result.note) notice(job.tabId, result.note);
      await handOff(result, job.tabId, job.title, 'webm',
        job.capture instanceof PlayerRecordingSink ? job.captureId : undefined,
        job.capture instanceof PlayerRecordingSink ? result.note : undefined);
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

async function startRecording({tabId, title, streamId, width, height, captureId, target, protected: protectedMedia}) {
  if (protectedMedia) throw new Error('浏览器已标记此内容为受保护视频。');
  if (recordingJob) throw new Error('已有录制正在进行，请先结束当前录制。');
  if (!Number.isInteger(tabId) || !streamId) throw new Error('请在视频所在的标签页重新开始录制。');
  const capture = new TabRecording({tabId, title});
  const job = {tabId, title, capture, captureId, target};
  recordingJob = job;
  job.finished = capture.done.then(result => finishRecording(job, result));
  await capture.start(streamId, {width, height});
}

function isPlayerOwner(job, message) {
  return job?.capture instanceof PlayerRecordingSink && job.tabId === message.tabId &&
    job.captureId === message.captureId && job.capture.documentId === message.documentId;
}

async function startPlayer(message) {
  const {tabId, title, documentId, frameId, captureId} = message;
  if (!captureId || !documentId || !Number.isInteger(tabId) || !Number.isInteger(frameId)) {
    throw new Error('播放器已变化，请重新选择。');
  }
  if (isPlayerOwner(recordingJob, message)) { await recordingJob.capture.ready; return; }
  if (recordingJob) throw new Error('已有录制正在进行，请先结束当前录制。');
  const confirmAlive = async () => {
    const reply = await tellWorker({type:'ENGINE_PLAYER_ALIVE', tabId, documentId, frameId, captureId});
    return reply?.ok && reply.alive === true;
  };
  const capture = new PlayerRecordingSink({tabId,title,documentId,frameId,confirmAlive});
  const job = {tabId,title,captureId,capture,target:{documentId,frameId}};
  recordingJob = job;
  job.finished = capture.done.then(result => finishRecording(job, result));
  await capture.start();
}

async function endPlayer(message) {
  const job = recordingJob;
  if (!isPlayerOwner(job, message)) return false;
  job.capture.end(message);
  const {error} = await job.finished;
  if (error) throw new Error(error);
  return true;
}

async function stopRecording({tabId, captureId, documentId}, discard) {
  const job = recordingJob;
  if (!job) return;
  if (captureId && captureId !== job.captureId) return;
  if (documentId && documentId !== job.target?.documentId) return;
  if (Number.isInteger(tabId) && tabId !== job.tabId) throw new Error('当前录制来自另一个标签页。');
  job.capture.stop(discard);
  const {error} = await job.finished;
  if (error) throw new Error(error);
}

// Extension messages serialize as JSON. Limit each browser-native range to
// 2 MiB so a large video never travels through the extension as one message.
async function readFromTab(token, {url, range}, limit, signal) {
  const length = (range?.end ?? -1) - (range?.start ?? 0) + 1;
  if (!Number.isSafeInteger(length) || length <= 0 || length > limit || length > 128 * 1024 * 1024) {
    throw new Error('视频分段范围不完整，请刷新视频后重试。');
  }
  const result = new Uint8Array(length);
  for (let offset = 0; offset < length;) {
    signal.throwIfAborted();
    const count = Math.min(length - offset, 2 * 1024 * 1024);
    const start = range.start + offset;
    const reply = await tellWorker({type: 'ENGINE_RANGE', token, url, range: {start, end: start + count - 1}});
    if (!reply?.ok) throw new Error(reply?.error || '视频页面已关闭，请重新打开后重试。');
    if (typeof reply.base64 !== 'string' || reply.base64.length !== Math.ceil(count / 3) * 4) {
      throw new Error('网站返回的视频分段不完整，请重新播放后重试。');
    }
    const binary = atob(reply.base64);
    if (binary.length !== count) throw new Error('视频分段长度发生变化，请重试。');
    for (let i = 0; i < count; i++) result[offset + i] = binary.charCodeAt(i);
    offset += count;
  }
  signal.throwIfAborted();
  return result;
}

async function assemble(job, source) {
  const {signal} = job.control;
  const {title} = job.progress;
  const tabId=job.resultTabId ?? job.progress.tabId;
  let message, failed = false, offerRecording = false;
  try {
    const save = job.xBackup?saveXStream:job.redditTrack?saveRedditSelection:isFileKind(job.progress.kind)?saveFileLink:{dash: saveDash, hls: saveHls, bili: saveDeclaredPair}[job.progress.kind];
    const file = await save(source, {
      signal,
      transmuxTs,
      anonymous:!!job.progress.linkScope,
      vodOnly:!!job.xAsset || job.vodOnly===true,replayDuration:job.replayDuration,
      xBackup:job.xBackup,
      onXFile(active){Object.assign(job.progress,{xFile:active,done:0,total:0});},
      redditTrack:job.redditTrack,
      cctvPlayer: job.cctvPlayer,
      cctvPlaylist: job.cctvPlaylist,
      liveEdges: job.liveEdges,
      finishSignal: job.finish.signal,
      onLive() {
        job.progress.live = true;
        job.progress.phase = job.finish.signal.aborted ? 'finishing' : 'live';
        notice(tabId, '', false, job.progress.id);
      },
      readPage: job.pageToken ? (resource, limit) => readFromTab(job.pageToken, resource, limit, signal) : undefined,
      onProgress({done,total,seconds,bytes,retrying}) {
        Object.assign(job.progress,{done,total,seconds,bytes});
        if(retrying)job.progress.retrying=true;
        else if(job.progress.retrying)delete job.progress.retrying;
      }
    });
    if (signal.aborted) {
      await file.cleanup?.();
      throw new DOMException('已取消', 'AbortError');
    }
    job.progress.phase = 'saving';
    await handOff({blob: file.blob, clean: file.cleanup}, tabId, title, file.ext, job.progress.id, file.warning, job.progress.linkScope,job.xReceipt);
  } catch (error) {
    failed = !signal.aborted;
    message = failed ? error.message || '视频保存失败。' : '已取消视频下载。';
    if (job.progress.linkScope && failed) {
      message = message.replace(/可尝试录制当前标签页|请打开视频口袋录制当前播放的画面|可使用标签页录制/g,'可打开原视频网页后尝试录制')
        .replace('需要录制标签页','需要在原视频网页录制');
    }
    offerRecording = failed && !job.finish.signal.aborted && job.progress.phase !== 'saving' &&
      !(error instanceof LiveStorageError) && error.name !== 'NotAllowedError' && !/受保护|加密|播放保护/.test(message);
  } finally {
    if (assembly === job) {
      assembly = null;
      const next=waiting.shift();
      if(next){
        runAssembly(next.job,next.source);
        if(next.job.progress.tabId!==job.progress.tabId)notice(next.job.progress.tabId,'',false,next.job.progress.id);
      }
    }
    if (job.pageToken) void tellWorker({type: 'ENGINE_RANGE_END', token: job.pageToken}).catch(() => {});
    if(job.helperToken)void tellWorker({type:'ENGINE_BILI_TAB_DONE',tabId:job.progress.tabId,token:job.helperToken}).catch(()=>{});
    if (job.progress.tabId!==tabId) notice(job.progress.tabId,'');
    notice(tabId, message || '', failed, job.progress.id, offerRecording ? job.owner : undefined, job.progress.linkScope,message && job.xReceipt);
  }
}

async function saveXStream(url,options){
  const {poster,file,postId}=options.xBackup;
  const observed=xPlaybackFile(file,poster),tried=new Set();
  let lookup;
  async function published(){
      const signal=options.signal;
      try{
        const source=await waitForPublicPlayer(postId,signal);
        const card=await readXCardVideo(postId,source,poster,signal);
        return xPlaybackFile(card?.url,poster);
      }catch{options.signal.throwIfAborted();}
  }
  async function alternate(variant){
    options.signal.throwIfAborted();
    const fits=f=>f && !tried.has(f.url) && (!variant || (f.width>=variant.width && f.height>=variant.height));
    let mp4=observed;
    if(!fits(mp4) && postId){
      lookup ??= published();
      const other=await lookup;
      if(fits(other))mp4=other;
    }
    if(!fits(mp4))return;
    options.signal.throwIfAborted();
    tried.add(mp4.url);
    options.onXFile(true);
    let result;
    try{result=await saveFileLink({url:mp4.url,kind:'mp4',exactFile:true,peer:{audio:variant?.allowSilent?undefined:true}},options);}
    catch(error){options.onXFile(false);throw error;}
    return {...result,warning:'视频分段未能下载，已保存同一段的 '+mp4.width+'×'+mp4.height+' MP4。'};
  }
  let alternateError;
  try{return await saveHls(url,{...options,trySameQualityFile:async variant=>{
    try{return await alternate(variant);}
    catch(error){options.signal.throwIfAborted();alternateError=error;}
  }});}
  catch(error){
    options.signal.throwIfAborted();
    if(!error.vodPartUnavailable)throw error;
    const result=await alternate();
    if(result)return result;
    throw alternateError || error;
  }
}

async function saveRedditSelection(url,options){
  try{return await saveDash(url,options);}
  catch(error){
    options.signal.throwIfAborted();
    if(!['RedditManifestUnavailable','RedditTrackUnlisted'].includes(error.name))throw error;
    const file=await saveFileLink({url:options.redditTrack,kind:'mp4',exactFile:true},options);
    return {...file,warning:'无法从 Reddit 清单确认音轨，已保存所选的原文件，可能没有声音。'};
  }
}
async function saveFileLink({url,original,kind,exactFile,pending,tikTokPage,douyinPage,commonsPage,peer,xQuality,strictXFile},options) {
  if(peer?.companion){
    try{return await savePeerPair(url,peer,options);}
    catch(e){
      options.signal?.throwIfAborted();
      if(!peer.fallback || e.name==='NotAllowedError')throw e;
      const f=peer.fallback,result=await saveFileLink({url:f.url,kind,exactFile:true,peer:{size:f.size,audio:true}},options);
      return {...result,warning:'分轨版本未能完整合并，已保存发布方的 '+f.width+'×'+f.height+' 有声 MP4。'};
    }
  }
  const {signal,onProgress}=options;
  if(original?.playlist){
    return saveBlueskyWithFallback(
      ()=>saveFileLink({url,kind,original:{cid:original.cid,size:original.size}},options),
      ()=>saveHls(original.playlist,{...options,anonymous:true}),signal);
  }
  let warning=strictXFile?'原帖信息暂时不可用，已保存画面里提供的完整 MP4。':undefined;
  if(xQuality){
    try{return await saveXHigherPair(xQuality,options);}
    catch(error){
      signal.throwIfAborted();
      if(!(error instanceof TypeError || error.name==='IncompatibleMediaError' || /HTTP (?:404|410|5\d\d)\b/.test(error.message)))throw error;
      const file=xProgressiveFile(url);
      warning='更高清的分段片源未能读取，已保存同一段的'+(file?' '+file.width+'×'+file.height+' ':'')+'完整 MP4。';
    }
  }
  // Web Crypto reads the complete file into memory for the final digest.
  if (original && (!Number.isSafeInteger(original.size) || original.size < 32 || original.size > 100_000_000)) {
    throw Error('原片大小超出校验范围，请在帖子中播放后保存。');
  }
  const commons=commonsPage?await resolveCommons(commonsPage,signal):null;
  const request={redirect:original || commons || exactFile?'error':'follow',referrerPolicy:'no-referrer',signal};
  const file=douyinPage ? await saveDouyinPost(douyinPage,createRecordingSink,signal,onProgress) : tikTokPage ? await saveTikTokShare(tikTokPage,createRecordingSink,signal,onProgress) : await readVideoFile(commons?.url || url,createRecordingSink,request,commons?.size ?? original?.size ?? peer?.size,onProgress,kind,pending,commons,peer?.audio,strictXFile);
  if (original) {
    try { await verifyBlueskyBlob(file.blob,original.cid,signal); }
    catch (error) { await file.clean?.(); throw error; }
  }
  return {blob:file.blob.slice(0,file.blob.size,kind==='ogv'?'video/ogg':kind==='mov'?'video/quicktime':'video/'+kind),cleanup:file.clean,ext:kind,warning};
}

function runAssembly(job,source) {
  assembly=job;
  job.progress.phase='fetching';
  void assemble(job,source);
}

function startAssembly({tabId, resultTabId, helperToken, title, url, kind, pair, original, exactFile, tikTokPage, douyinPage, commonsPage, peer, xQuality, redditTrack, responseToken, linkScope = false, pageToken, documentId, frameId, cctvPlayer, cctvPlaylist, liveEdges, owner, xAsset, xScope,xBackup,xReceipt,replayDuration,xDeclaredPoster,vodOnly}) {
  const strictXFile=xDeclaredPoster!=null;
  if(strictXFile && !(kind==='mp4' && exactFile===true && xReceipt===true && owner?.documentId && owner.documentId===documentId &&
      /^[a-f0-9]{32}$/.test(owner.attemptId || '') && (linkScope==='normal' || linkScope==='private') && linkScope===xScope &&
      widgetPoster(xDeclaredPoster)?.asset===xAsset && xDeclaredSource(url,xDeclaredPoster) && xPlayedCoverFile(url,xDeclaredPoster) &&
      ![responseToken,pageToken,helperToken,pair,original,tikTokPage,douyinPage,commonsPage,peer,xQuality,redditTrack,xBackup,resultTabId].some(v=>v!=null))){
    throw Error('未能确认所选画面的 MP4 地址。');
  }
  const queued=!!assembly;
  if(queued){
    if(!canQueueXAssets(assembly.xAsset,assembly.progress.xScope,xAsset,xScope))
      throw new Error('正在保存另一个视频，请等待完成或先取消。');
    const existing=[assembly,...waiting.map(w=>w.job)].find(job=>!job.control.signal.aborted &&
      job.xAsset===xAsset && job.progress.tabId===tabId && job.progress.documentId===documentId);
    if(existing)return {acceptedId:existing.progress.id,queued:existing!==assembly};
    if(waiting.length>=32)throw Error('已有 32 条视频在排队，请等一条完成后再试。');
  }
  if (!isFileKind(kind) && !['dash','hls','bili'].includes(kind)) throw new Error('无法识别视频格式。');
  if (!Number.isInteger(tabId) || (kind === 'bili' ? !pair : !/^https?:\/\//i.test(url))) {
    throw new Error('视频地址无效，请重新播放后重试。');
  }
  const job = {control: new AbortController(), finish: new AbortController(), resultTabId, helperToken, pageToken, cctvPlayer, cctvPlaylist, liveEdges, owner, redditTrack, xAsset, vodOnly, progress: {
    id: crypto.randomUUID(), tabId, title, kind, linkScope, ...(xAsset && {xScope}), startedAt:Date.now(), documentId, frameId, needsPage: !!pageToken && !helperToken, done: 0, total: 0, phase: 'fetching'
  }};
  if(kind==='hls' && /^broadcast\/[a-zA-Z0-9]{13}$/.test(xAsset) && Number.isFinite(replayDuration) && replayDuration>0)job.replayDuration=replayDuration;
  if(kind==='hls' && xAsset && widgetPoster(xBackup?.poster)?.asset===xAsset)job.xBackup=xBackup;
  if(xReceipt===true && (kind==='hls' || kind==='mp4' && (xQuality || strictXFile)) && owner?.documentId===documentId && /^[a-f0-9]{32}$/.test(owner?.attemptId || ''))job.xReceipt=owner;
  const pending=responseToken?takeResponse(responseToken,url,kind):null;
  const source=kind === 'bili' ? pair : isFileKind(kind) ? {url,original,kind,exactFile,pending,tikTokPage,douyinPage,commonsPage,peer,xQuality,strictXFile} : url;
  if(queued){job.progress.phase='queued';waiting.push({job,source});}
  else runAssembly(job,source);
  return {acceptedId:job.progress.id,queued};
}

async function matchManifest({kind, url, evidence, duration, compatibilityOnly, hlsGroup, liveTimeline, cctvPlayer, collectEdges,anonymous,xPlaybackStart,asset}) {
  const match = kind === 'dash' ? matchDashEvidence : matchHlsEvidence;
  try {
    if (compatibilityOnly) {
      if (kind === 'hls') await checkHlsCompatibility(url, AbortSignal.timeout(6500), cctvPlayer);
      return {matched:false};
    }
    const urls = new Set();
    const ranges = new Map();
    for (const item of evidence) {
      urls.add(item.url);
      if (!item.range) continue;
      if (!ranges.has(item.url)) ranges.set(item.url, []);
      ranges.get(item.url).push(item.range);
    }
    const liveObservations = kind === 'hls' && liveTimeline ? evidence : undefined;
    const edges = [];
    const onEdge = collectEdges && liveObservations ? edge => edges.push(edge) : undefined;
    if (kind === 'hls' && hlsGroup) {
      return {root: await matchHlsGroup(hlsGroup, urls, duration, AbortSignal.timeout(6500), ranges, liveObservations, cctvPlayer, onEdge), edges};
    }
    const matched=await match(url, urls, duration, AbortSignal.timeout(4500), ranges, liveObservations, cctvPlayer, onEdge,anonymous===true);
    return {matched:matched || (xPlaybackStart===true && anonymous===true && kind==='hls' && !liveObservations &&
      await matchXPlaybackStart({url,asset,evidence,duration},AbortSignal.timeout(6500))),edges};
  } catch (error) {
    return {matched: false, protected: !compatibilityOnly && error.name === 'NotAllowedError', incompatible: error.name === 'IncompatibleMediaError'};
  }
}

async function saveStreamable({page,tabId,linkScope}) {
  const {url,title}=await resolveStreamableFile(page);
  const file=await readCompleteMp4(url,createRecordingSink,{redirect:'error',referrerPolicy:'no-referrer'});
  return handOff({blob:new Blob([file.blob],{type:'video/mp4'}),clean:file.clean},tabId,title,'mp4',undefined,undefined,linkScope);
}

async function handle(message) {
  switch (message.action) {
    case 'pollFile':return {file:await readPollFile(message.map,message.id)};
    case 'promoVariants':return readPromoVariants(message.url,message.mediaId);
    case 'sweepTemporary': await offscreenTemporary.sweep();return;
    case 'saveTikTok': {
      const file = await readTikTokFile(message.url,message.size,createRecordingSink);
      try {
        const current = await tellWorker({type:'ENGINE_TIKTOK_CONFIRM',tabId:message.tabId,documentId:message.documentId,
          playerSrc:message.playerSrc,post:message.post});
        if (!current?.ok) throw Error('视频已切换，请在想下载的那条视频上再点一次。');
      } catch (error) { await file.clean?.(); throw error; }
      await handOff({blob:new Blob([file.blob],{type:'video/mp4'}),clean:file.clean},message.tabId,message.title,'mp4');
      break;
    }
    case 'publicXSource': {
      try{
        const checked=message.checkDeclaredFile===true;
        const result=await waitForPublicPlayer(message.postId,
          message.hasObservedFile===true ? AbortSignal.timeout(3000) : message.playingFeed===true ? AbortSignal.timeout(xFeedLookupTimeouts(message.duration).player) :
            message.stalled===true ? AbortSignal.timeout(8000) : new AbortController().signal,checked);
        return checked?result:{source:result};
      }
      catch(e){
        if(message.recoverCover && e.code==='X_PUBLIC_TIMEOUT')return {temporary:true};
        throw e;
      }
    }
    case 'status': break;
    case 'record': await startRecording(message); break;
    case 'playerBegin': await startPlayer(message); break;
    case 'playerStarted':
      if (isPlayerOwner(recordingJob,message)) recordingJob.capture.markStarted();
      break;
    case 'playerChunk':
      if (!isPlayerOwner(recordingJob, message)) throw new Error('播放器录制已结束，请重新开始。');
      await recordingJob.capture.append(message);
      break;
    case 'playerEnd': return {playerFinalized:await endPlayer(message)};
    case 'stop': await stopRecording(message, false); break;
    case 'discard': await stopRecording(message, true); break;
    case 'assemble': return startAssembly(message);
    case 'finishLive':
      if (!assembly || assembly.progress.id !== message.jobId || assembly.progress.tabId !== message.tabId ||
          assembly.progress.kind !== 'hls' || assembly.progress.phase === 'saving') break;
      if (!assembly.progress.live && !message.sourceClosed) break;
      if (assembly.progress.live) assembly.progress.phase = 'finishing';
      assembly.finish.abort();
      break;
    case 'cancelAssembly':
      if(message.discardWaiting && Number.isInteger(message.tabId)){
        for(let i=waiting.length-1;i>=0;i--)if(waiting[i].job.progress.tabId===message.tabId)waiting.splice(i,1);
        if(assembly?.xAsset && assembly.progress.tabId===message.tabId)assembly.control.abort();
        if(!message.jobId)break;
      }
      if(message.jobId && Number.isInteger(message.tabId)){
        const i=waiting.findIndex(w=>w.job.progress.id===message.jobId && w.job.progress.tabId===message.tabId);
        if(i!==-1){const [{job}]=waiting.splice(i,1);notice(message.tabId,'已取消排队的视频。',false,message.jobId,undefined,job.progress.linkScope,job.xReceipt);break;}
      }
      if (message.jobId && assembly?.progress.id !== message.jobId) break;
      if (assembly && Number.isInteger(message.tabId) && message.tabId !== assembly.progress.tabId) {
        throw new Error('当前下载来自另一个标签页。');
      }
      if (assembly?.progress.phase === 'saving') throw new Error('文件已交给浏览器，请在下载记录中取消。');
      assembly?.control.abort();
      if (assembly?.pageToken) void tellWorker({type:'ENGINE_RANGE_END',token:assembly.pageToken}).catch(()=>{});
      break;
    case 'release': await release(message.url); break;
    default: throw new Error('未知的保存操作。');
  }
}

chrome.runtime.onMessage.addListener((message, sender, respond) => {
  if (message?.to !== 'engine' || sender.id !== chrome.runtime.id || sender.tab) return;
  if (message.action === 'saveStreamable') {
    const key=message.tabId+'|'+message.page;
    if (!streamableTransfers.has(key)) {
      streamableTransfers.add(key);
      void saveStreamable(message).catch(error=>notice(message.tabId,error.message || 'Streamable 视频下载失败。',true,undefined,undefined,message.linkScope))
        .finally(()=>streamableTransfers.delete(key));
    }
    respond({ok:true,accepted:true});
    return;
  }
  if (message.action === 'matchManifest') {
    matchManifest(message).then(result => respond({ok: true, ...result}));
    return true;
  }
  if (message.action === 'checkPair') {
    canReadDeclaredPair(message.pair).then(
      readable => respond({ok: true, readable}),
      () => respond({ok: true, readable: false})
    );
    return true;
  }
  handle(message).then(
    result => respond({ok: true, ...status(), ...result}),
    error => respond({ok: false, error: error.message || '保存操作失败。', ...status()})
  );
  return true;
});
