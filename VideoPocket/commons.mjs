import {readBytes} from './media-fetch.mjs';

const host='https://commons.wikimedia.org';
const norm=s=>s.normalize('NFC').replace(/ /g,'_');
export function commonsDescription(raw){
  try{const u=new URL(raw);return [host,'https://commons.m.wikimedia.org'].includes(u.origin) && /^\/wiki\/File:/i.test(u.pathname);}
  catch{return false;}
}
export function commonsVideo(raw){
  if(typeof raw!=='string' || raw.length>4096 || !commonsDescription(raw))return null;
  try{
    const u=new URL(raw);
    if(u.username || u.password || [...u.searchParams.keys()].some(k=>k!=='uselang'))return null;
    const name=norm(decodeURIComponent(u.pathname.slice(11)));
    if(u.hash && !['#file','#filelinks'].includes(u.hash) && norm(decodeURIComponent(u.hash))!=='#/media/File:'+name)return null;
    if(!name || name.length>255 || /[\/\\|#<>\[\]{}\u0000-\u001f]/.test(name) || !/\.(webm|mp4)$/i.test(name))return null;
    return {name,page:host+'/wiki/File:'+encodeURIComponent(name),kind:/\.webm$/i.test(name)?'webm':'mp4'};
  }catch{return null;}
}
export function originalInfo(page,json){
  const pages=json?.query?.pages;
  if(!page || !Array.isArray(pages) || pages.length!==1)return null;
  const p=pages[0],meta=p?.imageinfo?.[0];
  if(p?.ns!==6 || p.missing || p.imagerepository!=='local' || typeof p.title!=='string' || !p.title.startsWith('File:') ||
    !Number.isSafeInteger(meta?.size) || meta.size<=0 || !(meta.width>0 && meta.height>0) || meta.mime!=='video/'+page.kind)return null;
  const name=norm(p.title.slice(5));
  if(name!==page.name && name!==page.name.charAt(0).toUpperCase()+page.name.slice(1))return null;
  try{
    const u=new URL(meta.url),m=/^\/wikipedia\/commons\/([0-9a-f])\/([0-9a-f]{2})\/([^/]+)$/.exec(u.pathname);
    if(u.origin!=='https://upload.wikimedia.org' || u.password || u.username || !m ||
      m[2][0]!==m[1] || norm(decodeURIComponent(m[3]))!==name || u.hash ||
      [...u.searchParams.keys()].some(k=>!['utm_source','utm_campaign','utm_content'].includes(k)))return null;
    return {url:u.href,size:meta.size};
  }catch{return null;}
}
export async function resolveCommons(pageUrl,signal){
  const page=commonsVideo(pageUrl);if(!page)throw Error('无法确认这个共享资源视频文件页。');
  const api=new URL('/w/api.php',host);
  api.search=new URLSearchParams({action:'query',format:'json',formatversion:'2',prop:'imageinfo',iiprop:'url|mime|size|sha1',titles:'File:'+page.name});
  const {bytes}=await readBytes(api.href,{signal,limit:256*1024,exactPublicUrl:true});
  const info=originalInfo(page,JSON.parse(new TextDecoder().decode(bytes)));
  if(!info)throw Error('维基共享资源没有提供这个文件的可确认视频原片。');
  return info;
}
