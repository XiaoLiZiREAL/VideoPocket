import {archivePage,getArchiveFiles} from './archive.mjs';
import {giphyGif} from './giphy.mjs';
import {commonsVideo,commonsDescription} from './commons.mjs';
import {douyinPost,douyinShort,resolveDouyinShort} from './douyin.mjs';
import {weiboLink} from './weibo-link.mjs';
import {tikTokShort,tikTokShortHost,resolveTikTokShort} from './tiktok-short.mjs';
import {tikTokPostLink} from './tiktok.mjs';
import {isXShortHost,xShortLink,resolveXShortLink} from './x-short.mjs';
import {otherVideoPage,vimeoDownload} from './page-link.mjs';
import {lookupPage} from './page-lookup.mjs';
import {redditLink} from './reddit.mjs';
import {waitForPublicPlayer} from './x-public-player.mjs';
import {parseXUserLink as parseXPostLink, readXShareResult} from './x-widget-source.mjs';
import {xPublisherPages} from './x-publisher.mjs';
import {isXChatHost,bareXChatLinks} from './x-chat-link.mjs';
import {streamablePage} from './streamable.mjs';
import {blueskyPostLink} from './bsky.mjs';
import {biliShare,biliParts} from './bili-share.mjs';
import {bareXShortLinks,shareAddress} from './share-text.mjs';
import {mediaLink,isFileKind} from './media-link.mjs';
import {consumeMenuLink} from './x-link-menu.mjs';
import {xChoiceThumbnail} from './x-player.mjs';
import {richShareAddress,inertClipboardLinks} from './clipboard-link.mjs';
import {pastedXEmbed} from './x-embed-paste.mjs';
import {tedShare} from './ted.mjs';

const form = document.getElementById('x-link-form');
const input = document.getElementById('x-link-input');
const submit = form.querySelector('button');
const choices = document.getElementById('x-link-items');
const status = document.getElementById('x-link-result');
let active, generation = 0;
// A receipt lives only as long as this set of previews. Other clips remain selectable.
const sent=new Map();
let currentReceipt=null;
export function syncXLinkNotice(note){
  if(!note)return;
  for(const r of sent.values()){
    if(r.tabId!==undefined && note.tabId!==undefined && r.tabId!==note.tabId)continue;
    if(Number.isInteger(r.id) && note.xFromDownloadId===r.id && note.jobId)r.jobId=note.jobId;
    const native=Number.isInteger(r.id) && note.id===r.id,job=!!r.jobId && note.jobId===r.jobId;
    if(!(native||job) || !note.message || (note.time<r.last) || (r.last===note.time && r.message===note.message))continue;
    r.last=note.time;r.message=note.message;
    const saved=!note.failed && note.message.startsWith('已保存到下载文件夹');
    if(!saved && !note.failed && !note.xTerminal)continue;
    if(saved)r.saved=true;
    if(r.badge)r.badge.textContent=saved?'已保存':'下载未完成';
    if(currentReceipt===r)status.textContent=note.message;
    // Only release a selection after a confirmed terminal failure. A resumable
    // transfer can still finish in Downloads without another file request.
    if(!saved && note.xTerminal){
      sent.delete(r.item);
      if(r.button){delete r.button.dataset.sent;r.button.disabled=submit.disabled;}
    }
  }
}
async function checkNativeCompletion(r){
  if(!Number.isInteger(r.id) || !chrome.downloads?.search)return;
  try{
    const [d]=await chrome.downloads.search({id:r.id});
    if(sent.get(r.item)!==r || !d || d.id!==r.id || d.state!=='complete' || d.byExtensionId!==chrome.runtime.id ||
        d.url!==r.item.url || (d.finalUrl && d.finalUrl!==d.url) || (d.danger && d.danger!=='safe') ||
        !/^video\/mp4(?:$|;)/i.test(d.mime || '') || !(d.fileSize>0) || d.exists===false)return;
    if(!r.saved && !r.jobId){
      if(r.badge)r.badge.textContent='已保存';
      if(currentReceipt===r)status.textContent='已保存到下载文件夹';
    }
  }catch{/* The worker's matching download notice can still confirm delivery. */}
}
// Another clip may finish before the next popup status poll. Recheck only
// our own accepted ID, and the initial snapshot covers very small files.
globalThis.chrome?.downloads?.onChanged?.addListener(d=>{
  if(d.state?.current==='complete')for(const r of sent.values())if(r.id===d.id)void checkNativeCompletion(r);
});
export {parseXPostLink,blueskyPostLink,redditLink};

