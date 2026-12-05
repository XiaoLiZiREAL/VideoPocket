import {xQuotePermalink} from './page-link.mjs';
import {canonicalXShareLink} from './x-widget-source.mjs';

// Treat publisher embed code as clipboard text. Never attach the template or
// visit the widget script, short links, or media mentioned inside the post.
export function pastedXEmbed(text){
  if(typeof text!=='string' || !/^\s*<(?:blockquote|iframe)\b/i.test(text))return null;
  const invalid=()=>{throw Error('这段嵌入代码没有唯一可确认的 X 帖子，请复制原帖链接。');};
  if(text.length>32768)invalid();
  const t=document.createElement('template');t.innerHTML=text;
  const root=t.content,els=[...root.children],first=els[0];
  if(!first || els.length>2 || [...root.childNodes].some(n=>n.nodeType===3 && n.textContent.trim()) ||
    (els[1] && (els[1].tagName!=='SCRIPT' || !/^https:\/\/platform\.(?:twitter|x)\.com\/widgets\.js$/.test(els[1].getAttribute('src') || '') || els[1].textContent.trim())) ||
    first.matches('[hidden],[inert],[aria-hidden="true"]') || first.querySelector('iframe,blockquote,script,base'))invalid();
  let raw;
  if(first.matches('blockquote.twitter-tweet,blockquote.twitter-video'))raw=xQuotePermalink(first);
  if(first.tagName==='IFRAME' && !first.hasAttribute('srcdoc')){
    const src=first.getAttribute('src');
    if(/^https:\/\/platform\.(?:twitter|x)\.com\//i.test(src || ''))raw=src;
  }
  return canonicalXShareLink(raw) || invalid();
}
