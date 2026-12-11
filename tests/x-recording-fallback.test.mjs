import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {xMissingFileResponse} from '../VideoPocket/x-player.mjs';
import {rememberUnstarted} from '../VideoPocket/x-download-history.mjs';
import {currentSearchItem} from '../VideoPocket/x-search-item.mjs';

const sender={url:'https://x.com/home',frameId:0,documentId:'page'};
const request={type:'PAGE_SAVE_CURRENT',playerSrc:'blob:https://x.com/sample',attemptId:'a'.repeat(32)};
test('an unstarted player download reports its cause without storing the post or media URL',async()=>{
  const records=[],api={storage:{session:{set:value=>records.push(Object.values(value)[0])}}};
  const normal={...sender,tab:{incognito:false}};
  for(const protectedMedia of [false,true]){
    await rememberUnstarted(api,normal,request,xMissingFileResponse(normal,request,protectedMedia));
  }
  await rememberUnstarted(api,{...normal,tab:{incognito:true}},request,xMissingFileResponse(normal,request,false));
  await rememberUnstarted(api,normal,request,{ok:true,id:7});
  assert.deepEqual(records.map(r=>r.kind),['missing','protected']);
  assert(records.every(r=>Object.keys(r).sort().join(',')==='kind,time'));
});
test('recording offers are limited to a top-level X request for its own playback, never a cover or protected player',()=>{
  assert.equal(xMissingFileResponse(sender,request,false).offerPlayerRecording,true);
  for(const [s,m,protectedMedia] of [[sender,request,true],[{...sender,frameId:1},request,false],
    [sender,{...request,type:'PAGE_X_FEED_COVER'},false],[sender,{...request,attemptId:''},false],
    [sender,{...request,playerSrc:'blob:https://other.test/video'},false]]){
    assert.equal(xMissingFileResponse(s,m,protectedMedia).offerPlayerRecording,undefined);
  }
  const embed=xMissingFileResponse({...sender,url:'https://platform.x.com/embed/Tweet.html?id=1'},request,false);
  assert.equal(embed.widgetLookup,true);assert.equal(embed.offerPlayerRecording,undefined);
});