function reset() {
  ++generation;
  sent.clear();currentReceipt=null;
  active?.abort();
  active = null;
  input.disabled=false;
  choices.replaceChildren();
  delete status.dataset.jobId;
  status.textContent = '';
  submit.disabled = false;
}

async function download(item, source, version, page, requestedOrdinal,button,badge) {
  if(sent.has(item) || submit.disabled && button)return;
  currentReceipt=null;delete status.dataset.jobId;
  submit.disabled = true;
  input.disabled = true;
  for (const button of choices.children) button.disabled = true;
  status.textContent = item.kind==='hls'?'正在获取分段视频…':item.kind==='vmap' || item.hlsUrl?'正在核对这段视频的清晰度…':'正在获取 MP4…';
  try {
    const [tab] = await chrome.tabs.query({active:true, lastFocusedWindow:true});
    if (generation!==version)return;
    if (page && tab?.id !== page.id) throw Error('当前标签页已切换，请重新打开视频口袋。');
    const result = await chrome.runtime.sendMessage({type:'X_LINK_SAVE', tabId:tab?.id,
      ...(page && {pageOrdinal:page.ordinal}),...(item.photoOrdinal && {photoOrdinal:item.photoOrdinal}),...(requestedOrdinal !== undefined && {requestedOrdinal}),postId:item.parentPostId || item.postId,mediaPostId:item.postId, index:item.index, mediaId:item.mediaId, poster:item.poster,...(item.promoRole && {promoRole:item.promoRole}),source});
    if (!result?.ok || !(Number.isInteger(result.id) || result.jobId)) throw Error(result?.error || '下载未开始，请重试。');
    if(generation!==version)return;
    currentReceipt={item,id:result.id,jobId:result.jobId,tabId:tab?.id,button,badge};
    sent.set(item,currentReceipt);
    if(Number.isInteger(result.id))void checkNativeCompletion(currentReceipt);
    if(button)button.dataset.sent='1';
    if(badge)badge.textContent=result.queued?'已排队':'已提交下载';
    if(result.jobId){
      status.dataset.jobId=result.jobId;status.textContent=result.message || '已开始下载并合并分段，可以关闭面板。';
      return;
    }
    const dimensions=result.width && result.height ? '（'+result.width+'×'+result.height+'）' : '';
    const name=item.promoRole==='cover'?'封面片段':item.promoRole==='main'?'正文片段':(item.parentPostId ? '引用帖' : '') + (item.mixedClipName || '第 ' + (item.index + 1) + ' 段');
    status.textContent = name+dimensions+'已交给浏览器保存，可按 Ctrl+J 查看。';
  } catch (error) {
    if (generation === version) status.textContent = error.message;
  } finally {
    if (generation === version) {
      input.disabled = false;
      submit.disabled = false;
      for (const b of choices.children) b.disabled = b.dataset.sent==='1';
    }
  }
}

