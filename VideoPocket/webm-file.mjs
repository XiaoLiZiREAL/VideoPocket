// Walk EBML element boundaries without loading the complete file into memory.
const EBML=0x1a45dfa3, SEGMENT=0x18538067, TRACKS=0x1654ae6b, CLUSTER=0x1f43b675;
const segmentChildren=new Set([0x114d9b74,0x1549a966,TRACKS,CLUSTER,0x1c53bb6b,0x1941a469,0x1043a770,0x1254c367]);
function check(ok) { if(!ok)throw Error('文件没有完整的 WebM 视频轨道。'); }

export async function verifyWebm(file,signal) {
  let buffer=new Uint8Array(),base=0;
  async function bytes(pos,length) {
    signal.throwIfAborted();
    check(pos>=0 && pos+length<=file.size);
    if(pos<base || pos+length>base+buffer.length) {
      base=pos;
      buffer=new Uint8Array(await file.slice(pos,pos+Math.max(length,65536)).arrayBuffer());
    }
    return buffer.subarray(pos-base,pos-base+length);
  }
  function vint(data,offset,id=false,allowUnknown=true) {
    let marker=128,width=1;
    while(marker && !(data[offset]&marker)){marker>>=1;width++;}
    check(marker && width<=(id?4:8) && offset+width<=data.length);
    let value=id?data[offset]:data[offset]-marker;
    let unknown=allowUnknown && !id && value===marker-1;
    for(let i=1;i<width;i++){const b=data[offset+i];value=value*256+b;unknown=unknown && b===255;}
    check(unknown || Number.isSafeInteger(value));
    return {width,value:unknown?null:value};
  }
  async function ascii(start,size) {
    check(size>0 && size<=4096);
    return String.fromCharCode(...await bytes(start,size)).replace(/\0+$/,'');
  }
  async function blockTrack(start,end) {
    const track=vint(await bytes(start,Math.min(8,end-start)),0,false,false);
    let pos=start+track.width+3;
    check(track.value>0 && pos<end);
    const lace=(await bytes(pos-1,1))[0]&6;
    if(!lace)return track.value;
    const count=(await bytes(pos++,1))[0]+1;
    check(count>1);
    if(lace===4) {
      check(end-pos>=count && (end-pos)%count===0);
      return track.value;
    }
    let used=0,last=0;
    for(let i=0;i<count-1;i++) {
      let length=0;
      if(lace===2) {
        let b;
        do {
          check(pos<end);b=(await bytes(pos++,1))[0];length+=b;
          if(pos%65536===0)await new Promise(resolve=>setTimeout(resolve,0));
        } while(b===255);
      } else {
        const n=vint(await bytes(pos,Math.min(8,end-pos)),0,false,false);
        pos+=n.width;
        length=i===0?n.value:last+n.value-(2**(7*n.width-1)-1);
      }
      check(Number.isSafeInteger(length) && length>0);
      last=length;used+=length;check(used<end-pos);
    }
    check(used<end-pos);
    return track.value;
  }
  const tracks=new Set(),blocks=new Set(),numbers=new Set();
  let docType=false,sawSegment=false,elements=0;
  async function walk(pos,end,parent,entry,openCluster=false) {
    while(pos<end) {
      // Yield during long runs of tiny elements so cancel messages can be handled.
      if(++elements%8192===0)await new Promise(resolve=>setTimeout(resolve,0));
      const header=await bytes(pos,Math.min(12,end-pos));
      const id=vint(header,0,true), size=vint(header,id.width);
      if(openCluster && segmentChildren.has(id.value))return pos;
      const start=pos+id.width+size.width,stop=size.value===null?end:start+size.value;
      check(stop<=end && (size.value!==null || id.value===SEGMENT || id.value===CLUSTER));
      if(parent===0 && id.value===EBML) {
        check(pos===0);await walk(start,stop,EBML);
      } else if(parent===EBML && id.value===0x4282){
        docType=await ascii(start,size.value)==='webm';
      } else if(parent===0 && id.value===SEGMENT){
        check(docType && !sawSegment);sawSegment=true;await walk(start,stop,SEGMENT);
      } else if(parent===SEGMENT && id.value===TRACKS){
        await walk(start,stop,TRACKS);
      } else if(parent===TRACKS && id.value===0xae){
        const track={};await walk(start,stop,0xae,track);
        check(track.number>0 && !numbers.has(track.number));numbers.add(track.number);
        if(track.type===1 && track.number>0 && track.codec && track.width && track.height)tracks.add(track.number);
      } else if(parent===0xae && id.value===0x86){
        entry.codec=['V_VP8','V_VP9','V_AV1'].includes(await ascii(start,size.value));
      } else if(parent===0xae && id.value===0xe0){
        await walk(start,stop,0xe0,entry);
      } else if(parent===0xe0 && (id.value===0xb0 || id.value===0xba)){
        check(size.value>0 && size.value<=8);entry[id.value===0xb0?'width':'height']=(await bytes(start,size.value)).some(Boolean);
      } else if(parent===0xae && (id.value===0xd7 || id.value===0x83)){
        check(size.value>0 && size.value<=8);
        const n=(await bytes(start,size.value)).reduce((v,b)=>v*256+b,0);
        check(Number.isSafeInteger(n));entry[id.value===0xd7?'number':'type']=n;
      } else if(parent===0xae && id.value===0x6d80){
        throw Error('该 WebM 包含受保护或额外编码的轨道。');
      } else if(parent===SEGMENT && id.value===CLUSTER){
        pos=await walk(start,stop,CLUSTER,null,size.value===null);continue;
      } else if(parent===CLUSTER && id.value===0xa0){
        await walk(start,stop,0xa0);
      } else if((parent===CLUSTER && id.value===0xa3) || (parent===0xa0 && id.value===0xa1)){
        blocks.add(await blockTrack(start,stop));
      }
      pos=stop;
    }
    return pos;
  }
  await walk(0,file.size,0);
  check(sawSegment && [...tracks].some(id=>blocks.has(id)));
}
