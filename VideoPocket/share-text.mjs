import {xShortLink} from './x-short.mjs';
import {bareXChatLinks,xChatPostUrl,officialTextPost} from './x-chat-link.mjs';
import {canonicalXShareLink} from './x-widget-source.mjs';

export function bareXShortLinks(text){
  if(typeof text!=='string' || text.length>32768)return [];
  const result=[];
  for(const m of text.matchAll(/(?:^|[\s（(【「“，。：])((?:pic\.(?:x|twitter)\.com|t\.co)\/[a-z\d]{1,32}\/?)(?=$|[\s）)】」”，。！？；!])/gi)){
    const url=xShortLink(m[1]);if(url)result.push(url);
  }
  return result;
}

export function shareAddress(value) {
  if(typeof value!=='string' || value.length>32768)return '';
  const text=value.trim();
  if(!text)return '';
  // A standalone URL can contain literal Unicode punctuation in a filename or signature.
  if(/^https?:\/\//i.test(text) && !/\s/.test(text) && !/[，。！？；]https?:\/\//i.test(text))return text;
  const links=[];
  for(const m of text.matchAll(/https?:\/\/[^\s<>"“”‘’【】《》，。！？；]+/gi)) {
    let link=m[0];
    const opener=text[m.index-1], end=opener==='('?')':opener==='['?']':opener==='（'?'）':null;
    if(end && link.endsWith(end))link=link.slice(0,-1);
    links.push(link);
  }
  const bare=bareXShortLinks(text),chat=bareXChatLinks(text);
  const alias=link=>xChatPostUrl(link.replace(/[」）】\]'",.;]+$/,''));
  const native=link=>officialTextPost(link.replace(/[」）】\]'",.;]+$/,''));
  const hasChat=chat.length || links.some(alias) || new Set(links).size>1;
  const unique=[...new Set([...links.map(link=>alias(link) || (!officialTextPost(link) && native(link)) || (hasChat && (native(link) || canonicalXShareLink(link))) || (bare.length?(xShortLink(link) || link):link)),...bare,...chat])];
  if(unique.length>1)throw Error('这段文字里有多个链接，请只粘贴想下载的那一个。');
  return unique[0] || text;
}
