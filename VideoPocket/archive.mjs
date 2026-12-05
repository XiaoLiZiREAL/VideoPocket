import {readBytes} from './media-fetch.mjs';

const site='https://archive.org';
const safeName=name=>typeof name==='string' && name.length<=1024 && !/[\\?#\x00-\x1f\x7f]/.test(name) &&
  name.split('/').every(p=>p && p!=='.' && p!=='..');
const ext=name=>/\.(mp4|m4v|webm|mkv|avi|mov|mpg|mpeg|ogv|flv|wmv|m2ts)$/i.exec(name)?.[1].toLowerCase();
const restricted=v=>v!=null && ![false,0,'false','0',''].includes(v);
export function archivePage(value){
  try{
    const u=new URL(value);
    if(u.origin!==site || u.password || u.username || u.href.length>4096)return null;
    const m=/^\/(?:details|embed)\/([\w-][\w.-]{0,127})(?:\/(.+?))?\/?$/.exec(u.pathname);
    if(!m)return null;
    const name=m[2]?m[2].split('/').map(s=>{const d=decodeURIComponent(s);if(d.includes('/'))throw Error();return d;}).join('/'):null;
    if(name!==null && !safeName(name))return null;
    return {id:m[1],name,page:site+'/details/'+m[1]+(name?'/'+name.split('/').map(encodeURIComponent).join('/'):'')};
  }catch{return null;}
}
export function archiveEmbed(value,base){
  if(typeof value!=='string' || !value.trim() || value.length>4096)return null;
  try{
    const u=new URL(value,base);
    if(!u.pathname.startsWith('/embed/') || u.hash)return null;
    // Start offsets affect the player only. This action offers the full
    // downloadable files. Do not reinterpret selectors for other playlists.
    for(const [key,v] of u.searchParams){
      if(key!=='start' || !/^\d{1,8}(?:\.\d{1,3})?$/.test(v) || u.searchParams.getAll(key).length!==1)return null;
    }
    return archivePage(u.href);
  }catch{return null;}
}
export function archiveFiles(page,data){
  const m=data?.metadata;
  if(!page || m?.identifier!==page.id || m.mediatype!=='movies' ||
    [data?.is_dark,data?.is_lending,m['access-restricted-item'],m['access-restricted'],m.nodownload,m['no-download']].some(restricted) || !Array.isArray(data.files))
    throw Error('这个条目没有公开可下载的视频文件。');
  const names=new Set(),items=[];
  for(const f of data.files){
    if(!safeName(f?.name) || page.name && f.name!==page.name || !ext(f.name))continue;
    if(names.has(f.name))throw Error('文件列表出现重名，请打开条目核对。');names.add(f.name);
    if(restricted(f.private) || restricted(f.hidden) || !['original','derivative'].includes(f.source) ||
      !/^[0-9a-f]{40}$/i.test(f.sha1) || !Number.isSafeInteger(+f.size) || +f.size<=0)continue;
    items.push({name:f.name,ext:ext(f.name),original:f.source==='original',size:+f.size,sha1:f.sha1.toLowerCase(),
      width:Number(f.width)||0,height:Number(f.height)||0,parent:f.original||null,
      url:site+'/download/'+page.id+'/'+f.name.split('/').map(encodeURIComponent).join('/')});
  }
  items.sort((a,b)=>Number(b.original)-Number(a.original) || b.width*b.height-a.width*a.height || a.name.localeCompare(b.name));
  const first=items[0];
  const auto=items.length===1 || first?.original && items.slice(1).every(f=>!f.original && f.parent===first.name);
  return {items,auto:auto?first:null};
}
export async function getArchiveFiles(page,signal){
  const {bytes}=await readBytes(site+'/metadata/'+page.id,{signal,limit:8*1024*1024,exactPublicUrl:true});
  return archiveFiles(page,JSON.parse(new TextDecoder().decode(bytes)));
}
export async function publicArchiveFile(page,file,signal){
  const response=await fetch(file.url,{method:'HEAD',credentials:'omit',redirect:'follow',referrerPolicy:'no-referrer',signal});
  const u=new URL(response.url),suffix='/items/'+page.id+'/'+file.name;
  const path=decodeURIComponent(u.pathname);
  if(response.status!==200 || u.protocol!=='https:' || u.username || u.password || u.port ||
    !(u.origin===site && path==='/download/'+page.id+'/'+file.name ||
      u.hostname.endsWith('.archive.org') && (path===suffix || /^\/\d+\/items\//.test(path) && path.slice(path.indexOf('/items/'))===suffix)) ||
    Number(response.headers.get('content-length'))!==file.size ||
    !/^(video\/[\w.+-]+|application\/(octet-stream|ogg|x-matroska))(?:\s*;|$)/i.test(response.headers.get('content-type')||''))
    throw Error('网站没有返回所选的完整公开视频文件。');
  return u.href;
}
