import {publicReplaySource,readReplayPage,sameReplayPoster} from './x-replay-page.mjs';
import {rememberUnstarted} from './x-download-history.mjs';
import {findPlayingHls} from './x-playback-hls.mjs';
import {currentSearchItem,searchLookupEvidence,lookupReceipt,matchesLookupItem,searchDeclaration,confirmSearchQuote,upgradeSearchFile} from './x-search-item.mjs';
import {xRecoveryAction,recoveryStarter,confirmedMissing,missingAsset} from './x-recovery.mjs';
import {createXTextCardHandler} from './x-text-card-worker.mjs';
import {attachOpenXTabs,watchXTabThaw,xPendingTabKey} from './x-open-tabs.mjs';
import {giphyGif} from './giphy.mjs';
import {hasTemporaryFiles} from './temporary-files.mjs';
import {archivePage,getArchiveFiles,publicArchiveFile} from './archive.mjs';
import {commonsVideo} from './commons.mjs';
import {readMastodon,selectedMastodon} from './mastodon.mjs';
import {readPeer} from './peertube.mjs';
import {inspectXQuality,checkPlayingXFile} from './hls.mjs';
import {installLinkMenu} from './x-link-menu.mjs';
import {douyinPost} from './douyin.mjs';
import {weiboLink,inspectWeiboPost} from './weibo-link.mjs';
import {matchesWeiboSource,isWeiboHelper,withWeiboSource,trackWeiboHelpers} from './weibo-background.mjs';
import {redditLink,redditSource,redditPageSource} from './reddit.mjs';
import {biliTabAvailable,downloadBiliInBackground,installBiliTabTracking,recoverBiliTabs,releaseBiliTab} from './bili-background.mjs';
import {findMangoPlayback,getMedia, installDiscovery, savePageBlob, setCaptureHud} from "./discovery.mjs";
import {matchMangoFragment} from "./hls.mjs";
import {resolveBiliShare} from './bili-share.mjs';
import {biliPage,biliTargetMatches,getBiliMedia,readBiliPageRange,releaseBiliRead} from "./bili.mjs";
import {isXPlayerFrame,xMissingFileResponse,widgetPoster,xProgressiveFile,xGifAsset,xPlaybackFile,xPlayedCoverFile,xPlayedCoverHls,xDeclaredSource,withXPlaybackFile,xQueuedAsset,xPlayingWidgetFile,xPlayingFeedPost,xFeedLookupTimeouts,confirmPlayingXFile,confirmScrolledXStream} from "./x-player.mjs";
import {publicWidgetUrl,parseXPostLink, parseXUserLink, readXCardVideo, readXSolePlayerVideo, readMissingSearchVideo, readXNumberedCard, readXPostLinkItems, readXWidgetItems, readOnXClick, saveWidgetPopupChoice, widgetPopupChoices} from "./x-widget-source.mjs";
import {resolveTikTokFile,tikTokPostLink} from "./tiktok.mjs";
import {bindBlueskyVideo, resolveBlueskyFile, blueskyPostLink, resolveBlueskyPost} from "./bsky.mjs";
import {bindWeiboPost,saveWeiboFile} from "./weibo.mjs";
import {getTedMedia,tedFile} from "./ted.mjs";
import {vimeoPlayback,publisherVimeoFile} from './vimeo-file.mjs';
import {streamablePage} from "./streamable.mjs";
import {mediaLink,isFileKind} from "./media-link.mjs";
import {resolveCctvPublicSource,resolveCctvShare,currentCctvArticle,sameCctvSelection} from "./cctv.mjs";
import {isKnownHlsProbeUrl} from "./ts-compatibility.mjs";

installDiscovery();

const popupUrl = chrome.runtime.getURL("popup.html");
const engineUrl = chrome.runtime.getURL("offscreen.html");
const idle = {recording: null, assembly: null};
const finishing = new Map();
const starting = new Set();
const badgeUpdates = new Map();
const handleXTextCard=createXTextCardHandler({tabs:chrome.tabs,frames:chrome.webNavigation,
  sourceFor:async postId=>{await ensureEngine();return (await engine('publicXSource',{postId})).source;},
  download:async(tabId,item,owner,confirm)=>downloadXItem(tabId,item,owner,false,undefined,await inspectXQuality(item),confirm)});
const captureStarts = new Set();
const pairChecks = new Map();
let creating;

function fail(error) {
  return {ok: false, error: error?.message || String(error)};
}

async function engineExists() {
  const docs = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"], documentUrls: [engineUrl]
  });
  return docs.length > 0;
}

async function ensureEngine() {
  if (creating) return creating;
  if (await engineExists()) return creating;
  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: "offscreen.html",
      reasons: ["USER_MEDIA", "BLOBS", "IFRAME_SCRIPTING"],
      justification: "录制用户选定的标签页，处理视频文件，并读取用户点选的 X 公开播放器。"
    }).finally(() => { creating = null; });
  }
  await creating;
}

async function engine(action, fields = {}) {
  const result = await chrome.runtime.sendMessage({to: "engine", action, ...fields});
  if (!result?.ok) throw new Error(result?.error || "视频处理未能启动，请再试一次。");
  return result;
}

async function engineState() {
  if (!await engineExists()) return idle;
  return engine("status");
}

function syncBadge(tabId) {
  const prior = badgeUpdates.get(tabId) || Promise.resolve();
  const update = prior.catch(() => {}).then(async () => {
    const {recording, assembly,waiting=[]} = await engineState();
    const active = recording?.tabId === tabId && recording.phase === "recording";
    const merging = assembly?.tabId === tabId,queued=waiting.some(j=>j.tabId===tabId);
    await setCaptureHud(tabId, captureStarts.has(tabId) || (recording?.tabId === tabId && recording.mode !== "player"));
    if (active || merging || queued) await chrome.action.setBadgeBackgroundColor({color: active ? "#a3322e" : "#28554b", tabId});
    await chrome.action.setBadgeText({text: active ? "REC" : merging ? (assembly.live ? "LIVE" : "↓") : queued ? "…" : "", tabId});
  }).catch(() => {}).finally(() => {
    if (badgeUpdates.get(tabId) === update) badgeUpdates.delete(tabId);
  });
  badgeUpdates.set(tabId, update);
  return update;
}

function filename(title, ext) {
  let base = String(title || "网页视频").normalize("NFC")
    .replace(/[<>:"/\\|?*\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g, " ")
    .replace(/\s+/g, " ").trim();
  if (ext && base.toLowerCase().endsWith("." + ext)) base = base.slice(0, -1 - ext.length);
  base = Array.from(base).slice(0, 84).join("").replace(/^[\s.]+|[\s.]+$/g, "") || "网页视频";
  if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)/i.test(base)) base = "_" + base;
  return base + "." + ext;
}

function noticeKey(tabId) { return "notice:" + tabId; }
function taskKey(id) { return "download:" + id; }
const startingXFiles=new Map();

async function addressDigest(address) {
  const bytes = new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(address)));
  return Array.from(bytes, b => b.toString(16).padStart(2, "0")).join("");
}

async function allowPageRead(tabId, item) {
  const token = crypto.randomUUID();
  const urls = await Promise.all([item.pair.video.url, item.pair.audio.url].map(addressDigest));
  // Keep only digests of the button-selected addresses across MV3 worker sleeps.
  await chrome.storage.session.set({["pageRead:" + token]: {
    tabId, documentId: item.documentId, sourceKey: item.url, urls, sizes:[item.pair.video.size,item.pair.audio.size]
  }});
  return token;
}

async function readPagePart(msg) {
  const key = "pageRead:" + msg.token;
  const grant = (await chrome.storage.session.get(key))[key];
  const range = msg.range;
  const track=grant && typeof msg.url==='string' && msg.url.length<=16384 ? grant.urls.indexOf(await addressDigest(msg.url)) : -1;
  if (track<0 || !Number.isSafeInteger(range?.start) || !Number.isSafeInteger(range?.end)
      || range.start < 0 || range.end < range.start || range.end - range.start >= 2 * 1024 * 1024 ||
      (Number.isSafeInteger(grant.sizes?.[track]) && range.end>=grant.sizes[track])) {
    throw new Error("这次视频读取已结束，请回到视频页面重试。");
  }
  const base64 = await readBiliPageRange(grant.tabId, grant.documentId, grant.sourceKey, msg.url, range, grant.sizes?.[track],msg.token);
  return {ok: true, base64};
}

async function notice(tabId, message, failed = false, id = null, jobId, linkScope, xStatus) {
  if (!Number.isInteger(tabId)) return;
  const result = {message, failed, id, jobId, time:Date.now(),...xStatus};
  const entries = {[noticeKey(tabId)]:result};
  if (linkScope) entries['linkResult:'+linkScope] = {...result,tabId};
  await chrome.storage.session.set(entries);
}

async function getNotice(tabId, tab) {
  const key = noticeKey(tabId);
  const local = (await chrome.storage.session.get(key))[key] || null;
  tab ??= await chrome.tabs.get(tabId).catch(()=>null);
  if (!tab) return local;
  const resultKey = 'linkResult:'+(tab.incognito ? 'private' : 'normal');
  const result = (await chrome.storage.session.get(resultKey))[resultKey];
  // Keep page downloads local. A recently finished independent link can be
  // found from another tab after its initiating tab has been closed.
  if (!result || result.time <= (local?.time || 0) || Date.now()-result.time > 600_000) return local;
  if (result.tabId === tabId) return result;
  const origin = await chrome.tabs.get(result.tabId).catch(()=>null);
  return origin ? local : result;
}

async function release(url) {
  if (url && await engineExists()) await engine("release", {url});
}

// The isolated script remembers which video submitted this attempt. A reused
// player or a different document will ignore a late failure.
async function offerAfterFailure(tabId, owner) {
  if (!owner?.documentId || !owner.attemptId) return;
  await chrome.tabs.sendMessage(tabId, {type:"VP_DOWNLOAD_FAILED", attemptId:owner.attemptId},
    {documentId:owner.documentId}).catch(() => {});
}

async function xFileResult(task,message,failed){
  if(!(task.xNativeFile || task.xAssembled) || !task.owner?.documentId || !task.owner.attemptId)return;
  await chrome.tabs.sendMessage(task.tabId,{type:'VP_X_FILE_RESULT',attemptId:task.owner.attemptId,message,failed},
    {documentId:task.owner.documentId}).catch(()=>{});
}

async function finishDownload(id) {
  // A completion event may arrive during the initial "still in progress"
  // lookup. Queue a fresh lookup so that the last event always takes effect.
  const previous = finishing.get(id) || Promise.resolve();
  const completion = previous.catch(() => {}).then(async () => {
    const key = taskKey(id);
    const task = (await chrome.storage.session.get(key))[key];
    if (!task || Number.isInteger(task.xNextFile)) return;
    const [download] = await chrome.downloads.search({id});
    const rejectedMime=mime=>!task.blob && (/^(?:text\/html|application\/(?:json|xhtml\+xml))\b/i.test(mime || '') ||
      (task.xNativeFile && /^(?:text|application)\/(?:[\w.-]+\+)?xml(?:\s*;|$)/i.test(mime || '')));
    const wrongType = rejectedMime(download?.mime);
    if (download?.state === "in_progress") {
      if (wrongType && !task.rejectedType) {
        await chrome.storage.session.set({[key]:{...task,rejectedType:true}});
        await chrome.downloads.cancel(id).catch(() => {});
      }
      return;
    }
    const action=d=>xRecoveryAction(task,d,chrome.runtime.id);
    let recovery=action(download),request=task.xRecovery;
    if(wrongType && recovery!=='check-missing')recovery=null;
    if(recovery && task.xRecovery && await startXSegments.has(id)){
      await chrome.storage.session.remove(key);
      return;
    }
    if(recovery){
      const [current]=await chrome.downloads.search({id});
      if(action(current)!==recovery || current.url!==download.url || current.finalUrl!==download.finalUrl ||
          (recovery!=='check-missing' && rejectedMime(current.mime))){
        void finishDownload(id).catch(console.error);return;
      }
      if(recovery==='check-missing'){
        const gone=await confirmedMissing(current.url);
        const [latest]=await chrome.downloads.search({id});
        if(action(latest)!==recovery || latest.url!==current.url || latest.finalUrl!==current.finalUrl){
          void finishDownload(id).catch(console.error);return;
        }
        recovery=gone?'segments':null;
        if(gone)request={...request,queueAsset:missingAsset(task,latest,chrome.runtime.id)};
      }
    }
    if(recovery==='resume'){
      startingXFiles.set(id,task);
      try{
        await chrome.storage.session.set({[key]:{...task,xResumeBytes:download.bytesReceived || 0}});
        try{await chrome.downloads.resume(id);}catch{ /* The native record is authoritative. */ }
        // The browser may fail the resume with the same state and error, and emit no second state change.
        await new Promise(resolve=>setTimeout(resolve,1200));
      }finally{startingXFiles.delete(id);}
      void finishDownload(id).catch(console.error);
      return;
    }
    if (!recovery && !task.rejectedType && !wrongType && download?.state === "interrupted" && download.canResume && !['USER_CANCELED','FILE_NO_SPACE','FILE_ACCESS_DENIED'].includes(download.error)) {
      await notice(task.tabId, "下载已中断。可在浏览器下载记录中继续，请先保持浏览器打开。", true, id, task.jobId, task.linkScope);
      if (task.owner && !task.offered && /^(?:NETWORK_|SERVER_)/.test(download.error || "")) {
        await chrome.storage.session.set({[key]:{...task,offered:true}});
        if(task.xNativeFile || task.xAssembled)await xFileResult(task,'下载中断，可在浏览器下载记录里继续',true);
        else await offerAfterFailure(task.tabId,task.owner);
      }
      return;
    }
    let replaced=false;
    try {
      if (task.rejectedType || (wrongType && recovery!=='segments')) {
        await notice(task.tabId, "网站返回了网页，视频保存失败。", true, id, task.jobId, task.linkScope,{xTerminal:true});
        if(task.xNativeFile)await xFileResult(task,'网站返回了网页，视频未保存',true);
        else await offerAfterFailure(task.tabId,task.owner);
      } else if (download?.state === "complete") {
        if(Number.isInteger(task.xReplaces)){
          const [prior]=await chrome.downloads.search({id:task.xReplaces});
          if(prior?.state==='interrupted' && prior.url===download.url && prior.byExtensionId===chrome.runtime.id)
            await chrome.downloads.cancel(prior.id).catch(()=>{});
        }
        const message = "已保存到下载文件夹" + (task.warning ? "。" + task.warning : "");
        await notice(task.tabId, message, false, id, task.jobId, task.linkScope);
        await xFileResult(task,message,false);
      } else if(recovery==='restart' && (xProgressiveFile(download.url) || xGifAsset(download.url)) &&
          (!download.finalUrl || download.finalUrl===download.url) && (!download.incognito || chrome.extension?.inIncognitoContext)){
        // Chromium may still show interrupted after downloads.resume returns.
        // Allow one fresh GET for the same complete file.
        startingXFiles.set(id,task);
        try{
          await chrome.storage.session.set({[key]:{...task,xRestarted:true}});
          await browserDownload(task.tabId,download.url,task.xName,'mp4',false,task.jobId,task.warning,task.owner,task.linkScope,undefined,id);
          replaced=true;
        }catch{
          await notice(task.tabId,'这条 X 视频重新下载失败，请回到视频上重试。',true,id,task.jobId,task.linkScope,{xTerminal:true});
          await xFileResult(task,'重新下载失败，请重试',true);
        }finally{startingXFiles.delete(id);}
      } else if(recovery==='segments'){
        try{
          const jobId=await startXSegments(id,request);
          await notice(task.tabId,'MP4 下载中断，已改用同一段视频的分段片源。',false,null,jobId,task.xRecovery.linkScope,{xFromDownloadId:id});
        }catch(e){await notice(task.tabId,'MP4 下载中断，分段下载未启动。'+(e.message || '请稍后重试。'),true,id,undefined,task.xRecovery.linkScope,{xTerminal:true});await xFileResult(task,'下载中断，请重试',true);}
      } else {
        const message = download?.error === "USER_CANCELED" ? "下载已取消"
          : download?.error === "FILE_NO_SPACE" ? "下载文件夹所在的磁盘空间不足。请腾出空间或更换下载文件夹后重试。"
          : download?.error === "FILE_ACCESS_DENIED" ? "浏览器无法写入下载文件夹。请选择可写入的下载位置后重试。"
          : task.xNativeFile && ['SERVER_FORBIDDEN','SERVER_UNAUTHORIZED'].includes(download?.error) ? "X 拒绝了这次文件下载。请确认原视频仍能播放，再点「重试下载」。"
          : task.xNativeFile && /^NETWORK_/.test(download?.error || '') ? "下载时网络连接出错。请检查网络，再点「重试下载」。"
          : task.xNativeFile ? "这条 X 视频下载中断。请在原视频上再点一次下载。"
          : task.blob ? "成品保存失败，请检查下载文件夹和磁盘空间后重新保存。"
          : "下载中断，可在浏览器下载记录中重试，也可以录制。";
        await notice(task.tabId, message, true, id, task.jobId, task.linkScope,{xTerminal:true});
        if(task.xNativeFile || task.xAssembled)await xFileResult(task,message,true);
        else if (!task.offered && /^(?:NETWORK_|SERVER_)/.test(download?.error || "")) await offerAfterFailure(task.tabId,task.owner);
      }
    } finally {
      await release(task.blob);
      if(!replaced)await chrome.storage.session.remove(Number.isInteger(task.xReplaces)?[key,taskKey(task.xReplaces)]:key);
    }
  }).finally(() => {
    if (finishing.get(id) === completion) finishing.delete(id);
  });
  finishing.set(id, completion);
  return completion;
}

