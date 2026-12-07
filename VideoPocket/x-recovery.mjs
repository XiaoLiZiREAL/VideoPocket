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
  function recover(id,request){
    if(!Number.isInteger(id))return start(request);
    if(active.has(id))return active.get(id);
    const key='xRetry:'+id;
    const job=(async()=>{
      const prior=(await storage.get(key))[key];
      if(prior?.jobId)return prior.jobId;
      const jobId=await start(request);
      await storage.set({[key]:{jobId,time:Date.now()}});
      return jobId;
    })().finally(()=>active.delete(id));
    active.set(id,job);return job;
  }
  recover.has=async id=>active.has(id) || !!(await storage.get('xRetry:'+id))['xRetry:'+id]?.jobId;
  return recover;
}
