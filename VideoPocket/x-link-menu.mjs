import {canonicalXShareLink} from './x-widget-source.mjs';
import {xChatPostUrl,xChatHosts,officialTextPost} from './x-chat-link.mjs';
import {xShortLink} from './x-short.mjs';
import {mediaLink} from './media-link.mjs';
import {pageAddress} from './page-link.mjs';

export const menuId='video-pocket-x-post';
export const fileMenuId='video-pocket-media-link';
export const playerMenuId='video-pocket-player-source';
function playerAddress(raw){
  const url=pageAddress(raw);
  if(!url)return null;
  url.hash='';
  return url.href;
}
const filePatterns=['mp4','m4v','webm','mov','m3u8','mpd'].flatMap(ext=>{
  let variants=[''];
  for(const c of ext)variants=variants.flatMap(v=>[...new Set([c,c.toUpperCase()])].map(s=>v+s));
  return variants.flatMap(s=>['*://*/*.'+s,'*://*/*.'+s+'?*']);
});
const key=id=>'xLinkMenu:'+id;
export function menuAddress(raw){
  return xChatPostUrl(raw) || officialTextPost(raw) || canonicalXShareLink(raw) || (/^https:\/\//i.test(raw)?xShortLink(raw):null);
}
export async function openMenuLink(info,tab,api=chrome){
  const file=info.menuItemId===fileMenuId;
  const player=info.menuItemId===playerMenuId;
  if((!file && !player && info.menuItemId!==menuId) || !Number.isInteger(tab?.id) || !Number.isInteger(tab.windowId) || !tab.active ||
      (tab.pendingUrl && tab.pendingUrl!==tab.url))return;
  const address=player?(info.mediaType==='video' && playerAddress(info.srcUrl)):file?mediaLink(info.linkUrl)?.url:menuAddress(info.linkUrl);
  if(!address || !/^https?:\/\//i.test(tab.url||''))return;
  const k=key(tab.id),token=crypto.randomUUID();
  await api.storage.session.set({[k]:{address,file,player,page:tab.url,windowId:tab.windowId,expires:Date.now()+15000,token}});
  try{await api.action.openPopup({windowId:tab.windowId});}
  catch(error){
    if((await api.storage.session.get(k))[k]?.token===token)await api.storage.session.remove(k);
    throw error;
  }
}
export async function consumeMenuLink(tab,api=chrome){
  const k=key(tab.id),entry=(await api.storage.session.get(k))[k];
  if(!entry)return null;
  await api.storage.session.remove(k);
  if(entry.page!==tab.url || entry.windowId!==tab.windowId || !tab.active || entry.expires<Date.now() ||
      (tab.pendingUrl && tab.pendingUrl!==tab.url))return null;
  if(entry.player===true){const address=playerAddress(entry.address);return address?{player:true,address}:null;}
  return entry.file===true ? mediaLink(entry.address)?.url || null : menuAddress(entry.address);
}
export function installLinkMenu(api=chrome){
  if(!api.contextMenus)return;
  api.runtime.onInstalled.addListener(()=>{
    api.contextMenus.create({id:menuId,title:'下载这条 X 帖子的视频',contexts:['link'],
      documentUrlPatterns:['https://*/*','http://*/*'],
      targetUrlPatterns:['x.com','www.x.com','mobile.x.com','twitter.com','www.twitter.com','mobile.twitter.com',...xChatHosts]
        .map(h=>'https://'+h+'/*/status/*').concat(['x.com','twitter.com','www.x.com','www.twitter.com','mobile.x.com','mobile.twitter.com'].flatMap(h=>
          ['http://'+h+'/*/status/*','*://'+h+'/*/statuses/*','*://'+h+'/statuses/*']),['https://t.co/*','https://pic.x.com/*','https://pic.twitter.com/*'])});
    api.contextMenus.create({id:fileMenuId,title:'用视频口袋下载完整视频',contexts:['link'],
      documentUrlPatterns:['https://*/*','http://*/*'],targetUrlPatterns:filePatterns});
    api.contextMenus.create({id:playerMenuId,title:'下载这个播放器的视频',contexts:['video'],
      documentUrlPatterns:['https://*/*','http://*/*'],targetUrlPatterns:['https://*/*','http://*/*']});
  });
  api.contextMenus.onClicked.addListener((info,tab)=>{void openMenuLink(info,tab,api).catch(()=>{});});
  api.tabs.onRemoved.addListener(id=>{void api.storage.session.remove(key(id)).catch(()=>{});});
}
