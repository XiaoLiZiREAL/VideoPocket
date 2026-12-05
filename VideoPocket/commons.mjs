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
    const kind=/\.(webm|mp4|ogv)$/i.exec(name)?.[1].toLowerCase();
    if(!name || name.length>255 || /[\/\\|#<>\[\]{}\u0000-\u001f]/.test(name) || !kind)return null;
    return {name,page:host+'/wiki/File:'+encodeURIComponent(name),kind};
  }catch{return null;}
}
export function wikipediaOriginal(page,resource,sources){
  try{
    if(!/^https:\/\/[a-z0-9-]+(?:\.m)?\.wikipedia\.org$/.test(page.origin) || !page.pathname.startsWith('/wiki/') ||
      page.searchParams.has('oldid') || page.searchParams.has('diff') || !resource || !sources.length)return null;
    const file=new URL(resource,page);
    if(file.origin!==page.origin || file.username || file.password || file.search || file.hash || !file.pathname.startsWith('/wiki/File:'))return null;
    const desc=commonsVideo(host+file.pathname);
    if(!desc)return null;
    let directory;
    for(const address of sources){
      const u=new URL(address,page),parts=u.pathname.split('/');
      if(u.origin!=='https://upload.wikimedia.org' || u.username || u.password || parts[1]!=='wikipedia' || parts[2]!=='commons')return null;
      const trans=parts[3]==='transcoded',i=trans?4:3;
      if(parts.length!==i+(trans?4:3) || !/^[a-f0-9]$/.test(parts[i]) || !/^[a-f0-9]{2}$/.test(parts[i+1]) ||
        parts[i]!==parts[i+1][0] || norm(decodeURIComponent(parts[i+2]))!==desc.name ||
        (trans && !norm(decodeURIComponent(parts[i+3])).startsWith(desc.name+'.')))return null;
      if(directory && directory!==parts[i+1])return null;directory=parts[i+1];
    }
    return desc;
  }catch{return null;}
}
export function originalInfo(page,json){
  const pages=json?.query?.pages;
  if(!page || !Array.isArray(pages) || pages.length!==1)return null;
  const p=pages[0],meta=p?.imageinfo?.[0];
  if(p?.ns!==6 || p.missing || p.imagerepository!=='local' || typeof p.title!=='string' || !p.title.startsWith('File:') ||
    !Number.isSafeInteger(meta?.size) || meta.size<=0 || !(meta.width>0 && meta.height>0) ||
    !(page.kind==='ogv'?['application/ogg','video/ogg'].includes(meta.mime):meta.mime==='video/'+page.kind))return null;
  const name=norm(p.title.slice(5));
  if(name!==page.name && name!==page.name.charAt(0).toUpperCase()+page.name.slice(1))return null;
  try{
    const u=new URL(meta.url),m=/^\/wikipedia\/commons\/([0-9a-f])\/([0-9a-f]{2})\/([^/]+)$/.exec(u.pathname);
    if(u.origin!=='https://upload.wikimedia.org' || u.password || u.username || !m ||
      m[2][0]!==m[1] || norm(decodeURIComponent(m[3]))!==name || u.hash ||
      [...u.searchParams.keys()].some(k=>!['utm_source','utm_campaign','utm_content'].includes(k)))return null;
    return {url:u.href,size:meta.size,...(page.kind==='ogv' && {width:meta.width,height:meta.height})};
  }catch{return null;}
}

// Ogg can multiplex a Skeleton stream or audio before the Theora header.
// Inspect complete beginning-of-stream pages; text in comments is not a track.
export function theoraHeader(bytes,width,height){
  for(let p=0;p+27<=bytes.length;){
    if(String.fromCharCode(...bytes.subarray(p,p+4))!=='OggS' || bytes[p+4]!==0 || bytes[p+5]!==2 ||
      bytes.subarray(p+18,p+22).some(x=>x!==0))return false;
    const count=bytes[p+26],start=p+27+count;
    if(!count || start>bytes.length)return false;
    let end=start;for(let i=p+27;i<start;i++)end+=bytes[i];
    if(end>bytes.length)return false;
    const data=bytes.subarray(start,end);
    const n=i=>data[i]*65536+data[i+1]*256+data[i+2];
    if(bytes[p+27]===42 && data[0]===128 && String.fromCharCode(...data.subarray(1,7))==='theora' &&
      data[7]===3 && n(14)===width && n(17)===height)return true;
    p=end;
  }
  return false;
}
export async function verifyOriginalOgv(blob,info,signal){
  signal?.throwIfAborted();
  if(!info || blob.size!==info.size)throw Error('网站返回的文件大小与原片信息不同。');
  const bytes=new Uint8Array(await blob.slice(0,65536).arrayBuffer());
  if(!theoraHeader(bytes,info.width,info.height))throw Error('这个 OGV 文件没有可确认的 Theora 视频轨道，请选择网页列出的转码版。');
  // The largest Ogg page is 65,307 bytes. A complete file must end exactly
  // on a final page boundary, even when the last packet has no payload.
  const tail=new Uint8Array(await blob.slice(-65307).arrayBuffer());
  for(let p=tail.length-27;p>=0;p--){
    if(tail[p]!==79 || tail[p+1]!==103 || tail[p+2]!==103 || tail[p+3]!==83 || tail[p+4]!==0 || !(tail[p+5]&4))continue;
    const n=tail[p+26],start=p+27+n;if(start>tail.length)continue;
    let end=start;for(let i=p+27;i<start;i++)end+=tail[i];
    if(end===tail.length){signal?.throwIfAborted();return;}
  }
  throw Error('OGV 原片结尾不完整，请重新下载。');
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
