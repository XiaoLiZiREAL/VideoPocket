const hosts=['x.com','twitter.com'].flatMap(h=>[h,'www.'+h,'mobile.'+h]);
function postPage(address){
  try{const u=new URL(address);return u.protocol==='https:' && !u.username && !u.password && !u.port && hosts.includes(u.hostname);}catch{return false;}
}
export const xPendingTabKey=id=>'xOpenTab:'+id;
const resuming=new Map();
const eligible=tab=>Number.isInteger(tab?.id) && !tab.discarded && postPage(tab.url) && (!tab.pendingUrl || tab.pendingUrl===tab.url);
async function documentFor(api,id){
  const frame=await api.webNavigation.getFrame({tabId:id,frameId:0});
  return frame?.documentId && postPage(frame.url) && (!frame.documentLifecycle || frame.documentLifecycle==='active')?frame.documentId:null;
}
async function inject(api,tabId,documentId,reason){
  const files=['player-recording.js','x-cover-css.js','probe.js','x-feed-cover.js','x-text-card.js'];
  if(reason==='update')files.push('x-retire-controls.js');
  files.push('x-resume-hover.js');
  const target={tabId,documentIds:[documentId]};
  await api.scripting.executeScript({target,world:'MAIN',files:['x-mse-proof.js','x-search-page.js']}).catch(()=>{});
  return api.scripting.executeScript({target,files});
}

// The worker can sleep between installation and thaw. Persist only the exact
// document ID and install reason in the browser session, never the tab URL.
function resume(id,api){
  const key=xPendingTabKey(id),session=api.storage.session;
  const task=(resuming.get(id) || Promise.resolve()).catch(()=>{}).then(async()=>{
    const ticket=(await session.get(key))[key];if(!ticket)return;
    const tab=await api.tabs.get(id).catch(()=>null);
    if(eligible(tab) && tab.frozen)return;
    try{
      if(eligible(tab) && await documentFor(api,id)===ticket.documentId)
        await inject(api,id,ticket.documentId,ticket.reason);
    }catch{
      if((await api.tabs.get(id).catch(()=>null))?.frozen)return;
    }
    await session.remove(key);
  }).finally(()=>{if(resuming.get(id)===task)resuming.delete(id);});
  resuming.set(id,task);return task;
}
export function watchXTabThaw(api=chrome){
  api.tabs.onUpdated.addListener((id,change,tab)=>{
    if(change.frozen===false && eligible(tab))void resume(id,api).catch(()=>{});
  });
}

// Declarative content scripts handle new navigations. Attach the same scripts
// to already loaded X documents on install/update, without waking discarded tabs.
export async function attachOpenXTabs(details,api=chrome){
  if(!['install','update'].includes(details?.reason))return;
  const tabs=await api.tabs.query({url:hosts.map(h=>'https://'+h+'/*'),discarded:false});
  async function consume(){
    while(tabs.length){
      const tab=tabs.pop();
      if(!eligible(tab))continue;
      try{
        const documentId=await documentFor(api,tab.id);if(!documentId)continue;
        if(tab.frozen){
          await api.storage.session.set({[xPendingTabKey(tab.id)]:{documentId,reason:details.reason}});
          // It may already have thawed while the ticket was being written.
          if(!(await api.tabs.get(tab.id).catch(()=>null))?.frozen)await resume(tab.id,api);
        }else await inject(api,tab.id,documentId,details.reason);
      }catch{ /* The tab may have navigated, closed, or withheld site access. */ }
    }
  }
  await Promise.all(Array.from({length:Math.min(4,tabs.length)},consume));
}
