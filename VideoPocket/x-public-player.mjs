import {publicWidgetUrl} from './x-widget-source.mjs';

export function waitForPublicPlayer(postId, signal) {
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
      reject(Object.assign(Error('X 暂未返回这个公开帖子，请检查链接或稍后重试。'),{code:'X_PUBLIC_TIMEOUT'}));
    }, 20000);
    signal.addEventListener('abort', aborted, {once:true});
    window.addEventListener('message', received);
    iframe.src = url;
    document.body.append(iframe);
  });
}
