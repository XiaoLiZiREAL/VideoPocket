import {verifyWebm} from './webm-file.mjs';
import {verifyOriginalOgv} from './commons.mjs';
import {mp4Tracks} from './hls.mjs';
import {mp4SampleLayout} from './mp4-samples.mjs';
import {checkXProtection} from './x-mp4-structure.mjs';

async function verifyVideo(file,signal,kind,expectedAudio,strictXFile=false) {
  let media=false, video=false, offset=0, boxes=0;
  const payloads=[],fragments=[];
  let movie;
  while (offset < file.size) {
    signal.throwIfAborted();
    const head = new Uint8Array(await file.slice(offset,offset+16).arrayBuffer());
    if (head.length < 8 || ++boxes > 32000) break;
    const view = new DataView(head.buffer);
    const name = String.fromCharCode(...head.subarray(4,8));
    const short = view.getUint32(0);
    const header = short === 1 ? 16 : 8;
    if (head.length < header) break;
    const length = short === 1 ? Number(view.getBigUint64(8)) : short || file.size-offset;
    if (!Number.isSafeInteger(length) || length < header || length > file.size-offset) break;
    if(strictXFile){
      const payload=['uuid','sgpd','sbgp','saiz','saio','schm'].includes(name)?
        new Uint8Array(await file.slice(offset+header,Math.min(offset+length,offset+header+16)).arrayBuffer()):head.subarray(0,0);
      checkXProtection(name,payload);
    }
    if(name==='pssh')break;
    if (kind==='mov' && name==='ftyp') {
      const brand=await file.slice(offset+header,offset+header+4).text();
      if (length<header+8 || brand!=='qt  ') throw Error('这个文件没有 QuickTime MOV 格式标识。');
    }
    if (name === 'mdat' && length > header) {
      media=true;
      payloads.push({start:offset+header,end:offset+length});
    }
    if (name === 'moof') {
      if (length>32*1024*1024) break;
      fragments.push({offset,start:offset+header,end:offset+length});
    }
    if (name === 'moov' && length <= 32*1024*1024) {
      const moov = new Uint8Array(await file.slice(offset+header,offset+length).arrayBuffer());
      if (movie) break;
      movie=moov;
      const tracks=[...mp4Tracks(moov,kind==='mov').values()];
      video=tracks.includes('vide');
      if(typeof expectedAudio==='boolean' && tracks.includes('soun')!==expectedAudio)throw Error('MP4 音轨与发布方的信息不一致。');
    }
    offset += length;
  }
  if (offset !== file.size || !media || !video) throw Error('文件没有完整的 '+kind.toUpperCase()+' 视频轨道。');
  const layout=mp4SampleLayout(movie,payloads,strictXFile);
  for(const fragment of fragments) {
    signal.throwIfAborted();
    layout.fragment(new Uint8Array(await file.slice(fragment.start,fragment.end).arrayBuffer()),fragment.offset);
  }
  layout.finish();
  signal.throwIfAborted();
}

export async function readCompleteMp4(url,makeSink,request,size,onProgress) {
  return readVideoFile(url,makeSink,request,size,onProgress,'mp4');
}

export async function readVideoFile(url,makeSink,request,size,onProgress,kind,pending,commonsInfo,expectedAudio,strictXFile=false) {
  let sink;
  const controller = new AbortController();
  let timer;
  const heartbeat = () => { clearTimeout(timer); timer=setTimeout(()=>controller.abort(),40000); };
  try {
    sink=await makeSink();
    heartbeat();
    const signal=request.signal ? AbortSignal.any([controller.signal,request.signal]) : controller.signal;
    signal.throwIfAborted();
    if(pending)signal.addEventListener('abort',()=>pending.controller.abort(),{once:true});
    const response = pending?.response ?? await fetch(url,{...request,credentials:'omit',signal}).catch(error=>{
      signal.throwIfAborted();throw Object.assign(new TypeError('未能连接视频文件。',{cause:error}),{code:'VIDEO_FILE_NETWORK'});
    });
    if([404,410,429,500,502,503,504].includes(response.status))throw Object.assign(Error('网站未能提供视频文件（HTTP '+response.status+'）。'),{httpStatus:response.status});
    if([401,403].includes(response.status))throw Error('网站未允许下载这个文件（HTTP '+response.status+'）。');
    const declaredSize=response.headers.get('Content-Length');
    const encoding=response.headers.get('Content-Encoding')?.trim().toLowerCase();
    if (size === undefined && declaredSize !== null && (!encoding || encoding==='identity')) {
      size=Number(declaredSize);
      if (!Number.isSafeInteger(size) || size<32) throw Error('网站提供的视频大小无效。');
    }
    const limit=sink.memory ? 96*1024*1024 : (size ?? 4*1024**3);
    if (size>limit) throw Error('该视频需要浏览器的临时磁盘空间。');
    if (!response.body || !(response.status === 200 || (request.headers?.Range && response.status === 206 &&
        response.headers.get('Content-Range') === 'bytes 0-'+(size-1)+'/'+size))) throw Error('网站未提供完整的 '+kind.toUpperCase()+' 文件。');
    const reader = response.body.getReader();
    const header = new Uint8Array(8);
    let count=0;
    onProgress?.({done:0,total:size});
    for (;;) {
      heartbeat();
      const {done,value} = await reader.read();
      if (done) break;
      if (count+value.length > (size ?? limit)) throw Error('视频文件大小与网站信息不符。');
      if (count < header.length) header.set(value.subarray(0,header.length-count),count);
      if (count < 8 && count+value.length >= 8) {
        const atom=String.fromCharCode(...header.subarray(4));
        const valid=kind==='ogv'?String.fromCharCode(...header.subarray(0,4))==='OggS':kind==='webm' ? new DataView(header.buffer).getUint32(0)===0x1a45dfa3 :
          kind==='mov' ? ['ftyp','moov','wide','mdat','free','skip'].includes(atom) : atom==='ftyp';
        if(!valid)throw Error('网站返回的文件不是 '+kind.toUpperCase()+'。');
      }
      count += value.length;
      await sink.write(new Blob([value]));
      onProgress?.({done:count,total:size});
    }
    if (size !== undefined && count !== size) throw Error('视频下载不完整，请再试一次。');
    signal.throwIfAborted();
    const file = await sink.finish();
    try { if(kind==='ogv')await verifyOriginalOgv(file.blob,commonsInfo,signal);
      else await (kind==='webm'?verifyWebm:verifyVideo)(file.blob,signal,kind,expectedAudio,strictXFile===true && kind==='mp4'); }
    catch (error) { await file.clean?.(); throw error; }
    return file;
  } catch (error) {
    await sink?.abort();
    throw error;
  } finally { clearTimeout(timer); controller.abort(); pending?.controller.abort(); }
}
