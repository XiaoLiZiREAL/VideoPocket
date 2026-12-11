import {isFileKind} from './media-link.mjs';
import {archivePage} from './archive.mjs';
import {giphyGif} from './giphy.mjs';
import {commonsVideo} from './commons.mjs';
import {douyinPost} from './douyin.mjs';
import {parseXPostLink,blueskyPostLink,redditLink,downloadCurrentPost,startMenuLink,findPageFiles,setupBiliParts,syncXLinkNotice} from './x-link.mjs';
import {otherVideoPage} from './page-link.mjs';
import {streamablePage} from './streamable.mjs';
import {biliEmbed} from './bili-share.mjs';
import {cctvPage} from './cctv.mjs';
import {drawQueue} from './popup-queue.mjs';

const el = id => document.getElementById(id);
const primary = el("primary");
let tab;
let media = {items: []};
let state = {};
let localNotice;
let busy = false;
let loading = true;
let pageOK = false;
let discoveryError = false;
let selectedUrl;
let failedPlayerTarget;
let pictureOnlyTarget;
let failedRewindTarget;
let refreshSequence = 0;

async function send(type, extra) {
  const result = await chrome.runtime.sendMessage({type, tabId: tab.id, ...extra});
  if (!result?.ok) throw Object.assign(new Error(result?.error || "请重新打开视频口袋。"),{code:result?.code});
  return result;
}

function feedback(message, failed = false) {
  localNotice = {message, failed, time: Date.now()};
}

function drawNotice() {
  const remote = (state.assembly?.linkScope || state.assembly?.kind==='mp4') && state.notice?.jobId!==state.assembly.id && !(state.notice?.time > state.assembly.startedAt) ? null : state.notice;
  const linkStatus=el("x-link-result");
  if (linkStatus.dataset.jobId && linkStatus.dataset.jobId===remote?.jobId && remote.message && state.assembly?.id!==remote.jobId) {
    linkStatus.textContent='';
    delete linkStatus.dataset.jobId;
  }
  syncXLinkNotice(remote);
  const scoped = state.unrelatedXNotice ? null : remote;
  const latest = !scoped || (localNotice?.time || 0) > scoped.time ? localNotice : scoped;
  const box = el("notice");
  box.hidden = !latest?.message;
  box.firstElementChild.textContent = latest?.message || "";
  box.classList.toggle("error", !!latest?.failed);
  el("showfile").dataset.downloadId = latest?.id ?? '';
  el("showfile").hidden = !(latest?.id != null && !latest.failed && latest.message.startsWith("已保存到下载文件夹"));
}

function label(item) {
  return item.detail || (isSegmented(item) ? "分段视频" : (item.ext || "视频文件").toUpperCase());
}

function isSegmented(item) { return ["dash", "hls", "bili"].includes(item.kind); }

function minutes(start) {
  const seconds = Math.max(0, Math.floor((Date.now() - start) / 1000));
  return Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
}

function fileProgress(job) {
  if(job.retrying)return (job.title || '视频')+' · 正在自动重试下载';
  const mb=bytes=>(bytes/1024**2).toFixed(1);
  return (job.title || '视频')+' · '+mb(job.done)+' MiB'+(job.total?' / '+mb(job.total)+' MiB':'');
}

