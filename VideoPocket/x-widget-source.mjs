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
function widgetRequest(frameUrl, source) {
  const frame = endpoint(frameUrl);
  const request = endpoint(source);
  const postId = frame?.searchParams.get('id');
  if (!frame || !embedOrigins.has(frame.origin) || frame.pathname !== '/embed/Tweet.html' ||
      frame.searchParams.getAll('id').length !== 1 || !/^\d{1,22}$/.test(postId || '') ||
      request?.origin !== 'https://cdn.syndication.twimg.com' || request.pathname !== '/tweet-result' || request.hash ||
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
    return xWidgetItems(JSON.parse(text + decoder.decode()), postId);
  } catch {
    throw new Error('暂时未能读取 X 提供的视频信息，请稍后重试。');
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}
