import {readBytes} from './media-fetch.mjs';
import {xProgressiveFile} from './x-player.mjs';

// Only inspect X's own content block. VMAP can also describe separate ads.
export async function readPollFile(map,id){
  const m=/^https:\/\/video\.twimg\.com\/(ext_tw_video|amplify_video)\/vmap\/(\d{1,22})\.vmap$/.exec(map);
  if(!m || m[2]!==id)return null;
  const {bytes}=await readBytes(map,{exactPublicUrl:true,signal:AbortSignal.timeout(4500),limit:192*1024});
  const xml=new TextDecoder().decode(bytes);
  if(/<!DOCTYPE|<!ENTITY/i.test(xml))return null;
  const doc=new DOMParser().parseFromString(xml,'application/xml');
  const ns='http://twitter.com/schema/videoVMapV2.xsd',vmap='http://www.iab.net/vmap-1.0';
  let node=doc.documentElement;
  if(node.namespaceURI!==vmap || node.localName!=='VMAP')return null;
  for(const [space,tag] of [[vmap,'Extensions'],[vmap,'Extension'],[ns,'amplify'],[ns,'content'],[ns,'videoVariants']]){
    const found=Array.from(node.children).filter(n=>n.namespaceURI===space && n.localName===tag);
    if(found.length!==1)return null;
    node=found[0];
    if(tag==='content' && (!['13_'+id,'7_'+id].includes(node.getAttribute('contentId')) || node.getAttribute('stitched')!=='false'))return null;
  }
  const files=[];
  for(const n of node.children){
    if(n.namespaceURI!==ns || n.localName!=='videoVariant' || n.getAttribute('content_type')!=='video/mp4')continue;
    const url=decodeURIComponent(n.getAttribute('url') || ''),file=xProgressiveFile(url);
    if(!file || !file.url.startsWith('https://video.twimg.com/'+m[1]+'/'+id+'/'))return null;
    const rate=n.getAttribute('bit_rate') || '';
    files.push({...file,bitrate:/^\d{1,10}$/.test(rate)?Number(rate):0});
  }
  return files.sort((a,b)=>b.pixels-a.pixels || b.bitrate-a.bitrate)[0] || null;
}