function draw() {
  const item = media.items.find(it => it.url === selectedUrl) || media.items[0];
  const recording = state.recording;
  const assembly = state.assembly;
  const finishLive = () => perform("FINISH_LIVE", {jobId: assembly.id, ownerTabId: assembly.tabId});
  const recordLabel = media.recordTarget ? "录到片尾并保存" : "录制当前标签页";
  const recordAction = () => perform("RECORD", {target: media.recordTarget});
  let mode = "idle", title, desc, action, caption, symbol;
  const extra = [];
  const bar = el("progress");
  bar.hidden = true;
  if (recording) {
    mode = "recording";
    title = recording.phase === "saving" ? "正在保存录制…" : "正在录制 · " + minutes(recording.startedAt || Date.now());
    desc = recording.tabId !== tab?.id ? "正在录制另一个标签页，可在这里结束并保存。"
      : recording.mode === "player" ? "正在录制选中的视频。可以在这里或视频画面上停止并保存。"
      : recording.target ? "已从当前进度开始录制。播完自动保存，也可以提前停止。" : "继续播放视频，录好后点下方按钮保存。";
    caption = recording.phase === "saving" ? "正在保存…" : "停止并保存";
    if (recording.phase === "starting") { title = "正在启动录制"; caption = "正在启动…"; }
    symbol = "■";
    action = recording.phase === "recording" ? () => perform("STOP", {captureId: recording.captureId}) : null;
    if (assembly?.phase === "live") extra.push(["停止并保存直播", finishLive]);
    if (assembly?.linkScope && isSegmented(assembly) && !assembly.live) {
      desc += ' · '+(assembly.total ? '视频下载 '+assembly.done+'/'+assembly.total+' 段' : '正在读取播放列表');
      if (assembly.phase!=='saving') extra.push(['取消视频下载',()=>perform('CANCEL_ASSEMBLY',{jobId:assembly.id})]);
    }
    if (isFileKind(assembly?.kind)) {
      desc+=' '+fileProgress(assembly);
      if (assembly.phase!=='saving') extra.push(['取消 '+assembly.kind.toUpperCase()+' 下载',()=>perform('CANCEL_ASSEMBLY',{jobId:assembly.id})]);
    }
  } else if (assembly?.live) {
    const seconds = Math.max(0, Math.floor(assembly.seconds || 0));
    title = assembly.phase === "live" ? "正在保存直播" : "正在生成直播文件…";
    const elapsed = Math.floor(seconds / 60) + ":" + String(seconds % 60).padStart(2, "0");
    desc = (assembly.title || "直播") + (assembly.done ? " · 已接收 " + elapsed : " · 正在等待首段画面");
    caption = assembly.phase === "live" ? "停止并保存" : "正在保存…";
    symbol = "■";
    action = assembly.phase === "live" ? finishLive : null;
  } else if (assembly) {
    const file=isFileKind(assembly.kind) || assembly.xFile;
    if (file) {
      title=(assembly.tabId===tab?.id?'正在下载 ':'另一个标签页正在下载 ')+(assembly.xFile?'同一视频的备用 MP4':assembly.kind.toUpperCase());
      desc=fileProgress(assembly);
    } else {
      title = assembly.tabId === tab?.id ? "正在合并分段视频" : "另一个标签页正在合并视频";
      desc = (assembly.title || "视频") + (assembly.total ? " · " + assembly.done + " / " + assembly.total + " 段" : " · 正在读取播放列表");
    }
    if (assembly.needsPage) desc += "。请保持原视频网页打开。";
    bar.hidden = false;
    if (assembly.total > 0) {
      const percent = Math.max(0, Math.min(100, Math.round((assembly.done || 0) / assembly.total * 100)));
      bar.firstElementChild.style.width = percent + "%";
      bar.setAttribute("aria-valuenow", String(percent));
    } else {
      bar.removeAttribute("aria-valuenow");
      bar.firstElementChild.style.width = "";
    }
    caption = assembly.phase === "saving" ? "正在交给浏览器保存…" : file ? "取消下载" : "取消这段视频的合并";
    action = assembly.phase === "saving" ? null : () => perform("CANCEL_ASSEMBLY", {jobId: assembly.id});
    if (assembly.canceling) { caption = "正在取消…"; action = null; }
  } else if (loading) {
    title = "正在查找视频…"; desc = ""; caption = "正在查找…";
  } else if (!pageOK) {
    title = "用链接下载视频"; desc = "这个标签页无法查找视频。可以粘贴分享链接，也可以在视频网页上打开插件。"; caption = "粘贴视频链接";
    action = () => { el("x-links").open = true; el("x-link-input").focus(); };
  } else if (discoveryError && !media.items.length) {
    title = "暂时无法读取本页视频"; desc = "可以重新查找，或在下方粘贴视频链接。"; caption = "重新查找"; action = refresh;
  } else if (media.protected && !item) {
    title = "播放器已启用内容保护"; desc = "可以查看网站或播放器里的离线下载入口。"; caption = "受保护的视频";
  } else if (media.preferTabRecording && !media.protected && !selectedUrl) {
    title = "录制整个标签页";
    desc = "会保存这个标签页的画面和声音，从当前进度开始。" + (media.recordTarget ? "视频播完自动保存。" : "开始录制后播放视频，录好点「停止并保存」。");
    caption = "录制整个标签页"; symbol = "●"; action = recordAction;
    if (item && !item.ambiguous) extra.push(["重试下载视频",() => perform("SAVE",{url:item.url})]);
    if (media.items.length > 1 || item?.ambiguous) mode = "choose";
  } else if (item?.ambiguous && !selectedUrl) {
    const xCards = media.items.every(entry => entry.kind === "x-widget");
    mode = "choose"; title = xCards ? "选择要下载的 X 视频" : media.items.length > 1 ? "这个播放器有多个视频来源" : "选择要下载的视频";
    desc = xCards ? "点下方想保存的那一段即可下载 MP4。" : media.protected ? "这页还包含受保护的播放器。点下方可用来源即可下载。" : "点下方想保存的来源，即可开始下载。";
    caption = "选择视频下载"; symbol = "↓";
    action = () => { el("sources").open = true; el("choices").querySelector("button")?.focus(); };
    if (!media.protected) extra.push([recordLabel, recordAction]);
  } else if (item) {
    mode = "ready"; title = item.title || tab.title || "当前视频"; desc = label(item);
    caption = item.live ? "开始保存直播" : isSegmented(item) ? "下载完整视频" : "下载视频";
    symbol = "↓";
    action = () => saveItem(item);
    if (media.hasVideo && !media.protected && localNotice?.retryUrl === item.url &&
        (!state.notice || localNotice.time > state.notice.time)) {
      desc += "。把鼠标移到想保存的视频上，再点视频右上角的按钮。";
    }
    if (!media.protected) extra.push([recordLabel, recordAction]);
  } else {
    title = media.hasVideo ? "可以录制这段视频" : "先播放想保存的视频";
    desc = media.recordTarget ? "从现在开始录制这个标签页的画面和声音，播完自动保存。"
      : media.hasVideo ? "录制会保存从现在起的标签页画面和声音。录好后再点一次保存。" : "播放后点右上角刷新。也可以直接录制这个标签页的画面和声音。";
    if (media.incompatibleSource) desc = "这条视频需要在网页播放器里播放。" + desc;
    caption = media.recordTarget ? recordLabel : "开始录制当前标签页"; symbol = "●"; action = recordAction;
  }
  if (!recording && !assembly && !loading && !media.protected && !media.preferTabRecording && pageOK && media.playerRecordTarget &&
      (!item || (item.ambiguous && !selectedUrl))) {
    const target = media.playerRecordTarget;
    if (target.key !== failedPlayerTarget?.key || target.documentId !== failedPlayerTarget?.documentId) {
      const videoOnly = target.key === pictureOnlyTarget?.key && target.documentId === pictureOnlyTarget?.documentId;
      const playerLabel = videoOnly ? "只录画面" : "录制这条视频";
      const playerAction = () => perform("RECORD_PLAYER",{target,videoOnly});
      if (item) {
        extra.unshift([playerLabel,playerAction]);
      } else {
        title = videoOnly ? "这个播放器只提供画面" : "可以单独录制这条视频";
        desc = videoOnly ? "只想保存画面，点下方按钮。还要录网页上的声音，可选「录制整个标签页」。" : "只保存播放器的画面和声音，从当前进度开始。";
        caption = playerLabel; symbol = "●"; action = playerAction;
      }
      if (target.canRewind && (target.key !== failedRewindTarget?.key || target.documentId !== failedRewindTarget?.documentId)) {
        extra.push([videoOnly ? "从头只录画面" : "从头录制",() => perform("RECORD_PLAYER",{target,videoOnly,fromStart:true})]);
      }
      if (!item) extra.push(["录制整个标签页",recordAction]);
    }
  }
  if (!recording && !assembly && !loading && !media.protected && pageOK && (streamablePage(tab.url) || parseXPostLink(tab.url) || blueskyPostLink(tab.url) || redditLink(tab.url) || douyinPost(tab.url) || commonsVideo(tab.url) || archivePage(tab.url))) {
    const platform = streamablePage(tab.url)?'Streamable':archivePage(tab.url)?'Internet Archive':commonsVideo(tab.url)?'维基共享资源':douyinPost(tab.url)?'抖音':redditLink(tab.url) ? 'Reddit' : blueskyPostLink(tab.url) ? 'Bluesky' : 'X';
    const captionPost = platform==='Streamable'?'下载这条 Streamable 视频':platform==='Internet Archive'?'下载条目里的视频':platform==='维基共享资源'?'下载视频原片':platform==='抖音'?'下载这条抖音视频':'下载这条 '+platform+' 帖子的视频';
    if (selectedUrl) {
      extra.unshift([captionPost,() => downloadCurrentPost(tab)]);
    } else {
      if (item && !item.ambiguous && mode === 'ready') {
        extra.unshift(['下载播放器里的视频',action]);
      } else if ((mode !== 'choose' || media.preferTabRecording) && action && !extra.some(([name]) => name === caption)) {
        extra.unshift([caption,action]);
      }
      title = platform==='Streamable'?'当前 Streamable 视频':platform==='Internet Archive'?'Internet Archive 影片':platform==='维基共享资源'?'维基共享资源原片':'当前 '+platform+' 帖子'; desc = platform==='Streamable'?'直接保存该片段公开提供的 MP4。':platform==='Internet Archive'?'有多份文件时可选择上传原片或转码版。':platform==='维基共享资源'?'保存网站列出的原始视频文件。':platform==='抖音'?'按当前作品编号读取官方播放器的视频。':platform === 'X' ? '有多个视频时，可以选想保存的那一段。' : platform==='Reddit' ? '保存帖子的视频，并合并片源提供的声音。' : platform==='Bluesky'?'优先保存作者上传的 MP4，原片不可用时尝试同一帖子的播放版。':'从这条公开帖子下载作者上传的 MP4。';
      caption = captionPost; symbol = '↓'; action = () => downloadCurrentPost(tab);
    }
  }
  else if (!recording && !assembly && !loading && !media.protected && pageOK && media.cctv && cctvPage(tab.url)===media.cctv.page) {
    const proof=media.cctv,save=()=>perform('CCTV_LINK_SAVE',{current:true,proof}),label='下载这期央视节目';
    if(selectedUrl)extra.unshift([label,save]);
    else {
      if(action && !extra.some(([name])=>name===caption))extra.push([caption,action]);
      mode='ready';title=proof.title;desc='优先保存节目提供的完整有声 MP4。';caption=label;symbol='↓';action=save;
    }
  }
  else if (!recording && !assembly && !loading && !media.protected && pageOK && giphyGif(tab.url)) {
    if(action)extra.push([caption,action]);
    title='GIPHY 动图';desc='保存网站提供的 MP4，保留动图效果。';caption='下载动图 MP4';symbol='↓';action=()=>findPageFiles(tab.url);
  }
  else if (!recording && !assembly && !loading && !media.protected && pageOK && biliEmbed(tab.url)) {
    const lookup=()=>findPageFiles(biliEmbed(tab.url).url),label='下载这个 B 站播放器的视频';
    if(item || media.preferTabRecording)extra.unshift([label,lookup]);
    else {
      if(action)extra.push([caption,action]);
      title='哔哩哔哩播放器';desc='按链接中的分集信息保存视频。';caption=label;symbol='↓';action=lookup;
    }
  }
  else if (!recording && !assembly && !loading && !discoveryError && !media.protected && pageOK && otherVideoPage(tab.url)) {
    const lookup=()=>findPageFiles(tab.url);
    if(!item && !media.hasVideo && !media.playerRecordTarget && !media.preferTabRecording){
      extra.push([caption,action]);
      title='查找网页里的视频';desc='网页列有下载链接时，点一下就能查找。也可以先播放视频再刷新。';
      caption='查找本页下载链接';symbol='↓';action=lookup;
    } else extra.unshift(['查找本页下载链接',lookup]);
  }
  const waiting=state.waiting || [];
  const widget=pageOK && !loading && !assembly && !recording &&
    /^https:\/\/platform\.(?:twitter|x)\.com\//.test(tab?.url) && parseXPostLink(tab.url);
  if(widget && media.protected){
    mode='x-embed';el('sources').open=false;extra.length=0;
    title='播放器已启用内容保护';desc='请查看原站提供的离线下载入口。';
    caption='受保护的视频';symbol='';action=null;
  }else if(widget){
    mode='x-embed';el('sources').open=false;
    title='保存这条 X 帖子的视频';desc='只有一段时直接下载；有多段时，点想保存的封面。';
    caption='下载视频';symbol='↓';
    for(let i=extra.length-1;i>=0;i--)if(!/录制/.test(extra[i][0]))extra.splice(i,1);
    action=async()=>{
      if(busy)return;busy=true;draw();
      try{
        if(new URL(tab.url).pathname.startsWith('/widgets/video/')){await downloadCurrentPost(tab);return;}
        const msg={type:'VP_X_WIDGET_CURRENT',page:tab.url};
        const result=await chrome.tabs.sendMessage(tab.id,msg,{frameId:0});
        if(result?.lookup===true){await downloadCurrentPost(tab,result.visualOnly===true);return;}
        feedback(result?.message || result?.error || '未能确认下载状态，请查看浏览器下载记录。',!result?.ok);
      }catch(e){
        if(/Receiving end does not exist/i.test(e.message))await downloadCurrentPost(tab);
        else feedback('请重新打开视频口袋。',true);
      }finally{busy=false;draw();}
    };
  }
  const xQueue=assembly ? !!assembly.xScope && assembly.tabId===tab?.id && !assembly.live : waiting.length>0;
  if(pageOK && !loading && (!assembly || xQueue) && !recording && /^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com(?:\/|$)/.test(tab?.url)){
    mode='x-direct';el("sources").open=false;
    const named=parseXPostLink(tab.url);
    for(let i=extra.length-1;i>=0;i--)if(!/录制/.test(extra[i][0]) && !(named && extra[i][0]==='下载播放器里的视频'))extra.splice(i,1);
    if(xQueue){
      if(assembly && action)extra.push(['取消正在下载的视频',action]);
      if(!assembly){title='本页视频已排队';desc='前一条处理完就会自动开始。';extra.length=0;}
      desc+=' 可以继续下载下一条。';
    }else{
      title='保存正在看的 X 视频';
      desc=typeof state.nativeProgress==='string' && state.nativeProgress?'本页最近的下载 · '+state.nativeProgress:
        '同屏有多条时，优先下载你刚点过的那条。也可以直接点视频画面上的「下载视频」。';
    }
    symbol='↓';
    caption=parseXPostLink(tab.url)?'下载这条 X 帖子的视频':'下载正在看的视频';
    action=async()=>{
      if(busy)return;busy=true;draw();
      try{
        const result=chrome.tabs.sendMessage?await chrome.tabs.sendMessage(tab.id,{type:'VP_X_VISIBLE_SAVE',page:tab.url,...(named || {})},{frameId:0}):{missing:true};
        if(result?.choosePost && named && named.ordinal===null && !named.photo && !media.protected){await downloadCurrentPost(tab,true);return;}
        if(result?.missing && named && !media.protected){await downloadCurrentPost(tab);return;}
        feedback(result?.message || result?.error || '请播放想保存的视频，再点画面上的下载按钮。',!result?.ok);
      }catch(e){if(named && !media.protected && /Receiving end does not exist/i.test(e.message))await downloadCurrentPost(tab);else feedback('请刷新 X 网页，再点视频画面上的下载按钮。',true);}
      finally{busy=false;draw();}
    };
  }
  if(!recording && !assembly && waiting.length && mode!=='x-direct'){
    mode='working';title='本页视频已排队';desc='前一条处理完就会自动开始。';caption='已排队';symbol='↓';action=null;extra.length=0;
  }
  if (mode === "choose" && document.body.dataset.mode !== mode) el("sources").open = true;
  document.body.dataset.mode = mode;
  el("headline").textContent = title;
  el("headline").title = title;
  if(waiting.length){
    desc+=' · 还有 '+waiting.length+' 条视频排队等待下载';
  }
  drawQueue(el("queue"),waiting,busy,id=>perform("CANCEL_ASSEMBLY",{jobId:id}));
  el("description").textContent = desc;
  primary.textContent = busy ? "正在处理…" : caption;
  primary.disabled = busy || !action;
  if (symbol) primary.dataset.symbol = symbol;
  else delete primary.dataset.symbol;
  primary.onclick = action || null;
  // Keep the focused button in place across status polls.
  const extras = el("extras");
  if (extras.dataset.labels !== JSON.stringify(extra.map(x => x[0]))) {
    extras.replaceChildren();
    for (const [text, click] of extra) {
      const btn = document.createElement("button");
      btn.className = "secondary"; btn.textContent = text; btn.onclick = click;
      extras.append(btn);
    }
    extras.dataset.labels = JSON.stringify(extra.map(x => x[0]));
  }
  [...extras.children].forEach((button, index) => { button.onclick = extra[index][1]; });
  el("sources").hidden = !["ready","choose"].includes(mode) || (mode !== "choose" && media.items.length < 2);
  el("sources").querySelector("summary").textContent = mode === "choose" ? "选择来源直接下载" : "本页其他视频";
  drawNotice();
}

