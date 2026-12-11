import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {createHash,webcrypto} from 'node:crypto';

const script=readFileSync(new URL('../VideoPocket/x-mse-proof.js',import.meta.url),'utf8');
const u32=n=>{const b=Buffer.alloc(4);b.writeUInt32BE(n);return b;};
function box(name,...parts){
  const payload=Buffer.concat(parts.map(p=>typeof p==='string'?Buffer.from(p):p));
  return Buffer.concat([u32(8+payload.length),Buffer.from(name),payload]);
}
function init({audio=false,id=1,scheme}={}){
  const config=box(scheme || (audio?'esds':'avcC'),Buffer.alloc(10));
  const entry=box(audio?'mp4a':'avc1',Buffer.alloc(audio?28:78),config);
  const tkhd=box('tkhd',Buffer.alloc(12),u32(id));
  const mdia=box('mdia',box('hdlr',Buffer.alloc(8),audio?'soun':'vide'),
    box('minf',box('stbl',box('stsd',u32(0),u32(1),entry))));
  return Buffer.concat([box('ftyp','isom',u32(0),'isom'),box('moov',box('trak',tkhd,mdia),
    box('mvex',box('trex',u32(0),u32(id),Buffer.alloc(16))))]);
}
function part(payload,{id=1,extra=''}={}){
  return Buffer.concat([box('moof',box('mfhd',u32(0),u32(1)),box('traf',box('tfhd',u32(0),u32(id)),
    box('trun',u32(0),u32(1)),...(extra?[box(extra,u32(0))]:[]))),box('mdat',payload)]);
}
const hex=s=>createHash('sha256').update(s).digest('hex');
test('hashtag timeline retains proof for the selected video',async()=>{
  const f=fixture('https://x.com/hashtag/example?src=hashtag_click');
  await f.append(init()); await f.append(part('one')); await f.append(part('two'));
  assert.deepEqual(f.read(),['one','two'].map(hex));
});
function fixture(url='https://x.com/search?q=example',playerPath){
  const videos=[];let time=0,serial=0,fail=false;const digests=[];
  class Events{
    constructor(){this.fns=new Map();}
    addEventListener(k,f){if(!this.fns.has(k))this.fns.set(k,[]);this.fns.get(k).push(f);}
    fire(k,target=this,trusted=true){for(const f of this.fns.get(k) || [])f({type:k,target,isTrusted:trusted});}
  }
  class SB extends Events{
    appendBuffer(data){if(fail)throw new TypeError('native failure');return 42;}
    remove(){} changeType(){}
  }
  class MS extends Events{
    constructor(){super();this.readyState='open';this.sourceBuffers=[];}
    addSourceBuffer(){const b=new SB();this.sourceBuffers.push(b);return b;}
  }
  class HVideo{
    checkVisibility(){return true;}
    getBoundingClientRect(){return {left:0,top:0,width:100,height:64,right:100,bottom:64};}
  }
  class ObjectURLs{static createObjectURL(){return 'blob:https://x.com/'+(++serial);}}
  const document=Object.assign(new Events(),{querySelectorAll:()=>videos,hidden:false}),win={};win.top=win;
  const ctx=vm.createContext({document,window:win,location:new URL(url),MediaSource:MS,SourceBuffer:SB,HTMLVideoElement:HVideo,
    ArrayBuffer,URL:ObjectURLs,innerWidth:800,innerHeight:600,performance:{now:()=>time},crypto:{subtle:{
      digest(...args){const p=webcrypto.subtle.digest(...args);digests.push(p);return p;}
    }},addEventListener(){}});
  vm.runInContext(script,ctx);
  if(playerPath)ctx.location.pathname=playerPath;
  const source=new MS(),blob=ObjectURLs.createObjectURL(source);
  const video=Object.assign(new HVideo(),{ownerDocument:document,isConnected:true,currentSrc:blob});videos.push(video);
  const buffer=source.addSourceBuffer('video/mp4; codecs="avc1"');
  function read(){return [...ctx.__videoPocketXPlaybackProof(video)];}
  async function append(data,b=buffer){assert.equal(b.appendBuffer(data),42);b.fire('updateend');await Promise.all(digests);await new Promise(setImmediate);}
  return {document,videos,source,video,buffer,ctx,read,append,digests,advance:n=>time+=n,fail:()=>fail=true};
}

