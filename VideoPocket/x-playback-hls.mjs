import {matchXPlaybackSegments} from './x-hls-match.mjs';

// Ask the same clicked element twice. An X timeline can recycle it while the
// public playlist is being checked. The MAIN-world bridge returns hashes only.
export async function findPlayingHls(api,sender,msg,signal) {
  const page=new URL(sender.url);
  if(page.protocol!=='https:' || !/^(?:(?:www|mobile)\.)?(?:x|twitter)\.com$/.test(page.host) ||
     !/^\/(?:search|hashtag\/[^/]+|i\/history\/likes|(?:\w{1,15}|i\/web)\/status\/\d{1,22}(?:\/video\/[1-4])?|i\/videos\/tweet\/\d{1,22})\/?$/.test(page.pathname) || sender.frameId!==0 || !sender.documentId ||
     msg.type!=='PAGE_SAVE_CURRENT' || !/^[0-9a-f]{32}$/.test(msg.attemptId || '') ||
     !msg.playerSrc?.startsWith('blob:'+page.origin+'/'))return;
  const confirm=()=>api.tabs.sendMessage(sender.tab.id,{type:'VP_CONFIRM_PLAYER',
    playbackEvidence:true,attemptId:msg.attemptId,playerSrc:msg.playerSrc},{documentId:sender.documentId});
  let first, r;
  for(let attempt=0;attempt<6;attempt++){
    signal?.throwIfAborted();
    first=await confirm();
    if(!first?.ok)return;
    if(first.masters?.length && first.fragments?.length>=2){
      [r]=await api.scripting.executeScript({target:{tabId:sender.tab.id,documentIds:[sender.documentId]},
    world:'MAIN',func:(src)=>{
      const videos=[...document.querySelectorAll('video')].filter(v=>v.currentSrc===src);
      const v=videos.length===1 && videos[0];
      return v && !v.mediaKeys && globalThis.__videoPocketXPlaybackProof?.(v) || [];
      },args:[msg.playerSrc]});
      if(r?.result?.length>=2)break;
    }
    if(attempt<5)await new Promise(resolve=>setTimeout(resolve,700));
  }
  if(r?.documentId!==sender.documentId || r.frameId!==0 || !Array.isArray(r.result) || r.result.length<2)return;
  const hit=await matchXPlaybackSegments({...first,proofs:r.result},signal);
  if(!hit)return;
  const last=await confirm();
  return last?.ok && last.duration===first.duration ? hit : undefined;
}
