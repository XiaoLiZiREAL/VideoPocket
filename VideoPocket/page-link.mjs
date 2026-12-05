import {parseXPostLink} from './x-widget-source.mjs';
import {mediaLink,isFileKind} from './media-link.mjs';
import {biliEmbed} from './bili-share.mjs';
import {streamableEmbed} from './streamable.mjs';
import {archiveEmbed} from './archive.mjs';
import {giphyGif} from './giphy.mjs';
import {tedShare,readTedPage,tedFile} from './ted.mjs';
import {cctvPage,cctvArticle} from './cctv.mjs';
import {schemaVideoSources,microdataVideos} from './schema-video.mjs';
import {peerPage,peerProof,readPeer} from './peertube.mjs';
import {wikipediaOriginal} from './commons.mjs';
import {mastodonPost,mastodonEvidence,readMastodon} from './mastodon.mjs';

export function pageAddress(value,base) {
  if(typeof value!=='string' || !value.trim() || value.length>16384)return null;
  try{
    const url=new URL(value,base);
    return ['http:','https:'].includes(url.protocol) && !url.username && !url.password ? url : null;
  }catch{return null;}
}

export function xQuotePermalink(node,base){
  // Standard publish.twitter.com markup puts the date permalink directly
  // inside the blockquote. Links in the tweet body refer to other content.
  const ids=new Map(),author=/^\s*[—–-]\s*[^@]{0,120}\(@([a-z\d_]{1,15})\)\s*$/i;
  function signedLink(a,signature){
    if(!a || a.closest('[hidden],[inert],[aria-hidden="true"]'))return;
    const handle=author.exec(signature)?.[1];
    const url=pageAddress(a.getAttribute('href'),base),post=url && parseXPostLink(url.href);
    if(handle && post && url.pathname.split('/')[1].toLowerCase()===handle.toLowerCase())
      ids.set(post.postId+'|'+(post.ordinal || ''),url.href);
  }
  const last=node.lastElementChild,bodyElement=node.querySelector(':scope > p');
  if(last?.tagName==='A' && bodyElement && node.querySelectorAll(':scope > a[href]').length===1){
    let signature='',n=bodyElement.nextSibling;
    for(;n && n!==last && n.nodeType===3;n=n.nextSibling)signature+=n.textContent;
    if(n===last)signedLink(last,signature);
  }
  // WordPress may wrap the attribution line in its own final paragraph.
  if(last?.tagName==='P' && last!==bodyElement && !node.querySelector(':scope > a[href]')){
    const a=last.lastElementChild;
    if(a?.tagName==='A' && last.querySelectorAll('a').length===1){
      const copy=last.cloneNode(true);copy.lastElementChild.remove();
      signedLink(a,copy.textContent);
    }
  }
  return ids.size===1?[...ids.values()][0]:null;
}