async function findPost(page,pickedUrl,showArchiveFiles=false,menuTab,resultBox,weiboChoice) {
  if (submit.disabled) return;
  reset();
  (resultBox || document.getElementById(page ? 'x-current-result' : 'x-links')).append(choices,status);
  let address;
  try { address=page ? page.url : pickedUrl || pastedXEmbed(input.value) || shareAddress(input.value); }
  catch(error){status.textContent=error.message;return;}
  const archive=archivePage(address);
  const commons=commonsVideo(address);
  if(!commons && commonsDescription(address) && mediaLink(address)){status.textContent='无法确认这个文件版本。请打开要保存的视频文件页。';return;}
  const short=!page && xShortLink(address);
  let post=parseXPostLink(address);
  if(!post && isXChatHost(address)){status.textContent='没有识别出 X 帖子和附件编号。请粘贴原帖链接。';return;}
  const reddit=redditLink(address);
  const ttShort=!page && tikTokShort(address);
  let tt=!page && tikTokPostLink(address);
  const dyShort=!page && douyinShort(address);
  let dy=douyinPost(address);
  const wb=weiboLink(address);
  const clip=streamablePage(address);
  const bluesky=blueskyPostLink(address);
  const bili=!page && biliShare(address);
  const gif=giphyGif(address);
  const file=gif || (!archive && !commons && !page && !isXShortHost(address) && !tikTokShortHost(address) && mediaLink(address));
  const webpage=!archive && !commons && !dyShort && !dy && !wb && !page && !ttShort && !tikTokShortHost(address) && !tt && !short && !post && !reddit && !clip && !file && !bluesky && !bili && otherVideoPage(address);
  if(!archive && !commons && !dyShort && !dy && !wb && !ttShort && !tt && !short && !post && !reddit && !clip && !file && !bluesky && !bili && !webpage){
    status.textContent='请粘贴完整的视频网页、文件链接或分享文字。';input.focus();return;
  }
  const version = generation;
  active = new AbortController();
  submit.disabled = true;
  status.textContent = bili ? '正在准备 B 站视频，必要时会打开静音后台标签页…' : clip || file ? '正在读取链接…' : '正在读取公开帖子，请保持面板打开…';
  try {
    if(archive){
      status.textContent='正在读取 Internet Archive 的公开文件列表…';
      const {items,auto}=await getArchiveFiles(archive,active.signal);
      if(generation!==version)return;
      async function save(item,automatic=false){
        if(generation!==version)return;
        input.disabled=true;submit.disabled=true;
        for(const b of choices.children)b.disabled=true;
        try{
          const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
          if(generation!==version)return;
          if(page && tab?.id!==page.id)throw Error('当前标签页已切换。');
          status.textContent='正在确认所选文件…';
          const r=await chrome.runtime.sendMessage({type:'ARCHIVE_LINK_SAVE',tabId:tab?.id,page:archive.page,name:item.name,sha1:item.sha1,automatic,current:!!page});
          if(!r?.ok || !Number.isInteger(r.id))throw Error(r?.error || '下载没有开始。');
          if(generation===version)status.textContent='已开始下载，可以关闭面板。';
        }catch(e){if(generation===version)status.textContent=e.message;}
        finally{if(generation===version){input.disabled=false;submit.disabled=false;for(const b of choices.children)b.disabled=false;}}
      }
      if(auto && (!showArchiveFiles || items.length===1)){await save(auto,true);return;}
      for(const item of items){
        const b=document.createElement('button'),name=document.createElement('span'),detail=document.createElement('small');
        b.type='button';b.className='choice';name.textContent=item.name;
        const size=item.size<1024?item.size+' B':item.size<1024**2?Math.round(item.size/1024)+' KiB':(item.size/1024**2).toFixed(1)+' MiB';
        detail.textContent=[item.original?'上传原片':'网站转码',item.ext.toUpperCase(),item.width && item.height?item.width+'×'+item.height:'',size].filter(Boolean).join(' · ');
        b.append(name,detail);b.addEventListener('click',()=>void save(item));choices.append(b);
      }
      status.textContent=items.length?'点要下载的文件。上传原片排在前面。':'这个条目没有列出可保存的视频。';return;
    }
    if(dyShort){
      const target=await resolveDouyinShort(dyShort,active.signal);
      if(generation!==version)return;
      dy=douyinPost(target);
    }
    if(ttShort){
      const target=await resolveTikTokShort(ttShort,active.signal);
      if(generation!==version)return;
      tt=tikTokPostLink(target);
    }
    if(short){
      const target=await resolveXShortLink(short,active.signal);
      if(generation!==version)return;
      post=parseXPostLink(target);
    }
    if(webpage){
      status.textContent='正在查找网页里列出的视频，请保持面板打开…';
      const controller=active;
      const tedPage=tedShare(webpage.href);
      const {items,auto,direct,token,truncated,mastodon,peerTube,ted,cctv}=await lookupPage(tedPage?new URL(tedPage):webpage,controller.signal);
      if(generation!==version)return;
      async function saveItem(item,automatic=false){
        if(generation!==version)return;
        if(['x-post','bili-embed','streamable','archive-embed','commons-original','giphy'].includes(item.kind)){
          submit.disabled=false;
          return findPost(null,item.url,item.kind==='archive-embed');
        }
        input.disabled=true;submit.disabled=true;
        for(const b of choices.children)b.disabled=true;
        try{
          const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
          if(generation!==version)return;
          const reply=await chrome.runtime.sendMessage(cctv?{type:'CCTV_LINK_SAVE',tabId:tab?.id,proof:cctv}:ted?{type:'TED_LINK_SAVE',tabId:tab?.id,page:tedPage,metadata:ted,url:item.url}:peerTube?{type:'PEERTUBE_LINK_SAVE',tabId:tab?.id,proof:peerTube,url:item.url,size:item.size,audio:item.audio,companion:item.companion}:mastodon?{type:'MASTODON_LINK_SAVE',tabId:tab?.id,proof:mastodon,id:item.mastodonId,
            ordinal:item.ordinal,url:item.url,automatic}:{type:'MEDIA_LINK_SAVE',url:item.url,title:item.title,declaredType:item.mime,
            ...(token && {responseToken:token}),...(automatic && {declaredPage:webpage.href}),tabId:tab?.id});
          if(!reply?.ok || !reply.accepted)throw Error(reply?.error || '下载未开始，请重试。');
          if(generation===version){status.textContent=cctv?(reply.file?'已开始下载央视提供的完整 MP4，可以关闭面板。':'正在下载央视提供的 '+reply.height+'p 标准播放版，可以关闭面板。'):ted?'已开始下载这场 TED 演讲的原声 MP4，可以关闭面板。':'已开始下载，可以关闭面板。';if(reply.jobId)status.dataset.jobId=reply.jobId;}
        }catch(error){if(token)controller.abort();if(generation===version)status.textContent=error.message;}
        finally{
          if(generation===version){input.disabled=false;submit.disabled=false;for(const b of choices.children)b.disabled=false;}
        }
      }
      if(auto){await saveItem(items[0],!direct || isFileKind(items[0].kind));return;}
      if(mastodon && !items.length){status.textContent='这条 Mastodon 帖子没有可下载的视频附件。';return;}
      const labels=items.map(item=>{
        const url=new URL(item.url);
        if(mastodon)return 'Mastodon · '+item.kind.toUpperCase()+' · '+url.host;
        const vimeo=vimeoDownload(item.url);
        if(vimeo)return 'Vimeo · MP4 · '+vimeo.quality+' · 视频 '+vimeo.id;
        const variant=['video','id','part','quality','height','width'].map(k=>{
          const value=url.searchParams.get(k);
          return /^\d{1,12}p?$/.test(value || '')?k+'='+value:null;
        }).filter(Boolean);
        if(item.kind==='x-post')return 'X 帖子 '+item.postId+' · 查看视频';
        if(item.kind==='giphy')return 'GIPHY · 动图 MP4';
        if(item.kind==='streamable')return 'Streamable · MP4 · '+url.pathname.slice(1);
        if(item.kind==='commons-original')return '维基共享资源 · 上传原片 · '+commonsVideo(item.url).kind.toUpperCase();
        if(item.kind==='archive-embed')return 'Internet Archive · 完整文件 · '+url.pathname.slice(9);
        if(item.kind==='bili-embed')return 'B 站播放器 · '+(item.part?'第 '+item.part+' P':item.cid?'分集编号 '+item.cid:'第 1 P');
        return [item.kind.toUpperCase(),url.host+url.pathname,...variant].join(' · ');
      });
      if(items.length>=8){
        const filter=document.createElement('input');
        filter.type='search';filter.className='file-filter';filter.placeholder='按名称或清晰度筛选';filter.setAttribute('aria-label',filter.placeholder);
        filter.addEventListener('input',()=>{
          const words=filter.value.trim().toLowerCase().replaceAll('×','x').split(/\s+/);
          let count=0;
          for(const b of choices.querySelectorAll('button')){
            const text=b.textContent.toLowerCase().replaceAll('×','x');
            b.hidden=!words.every(w=>text.includes(w));if(!b.hidden)count++;
          }
          status.textContent=count?'找到 '+count+' 项，点想保存的视频即可下载。':'没有匹配的视频。可以换个名称或清晰度。';
        });
        choices.append(filter);
      }
      for(const [index,item] of items.entries()){
        const button=document.createElement('button');button.type='button';button.className='choice';
        const label=document.createElement('span'),detail=document.createElement('small');
        const duplicate=items.some((other,i)=>i!==index && item.title===other.title && labels[index]===labels[i]);
        label.textContent=(duplicate?'第 '+(index+1)+' 项 · ':'')+(item.displayTitle || item.title);
        detail.textContent=labels[index];
        button.append(label,detail);button.addEventListener('click',()=>void saveItem(item));choices.append(button);
      }
      status.textContent=truncated?'已列出前 '+items.length+' 项。其他文件也可以复制视频链接后下载。':items.length?'点想保存的视频即可下载。':'网页没有列出可直接下载的视频。请打开网页播放，再点画面上的「保存视频」。';
      return;
    }
    if (bili) {
      input.disabled=true;
      const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
      if(menuTab && (tab?.id!==menuTab.id || tab?.url!==menuTab.url || (tab.pendingUrl && tab.pendingUrl!==tab.url)))throw Error('当前网页已切换，请重新打开视频口袋选集。');
      const reply=await chrome.runtime.sendMessage({type:'BILI_LINK_SAVE',tabId:tab?.id,page:address,background:true});
      if (generation!==version) return;
      if (!reply?.ok) throw Error(reply?.error || '哔哩哔哩视频下载失败。');
      const target=biliShare(reply.page)?.target;
      if (!target) throw Error('视频链接已变化，请重新粘贴。');
      if (reply.needsPlayback) {
        const open=document.createElement('a');
        open.href=target.page;open.target='_blank';open.rel='noopener noreferrer';
        open.textContent='打开第 '+target.part+' P';
        choices.append(open);
        status.textContent='请播放这一段，再点画面上的「保存视频」。';
      } else {
        status.dataset.jobId=reply.jobId;
        status.textContent='正在下载第 '+target.part+(reply.background?' P。可以关闭面板，后台标签页会在处理完成后自动关闭。':' P。可以关闭面板，请保持视频网页打开。');
      }
      return;
    }
    if (bluesky) {
      input.disabled=true;
      const [tab] = await chrome.tabs.query({active:true,lastFocusedWindow:true});
      if (page && tab?.id !== page.id) throw Error('当前标签页已切换，请重新打开视频口袋。');
      const reply = await chrome.runtime.sendMessage({type:'BSKY_LINK_SAVE',tabId:tab?.id,page:bluesky.page,current:!!page});
      if (!reply?.ok || !reply.accepted) throw Error(reply?.error || '下载未开始，请重试。');
      if (generation===version) {
        status.dataset.jobId=reply.jobId;
        status.textContent=reply.playback?'未能核对原片，正在下载同一帖子的播放版，可以关闭面板。':'正在下载并核对原始 MP4，可以关闭面板。';
      }
      return;
    }
    if (commons || dy || wb || tt || clip || file || reddit) {
      input.disabled=true;
      try {
        const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
        if(generation!==version)return;
        if(page && tab?.id!==page.id)throw Error('当前标签页已切换，请重新打开视频口袋。');
        const message=commons ? {type:'COMMONS_LINK_SAVE',page:commons.page,current:!!page} : dy ? {type:'DOUYIN_LINK_SAVE',page:dy.page,current:!!page} : wb ? {type:'WEIBO_LINK_SAVE',page:wb.page} : tt ? {type:'TIKTOK_LINK_SAVE',page:tt.page} : reddit ? {type:'REDDIT_LINK_SAVE',page:address,current:!!page} : file ? {type:'MEDIA_LINK_SAVE',url:file.url} : {type:'STREAMABLE_LINK_SAVE',page:clip,current:!!page};
        if(menuTab && (tab?.id!==menuTab.id || tab.url!==menuTab.url || tab.windowId!==menuTab.windowId ||
            (tab.pendingUrl && tab.pendingUrl!==menuTab.url)))throw Error('网页已切换，请重新右键选择链接。');
        const reply=await chrome.runtime.sendMessage({...message,tabId:tab?.id,...(wb && weiboChoice && {attachment:weiboChoice}),...(gif && {giphyPage:address,title:gif.title})});
        if(wb && reply?.choices && generation===version){
          for(const c of reply.choices){
            const b=document.createElement('button');b.type='button';b.className='choice';
            b.textContent='第 '+(c.index+1)+' 项 · '+Math.round(c.duration)+' 秒';
            b.addEventListener('click',()=>{if(generation===version)void findPost(page,address,false,menuTab,resultBox,c);});choices.append(b);
          }
          status.textContent='点要保存的视频。这里只列出原帖已加载的附件。';return;
        }
        if(wb && reply?.needsPost && generation===version){
          const open=document.createElement('a');open.href=wb.desktop || wb.page;open.target='_blank';open.rel='noopener noreferrer';open.textContent='打开微博原帖';
          choices.append(open);status.textContent='未能确认可下载的正文视频。可以打开原帖，在想保存的视频上点「保存视频」。';return;
        }
        if (!reply?.ok || !reply.accepted) throw Error(reply?.error || '下载未开始，请重试。');
        if (generation===version) {
          status.textContent=(wb && reply.message) || '已开始下载，可以关闭面板。';
          if (reply.jobId) status.dataset.jobId=reply.jobId;
        }
      } finally { input.disabled=false; }
      return;
    }
    const signal=active.signal;
    const source = await waitForPublicPlayer(post.postId, signal);
    signal.throwIfAborted();
    const {items,pages,photosOnly}=await readXShareResult(post,source,signal);
    if (generation !== version) return;
    if(!items.length){
      if(page?.visualOnly)throw Error('没有可确认的视频封面，请直接点想保存的画面上的「下载视频」。');
      const publishers=xPublisherPages(pages);
      if(!publishers.length)throw Error(photosOnly?'X 只列出了图片，没有视频附件。':post.photo?'这条图片帖没有可直接保存的视频。':'这条公开帖子没有可直接保存的视频。');
      for(const {page:target,label} of publishers){
        const button=document.createElement('button');button.type='button';button.className='choice';
        button.textContent=label;button.title=target;
        button.addEventListener('click',()=>{if(version===generation && !submit.disabled)void findPost(null,target);});
        choices.append(button);
      }
      status.textContent='这条帖子链接到了外站。点选后查找原站的视频。';return;
    }
    const selected = post.ordinal === null ? items.find(i => i.onlyVideo)
      : items.find(i => i.videoOrder && i.index + 1 === post.ordinal);
    if (selected && !post.photo && !page?.visualOnly) { await download(selected, source, version, page, post.ordinal); return; }
    // When a plain post contains several distinct videos, a thumbnail is a
    // useful explicit choice. Never substitute one for a numbered or photo URL.
    const covers=items.map(i=>xChoiceThumbnail(i.poster));
    const visualPost=post.ordinal===null && !post.photo && items.length>=2 && items.length<=4 &&
      items.every(i=>i.postId===post.postId && !i.parentPostId && !i.promoRole) &&
      covers.every(Boolean) && new Set(covers.map(u=>new URL(u).pathname)).size===items.length;
    if(page && !visualPost && !(post.ordinal===null && items.length===2 && items.some(i=>i.promoRole==='cover') && items.some(i=>i.promoRole==='main'))){
      status.textContent='没有确认到你要的那一段。请在想保存的视频画面上直接点「下载视频」。';
      return;
    }
    const otherPosition=post.ordinal!==null && items.every(i=>i.videoOrder);
    for (const item of items) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'choice';
      const label = document.createElement('span'), detail = document.createElement('small');
      label.textContent = item.label; detail.textContent = item.detail;
      const thumbnail=xChoiceThumbnail(item.poster);
      if(thumbnail){
        const img=document.createElement('img');img.alt='';img.width=64;img.height=48;
        img.className='x-choice-poster';img.crossOrigin='anonymous';img.referrerPolicy='no-referrer';img.decoding='async';
        img.addEventListener('error',()=>img.remove(),{once:true});
        img.src=thumbnail;button.classList.add('x-clip-choice');button.append(img);
      }
      const caption=document.createElement('span');caption.className='x-clip-caption';caption.append(label,detail);
      button.append(caption);
      button.addEventListener('click', () => { if (version === generation && !submit.disabled && !button.disabled) void download(item,source,version,page,otherPosition?item.index+1:undefined,button,detail); });
      choices.append(button);
    }
    status.textContent = post.photo?'链接指向第 '+post.ordinal+' 项图片。下面是同帖其他视频，点选后才会下载。':otherPosition?'链接指向第 '+post.ordinal+' 项，这个位置没有可直接下载的视频。下面是同帖其他视频，点选后才会下载。':visualPost?'点想保存的视频封面，即可下载。':'点想保存的那一段即可下载。';
  } catch (error) {
    if (generation === version) status.textContent = error.message;
  } finally {
    if (generation === version) { active = null; submit.disabled = false; input.disabled = false; }
  }
}
export function findPageFiles(address){
  document.getElementById('x-links').open=true;
  if(submit.disabled)return;
  input.value=address;
  return findPost(null,address);
}
export function downloadCurrentPost(tab,visualOnly=false) {
  const post = parseXPostLink(tab.url);
  if ((!post && !streamablePage(tab.url) && !archivePage(tab.url) && !commonsVideo(tab.url) && !douyinPost(tab.url) && !blueskyPostLink(tab.url) && !redditLink(tab.url)) || submit.disabled) return;
  return findPost({id:tab.id,url:tab.url,ordinal:post?.ordinal,visualOnly});
}
export async function startMenuLink(tab){
  const version=generation;
  if(await chrome.tabs.getCurrent())return;
  const entry=await consumeMenuLink(tab);
  if(!entry || generation!==version || submit.disabled || input.value)return;
  const address=entry.player?entry.address:entry;
  document.getElementById('x-links').open=true;input.value=address;
  if(entry.player){
    reset();const id=generation,controller=new AbortController();active=controller;
    document.getElementById('x-links').append(choices,status);
    submit.disabled=true;input.disabled=true;status.textContent='正在读取这个播放器的视频…';
    try{
      let item=mediaLink(address),token;
      if(!item){
        const result=await lookupPage(new URL(address),controller.signal,true);
        if(!result.direct || result.items.length!==1 || result.items[0].url!==address)throw Error('播放器的视频地址已变化。');
        item=result.items[0];token=result.token;
      }
      if(generation!==id)return;
      const [now]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
      if(now?.id!==tab.id || now.url!==tab.url || (now.pendingUrl && now.pendingUrl!==now.url))throw Error('当前网页已切换，请在视频上重新右键下载。');
      const reply=await chrome.runtime.sendMessage({type:'MEDIA_LINK_SAVE',tabId:tab.id,url:item.url,title:item.title,declaredType:item.mime,...(token && {responseToken:token})});
      if(!reply?.accepted)throw Error(reply?.error || '下载未开始，请重试。');
      if(generation===id){status.textContent='已开始下载，可以关闭面板。';status.dataset.jobId=reply.jobId;}
    }catch(error){controller.abort();if(generation===id)status.textContent=error.message;}
    finally{if(generation===id){input.disabled=false;submit.disabled=false;}}
    return;
  }
  return findPost(null,address,false,tab);
}
export function setupBiliParts(tab){
  const target=biliShare(tab?.url)?.target,box=document.getElementById('bili-parts');
  if(!target || !box)return;
  const select=box.querySelector('select'),save=box.querySelector('button'),out=box.querySelector('output');
  let request;
  box.hidden=false;
  box.addEventListener('toggle',async()=>{
    request?.abort();request=null;
    if(!box.open || select.options.length)return;
    const control=new AbortController();request=control;
    out.textContent='正在读取分集标题…';
    try{
      const rows=await biliParts(target.page,AbortSignal.any([control.signal,AbortSignal.timeout(10000)]));
      if(request!==control)return;
      const options=document.createDocumentFragment();
      for(const row of rows) options.append(new Option('P'+row.part+(row.title?' · '+row.title:''),row.address,false,row.part===target.part));
      select.replaceChildren(options);select.hidden=save.hidden=false;
      out.textContent=rows.length===1?'这个视频只有一集。':'';
    }catch(e){if(request===control)out.textContent='无法读取分集。收起后可重试，也可以播放想保存的那一集。';}
  });
  save.addEventListener('click',async()=>{
    if(submit.disabled || !select.value)return;
    select.disabled=save.disabled=true;
    try{await findPost(null,select.value,false,tab,box);}
    finally{select.disabled=save.disabled=false;}
  });
  window.addEventListener('pagehide',()=>request?.abort(),{once:true});
}
form.addEventListener('submit', event => { event.preventDefault(); void findPost(); });
input.addEventListener('input', reset);
function pastedShare(data){
  try{const embed=pastedXEmbed(data?.getData('text/plain'));if(embed)return embed;}catch{return null;}
  return richShareAddress(data,u=>parseXPostLink(u) || xShortLink(u) || blueskyPostLink(u) ||
    biliShare(u) || tikTokPostLink(u) || tikTokShort(u) || douyinPost(u) || douyinShort(u) ||
    redditLink(u) || streamablePage(u) || giphyGif(u) || weiboLink(u) || tedShare(u),inertClipboardLinks);
}
input.addEventListener('paste',event=>{
  if(input.disabled || submit.disabled)return;
  const rich=pastedShare(event.clipboardData),text=rich || event.clipboardData?.getData('text/plain');
  if(!text || (!rich && !/[\r\n]/.test(text)))return;
  event.preventDefault();
  input.setRangeText(text.replace(/[\r\n]+/g,' '),input.selectionStart,input.selectionEnd,'end');
  reset();
});
window.addEventListener('paste',event=>{
  if(event.defaultPrevented || submit.disabled || input.disabled ||
     event.target?.closest?.('input,textarea,[contenteditable]:not([contenteditable="false"])'))return;
  const text=pastedShare(event.clipboardData) || event.clipboardData?.getData('text/plain');
  if(!text || text.length>32768 || !(/https?:\/\/\S/i.test(text) || xShortLink(text) || bareXShortLinks(text).length || bareXChatLinks(text).length || douyinShort(text) || tikTokShort(text) || biliShare(text) || parseXPostLink(text)))return;
  event.preventDefault();
  reset();
  document.getElementById('x-links').open=true;
  input.value=text.trim().replace(/[\r\n]+/g,' ');
  input.focus();
  input.setSelectionRange(input.value.length,input.value.length);
});
window.addEventListener('pagehide', reset);