test('hash only accepted mdat payload bytes, include exactly the last three and expire them',async()=>{
  const f=fixture();await f.append(init());
  for(const sample of ['one','two','three','four'])await f.append(part(sample));
  assert.deepEqual(f.read(),['two','three','four'].map(hex));f.advance(30001);assert.deepEqual(f.read(),[]);
});
test('require completion of an actual native append, keep return values and exceptions unchanged',async()=>{
  const f=fixture();await f.append(init());
  f.buffer.appendBuffer(part('sample'));await Promise.all(f.digests);
  f.buffer.fire('updateend',f.buffer,false);assert.deepEqual(f.read(),[]);
  f.buffer.fire('updateend');assert.deepEqual(f.read(),[hex('sample')]);
  f.fail();assert.throws(()=>f.buffer.appendBuffer(part('unchanged')),/native failure/);
  assert.deepEqual(f.read(),[hex('sample')]);
});
test('require positive clear initialization for every track, never hash audio and reject protected metadata',async()=>{
  const split=fixture(),audio=split.source.addSourceBuffer('audio/mp4');
  await split.append(init());await split.append(part('before audio init'));assert.deepEqual(split.read(),[]);
  await split.append(init({audio:true,id:2}),audio);await split.append(part('audio',{id:2}),audio);
  await split.append(part('picture'));assert.deepEqual(split.read(),[hex('picture')]);
  await split.append(part('protected',{id:2,extra:'senc'}),audio);assert.deepEqual(split.read(),[]);
  for(const b of [init({scheme:'tenc'}),init({audio:true}),box('pssh'),part('no init')]){
    const f=fixture();await f.append(b);await f.append(part('must not hash'));
    assert.deepEqual(f.read(),[]);assert.equal(f.digests.length,0);
  }
});
test('reject mixed fragments, wrong track, malformed data, encrypted events, reloaded and ambiguous players',async()=>{
  const bad=[f=>f.append(Buffer.concat([part('a'),part('b')])),f=>f.append(part('x',{id:9})),
    f=>f.append(Buffer.from([0,0,0,16])),f=>{f.video.mediaKeys={};},f=>f.document.fire('encrypted',f.video),
    f=>f.document.fire('loadstart',f.video),f=>f.videos.push({...f.video}),f=>{f.video.currentSrc+='-new';},
    f=>f.buffer.changeType('video/mp4'),f=>f.buffer.remove(0,100),f=>f.source.fire('sourceclose')];
  for(const change of bad){
    const f=fixture();await f.append(init());await f.append(part('one'));await change(f);assert.deepEqual(f.read(),[]);
  }
});
test('likes and detail players work after direct and in-document navigation',async()=>{
  for(const path of ['/i/history/likes','/example/status/123','/i/web/status/123/video/1']){
    for(const start of ['https://x.com/home','https://x.com'+path]){
      const f=fixture(start,path);
      await f.append(init());await f.append(part('one'));await f.append(part('two'));
      assert.deepEqual(f.read(),['one','two'].map(hex));
      f.ctx.location.pathname='/home';assert.deepEqual(f.read(),[]);
    }
  }
});
test('a short fully buffered VOD can still be saved after looping for a minute',async()=>{
  const f=fixture('https://x.com/test/status/123');
  await f.append(init());await f.append(part('one'));await f.append(part('two'));
  f.source.readyState='ended';f.video.duration=6;
  f.video.buffered={length:1,start:()=>0,end:()=>6};
  f.advance(60000);
  assert.deepEqual(f.read(),['one','two'].map(hex));
  f.video.buffered.end=()=>3;assert.deepEqual(f.read(),[]);
  f.video.buffered.end=()=>6;f.source.readyState='open';assert.deepEqual(f.read(),[]);
});
test('never hash outside supported timelines or on oversized segments',async()=>{
  for(const url of ['https://example.com/search','https://platform.x.com/search'])
    assert.equal(fixture(url).ctx.__videoPocketXPlaybackProof,undefined);
  const home=fixture('https://x.com/home');await home.append(init());await home.append(part('ignored'));
  assert.deepEqual(home.read(),[]);assert.equal(home.digests.length,0);
  const f=fixture();await f.append(init());await f.append(part(Buffer.alloc(4*1024*1024)));
  assert.deepEqual(f.read(),[]);assert.equal(f.digests.length,0);
});
