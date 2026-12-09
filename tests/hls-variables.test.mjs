import {test} from 'node:test';
import assert from 'node:assert/strict';
import {saveHls, matchHlsEvidence, matchHlsGroup} from '../VideoPocket/hls.mjs';

const origin = 'https://media.example/';
const master = origin + 'master.m3u8';
const child = origin + 'renditions/high.m3u8';
const a = origin + 'parts/a.ts', b = origin + 'parts/b.ts';
const mainText = [
  '#EXTM3U', '#EXT-X-VERSION:8', '#EXT-X-DEFINE:NAME="dir",VALUE="renditions"',
  '#EXT-X-DEFINE:NAME="path",VALUE="../parts"', '#EXT-X-STREAM-INF:BANDWIDTH=900000',
  '{$dir}/high.m3u8'
].join('\n');
const mediaText = [
  '#EXTM3U', '#EXT-X-VERSION:8', '#EXT-X-DEFINE:IMPORT="path"', '#EXT-X-TARGETDURATION:1',
  '#EXTINF:1,', '{$path}/a.ts', '#EXTINF:1,', '{$path}/b.ts', '#EXT-X-ENDLIST'
].join('\n');

// Two TS packets with distinct audio and video PES stream identifiers.
// This fixture exercises HLS addressing and ordered assembly, not decoding.
function segment(id) {
  const data = new Uint8Array(376).fill(id);
  data.set([0x47,0x40,1,0x10,0,0,1,0xe0],0);
  data.set([0x47,0x40,2,0x10,0,0,1,0xc0],188);
  return data;
}
function serve(t, files) {
  const seen = [];
  t.mock.method(globalThis,'fetch',async url => {
    seen.push(url);
    assert(files.has(url), 'unexpected request: ' + url);
    return new Response(files.get(url));
  });
  return seen;
}
test('downloads exact segment bytes from variable master and imported child names',async t=>{
  const one=segment(1), two=segment(2);
  const seen=serve(t,new Map([[master,mainText],[child,mediaText],[a,one],[b,two]]));
  const {blob,ext}=await saveHls(master);
  assert.equal(ext,'ts');
  assert.deepEqual(new Uint8Array(await blob.arrayBuffer()),new Uint8Array([...one,...two]));
  assert.deepEqual(seen,[master,child,a,b]);
});
test('resolves child evidence in master scope even when probed separately first',async t=>{
  serve(t,new Map([[master,mainText],[child,mediaText]]));
  const requests=new Set([master,child,a,b]);
  assert.equal(await matchHlsEvidence(master,requests,2),true);
  assert.equal(await matchHlsGroup([child,master],requests,2),master);
  assert.equal(await matchHlsEvidence(master,new Set([master,child,a]),2),false);
});
test('resolves quoted initialization URI containing a comma and range-backed fragments',async t=>{
  const files=new Map([[master,['#EXTM3U','#EXT-X-DEFINE:NAME="file",VALUE="track,1.mp4"',
    '#EXT-X-MAP:URI="{$file}",BYTERANGE="16@0"','#EXTINF:2,','#EXT-X-BYTERANGE:20@16','{$file}',
    '#EXTINF:2,','#EXT-X-BYTERANGE:20','{$file}','#EXT-X-ENDLIST'].join('\n')]]);
  serve(t,files);
  const media=origin+'track,1.mp4', evidence=new Set([media]);
  assert.equal(await matchHlsEvidence(master,evidence,4,undefined,new Map([[media,[{start:16,end:55}]]])),true);
});
test('requires explicit import in the child and rejects missing names before fetching parts',async t=>{
  const seen=serve(t,new Map([[master,mainText],[child,mediaText.replace('#EXT-X-DEFINE:IMPORT="path"\n','')]]));
  await assert.rejects(saveHls(master),/未定义/);
  assert.deepEqual(seen,[master,child]);
});
test('rejects duplicate definitions, forward references, unbounded expansion and non-HTTP addresses',async t=>{
  const files=new Map(), seen=serve(t,files);
  for (const [defs,ref,reason] of [
    [['#EXT-X-DEFINE:NAME="a",VALUE="1"','#EXT-X-DEFINE:NAME="a",VALUE="2"'],'{$a}',/变量声明/],
    [['#EXT-X-DEFINE:NAME="a",VALUE="{$b}"','#EXT-X-DEFINE:NAME="b",VALUE="ok"'],'{$a}',/未定义/],
    [['#EXT-X-DEFINE:NAME="a",VALUE="'+'x'.repeat(16384)+'"'],'{$a}'.repeat(256),/展开后的播放列表过大/],
    [['#EXT-X-DEFINE:NAME="a",VALUE="file:"'],'{$a}///local',/地址格式/]
  ]) {
    files.set(master,['#EXTM3U',...defs,'#EXTINF:1,',ref,'#EXT-X-ENDLIST'].join('\n'));
    await assert.rejects(saveHls(master),reason);
  }
  assert.deepEqual(seen,Array(4).fill(master));
});
test('protected playlists still stop before requesting keys or media',async t=>{
  const seen=serve(t,new Map([[master,mainText],[child,mediaText.replace('#EXTINF:1,',
    '#EXT-X-KEY:METHOD=AES-128,URI="{$path}/key"\n#EXTINF:1,')]]));
  await assert.rejects(saveHls(master),{name:'NotAllowedError'});
  assert.deepEqual(seen,[master,child]);
});

