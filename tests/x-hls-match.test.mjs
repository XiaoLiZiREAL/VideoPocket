import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {matchXPlaybackSegments} from '../VideoPocket/x-hls-match.mjs';
import {findPlayingHls} from '../VideoPocket/x-playback-hls.mjs';

const uint=(...n)=>{const out=Buffer.alloc(n.length*4);n.forEach((x,i)=>out.writeUInt32BE(x,i*4));return out;};
const box=(type,...data)=>{const b=Buffer.concat(data);return Buffer.concat([uint(8+b.length),Buffer.from(type),b]);};
function init(kind) {
  const video=kind==='vide', hdr=(n,offset,value)=>{
    const b=Buffer.alloc(n);b.writeUInt32BE(value,offset);return b;
  };
  const entry=Buffer.alloc(video?78:28);entry.writeUInt16BE(1,6);
  const stbl=box('stbl',box('stsd',uint(0,1),box(video?'avc1':'mp4a',entry)));
  const dinf=box('dinf',box('dref',uint(0,1),box('url ',uint(1))));
  const trak=box('trak',box('tkhd',hdr(84,12,12)),box('mdia',box('mdhd',hdr(24,12,48000)),
    box('hdlr',uint(0,0),Buffer.from(kind)),box('minf',dinf,stbl)));
  return Buffer.concat([box('ftyp',Buffer.from('isom'),uint(0)),
    box('moov',box('mvhd',hdr(100,12,1000)),trak,box('mvex',box('trex',uint(0,12,1,0,0,0))))]);
}
const hash=b=>createHash('sha256').update(b).digest('hex');
function bundle(id, salt='clicked') {
  const dir='https://video.twimg.com/ext_tw_video/'+id+'/pu/',master=dir+'pl/clip.m3u8',
    video=dir+'pl/720x1280/v.m3u8', audio=dir+'pl/mp4a/128000/a.m3u8';
  const videoInit=dir+'vid/0/0/720x1280/v.mp4',audioInit=dir+'aud/mp4a/0/0/128000/a.mp4';
  const fragments=[0,1,2].map(n=>dir+'vid/'+3000*n+'/3000/720x1280/v'+n+'.m4s');
  const snd=[0,1,2].map(n=>dir+'aud/mp4a/'+3000*n+'/3000/128000/a'+n+'.m4s');
  const list=(initial,segs)=>['#EXTM3U','#EXT-X-MAP:URI="'+initial+'"',...segs.flatMap((s,i)=>
    ['#EXTINF:'+([3,3,10.733][i])+',',s]),'#EXT-X-ENDLIST'].join('\n');
  const files=new Map([[master,['#EXTM3U','#EXT-X-MEDIA:TYPE=AUDIO,GROUP-ID="sound",DEFAULT=YES,URI="'+audio+'"',
    '#EXT-X-STREAM-INF:BANDWIDTH=950000,RESOLUTION=720x1280,CODECS="avc1.640020,mp4a.40.2",AUDIO="sound"',video].join('\n')],
    [video,list(videoInit,fragments)],[audio,list(audioInit,snd)],[videoInit,init('vide')],[audioInit,init('soun')]]);
  const proofs=[];
  for(let i=0;i<fragments.length;i++){
    const payload=Buffer.from(salt+i), header=box('traf',box('tfhd',uint(0,12)),box('trun',uint(0,1)));
    files.set(fragments[i],Buffer.concat([box('styp',Buffer.from('msdh'),uint(0)),box('moof',header),box('mdat',payload)]));
    proofs.push(hash(payload));
  }
  return {master,video,audio,videoInit,files,fragments,proofs,input:{masters:[master],fragments,proofs,duration:16.733}};
}
function mock(t,files) {
  const calls=[];
  t.mock.method(globalThis,'fetch',async(url,opts)=>{
    calls.push([url,opts]);const body=files.get(url);
    return new Response(body??null,{status:body?200:404});
  });
  return calls;
}
test('two same-length players are distinguished by the clicked media bytes',async t=>{
  const a=bundle('123'),b=bundle('456','unrelated'),calls=mock(t,new Map([...a.files,...b.files]));
  const input={...a.input,masters:[b.master,a.master],fragments:[...b.fragments,...a.fragments]};
  assert.deepEqual(await matchXPlaybackSegments(input),{url:a.master,asset:'ext_tw_video/123'});
  assert(calls.every(([,opts])=>opts.credentials==='omit' && opts.redirect==='error' && opts.referrerPolicy==='no-referrer'));
});
test('likes and post details confirm the clicked document and player before and after resolving',async t=>{
  const a=bundle('123'),documentId='likes-doc',playerSrc='blob:https://x.com/test';
  mock(t,a.files);
  let confirmations=0;
  const api={
    tabs:{async sendMessage(tab,message,target){
      assert.equal(tab,7);assert.equal(target.documentId,documentId);
      assert.equal(message.playerSrc,playerSrc);confirmations++;
      return {ok:true,...a.input};
    }},
    scripting:{async executeScript({target,args}){
      assert.deepEqual(target.documentIds,[documentId]);assert.deepEqual(args,[playerSrc]);
      return [{frameId:0,documentId,result:a.proofs}];
    }}
  };
  for(const path of ['/i/history/likes','/example/status/123','/i/web/status/123/video/2']){
    assert.deepEqual(await findPlayingHls(api,{url:'https://x.com'+path,documentId,tab:{id:7},frameId:0},
      {type:'PAGE_SAVE_CURRENT',playerSrc,attemptId:'f'.repeat(32)}),{url:a.master,asset:'ext_tw_video/123'});
  }
  assert.equal(confirmations,6);
});
test('a preloaded clip of another length cannot cancel the selected player',async t=>{
  const a=bundle('101'),b=bundle('202','other');
  for(const track of [b.video,b.audio])b.files.set(track,b.files.get(track).replace('10.733','30.5'));
  mock(t,new Map([...a.files,...b.files]));
  for(const masters of [[a.master,b.master],[b.master,a.master]]){
    assert.deepEqual(await matchXPlaybackSegments({...a.input,masters,fragments:[...b.fragments,...a.fragments]}),
      {url:a.master,asset:'ext_tw_video/101'});
  }
});
test('ambiguous roots and two players serving identical video bytes do not match',async t=>{
  const a=bundle('101'),b=bundle('202'),files=new Map([...a.files,...b.files]);mock(t,files);
  assert.equal(await matchXPlaybackSegments({...a.input,masters:[a.master,b.master],fragments:[...a.fragments,...b.fragments]}),null);
  const alternate=a.master+'?tag=20';files.set(alternate,files.get(a.master));
  assert.equal(await matchXPlaybackSegments({...a.input,masters:[a.master,alternate]}),null);
});
test('signed, credential-bearing, foreign, mixed asset and excess candidate addresses fail closed',async t=>{
  const a=bundle('33'),calls=mock(t,a.files);
  for(const url of [a.master+'?token=sample',a.master.replace('https://','https://x@'),
      a.master.replace('video.twimg.com','cdn.example'),a.master+'#decorator']){
    assert.equal(await matchXPlaybackSegments({...a.input,masters:[url]}),null);
  }
  assert.equal(await matchXPlaybackSegments({...a.input,masters:Array(5).fill(a.master)}),null);
  assert.equal(calls.length,0);
  a.files.set(a.master,a.files.get(a.master).replace(a.audio,a.audio.replace('/33/','/34/')));
  assert.equal(await matchXPlaybackSegments(a.input),null);assert.equal(calls.length,1);
});
test('foreign init and DRM keys are never fetched; a missing audio track cannot pass',async t=>{
  const a=bundle('33'),calls=mock(t,a.files), video=a.files.get(a.video);
  a.files.set(a.video,video.replace(a.videoInit,'https://elsewhere.example/v.mp4'));
  assert.equal(await matchXPlaybackSegments(a.input),null);
  a.files.set(a.video,video.replace('#EXTM3U','#EXTM3U\n#EXT-X-KEY:METHOD=SAMPLE-AES,URI="https://elsewhere.example/key"'));
  assert.equal(await matchXPlaybackSegments(a.input),null);
  a.files.set(a.video,video);a.files.delete(a.audio);
  assert.equal(await matchXPlaybackSegments(a.input),null);
  assert(!calls.some(([url])=>url.includes('elsewhere.example')));
});
test('wrong duration, missing ENDLIST, duplicate hash and partial successes are insufficient',async t=>{
  const a=bundle('44');mock(t,a.files);
  assert.equal(await matchXPlaybackSegments({...a.input,duration:17.9}),null);
  assert.equal(await matchXPlaybackSegments({...a.input,proofs:[a.proofs[0],a.proofs[0]]}),null);
  assert.equal(await matchXPlaybackSegments({...a.input,proofs:[a.proofs[0],'0'.repeat(64)]}),null);
  a.files.set(a.video,a.files.get(a.video).replace('#EXT-X-ENDLIST',''));
  assert.equal(await matchXPlaybackSegments(a.input),null);
});
test('rejects truncated fragment boxes, incompatible init and declared HTTP errors',async t=>{
  const a=bundle('45');mock(t,a.files);
  a.input.fragments=a.fragments.slice(0,2);
  const first=a.files.get(a.fragments[0]);a.files.set(a.fragments[0],first.subarray(0,-1));
  assert.equal(await matchXPlaybackSegments(a.input),null);
  a.files.set(a.fragments[0],first);a.files.set(a.videoInit,init('soun'));
  assert.equal(await matchXPlaybackSegments(a.input),null);
  a.files.delete(a.videoInit);assert.equal(await matchXPlaybackSegments(a.input),null);
});
test('aborted operations do not read the network',async t=>{
  const a=bundle('46'),calls=mock(t,a.files);
  await assert.rejects(matchXPlaybackSegments(a.input,AbortSignal.abort()),{name:'AbortError'});assert.equal(calls.length,0);
});

