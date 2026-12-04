import {parseXPostLink, publicWidgetUrl, readXPostLinkItems} from './x-widget-source.mjs';
import {streamablePage} from './streamable.mjs';
import {blueskyPostLink} from './bsky.mjs';
import {biliShare} from './bili-share.mjs';
import {shareAddress} from './share-text.mjs';
import {mediaLink} from './media-link.mjs';

const form = document.getElementById('x-link-form');
const input = document.getElementById('x-link-input');
const submit = form.querySelector('button');
const choices = document.getElementById('x-link-items');
const status = document.getElementById('x-link-result');
let active, generation = 0;
export {parseXPostLink,blueskyPostLink};

function reset() {
  ++generation;
  active?.abort();
  active = null;
  choices.replaceChildren();
  delete status.dataset.jobId;
  status.textContent = '';
  submit.disabled = false;
}

function waitForPublicPlayer(postId, signal) {
  const url = publicWidgetUrl(postId);
  const iframe = document.createElement('iframe');
  iframe.hidden = true;
  iframe.credentialless = true;
  iframe.referrerPolicy = 'no-referrer';
  iframe.setAttribute('sandbox','allow-scripts allow-same-origin');
  return new Promise((resolve,reject) => {
    function cleanup() {
      clearTimeout(timer);
      window.removeEventListener('message', received);
      signal.removeEventListener('abort', aborted);
      iframe.remove();
    }
    function aborted() { cleanup(); reject(new DOMException('已取消', 'AbortError')); }
    function received(event) {
      if (event.source !== iframe.contentWindow || event.origin !== 'https://platform.twitter.com' ||
          event.data?.type !== 'VP_PUBLIC_X_SOURCE' || event.data.postId !== postId || typeof event.data.source !== 'string') return;
      const source = event.data.source;
      cleanup();
      resolve(source);
    }
    const timer = setTimeout(() => {
      cleanup();
      reject(Error('X 暂未返回这个公开帖子，请检查链接或稍后重试。'));
    }, 20000);
    signal.addEventListener('abort', aborted, {once:true});
    window.addEventListener('message', received);
    iframe.src = url;
    document.body.append(iframe);
  });
}

async function download(item, source, version, page, requestedOrdinal) {
  submit.disabled = true;
  input.disabled = true;
  for (const button of choices.children) button.disabled = true;
  status.textContent = '正在获取 MP4…';
  try {
    const [tab] = await chrome.tabs.query({active:true, lastFocusedWindow:true});
    if (page && tab?.id !== page.id) throw Error('当前标签页已切换，请重新打开视频口袋。');
    const result = await chrome.runtime.sendMessage({type:'X_LINK_SAVE', tabId:tab?.id,
      ...(page && {pageOrdinal:page.ordinal}),...(requestedOrdinal !== undefined && {requestedOrdinal}),postId:item.parentPostId || item.postId,mediaPostId:item.postId, index:item.index, mediaId:item.mediaId, poster:item.poster, source});
    if (!result?.ok || !Number.isInteger(result.id)) throw Error(result?.error || '下载未开始，请重试。');
    const dimensions=result.width && result.height ? '（'+result.width+'×'+result.height+'）' : '';
    if (generation === version) status.textContent = (item.parentPostId ? '引用帖第 ' : '第 ') + (item.index + 1) + ' 段'+dimensions+'已开始下载，可按 Ctrl+J 查看。';
  } catch (error) {
    if (generation === version) status.textContent = error.message;
  } finally {
    input.disabled = false;
    if (generation === version) {
      submit.disabled = false;
      for (const button of choices.children) button.disabled = false;
    }
  }
}

async function findPost(page) {
  if (submit.disabled) return;
  reset();
  document.getElementById(page ? 'x-current-result' : 'x-links').append(choices,status);
  let address;
  try { address=page ? page.url : shareAddress(input.value); }
  catch(error){status.textContent=error.message;return;}
  const post=parseXPostLink(address);
  const clip=!page && streamablePage(address);
  const bluesky=blueskyPostLink(address);
  const bili=!page && biliShare(address);
  const file=!page && mediaLink(address);
  if (!post && !clip && !file && !bluesky && !bili) { status.textContent = '请粘贴哔哩哔哩 BV 视频、X、Bluesky、Streamable 的帖子链接，或 MP4、WebM、M3U8、MPD 视频链接。'; input.focus(); return; }
  const version = generation;
  active = new AbortController();
  submit.disabled = true;
  status.textContent = bili ? '正在识别 B 站视频和分 P…' : clip || file ? '正在读取链接…' : '正在读取公开帖子，请保持面板打开…';
  try {
    if (bili) {
      input.disabled=true;
      const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
      const reply=await chrome.runtime.sendMessage({type:'BILI_LINK_SAVE',tabId:tab?.id,page:address});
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
        status.textContent='正在下载第 '+target.part+' P。可以关闭面板，请保持视频网页打开。';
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
        status.textContent='正在下载并核对原始 MP4，可以关闭面板。';
      }
      return;
    }
    if (clip || file) {
      input.disabled=true;
      try {
        const [tab]=await chrome.tabs.query({active:true,lastFocusedWindow:true});
        const message=file ? {type:'MEDIA_LINK_SAVE',url:file.url} : {type:'STREAMABLE_LINK_SAVE',page:clip};
        const reply=await chrome.runtime.sendMessage({...message,tabId:tab?.id});
        if (!reply?.ok || !reply.accepted) throw Error(reply?.error || '下载未开始，请重试。');
        if (generation===version) {
          status.textContent='已开始下载，可以关闭面板。';
          if (reply.jobId) status.dataset.jobId=reply.jobId;
        }
      } finally { input.disabled=false; }
      return;
    }
    const source = await waitForPublicPlayer(post.postId, active.signal);
    const items = await readXPostLinkItems(post.postId, source, post.ordinal);
    if (generation !== version) return;
    if (!items.length) throw Error('这条公开帖子没有可直接保存的 MP4。');
    const selected = post.ordinal === null ? items.find(i => i.onlyVideo)
      : items.find(i => i.videoOrder && i.index + 1 === post.ordinal);
    if (selected) { await download(selected, source, version, page, post.ordinal); return; }
    if (post.ordinal !== null && items.every(i => i.videoOrder)) throw Error('这个位置没有可直接下载的视频。请检查链接末尾的视频序号。');
    for (const item of items) {
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'choice';
      const label = document.createElement('span'), detail = document.createElement('small');
      label.textContent = item.label; detail.textContent = item.detail;
      button.append(label, detail);
      button.addEventListener('click', () => { if (version === generation && !submit.disabled) void download(item,source,version,page); });
      choices.append(button);
    }
    status.textContent = '点想保存的那一段即可下载。';
  } catch (error) {
    if (generation === version) status.textContent = error.message;
  } finally {
    if (generation === version) { active = null; submit.disabled = false; input.disabled = false; }
  }
}
export function downloadCurrentPost(tab) {
  const post = parseXPostLink(tab.url);
  if ((!post && !blueskyPostLink(tab.url)) || submit.disabled) return;
  return findPost({id:tab.id,url:tab.url,ordinal:post?.ordinal});
}
form.addEventListener('submit', event => { event.preventDefault(); void findPost(); });
input.addEventListener('input', reset);
input.addEventListener('paste',event=>{
  const text=event.clipboardData?.getData('text/plain');
  if(!text || !/[\r\n]/.test(text))return;
  event.preventDefault();
  input.setRangeText(text.replace(/[\r\n]+/g,' '),input.selectionStart,input.selectionEnd,'end');
  reset();
});
window.addEventListener('pagehide', reset);
