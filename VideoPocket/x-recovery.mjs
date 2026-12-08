const retryable=new Set(['NETWORK_FAILED','NETWORK_TIMEOUT','NETWORK_SERVER_DOWN','SERVER_FAILED','SERVER_UNREACHABLE','SERVER_CONTENT_LENGTH_MISMATCH']);
export function xRecoveryAction(task,download){
  if(!(task?.xRecovery || task?.xNativeFile) || task.xRestarted || task.blob || task.rejectedType || download?.paused || download?.state!=='interrupted' ||
      !retryable.has(download.error) || (download.danger && download.danger!=='safe'))return null;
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
