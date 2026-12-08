import {readBytes} from './media-fetch.mjs';
import {xProgressiveFile} from './x-player.mjs';

// Only inspect X's own content block. VMAP can also describe separate ads.
async function readVariants(map,id,includeHls){
  const m=/^https:\/\/video\.twimg\.com\/(ext_tw_video|amplify_video)\/vmap\/(\d{1,22})\.vmap$/.exec(map);
  if(!m || m[2]!==id)return null;
  const {bytes,finalUrl}=await readBytes(map,{exactPublicUrl:true,signal:AbortSignal.timeout(4500),limit:192*1024});
  if(finalUrl!==map)return null;
  const xml=new TextDecoder().decode(bytes);
  if(/<!DOCTYPE|<!ENTITY/i.test(xml))return null;
  const doc=new DOMParser().parseFromString(xml,'application/xml');
  const ns='http://twitter.com/schema/videoVMapV2.xsd',vmap='http://www.iab.net/vmap-1.0';
  const children=n=>Array.from(n.childNodes).filter(c=>c.nodeType===1);
  let node=doc.documentElement;
  if(node.namespaceURI!==vmap || node.localName!=='VMAP')return null;
  for(const [space,tag] of [[vmap,'Extensions'],[vmap,'Extension'],[ns,'amplify'],[ns,'content'],[ns,'videoVariants']]){
    const found=children(node).filter(n=>n.namespaceURI===space && n.localName===tag);
    if(found.length!==1)return null;
    node=found[0];
    if(tag==='content' && (!['13_'+id,'7_'+id].includes(node.getAttribute('contentId')) || node.getAttribute('stitched')!=='false'))return null;
  }
  const files=[],masters=new Set(),base='https://video.twimg.com/'+m[1]+'/'+id+'/';
  for(const n of children(node)){
    if(n.namespaceURI!==ns || n.localName!=='videoVariant')continue;
    const mime=n.getAttribute('content_type')?.toLowerCase();
    const hls=includeHls && ['application/x-mpegurl','application/vnd.apple.mpegurl'].includes(mime);
    if(mime!=='video/mp4' && !hls)continue;
    let url;try{url=decodeURIComponent(n.getAttribute('url') || '');}catch{return null;}
    if(hls){
      if(!url.startsWith(base) || !/^(?:pu\/)?pl\/[\w-]+\.m3u8(?:\?tag=\d{1,10})?$/.test(url.slice(base.length)))return null;
      masters.add(url);
      if(masters.size>1)return null;
      continue;
    }
    const file=xProgressiveFile(url);
    if(!file || !file.url.startsWith(base) || (includeHls && file.url!==url))return null;
    const rate=n.getAttribute('bit_rate') || '';
    files.push({...file,bitrate:/^\d{1,10}$/.test(rate)?Number(rate):0});
  }
  const file=files.sort((a,b)=>b.pixels-a.pixels || b.bitrate-a.bitrate)[0] || null;
  return file || masters.size?{file,hlsUrl:[...masters][0] || null}:null;
}
export async function readPollFile(map,id){return (await readVariants(map,id,false))?.file || null;}
export async function readPromoVariants(map,id){
  const variants=await readVariants(map,id,true);
  if(!variants)throw Error('X 没有提供能核对到这段视频的下载来源。');
  return variants;
}
