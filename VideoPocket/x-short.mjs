import {readShortRedirect} from './short-redirect.mjs';
import {parseXPostLink} from './x-widget-source.mjs';

export function isXShortHost(value){
  try{return ['t.co','pic.twitter.com','pic.x.com'].includes(new URL(value).hostname.toLowerCase());}catch{return false;}
}
export function xShortLink(text){
  if(typeof text!=='string' || text.length>2048)return null;
  const match=/^(?:https?:\/\/)?(t\.co|pic\.(?:twitter|x)\.com)\/([a-z0-9]{1,32})\/?(?:[?#][^\s]*)?$/i.exec(text.trim());
  return match?'https://'+match[1].toLowerCase()+'/'+match[2]:null;
}

function postAddress(raw){
  if(typeof raw!=='string' || !/^https:\/\//i.test(raw))return null;
  const post=parseXPostLink(raw);
  return post?'https://x.com/i/status/'+post.postId+(post.ordinal?'/video/'+post.ordinal:''):null;
}
export function shortDestination(status,headers){
  if(![301,302,303,307,308].includes(status) || !Array.isArray(headers))return null;
  const values=headers.filter(h=>h.name.toLowerCase()==='location');
  if(values.length!==1 || !/^https:\/\//i.test(values[0].value || ''))return null;
  return postAddress(values[0].value);
}

// Accept the shortener's small static redirect document only when its three
// declarations agree. Nothing from the document is inserted or executed.
export function shortHtml(text){
  if(typeof text!=='string' || text.length>16384)return null;
  const m=/^\s*<head>\s*<noscript>\s*<meta\s+http-equiv="refresh"\s+content="0;URL=([^"<>\s]+)"\s*\/?>\s*<\/noscript>\s*<title>([^<>\s]+)<\/title>\s*<\/head>\s*<script>\s*window\.opener\s*=\s*null\s*;\s*location\.replace\(\s*("(?:[^"\\\r\n]|\\.)*")\s*\)\s*;?\s*<\/script>\s*$/i.exec(text);
  if(!m)return null;
  try{
    const ids=[m[1],m[2]].map(v=>postAddress(v.replace(/&amp;/gi,'&')));
    const script=postAddress(JSON.parse(m[3]));
    return script && ids.every(id=>id===script)?script:null;
  }catch{return null;}
}
async function readSmallHtml(response){
  if(!/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type') || '') || !response.body ||
     Number(response.headers.get('content-length'))>16384)return null;
  const reader=response.body.getReader(),decoder=new TextDecoder();
  let n=0,s='';
  for(;;){
    const {done,value}=await reader.read();if(done)break;
    n+=value.length;if(n>16384){await reader.cancel();return null;}
    s+=decoder.decode(value,{stream:true});
  }
  return shortHtml(s+decoder.decode());
}

// Manual redirect yields an opaque response to fetch. Observe the Location
// header on the extension's own anonymous request without following it.
export async function resolveXShortLink(address,cancel,api=chrome){
  const url=xShortLink(address);
  if(!url)throw Error('X 短链接格式不正确。');
  return readShortRedirect(url,cancel,api,shortDestination,readSmallHtml,'短链接未指向可识别的 X 帖子。请粘贴帖子的完整链接。');
}
