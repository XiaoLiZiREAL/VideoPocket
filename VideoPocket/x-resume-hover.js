// Only injected into already open tabs on install/update. The browser does
// not send a new pointermove when a different extension version takes over.
(()=>{
  if(location.pathname!=='/search' || window!==window.top)return;
  const page=location.href;
  function restore(){
    if(document.hidden || !document.hasFocus() || location.href!==page || !matchMedia('(any-hover: hover)').matches)return;
    const nodes=document.querySelectorAll('article :hover'),hit=nodes[nodes.length-1];
    if(!hit || hit.closest('[inert],[hidden]') || !hit.checkVisibility({checkOpacity:true,checkVisibilityCSS:true}))return;
    if(hit instanceof HTMLVideoElement || hit.closest('[data-testid="videoComponent"],[data-testid="videoPlayer"]')?.querySelector('video'))
      globalThis.videoPocketResumeHoveredPlayer?.(hit);
    else globalThis.videoPocketResumeHoveredCover?.(hit);
  }
  if(document.hidden || !document.hasFocus()){
    const events=new AbortController(),opts={signal:events.signal};
    const resume=()=>{if(document.hidden || !document.hasFocus())return;events.abort();requestAnimationFrame(restore);};
    document.addEventListener('visibilitychange',resume,opts);window.addEventListener('focus',resume,opts);
    window.addEventListener('pagehide',()=>events.abort(),opts);
  }else requestAnimationFrame(restore);
})();
