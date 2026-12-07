const hosts=['x.com','twitter.com'].flatMap(h=>[h,'www.'+h,'mobile.'+h]);
function postPage(address){
  try{const u=new URL(address);return u.protocol==='https:' && !u.username && !u.password && !u.port && hosts.includes(u.hostname);}catch{return false;}
}

// Declarative content scripts handle new navigations. Attach the same scripts
// to already loaded X documents on install/update, without waking discarded tabs.
export async function attachOpenXTabs(details,api=chrome){
  if(!['install','update'].includes(details?.reason))return;
  const tabs=await api.tabs.query({url:hosts.map(h=>'https://'+h+'/*'),discarded:false});
  async function consume(){
    while(tabs.length){
      const tab=tabs.pop();
      if(!Number.isInteger(tab.id) || tab.discarded || tab.frozen || !postPage(tab.url) || tab.pendingUrl && tab.pendingUrl!==tab.url)continue;
      try{
        const frame=await api.webNavigation.getFrame({tabId:tab.id,frameId:0});
        if(!frame?.documentId || !postPage(frame.url) || frame.documentLifecycle && frame.documentLifecycle!=='active')continue;
        const files=['player-recording.js','x-cover-css.js','probe.js','x-feed-cover.js'];
        if(details.reason==='update')files.push('x-retire-controls.js');
        await api.scripting.executeScript({target:{tabId:tab.id,documentIds:[frame.documentId]},files});
      }catch{ /* The tab may have navigated, closed, or withheld site access. */ }
    }
  }
  await Promise.all(Array.from({length:Math.min(4,tabs.length)},consume));
}
