(() => {
  if(globalThis.__videoPocketRetiresOldControls || !document.documentElement)return;
  globalThis.__videoPocketRetiresOldControls=true;
  const retired=new WeakSet();
  function retire(el){
    if(el?.tagName!=='DIV' || globalThis.__videoPocketControls?.has(el) || retired.has(el) ||
       el.style.position!=='fixed' || el.style.zIndex!=='2147483647')return;
    const root=chrome.dom?.openOrClosedShadowRoot(el);
    if(root?.mode!=='closed')return;
    // Pre-1.99 controls had no owner attribute. Require the private shadow
    // markup and distinctive styling of an actual VideoPocket button.
    const style=root.querySelector(':scope > style') || root.firstElementChild;
    const mark=root.querySelector('.actions > button > span.mark[aria-hidden="true"]');
    const player=mark?.textContent==='↓' && root.querySelector('output[aria-live="polite"]') &&
      style?.tagName==='STYLE' && style.textContent.includes('background:#143e37');
    const b=root.firstElementChild;
    const cover=root.childElementCount===1 && b?.tagName==='BUTTON' && b.type==='button' &&
      b.style.backgroundColor==='rgb(24, 35, 44)' && b.style.borderRadius==='16px' &&
      b.style.fontFamily==='system-ui' && b.style.fontSize==='13px' && b.style.lineHeight==='18px' &&
      b.style.cursor==='pointer' && /^(下载视频|下载第 [1-4] 段|正在查找…|已开始下载|已保存|重试下载|请播放后重试|未能确认引用视频|视频已切换，请重新点选)$/.test(b.textContent);
    if(!player && !cover)return;
    retired.add(el);el.inert=true;el.style.setProperty('visibility','hidden','important');el.remove();
  }
  const observer=new MutationObserver(records=>{
    if(!chrome.runtime?.id){observer.disconnect();return;}
    for(const record of records)for(const node of record.addedNodes)retire(node);
  });
  function observe(){
    observer.disconnect();
    if(!chrome.runtime?.id)return;
    for(const mount of new Set([document.documentElement,document.fullscreenElement])){
      if(!mount)continue;
      for(const el of [...mount.children])retire(el);
      observer.observe(mount,{childList:true});
    }
  }
  observe();
  document.addEventListener('fullscreenchange',observe);
})();
