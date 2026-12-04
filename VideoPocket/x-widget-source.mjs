import {xWidgetItems} from './x-player.mjs';

const embedOrigins = new Set(['https://platform.twitter.com', 'https://platform.x.com']);
const maxMetadataBytes = 512 * 1024;

function endpoint(value) {
  if (typeof value !== 'string' || value.length > 16384) return null;
  try {
    const url = new URL(value);
    return !url.username && !url.password ? url : null;
  } catch { return null; }
}

// Keep the exact request made by this widget, including its site-supplied query.
function widgetPost(frameUrl) {
  const frame = endpoint(frameUrl);
  const postId = frame?.searchParams.get('id');
  return frame && embedOrigins.has(frame.origin) && frame.pathname === '/embed/Tweet.html' &&
    frame.searchParams.getAll('id').length === 1 && /^\d{1,22}$/.test(postId || '') ? postId : null;
}

function widgetRequest(frameUrl, source) {
  const postId = widgetPost(frameUrl), request = endpoint(source);
  if (!postId || request?.origin !== 'https://cdn.syndication.twimg.com' || request.pathname !== '/tweet-result' || request.hash ||
      request.searchParams.getAll('id').length !== 1 || request.searchParams.get('id') !== postId) {
    throw new Error('这张 X 视频卡片已变化，请刷新页面后重试。');
  }
  return {postId, url: request.href};
}

export async function readXWidgetItems(frameUrl, source, revalidate = false) {
  const {postId, url} = widgetRequest(frameUrl, source);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 10000);
  try {
    const response = await fetch(url, {credentials: 'omit', referrerPolicy: 'no-referrer', redirect: 'error',
      signal: controller.signal, cache: revalidate ? 'no-cache' : 'default'});
    if (response.status !== 200 || response.redirected || (response.url && response.url !== url) || !response.body ||
        !/^application\/json(?:\s*;|$)/i.test(response.headers.get('content-type') || '') ||
        Number(response.headers.get('content-length')) > maxMetadataBytes) throw new Error();
    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let bytes = 0, text = '';
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > maxMetadataBytes) throw new Error();
      text += decoder.decode(value, {stream: true});
    }
    const post = JSON.parse(text + decoder.decode());
    const author = typeof post?.user?.screen_name === 'string' && /^[a-z0-9_]{1,15}$/i.test(post.user.screen_name)
      ? '@' + post.user.screen_name : '';
    return xWidgetItems(post, postId).map(item => {
      const duration = post.mediaDetails[item.index].video_info?.duration_millis;
      const seconds = Number.isSafeInteger(duration) && duration > 0 ? Math.round(duration / 1000) : 0;
      const label = (author || 'X 帖子 ' + postId) + ' · 第 ' + (item.index + 1) + ' 段';
      const detail = seconds ? Math.floor(seconds / 60) + ':' + String(seconds % 60).padStart(2, '0') + ' · MP4' : 'MP4';
      return {...item, label, detail};
    });
  } catch {
    throw new Error('暂时未能读取 X 提供的视频信息，请稍后重试。');
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

// Popup selections name a particular embedded document and post, even if another
// card on the same page displays exactly the same title and ordinal.
export async function widgetPopupChoices(tabId) {
  const frames = await chrome.webNavigation.getAllFrames({tabId}).catch(() => []);
  const groups = await Promise.all((frames || []).filter(f => f.documentId && widgetPost(f.url)).map(async frame => {
    const postId = widgetPost(frame.url);
    const reply = await chrome.tabs.sendMessage(tabId, {type:'VP_X_WIDGET_CHOICES'}, {documentId:frame.documentId}).catch(() => null);
    if (reply?.postId !== postId || !Array.isArray(reply.items)) return [];
    return reply.items.map(({index,mediaId,label,detail}) => ({
      url:['vp-x-widget',frame.documentId,postId,index,mediaId].join(':'),
      kind:'x-widget', ext:'mp4', title:label, detail
    }));
  }));
  return groups.flat();
}

export async function saveWidgetPopupChoice(tabId, key) {
  const match = /^vp-x-widget:([\w-]{1,128}):(\d{1,22}):(\d{1,3}):([\w-]{1,128})$/.exec(key);
  const message = '这条 X 视频已切换，请重新打开视频口袋。';
  if (!match) throw new Error(message);
  const [,documentId,postId,index,mediaId] = match;
  const result = await chrome.tabs.sendMessage(tabId, {type:'VP_X_WIDGET_PICK', postId, index:Number(index), mediaId},
    {documentId}).catch(() => null);
  if (!result?.ok || !Number.isInteger(result.id)) throw new Error(result?.error || message);
  return result;
}