chrome.downloads.onChanged.addListener(delta => {
  if (delta.state || delta.error || delta.canResume || delta.mime) finishDownload(delta.id).catch(console.error);
});
chrome.downloads.onErased.addListener(id=>finishDownload(id).finally(()=>startXSegments.forgetUnbound(id)).catch(console.error));

async function browserDownload(tabId, url, title, ext, blob = false, jobId, warning, owner, linkScope,xRecovery,xReplaces,xAssembled) {
  const args = {url, conflictAction: "uniquify", saveAs: false};
  if (/^[a-z0-9]{1,8}$/i.test(ext)) args.filename = filename(title, ext.toLowerCase());
  const id = await chrome.downloads.download(args);
  await notice(tabId, "正在下载，可在浏览器下载记录中查看进度", false, id, jobId, linkScope);
  const xNativeFile=!blob && (xProgressiveFile(url) || xGifAsset(url));
  await chrome.storage.session.set({[taskKey(id)]: {tabId, blob: blob ? url : null, jobId, warning, owner, linkScope,...(xAssembled && {xAssembled:true}),...(xNativeFile && {xNativeFile:true,xName:args.filename,...(Number.isInteger(xReplaces) && {xRestarted:true,xReplaces})}),...(xRecovery && {xRecovery})},
    ...(xNativeFile && Number.isInteger(xReplaces) && {[taskKey(xReplaces)]:{xNextFile:id}})});
  // A small file can finish before the tracking entry is written.
  await finishDownload(id);
  return id;
}

async function listedMedia(tabId, checkRecording = false, clicked) {
  const [media, tab] = await Promise.all([getMedia(tabId, checkRecording, clicked), chrome.tabs.get(tabId)]);
  if (!media.protected && biliPage(tab.url || "")) {
    const pair = await getBiliMedia(tabId).catch(() => null);
    if (pair) media.items.unshift(pair);
  }
  if (!clicked && !media.protected && /^https:\/\/www\.ted\.com\/talks\//.test(tab.url || '')) {
    const talk = await getTedMedia(tabId, tab.url).catch(() => null);
    if (talk) {
      media.preferTabRecording = false;
      media.hasVideo = true;
      media.items.unshift({...talk, fileUrl:talk.url, url:'vp-ted:' + talk.documentId + ':' + talk.tedTalk});
    }
  }
  return media;
}

async function checkedMedia(tabId, checkRecording = false, clicked) {
  const media = await listedMedia(tabId, checkRecording, clicked);
  const mangoGroups = new Map();
  for (const item of media.items) {
    if (!item.mangoVideoId || media.protected) continue;
    if (!mangoGroups.has(item.documentId)) mangoGroups.set(item.documentId,[]);
    mangoGroups.get(item.documentId).push(item);
  }
  for (const group of mangoGroups.values()) {
    let current;
    try {
      current = await findMangoPlayback(tabId,group);
      if (current && await matchMangoFragment(current.item.url,current.playing,current.item.mediaDuration,AbortSignal.timeout(5000))) {
        current.item.soleFrameManifest = true;
        current.item.ambiguous = false;
        current.item.title = current.item.playerTitle;
        media.items = [current.item,...media.items.filter(item => item !== current.item)];
      }
    } catch (error) {
      if (current && error.name === 'NotAllowedError') { current.item.protected=true; media.protected=true; }
    }
  }
  const match = async fields => {
    const verdict = await engine("matchManifest", {...fields, collectEdges: !!clicked?.edges});
    for (const edge of verdict.edges || []) {
      if (clicked?.edges && !clicked.edges.has(edge.playlist)) clicked.edges.set(edge.playlist,edge);
    }
    return verdict;
  };
  // Some renditions cannot be played as standalone files even though their site
  // player works. Check ambiguous CCTV variants together before offering them.
  const compatibilityChecks = media.items.filter(item =>
    item.kind === "hls" && (item.cctvPlayer || isKnownHlsProbeUrl(item.url))).slice(0, 6);
  await Promise.all(compatibilityChecks.map(async item => {
    try {
      await ensureEngine();
      const verdict = await engine("matchManifest", {kind: item.kind, url: item.url,
        compatibilityOnly: true, cctvPlayer: item.cctvPlayer});
      if (verdict.incompatible) { item.unavailable = true; media.incompatibleSource = true; }
    } catch { /* Keep sources selectable when their compatibility is unknown. */ }
  }));
  for (const item of media.items) {
    if (item.kind === "bili") {
      if (item.pageTransport) continue; // Already confirmed in the active document.
      const key = [item.documentId, item.pair.video.url, item.pair.audio.url].join("|");
      let check = pairChecks.get(tabId);
      if (!check || check.key !== key || Date.now() - check.time > 20000) {
        const result = (async () => {
          await ensureEngine();
          return (await engine("checkPair", {pair: item.pair})).readable;
        })().catch(() => false);
        check = {key, time: Date.now(), result};
        pairChecks.set(tabId, check);
      }
      item.unavailable = !await check.result;
      continue;
    }
    if (!item.inferred || item.unavailable || item.soleFrameManifest || item.protected) continue;
    item.ambiguous = true;
    if (item.mangoVideoId) continue; // Wait for the fragment actually on screen, even when only one quality has loaded.
    if (!item.soleFrameCandidate || !item.manifestEvidence?.length || (!item.mediaDuration && !item.liveTimeline)) continue;
    try {
      await ensureEngine();
      const verdict = await match({
        kind: item.kind, url: item.url, duration: item.mediaDuration,
        evidence: item.manifestEvidence, liveTimeline: item.liveTimeline, cctvPlayer: item.cctvPlayer
      });
      if (verdict.protected) { item.protected = true; media.protected = true; }
      if (verdict.incompatible) { item.unavailable = true; media.incompatibleSource = true; }
      if (verdict.matched) {
        item.soleFrameManifest = true; item.ambiguous = false;
        if (item.liveTimeline) item.live = true;
      }
    } catch { /* An uncertain network association remains available for explicit selection. */ }
  }
  for (const leader of media.items.filter(item => item.hlsGroup && (item.mediaDuration || item.liveTimeline))) {
    const group = media.items.filter(item => item.inferred && item.kind === "hls" &&
      item.frameId === leader.frameId && item.documentId === leader.documentId && leader.hlsGroup.includes(item.url));
    if (group.length !== leader.hlsGroup.length || group.some(item => item.unavailable || item.protected || item.mangoVideoId)) continue;
    try {
      await ensureEngine();
      const verdict = await match({
        kind: "hls", hlsGroup: leader.hlsGroup, duration: leader.mediaDuration, evidence: leader.manifestEvidence,
        liveTimeline: leader.liveTimeline, cctvPlayer: leader.cctvPlayer
      });
      const root = group.find(item => item.url === verdict.root);
      if (!root) continue;
      root.soleFrameManifest = true;
      root.ambiguous = false;
      if (leader.liveTimeline) root.live = true;
      root.title = leader.playerTitle;
      media.items = media.items.filter(item => item === root || !group.includes(item));
    } catch { /* Keep unrelated or unverified sources available for explicit selection. */ }
  }
  const playback = media.cctvPlayback;
  const privateUnavailable = playback && media.items.some(item => item.cctvPlayer && item.unavailable && item.documentId === playback.documentId);
  media.items = media.items.filter(item => !item.protected && !item.unavailable);
  if (privateUnavailable && !media.items.length && !media.protected && await sameCctvArticle(tabId,playback)) {
    const file = await resolveCctvPublicSource(playback.frameUrl,playback.infoUrl,playback.playlist,playback.duration);
    if (file?.pid === playback.pid) {
      const detail = '标准播放版 · ' + file.height + 'p';
      media.items.push({kind:'hls',ext:'mp4',url:'vp-cctv:' + playback.documentId + '/' + file.pid,fileUrl:file.url,cctvPlaylist:file.lines,
        title:file.title + ' · ' + detail,detail,soleFrameManifest:true,cctvPlayback:playback,
        playerSrc:playback.playerSrc,documentId:playback.documentId,frameId:0});
      media.incompatibleSource=false;
    }
  }
  return media;
}

async function sameCctvArticle(tabId, playback) {
  try {
    const [frame] = await chrome.scripting.executeScript({
      target:{tabId,documentIds:[playback.documentId]},world:'MAIN',
      func:(url,pid) => location.href === url && window.guid === pid,
      args:[playback.frameUrl,playback.pid]
    });
    return frame?.documentId === playback.documentId && frame.result === true;
  } catch { return false; }
}

function popupMedia(media) {
  const items = media.items.map(({kind, url, title, ext, detail, ambiguous, live}) =>
    ({kind, url, title, ext, detail, live: !!live, ambiguous: !!ambiguous}));
  return {ok: true, protected: media.protected, hasVideo: media.hasVideo, recordTarget: media.recordTarget,
    preferTabRecording:media.preferTabRecording === true,
    playerRecordTarget:media.playerRecordTarget, incompatibleSource: !!media.incompatibleSource, items};
}

async function startRedditTrack(tabId,link,details={}){
  const source=await redditSource(link);
  await ensureEngine();const tab=await chrome.tabs.get(tabId);
  const started=await engine('assemble',{...source,...details,tabId,linkScope:tab.incognito?'private':'normal'});
  await syncBadge(tabId);
  return {ok:true,accepted:true,jobId:started.assembly?.id,message:'正在保存所选画质，并检查同一视频的音轨。'};
}

