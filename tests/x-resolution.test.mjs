import test from 'node:test';
import assert from 'node:assert/strict';
import {hasXVisualChoices, publicWidgetUrl, readXCardVideo, readXNumberedCard, readXPostLinkItems, readXWidgetItems} from '../VideoPocket/x-widget-source.mjs';

const id='1234', quoteId='5678';
const source='https://cdn.syndication.twimg.com/tweet-result?id='+id;
const video=(mediaId, position)=>({
  type:'video',id_str:mediaId,media_key:'13_'+mediaId,
  media_url_https:'https://pbs.twimg.com/amplify_video_thumb/'+mediaId+'/img/cover.jpg',
  expanded_url:'https://x.com/test/status/'+id+'/video/'+position,
  video_info:{variants:[{content_type:'video/mp4',url:'https://video.twimg.com/amplify_video/'+mediaId+'/vid/avc1/640x360/clip.mp4'}]}
});
const photo={type:'photo',media_url_https:'https://pbs.twimg.com/media/photo.jpg'};
const mockPost=(t,post)=>t.mock.method(globalThis,'fetch',async()=>Response.json({__typename:'Tweet',id_str:id,...post}));
const read=ordinal=>readXPostLinkItems(id,source,ordinal);
function quotedCard(){
  const clip=video('222',1);
  delete clip.expanded_url;
  return {id_str:quoteId,user:{screen_name:'quoted'},card:{name:'unified_card',binding_values:{unified_card:{string_value:JSON.stringify({
    type:'video_website',components:['clip'],component_objects:{clip:{type:'media',data:{id:'13_222'}}},media_entities:{'13_222':clip}
  })}}}};
}

test('a numbered video in a mixed gallery remains selectable if an adjacent photo omits its link',async t=>{
  const target=video('222',2),unlinked=video('333',3);
  delete unlinked.expanded_url;
  mockPost(t,{mediaDetails:[photo,target,unlinked]});
  const items=await read(2);
  assert.deepEqual(items.map(i=>[i.index,i.videoOrder]),[[1,true],[2,false]]);
  assert.equal((await readXNumberedCard(id,source,2,target.media_url_https))?.mediaId,'222');
  assert.equal(await readXNumberedCard(id,source,2,unlinked.media_url_https),null);
  assert.equal(await readXNumberedCard(id,source,3),null);
});

test('a contradictory neighbor invalidates all numbered choices',async t=>{
  const target=video('222',2);
  mockPost(t,{mediaDetails:[{...photo,expanded_url:'https://x.com/test/status/'+quoteId+'/photo/1'},target]});
  assert.equal(await readXNumberedCard(id,source,2),null);
  assert.equal((await read(2))[0].videoOrder,false);
});

test('previous all-video arrays without permalinks keep their order',async t=>{
  const mediaDetails=[video('111',1),video('222',2)];
  for(const row of mediaDetails)delete row.expanded_url;
  mockPost(t,{mediaDetails});
  assert.equal((await readXNumberedCard(id,source,2))?.mediaId,'222');
});

test('enumerate outer and quoted video cards independently; do not automatically choose the outer video',async t=>{
  mockPost(t,{mediaDetails:[video('111',1)],quoted_tweet:quotedCard()});
  const items=await read(null);
  assert.deepEqual(items.map(i=>[i.postId,i.parentPostId,i.mediaId,i.onlyVideo]),[
    [id,undefined,'111',false],[quoteId,id,'222',false]
  ]);
  const embedded=await readXWidgetItems(publicWidgetUrl(id),source);
  assert.deepEqual(embedded.map(i=>[i.mediaId,i.quoteId,i.onlyVideo]),[['111',undefined,false],['222',quoteId,false]]);
  assert.equal((await readXCardVideo(id,source,items[1].poster))?.parentPostId,id);
  assert.deepEqual((await read(1)).map(i=>i.mediaId),['111']);
});

test('allow a quote-only post but never use its video for an outer numbered link',async t=>{
  mockPost(t,{quoted_tweet:quotedCard()});
  assert.equal((await read(null))[0]?.onlyVideo,true);
  assert.deepEqual(await read(1),[]);
});

test('a quote with mismatching string and numeric IDs cannot contribute a card',async t=>{
  mockPost(t,{quoted_tweet:{...quotedCard(),id:9999}});
  assert.deepEqual(await read(null),[]);
});

test('current-post choices distinguish verified quoted artwork and reject ambiguous previews',async t=>{
  mockPost(t,{mediaDetails:[video('111',1)],quoted_tweet:quotedCard()});
  const items=await read(null),link={postId:id,ordinal:null};
  assert.equal(hasXVisualChoices(link,items),true);
  assert.equal(hasXVisualChoices({...link,ordinal:1},items),false);
  assert.equal(hasXVisualChoices({...link,postId:quoteId},items),false);
  assert.equal(hasXVisualChoices(link,[items[0],{...items[1],poster:items[0].poster.replace('.jpg','?format=jpg')}]),false);
});
