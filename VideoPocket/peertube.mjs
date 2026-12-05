import {readBytes} from './media-fetch.mjs';

const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/,short=/^[1-9A-HJ-NP-Za-km-z]{22}$/;
function https(s){
  if(typeof s!=='string' || s.length>16384)return null;
  try{const u=new URL(s);return u.protocol==='https:' && !u.username && !u.password?u:null;}catch{return null;}
}
export function peerPage(s){
  const u=https(s),id=u && /^\/(?:w|videos\/watch)\/([^/]+)\/?$/.exec(u.pathname)?.[1];
  return (uuid.test(id) || short.test(id))?{origin:u.origin,id}:null;
}
export function peerProof(page,canonical,embed){
  const req=peerPage(page),ref=peerPage(canonical),player=https(embed);
  if(!req || !ref || ref.origin!==req.origin || player?.origin!==req.origin || player.pathname!=='/videos/embed/'+ref.id ||
    (req.id!==ref.id && (uuid.test(req.id)===uuid.test(ref.id))))return null;
  return {page,canonical,embed};
}
export function peerFile(proof,data){
  if(!peerProof(proof?.page,proof?.canonical,proof?.embed))throw Error('未能确认 PeerTube 视频页。');
  const p=peerPage(proof.page),ids=[data?.uuid,data?.shortUUID];
  if(ids.some(id=>typeof id!=='string') || !uuid.test(ids[0]) || !short.test(ids[1]) || ![p.id,peerPage(proof.canonical).id].every(i=>ids.includes(i)) ||
    data.url!==p.origin+'/videos/watch/'+ids[0] || data.isLocal!==true || data.privacy?.id!==1 || data.isLive!==false)
    throw Error('无法确认这段视频的公开原始发布页。');
  if(data.downloadEnabled!==true)throw Error('发布方未开启这段视频的下载。');
  const raw=Array.isArray(data.files)?data.files:[],playlists=Array.isArray(data.streamingPlaylists)?data.streamingPlaylists:[];
  const tracks=playlists.flatMap(pl=>Array.isArray(pl?.files)?pl.files:[]),hasSound=[...raw,...tracks].some(f=>f?.hasAudio===true);
  const candidates=[];
  const fileAddress=(f,fragmented,res)=>{
    const u=https(f?.fileUrl),d=https(f?.fileDownloadUrl);
    const suffix=ids[0]+'-'+res+(fragmented?'-fragmented':'')+'.mp4';
    return u && d && u.origin===p.origin && d.origin===p.origin && !u.hash && !d.hash && !d.search && u.pathname.endsWith('.mp4') &&
      d.pathname===(fragmented?'/download/streaming-playlists/hls/videos/':'/download/web-videos/')+suffix ? u.href:null;
  };
  const validSize=f=>Number.isSafeInteger(f?.size) && f.size>=32;
  for(const [fragmented,files] of [[false,raw],[true,tracks]])for(const f of files){
    if(!f || f.hasVideo!==true || typeof f.hasAudio!=='boolean' || !validSize(f) ||
       ![f.width,f.height,f.resolution?.id].every(n=>Number.isInteger(n) && n>0 && n<=32768))continue;
    const url=fileAddress(f,fragmented,f.resolution.id);if(!url)continue;
    let extra;
    if(hasSound && !f.hasAudio){
      if(!fragmented || !Number.isSafeInteger(data.duration) || data.duration<1)continue;
      const owners=playlists.filter(pl=>Array.isArray(pl?.files) && pl.files.includes(f));
      if(owners.length!==1)continue;
      const companions=owners[0].files.filter(a=>a?.hasAudio===true && a.hasVideo===false);
      const a=companions[0],audioUrl=a && fileAddress(a,true,0);
      if(companions.length!==1 || !audioUrl || audioUrl===url || a.resolution?.id!==0 || !validSize(a))continue;
      extra={url:audioUrl,size:a.size,duration:data.duration};
    }
    candidates.push({kind:'mp4',url,title:(typeof data.name==='string' && data.name.trim()?data.name.trim().slice(0,130):'PeerTube')+' - '+f.width+'×'+f.height,
      size:f.size,audio:f.hasAudio || !!extra,...(extra && {companion:extra}),width:f.width,height:f.height,fragmented,fps:Number.isFinite(f.fps)?f.fps:0});
  }
  candidates.sort((a,b)=>b.width*b.height-a.width*a.height || b.fps-a.fps || Number(!!a.companion)-Number(!!b.companion) || a.fragmented-b.fragmented || b.size-a.size);
  if(!candidates.length)throw Error('这个视频没有可确认的完整 MP4，请在原网页查看可用格式。');
  if(candidates[0].companion){
    const complete=candidates.find(c=>!c.companion && c.audio);
    if(complete)candidates[0].fallback={url:complete.url,size:complete.size,width:complete.width,height:complete.height};
  }
  return candidates[0];
}
export async function readPeer(proof,signal){
  const ok=peerProof(proof?.page,proof?.canonical,proof?.embed);if(!ok)throw Error('无效的视频链接。');
  const p=peerPage(ok.page),limit=1024*1024;
  const {bytes}=await readBytes(p.origin+'/api/v1/videos/'+p.id,{limit,signal:signal?AbortSignal.any([signal,AbortSignal.timeout(12000)]):AbortSignal.timeout(12000),exactPublicUrl:true,requireJson:true,cache:'no-store'});
  return peerFile(ok,JSON.parse(new TextDecoder().decode(bytes)));
}