export function otherVideoPage(value) {
  const url=pageAddress(value);
  if(!url)return null;
  const host=url.hostname;
  const specialized=/^(?:(?:www|mobile|platform)\.)?(?:x|twitter)\.com$|^(?:[\w-]+\.)*bilibili\.com$|^b23\.tv$|^(?:www\.)?(?:streamable\.com|bsky\.app)$|^(?:(?:www|old|new|m)\.)?reddit\.com$|^(?:v\.)?redd\.it$/i;
  if(/^(?:www\.)?tiktok\.com$/.test(host) && /^\/@[^/]+\/(?:video|photo)(?:\/|$)/.test(url.pathname))return null;
  if(host==='v.douyin.com' || (host==='www.iesdouyin.com' && /^\/share\//.test(url.pathname)))return null;
  return specialized.test(host) || ['t.co','pic.twitter.com','pic.x.com'].includes(host)?null:url;
}

const videoFilenameTypes=new Map([['mp4','video/mp4'],['m4v','video/mp4'],['webm','video/webm'],['mov','video/quicktime'],['m3u8','application/vnd.apple.mpegurl'],['mpd','application/dash+xml']]);
function filenameType(name) {
  return videoFilenameTypes.get(/\.([a-z0-9]+)$/i.exec(name)?.[1]?.toLowerCase());
}
function fileTitle(name){return filenameType(name)?name.slice(0,name.lastIndexOf('.')):name;}
function basename(name) {
  return typeof name==='string' ? name.split(/[/\\]/).pop().trim().replace(/[\u0000-\u001f\u007f]/g,'').slice(0,240) : '';
}
function attachmentName(header) {
  if(!header || header.length>4096)return '';
  const params=new Map();
  const parts=/;\s*([\w*-]+)\s*=\s*(?:"((?:[^"\\]|\\.)*)"|([^;]*))\s*(?=;|$)/gy;
  const first=header.indexOf(';');
  if(first<0)return '';
  parts.lastIndex=first;
  while(parts.lastIndex<header.length){
    const part=parts.exec(header);
    if(!part)return '';
    const key=part[1].toLowerCase();
    if(params.has(key))return '';
    params.set(key,part[2]!==undefined?part[2].replace(/\\(["\\])/g,'$1'):part[3].trim());
  }
  const extended=/^utf-8'[^']*'(.*)$/i.exec(params.get('filename*') || '');
  if(extended)try{return basename(decodeURIComponent(extended[1]));}catch{ /* Try the plain filename. */ }
  return basename(params.get('filename'));
}
export function responseVideo(page,headers) {
  const name=attachmentName(headers.get('content-disposition'));
  const mime=(headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const type=!mime || mime==='application/octet-stream' ? filenameType(name) : mime;
  if(!type)return null;
  const file=mediaLink(page.href,type);
  if(!file)return null;
  if(name && filenameType(name) && mediaLink(page.href,filenameType(name))?.kind!==file.kind)return null;
  return {...file,mime:type,title:fileTitle(name) || file.title};
}

export function vimeoDownload(value){
  if(typeof value!=='string' || !value.startsWith('https://player.vimeo.com/') || /[\s\\]/.test(value))return null;
  const u=pageAddress(value);
  if(!u || u.hash || u.origin!=='https://player.vimeo.com')return null;
  const m=/^\/progressive_redirect\/download\/(\d+)\/rendition\/(\d{2,4}p)\/[^/]+\.mp4$/i.exec(u.pathname);
  return m?{url:u.href,id:m[1],quality:m[2]}:null;
}

export function linkedVideo(raw,base,type=''){
  if(typeof raw!=='string' || !raw.trim() || raw.trimStart().startsWith('#'))return null;
  const url=pageAddress(raw,base);
  if(!url || url.hash || (new URL(base).protocol==='https:' && url.protocol!=='https:'))return null;
  // Vimeo playback links and official download links have distinct semantics.
  if(url.hostname==='player.vimeo.com' && url.pathname.startsWith('/progressive_redirect/'))return null;
  const file=mediaLink(url.href,type);
  return file && isFileKind(file.kind)?file:null;
}

// data-src is also used for images, thumbnails and widgets. Read it only on
// a video or its own source element, and require a recognizable video address.
export function deferredVideo(raw,base,page,type=''){
  if(typeof raw!=='string' || !raw.trim() || raw.trim().startsWith('#'))return null;
  const url=pageAddress(raw,base);
  if(!url || url.hash || (page.protocol==='https:' && url.protocol!=='https:') || !mediaLink(url.href))return null;
  if(url.hostname==='player.vimeo.com' && url.pathname.startsWith('/progressive_redirect/'))return null;
  return mediaLink(url.href,type);
}

// Detached template contents are inert. Relative URLs are resolved explicitly
// against the fetched document, never against the extension's popup.
export function declaredVideos(html,page,doc=document) {
  const template=doc.createElement('template');template.innerHTML=html;
  const root=template.content,baseElement=root.querySelector('base[href]');
  const base=baseElement ? pageAddress(baseElement.getAttribute('href'),page.href) : page;
  if(!base)return {items:[],auto:false};
  const entries=new Map(),originals=new Map();
  let ambiguous=!!page.hash;
  function add(raw,title,primary=false,mime='') {
    const url=pageAddress(raw,base.href);
    if(!url || (page.protocol==='https:' && url.protocol!=='https:'))return false;
    const file=mediaLink(url.href,mime);
    if(!file)return false;
    const key=file.kind+'|'+file.url;
    const found=entries.get(key);
    if(found){found.primary ||=primary;return true;}
    if(entries.size>=32)throw Error('网页列出了很多视频，请在想保存的视频画面上点「保存视频」。');
    const name=typeof title==='string' && title.trim() ? title.trim().slice(0,140) : file.title;
    entries.set(key,{...file,title:name,primary,mime:typeof mime==='string'?mime:''});return true;
  }
  for(const video of root.querySelectorAll('video')){
    if(video.closest('noscript,[hidden],[aria-hidden="true"]'))continue;
    const secondary=!!video.closest('aside,footer,nav,header,details:not([open]),[inert],[role="complementary"],[role="navigation"]');
    const styled=!!video.closest('[style],[class]');
    const name=video.getAttribute('aria-label') || video.getAttribute('title');
    const sources=video.hasAttribute('src')?[video]:[...video.querySelectorAll(':scope > source[src]')];
    const original=video.hasAttribute('data-mw-tmh') && wikipediaOriginal(page,video.getAttribute('resource'),
      sources.map(s=>pageAddress(s.getAttribute('src'),base.href)?.href));
    if(original)originals.set(original.page,{url:original.page,kind:'commons-original',title:original.name.replaceAll('_',' '),primary:false});
    let found=false;
    for(const source of sources){
      const supported=add(source.getAttribute('src'),name,video.hasAttribute('controls') && !secondary && !styled,source.getAttribute('type'));
      if(original && supported && source.hasAttribute('data-transcodekey')){
        const file=mediaLink(pageAddress(source.getAttribute('src'),base.href).href,source.getAttribute('type'));
        const height=source.getAttribute('data-height'),item=entries.get(file.kind+'|'+file.url);
        item.displayTitle=original.name.replaceAll('_',' ')+' · 播放版 '+(/^\d{1,5}$/.test(height)?height+'p ':'')+file.kind.toUpperCase();
      }
      found ||=supported;
      if(!supported)ambiguous=true;
    }
    if(!found)ambiguous=true;
  }
  for(const link of root.querySelectorAll('a[download][href]')){
    if(link.closest('noscript,[hidden],[aria-hidden="true"],[inert]'))continue;
    const name=basename(link.getAttribute('download'));
    const mime=link.getAttribute('type') || filenameType(name);
    const raw=link.getAttribute('href');
    const url=pageAddress(raw,base.href);
    if(!url)continue;
    const file=mediaLink(url.href,mime);
    if(!file)continue;
    if(name && filenameType(name) && mediaLink(url.href,filenameType(name))?.kind!==file.kind)continue;
    const primary=!link.closest('aside,footer,nav,header,details:not([open]),[role="complementary"],[role="navigation"],[style],[class]');
    add(raw,fileTitle(name) || link.getAttribute('aria-label') || link.getAttribute('title'),primary,mime);
  }
  if(html.includes('player.vimeo.com/progressive_redirect/download/')){
    const ignored='script,style,noscript,template,textarea,pre,code,head,[hidden],[inert],[aria-hidden="true"]';
    function offer(raw,node){
      const entry=vimeoDownload(raw);
      if(!entry || !node || node.closest(ignored))return;
      const row=node.closest('tr'),cell=row?.cells?.[0];
      const text=(cell && !cell.contains(node) ? cell.textContent : node.closest('a')?.textContent || '').trim();
      const name=text && text.length<=100 && !/https?:\/\//i.test(text)?text:'Vimeo '+entry.id;
      add(entry.url,name+' · '+entry.quality,false,'video/mp4');
    }
    for(const a of root.querySelectorAll('a[href]'))offer(a.getAttribute('href'),a);
    const walker=doc.createTreeWalker(root,4);
    while(walker.nextNode()){
      const n=walker.currentNode;
      if(!n.parentElement?.closest('a'))offer(n.data.trim(),n.parentElement);
    }
  }
  const ogTitle=root.querySelector('meta[property="og:title"]')?.getAttribute('content');
  let group={urls:[],mime:''};
  function addGroup(){
    for(const raw of group.urls)if(!add(raw,ogTitle,false,group.mime))ambiguous=true;
  }
  for(const meta of root.querySelectorAll('meta[property^="og:video"]')){
    if(meta.closest('noscript'))continue;
    const prop=meta.getAttribute('property'),value=meta.getAttribute('content');
    if(prop==='og:video' || prop==='og:video:url'){
      addGroup();group={urls:[value],mime:''};
    }else if(prop==='og:video:secure_url')group.urls.push(value);
    else if(prop==='og:video:type')group.mime=value;
  }
  addGroup();
  for(const f of microdataVideos(root))add(f.url,f.name,false,f.mime);
  for(const script of root.querySelectorAll('script[type="application/ld+json" i]')){
    if(script.closest('noscript'))continue;
    let json;
    try{json=JSON.parse(script.textContent);}catch{continue;}
    const pending=Array.isArray(json)?[...json]:[json];
    for(let i=0;i<pending.length;i++){
      if(i>=2048 || pending.length>2048){ambiguous=true;break;}
      const item=pending[i];
      if(!item || typeof item!=='object')continue;
      const files=schemaVideoSources(item);
      if(files && !files.length)ambiguous=true;
      for(const f of files || [])if(!add(f.url,f.name,false,f.mime))ambiguous=true;
      for(const key of ['@graph','mainEntity','video','associatedMedia']){
        const child=item[key];
        if(Array.isArray(child)){
          if(child.length+pending.length>2048){ambiguous=true;continue;}
          for(const node of child)pending.push(node);
        } else if(child && typeof child==='object')pending.push(child);
      }
    }
  }
  // A publisher's X embed declares one post. Ignore unrelated links, quoted
  // text, and widgets with conflicting post identities.
  function addPost(raw,label){
    const url=pageAddress(raw,base.href),post=url && parseXPostLink(url.href);
    if(!post)return;
    const key='x-post|'+post.postId+'|'+(post.ordinal || '');
    if(entries.has(key)){if(label)entries.get(key).title=label;return;}
    if(entries.size>=32)throw Error('网页列出的视频太多，请打开想保存的帖子后下载。');
    const canonical='https://x.com/i/status/'+post.postId+(post.ordinal?'/video/'+post.ordinal:'');
    entries.set(key,{kind:'x-post',url:canonical,title:label || 'X 帖子 '+post.postId,...post});
  }
  for(const node of root.querySelectorAll('iframe[src],blockquote.twitter-tweet,blockquote.twitter-video')){
    if(node.closest('noscript,[hidden],[aria-hidden="true"],[inert]'))continue;
    if(node.tagName==='IFRAME'){
      const url=pageAddress(node.getAttribute('src'),base.href);
      const embed=url && biliEmbed(url.href);
      if(embed && !entries.has('bili|'+embed.url)){
        if(entries.size>=32)throw Error('网页播放器较多，请复制想保存的播放器链接后下载。');
        const label=node.getAttribute('title')?.trim();
        entries.set('bili|'+embed.url,{kind:'bili-embed',url:embed.url,title:label && !label.includes('://')?label.slice(0,100):'哔哩哔哩 '+(embed.bvid || 'av'+embed.aid),part:embed.part,cid:embed.cid});
      }
      if(url && /^https:\/\/platform\.(twitter|x)\.com$/.test(url.origin))addPost(url.href);
    }else{
      const raw=xQuotePermalink(node,base.href);
      if(raw){
        const path=new URL(raw).pathname;
        const handle=/^\/([a-z\d_]{1,15})\/status\//i.exec(path)?.[1];
        const body=node.querySelector(':scope > p')?.cloneNode(true);
        for(const el of body?.querySelectorAll('a,script,style,[hidden],[aria-hidden="true"]') || [])el.remove();
        const excerpt=body?.textContent.replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g,' ').replace(/\s+/g,' ').trim().slice(0,85);
        const label=[handle && handle!=='i'?'@'+handle:'',excerpt].filter(Boolean).join(' · ');
        addPost(raw,label);
      }
    }
  }
  // Plain file links are optional choices. Process them after explicit video
  // declarations so a long directory can never displace a declared source.
  let truncated=false;
  for(const frame of root.querySelectorAll('iframe[src]:not([srcdoc])')){
    if(frame.closest('noscript,[hidden],[inert],[aria-hidden="true"]'))continue;
    const raw=frame.getAttribute('src');
    const frameUrl=pageAddress(raw,base.href),gif=frameUrl?.pathname.startsWith('/embed/') && giphyGif(frameUrl.href);
    const archive=archiveEmbed(raw,base.href),clip=gif?.page || archive?.page || streamableEmbed(raw,base.href);
    const kind=gif?'giphy':archive?'archive-embed':'streamable',key=kind+'|'+clip;
    if(!clip || entries.has(key))continue;
    if(entries.size>=200){truncated=true;break;}
    const safeLabel=s=>typeof s==='string' && !/https?:\/\//i.test(s) && s.trim()?s.trim().replace(/\s+/g,' ').slice(0,140):'';
    let title=safeLabel(frame.getAttribute('aria-label')) || safeLabel(frame.title);
    // A caption immediately following a wrapper around just this player can
    // name its clip. Never borrow a caption from a neighboring video.
    for(let n=frame,depth=0;!title && n && depth<5;depth++,n=n.parentElement){
      const next=n.nextElementSibling;
      const p=next?.matches('p,figcaption')?next:next?.children.length===1 && next.firstElementChild.matches('p,figcaption')?next.firstElementChild:null;
      if(p && !p.closest('[hidden],[inert],[aria-hidden="true"]'))title=safeLabel(p.textContent);
      if(n.parentElement?.childElementCount!==1)break;
    }
    entries.set(key,{kind,primary:false,url:clip,title:title || gif?.title || (archive?archive.name || archive.id:'Streamable '+new URL(clip).pathname.slice(1))});
  }
  for(const a of root.querySelectorAll('a[href]:not([download])')){
    if(a.closest('noscript,template,[hidden],[inert],[aria-hidden="true"]'))continue;
    const type=a.getAttribute('type') || '';
    const file=linkedVideo(a.getAttribute('href'),base.href,type);
    if(!file || (page.protocol==='https:' && !file.url.startsWith('https:')))continue;
    const key=file.kind+'|'+file.url,existing=entries.get(key);
    if(!existing && entries.size>=200){truncated=true;break;}
    const item=existing || {...file,primary:false,mime:type};
    const caption=(a.getAttribute('aria-label') || a.textContent || a.getAttribute('title') || '').replace(/\s+/g,' ').trim();
    if(!item.displayTitle && caption && caption.length<=140 && !/[\u202a-\u202e\u2066-\u2069]|:\/\/|[?&]\S+=/i.test(caption) &&
       !/^(?:download(?: video)?|下载(?:视频)?|mp4|webm)$/i.test(caption))item.displayTitle=caption;
    if(!existing)entries.set(key,item);
  }
  for(const source of root.querySelectorAll('video[data-src],video > source[data-src]')){
    if(source.closest('noscript,template,[hidden],[inert],[aria-hidden="true"]'))continue;
    const video=source.tagName==='VIDEO'?source:source.parentElement;
    const mime=source.getAttribute('type') || '';
    const file=deferredVideo(source.getAttribute('data-src'),base.href,page,mime);
    if(!file)continue;
    const key=file.kind+'|'+file.url;
    if(entries.has(key))continue;
    if(entries.size>=200){truncated=true;break;}
    const figure=video.closest('figure');
    const caption=figure && figure.querySelectorAll('video').length===1 && figure.querySelector(':scope > figcaption:not([hidden]):not([aria-hidden="true"])')?.textContent;
    const name=video.getAttribute('aria-label') || video.getAttribute('title') || caption;
    entries.set(key,{...file,title:typeof name==='string' && name.trim()?name.trim().replace(/\s+/g,' ').slice(0,140):file.title,primary:false,mime});
  }
  const all=[...originals.values(),...entries.values()],items=all.slice(0,200);
  if(all.length>items.length)truncated=true;
  const first=items[0];
  const dynamic=[...root.querySelectorAll('script')].some(tag=>!['application/ld+json','application/json'].includes((tag.getAttribute('type') || '').toLowerCase()));
  const auto=items.length===1 && !dynamic && !root.querySelector('style,link[rel~="stylesheet" i]') && !ambiguous && first.primary && !root.querySelector('iframe,embed,object') &&
    new URL(first.url).origin===page.origin && isFileKind(first.kind);
  return {items,auto,...(truncated && {truncated:true})};
}

export async function readPageVideos(page,cancel,keepResponse,playerOnly=false) {
  const controller=new AbortController();
  let handed=false,timer;
  const parent=AbortSignal.any([cancel,controller.signal]);
  parent.throwIfAborted();
  try{
    // Metadata-only probe lets a one-use file endpoint receive just one GET,
    // from the background download engine. HTML URLs retain normal GET behavior.
    {
      try{
        const probe=await fetch(page.href,{method:'HEAD',signal:AbortSignal.any([parent,AbortSignal.timeout(4500)]),
          credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});
        parent.throwIfAborted();
        const file=probe.status===200 && responseVideo(page,probe.headers);
        if(file)return {items:[file],auto:true,direct:true};
      } catch {parent.throwIfAborted();}
    }
    const signal=parent;
    timer=setTimeout(()=>controller.abort(),15000);
    let response;
    try{response=await fetch(page.href,{signal,credentials:'omit',redirect:'error',referrerPolicy:'no-referrer'});}
    catch(error){if(signal.aborted)throw error;throw Error('未能读取网页，请粘贴浏览器地址栏中的最终链接。');}
    signal.throwIfAborted();
    const file=response.status===200 && responseVideo(page,response.headers);
    if(file){
      if(keepResponse && isFileKind(file.kind) && response.body){
        const token=keepResponse(file,response,controller);
        handed=true;
        return {items:[file],auto:true,direct:true,token};
      }
      return {items:[file],auto:true,direct:true};
    }
    if(playerOnly)throw Error('这个播放器没有返回可直接保存的视频文件。请播放后点画面上的「保存视频」。');
    if(response.status!==200 || !response.body || !/^text\/html(?:\s*;|$)/i.test(response.headers.get('content-type') || ''))
      throw Error('网站没有返回可读取的网页。可以打开视频后点画面上的「保存视频」。');
    const limit=3*1024*1024,parts=[];
    let size=0;
    if(Number(response.headers.get('content-length'))>limit)throw Error('网页太大，请打开视频后从画面保存。');
    const reader=response.body.getReader();
    for(;;){
      const {done,value}=await reader.read();if(done)break;
      size+=value.length;
      if(size>limit)throw Error('网页太大，请打开视频后从画面保存。');
      parts.push(value);
    }
    const bytes=new Uint8Array(size);let offset=0;
    for(const part of parts){bytes.set(part,offset);offset+=part.length;}
    const charset=/charset\s*=\s*["']?([\w-]+)/i.exec(response.headers.get('content-type'))?.[1];
    let decoder;try{decoder=new TextDecoder(charset || 'utf-8');}catch{decoder=new TextDecoder();}
    const html=decoder.decode(bytes);
    if(cctvPage(page.href)){
      const t=document.createElement('template');t.innerHTML=html;
      const proof=cctvArticle(page.href,t.content.querySelector('title')?.textContent,
        [...t.content.querySelectorAll('script:not([src])')].map(s=>s.textContent));
      if(proof)return {items:[{kind:'cctv-program',url:proof.page,title:proof.title}],auto:true,cctv:proof};
    }
    if(tedShare(page.href)===page.href){
      const t=document.createElement('template');t.innerHTML=html;
      if(t.content.querySelectorAll('script#__NEXT_DATA__').length===1 && t.content.querySelectorAll('link[rel="canonical"]').length===1){
        const ted=readTedPage(t.content,page.href),file=tedFile(page.href,ted);
        if(file)return {items:[file],ted,auto:true};
      }
      // Preserve the ordinary webpage choices when the talk has no confirmed MP4.
    }
    if(peerPage(page.href)){
      const t=document.createElement('template');t.innerHTML=html;
      const unique=(selector,attr)=>{const s=new Set([...t.content.querySelectorAll(selector)].map(e=>e.getAttribute(attr)));return s.size===1?[...s][0]:null;};
      const proof=peerProof(page.href,unique('link[rel~="canonical"]','href'),unique('meta[property="og:video:url"],meta[property="og:video:secure_url"]','content'));
      if(proof)return {items:[await readPeer(proof,parent)],auto:true,peerTube:proof};
    }
    if(mastodonPost(page.href)){
      const t=document.createElement('template');t.innerHTML=html;
      const one=(selector,key)=>{
        const values=new Set([...t.content.querySelectorAll(selector)].map(el=>el.getAttribute(key)));
        return values.size===1?[...values][0]:null;
      };
      const proof=mastodonEvidence(page.href,one('meta[property="og:url"]','content'),
        one('link[rel~="alternate"][type="application/activity+json"]','href'),one('meta[property="og:video"]','content'));
      if(proof)return await readMastodon(proof,parent);
    }
    return declaredVideos(html,page);
  } finally{clearTimeout(timer);if(!handed)controller.abort();}
}
