import {mp4Boxes} from './hls.mjs';
import {xDescriptionCount,walkXProtection} from './x-mp4-structure.mjs';

const check=value=>{if (!value) throw Error('MP4 的样本索引与视频数据不一致，文件可能不完整。');};
const view=bytes=>new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
const children=(bytes,name)=>Array.from(mp4Boxes(bytes)).filter(box=>box.name===name).map(box=>box.data);
function one(bytes,name) {
  const list=children(bytes,name);
  check(list.length===1);
  return list[0];
}

function verifyChunkTable(table,contains,descriptions) {
  const sizes=children(table,'stsz'),compact=children(table,'stz2');
  const small=children(table,'stco'),large=children(table,'co64');
  check(sizes.length+compact.length===1 && small.length+large.length===1);
  const size=view((sizes[0] || compact[0])),offsets=view(small[0] || large[0]);
  const count=size.getUint32(8),width=small.length?4:8,chunkCount=offsets.getUint32(4);
  const runs=view(one(table,'stsc')),runCount=runs.getUint32(4);
  check(offsets.byteLength===8+width*chunkCount && runs.byteLength===8+12*runCount);
  const constant=sizes.length?size.getUint32(4):0;
  const bits=sizes.length ? 32 : size.getUint8(7);
  check([4,8,16,32].includes(bits) && size.byteLength===12+(constant?0:Math.ceil(count*bits/8)));
  if (!count) {check(!chunkCount && !runCount);return 0;}
  check(runCount && chunkCount && runs.getUint32(8)===1);
  let sample=0;
  for(let r=0;r<runCount;r++) {
    const pos=8+12*r,start=runs.getUint32(pos),each=runs.getUint32(pos+4);
    const end=r+1<runCount?runs.getUint32(pos+12):chunkCount+1;
    const description=runs.getUint32(pos+8);
    check(each && description>0 && (!descriptions || description<=descriptions) && start<end && end<=chunkCount+1 && (end-start)*each<=count-sample);
    for(let chunk=start;chunk<end;chunk++) {
      const p=8+(chunk-1)*width;
      const offset=width===4?offsets.getUint32(p):Number(offsets.getBigUint64(p));
      let length=constant*each;
      if (!constant) {
        for(let i=sample;i<sample+each;i++) {
          const at=12+Math.floor(i*bits/8);
          const bytes=bits===32?size.getUint32(at):bits===16?size.getUint16(at):bits===8?size.getUint8(at):(size.getUint8(at)>>(i%2?0:4))&15;
          if(descriptions)check(bytes>0);
          length+=bytes;
        }
      }
      check(contains(offset,length));
      sample+=each;
    }
  }
  check(sample===count);
  return count;
}

export function mp4SampleLayout(movie,media,strictXFile=false) {
  // Each chunk or fragment run must fit entirely inside one mdat payload.
  function contains(start,length) {
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(start+length) || length<0) return false;
    let low=0,high=media.length;
    while(low<high) {
      const mid=Math.floor((low+high)/2);
      if(media[mid].start<=start)low=mid+1;else high=mid;
    }
    return low>0 && start+length<=media[low-1].end;
  }
  const tracks=new Map(),defaults=new Map(),defaultIndices=new Map();
  if(strictXFile)walkXProtection(movie);
  for(const trak of children(movie,'trak')) {
    const header=view(one(trak,'tkhd')),id=header.getUint32(header.getUint8(0)===1?20:12);
    const mdia=one(trak,'mdia'),kind=String.fromCharCode(...one(mdia,'hdlr').subarray(8,12));
    const minf=one(mdia,'minf'),table=one(minf,'stbl');
    check(id>0 && !tracks.has(id));
    const descriptions=strictXFile?xDescriptionCount(table,kind,minf):0;
    tracks.set(id,{kind,descriptions,count:verifyChunkTable(table,contains,descriptions)});
  }
  for(const mvex of children(movie,'mvex'))for(const trex of children(mvex,'trex')) {
    const t=view(trex);
    const id=t.getUint32(4);
    if(strictXFile){
      const index=t.getUint32(8),track=tracks.get(id);
      check(track && !defaults.has(id) && (!track.descriptions || index>0 && index<=track.descriptions));
      defaultIndices.set(id,index);
    }
    defaults.set(id,t.getUint32(16));
  }
  return {
    fragment(body,moofStart) {
      if(strictXFile)walkXProtection(body);
      let previousEnd=moofStart;
      for(const traf of children(body,'traf')) {
        const h=view(one(traf,'tfhd')),flags=h.getUint32(0),id=h.getUint32(4),track=tracks.get(id);
        check(track && defaults.has(id));
        let pos=8,base=(flags&0x20000)?moofStart:previousEnd;
        if(flags&1){base=Number(h.getBigUint64(pos));pos+=8;}
        if(track.descriptions){
          const index=flags&2?h.getUint32(pos):defaultIndices.get(id);
          check(index>0 && index<=track.descriptions);
        }
        if(flags&2) pos+=4;
        if(flags&8) pos+=4;
        const unit=(flags&16)?h.getUint32(pos):defaults.get(id);
        let end=base;
        for(const trun of children(traf,'trun')) {
          const t=view(trun),f=t.getUint32(0)&0xffffff,n=t.getUint32(4);
          let p=8;
          if(f&1){end=base+t.getInt32(p);p+=4;}
          if(f&4)p+=4;
          const stride=4*[0x100,0x200,0x400,0x800].filter(bit=>f&bit).length;
          check(t.byteLength===p+stride*n);
          let bytes=unit*n;
          if(f&0x200) {
            bytes=0;
            for(let i=0;i<n;i++){
              const size=t.getUint32(p+i*stride+(f&0x100?4:0));
              if(track.descriptions)check(size>0);
              bytes+=size;
            }
          }
          if(n)check(bytes>0 && contains(end,bytes));
          end+=bytes;track.count+=n;
        }
        previousEnd=end;
      }
    },
    finish() {
      const av=[...tracks.values()].filter(t=>t.kind==='vide' || t.kind==='soun');
      check(av.some(t=>t.kind==='vide') && av.every(t=>t.count>0));
    }
  };
}
