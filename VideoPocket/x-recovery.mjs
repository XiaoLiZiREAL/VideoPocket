import {xProgressiveFile} from './x-player.mjs';
const retryable=new Set(['NETWORK_FAILED','NETWORK_TIMEOUT','NETWORK_SERVER_DOWN','SERVER_FAILED','SERVER_UNREACHABLE','SERVER_CONTENT_LENGTH_MISMATCH']);
export function missingAsset(task,d,extensionId){
  const r=task?.xRecovery;
  if(!r || !task.xNativeFile || !extensionId || d?.byExtensionId!==extensionId || r.tabId!==task.tabId ||
    r.linkScope!==(d.incognito?'private':'normal') || r.sourceUrl!==d.url || (d.finalUrl && d.finalUrl!==d.url) || !xProgressiveFile(d.url))return '';
  const asset=new URL(d.url).pathname.split('/').slice(1,3).join('/');
  if(r.queueAsset && r.queueAsset!==asset)return '';
  return typeof r.url==='string' && r.url.startsWith('https://video.twimg.com/'+asset+'/') &&
    /^(?:pu\/)?pl\/[\w-]+\.m3u8(?:\?tag=\d{1,10})?$/.test(r.url.slice(('https://video.twimg.com/'+asset+'/').length))?asset:'';
}
export async function confirmedMissing(url,request=fetch){
  try{
    const r=await request(url,{method:'HEAD',credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',cache:'no-store',signal:AbortSignal.timeout(4000)});
    return !r.redirected && r.url===url && [404,410].includes(r.status);
  }catch{return false;}
}
export function xRecoveryAction(task,download,extensionId){
  if(!(task?.xRecovery || task?.xNativeFile) || task.xRestarted || task.blob || task.rejectedType || download?.paused || download?.state!=='interrupted' ||
      (download.danger && download.danger!=='safe'))return null;
  if(download.error==='SERVER_BAD_CONTENT' && missingAsset(task,download,extensionId))return 'check-missing';
  if(!retryable.has(download.error))return null;
  if(!download.canResume)return task.xRecovery?'segments':'restart';
  if(task.xResumeBytes===undefined)return 'resume';
  // The native attempt is already over. Extra bytes received before the
  // second interruption do not mean the browser is still downloading.
  return task.xRecovery?'segments':'restart';
}

// A manual retry and a download interruption can arrive at the same time.
// Retain only a receipt in session storage so the worker can sleep between events.
export function recoveryStarter(storage,start){
  const active=new Map();
  function binding(request){
    const owner=request.owner;
    return Number.isInteger(request.tabId) && ['normal','private'].includes(request.linkScope) &&
      typeof owner?.documentId==='string' && owner.documentId && /^[a-f0-9]{32}$/.test(owner.attemptId || '') ?
      {tabId:request.tabId,linkScope:request.linkScope,documentId:owner.documentId,attemptId:owner.attemptId}:null;
  }
  function recover(id,request){
    if(!Number.isInteger(id))return start(request);
    if(active.has(id))return active.get(id).job;
    const key='xRetry:'+id;
    const click=binding(request);
    const job=(async()=>{
      const prior=(await storage.get(key))[key];
      if(prior?.jobId)return prior.jobId;
      const jobId=await start(request);
      await storage.set({[key]:{jobId,time:Date.now(),...click}});
      return jobId;
    })().finally(()=>active.delete(id));
    active.set(id,{job,click});return job;
  }
  recover.has=async id=>active.has(id) || !!(await storage.get('xRetry:'+id))['xRetry:'+id]?.jobId;
  // Clearing the old interrupted MP4 from browser history does not cancel
  // an active HLS transfer. Bound receipts contain no URL and expire in session cleanup.
  recover.forgetUnbound=async id=>{
    const key='xRetry:'+id,receipt=(await storage.get(key))[key];
    if(!receipt?.attemptId)await storage.remove(key);
  };
  recover.forClick=async(id,tabId,linkScope,documentId,attemptId)=>{
    const matches=r=>r && r.tabId===tabId && r.linkScope===linkScope && r.documentId===documentId && r.attemptId===attemptId;
    const pending=active.get(id);
    if(matches(pending?.click))await pending.job.catch(()=>{});
    const key='xRetry:'+id,receipt=(await storage.get(key))[key];
    return matches(receipt)?receipt.jobId:null;
  };
  return recover;
}
