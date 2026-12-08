export function downloadSettingsUrl(nav){
  const edge=nav.userAgentData?.brands?.some(b=>b.brand==='Microsoft Edge') || /\bEdg\//.test(nav.userAgent || '');
  return edge?'edge://settings/downloads':'chrome://settings/downloads';
}

export function setupDownloadSettings(api,doc,nav){
  const button=doc.getElementById('download-settings'),help=doc.getElementById('download-settings-help');
  button.addEventListener('click',async()=>{
    if(button.disabled)return;
    button.disabled=true;
    const url=downloadSettingsUrl(nav);
    try{
      await api.tabs.create({url});help.hidden=true;
    }catch{
      help.textContent='请在浏览器地址栏打开 '+url;help.hidden=false;
    }finally{button.disabled=false;}
  });
}
if(typeof document!=='undefined')setupDownloadSettings(chrome,document,navigator);