function drawChoices() {
  const choices = el("choices");
  choices.replaceChildren();
  const current = media.items.find(x => x.url === selectedUrl) || media.items[0];
  for (const item of media.items) {
    if (item === current && (!current.ambiguous || selectedUrl)) continue;
    const btn = document.createElement("button");
    btn.className = "choice";
    const title = document.createElement("span");
    title.textContent = item.title || "视频";
    const format = document.createElement("small");
    format.textContent = item.live ? "保存直播 · " + label(item) : label(item);
    btn.append(title, format);
    btn.onclick = () => {
      if (busy) return;
      const downloadNow = document.body.dataset.mode === "choose";
      selectedUrl = item.url;
      el("sources").open = false;
      drawChoices(); draw();
      primary.focus();
      if (downloadNow) return saveItem(item);
    };
    choices.append(btn);
  }
}

async function saveItem(item) {
  if (busy) return;
  await perform("SAVE", {url:item.url});
  if (item.kind === "direct" && localNotice?.failed) {
    localNotice.retryUrl = item.url;
    draw();
  }
}

async function readState() {
  const next = await send("STATUS");
  const note = next.notice;
  if (note && (Number.isInteger(note.id) || note.jobId) && /^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com\//.test(tab?.url)) {
    const receipt = await chrome.tabs.sendMessage(tab.id, {
      type:'VP_X_CURRENT_RECEIPT', page:tab.url, ...parseXPostLink(tab.url)
    }, {frameId:0}).catch(()=>null);
    next.unrelatedXNotice = !(Number.isInteger(note.id) && note.id === receipt?.id ||
      !!note.jobId && note.jobId === receipt?.jobId);
  }
  return next;
}

