import {mp4Boxes} from './hls.mjs';

// The X direct-file fallback must be able to identify every AV description
// without interpreting compressed sample bytes or opening external references.
const invalid=()=>{throw Error('无法确认 MP4 的音视频样本描述。');};
const encrypted=()=>{throw new DOMException('MP4 含有媒体保护信息，无法保存。','NotAllowedError');};
const four=(b,n)=>String.fromCharCode(...b.subarray(n,n+4));
const u16=(b,n)=>(b[n]<<8)|b[n+1];
const u32=(b,n)=>new DataView(b.buffer,b.byteOffset+n,4).getUint32(0);
const piff=new Set(['a2394f525a9b4f14a2446c427c648df4','8974dbce7be74c5184f97148f9882554','d08a4f1810f34a82b6c832d8aba183d3']);
const protection=new Set(['pssh','senc','encv','enca','sinf','tenc','drmi','drms','ipro']);
const containers=new Set(['trak','mdia','minf','stbl','mvex','traf','dinf','edts','wave','schi','mfra']);
const schemes=new Set(['cenc','cens','cbc1','cbcs','piff']);

export function checkXProtection(name,data){
  if(protection.has(name))encrypted();
  if(name==='uuid'){
    if(data.length<16)invalid();
    if(piff.has(Array.from(data.subarray(0,16),v=>v.toString(16).padStart(2,'0')).join('')))encrypted();
  }
  if((name==='sgpd' || name==='sbgp') && four(data,4)==='seig')encrypted();
  if(name==='schm' && schemes.has(four(data,4)))encrypted();
  if((name==='saio' || name==='saiz') && (data.length<8 || !(data[3]&1) || schemes.has(four(data,4))))encrypted();
}
export function walkXProtection(bytes,depth=0){
  if(depth>12)invalid();
  for(const {name,data} of mp4Boxes(bytes)){
    checkXProtection(name,data);
    if(containers.has(name))walkXProtection(data,depth+1);
  }
}

const video=new Map([['avc1','avcC'],['avc3','avcC'],['hvc1','hvcC'],['hev1','hvcC'],['av01','av1C'],['vp09','vpcC'],['mp4v','esds']]);
const audio=new Map([['mp4a','esds'],['ac-3','dac3'],['ec-3','dec3'],['Opus','dOps'],['fLaC','dfLa'],['alac','alac']]);
// ISO 14496-1 descriptors have a tag and a variable-length size (1-4 bytes).
function descriptor(b,at,limit){
  if(at>=limit)return null;
  const type=b[at++];let size=0;
  for(let i=0;i<4 && at<limit;i++){
    const c=b[at++];size=size*128+(c&127);
    if(!(c&128))return size<=limit-at?{type,at,end:at+size}:null;
  }
  return null;
}
function esConfig(b,video){
  if(b.length<6 || u32(b,0))return false;
  const es=descriptor(b,4,b.length);if(es?.type!==3 || es.end-es.at<3)return false;
  const flags=b[es.at+2];let start=es.at+3;
  if(flags&128)start+=2;
  if(flags&64){if(start>=es.end)return false;start+=1+b[start];}
  if(flags&32)start+=2;
  const dec=descriptor(b,start,es.end);
  if(dec?.type!==4 || dec.end-dec.at<13 || (b[dec.at+1]>>2)!==(video?4:5))return false;
  const object=b[dec.at],detail=descriptor(b,dec.at+13,dec.end);
  if(!video && (object===0x69 || object===0x6b))return true;
  return (video?object===0x20:[0x40,0x66,0x67,0x68].includes(object)) && detail?.type===5 && detail.end-detail.at>=(video?1:2);
}
function configOK(type,b,entry){
  if(type==='avcC'){
    if(b.length<7 || b[0]!==1 || (b[4]&3)===2)return false;
    let at=6,sps=b[5]&31,pps=0;
    for(let group=0;group<2;group++){
      if(group && at>=b.length)return false;
      const count=group?(pps=b[at++]):sps;
      for(let i=0;i<count;i++){
        if(at+2>b.length)return false;
        const size=u16(b,at);at+=2;
        if(!size || at+size>b.length || (b[at]&31)!==(group?8:7))return false;
        at+=size;
      }
    }
    return entry==='avc3' || (sps>0 && pps>0);
  }
  if(type==='hvcC'){
    if(b.length<23 || b[0]!==1 || (b[21]&3)===2)return false;
    const seen=new Set();let at=23;
    for(let i=0;i<b[22];i++){
      if(at+3>b.length)return false;
      const type=b[at++]&63,count=u16(b,at);at+=2;
      for(let j=0;j<count;j++){
        if(at+2>b.length)return false;
        const size=u16(b,at);at+=2;
        if(size<2 || at+size>b.length || ((b[at]>>1)&63)!==type)return false;
        seen.add(type);at+=size;
      }
    }
    return at===b.length && (entry==='hev1' || seen.has(33) && seen.has(34));
  }
  if(type==='av1C')return b.length>=4 && b[0]===0x81;
  if(type==='vpcC')return b.length>=12 && b[0]===1 && b.length===12+u16(b,10);
  if(type==='esds')return esConfig(b,entry==='mp4v');
  return b.length>=({dac3:3,dec3:5,dOps:11,dfLa:8,alac:24}[type] || Infinity);
}
export function xDescriptionCount(table,kind,minf){
  if(kind!=='vide' && kind!=='soun')return 0;
  const refs=[];
  for(const b of mp4Boxes(minf))if(b.name==='dinf')for(const r of mp4Boxes(b.data))if(r.name==='dref'){
    if(refs.length || r.data.length<8 || u32(r.data,0))invalid();
    for(const ref of mp4Boxes(r.data.subarray(8)))refs.push(ref.name==='url ' && ref.data.length===4 && u32(ref.data,0)===1);
    if(u32(r.data,4)!==refs.length)invalid();
  }
  const desc=[...mp4Boxes(table)].filter(b=>b.name==='stsd');
  if(desc.length!==1 || desc[0].data.length<8)invalid();
  const stsd=desc[0].data,declared=u32(stsd,4);
  if(u32(stsd,0) || !declared || declared>256)invalid();
  let seen=0;
  for(const {name,data} of mp4Boxes(stsd.subarray(8))){
    if(++seen>declared)invalid();
    checkXProtection(name,data);
    const v=kind==='vide',config=(v?video:audio).get(name);
    const n=v?78:[28,44,64][u16(data,8)];
    if(!config || !n || data.length<n || !refs[u16(data,6)-1] || (v && (!u16(data,24) || !u16(data,26))))invalid();
    const rest=data.subarray(n);walkXProtection(rest);
    const configs=[];
    for(const atom of mp4Boxes(rest)){
      if(atom.name===config)configs.push(atom.data);
      if(!v && atom.name==='wave')for(const child of mp4Boxes(atom.data))if(child.name===config)configs.push(child.data);
    }
    if(configs.length!==1 || !configOK(config,configs[0],name))invalid();
  }
  if(seen!==declared)invalid();
  return seen;
}
