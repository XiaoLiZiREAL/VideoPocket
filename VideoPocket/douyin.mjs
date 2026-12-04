import {readShortRedirect} from './short-redirect.mjs';
import {readVideoFile} from './mp4-file.mjs';

export function douyinPost(value){
  if(typeof value!=='string'||value.length>4096)return null;
  try{
    const u=new URL(value);
    if(u.username || u.password)return null;
    const routes={'https://www.douyin.com':/^\/video\/(\d{12,22})\/?$/,'https://www.iesdouyin.com':/^\/share\/video\/(\d{12,22})\/?$/,'https://jingxuan.douyin.com':/^\/m\/video\/(\d{12,22})\/?$/};
    const id=u.origin==='https://open.douyin.com' && u.pathname==='/player/video' && u.searchParams.getAll('vid').length===1 ?
      u.searchParams.get('vid') : routes[u.origin]?.exec(u.pathname)?.[1];
    if(u.searchParams.getAll('modal_id').some(value=>value!==id))return null;
    return /^\d{12,22}$/.test(id || '')?{id,page:'https://www.douyin.com/video/'+id}:null;
  }catch{return null;}
}
export function douyinShort(value){
  if(typeof value!=='string' || value.length>4096)return null;
  const m=/^(?:https?:\/\/)?v\.douyin\.com\/([a-z0-9_-]{3,32})\/?(?:[?#][^\s]*)?$/i.exec(value.trim());
  return m?'https://v.douyin.com/'+m[1]+'/':null;
}
export function douyinRedirect(status,headers){
  if(![301,302,303,307,308].includes(status)||!Array.isArray(headers))return null;
  const values=headers.filter(h=>h.name.toLowerCase()==='location');
  return values.length===1?douyinPost(values[0].value)?.page || null:null;
}
export async function resolveDouyinShort(value,signal,api=chrome){
  const url=douyinShort(value);if(!url)throw Error('抖音短链接格式不正确。');
  return readShortRedirect(url,signal,api,douyinRedirect,null,'这个短链接未指向一条可识别的抖音视频，可能是图文或已失效。');
}
export function douyinMedia(raw,id){
  if(raw?.id!==id || typeof raw.url!=='string' || raw.url.length>16384 ||
    !Number.isFinite(raw.duration) || raw.duration<=0 || !Number.isSafeInteger(raw.width) || raw.width<=0 ||
    !Number.isSafeInteger(raw.height) || raw.height<=0)return null;
  try{
    const u=new URL(raw.url);
    if(u.protocol!=='https:' || !/^v\d+[a-z0-9-]*\.douyinvod\.com$/.test(u.hostname) || u.username || u.password || u.port || u.hash)return null;
    return {url:u.href,width:raw.width,height:raw.height,duration:raw.duration};
  }catch{return null;}
}
function fromPlayer(id,signal){
  signal.throwIfAborted();
  const origin='https://open.douyin.com',frame=document.createElement('iframe');
  frame.hidden=true;frame.credentialless=true;frame.referrerPolicy='no-referrer';
  frame.setAttribute('sandbox','allow-scripts allow-same-origin');
  return new Promise((resolve,reject)=>{
    function done(err,value){clearTimeout(timer);window.removeEventListener('message',receive);signal.removeEventListener('abort',cancel);if(err){frame.remove();reject(err);}else resolve({...value,release:()=>frame.remove()});}
    function cancel(){done(signal.reason);}
    function receive(e){if(e.origin!==origin || e.source!==frame.contentWindow || e.data?.type!=='VP_DOUYIN_PUBLIC_PLAYER')return;
      const media=douyinMedia(e.data,id);if(!media)return;
      if(e.data.failed){done(Error('抖音播放器没有允许读取完整视频文件。'));return;}
      if(!(e.data.body instanceof ReadableStream) || (e.data.size!==null && (!Number.isSafeInteger(e.data.size) || e.data.size<32 || e.data.size>4*1024**3)))return;
      done(null,{...media,body:e.data.body,size:e.data.size});}
    const timer=setTimeout(()=>done(Error('抖音官方播放器未提供可确认的公开视频。请打开原帖查看。')),25000);
    window.addEventListener('message',receive);signal.addEventListener('abort',cancel,{once:true});
    frame.src=origin+'/player/video?vid='+id+'&autoplay=0';document.body.append(frame);
  });
}
async function verify(blob,media,signal){
  signal.throwIfAborted();
  const url=URL.createObjectURL(blob),v=document.createElement('video');v.preload='metadata';
  try{
    await new Promise((ok,no)=>{
      function abort(){end(signal.reason);}
      function end(error){clearTimeout(timer);v.onloadedmetadata=null;v.onerror=null;signal.removeEventListener('abort',abort);error?no(error):ok();}
      const error=()=>Error('保存的文件与抖音播放器的画面尺寸或时长不符。');
      const timer=setTimeout(()=>end(error()),12000);
      v.onloadedmetadata=()=>end(v.videoWidth===media.width && v.videoHeight===media.height && Math.abs(v.duration-media.duration)<0.25?null:error());
      v.onerror=()=>end(error());signal.addEventListener('abort',abort,{once:true});v.src=url;
    });
  }finally{v.removeAttribute('src');v.load();URL.revokeObjectURL(url);}
}
export async function saveDouyinPost(page,makeSink,signal,onProgress){
  const post=douyinPost(page);
  if(!post)throw Error('请输入完整的抖音视频链接。');
  const media=await fromPlayer(post.id,signal);
  let file;
  try{
    const response=new Response(media.body,{headers:{'content-type':'video/mp4',...(media.size!==null && {'content-length':String(media.size)})}});
    file=await readVideoFile(media.url,makeSink,{signal},media.size??undefined,onProgress,'mp4',{response,controller:{abort:media.release}});
    await verify(file.blob,media,signal);return file;
  }catch(e){await file?.clean?.();throw e;}finally{media.release();}
}