async function updateState() {
  state = await readState();
}

async function refresh() {
  if (!tab?.id || !pageOK) { loading = false; draw(); return; }
  const seq = ++refreshSequence;
  el("refresh").disabled = true;
  try {
    const [newMedia, newState] = await Promise.all([send("MEDIA",{cctvPage:cctvPage(tab?.url) || undefined}), readState()]);
    if (seq !== refreshSequence) return;
    discoveryError = false;
    if (localNotice?.discoveryError) localNotice = null;
    media = newMedia; state = newState;
    if (selectedUrl && !media.items.some(it => it.url === selectedUrl)) selectedUrl = null;
    drawChoices();
  } catch (e) {
    if (seq === refreshSequence) { discoveryError = true; feedback(e.message, true); localNotice.discoveryError = true; }
  }
  finally {
    if (seq === refreshSequence) {
      loading = false; el("refresh").disabled = false; draw();
    }
  }
}

async function perform(type, extra) {
  if (busy) return;
  if (type === "RECORD_PLAYER" && extra.videoOnly) pictureOnlyTarget = null;
  busy = true; localNotice = null; draw();
  try {
    const result = await send(type, type === "RECORD" ? {...extra, pixelRatio: window.devicePixelRatio} : extra);
    if (type === "RECORD") localNotice = null;
    else if (result.message && type !== "SAVE") feedback(result.message);
    await updateState();
    if (type === "SAVE" && result.playbackVersion && state.assembly) feedback(result.message);
    if (type === "SAVE" && !state.notice && !state.assembly && result.message) feedback(result.message);
  } catch (e) {
    const pictureAvailable = type === "RECORD_PLAYER" && e.code === "PLAYER_VIDEO_ONLY_AVAILABLE";
    const audioAvailable = type === "RECORD_PLAYER" && e.code === "PLAYER_AUDIO_AVAILABLE";
    if (pictureAvailable) pictureOnlyTarget = extra.target;
    else if (audioAvailable) feedback(e.message);
    else if (type === "RECORD_PLAYER" && e.code === "PLAYER_REWIND_UNAVAILABLE") {
      failedRewindTarget = extra.target;
      if (extra.videoOnly) pictureOnlyTarget = extra.target;
    }
    else if (type === "RECORD_PLAYER") failedPlayerTarget = extra.target;
    if (!pictureAvailable && !audioAvailable) feedback(e.message, true);
    await updateState().catch(() => {});
  } finally {
    busy = false; draw();
  }
}

