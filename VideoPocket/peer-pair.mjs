import {muxFmp4} from './mp4-mux.mjs';
const MiB=1024**2;
const invalid=()=>Error('分轨文件大小或结构与发布信息不符。');
function join(a,b){const c=new Uint8Array(a.length+b.length);c.set(a);c.set(b,a.length);return c;}
async function track(kind,url,size,signal,onBytes){
  const r=await fetch(url,{signal,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
  const header=r.headers.get('content-length');
  if(!Number.isSafeInteger(size) || size<32 || r.status!==200 || !r.body || (header!==null && Number(header)!==size))throw invalid();
  const reader=r.body.getReader();let chunk=new Uint8Array(),used=0,boxes=0;
  async function bytes(n){
    if(n>size-used)throw invalid();
    const output=new Uint8Array(n);
    for(let i=0;i<n;){
      if(!chunk.length){const v=await reader.read();if(v.done)throw invalid();chunk=v.value;onBytes(chunk.length);}
      const count=Math.min(n-i,chunk.length);output.set(chunk.subarray(0,count),i);chunk=chunk.subarray(count);i+=count;used+=count;
    }
    return output;
  }
  async function box(){
    if(++boxes>100000)throw invalid();
    let h=await bytes(8);
    const v=new DataView(h.buffer),name=String.fromCharCode(...h.subarray(4)),short=v.getUint32(0);
    if(short===1)h=join(h,await bytes(8));
    const len=short===1?Number(new DataView(h.buffer).getBigUint64(8)):short || size-used+8;
    if(len<h.length || len>64*MiB)throw invalid();
    return {name,data:join(h,await bytes(len-h.length))};
  }
  const type=await box();if(type.name!=='ftyp')throw invalid();
  let movie;do{movie=await box();}while(movie.name==='free');
  if(movie.name!=='moov')throw invalid();
  async function* fragments(){
    while(used<size){
      const b=await box();
      if(['sidx','styp','ssix','free','skip','mfra','prft','emsg'].includes(b.name))continue;
      if(b.name!=='moof')throw invalid();
      const data=await box();if(data.name!=='mdat')throw invalid();
      yield join(b.data,data.data);
    }
    if(chunk.length || !(await reader.read()).done)throw invalid();
  }
  return {kind,init:join(type.data,movie.data),fragments:fragments()};
}
export async function savePeerPair(url,peer,{signal,onProgress}){
  const other=peer.companion,total=peer.size+other.size;
  if(!Number.isSafeInteger(total) || total>4*1024**3)throw Error('分轨视频超过可合并的大小。');
  const control=new AbortController(),both=signal?AbortSignal.any([signal,control.signal]):control.signal;
  let done=0,timer;
  const progress=n=>{clearTimeout(timer);timer=setTimeout(()=>control.abort(),40000);done+=n;onProgress?.({done,total});};
  try{
    progress(0);
    const sources=[];
    for(const [kind,src,size] of [['video',url,peer.size],['audio',other.url,other.size]])sources.push(await track(kind,src,size,both,progress));
    const blob=await muxFmp4(sources,{expectedPairDuration:other.duration,onError:()=>control.abort()});
    both.throwIfAborted();return {blob,ext:'mp4'};
  }finally{clearTimeout(timer);control.abort();}
}