// Run the shipped content script with one visible player and a worker that
// found no file. Use its normal popup message, focus and button listeners.
const source=readFileSync(new URL('../VideoPocket/probe.js',import.meta.url),'utf8');
function fixture({canRewind=true,solo=false,resources=[]}={}){
  let receiver,onLookup;
  const messages=[],captures=[],buttons=[];
  class Element{
    constructor(){this.listeners={};this.children=[];this.dataset={};this.style={setProperty(){}};}
    addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}
    async fire(name,data){for(const fn of this.listeners[name]||[])await fn({target:this,currentTarget:this,...data});}
    append(...nodes){this.children.push(...nodes);this.lastElementChild=nodes.at(-1);for(const n of nodes)n.parentNode=this;}
    attachShadow(){return new Element();} setAttribute(){} removeAttribute(){} matches(){return false;}
    closest(){return null;} getAttribute(){return null;} querySelectorAll(){return [];} querySelector(){return null;}
  }
  class HTMLVideoElement extends Element{}
  const video=Object.assign(new HTMLVideoElement(),{isConnected:true,currentSrc:request.playerSrc,readyState:4,
    videoWidth:640,videoHeight:360,duration:8,currentTime:2,seekable:{length:1,start:()=>0},poster:'',paused:false,
    checkVisibility:()=>true,getBoundingClientRect:()=>({left:0,top:0,right:640,bottom:360,width:640,height:360})});
  const document=Object.assign(new Element(),{title:'Fixture',baseURI:sender.url,documentElement:new Element(),
    createElement(name){const el=new Element();if(name==='button')buttons.push(el);return el;},
    createTreeWalker:()=>({nextNode:()=>false}),querySelectorAll:q=>q==='video'?[video]:[],
    elementFromPoint:()=>video,elementsFromPoint:()=>[video]});
  const location=new URL(solo?'https://x.com/search?q=test':sender.url), win={};win.top=win;
  if(solo){
    const article=new Element(),area=new Element(),link=new URL('/test/status/123',location),time=new Element();
    time.closest=s=>s==='a'?link:s==='article'?article:null;
    area.closest=s=>s==='article'?article:null;area.contains=n=>n===video;
    area.querySelectorAll=s=>s==='video'?[video]:[];
    article.querySelectorAll=s=>s==='a[href] time'?[time]:s==='video'?[video]:s.includes('videoPlayer')?[area]:[];
    video.src=video.currentSrc;video.hasAttribute=s=>s==='src';video.closest=s=>s==='article'?article:s.includes('videoPlayer')?area:null;
  }
  const send=m=>new Promise(resolve=>receiver(m,{id:'vp',url:'chrome-extension://vp/popup.html'},resolve));
  vm.runInNewContext(source,{document,location,window:win,HTMLVideoElement,crypto,URL,WeakRef,NodeFilter:{SHOW_ELEMENT:1},
    AbortController,AbortSignal,performance:solo?{now:()=>100,timeOrigin:1000,getEntriesByType:()=>resources}:performance,innerWidth:800,innerHeight:800,addEventListener(){},
    setTimeout:()=>1,clearTimeout(){},clearInterval(){},fetch:async()=>{throw Error('MediaSource');},
    chrome:{runtime:{id:'vp',getURL:s=>'chrome-extension://vp/'+s,onMessage:{addListener:fn=>receiver=fn},
      sendMessage:async m=>{messages.push(m.type);if(m.type==='VP_QUERY_HUD')return {hidden:false};
        if(m.type==='PAGE_SAVE_CURRENT')return (await onLookup?.(m,send)) || xMissingFileResponse(sender,m,false);
        return {ok:true};}}},
    videoPocketPlayerRecording:{canOffer:v=>!v.mediaKeys && v.isConnected,canRewind:()=>canRewind,
      async start(v,options){captures.push({video:v,fromStart:options.fromStart});return {};}}
  });
  const open=async()=>{
    const result=await new Promise(resolve=>receiver({type:'VP_X_VISIBLE_SAVE',page:location.href},
      {id:'vp',url:'chrome-extension://vp/popup.html'},resolve));
    await new Promise(setImmediate);return result;
  };
  const focus=async()=>{document.activeElement=video;await document.fire('focusin',{target:video,composedPath:()=>[video]});await new Promise(setImmediate);};
  return {video,open,focus,buttons,messages,captures,setLookup:fn=>onLookup=fn,
    receipt:()=>send({type:'VP_X_CURRENT_RECEIPT',page:location.href}),
    load:()=>document.fire('loadstart',{target:video,isTrusted:true,timeStamp:1})};
}

test('popup returns an actionable message; retry does not capture; only an explicit recording click starts it',async()=>{
  const f=fixture();await f.focus();
  const r=await f.open();
  assert.match(r.message,/从头录制/);assert.equal(f.buttons[0].lastElementChild.textContent,'重试下载原片');
  assert.equal(f.buttons[1].hidden,false);assert.equal(f.buttons[1].textContent,'从头录制');
  await f.buttons[0].fire('click',{isTrusted:true,detail:0});
  assert.equal(f.messages.filter(x=>x==='PAGE_SAVE_CURRENT').length,2);
  await f.buttons[1].fire('click',{isTrusted:false,detail:0});assert.equal(f.captures.length,0);
  await f.buttons[1].fire('click',{isTrusted:true,detail:0});assert.deepEqual(f.captures,[{video:f.video,fromStart:true}]);
});