el("refresh").onclick = () => { selectedUrl = null; failedPlayerTarget = null; pictureOnlyTarget = null; failedRewindTarget = null; localNotice = null; refresh(); };
el("showfile").onclick = () => perform("SHOW_FILE",{downloadId:Number(el("showfile").dataset.downloadId)});

try {
  [tab] = await chrome.tabs.query({active: true, lastFocusedWindow: true});
  setupBiliParts(tab);
  if(tab?.id)void startMenuLink(tab).catch(()=>{});
  pageOK = /^https?:\/\//.test(tab?.url || "");
  if (pageOK) el("host").textContent = new URL(tab.url).hostname;
  if (tab?.id && !pageOK) await updateState();
  await refresh();
  // Progressive players often publish the media URL just after playback begins.
  let ticks = 0, polling = false;
  setInterval(async () => {
    if (busy || polling || !tab?.id || document.hidden) return;
    polling = true;
    try {
      ticks++;
      const discoverEvery = media.incompatibleSource ? 35 : 3;
      if (pageOK && ticks % discoverEvery === 0 && !media.items.length && !state.recording && !state.assembly) await refresh();
      else { await updateState(); draw(); }
    } catch (e) { feedback(e.message, true); drawNotice(); }
    finally { polling = false; }
  }, 900);
} catch (e) {
  loading = false; feedback(e.message, true); draw();
}