async function save(tabId, url, currentMedia, sender, attemptId, report) {
  const owner = sender?.documentId && /^[0-9a-f]{32}$/.test(attemptId || "")
    ? {documentId:sender.documentId,attemptId} : undefined;
  const lock = tabId + "|" + url;
  if (starting.has(lock)) return {ok: true, message: "下载正在启动"};
  starting.add(lock);
  try {
    const media = currentMedia || (url.startsWith('vp-cctv:') ? await checkedMedia(tabId) : await listedMedia(tabId));
    const item = media.items.find(value => value.url === url);
    if (!item && media.protected) throw new Error("播放器已启用内容保护，请使用网站提供的离线入口。");
    if (!item) throw new Error("视频地址已变化。请播放视频后重试。");
    const reddit=redditLink(item.url);
    if(reddit?.track){
      if(media.protected)throw Error('播放器已启用内容保护，请使用网站提供的离线入口。');
      return await startRedditTrack(tabId,reddit,{title:item.title || 'Reddit '+reddit.asset,owner,documentId:sender?.documentId || item.documentId,frameId:sender?.frameId ?? item.frameId});
    }
    if (item.cctvPlayback) {
      const player = await chrome.tabs.sendMessage(tabId,{type:'VP_CONFIRM_PLAYER',playerSrc:item.playerSrc,
        attemptId:owner?.attemptId},{documentId:item.documentId}).catch(() => null);
      if (!player?.ok || !await sameCctvArticle(tabId,item.cctvPlayback)) throw new Error('节目已切换，请重新选择要下载的视频。');
    }
    if (item.kind === 'ted') {
      const current = await getTedMedia(tabId, (await chrome.tabs.get(tabId)).url);
      if (media.protected || current?.documentId !== item.documentId || current?.tedTalk !== item.tedTalk ||
          current?.url !== item.fileUrl) throw new Error('当前演讲已切换，请重新打开视频口袋。');
      const id = await browserDownload(tabId, current.url, current.title, 'mp4');
      return {ok:true, id, message:'已开始下载该演讲的原声 MP4。'};
    }
    if (item.weiboPost) {
      if (media.protected || (sender && sender.documentId !== item.documentId)) throw new Error('请在当前微博视频上重新点击下载。');
      const result = await saveWeiboFile(tabId, item, filename(item.title, 'mp4'), owner?.attemptId);
      if (!result?.ok) throw new Error('微博视频已切换，请在想保存的那条视频上再点一次。');
      await notice(tabId, result.message);
      return result;
    }
    if (item.kind === 'bsky') {
      const {documentId, playerSrc, boundPoster, original, frameUrl} = item;
      if (media.protected || (sender && sender.documentId !== documentId)) throw new Error('请在当前视频上重新点击下载。');
      const file = await resolveBlueskyFile(frameUrl, boundPoster, original.playlist);
      const verified = await chrome.tabs.sendMessage(tabId, {type:'VP_CONFIRM_PLAYER', playerSrc,
        poster:boundPoster, attemptId:owner?.attemptId}, {documentId}).catch(() => null);
      if (!verified?.ok) throw new Error('视频已切换，请在想下载的那一条上再点一次。');
      if (file) {
        const id = await browserDownload(tabId, file.url, item.title, 'mp4', false, undefined, undefined, owner);
        return {ok:true, id, message:'已开始下载原始 MP4'};
      }
      const alternate = media.items.find(i => i.kind === 'hls' && i.documentId === documentId &&
        bindBlueskyVideo(frameUrl, boundPoster, i.url));
      if (alternate) {
        alternate.title = '播放版 · ' + item.title;
        const result = await save(tabId, alternate.url, media, sender, attemptId);
        return {...result, playbackVersion:true, message:'原片暂不可用，正在保存同一视频的播放版本。'};
      }
      throw new Error('这条 Bluesky 视频的原文件暂不可用，请重新播放后再试。');
    }
    if (item.kind === "blob") {
      const result = await savePageBlob(tabId, item, filename(item.title, item.ext));
      await notice(tabId, result.message);
      return result;
    }
    if (item.kind === "bili" || item.kind === "hls" || item.kind === "dash") {
      await ensureEngine();
      const source = item.kind === "bili" ? {pair: item.pair} : item.cctvPlayback ? {url:item.fileUrl,cctvPlaylist:item.cctvPlaylist} : {url};
      const pageToken = item.pageTransport ? await allowPageRead(tabId, item) : undefined;
      let started;
      try {
        if (report && item.kind==='bili') {
          const [frame,tab]=await Promise.all([chrome.webNavigation.getFrame({tabId,frameId:0}).catch(()=>null),chrome.tabs.get(tabId).catch(()=>null)]);
          const at=biliPage(frame?.url);
          if (!tab || frame?.documentId!==item.documentId || at?.bvid!==item.bvid || at.part!==item.part || biliPage(tab.url)?.page!==at.page ||
              (tab.pendingUrl && biliPage(tab.pendingUrl)?.page!==at.page)) {
            throw Object.assign(Error('分 P 已切换。'),{code:'BILI_SOURCE_CHANGED'});
          }
        }
        if(report?.helperToken && (await getMedia(tabId,false)).protected)
          throw Object.assign(Error('播放器已启用内容保护。'),{code:'BILI_SOURCE_CHANGED'});
        if(item.kind==='bili' && !await biliTabAvailable(tabId,report?.helperToken))
          throw Object.assign(Error('后台标签页的用途已变化。'),{code:'BILI_SOURCE_CHANGED'});
        started = await engine("assemble", {...source, pageToken, title: item.title, tabId, ...report, kind: item.kind, cctvPlayer: item.cctvPlayer,
          liveEdges: item.liveEdges, owner, xBackup:item.xBackup, xAsset:owner && !media.protected && sender.documentId===item.documentId ? xQueuedAsset(sender.url,item) : '',
          xScope:sender?.tab?.incognito===true?'private':sender?.tab?.incognito===false?'normal':undefined,
          documentId: sender?.documentId || item.documentId, frameId: sender?.frameId ?? item.frameId});
      } catch (error) {
        if (pageToken) await chrome.storage.session.remove("pageRead:" + pageToken);
        throw error;
      }
      await syncBadge(tabId);
      return {ok: true, jobId: started.acceptedId || started.assembly?.id, message: started.queued ? "已排队，前一条保存后会自动下载" : item.live ? "正在保存直播" : "正在处理分段视频"};
    }
    if (!/^https?:\/\//i.test(item.url)) throw new Error("视频地址无效。请播放视频后重试。");
    if (item.tikTokPost) {
      if (media.protected || (sender && sender.documentId !== item.documentId)) throw new Error('播放器已切换或启用了播放保护。');
      const file = await resolveTikTokFile(item.tikTokPost,item.playerDuration).catch(() => null);
      const playerSrc = item.playerSrc || item.url;
      const current = await chrome.tabs.sendMessage(tabId,{type:'VP_CONFIRM_PLAYER',playerSrc,tikTokPost:item.tikTokPost},
        {documentId:item.documentId}).catch(() => null);
      if (!current?.ok) throw new Error('视频已切换，请在想下载的那条视频上再点一次。');
      if (!file) {
        await offerAfterFailure(tabId,owner);
        throw new Error('这条帖子的公开页面暂未提供可核实的视频文件。');
      }
      await ensureEngine();
      try {
        await engine('saveTikTok',{tabId,documentId:item.documentId,playerSrc,post:item.tikTokPost,
          title:file.title,url:file.url,size:file.size});
      } catch (error) {
        await offerAfterFailure(tabId,owner);
        throw error;
      }
      return {ok:true,message:'完整 MP4 已交给浏览器保存。'};
    }
    if (item.kind === 'tiktok') throw new Error('这条帖子的公开页面暂未提供可用的视频文件。');
    const id = await browserDownload(tabId, item.url, item.title, item.ext, false, undefined, report?.nativeWarning, owner);
    return {ok:true,id,message:report?.nativeWarning || '已发起下载'};
  } finally {
    starting.delete(lock);
  }
}

async function record(tabId, pixelRatio, requestedTarget) {
  const tab = await chrome.tabs.get(tabId);
  if (!/^https?:\/\//i.test(tab.url || "")) throw new Error("请打开视频网页，再点工具栏里的视频口袋。");
  const media = await getMedia(tabId, !!requestedTarget);
  if (media.protected) throw new Error("播放器已启用内容保护，请使用网站提供的离线入口。");
  const target = requestedTarget && media.recordTarget;
  if (requestedTarget && (!target || target.key !== requestedTarget.key || target.documentId !== requestedTarget.documentId)) {
    throw new Error("播放器已变化，请重新播放视频，再点右上角刷新。");
  }
  await ensureEngine();
  if ((await engine("status")).recording) throw new Error("已有标签页正在录制。");
  let streamId;
  try {
    streamId = await chrome.tabCapture.getMediaStreamId({targetTabId: tabId});
  } catch {
    throw new Error("请点视频页面右上方工具栏里的视频口袋，再点录制。");
  }
  await chrome.storage.session.remove(noticeKey(tabId));
  const ratio = Math.min(4, Math.max(1, Number(pixelRatio) || 1));
  const width = Math.max(160, Math.round((tab.width || 1280) * ratio));
  const height = Math.max(90, Math.round((tab.height || 720) * ratio));
  const fit = Math.min(1, 3840 / width, 2160 / height);
  if (captureStarts.has(tabId)) throw new Error("录制正在启动。");
  captureStarts.add(tabId);
  const captureId = crypto.randomUUID();
  try {
    await setCaptureHud(tabId, true);
    const started = await engine("record", {
      streamId, title: tab.title || "网页视频", tabId, captureId, target,
      width: Math.max(2, 2 * Math.floor(width * fit / 2)), height: Math.max(2, 2 * Math.floor(height * fit / 2))
    });
    if (target && started.recording?.captureId === captureId) {
      const attached = await chrome.tabs.sendMessage(tabId, {type: "VP_WATCH_END", key: target.key, captureId},
        {documentId: target.documentId}).catch(() => null);
      if (!attached?.ok) {
        await engine("discard", {tabId, captureId});
        throw new Error("视频已结束或切换，请重新播放后再录制。");
      }
      if (attached.ended) return await engine("stop", {tabId, captureId});
    }
    return started;
  } finally {
    captureStarts.delete(tabId);
    await syncBadge(tabId);
  }
}

async function handlePopup(msg) {
  const tabId = msg.tabId;
  if (!Number.isInteger(tabId)) throw new Error("请先打开要保存的视频页面。");
  switch (msg.type) {
    case "BILI_LINK_SAVE": {
      const target=await resolveBiliShare(msg.page);
      const origin=await chrome.tabs.get(tabId);
      const linkScope=origin.incognito?'private':'normal';
      const key='bili-link|'+linkScope+'|'+target.page;
      if (starting.has(key)) throw Error('这条视频正在准备下载。');
      starting.add(key);
      try {
        const candidates=await chrome.tabs.query({url:['https://www.bilibili.com/video/*','https://m.bilibili.com/video/*','https://bilibili.com/video/*','https://player.bilibili.com/player.html*']});
        const matches=tab=>tab && tab.incognito===origin.incognito && biliPage(tab.url)?.page===target.page &&
          (!tab.pendingUrl || biliPage(tab.pendingUrl)?.page===target.page);
        const pages=candidates.filter(matches).sort((a,b)=>Number(b.id===tabId)-Number(a.id===tabId) || (b.lastAccessed || 0)-(a.lastAccessed || 0));
        let protectedPlayer=false;
        for (let attempt=0;attempt<2 && pages.length;attempt++) {
          if (attempt) await new Promise(done=>setTimeout(done,800));
          for (const page of pages) {
            if (!matches(await chrome.tabs.get(page.id).catch(()=>null)) || !await biliTabAvailable(page.id)) continue;
            let media;
            try { media=await checkedMedia(page.id); }
            catch (error) {
              if (!matches(await chrome.tabs.get(page.id).catch(()=>null))) continue;
              throw error;
            }
            if (media.protected){protectedPlayer=true;continue;}
            const item=media.items.find(i=>i.kind==='bili' && biliTargetMatches(target,i));
            if (!item) continue;
            try {
              const report={resultTabId:tabId,linkScope};
              const result=await save(page.id,item.url,media,null,null,report);
              if (!result.jobId) throw Error('这条视频正在准备下载。');
              return {ok:true,accepted:true,jobId:result.jobId,page:target.page};
            } catch(error) {
              if(error.code!=='BILI_SOURCE_CHANGED') throw error;
            }
          }
        }
        if(!protectedPlayer && msg.background===true){
          if((await engineState()).assembly)throw Error('正在下载另一个视频，请稍后再试。');
          const started=await downloadBiliInBackground(origin,target,async(id,item,helperToken,owned)=>{
            if(!item.pageTransport){
              await ensureEngine();
              if(!(await engine('checkPair',{pair:item.pair})).readable)return {};
            }
            if(!await owned())return {};
            try{return await save(id,item.url,{items:[item]},null,null,{resultTabId:tabId,linkScope,helperToken});}
            catch(error){if(error.code==='BILI_SOURCE_CHANGED')return {};throw error;}
          });
          if(started)return {ok:true,accepted:true,background:true,jobId:started.jobId,page:target.page};
        }
        return {ok:true,needsPlayback:true,page:target.page};
      } finally { starting.delete(key); }
    }
    case "WEIBO_LINK_SAVE": {
      const post=weiboLink(msg.page);
      if(!post)throw Error('请输入完整的微博帖子链接。');
      const origin=await chrome.tabs.get(tabId);
      const same=value=>matchesWeiboSource(post,value),sel=msg.attachment;
      async function inspect(id,frame,canContinue,resolved=post){
        if(!frame?.documentId || !matchesWeiboSource(resolved,frame.url))return null;
        if(sel && !sel.background && (sel.documentId!==frame.documentId || sel.tabId!==id))return null;
        const p=weiboLink(frame.url);
        const [row]=await chrome.scripting.executeScript({world:'ISOLATED',target:{tabId:id,documentIds:[frame.documentId]},func:inspectWeiboPost,
          args:[p.author,resolved.code,sel?{id:sel.id,index:sel.index,asset:sel.asset,duration:sel.duration}:null,resolved.mid || null,resolved.object || null]}).catch(()=>[]);
        if(!row?.result || row.documentId!==frame.documentId || row.frameId!==0)return null;
        if(row.result.choices && !sel)return {ok:true,choices:row.result.choices.map(c=>({...c,...(canContinue?{background:true}:{documentId:frame.documentId,tabId:id})}))};
        if(!bindWeiboPost(frame.url,row.result.url))return null;
        const bound=bindWeiboPost(frame.url,row.result.url);
        const result=await saveWeiboFile(id,{weiboPost:bound,url:row.result.url,higher:row.result.higher,documentId:frame.documentId,frameId:0,shareDuration:row.result.duration,trackTransfer:!!canContinue,canContinue},filename(row.result.title,'mp4'));
        return {ok:result?.ok===true,accepted:result?.ok===true,message:result?.message,...(result.blobUrl && {blobUrl:result.blobUrl})};
      }
      const tabs=await chrome.tabs.query({url:['https://weibo.com/*','https://www.weibo.com/*']});
      let existing=false;
      for(const tab of tabs.filter(t=>!isWeiboHelper(t.id) && t.incognito===origin.incognito && same(t.url) && (!t.pendingUrl || same(t.pendingUrl)))){
        existing=true;
        const r=await inspect(tab.id,await chrome.webNavigation.getFrame({tabId:tab.id,frameId:0}).catch(()=>null));
        if(r)return r;
      }
      if(!existing && (!sel || sel.background)){
        const reply=await withWeiboSource(origin,post,inspect);
        if(reply){const {blobUrl,...result}=reply;return result;}
      }
      if(msg.attachment)throw Error('微博附件已变化，请重新选择。');
      return {ok:true,needsPost:true,page:post.page};
    }
    case "ARCHIVE_LINK_SAVE": {
      const page=archivePage(msg.page);if(!page)throw Error('请输入有效的公开影片条目。');
      const signal=AbortSignal.timeout(45000);
      const {items,auto}=await getArchiveFiles(page,signal);
      const item=items.find(f=>f.name===msg.name && f.sha1===msg.sha1);
      if(!item || (msg.automatic && auto?.name!==item.name))throw Error('条目文件已变化，请重新选择。');
      const url=await publicArchiveFile(page,item,signal);
      const tab=await chrome.tabs.get(tabId);
      if(msg.current && (!tab.active || archivePage(tab.url)?.page!==page.page || tab.pendingUrl && archivePage(tab.pendingUrl)?.page!==page.page))
        throw Error('条目已切换，请重新选择。');
      const title=item.name.split('/').pop().slice(0,-item.ext.length-1);
      const id=await browserDownload(tabId,url,title,item.ext,false,undefined,undefined,undefined,tab.incognito?'private':'normal');
      return {ok:true,id};
    }
    case "COMMONS_LINK_SAVE": {
      const page=commonsVideo(msg.page);if(!page)throw Error('请输入完整的维基共享资源视频文件页链接。');
      const tab=await chrome.tabs.get(tabId);
      await ensureEngine();
      if(msg.current){
        const [active]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
        if(active?.id!==tabId || commonsVideo(active.url)?.page!==page.page || (active.pendingUrl && commonsVideo(active.pendingUrl)?.page!==page.page))throw Error('文件页已切换，请重新打开插件。');
      }
      const started=await engine('assemble',{tabId,kind:page.kind,title:page.name.replace(/\.(webm|mp4|ogv)$/i,''),url:page.page,commonsPage:page.page,linkScope:tab.incognito?'private':'normal'});
      return {ok:true,accepted:true,jobId:started.assembly?.id};
    }
    case "DOUYIN_LINK_SAVE": {
      const post=douyinPost(msg.page);
      if(!post)throw Error('请输入抖音视频链接。');
      const tab=await chrome.tabs.get(tabId);await ensureEngine();
      if(msg.current){
        const [active]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
        if(active?.id!==tabId || douyinPost(active.url)?.id!==post.id || (active.pendingUrl && douyinPost(active.pendingUrl)?.id!==post.id))
          throw Error('抖音作品已切换，请重新打开视频口袋。');
      }
      const job=await engine('assemble',{kind:'mp4',url:post.page,title:'抖音 '+post.id,douyinPage:post.page,tabId,linkScope:tab.incognito?'private':'normal'});
      return {ok:true,accepted:true,jobId:job.assembly?.id};
    }
    case "TIKTOK_LINK_SAVE": {
      const post=tikTokPostLink(msg.page);
      if(!post)throw Error('请输入完整的 TikTok 视频帖子链接。');
      const tab=await chrome.tabs.get(tabId);
      await ensureEngine();
      const job=await engine('assemble',{kind:'mp4',title:'TikTok @'+post.creator+' - '+post.id,url:post.page,tikTokPage:post.page,tabId,linkScope:tab.incognito?'private':'normal'});
      return {ok:true,accepted:true,jobId:job.assembly?.id};
    }
    case "REDDIT_LINK_SAVE": {
      const link=redditLink(msg.page);
      if(!link)throw Error('请输入 Reddit 视频或帖子链接。');
      const origin=await chrome.tabs.get(tabId);
      const current=async()=>{
        const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
        const same=url=>{const at=redditLink(url);return !!at && (link.id?at.id===link.id:at.asset===link.asset && at.track===link.track);};
        return tab?.id===tabId && same(tab.url) && (!tab.pendingUrl || same(tab.pendingUrl));
      };
      if(msg.current && !await current())throw Error('帖子已切换，请重新打开视频口袋。');
      const file=await redditSource(link,tabId);
      await ensureEngine();
      if(file.documentId){
        const live=await redditPageSource(link.id,tabId);
        if(live?.documentId!==file.documentId || live?.url!==file.url)throw Error('帖子视频已变化，请重新选择。');
      }
      if(msg.current && !await current())throw Error('帖子已切换，请重新打开视频口袋。');
      const started=await engine('assemble',{...file,tabId,linkScope:origin.incognito?'private':'normal'});
      return {ok:true,accepted:true,jobId:started.assembly?.id};
    }
    case "BSKY_LINK_SAVE": {
      const post = blueskyPostLink(msg.page);
      if (!post) throw Error('请输入完整的 Bluesky 帖子链接。');
      const key = 'bsky|'+tabId+'|'+post.page;
      if (starting.has(key)) throw Error('这条帖子正在准备下载。');
      starting.add(key);
      try {
        const file = await resolveBlueskyPost(post.page);
        await ensureEngine();
        if (msg.current) {
          const [tab] = await chrome.tabs.query({active:true,lastFocusedWindow:true});
          if (tab?.id !== tabId || blueskyPostLink(tab.url)?.page !== post.page ||
              (tab.pendingUrl && blueskyPostLink(tab.pendingUrl)?.page !== post.page)) throw Error('当前帖子已切换，请重新打开视频口袋。');
        }
        const playback=file.kind==='hls';
        const tab=await chrome.tabs.get(tabId);
        const started = await engine('assemble',{tabId,kind:file.kind,url:file.url,title:file.title,
          linkScope:tab.incognito?'private':'normal',...(!playback && {original:{cid:file.cid,size:file.size,playlist:file.playlist}})});
        await syncBadge(tabId);
        return {ok:true,accepted:true,jobId:started.assembly?.id,playback};
      } catch (error) {
        await notice(tabId,error.message || 'Bluesky 视频下载失败。',true);
        throw error;
      } finally { starting.delete(key); }
    }
    case "STREAMABLE_LINK_SAVE": {
      const page=streamablePage(msg.page);
      if (!page) throw Error('请输入完整的 Streamable 视频链接。');
      const origin=await chrome.tabs.get(tabId);
      if(msg.current && (!origin.active || streamablePage(origin.url)!==page || (origin.pendingUrl && streamablePage(origin.pendingUrl)!==page)))
        throw Error('当前 Streamable 视频已切换，请重新打开面板。');
      const linkScope=origin.incognito?'private':'normal';
      const key='streamable|'+tabId+'|'+page;
      if (starting.has(key)) throw Error('这段视频正在下载。');
      starting.add(key);
      try {
        await ensureEngine();
        await notice(tabId,'正在下载 Streamable 视频。');
        return await engine('saveStreamable',{page,tabId,linkScope});
      } catch (error) {
        await notice(tabId,error.message || 'Streamable 视频下载失败。',true);
        throw error;
      } finally { starting.delete(key); }
    }
    case "PUBLIC_PAGE_ENGINE": await ensureEngine();return {ok:true};
    case "CCTV_LINK_SAVE": {
      const confirm=async()=>{
        if(!msg.current)return;
        const now=await currentCctvArticle(tabId,msg.proof?.page,msg.proof?.documentId);
        if(!sameCctvSelection(now,msg.proof) || (await getMedia(tabId,false)).protected)throw Error('当前节目已切换或播放器已启用保护，请重新打开视频口袋。');
      };
      await confirm();
      const f=await resolveCctvShare(msg.proof);
      if(!f)throw Error('没有确认到这期节目的完整标准播放版。请打开节目页，播放后点「保存视频」。');
      const tab=await chrome.tabs.get(tabId);
      if(f.kind==='mp4'){
        await confirm();
        const id=await browserDownload(tabId,f.url,f.title,'mp4',false,undefined,undefined,undefined,tab.incognito?'private':'normal');
        return {ok:true,accepted:true,id,file:true,message:'已开始保存央视提供的完整有声 MP4。'};
      }
      await ensureEngine();
      await confirm();
      const started=await engine('assemble',{tabId,kind:'hls',url:f.url,cctvPlaylist:f.lines,title:f.title+' · '+f.height+'p',linkScope:tab.incognito?'private':'normal'});
      await syncBadge(tabId);return {ok:true,accepted:true,jobId:started.assembly?.id,height:f.height,message:'正在保存央视提供的 '+f.height+'p 标准播放版。'};
    }
    case "TED_LINK_SAVE": {
      const f=tedFile(msg.page,msg.metadata);
      if(!f || f.url!==msg.url)throw Error('未能确认这场演讲的文件，请重新粘贴 TED 链接。');
      const tab=await chrome.tabs.get(tabId);
      const id=await browserDownload(tabId,f.url,f.title,'mp4',false,undefined,undefined,undefined,tab.incognito?'private':'normal');
      return {ok:true,accepted:true,id};
    }
    case "PEERTUBE_LINK_SAVE": {
      const f=await readPeer(msg.proof);
      if(f.url!==msg.url || f.size!==msg.size || f.audio!==msg.audio || ['url','size','duration'].some(k=>f.companion?.[k]!==msg.companion?.[k]))throw Error('视频文件已变化，请重新粘贴链接。');
      await ensureEngine();const tab=await chrome.tabs.get(tabId);
      const title=f.fallback?f.title.replace(/ - \d+×\d+$/,''):f.title;
      const r=await engine('assemble',{kind:'mp4',url:f.url,title,tabId,exactFile:true,peer:{size:f.size,audio:f.audio,companion:f.companion,fallback:f.fallback},linkScope:tab.incognito?'private':'normal'});
      await syncBadge(tabId);return {ok:true,accepted:true,jobId:r.assembly?.id};
    }
    case "MASTODON_LINK_SAVE": {
      const item=selectedMastodon(await readMastodon(msg.proof),msg);
      await ensureEngine();const tab=await chrome.tabs.get(tabId);
      const result=await engine('assemble',{url:item.url,title:item.title,kind:item.kind,tabId,exactFile:true,linkScope:tab.incognito?'private':'normal'});
      await syncBadge(tabId);return {ok:true,accepted:true,jobId:result.assembly?.id};
    }
    case "MEDIA_LINK_SAVE": {
      const file=mediaLink(msg.url,msg.declaredType);
      if (!file) throw Error('请输入完整的视频文件或播放列表链接。');
      const reddit=redditLink(file.url);
      if(reddit?.track && !msg.responseToken)return await startRedditTrack(tabId,reddit);
      const exactFile=!!msg.declaredPage || !!msg.giphyPage;
      if(msg.giphyPage && giphyGif(msg.giphyPage)?.url!==file.url)throw Error('GIPHY 动图编号与文件不一致。');
      if(msg.declaredPage && (!isFileKind(file.kind) || new URL(msg.declaredPage).origin!==new URL(file.url).origin))throw Error('网页视频的来源已变化。');
      if(typeof msg.title==='string' && msg.title.trim())file.title=msg.title.trim().slice(0,140);
      await ensureEngine();
      const tab=await chrome.tabs.get(tabId);
      const started=await engine('assemble',{...file,tabId,exactFile,responseToken:msg.responseToken,linkScope:tab.incognito ? 'private' : 'normal'});
      await syncBadge(tabId);
      return {ok:true,accepted:true,jobId:started.assembly?.id};
    }
    case "X_LINK_SAVE": {
      if(msg.preferHls || msg.retryOf!==undefined)throw Error('请查看原下载的进度。如需重试，请重新打开面板。');
      const key = 'public-x|' + tabId + '|' + msg.postId + '|' + (msg.mediaPostId ?? msg.postId) + '|' + msg.index;
      if (starting.has(key)) throw new Error('这段视频正在下载。');
      starting.add(key);
      try {
        if(msg.photoOrdinal!==undefined && !Number.isInteger(msg.requestedOrdinal))throw Error('请先选择这个帖子里要保存的视频。');
        const items = await readXPostLinkItems(msg.postId,msg.source,msg.requestedOrdinal ?? msg.pageOrdinal,true,undefined,msg.photoOrdinal);
        const item = items.find(i => i.postId === (msg.mediaPostId ?? msg.postId) && i.index === msg.index && i.mediaId === msg.mediaId && i.poster === msg.poster && i.promoRole===msg.promoRole);
        if (!item) throw new Error('可下载的视频已变化，请重新提交链接。');
        if (msg.requestedOrdinal === null && !item.onlyVideo) {
          throw Error('帖子中的视频数量已变化，请重新打开链接选取视频。');
        }
        if (msg.requestedOrdinal != null && (!item.videoOrder || item.index+1 !== msg.requestedOrdinal)) {
          throw Error('帖子中的媒体顺序已变化，请重新打开链接。');
        }
        const higher=await inspectXQuality(item);
        if ('pageOrdinal' in msg) {
          const [tab] = await chrome.tabs.query({active:true,lastFocusedWindow:true});
          const samePost = url => {
            const post = parseXUserLink(url);
            return post?.postId === msg.postId && post.ordinal === msg.pageOrdinal &&
              (post.photo?post.ordinal:undefined)===msg.photoOrdinal;
          };
          if (tab?.id !== tabId || !samePost(tab.url) || (tab.pendingUrl && !samePost(tab.pendingUrl))) {
            throw new Error('当前 X 帖子或视频已切换，请重新打开视频口袋。');
          }
        }
        return await downloadXItem(tabId,item,null,false,undefined,higher);
      } finally { starting.delete(key); }
    }
    case "MEDIA": {
      const [media, cards] = await Promise.all([checkedMedia(tabId, true), widgetPopupChoices(tabId)]);
      if (cards.length) {
        media.preferTabRecording = false;
        media.items.push(...cards);
        if (media.items.length > 1) media.items = media.items.map(item => ({...item, ambiguous:true}));
        media.hasVideo = true;
      }
      const result=popupMedia(media);
      if(!media.protected && msg.cctvPage)result.cctv=await currentCctvArticle(tabId,msg.cctvPage);
      return result;
    }
    case "STATUS": {
      const [state, tab] = await Promise.all([engineState(),chrome.tabs.get(tabId)]);
      const job=state.assembly;
      const scope=tab.incognito ? 'private' : 'normal';
      const visible=job && (!job.linkScope || job.linkScope===scope) && (!job.xScope || (job.xScope===scope && job.tabId===tabId));
      const notice=await getNotice(tabId,tab);
      const nativeProgress=!visible && !state.recording && await xPopupProgress(tabId,tab,notice).catch(()=>null);
      return {ok:true,recording:state.recording,assembly:visible?job:null,waiting:(state.waiting || []).filter(j=>j.tabId===tabId && j.xScope===scope),notice,...(nativeProgress && {nativeProgress})};
    }
    case "SAVE": return typeof msg.url === 'string' && msg.url.startsWith('vp-x-widget:')
      ? saveWidgetPopupChoice(tabId, msg.url) : save(tabId, msg.url);
    case "RECORD_PLAYER": {
      const media = await getMedia(tabId,true);
      const target = media.playerRecordTarget;
      if (media.protected || !target || target.key !== msg.target?.key || target.documentId !== msg.target?.documentId) {
        throw new Error("播放器已变化，请重新播放后刷新视频口袋。");
      }
      if (msg.fromStart === true && !target.canRewind) return {ok:false,code:'PLAYER_REWIND_UNAVAILABLE',error:'播放器无法回到开头，可以从现在开始录制。'};
      const result = await chrome.tabs.sendMessage(tabId, {type:"VP_START_PLAYER", key:target.key, videoOnly:msg.videoOnly === true, fromStart:msg.fromStart === true},
        {documentId:target.documentId}).catch(() => null);
      if (["PLAYER_VIDEO_ONLY_AVAILABLE","PLAYER_AUDIO_AVAILABLE","PLAYER_REWIND_UNAVAILABLE"].includes(result?.code)) {
        return {ok:false, error:result.error, code:result.code};
      }
      if (!result?.ok) throw new Error(result?.error || "播放器已关闭，请重新播放后再试。");
      return {ok:true};
    }
    case "RECORD": return record(tabId, msg.pixelRatio, msg.target);
    case "STOP": {
      const {recording} = await engineState();
      if (!recording || recording.captureId !== msg.captureId) return {ok:true};
      if (recording.mode !== "player") return engine("stop", {captureId: msg.captureId});
      const stopped = await chrome.tabs.sendMessage(recording.tabId,
        {type:"VP_STOP_PLAYER", captureId:recording.captureId}, {documentId:recording.documentId}).catch(() => null);
      if (stopped?.ok) return {ok:true};
      return endClosedPlayer(recording);
    }
    case "FINISH_LIVE":
    case "CANCEL_HLS":
    case "CANCEL_ASSEMBLY": {
      const {assembly:job,waiting=[]}=await engineState();
      if(msg.type==='CANCEL_ASSEMBLY' && waiting.some(j=>j.id===msg.jobId && j.tabId===tabId))return engine('cancelAssembly',{tabId,jobId:msg.jobId});
      if (!job || (msg.jobId && msg.jobId !== job.id)) return {ok:true};
      if(job.xScope && job.tabId!==tabId)return {ok:true};
      if (job.linkScope) {
        const tab=await chrome.tabs.get(tabId);
        if (job.linkScope !== (tab.incognito ? 'private' : 'normal')) throw Error('请在开始下载的浏览模式下操作。');
      }
      if (msg.type==='FINISH_LIVE') return engine('finishLive',{tabId:msg.ownerTabId,jobId:job.id});
      return engine('cancelAssembly',{jobId:job.id});
    }
    case "SHOW_FILE": {
      const latest = await getNotice(tabId);
      if (!Number.isInteger(latest?.id) || (msg.downloadId != null && msg.downloadId !== latest.id)) throw new Error("请打开浏览器的下载记录查看文件。");
      await chrome.downloads.show(latest.id);
      return {ok: true};
    }
    default: throw new Error("未知操作");
  }
}

function endClosedPlayer(recording) {
  return engine("playerEnd", {tabId:recording.tabId, documentId:recording.documentId,
    captureId:recording.captureId, note:"播放器已关闭，已保存完整收到的部分。"});
}

async function handlePlayerRecording(msg, sender) {
  const {documentId, frameId, tab} = sender;
  if (!documentId || !Number.isInteger(frameId) || !/^[a-f0-9]{32}$/.test(msg.captureId || "")) {
    throw new Error("播放器已切换，请重新录制。");
  }
  const owner = {captureId:msg.captureId, tabId:tab.id, documentId, frameId};
  if (msg.type === "PAGE_PLAYER_BEGIN") {
    await ensureEngine();
    const started = await engine("playerBegin", {...owner, title:String(msg.title || tab.title || "网页视频").slice(0,160)});
    await chrome.storage.session.remove(noticeKey(tab.id));
    return started;
  }
  if (msg.type === "PAGE_PLAYER_STARTED") {
    const result = await engine("playerStarted",owner);
    void syncBadge(tab.id);
    return result;
  }
  if (msg.type === "PAGE_PLAYER_CHUNK") {
    if (!Number.isSafeInteger(msg.index) || msg.index < 0 || typeof msg.base64 !== "string" || msg.base64.length > 262144) {
      throw new Error("录制分段无效，请重新开始。");
    }
    return engine("playerChunk", {...owner, index:msg.index, base64:msg.base64,
      endOfBlob:msg.endOfBlob === true, elapsedMs:msg.elapsedMs});
  }
  return engine("playerEnd", {...owner, elapsedMs:msg.elapsedMs, discard:msg.discard === true,
    note:typeof msg.note === "string" ? msg.note.slice(0,160) : undefined});
}

function xAssemblyOwner(owner,queueAsset,linkScope){
  // A pasted post has no page receipt or queue slot, but its public video
  // still has to be a finished attachment if the variant map is unavailable.
  if(!owner)return queueAsset?{vodOnly:true}:{};
  return {owner,documentId:owner.documentId,xReceipt:true,...(queueAsset && {xAsset:queueAsset,xScope:linkScope})};
}
async function beginXSegments({tabId,url,title,owner,linkScope,queueAsset,replayDuration}){
  await ensureEngine();
  const started=await engine('assemble',{kind:'hls',url,title,tabId,linkScope,...(replayDuration && {replayDuration}),...xAssemblyOwner(owner,queueAsset,linkScope)});
  if(!started.acceptedId)throw Error('分段任务没有启动。');
  return {jobId:started.acceptedId,queued:!!started.queued};
}
const startXSegments=recoveryStarter(chrome.storage.session,async request=>(await beginXSegments(request)).jobId);

async function downloadXItem(tabId,item,owner,preferHls=false,retryOf,higher,confirm){
  if(item.kind==='vmap'){
    // This card names only a catalog for each clip. Never hand the catalog
    // itself to downloads, even when neither official rendition is usable.
    if(!['cover','main'].includes(item.promoRole) || !item.pollMap || item.url!==item.pollMap)
      throw Error('无法确认这段视频的来源，请刷新帖子后重试。');
    await ensureEngine();
    const {file,hlsUrl}=await engine('promoVariants',{url:item.pollMap,mediaId:item.mediaId});
    if(!file && !hlsUrl)throw Error('X 暂时没有提供这段视频的下载文件，请稍后重试。');
    item=file?{...item,...file,kind:'mp4',hlsUrl}:{...item,kind:'hls',url:hlsUrl,hlsUrl};
    higher=file && !preferHls?await inspectXQuality(item):null;
  }else if(item.pollMap && item.kind==='hls' && !preferHls){
    try{
      await ensureEngine();
      const {file}=await engine('pollFile',{map:item.pollMap,id:item.mediaId});
      if(file){item={...item,...file,kind:'mp4'};higher=await inspectXQuality(item);}
    }catch{/* The same public card also declares its own HLS source. */}
  }
  const clipName=item.promoRole==='cover'?'封面片段':item.promoRole==='main'?'正文片段':item.mixedClipName || '第 '+(item.index+1)+' 段';
  const title=item.playbackTitle || 'X '+item.postId+' '+clipName;
  const xRecovery=item.hlsUrl?{tabId,url:item.hlsUrl,sourceUrl:item.url,title,owner,queueAsset:item.queueAsset,linkScope:(await chrome.tabs.get(tabId)).incognito?'private':'normal'}:null;
  const changed={ok:true,playerChanged:true,message:'帖子或视频已切换，请在想保存的画面上再点一次。'};
  if(preferHls || item.kind==='hls'){
    if(!xRecovery)throw Error('X 已不再提供这段视频的分段片源。请重新打开帖子。');
    if(confirm && !(await confirm())?.ok)return changed;
    const result=Number.isInteger(retryOf)?{jobId:await startXSegments(retryOf,xRecovery)}:await beginXSegments(xRecovery);
    return {ok:true,...result,message:result.queued?'已排队，前一条保存后会自动下载。':'已开始下载并合并分段，可以关闭面板。'};
  }
  if(higher){
    const available=await ensureEngine().then(()=>true,()=>false);
    if(available){
      if(confirm && !(await confirm())?.ok)return changed;
      const start=await chrome.runtime.sendMessage({to:'engine',action:'assemble',kind:'mp4',url:item.url,title,tabId,exactFile:true,xQuality:higher,linkScope:xRecovery.linkScope,...xAssemblyOwner(owner,xRecovery.queueAsset,xRecovery.linkScope)});
      if(start?.ok && start.acceptedId)return {ok:true,jobId:start.acceptedId,queued:!!start.queued,message:
        (start.queued?'已排队，将下载':'正在下载')+higher.width+'×'+higher.height+' 版本并合并声音，可以关闭面板。'};
      if(start?.ok!==false)throw Error('未能确认高清任务的状态，请查看插件下载进度。');
    }
    // The merge engine may be occupied. The normal MP4 can still download.
  }
  if(confirm && !(await confirm())?.ok)return changed;
  const warning=higher?'高清合并任务未能启动，已保存同一段的 '+item.width+'×'+item.height+' MP4。':undefined;
  const id=await browserDownload(tabId,item.url,title,'mp4',false,undefined,warning,owner || undefined,undefined,xRecovery);
  return {ok:true,id,width:item.width,height:item.height,message:'已开始下载'+clipName+(item.width && item.height?'（'+item.width+'×'+item.height+'）':'')+'。'};
}

async function handleXWidget(msg, sender) {
  const {tab, documentId, frameId} = sender;
  if (!documentId || !Number.isInteger(frameId) || !Number.isInteger(tab?.id)) throw new Error('这张 X 视频卡片已关闭。');
  if (msg.type === 'PAGE_X_WIDGET_LIST') {
    const items = await readXWidgetItems(sender.url, msg.source, msg.retry === true,undefined,true);
    return {ok:true, items:items.map(({index,mediaId,poster,label,detail,onlyVideo,mixedClipName,soleAttachment,soleDuration,linkedCover,pollVideo,textVideoCard,quoteId,promoRole,duration,renderedPost,renderedAuthor}) => ({index,mediaId,poster,label,detail,...(renderedPost && {renderedPost,renderedAuthor}),...(onlyVideo && {onlyVideo:true}),...(mixedClipName && {mixedClipName}),...(promoRole && {promoRole,duration}),...(quoteId && {quoteId}),...(soleAttachment && {soleAttachment:true}),...(soleDuration && {soleDuration}),...(linkedCover && {linkedCover:true}),...(pollVideo && {pollVideo:true}),...(textVideoCard && {textVideoCard:true})}))};
  }
  if (!Number.isSafeInteger(msg.index) || msg.index < 0 || (msg.quoteId!==undefined && (typeof msg.quoteId!=='string' || !/^\d{1,22}$/.test(msg.quoteId))) || !/^[0-9a-f]{32}$/.test(msg.attemptId || '') ||
      typeof msg.mediaId !== 'string' || typeof msg.poster !== 'string') throw new Error('请再点一次想下载的视频。');
  const lock = `${tab.id}|${documentId}|widget|${msg.quoteId || ''}|${msg.index}`;
  if (starting.has(lock)) throw new Error('这段视频正在核对中，请稍后再试。');
  starting.add(lock);
  try {
    const confirm = async () => {
      const current=await chrome.tabs.sendMessage(tab.id,{type:'VP_X_WIDGET_CONFIRM',index:msg.index,mediaId:msg.mediaId,
        poster:msg.poster,attemptId:msg.attemptId,...(msg.promoRole && {promoRole:msg.promoRole}),...(msg.quoteId && {quoteId:msg.quoteId})},{documentId}).catch(()=>null);
      if(!current?.ok)throw Error('视频卡片已切换，请在想下载的那一段上再点一次。');
      return current;
    };
    const items=await readOnXClick(()=>readXWidgetItems(sender.url,msg.source,true,undefined,typeof msg.renderedPost==='string'),confirm);
    const item=items.find(i=>i.renderedPost===msg.renderedPost && i.renderedAuthor===msg.renderedAuthor && i.quoteId===msg.quoteId && i.index===msg.index && i.mediaId===msg.mediaId && i.poster===msg.poster);
    if(!item || item.promoRole!==msg.promoRole || (msg.soleVideo && !item.onlyVideo) || (msg.soleAttachment && !item.soleAttachment) ||
       (msg.soleDuration!==undefined && (!msg.soleAttachment || msg.soleDuration!==item.soleDuration)) || (msg.pollVideo && !item.pollVideo) ||
       (msg.textVideoCard && !item.textVideoCard))throw Error('这段视频已变化，请刷新页面后重试。');
    const higher=await inspectXQuality(item);
    return await downloadXItem(tab.id,item,{documentId,attemptId:msg.attemptId},false,undefined,higher,confirm);
  } finally { starting.delete(lock); }
}

async function savePublicXCard(msg,sender,hasObservedFile=false,playingFile,scrolledOnly=false) {
  if(sender.frameId!==0 || !sender.documentId || !/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com(?:\/|$)/.test(sender.url || '') ||
      !/^\d{1,22}$/.test(msg.xPost || '') || !/^[0-9a-f]{32}$/.test(msg.attemptId || ''))return;
  const poster=widgetPoster(msg.poster);
  const numbered=Number.isInteger(msg.ordinal) && msg.ordinal>=1 && msg.ordinal<=4;
  const stalled=msg.type==='PAGE_X_STALLED_POST';
  // A finite post attachment may omit its duration. Supplying its asset to
  // the HLS engine requires an ended VOD playlist before any file is saved.
  function bindPostHls(item,asset){
    if(!item?.hlsUrl)return item;
    if(new URL(item.hlsUrl).pathname.startsWith('/'+asset+'/'))return {...item,queueAsset:asset};
    return item.kind==='hls'?null:{...item,hlsUrl:undefined,queueAsset:''};
  }
  if(stalled && msg.bareSearch===true){
    const miss={ok:false,noMatchingXFile:true,error:'搜索结果里没有能唯一对应这条帖子的视频文件，未开始下载。'};
    if(msg.viewerPage!==undefined)return miss;
    let local=await currentSearchItem(chrome,sender,msg);
    const owner={documentId:sender.documentId,attemptId:msg.attemptId};
    const check=()=>chrome.tabs.sendMessage(sender.tab.id,{type:'VP_CONFIRM_X_STALLED',bareSearch:true,
      xPost:msg.xPost,attemptId:msg.attemptId,ordinal:msg.ordinal,poster:''},{documentId:sender.documentId}).catch(()=>null);
    const changed={ok:true,playerChanged:true,message:'帖子已切换，请在想保存的视频上再点一次。'};
    let confirmed=()=>confirmSearchQuote(chrome,sender,msg,local,check);
    if(!local){
      const evidence=()=>searchLookupEvidence(chrome,sender,msg),initial=await evidence();
      if(!initial)return miss;
      const receipt=lookupReceipt(initial),unchanged=async()=>receipt.accept(await evidence());let fromPublic=false;
      if(!(await check())?.ok)return changed;
      try{
        await ensureEngine();
        const result=await engine('publicXSource',{postId:msg.xPost,recoverCover:true});
        if(!(await check())?.ok)return changed;
        if(!await unchanged())local=await currentSearchItem(chrome,sender,msg);
        else if(result.source){
          local=await readOnXClick(()=>readMissingSearchVideo(msg.xPost,result.source,msg.ordinal,receipt.hint.type),
            async()=>({ok:await unchanged() && !!(await check())?.ok}));
          fromPublic=!!local;
        }
        else if(result.temporary)return {ok:false,temporary:true,error:'X 暂时未返回这条帖子的视频，请稍后重试。'};
      }catch(error){
        if(!(await check())?.ok)return changed;
        local=await currentSearchItem(chrome,sender,msg);
        if(!local)return error?.temporary || Number.isFinite(error?.retryMs)?
          {ok:false,temporary:true,error:'X 暂时未返回这条帖子的视频，请稍后重试。'}:miss;
      }
      local??=await currentSearchItem(chrome,sender,msg);
      const asset=widgetPoster(local?.poster)?.asset;
      if(!asset || !matchesLookupItem(receipt.hint,local) || !(local=bindPostHls(local,asset)))return miss;
      confirmed=()=>receipt.confirm(fromPublic,evidence,local,check,hint=>confirmSearchQuote(chrome,sender,msg,local,check,hint));
    }
    if(!(await check())?.ok)return changed;
    const started=await downloadXItem(sender.tab.id,local,owner,false,undefined,await inspectXQuality(local),confirmed);
    return Number.isInteger(started?.id) || started?.jobId?{...started,stalledAsset:widgetPoster(local.poster).asset}:started;
  }
  if(stalled && msg.viewerPage!==undefined){
    const link=parseXPostLink(msg.viewerPage);
    if(!numbered || msg.poster!=='' || msg.declaredSrc!=null || link?.postId!==msg.xPost ||
      link.ordinal!==msg.ordinal || !msg.viewerPage.startsWith(new URL(sender.url).origin+'/'))return;
    const tabId=sender.tab.id,owner={documentId:sender.documentId,attemptId:msg.attemptId};
    const confirm=async()=>{
      const r=await chrome.tabs.sendMessage(tabId,{type:'VP_CONFIRM_X_STALLED',xPost:msg.xPost,ordinal:msg.ordinal,
        attemptId:msg.attemptId,poster:'',viewerPage:msg.viewerPage},{documentId:sender.documentId}).catch(()=>null);
      return {ok:r?.ok===true && Object.keys(r).length===1};
    };
    const changed={ok:true,playerChanged:true,message:'不能确认还是刚点的画面，请在想保存的视频上重新点选。'};
    if(!(await confirm()).ok)return changed;
    let item;
    try{
      await ensureEngine();
      const {source}=await engine('publicXSource',{postId:msg.xPost,stalled:true});
      if(!source)return;
      item=await readOnXClick(()=>readXNumberedCard(msg.xPost,source,msg.ordinal,''),confirm);
    }catch(error){
      if(!(await confirm()).ok)return changed;
      if(error?.temporary===true || Number.isFinite(error?.retryMs))return {ok:false,temporary:true,error:'X 暂时没有返回视频信息，请稍后再点下载。'};
      // This lookup has not submitted a transfer. Keep errors after the
      // download call outside this catch, since their outcome may be unknown.
      return {ok:false,noMatchingXFile:true,error:'无法从原帖确认这段视频的文件。请播放后再点下载。'};
    }
    if(!item || item.postId!==msg.xPost || item.index!==msg.ordinal-1 || !item.videoOrder || item.parentPostId)return;
    const asset=widgetPoster(item.poster)?.asset;
    if(!asset)return;
    item=bindPostHls(item,asset);if(!item)return;
    const result=await downloadXItem(tabId,item,owner,false,undefined,await inspectXQuality(item),confirm);
    return Number.isInteger(result?.id) || result?.jobId?{...result,stalledAsset:asset}:result;
  }
  const declared=stalled && msg.declaredSrc!=null;
  const searchOnly=declared && !xDeclaredSource(msg.declaredSrc,msg.poster);
  if(searchOnly && !(msg.searchList===true && searchDeclaration(msg.declaredSrc,msg.poster)))return;
  const declaredFile=declared && xPlayedCoverFile(msg.declaredSrc,msg.poster);
  if(stalled && (!poster?.asset || (msg.ordinal!=null && !numbered)))return;
  const sole=!stalled && msg.type!=='PAGE_X_FEED_COVER' && msg.solePlayer===true && msg.poster==='';
  if(!poster && !sole && !(numbered && msg.poster===''))return;
  const tabId=sender.tab.id;
  const pausedWait=msg.waitedX===true && msg.waitedPaused===true &&
    (msg.type==='PAGE_SAVE' || msg.type==='PAGE_SAVE_CURRENT');
  let stalledOffscreen=false,coverMounted=false;
  const confirm=()=>chrome.tabs.sendMessage(tabId,{type:stalled?'VP_CONFIRM_X_STALLED':msg.type==='PAGE_X_FEED_COVER'?'VP_CONFIRM_X_COVER':'VP_CONFIRM_PLAYER',xPost:msg.xPost,
    attemptId:msg.attemptId,playerSrc:msg.playerSrc,poster:msg.poster,ordinal:msg.ordinal,...(msg.searchFile && {searchFile:true}),...(msg.quoteParent && {quoteParent:msg.quoteParent}),...(declared && {declaredSrc:msg.declaredSrc}),...(sole && {solePlayer:true})},{documentId:sender.documentId})
    .then(r=>{
      if(msg.type==='PAGE_X_FEED_COVER'){
        if(r?.mountedPlayer===true){
          if(r.ok!==false || Object.keys(r).length!==2)return {ok:false};
          coverMounted=true;
        }else if(!r?.ok && !r?.scrolledAway)return {ok:false};
        return coverMounted?{ok:false,mountedPlayer:true}:r;
      }
      if(!stalled && !pausedWait)return r;
      if(r?.scrolledStalled===true){
        if(r.ok!==false || Object.keys(r).length!==2)return {ok:false};
        stalledOffscreen=true;
      }else{
        if(!r?.ok)return {ok:false};
        if(declared && (r.declared!==msg.declaredSrc || r.played))return {ok:false};
        if(stalled && !declared && (r.declared || r.played && !xPlayedCoverFile(r.played,msg.poster)))return {ok:false};
      }
      // Once this click leaves the screen, it can finish only from official
      // post metadata, even if the same player later comes back into view.
      return stalledOffscreen?{ok:false,scrolledStalled:true}:r;
    }).catch(()=>null);
  const changed={ok:true,playerChanged:true,message:'帖子或视频已切换，请在想保存的画面上再点一次。'};
  // After scrolling, only the original public attachment or the exact
  // file or verified playlist bound to this player at click time may be saved.
  const removed=r=>!!poster?.asset && (stalled || pausedWait?r?.scrolledStalled===true:
    msg.type==='PAGE_X_FEED_COVER'?r?.scrolledAway===true || r?.mountedPlayer===true:r?.scrolledPlayer===true);
  const lookupConfirm=async()=>{const r=await confirm();return {ok:!!r?.ok || removed(r)};};
  const first=await confirm();if((scrolledOnly || !first?.ok) && !removed(first))return changed;
  if(msg.searchList===true && !msg.searchFile && (!scrolledOnly || msg.quoteParent) && (first?.ok || (declared && first?.scrolledStalled===true) || (msg.quoteParent && removed(first)))){
    const local=await currentSearchItem(chrome,sender,msg);
    if(local){
      const started=await downloadXItem(tabId,local,{documentId:sender.documentId,attemptId:msg.attemptId},false,undefined,
        await inspectXQuality(local),msg.quoteParent?()=>confirmSearchQuote(chrome,sender,msg,local,lookupConfirm):lookupConfirm);
      return stalled && (Number.isInteger(started?.id)||started?.jobId)?{...started,stalledAsset:poster.asset}:started;
    }
  }
  if(msg.quoteParent)return {ok:false,noMatchingXFile:true,error:'无法确认这条引用帖子的视频来源，未开始下载。'};
  if(searchOnly)return;
  const preview=msg.type==='PAGE_X_FEED_COVER' && xPlayedCoverFile(first.played,msg.poster);
  const stream=msg.type==='PAGE_X_FEED_COVER' && xPlayedCoverHls(first.played,msg.poster);
  const direct=playingFile && msg.type==='PAGE_SAVE' && msg.url===msg.playerSrc && msg.url===playingFile.url && xPlaybackFile(msg.url,msg.poster);
  const mse=msg.type==='PAGE_SAVE_CURRENT' && poster?.asset && msg.playerSrc?.startsWith('blob:'+new URL(sender.url).origin+'/');
  let item,official,temporary=false,usePreview=false,unavailableRead=false,widgetReadable=false;
  try {
    await ensureEngine();
    // A preload=none player may never start. Give its public widget the same
    // cold-start window as a pasted post link.
    const {source,temporary:unavailable,widgetReadable:readable}=await engine('publicXSource',{postId:msg.xPost,hasObservedFile,...(stalled && !declared && {stalled:true}),
      ...(declaredFile && {checkDeclaredFile:true}),...((preview || stream || direct || mse) && {recoverCover:true})});
    widgetReadable=readable===true;
    if(unavailable===true)temporary=!declared;
    else item=await readOnXClick(()=>sole && !numbered?readXSolePlayerVideo(msg.xPost,source):
      numbered?readXNumberedCard(msg.xPost,source,msg.ordinal,msg.poster):readXCardVideo(msg.xPost,source,msg.poster),lookupConfirm,
      msg.type==='PAGE_X_FEED_COVER' && first.ok && !preview && !stream && (async show=>{
        const r=await chrome.tabs.sendMessage(tabId,{type:'VP_CONFIRM_X_COVER',waitingCover:show?'begin':'end',xPost:msg.xPost,
          poster:msg.poster,ordinal:msg.ordinal,attemptId:msg.attemptId},{documentId:sender.documentId}).catch(()=>null);
        return r?.waitingCover===true && Object.keys(r).length===1;
      }));
    if(stalled && item){
      if(widgetPoster(item.poster)?.key!==poster.key)item=null;
      else if(declared && new URL(msg.declaredSrc).pathname.endsWith('.m3u8') &&
          (!item.hlsUrl || !xDeclaredSource(item.hlsUrl,msg.poster) || new URL(item.hlsUrl).pathname!==new URL(msg.declaredSrc).pathname))item=null;
      else item=bindPostHls(item,poster.asset);
    }else if(msg.type==='PAGE_X_FEED_COVER' && poster?.asset){
      item=bindPostHls(item,poster.asset);
    }
    official=item;
    if(!removed(first))item=withXPlaybackFile(item,playingFile);
    if(item && item.kind!=='hls' && preview && !preview.animated && preview.pixels>item.width*item.height && xPlaybackFile(item.url,msg.poster)){
      item=withXPlaybackFile(item,preview);usePreview=true;
    }
  } catch(e){temporary=e.temporary===true;unavailableRead=temporary || Number.isFinite(e.retryMs);}
  if(!item && preview && temporary){
    const last=await confirm();
    if(!last?.ok || last.played!==preview.url)return changed;
    const title='X '+msg.xPost+(numbered?' 附件 '+msg.ordinal:' · '+poster.asset.split('/')[1]);
    const id=await browserDownload(tabId,preview.url,title,'mp4',false,undefined,undefined,{documentId:sender.documentId,attemptId:msg.attemptId});
    if(preview.animated)return {ok:true,id,message:'已开始保存这张卡片播放过的动图 MP4。'};
    return {ok:true,id,width:preview.width,height:preview.height,message:'已开始下载这张卡片播放过的 '+preview.width+'×'+preview.height+' MP4。'};
  }
  if(!item && stream && temporary){
    const match=await engine('matchManifest',{kind:'hls',...stream,anonymous:true});
    if(match.matched){
      const last=await confirm(),current=xPlayedCoverHls(last?.played,msg.poster);
      if(!last?.ok || current?.url!==stream.url || current.duration!==stream.duration ||
         JSON.stringify(current.evidence)!==JSON.stringify(stream.evidence))return changed;
      const saved=await beginXSegments({tabId,url:stream.url,title:'X '+msg.xPost+' · '+stream.asset.split('/')[1],
        queueAsset:stream.asset,owner:{documentId:sender.documentId,attemptId:msg.attemptId},linkScope:sender.tab.incognito?'private':'normal'});
      return {ok:true,...saved,message:saved.queued?'已排队，前一条保存后会自动下载。':'正在保存这张卡片播放过的分段视频。'};
    }
  }
  if(!item){
    const last=await confirm();
    if(declaredFile && widgetReadable && temporary && last?.ok){
      const scope=sender.tab.incognito?'private':'normal',owner={documentId:sender.documentId,attemptId:msg.attemptId};
      // No public rendition list. Validate the exact bytes of the selected
      // source anonymously before creating any browser download.
      const result=await engine('assemble',{tabId,title:'X '+msg.xPost+' · '+poster.asset.split('/')[1],
        kind:'mp4',url:declaredFile.url,exactFile:true,xDeclaredPoster:msg.poster,linkScope:scope,...xAssemblyOwner(owner,poster.asset,scope)});
      if(!result.acceptedId)throw Error('未能确认文件检查任务，请查看视频口袋。');
      return {ok:true,jobId:result.acceptedId,queued:!!result.queued,stalledAsset:poster.asset,
        message:result.queued?'已排队，将检查并保存这段 MP4。':'正在检查画面中的 MP4，文件完整后会自动保存。'};
    }
    if(stalled && !declared && temporary && last?.ok && last.played){
      const file=xPlayedCoverFile(last.played,msg.poster);
      const final=await confirm();
      if(!file || !final?.ok || final.played!==file.url)return changed;
      const title='X '+msg.xPost+(numbered?' 附件 '+msg.ordinal:' · '+poster.asset.split('/')[1]);
      const warning='原帖信息暂时不可用，已选用这段视频当前播放的 MP4。';
      const id=await browserDownload(tabId,file.url,title,'mp4',false,undefined,warning,{documentId:sender.documentId,attemptId:msg.attemptId});
      return {ok:true,id,stalledAsset:poster.asset,message:warning};
    }
    const played=temporary && mse && removed(last) && xPlayedCoverHls(last.played,msg.poster);
    if(played){
      const match=await engine('matchManifest',{kind:'hls',...played,anonymous:true,xPlaybackStart:true});
      if(!match.matched || match.protected || match.incompatible)return changed;
      const final=await confirm(),again=removed(final) && xPlayedCoverHls(final.played,msg.poster);
      if(!again || again.url!==played.url || again.duration!==played.duration || JSON.stringify(again.evidence)!==JSON.stringify(played.evidence))return changed;
      const saved=await beginXSegments({tabId,url:played.url,title:'X '+msg.xPost+' · '+played.asset.split('/')[1],
        queueAsset:played.asset,owner:{documentId:sender.documentId,attemptId:msg.attemptId},linkScope:sender.tab.incognito?'private':'normal'});
      return {ok:true,...saved,message:saved.queued?'已排队，前一条保存后会自动下载。':'正在保存刚才播放的分段视频。'};
    }
    if(temporary && direct && !pausedWait && removed(last)){
      const size=direct.width+'×'+direct.height,title='X '+msg.xPost+(numbered?' 附件 '+msg.ordinal:'');
      const id=await browserDownload(tabId,direct.url,title,'mp4',false,undefined,'帖子信息暂时不可用，保存的是刚才播放的 '+size+' MP4。',
        {documentId:sender.documentId,attemptId:msg.attemptId});
      return {ok:true,id,width:direct.width,height:direct.height,message:'正在保存刚才播放的 '+size+' MP4。'};
    }
    if(msg.type==='PAGE_X_FEED_COVER' && temporary && unavailableRead && last?.mountedPlayer===true){
      // A mount alone is enough only for an official metadata match. For a
      // temporary read failure, require this same click's actual new playback.
      const read=async()=>{
        const r=await chrome.tabs.sendMessage(tabId,{type:'VP_CONFIRM_X_COVER',mountedFile:true,
          xPost:msg.xPost,poster:msg.poster,ordinal:msg.ordinal,attemptId:msg.attemptId},{documentId:sender.documentId}).catch(()=>null);
        return r && Object.keys(r).length===1 && xPlayedCoverFile(r.mountedFile,msg.poster);
      };
      const file=await read();
      if(file && (await read())?.url===file.url){
        const title='X '+msg.xPost+(numbered?' 附件 '+msg.ordinal:' · '+poster.asset.split('/')[1]);
        const warning='原帖信息暂时不可用，已选用这段视频当前播放的 MP4。';
        const id=await browserDownload(tabId,file.url,title,'mp4',false,undefined,warning,{documentId:sender.documentId,attemptId:msg.attemptId});
        return {ok:true,id,...(!file.animated && {width:file.width,height:file.height}),message:warning};
      }
    }
    if(!last?.ok)return changed;
    if(msg.type==='PAGE_X_FEED_COVER' && unavailableRead)return {ok:false,temporary:true,error:'X 暂时没有返回视频信息，稍后可以直接点「重试下载」。'};
    return;
  }
  const owner={documentId:sender.documentId,attemptId:msg.attemptId};
  let higherPlaying;
  if(stalled && !declared && item.kind!=='hls' && item.width>0 && item.height>0){
    const current=await confirm();
    if(!current?.ok && !removed(current))return changed;
    const file=current?.ok && current.played && xPlaybackFile(current.played,msg.poster);
    if(file && file.pixels>item.width*item.height && xPlaybackFile(item.url,msg.poster)){
      item=withXPlaybackFile(item,file);higherPlaying=file.url;
    }
  }
  const confirmFile=async()=>{
    const current=await confirm();
    if(higherPlaying)return {ok:!!current?.ok && current.played===higherPlaying};
    if(usePreview)return {ok:!!current?.ok && current.played===preview.url};
    const fromPost=official?.postId===msg.xPost || (!coverMounted && !stalled && !pausedWait && !numbered && official?.parentPostId===msg.xPost);
    return {ok:!!current?.ok || (removed(current) && item.url===official?.url && fromPost &&
      widgetPoster(item.poster)?.key===poster.key && (!numbered || item.index===msg.ordinal-1))};
  };
  let result=await downloadXItem(tabId,item,owner,false,undefined,await inspectXQuality(item),confirmFile);
  if(result?.playerChanged && official && official.url!==item.url && removed(await confirm()) && (!usePreview || coverMounted)){
    item=official;higherPlaying=undefined;usePreview=false;
    result=await downloadXItem(tabId,item,owner,false,undefined,await inspectXQuality(item),confirmFile);
  }
  if(stalled && (Number.isInteger(result?.id) || result?.jobId))return {...result,stalledAsset:poster.asset};
  return result;
}

async function saveEndedXReplay(msg,sender){
  if(sender.frameId!==0 || !sender.documentId || !/^https:\/\/x\.com\/i\/broadcasts\/[A-Za-z0-9]{13}\/?(?:[?#]|$)/.test(sender.url) ||
     !/^[a-f0-9]{32}$/.test(msg.attemptId || ''))return null;
  const tabId=sender.tab.id,documentId=sender.documentId,playerSrc=msg.playerSrc || msg.url;
  const read=async()=>{
    const rows=await chrome.scripting.executeScript({target:{tabId,documentIds:[documentId]},func:readReplayPage}).catch(()=>[]);
    return rows.length===1 && publicReplaySource(sender.url,rows[0].result);
  };
  const replay=await read();if(!replay)return null;
  const confirm=async()=>{
    const result=await chrome.tabs.sendMessage(tabId,{type:'VP_CONFIRM_PLAYER',attemptId:msg.attemptId,playerSrc,
      replay,page:sender.url},{documentId}).catch(()=>null);
    return result?.ok && (playerSrc===replay.url || sameReplayPoster(replay.poster,result.poster));
  };
  if(!await confirm())return null;
  await ensureEngine();
  const latest=await read();
  if(!latest || latest.url!==replay.url || latest.duration!==replay.duration || (latest.poster!==replay.poster && !sameReplayPoster(replay.poster,latest.poster)) || !await confirm())
    return {ok:true,playerChanged:true,message:'回放已切换，请在想保存的视频上再点一次。'};
  const job=await beginXSegments({tabId,url:replay.url,title:'X 回放 '+replay.id,owner:{documentId,attemptId:msg.attemptId},
    linkScope:sender.tab.incognito?'private':'normal',queueAsset:'broadcast/'+replay.id,replayDuration:replay.duration});
  return {ok:true,...job,message:job.queued?'这场回放已加入下载队列。':'正在下载这场回放。'};
}

async function xPopupProgress(tabId,tab,notice){
  if(!isXPlayerFrame(tab.url) || !Number.isInteger(notice?.id) || notice.failed || (notice.tabId!=null && notice.tabId!==tabId))return;
  const key=taskKey(notice.id),task=(await chrome.storage.session.get(key))[key];
  if(!task?.xNativeFile || task.tabId!==tabId || task.rejectedType || !task.owner?.documentId)return;
  const [frame,files]=await Promise.all([chrome.webNavigation.getFrame({tabId,frameId:0}),chrome.downloads.search({id:notice.id})]);
  const file=files[0];
  if(frame?.documentId!==task.owner.documentId || frame.url!==tab.url || (frame.documentLifecycle && frame.documentLifecycle!=='active') ||
      file?.state!=='in_progress' || file.byExtensionId!==chrome.runtime.id || !!file.incognito!==!!tab.incognito ||
      (file.danger && file.danger!=='safe' && file.danger!=='accepted') || /^(?:text\/html|application\/(?:json|xhtml\+xml))\b/i.test(file.mime || ''))return;
  return xTransferProgress(file);
}
function xTransferProgress(file){
  const valid=n=>Number.isSafeInteger(n) && n>=0;
  const size=n=>{
    if(n<1000)return n+' 字节';
    const i=n<1e6?1:n<1e9?2:n<1e12?3:4;
    return Number((n/1000**i).toFixed(1))+' '+['','KB','MB','GB','TB'][i];
  };
  const done=file.bytesReceived,total=file.totalBytes,paused=file.paused===true;
  if(!valid(done))return paused?'下载已暂停':'正在下载';
  if(!done && !paused)return '正在等待视频数据';
  const known=valid(total) && total>0 && done<=total;
  return (paused?'已暂停 · 已下载 ':'已下载 ')+size(done)+(known?' / '+size(total)+'（'+Math.floor(100*done/total)+'%）':'');
}
async function xRecoveryFileStatus(msg,sender){
  const tabId=sender.tab.id,scope=sender.tab.incognito?'private':'normal',id=msg.downloadId;
  const jobId=await startXSegments.forClick(id,tabId,scope,sender.documentId,msg.attemptId);
  if(!jobId)return {ok:true};
  const {assembly,waiting=[]}=await engineState(); // Does not create an offscreen document.
  const job=[assembly,...waiting].find(j=>j?.id===jobId && j.tabId===tabId && j.documentId===sender.documentId &&
    j.kind==='hls' && j.linkScope===scope);
  if(job && !job.canceling){
    const queued=job.phase==='queued';
    return {ok:true,active:true,id,jobId,queued,message:queued?'这条视频已排队，稍后会自动保存。':'正在用这条视频的分段片源继续下载。'};
  }
  // After assembly completes, the same file can still be writing to Downloads.
  // Match the extension blob and its original receipt before reporting it.
  const prefix='blob:'+chrome.runtime.getURL('');
  const rows=await chrome.downloads.search({state:'in_progress',urlRegex:'^'+prefix});
  for(const row of rows){
    if(row.byExtensionId!==chrome.runtime.id || !row.url?.startsWith(prefix) || !!row.incognito!==!!sender.tab.incognito)continue;
    const key=taskKey(row.id),task=(await chrome.storage.session.get(key))[key];
    if(task?.xAssembled && task.blob===row.url && task.jobId===jobId && task.tabId===tabId && task.linkScope===scope &&
      task.owner?.documentId===sender.documentId && task.owner.attemptId===msg.attemptId)
      return {ok:true,active:true,id,jobId,paused:!!row.paused,message:row.paused?'这条视频的文件保存已暂停。':'这条视频正在保存到下载文件夹。'};
  }
  return {ok:true};
}

async function xNativeFileStatus(msg,sender,advance=true){
  const tabId = sender.tab.id, observe=msg.type==='PAGE_X_FILE_PROGRESS';
  if(!isXPlayerFrame(sender.url) || !sender.documentId || !Number.isSafeInteger(msg.downloadId) || msg.downloadId<0 ||
     !/^[0-9a-f]{32}$/.test(msg.attemptId || ''))return {ok:false};
  const owns=t=>t?.xNativeFile && t.tabId===tabId && t.owner?.documentId===sender.documentId && t.owner.attemptId===msg.attemptId;
  const key=taskKey(msg.downloadId),original=(await chrome.storage.session.get(key))[key];
  const next=original?.xNextFile,id=Number.isInteger(next)?next:msg.downloadId;
  const task=id===msg.downloadId?original:(await chrome.storage.session.get(taskKey(id)))[taskKey(id)];
  if(!task && !Number.isInteger(next))return xRecoveryFileStatus(msg,sender);
  if(!owns(task) || (id!==msg.downloadId && task.xReplaces!==msg.downloadId))return {ok:true};
  const [file]=await chrome.downloads.search({id});
  if(file?.byExtensionId!==chrome.runtime.id || !!file.incognito!==!!sender.tab.incognito ||
      (task.xRecovery && task.xRecovery.linkScope!==(sender.tab.incognito?'private':'normal')))return {ok:true};
  const action=xRecoveryAction(task,file,chrome.runtime.id),pending=startingXFiles.get(id);
  const wrongType=/^(?:text\/html|application\/(?:json|xhtml\+xml))\b/i.test(file.mime || '');
  if(observe){
    if((wrongType && action!=='check-missing') || task.rejectedType || (file.danger && file.danger!=='safe' && file.danger!=='accepted'))return {ok:true};
    if(file.state==='in_progress')return {ok:true,active:true,id,paused:!!file.paused,progressLabel:xTransferProgress(file)};
    if(action || (owns(pending) && xRecoveryAction(pending,file)))return {ok:true,active:true,id,progressLabel:'下载中断，正在等待恢复'};
    return {ok:true};
  }
  if(!/^(?:text\/html|application\/(?:json|xhtml\+xml))\b/i.test(file.mime || '') &&
      (action==='resume' || (owns(pending) && xRecoveryAction(pending,file)))){
    if(!finishing.has(id))void finishDownload(id).catch(console.error);
    return {ok:true,active:true,id,message:'正在恢复这条视频的下载。'};
  }
  if(advance && (action==='segments' || action==='restart' || action==='check-missing')){
    await finishDownload(id);
    // Resolve the actual successor once: it may be a native record, an HLS
    // job, or no task if the user canceled or recovery did not start.
    return xNativeFileStatus(msg,sender,false);
  }
  if(file.state!=='in_progress')return {ok:true};
  return {ok:true,active:true,id,paused:!!file.paused,message:file.paused?'这条视频的下载已暂停，可在浏览器下载记录里继续。':'这条视频正在下载。'};
}
async function handlePage(msg, sender) {
  const tabId=sender.tab.id;
  if(msg.type==='PAGE_X_TEXT_CARD_INFO' || msg.type==='PAGE_X_TEXT_CARD_SAVE')return handleXTextCard(msg,sender);
  if(msg.type==='PAGE_X_FILE_STATUS' || msg.type==='PAGE_X_FILE_PROGRESS'){
    const result=await xNativeFileStatus(msg,sender);
    // A recovered HLS transfer has no trustworthy native MP4 byte total.
    if(msg.type==='PAGE_X_FILE_PROGRESS' && result.active && !result.progressLabel)result.progressLabel=result.message;
    return result;
  }
  if(msg.type==='PAGE_SAVE' || msg.type==='PAGE_SAVE_CURRENT'){
    if(msg.waitedX && (sender.frameId!==0 || !isXPlayerFrame(sender.url) || !/^\d{1,22}$/.test(msg.xPost || '') ||
        !widgetPoster(msg.poster)?.asset || (msg.type==='PAGE_SAVE' ? !xPlayedCoverFile(msg.url,msg.poster) :
        !msg.playerSrc?.startsWith('blob:'+new URL(sender.url).origin+'/')))){
      return {ok:false,error:'新加载的视频和刚点的封面不一致，请重新点选。'};
    }
    const replay=await saveEndedXReplay(msg,sender);if(replay)return replay;
    const source=msg.type==='PAGE_SAVE'?msg.url:msg.playerSrc,p=vimeoPlayback(source);
    if(p && sender.documentId && /^[0-9a-f]{32}$/.test(msg.attemptId || '')){
      const confirm=()=>chrome.tabs.sendMessage(tabId,{type:'VP_CONFIRM_PLAYER',playerSrc:source,attemptId:msg.attemptId,vimeoId:p.id,explicit:true},{documentId:sender.documentId}).catch(()=>null);
      const stale={ok:true,playerChanged:true,message:'播放器或下载链接已变化，请重新点选。'};
      const first=await confirm();
      if(!first?.ok)return stale;
      const file=publisherVimeoFile(source,first.links);
      if(file){
        await ensureEngine();
        const last=await confirm();if(!last?.ok || publisherVimeoFile(source,last.links)?.url!==file.url)return stale;
        const title=(last.title || 'Vimeo '+p.id)+' · '+file.height+'p';
        // The published Vimeo download endpoint redirects to the actual CDN file.
        const started=await engine('assemble',{tabId,kind:'mp4',title,url:file.url,linkScope:sender.tab.incognito?'private':'normal',
          documentId:sender.documentId,frameId:sender.frameId,owner:{documentId:sender.documentId,attemptId:msg.attemptId}});
        await syncBadge(tabId);return {ok:true,jobId:started.assembly?.id,message:'正在保存发布者提供的 '+file.height+'p MP4。'};
      }
    }
  }
  if(msg.type==='PAGE_X_STALLED_POST' || msg.type==='PAGE_X_FEED_COVER'){
    const reply=(await savePublicXCard(msg,sender)) || {ok:false,noMatchingXFile:true,error:msg.type==='PAGE_X_STALLED_POST'?
      '视频还没加载好，原帖也暂时没有可确认的文件。请播放后再点下载。':'没有匹配到这张封面的视频。'};
    return reply;
  }
  if (msg.type === 'PAGE_X_WIDGET_LIST' || msg.type === 'PAGE_X_WIDGET_SAVE') return handleXWidget(msg, sender);
  if (msg.type.startsWith("PAGE_PLAYER_")) return handlePlayerRecording(msg,sender);
  if (msg.type === "PAGE_JOB" || msg.type === "PAGE_FINISH_LIVE") {
    if (typeof msg.jobId !== "string" || !msg.jobId) return {ok:false, error:"这次保存已结束"};
    const state = await engineState();
    const assembly = state.assembly?.id===msg.jobId ? state.assembly : (state.waiting || []).find(j=>j.id===msg.jobId);
    if (!assembly || assembly.tabId !== tabId || assembly.id !== msg.jobId || assembly.documentId !== sender.documentId) {
      const latest = await getNotice(tabId);
      return {ok:true, message: latest?.jobId === msg.jobId ? latest.message : ""};
    }
    if (msg.type === "PAGE_FINISH_LIVE") {
      if (assembly.phase==='queued') return {ok:true};
      await engine("finishLive", {tabId, jobId: assembly.id, sourceClosed: !!msg.sourceClosed});
      return {ok:true};
    }
    const {live, phase, done, total} = assembly;
    return {ok:true, job:{live, phase, done, total}};
  }
  if (msg.type === "PAGE_RECORD_END") {
    if (typeof msg.captureId === "string" && sender.documentId && await engineExists()) {
      await engine("stop", {tabId, captureId: msg.captureId, documentId: sender.documentId});
    }
    return {ok: true};
  }
  if (msg.type === "PAGE_SAVE") {
    if (!isXPlayerFrame(sender.url)) return save(tabId, msg.url, undefined, sender,msg.attemptId);
    const {documentId, frameId} = sender;
    if (!documentId || !/^[0-9a-f]{32}$/.test(msg.attemptId || '')) throw new Error('请在想下载的视频上重新点击。');
    const media = await listedMedia(tabId,false,{playerSrc:msg.url,documentId,frameId});
    if(msg.searchFile===true && !media.protected && !media.incompatibleSource && !media.items.some(i=>i.liveTimeline)){
      const result=await upgradeSearchFile(msg.url,()=>currentSearchItem(chrome,sender,msg),
        ()=>chrome.tabs.sendMessage(tabId,{type:'VP_CONFIRM_PLAYER',searchFile:true,attemptId:msg.attemptId,
          playerSrc:msg.url,xPost:msg.xPost,ordinal:msg.ordinal},{documentId}).catch(()=>null),
        async(candidate,confirm)=>downloadXItem(tabId,candidate,{documentId,attemptId:msg.attemptId},false,undefined,await inspectXQuality(candidate),confirm));
      if(result)return result;
    }
    const playingFile=msg.xPost && !media.protected && (xPlaybackFile(msg.url,msg.poster) ||
      (msg.poster==='' && (msg.solePlayer || msg.ordinal) && xProgressiveFile(msg.url)));
    if(playingFile){
      // The click can upgrade the playing file. Give the official widget its
      // normal lookup window before falling back to the current rendition.
      const result=await savePublicXCard({...msg,playerSrc:msg.url},sender,msg.waitedX===true,playingFile);
      if(result)return result;
    }
    if(msg.quoteParent)return {ok:false,noMatchingXFile:true,error:'无法确认这条引用帖子的视频来源，未开始下载。'};
    const current = await chrome.tabs.sendMessage(tabId, {type:'VP_CONFIRM_PLAYER',playerSrc:msg.url,
      attemptId:msg.attemptId,explicit:true,...(msg.searchFile && {searchFile:true,xPost:msg.xPost,ordinal:msg.ordinal}),...(playingFile && {xPost:msg.xPost,poster:msg.poster,ordinal:msg.ordinal,solePlayer:msg.solePlayer})}, {documentId}).catch(() => null);
    if (!current?.ok) return {ok:true, playerChanged:true, message:"播放器已切换，请在想保存的视频上再点一次。"};
    const nativeWarning=msg.waitedX && playingFile ? '未能确认更高清晰度，保存的是当前播放的 '+playingFile.width+'×'+playingFile.height+' MP4。' : undefined;
    return save(tabId,msg.url,media,sender,msg.attemptId,{nativeWarning});
  }
  if (msg.type === "PAGE_PROTECTED") {
    const state = await engineState();
    if (state.recording?.tabId === tabId) {
      const rec = state.recording;
      if (rec.mode !== "player") await engine("discard", {tabId});
      else if (rec.documentId === sender.documentId && rec.captureId === msg.captureId) {
        await engine("playerEnd", {tabId, documentId:rec.documentId, captureId:rec.captureId, discard:true});
        chrome.tabs.sendMessage(tabId, {type:"VP_STOP_PLAYER", captureId:rec.captureId, discard:true},
          {documentId:rec.documentId}).catch(() => {});
      }
    }
    if (state.assembly?.tabId === tabId && state.assembly.kind !== 'mp4' && (!state.assembly.linkScope || state.assembly.kind==='bili')) await engine("cancelAssembly", {tabId,jobId:state.assembly.id,discardWaiting:true});
    else if(state.waiting?.some(j=>j.tabId===tabId)){
      await engine("cancelAssembly",{tabId,discardWaiting:true});
      await syncBadge(tabId);
    }
    return {ok: true};
  }
  const clicked = msg.type === "PAGE_SAVE_CURRENT" ? {playerSrc: msg.playerSrc,
    documentId: sender.documentId, frameId: sender.frameId, edges: new Map()} : undefined;
  const checkedAt = Date.now();
  let media = await checkedMedia(tabId, false, clicked);
  if (msg.type === "PAGE_SAVE_CURRENT") {
    if(msg.searchList && !media.protected && !media.incompatibleSource && msg.playerSrc?.startsWith('blob:'+new URL(sender.url).origin+'/') && !media.items.some(it=>it.liveTimeline)){
      const local=await currentSearchItem(chrome,sender,msg);
      if(local){
        const check=()=>chrome.tabs.sendMessage(tabId,{type:'VP_CONFIRM_PLAYER',attemptId:msg.attemptId,xPost:msg.xPost,ordinal:msg.ordinal,
          ...(local.playingSoloMs && {playingSolo:{duration:local.playingSoloMs/1000,width:local.width,height:local.height,poster:local.poster,master:local.hlsUrl}}),
          poster:msg.poster,quoteParent:msg.quoteParent,playerSrc:msg.playerSrc || msg.url},{documentId:sender.documentId}).catch(()=>null);
        const confirm=async()=>{
          if(local.playingSoloMs){
            const now=await currentSearchItem(chrome,sender,msg);
            if(!now || now.mediaId!==local.mediaId || now.url!==local.url || now.hlsUrl!==local.hlsUrl ||
                now.poster!==local.poster || now.playingSoloMs!==local.playingSoloMs)return {ok:false};
          }
          return msg.quoteParent?confirmSearchQuote(chrome,sender,msg,local,check):check();
        };
        if((await check())?.ok)return downloadXItem(tabId,local,{documentId:sender.documentId,attemptId:msg.attemptId},false,undefined,
          await inspectXQuality(local),confirm);
      }
    }
    if(msg.quoteParent)return {ok:false,noMatchingXFile:true,error:'无法确认这条引用帖子的视频来源，未开始下载。'};
    const mangoVideoId = /^https:\/\/(?:w|www)\.mgtv\.com\/b\/\d+\/(\d+)\.html(?:[?#]|$)/.exec(sender.url || "")?.[1];
    const pick = () => media.items.find(item => (item.soleFrameManifest
      || (["bili","tiktok","bsky"].includes(item.kind) && item.playerSrc && item.playerSrc === msg.playerSrc)) && !item.ambiguous
      && (!msg.waitedX || (item.playerSrc===msg.playerSrc && item.boundPoster===msg.poster && xQueuedAsset(sender.url,item)))
      && (!mangoVideoId || mangoVideoId === item.mangoVideoId)
      && item.frameId === sender.frameId && (!item.documentId || item.documentId === sender.documentId));
    let selected = pick();
    // A live page must refresh its playlist and fetch actual fragments before
    // the clicked player can be identified. Keep that click pending briefly.
    const pendingLive = () => !media.protected && !media.incompatibleSource && media.items.some(item =>
      item.liveTimeline && item.playerSrc === msg.playerSrc && (item.hlsGroup || item.soleFrameCandidate));
    const pendingMango = () => mangoVideoId && msg.playerSrc?.startsWith('blob:') && !media.protected && !media.incompatibleSource &&
      (!media.items.length || media.items.some(item => item.mangoVideoId === mangoVideoId && item.playerSrc === msg.playerSrc));
    while (!selected && (pendingLive() || pendingMango()) && Date.now() - checkedAt < 4500) {
      await new Promise(resolve => setTimeout(resolve, 400));
      media = await checkedMedia(tabId, false, clicked);
      selected = pick();
    }
    const elapsed = Date.now() - checkedAt;
    const boundList = media.items.find(i => i.kind === 'hls' && i.boundPoster && i.playerSrc === clicked.playerSrc &&
      i.documentId === sender.documentId && i.frameId === sender.frameId && (i.soleFrameCandidate || i.hlsGroup?.length));
    const scrolledOrChanged=async boundPoster=>{
      if(!media.protected && sender.frameId===0 && msg.xPost && boundPoster && boundPoster===msg.poster && isXPlayerFrame(sender.url)){
        const result=await savePublicXCard(msg,sender,false,undefined,true);if(result)return result;
      }
      return {ok:true,playerChanged:true,message:'播放器已切换，请在想保存的视频上再点一次。'};
    };
    if (!selected && !media.xObserved && !media.protected && !media.incompatibleSource && clicked.playerSrc?.startsWith('blob:') &&
        isXPlayerFrame(sender.url) && (elapsed < 1800 || (boundList && /^[0-9a-f]{32}$/.test(msg.attemptId || '')))) {
      // Allow evidence to arrive on a new player. A slow first playlist check
      // can already have consumed the wait; still give the same asset one retry.
      if (elapsed < 1800) await new Promise(resolve => setTimeout(resolve, 1800));
      if (boundList && msg.attemptId) {
        const current = await chrome.tabs.sendMessage(tabId, {type:'VP_CONFIRM_PLAYER', playerSrc:msg.playerSrc,
          poster:boundList.boundPoster, attemptId:msg.attemptId}, {documentId:sender.documentId}).catch(()=>null);
        if (!current?.ok)return scrolledOrChanged(boundList.boundPoster);
      }
      media = await checkedMedia(tabId, false, clicked);
      selected = pick();
    }
    if (selected) {
      if (selected.playerSrc != null && selected.playerSrc !== msg.playerSrc) {
        return {ok:true, playerChanged:true, message:"播放器已切换，请在想保存的视频上再点一次。"};
      }
      const current = await chrome.tabs.sendMessage(tabId, {type: "VP_CONFIRM_PLAYER", playerSrc: msg.playerSrc,
        poster: selected.boundPoster, mangoVideoId,
        attemptId:isXPlayerFrame(sender.url) ? msg.attemptId : undefined}, {documentId: sender.documentId}).catch(() => null);
      if (!current?.ok)return scrolledOrChanged(selected.boundPoster);
      const asset=!media.protected && /^[0-9a-f]{32}$/.test(msg.attemptId || '') && xQueuedAsset(sender.url,selected);
      if(asset){
        const feedPost=xPlayingFeedPost(sender,msg,selected);
        const embedSource=/^https:\/\/platform\.(?:x|twitter)\.com\/embed\/Tweet\.html\?/.test(sender.url) && msg.widgetSource;
        if(!media.incompatibleSource && (feedPost || embedSource)){
          const confirm=()=>chrome.tabs.sendMessage(tabId,{type:'VP_CONFIRM_PLAYER',playerSrc:msg.playerSrc,
            poster:selected.boundPoster,attemptId:msg.attemptId,...(feedPost && {xPost:feedPost,ordinal:msg.ordinal})},{documentId:sender.documentId}).catch(()=>null);
          if(feedPost && !(await confirm())?.ok)return scrolledOrChanged(selected.boundPoster);
          let direct,temporaryMetadata=false;
          try{
            const signal=AbortSignal.timeout(feedPost?xFeedLookupTimeouts(selected.mediaDuration).total:3500);
            // The feed has no widget source of its own. Only inspect an
            // independent public embed for the post under the clicked player.
            if(feedPost)await ensureEngine();
            const source=feedPost?(await engine('publicXSource',{postId:feedPost,playingFeed:true,duration:selected.mediaDuration})).source:embedSource;
            if(source){
              let items;
              try{items=await readXWidgetItems(feedPost?publicWidgetUrl(feedPost):sender.url,source,true,signal);}
              catch(error){temporaryMetadata=error?.temporary===true || error?.name==='TimeoutError';throw error;}
              const file=xPlayingWidgetFile(items,selected,feedPost,msg.ordinal);
              if(file && await checkPlayingXFile(file,signal))direct=file;
            }
          }catch{/* A missing or slow metadata reply leaves the verified HLS route available. */}
          if(direct){
            const stillSelected=async()=>({ok:confirmPlayingXFile(await confirm(),direct,selected,feedPost,msg.ordinal)});
            return downloadXItem(tabId,{...direct,queueAsset:asset,playbackTitle:selected.title},{documentId:sender.documentId,attemptId:msg.attemptId},false,undefined,null,stillSelected);
          }
          const final=await confirm();
          if(!final?.ok && !(temporaryMetadata && feedPost && confirmScrolledXStream(final,sender,msg,selected)))
            return scrolledOrChanged(selected.boundPoster);
        }
        const file=media.xObserved?.poster===selected.boundPoster && xPlaybackFile(media.xObserved.url,selected.boundPoster);
        const postId=sender.frameId===0 && /^\d{1,22}$/.test(msg.xPost || '') && msg.poster===selected.boundPoster ? msg.xPost : '';
        if(file || postId)selected.xBackup={poster:selected.boundPoster,file:file?.url,postId};
      }
      if (selected.live && clicked.edges.size) selected.liveEdges = [...clicked.edges.values()];
      return save(tabId, selected.url, media, sender,msg.attemptId);
    }
    if(msg.xPost && !media.protected){
      const result=await savePublicXCard(msg,sender,!!media.xObserved);
      if(result)return result;
    }
    if(media.xObserved && !media.protected && (!msg.waitedX || (media.xObserved.poster===msg.poster && xPlayedCoverFile(media.xObserved.url,msg.poster))) && /^[0-9a-f]{32}$/.test(msg.attemptId || '')){
      const file=media.xObserved;
      const confirmed=await chrome.tabs.sendMessage(tabId,{type:'VP_CONFIRM_PLAYER',playerSrc:msg.playerSrc,
        poster:file.poster,attemptId:msg.attemptId,xPost:msg.xPost},{documentId:sender.documentId}).catch(()=>null);
      if(!confirmed?.ok)return {ok:true,playerChanged:true,message:'播放器已切换，请再点一次。'};
      const id=await browserDownload(tabId,file.url,file.title,'mp4',false,undefined,undefined,
        {documentId:sender.documentId,attemptId:msg.attemptId});
      return {ok:true,id,message:'已开始下载这段视频的 MP4。'};
    }
  }
  if(clicked && isXPlayerFrame(sender.url)){
    if(!media.protected && !media.incompatibleSource && !msg.quoteParent){
      const hit=await findPlayingHls(chrome,sender,msg,AbortSignal.timeout(16000)).catch(()=>null);
      if(hit){
        const job=await beginXSegments({tabId,url:hit.url,title:'X 视频 '+hit.asset.split('/')[1],
          owner:{documentId:sender.documentId,attemptId:msg.attemptId},linkScope:sender.tab.incognito?'private':'normal',queueAsset:hit.asset});
        return {ok:true,...job,message:job.queued?'已排队下载这段视频。':'正在下载并合并这段视频的画面和声音。'};
      }
    }
    return xMissingFileResponse(sender,msg,media.protected);
  }
  if (media.protected && !media.items.length) return {ok: true, message: "播放器已启用内容保护，请使用网站的离线入口。"};
  if (clicked && !media.protected && !media.items.length) {
    return {ok:true, offerPlayerRecording:true, message:"点工具栏里的「视频口袋」，可以录制当前标签页。"};
  }
  if (media.incompatibleSource && !media.items.length) {
    return {ok: true, message: "这条视频需要录制。点浏览器工具栏里的「视频口袋」，再点录制。"};
  }
  if (!media.items.length) {
    // Programmatically opening the popup doesn't grant tabCapture. A real
    // browser-action invocation gives the user working recording controls.
    return {ok: true, message: "按 Alt+Shift+V，或点浏览器工具栏里的「视频口袋」，即可选择保存方式。"};
  }
  try {
    await chrome.action.openPopup({windowId: sender.tab.windowId});
    return {ok: true, message: media.items[0].ambiguous ? "点想下载的视频来源即可保存。" : "已打开视频口袋"};
  } catch {
    return {ok: true, message: media.items[0].ambiguous ? "点工具栏里的「视频口袋」，再选想下载的视频来源。" : "请点浏览器工具栏里的「视频口袋」"};
  }
}

async function handleEngine(msg) {
  if (msg.type === 'ENGINE_TIKTOK_CONFIRM') {
    return await chrome.tabs.sendMessage(msg.tabId,{type:'VP_CONFIRM_PLAYER',playerSrc:msg.playerSrc,tikTokPost:msg.post},
      {documentId:msg.documentId}).catch(() => ({ok:false}));
  }
  if (msg.type === "ENGINE_PLAYER_ALIVE") {
    const reply = await chrome.tabs.sendMessage(msg.tabId, {type:"VP_PLAYER_ALIVE", captureId:msg.captureId},
      {documentId:msg.documentId}).catch(() => null);
    return {ok:true, alive:reply?.alive === true};
  }
  if (msg.type === "ENGINE_RANGE") return readPagePart(msg);
  if(msg.type==='ENGINE_BILI_TAB_DONE'){
    await releaseBiliTab(msg.tabId,msg.token);
    return {ok:true};
  }
  if (msg.type === "ENGINE_RANGE_END") {
    const key='pageRead:'+msg.token;
    const grant=(await chrome.storage.session.get(key))[key];
    await chrome.storage.session.remove(key);
    if (grant) await releaseBiliRead(grant.tabId,grant.documentId,msg.token);
    return {ok: true};
  }
  if (msg.type === "ENGINE_FILE") {
    if (typeof msg.url !== "string" || !msg.url.startsWith("blob:" + chrome.runtime.getURL("").slice(0,-1) + "/"))
      throw new Error("视频临时文件无效，请重试。");
    const id = await browserDownload(msg.tabId, msg.url, msg.title, msg.ext, true, msg.jobId, msg.warning, msg.xReceipt, msg.linkScope, undefined, undefined, !!msg.xReceipt);
    return {ok: true, id};
  }
  if (msg.message) await notice(msg.tabId, msg.message, !!msg.failed, null, msg.jobId, msg.linkScope,
    msg.type==='ENGINE_NOTICE' && msg.jobId?{xTerminal:true}:undefined);
  if(msg.xReceipt && msg.message)await xFileResult({tabId:msg.tabId,xAssembled:true,owner:msg.xReceipt},msg.message,true);
  else if (msg.failed && msg.owner) await offerAfterFailure(msg.tabId,msg.owner);
  if (Number.isInteger(msg.tabId)) await syncBadge(msg.tabId);
  return {ok: true};
}

chrome.runtime.onMessage.addListener((msg, sender, respond) => {
  if (!msg || msg.to === "engine" || sender.id !== chrome.runtime.id) return false;
  let pending;
  if (sender.url === engineUrl && msg.to === "worker") pending = handleEngine(msg);
  else if (sender.url === popupUrl) pending = handlePopup(msg);
  else if (sender.tab && ["PAGE_SAVE","PAGE_SAVE_CURRENT","PAGE_OPTIONS","PAGE_PROTECTED","PAGE_RECORD_END","PAGE_JOB","PAGE_FINISH_LIVE",
    "PAGE_PLAYER_BEGIN","PAGE_PLAYER_STARTED","PAGE_PLAYER_CHUNK","PAGE_PLAYER_END","PAGE_X_WIDGET_LIST","PAGE_X_WIDGET_SAVE","PAGE_X_TEXT_CARD_INFO","PAGE_X_TEXT_CARD_SAVE","PAGE_X_FEED_COVER","PAGE_X_STALLED_POST","PAGE_X_FILE_STATUS","PAGE_X_FILE_PROGRESS"].includes(msg.type)) pending = handlePage(msg, sender);
  else return false;
  if(['PAGE_X_FEED_COVER','PAGE_X_STALLED_POST','PAGE_SAVE_CURRENT','PAGE_SAVE'].includes(msg.type) && sender.tab && isXPlayerFrame(sender.url)){
    pending=pending.catch(fail).then(async reply=>{
      await rememberUnstarted(chrome,sender,msg,reply).catch(()=>{});
      return reply;
    });
  }
  pending.then(respond, error => respond(fail(error)));
  return true;
});

installBiliTabTracking();
trackWeiboHelpers();
installLinkMenu();
async function clearPreviousTemporary(){
  if(await hasTemporaryFiles()){await ensureEngine();await engine('sweepTemporary');}
}
chrome.runtime.onStartup.addListener(()=>{void clearPreviousTemporary().catch(()=>{});});
watchXTabThaw();
chrome.runtime.onInstalled.addListener(details=>{
  void clearPreviousTemporary().catch(()=>{});
  void attachOpenXTabs(details).catch(()=>{});
});
chrome.tabs.onRemoved.addListener(tabId => {
  pairChecks.delete(tabId);
  chrome.storage.session.remove([noticeKey(tabId),xPendingTabKey(tabId)]).catch(() => {});
  engineState().then(({assembly: job, recording}) => {
    if (recording?.mode === "player" && recording.tabId === tabId) endClosedPlayer(recording).catch(() => {});
    if (job?.tabId === tabId && job.kind === "hls" && !job.linkScope) return engine("finishLive", {tabId, jobId: job.id, sourceClosed:true});
  }).catch(() => {});
});

chrome.webNavigation.onCommitted.addListener(({tabId, frameId, documentId}) => {
  if (tabId < 0) return;
  if (frameId === 0) {
    pairChecks.delete(tabId);
    chrome.storage.session.remove(noticeKey(tabId)).catch(() => {});
  }
  // Stop on a new top-level page or when its selected embedded player is replaced.
  engineState().then(state => {
    const job = state.assembly;
    if (job?.tabId === tabId && job.kind === "hls" && !job.linkScope && job.documentId !== documentId &&
        (frameId === 0 || job.frameId === frameId)) {
      engine("finishLive", {tabId, jobId: job.id, sourceClosed:true}).catch(() => {});
    }
    const rec = state.recording;
    if (rec?.tabId !== tabId) return;
    if (rec.mode === "player") {
      if (rec.documentId !== documentId && (frameId === 0 || rec.frameId === frameId)) return endClosedPlayer(rec);
      return;
    }
    if (frameId === 0 || (rec.target?.frameId === frameId && rec.target.documentId !== documentId)) {
      return engine("stop", {tabId, captureId: rec.captureId});
    }
  }).catch(console.error);
});

// Recover terminal events missed if the service worker stopped between events.
chrome.storage.session.get(null).then(async entries => {
  await recoverBiliTabs(entries,engineState).catch(console.error);
  const keys = Object.keys(entries);
  const oldReceipts=keys.filter(k=>k.startsWith('xRetry:') && !entries[taskKey(Number(k.slice(7)))] && Date.now()-entries[k].time>86400000);
  if(oldReceipts.length)await chrome.storage.session.remove(oldReceipts);
  const grants = keys.filter(key => key.startsWith("pageRead:"));
  if (grants.length && !await engineExists()) await chrome.storage.session.remove(grants);
  await Promise.all(keys.filter(key => key.startsWith("download:"))
    .map(key => finishDownload(Number(key.slice("download:".length)))));
}).catch(console.error);