test('the popup can recover only the receipt of the same visible player and source',async()=>{
  const f=fixture();await f.focus();
  assert.equal((await f.receipt()).id,undefined);
  f.setLookup(()=>({ok:true,id:71}));
  assert.equal((await f.open()).id,71);
  assert.equal((await f.receipt()).id,71);
  f.video.currentSrc+='-next';
  assert.equal((await f.receipt()).id,undefined);
  assert.equal(f.messages.filter(m=>m==='PAGE_SAVE_CURRENT').length,1);
});
test('nonseekable player is explicitly offered current-position recording; stale player cannot start',async()=>{
  const f=fixture({canRewind:false});await f.focus();
  assert.match((await f.open()).message,/从当前进度录制/);
  assert.equal(f.buttons[1].textContent,'从当前进度录制');
  f.video.currentSrc+='-changed';
  await f.buttons[1].fire('click',{isTrusted:true,detail:0});
  assert.equal(f.captures.length,0);assert.equal(f.buttons[1].hidden,true);
});

test('no recording choice if the video became protected during lookup',async()=>{
  const f=fixture();await f.focus();f.setLookup(()=>{f.video.mediaKeys={};});
  const r=await f.open();assert.ok(!r.message?.includes('录制'));assert.equal(f.captures.length,0);
  assert.equal(f.buttons[1].hidden,true);
});

const cdn='https://video.twimg.com/amplify_video/200/',master=cdn+'pl/clip.m3u8',
  poster='https://pbs.twimg.com/amplify_video_thumb/200/img/a.jpg',mp4=cdn+'vid/avc1/640x360/a.mp4';
const candidate={duration:8,width:640,height:360,poster,master};
test('posterless search playback confirms only this click, duration and observed single CDN asset',async()=>{
  const resources=[master,cdn+'vid/avc1/640x360/one.m4s'].map(name=>({name,initiatorType:'fetch',startTime:5,responseEnd:10}));
  const f=fixture({solo:true,resources});await f.load();
  let checks=0;
  f.setLookup(async(m,send)=>{
    assert.equal(m.playingSolo,true);assert.equal(m.xPost,'123');assert.equal(m.solePlayer,true);
    const ask=(changes={},proof=candidate)=>send({type:'VP_CONFIRM_PLAYER',playerSrc:m.playerSrc,xPost:m.xPost,
      attemptId:m.attemptId,playingSolo:proof,...changes});
    assert.equal((await ask()).ok,true);checks++;
    assert.equal((await ask({attemptId:'not-this-click'})).ok,false);checks++;
    assert.equal((await ask({},{...candidate,duration:9})).ok,false);checks++;
    assert.equal((await ask({},{...candidate,master:cdn+'pl/other.m3u8'})).ok,false);checks++;
    resources.push({...resources[0],name:master.replace('/200/','/201/')});
    assert.equal((await ask()).ok,false);checks++;
  });
  const reply=await f.open();assert.equal(checks,5,reply.error);
});

test('posterless lookup needs a fresh ordinary, single, public video record and matching CDN identity',async()=>{
  let row={type:'video',id_str:'200',media_url_https:poster,video_info:{duration_millis:8000,variants:[
    {content_type:'application/x-mpegURL',url:master},{content_type:'video/mp4',url:mp4}]}};
  let record={id_str:'123',playingSoloPublic:true,mediaDetails:[row]};
  const api={scripting:{executeScript:async({func,args})=>[{documentId:'page',frameId:0,result:vm.runInNewContext(
    '('+func.toString()+')(...args)',{args,location:{pathname:'/search'},__vpSearchBareMedia3:id=>id==='123'?record:null})}]}};
  const m={...request,playingSolo:true,solePlayer:true,xPost:'123',poster:'',searchList:true};
  const get=(extra={})=>currentSearchItem(api,{...sender,tab:{id:1},url:'https://x.com/search?q=example'},{...m,...extra});
  assert.equal((await get()).url,mp4);
  assert.equal(await get({quoteParent:'456'}),undefined);
  record.playingSoloPublic=false;assert.equal(await get(),undefined);
  record.playingSoloPublic=true;record.mediaDetails=[row,row];assert.equal(await get(),undefined);
  record.mediaDetails=[{...row,id_str:'999'}];assert.equal(await get(),undefined);
});
