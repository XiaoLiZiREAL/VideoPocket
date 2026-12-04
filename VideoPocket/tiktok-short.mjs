import {tikTokPostLink} from './tiktok.mjs';
import {readShortRedirect} from './short-redirect.mjs';

export function tikTokShort(value){
  if(typeof value!=='string' || value.length>4096)return null;
  const m=/^(?:https?:\/\/)?(v[mt]\.tiktok\.com|www\.tiktok\.com\/t)\/([a-z0-9]{4,32})\/?(?:[?#][^\s]*)?$/i.exec(value.trim());
  return m?'https://'+m[1].toLowerCase()+'/'+m[2]+'/':null;
}
export function tikTokShortHost(value){
  try{
    const u=new URL(value);
    return ['vt.tiktok.com','vm.tiktok.com'].includes(u.hostname) ||
      (u.hostname==='www.tiktok.com' && /^\/t(?:\/|$)/.test(u.pathname));
  }catch{return false;}
}
export function tikTokDestination(status,headers){
  if(![301,302,303,307,308].includes(status) || !Array.isArray(headers))return null;
  const locations=headers.filter(h=>h.name.toLowerCase()==='location');
  if(locations.length!==1)return null;
  return tikTokPostLink(locations[0].value)?.page || null;
}
export async function resolveTikTokShort(value,cancel,api=chrome){
  const url=tikTokShort(value);
  if(!url)throw Error('TikTok 短链接格式不正确。');
  return readShortRedirect(url,cancel,api,tikTokDestination,null,'TikTok 短链接没有指向可识别的视频帖子，可能已过期。请粘贴完整帖子链接。');
}
