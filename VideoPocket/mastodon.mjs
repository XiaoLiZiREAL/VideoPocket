import {mediaLink,isFileKind} from './media-link.mjs';

function https(raw){
  if(typeof raw!=='string' || !raw || raw.length>16384)return null;
  try{const u=new URL(raw);return u.protocol==='https:' && !u.username && !u.password?u:null;}catch{return null;}
}
export function mastodonPost(raw){
  const u=https(raw);if(!u)return null;
  const m=/^\/@([a-z0-9_]{1,64})\/(\d{1,22})\/?$/i.exec(u.pathname);
  return m?{page:u.origin+'/@'+m[1]+'/'+m[2],origin:u.origin,author:m[1],id:m[2]}:null;
}
function activityMatches(post,raw){
  const a=https(raw);if(!a || a.origin!==post.origin || a.search || a.hash)return false;
  const m=/^\/(ap\/)?users\/([a-z0-9_]+)\/statuses\/(\d+)$/i.exec(a.pathname);
  return !!m && m[3]===post.id && (m[1]?/^\d+$/.test(m[2]):m[2].toLowerCase()===post.author.toLowerCase());
}
// Require the page's own ActivityStreams status and canonical social URL before
// treating a matching /@name/number path on an arbitrary site as Mastodon.
export function mastodonEvidence(raw,canonical,activity,video){
  const post=mastodonPost(raw);
  if(!post || post.page!==canonical || !activityMatches(post,activity))return null;
  return {page:post.page,activity,video:https(video)?.href || null};
}
export function mastodonItems(proof,data){
  const post=mastodonPost(proof?.page);
  if(!post || !activityMatches(post,proof.activity) || data?.id!==post.id || data?.url!==post.page || data?.uri!==proof.activity ||
     !['public','unlisted'].includes(data.visibility) || data.reblog!==null || typeof data.account?.username!=='string' ||
     data.account.username.toLowerCase()!==post.author.toLowerCase() || !Array.isArray(data.media_attachments) || data.media_attachments.length>32)
    throw Error('无法确认原帖和附件，请打开作者的公开帖子。');
  const items=[],seen=new Set(),ids=new Set();
  let videos=0;
  for(const [index,m] of data.media_attachments.entries()){
    if(!['video','gifv'].includes(m?.type))continue;
    videos++;
    const url=https(m.url),file=url && mediaLink(url.href);
    if(!file || !isFileKind(file.kind) || url.hash || !/^\d{1,22}$/.test(typeof m.id==='string'?m.id:'') || ids.has(m.id) || seen.has(file.url))continue;
    const original=m.meta?.original || {},w=original.width,h=original.height;
    const quality=[w,h].every(n=>Number.isSafeInteger(n) && n>0 && n<=65535)?w+'×'+h:'';
    const title='@'+post.author+' - '+post.id+' - 第 '+(index+1)+' 段';
    seen.add(file.url);ids.add(m.id);
    items.push({...file,title,displayTitle:'第 '+(index+1)+' 个附件'+(quality?' · '+quality:''),mastodonId:m.id,ordinal:index+1});
  }
  const file=items[0],origin=file && new URL(file.url).origin;
  const trusted=origin===post.origin || (post.origin==='https://mastodon.social' && origin==='https://files.mastodon.social');
  const auto=videos===1 && items.length===1 && trusted && data.sensitive===false && !data.spoiler_text && proof.video===file.url;
  return {items,auto:!!auto,mastodon:proof};
}
export async function readMastodon(proof,signal){
  const post=mastodonPost(proof?.page);
  if(!post || !activityMatches(post,proof.activity))throw Error('无效的 Mastodon 帖子链接。');
  const control=new AbortController();
  try{
    const r=await fetch(post.origin+'/api/v1/statuses/'+post.id,{credentials:'omit',redirect:'error',referrerPolicy:'no-referrer',
      cache:'no-store',headers:{Accept:'application/json'},signal:AbortSignal.any([control.signal,AbortSignal.timeout(12000),...(signal?[signal]:[])])});
    if(r.status!==200 || !r.body || !/^application\/json(?:\s*;|$)/i.test(r.headers.get('content-type')||''))
      throw Error('网站没有提供这条公开帖子的视频信息。');
    const reader=r.body.getReader(),decoder=new TextDecoder();let bytes=0,text='';
    for(;;){const {done,value}=await reader.read();if(done)break;if((bytes+=value.length)>1024*1024)throw Error('帖子信息过大。');text+=decoder.decode(value,{stream:true});}
    return mastodonItems(proof,JSON.parse(text+decoder.decode()));
  }finally{control.abort();}
}
export function selectedMastodon(result,msg){
  const item=result.items.find(i=>i.mastodonId===msg.id && i.ordinal===msg.ordinal && i.url===msg.url);
  if(!item || (msg.automatic && !result.auto))throw Error('帖子里的视频已变化，请重新选择。');
  return item;
}
