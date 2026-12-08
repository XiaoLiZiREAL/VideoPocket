import {xProgressiveFile,xGifAsset} from './x-player.mjs';

const week=7*86400000;
const origin=/^https:\/\/(?:(?:www|mobile|platform)\.)?(?:twitter|x)\.com\//;
const notes={
  USER_CANCELED:'下载已取消。',
  FILE_NO_SPACE:'下载文件夹所在的磁盘空间不足。请腾出空间或更换下载文件夹。',
  FILE_ACCESS_DENIED:'浏览器无法写入下载文件夹。请更换下载位置。',
  SERVER_FORBIDDEN:'X 拒绝了这次文件下载。请回到视频确认它还能播放。',
  SERVER_UNAUTHORIZED:'X 拒绝了这次文件下载。请回到视频确认它还能播放。',
  SERVER_BAD_CONTENT:'服务器没有返回预期的视频文件。',
  FILE_BLOCKED:'浏览器拦截了这个文件。'
};

function asset(url){
  if(xProgressiveFile(url))return new URL(url).pathname.split('/').slice(1,3).join('/');
  return xGifAsset(url);
}
export function lastInterrupted(rows,extensionId,now=Date.now()){
  if(!extensionId || !Array.isArray(rows))return null;
  const own=rows.filter(d=>d.byExtensionId===extensionId && d.incognito===false &&
    Number.isInteger(d.id) && Date.parse(d.startTime)>=now-week && Date.parse(d.startTime)<=now &&
    asset(d.url) && (!d.finalUrl || d.finalUrl===d.url)).sort((a,b)=>Date.parse(b.startTime)-Date.parse(a.startTime)||b.id-a.id);
  const i=own.findIndex(d=>d.state==='interrupted');
  if(i<0)return null;
  const d=own[i],later=own.slice(0,i).find(v=>asset(v.url)===asset(d.url) && ['complete','in_progress'].includes(v.state));
  const reason=Object.hasOwn(notes,d.error)?notes[d.error]:/^NETWORK_/.test(d.error || '')?'下载时网络连接中断。':
    /^SERVER_/.test(d.error || '')?'服务器未能完成文件传输。':'浏览器报告文件下载中断。';
  return {time:Date.parse(d.startTime),reason,later:later?.state || null};
}
export const historyQuery=now=>({urlRegex:'^https://video[.]twimg[.]com/(ext_tw_video|amplify_video|tweet_video)/',
  startedAfter:new Date(now-week).toISOString(),orderBy:['-startTime'],limit:100});

export function setupXHistory(api,doc){
  const box=doc.getElementById('x-history'),out=doc.getElementById('x-history-result');
  let generation=0;
  const current=async()=>{
    if(api.extension?.inIncognitoContext)return false;
    const [tab]=await api.tabs.query({active:true,lastFocusedWindow:true});
    return tab?.incognito===false && origin.test(tab.url || '') && !tab.pendingUrl;
  };
  current().then(ok=>{box.hidden=!ok;}).catch(()=>{});
  box.addEventListener('toggle',async()=>{
    const token=++generation;out.textContent='';
    if(!box.open)return;
    try{
      if(!await current()){box.hidden=true;return;}
      out.textContent='正在查看本机下载记录…';
      const now=Date.now(),rows=await api.downloads.search(historyQuery(now));
      if(!await current() || token!==generation || !box.open)return;
      const item=lastInterrupted(rows,api.runtime.id,now);
      if(!item){out.textContent='最近没有查到本插件中断的 X 文件下载。如果当时没有开始下载，这里不会有记录。';return;}
      const when=new Date(item.time).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
      out.textContent=when+' 开始下载。'+item.reason+(item.later==='complete'?' 同一视频后来已有文件下载完成。':
        item.later==='in_progress'?' 同一视频还有下载任务。':' 可按 Ctrl+J 查看浏览器下载记录。');
    }catch{if(token===generation)out.textContent='暂时无法读取本机下载记录。可按 Ctrl+J 查看。';}
  });
}
