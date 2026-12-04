import {mp4Tracks} from './hls.mjs';

async function verifyVideo(file) {
  let media=false, video=false, offset=0, boxes=0;
  while (offset < file.size) {
    const head = new Uint8Array(await file.slice(offset,offset+16).arrayBuffer());
    if (head.length < 8 || ++boxes > 32000) break;
    const view = new DataView(head.buffer);
    const name = String.fromCharCode(...head.subarray(4,8));
    const short = view.getUint32(0);
    const header = short === 1 ? 16 : 8;
    if (head.length < header) break;
    const length = short === 1 ? Number(view.getBigUint64(8)) : short || file.size-offset;
    if (!Number.isSafeInteger(length) || length < header || length > file.size-offset || name === 'pssh') break;
    if (name === 'mdat' && length > header) media=true;
    if (name === 'moov' && length <= 32*1024*1024) {
      const moov = new Uint8Array(await file.slice(offset+header,offset+length).arrayBuffer());
      video = [...mp4Tracks(moov).values()].includes('vide');
    }
    offset += length;
  }
  if (offset !== file.size || !media || !video) throw Error('文件没有完整的 MP4 视频轨道。');
}

export async function readCompleteMp4(url,makeSink,request,size) {
  const sink = await makeSink();
  const controller = new AbortController();
  let timer;
  const heartbeat = () => { clearTimeout(timer); timer=setTimeout(()=>controller.abort(),40000); };
  try {
    heartbeat();
    const response = await fetch(url,{...request,credentials:'omit',signal:controller.signal});
    const declaredSize=response.headers.get('Content-Length');
    if (size === undefined && declaredSize !== null) {
      size=Number(declaredSize);
      if (!Number.isSafeInteger(size) || size<32) throw Error('网站提供的视频大小无效。');
    }
    const limit=sink.memory ? 96*1024*1024 : (size ?? 4*1024**3);
    if (size>limit) throw Error('该视频需要浏览器的临时磁盘空间。');
    if (!response.body || !(response.status === 200 || (request.headers?.Range && response.status === 206 &&
        response.headers.get('Content-Range') === 'bytes 0-'+(size-1)+'/'+size))) throw Error('网站未提供完整的 MP4 文件。');
    const reader = response.body.getReader();
    const header = new Uint8Array(8);
    let count=0;
    for (;;) {
      heartbeat();
      const {done,value} = await reader.read();
      if (done) break;
      if (count+value.length > (size ?? limit)) throw Error('视频文件大小与网站信息不符。');
      if (count < header.length) header.set(value.subarray(0,header.length-count),count);
      if (count < 8 && count+value.length >= 8 && String.fromCharCode(...header.subarray(4)) !== 'ftyp') throw Error('网站返回的文件不是 MP4。');
      count += value.length;
      await sink.write(new Blob([value]));
    }
    if (size !== undefined && count !== size) throw Error('视频下载不完整，请再试一次。');
    const file = await sink.finish();
    try { await verifyVideo(file.blob); }
    catch (error) { await file.clean?.(); throw error; }
    return file;
  } catch (error) {
    await sink.abort();
    throw error;
  } finally { clearTimeout(timer); controller.abort(); }
}
