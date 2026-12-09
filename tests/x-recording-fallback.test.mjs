import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {readFileSync} from 'node:fs';
import {xMissingFileResponse} from '../VideoPocket/x-player.mjs';

const sender={url:'https://x.com/home',frameId:0,documentId:'page'};
const request={type:'PAGE_SAVE_CURRENT',playerSrc:'blob:https://x.com/sample',attemptId:'a'.repeat(32)};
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
function fixture({canRewind=true}={}){
  let receiver,onLookup;
  const messages=[],captures=[],buttons=[];
  class Element{
    constructor(){this.listeners={};this.children=[];this.dataset={};this.style={setProperty(){}};}
    addEventListener(name,fn){(this.listeners[name]??=[]).push(fn);}
    async fire(name,data){for(const fn of this.listeners[name]||[])await fn({target:this,currentTarget:this,...data});}
    append(...nodes){this.children.push(...nodes);this.lastElementChild=nodes.at(-1);for(const n of nodes)n.parentNode=this;}
    attachShadow(){return new Element();} setAttribute(){} removeAttribute(){} matches(){return false;}
    closest(){return null;} getAttribute(){return null;} querySelectorAll(){return [];}
  }
  class HTMLVideoElement extends Element{}
  const video=Object.assign(new HTMLVideoElement(),{isConnected:true,currentSrc:request.playerSrc,readyState:4,
    videoWidth:640,duration:8,seekable:{length:1,start:()=>0},poster:'',paused:false,
    checkVisibility:()=>true,getBoundingClientRect:()=>({left:0,top:0,right:640,bottom:360,width:640,height:360})});
  const document=Object.assign(new Element(),{title:'Fixture',baseURI:sender.url,documentElement:new Element(),
    createElement(name){const el=new Element();if(name==='button')buttons.push(el);return el;},
    createTreeWalker:()=>({nextNode:()=>false}),querySelectorAll:q=>q==='video'?[video]:[],
    elementFromPoint:()=>video,elementsFromPoint:()=>[video]});
  const location=new URL(sender.url), win={};win.top=win;
  vm.runInNewContext(source,{document,location,window:win,HTMLVideoElement,crypto,URL,WeakRef,NodeFilter:{SHOW_ELEMENT:1},
    AbortController,AbortSignal,performance,innerWidth:800,innerHeight:800,addEventListener(){},
    setTimeout:()=>1,clearTimeout(){},clearInterval(){},fetch:async()=>{throw Error('MediaSource');},
    chrome:{runtime:{id:'vp',getURL:s=>'chrome-extension://vp/'+s,onMessage:{addListener:fn=>receiver=fn},
      sendMessage:async m=>{messages.push(m.type);if(m.type==='VP_QUERY_HUD')return {hidden:false};
        if(m.type==='PAGE_SAVE_CURRENT'){onLookup?.();return xMissingFileResponse(sender,m,false);}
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
  return {video,open,focus,buttons,messages,captures,setLookup:fn=>onLookup=fn};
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
