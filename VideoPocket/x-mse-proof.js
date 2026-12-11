// Associates short-lived file fingerprints with the player that received the
// bytes. This is only a cross-check for an original download. No recording,
// URL lookup, storage, network request or media-key access is performed here.
(()=>{
  const timeline=()=>/^\/(?:search|hashtag\/[^/]+|i\/history\/likes|(?:\w{1,15}|i\/web)\/status\/\d{1,22}(?:\/video\/[1-4])?|i\/videos\/tweet\/\d{1,22})\/?$/.test(location.pathname);
  // X changes timelines without creating a new document. Install the hooks
  // once and check the current route when the player actually uses them.
  if(window!==window.top ||
    !/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(location.origin) ||
    globalThis.__videoPocketXPlaybackProof || !globalThis.MediaSource ||
    !globalThis.SourceBuffer || !globalThis.crypto?.subtle || typeof WeakRef!=='function')return;
  const urls=new Map(),sources=new WeakMap(),blockedVideos=new WeakSet();
  const active=()=>timeline() && !document.hidden;
  const maxPart=4*1024*1024,maxMeta=64*1024,ttl=30000;
  let inflight=0,allowance=8*1024*1024,last=performance.now();
  const four=(v,i)=>String.fromCharCode(v.getUint8(i),v.getUint8(i+1),v.getUint8(i+2),v.getUint8(i+3));
  // Examine only bounded box headers and movie/fragment metadata. Never
  // search through a sample payload for a protection marker.
  const forbidden=new Set(['pssh','sinf','schm','schi','tenc','encv','enca','senc','saiz','saio','sgpd','sbgp','uuid'].map(
    s=>[...s].reduce((v,c)=>v*256+c.charCodeAt(0),0)));
  function clearMetadata(view,a,b){
    if(b-a>maxMeta)return false;
    for(let i=a;i<=b-4;i++)if(forbidden.has(view.getUint32(i)))return false;
    return true;
  }
  function boxes(v,a=0,b=v.byteLength){
    const out=[];
    while(a<b){
      if(out.length>=128 || b-a<8)return [];
      const size=v.getUint32(a);if(size<8 || size>b-a)return [];
      out.push({type:four(v,a+4),data:a+8,end:a+size});a+=size;
    }
    return out;
  }
  const only=(list,type)=>{const match=list.filter(b=>b.type===type);return match.length===1?match[0]:null;};
  const child=(v,box,type)=>box && only(boxes(v,box.data,box.end),type);
  const fits=(box,n)=>box && n<=box.end-box.data;
  function initTrack(v,movie,video){
    const trak=child(v,movie,'trak'),tkhd=child(v,trak,'tkhd'),mdia=child(v,trak,'mdia'),hdlr=child(v,mdia,'hdlr');
    const stsd=child(v,child(v,child(v,mdia,'minf'),'stbl'),'stsd');
    if(!fits(hdlr,12) || four(v,hdlr.data+8)!==(video?'vide':'soun') || !fits(stsd,16) ||
      v.getUint32(stsd.data)!==0 || v.getUint32(stsd.data+4)!==1 || !fits(tkhd,16))return 0;
    const entries=boxes(v,stsd.data+8,stsd.end);
    if(entries.length!==1 || !(video?['avc1','avc3','hvc1','hev1','av01','vp09']:['mp4a','Opus']).includes(entries[0].type))return 0;
    const version=v.getUint8(tkhd.data);
    if(version>1 || !fits(tkhd,version?24:16))return 0;
    const id=v.getUint32(tkhd.data+(version?20:12)),trex=child(v,child(v,movie,'mvex'),'trex');
    return fits(trex,8) && v.getUint32(trex.data+4)===id?id:0;
  }
  function revoke(s){s.blocked=true;s.hashes=[];s.epoch++;}
  function elements(s){
    if(s.blocked || !active())return;
    const source=s.ref.deref();if(!source || !['open','ended'].includes(source.readyState))return;
    let owner;
    for(const v of document.querySelectorAll('video'))if(v.currentSrc===s.url){
      if(owner || blockedVideos.has(v) || v.mediaKeys){revoke(s);return;}
      owner=v;
    }
    if(!owner || !owner.isConnected || owner.ownerDocument!==document || owner.srcObject ||
      !owner.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return;
    const r=owner.getBoundingClientRect();
    if(r.width<=0 || r.height<=0 || r.right<=0 || r.bottom<=0 || r.left>=innerWidth || r.top>=innerHeight)return;
    if(s.player && s.player.deref()!==owner){revoke(s);return;}
    s.player??=new WeakRef(owner);
    return owner;
  }
  function clearTracks(s){
    const src=s.ref.deref(),buffers=src && Array.from(src.sourceBuffers);
    return buffers?.length>0 && buffers.length===s.tracks.size && buffers.every(b=>s.tracks.get(b)?.id) &&
      [...s.tracks.values()].filter(t=>t.video).length===1;
  }
  function inspect(s,t,arg){
    if(!active() || s.blocked)return;
    const bytes=arg instanceof ArrayBuffer?new Uint8Array(arg):
      ArrayBuffer.isView(arg) && arg.buffer instanceof ArrayBuffer?new Uint8Array(arg.buffer,arg.byteOffset,arg.byteLength):null;
    if(!bytes || !bytes.length || bytes.length>maxPart){revoke(s);return;}
    const v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength),top=boxes(v);
    const movie=only(top,'moov');
    if(movie){
      if(!top.every(b=>['ftyp','moov','free'].includes(b.type)) || !clearMetadata(v,0,v.byteLength)){revoke(s);return;}
      const id=initTrack(v,movie,t.video);
      if(!id || t.id && t.id!==id){revoke(s);return;}
      s.epoch++;s.hashes=[];t.id=id;return;
    }
    // Reject split appends, multiple tracks, encryption and unexpected
    // adjunct boxes. Only one complete mdat payload is ever fingerprinted.
    const fragment=only(top,'moof'),data=only(top,'mdat');
    if(!t.id || !fragment || !data || fragment.end!==data.data-8 || data.end!==v.byteLength || data.end<=data.data ||
      !top.every(b=>['styp','sidx','moof','mdat'].includes(b.type)) || !clearMetadata(v,0,data.data)){revoke(s);return;}
    const traf=child(v,fragment,'traf'),tfhd=child(v,traf,'tfhd');
    if(!fits(tfhd,8) || v.getUint32(tfhd.data+4)!==t.id || !child(v,traf,'trun')){revoke(s);return;}
    if(!t.video || !clearTracks(s) || !elements(s) || inflight>=2 || t.busy)return;
    const now=performance.now(),size=data.end-data.data;
    allowance=Math.min(8*1024*1024,allowance+(now-last)*1024);last=now;
    if(size>allowance)return;
    allowance-=size;const epoch=s.epoch;
    // SubtleCrypto snapshots BufferSource bytes when called. The asynchronous
    // handlers retain a digest and append status only, never the media buffer.
    const pending={epoch,completed:false,time:now};
    t.pending=pending;t.busy=true;inflight++;
    crypto.subtle.digest('SHA-256',bytes.subarray(data.data,data.end)).then(hash=>{
      pending.hex=Array.from(new Uint8Array(hash),b=>b.toString(16).padStart(2,'0')).join('');
      publish(s,t,pending);
    }).catch(()=>{}).finally(()=>{inflight--;t.busy=false;});
  }
  function publish(s,t,p){
    if(t.pending!==p || !p.completed || !p.hex || s.blocked || p.epoch!==s.epoch || !elements(s) || !clearTracks(s))return;
    s.hashes=s.hashes.filter(h=>h.hex!==p.hex && performance.now()-h.at<=ttl).slice(-2);
    s.hashes.push({hex:p.hex,at:p.time});t.pending=null;
  }
  function wrap(obj,key,after){
    const d=Object.getOwnPropertyDescriptor(obj,key);
    if(typeof d?.value!=='function')return false;
    Object.defineProperty(obj,key,{...d,value:function(...args){
      const out=Reflect.apply(d.value,this,args);
      try{after(this,args,out);}catch{/* fingerprinting must never fail native playback */}
      return out;
    }});return true;
  }
  try{
    wrap(URL,'createObjectURL',(_,args,url)=>{
      if(!active() || !(args[0] instanceof MediaSource))return;
      const src=args[0];
      if(sources.has(src)){revoke(sources.get(src));return;}
      if(urls.size>=16){const first=urls.values().next().value;revoke(first);urls.delete(first.url);}
      const s={url,ref:new WeakRef(src),epoch:0,hashes:[],tracks:new Map()};
      sources.set(src,s);urls.set(url,s);
      src.addEventListener('sourceclose',()=>{revoke(s);urls.delete(url);},{once:true});
    });
    wrap(MediaSource.prototype,'addSourceBuffer',(src,args,b)=>{
      const s=sources.get(src);if(!s || s.blocked)return;
      const mime=typeof args[0]==='string' && /^(audio|video)\/mp4(?:\s*;|$)/i.exec(args[0]);
      if(!mime || s.tracks.size>=2){revoke(s);return;}
      const t={video:mime[1].toLowerCase()==='video',id:0};
      if([...s.tracks.values()].some(other=>other.video===t.video)){revoke(s);return;}
      s.epoch++;s.hashes=[];s.tracks.set(b,t);
      b.addEventListener('error',()=>revoke(s));b.addEventListener('abort',()=>revoke(s));
      b.addEventListener('updateend',e=>{if(e.isTrusted && !b.updating && t.pending){t.pending.completed=true;publish(s,t,t.pending);}});
    });
    wrap(SourceBuffer.prototype,'appendBuffer',(b,args)=>{
      if(!active()){for(const s of urls.values())if(s.tracks.has(b))revoke(s);return;}
      for(const s of urls.values()){const t=s.tracks.get(b);if(t && !s.blocked){try{inspect(s,t,args[0]);}catch{revoke(s);}break;}}
    });
    wrap(SourceBuffer.prototype,'changeType',b=>{for(const s of urls.values())if(s.tracks.has(b))revoke(s);});
    wrap(SourceBuffer.prototype,'remove',b=>{for(const s of urls.values())if(s.tracks.has(b)){s.epoch++;s.hashes=[];}});
    for(const type of ['encrypted','waitingforkey','emptied','loadstart'])document.addEventListener(type,e=>{
      const v=e.target;
      if(type==='encrypted' || type==='waitingforkey')blockedVideos.add(v);
      for(const s of urls.values())if(s.player?.deref()===v)revoke(s);
    },true);
    addEventListener('pagehide',()=>{for(const s of urls.values())revoke(s);urls.clear();});
    Object.defineProperty(globalThis,'__videoPocketXPlaybackProof',{value:v=>{
      if(!active() || !(v instanceof HTMLVideoElement))return [];
      const s=urls.get(v.currentSrc);if(!s || s.blocked || elements(s)!==v || !clearTracks(s))return [];
      // A short VOD can loop from its completed buffer without another append.
      // Its final samples still describe this source while the entire clip is buffered.
      const buffered=v.buffered, duration=v.duration;
      const complete=s.ref.deref()?.readyState==='ended' && Number.isFinite(duration) && duration>0 &&
        buffered?.length===1 && buffered.start(0)<=0.1 && buffered.end(0)>=duration-0.1;
      return s.hashes.filter(h=>complete || performance.now()-h.at<=ttl).map(h=>h.hex);
    }});
  }catch{/* Unsupported or immutable browser APIs leave the download path unchanged. */}
})();
