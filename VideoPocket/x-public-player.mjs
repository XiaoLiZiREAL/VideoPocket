import {publicWidgetUrl} from './x-widget-source.mjs';

export function waitForPublicPlayer(postId, signal, checkDeclaredFile=false) {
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
      if (event.source !== iframe.contentWindow || event.origin !== 'https://platform.twitter.com' || event.data?.postId!==postId)return;
      if(event.data.type!=='VP_PUBLIC_X_SOURCE' || typeof event.data.source!=='string')return;
      const status=event.data.status,readable=[200,408,500,502,503,504].includes(status);
      if(checkDeclaredFile && Number.isInteger(status) && status>0 && !readable){
        cleanup();reject(Error('X 未提供这条帖子的公开附件。'));return;
      }
      const source = event.data.source;
      cleanup();
      resolve(checkDeclaredFile?{source,widgetReadable:event.data.widgetOK===true && readable}:source);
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
