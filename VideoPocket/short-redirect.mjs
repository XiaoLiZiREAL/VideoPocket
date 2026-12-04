export async function readShortRedirect(url,cancel,api,destinationFromHeaders,readHtml,failure){
  cancel.throwIfAborted();
  const origin=api.runtime.getURL('').slice(0,-1);
  const events=api.webRequest.onHeadersReceived;
  const control=new AbortController();
  let total=0,destination;
  function observe(e){
    if(e.initiator!==origin || e.url!==url || e.method!=='GET')return;
    total++;
    destination=destinationFromHeaders(e.statusCode,e.responseHeaders);
  }
  events.addListener(observe,{urls:[url],types:['xmlhttprequest']},['responseHeaders']);
  try{
    const result=await fetch(url,{method:'GET',redirect:'manual',credentials:'omit',referrerPolicy:'no-referrer',
      cache:'no-store',signal:AbortSignal.any([cancel,control.signal,AbortSignal.timeout(8000)])});
    cancel.throwIfAborted();
    if(result.type==='opaqueredirect' && total===1 && destination)return destination;
    if(readHtml && result.status===200 && result.url===url && !result.redirected){
      const post=await readHtml(result);cancel.throwIfAborted();
      if(post)return post;
    }
    throw Error();
  }catch{
    cancel.throwIfAborted();
    throw Error(failure);
  }finally{control.abort();events.removeListener(observe);}
}
