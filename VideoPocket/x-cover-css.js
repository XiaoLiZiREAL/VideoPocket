(() => {
  if (!/^https:\/\/(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(location.origin)) return;
  const marker='[data-testid="videoPlayer"],[data-testid="videoComponent"]';
  const official=/^https:\/\/pbs\.twimg\.com\/(?:(?:amplify_video|ext_tw_video)_thumb\/\d{1,22}\/(?:pu\/)?img\/|tweet_video_thumb\/)[\w-]+(?:\.(?:jpe?g|png|webp)(?::(?:thumb|small|medium|large|orig))?)?$/;
  // Called only on a player without an image element. Use its own bounds and
  // decorative siblings, never a background found elsewhere in the post.
  globalThis.videoPocketCssCover=(area,video)=>{
    const reference=video || area, parent=video?video.parentElement:area;
    if (!parent || parent.children.length>32 || (!video && area.querySelector(marker))) return '';
    const rect=reference.getBoundingClientRect();
    if (rect.width<100 || rect.height<64) return '';
    const nodes=new Set([reference,area,parent]);
    for (const node of parent.children) {
      if (['DIV','SPAN'].includes(node.tagName) && !node.childElementCount && !node.textContent.trim()) nodes.add(node);
    }
    let cover='';
    for (const node of nodes) {
      if (node.closest(marker)!==area || node.closest('[hidden],[inert],[aria-hidden="true"],button,[role="button"]') ||
          !node.checkVisibility({checkOpacity:true,checkVisibilityCSS:true})) continue;
      const b=node.getBoundingClientRect();
      if (Math.max(Math.abs(b.top-rect.top),Math.abs(b.left-rect.left),Math.abs(b.bottom-rect.bottom),Math.abs(b.right-rect.right))>3) continue;
      const paint=getComputedStyle(node).backgroundImage;
      if (!paint || paint==='none') continue;
      const path=/^url\("([^"]+)"\)$/.exec(paint)?.[1]?.split(/[?#]/,1)[0];
      if (cover || !path || !official.test(path)) return '';
      cover=path;
    }
    return cover;
  };
})();
