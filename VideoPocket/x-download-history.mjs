import {xProgressiveFile,xGifAsset} from './x-player.mjs';

const week=7*86400000;
const origin=/^https:\/\/(?:(?:www|mobile|platform)\.)?(?:twitter|x)\.com\//;
const prestartKey='x-last-unstarted';
const unstarted={
  protected:'播放器已启用内容保护，请使用网站提供的离线功能。',
  request:'插件处理下载请求时出错。请回到当前视频重试，查看画面上的提示。',
  metadata:'X 暂时没有返回视频信息。稍后回到这段视频，再点一次下载。',
  changed:'插件没能确认还是刚才点的画面。请在想保存的视频上重新点「下载视频」。',
  missing:'没有找到能确认属于该画面的视频文件。可以先播放几秒，再点「下载视频」。'
};
// Trusted content scripts report only the result of the explicit save action.
// Keep one time and one category in browser-session storage; no post identity.
export async function rememberUnstarted(api,sender,msg,reply){
  if(sender?.tab?.incognito!==false || sender.frameId!==0 || !sender.documentId ||
    !/^https:\/\/(?:(?:www|mobile)\.)?(?:twitter|x)\.com\//.test(sender.url||'') ||
    !['PAGE_X_FEED_COVER','PAGE_X_STALLED_POST','PAGE_SAVE_CURRENT','PAGE_SAVE'].includes(msg.type) ||
    (msg.type.startsWith('PAGE_X_') && !/^\d{1,22}$/.test(msg.xPost||'')) || !/^[0-9a-f]{32}$/.test(msg.attemptId||'') ||
    !reply || Number.isInteger(reply.id) || reply.jobId || reply.queued)return;
  const kind=reply.playerChanged===true?'changed':reply.ok===false && reply.temporary===true?'metadata':
    reply.ok===false && reply.protectedPlayer===true?'protected':
    reply.ok===false && reply.noMatchingXFile===true?'missing':reply.ok===false && reply.error?'request':null;
  if(kind)await api.storage.session.set({[prestartKey]:{kind,time:Date.now()}});
}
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
      const now=Date.now(),[rows,entry]=await Promise.all([api.downloads.search(historyQuery(now)).catch(()=>null),
        api.storage?.session?.get(prestartKey).then(data=>data[prestartKey]).catch(()=>null)]);
      if(!await current() || token!==generation || !box.open)return;
      const item=lastInterrupted(rows,api.runtime.id,now);
      const when=time=>new Date(time).toLocaleString('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
      const lines=[];
      if(entry && Object.hasOwn(unstarted,entry.kind) && Number.isSafeInteger(entry.time) && entry.time>=now-week && entry.time<=Date.now())
        lines.push(when(entry.time)+' 有一次下载未启动。'+unstarted[entry.kind]);
      if(item)lines.push(when(item.time)+' 开始下载。'+item.reason+(item.later==='complete'?' 同一视频后来已有文件下载完成。':
        item.later==='in_progress'?' 同一视频还有下载任务。':' 可按 Ctrl+J 查看浏览器下载记录。'));
      if(!Array.isArray(rows))lines.push('暂时无法查看已启动的浏览器下载记录。');
      out.textContent=lines.join('\n') || '没有查到近期的 X 下载失败记录。';
    }catch{if(token===generation)out.textContent='暂时无法读取本机下载记录。可按 Ctrl+J 查看。';}
  });
}
