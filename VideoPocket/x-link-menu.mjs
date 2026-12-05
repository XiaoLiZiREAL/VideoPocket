import {parseXPostLink} from './x-widget-source.mjs';
import {xShortLink} from './x-short.mjs';

export const menuId='video-pocket-x-post';
const key=id=>'xLinkMenu:'+id;
export function menuAddress(raw){
  const post=parseXPostLink(raw);
  return post?'https://x.com/i/status/'+post.postId+(post.ordinal?'/video/'+post.ordinal:''):(/^https:\/\//i.test(raw)?xShortLink(raw):null);
}
export async function openMenuLink(info,tab,api=chrome){
  if(info.menuItemId!==menuId || !Number.isInteger(tab?.id) || !Number.isInteger(tab.windowId) || !tab.active)return;
  const address=menuAddress(info.linkUrl);
  if(!address || !/^https?:\/\//i.test(tab.url||''))return;
  const k=key(tab.id),token=crypto.randomUUID();
  await api.storage.session.set({[k]:{address,page:tab.url,windowId:tab.windowId,expires:Date.now()+15000,token}});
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
  if(entry.page!==tab.url || entry.windowId!==tab.windowId || !tab.active || entry.expires<Date.now())return null;
  return menuAddress(entry.address);
}
export function installLinkMenu(api=chrome){
  if(!api.contextMenus)return;
  api.runtime.onInstalled.addListener(()=>{
    api.contextMenus.create({id:menuId,title:'下载这条 X 帖子的视频',contexts:['link'],
      documentUrlPatterns:['https://*/*','http://*/*'],
      targetUrlPatterns:['x.com','www.x.com','mobile.x.com','twitter.com','www.twitter.com','mobile.twitter.com']
        .map(h=>'https://'+h+'/*/status/*').concat(['https://t.co/*','https://pic.x.com/*','https://pic.twitter.com/*'])});
  });
  api.contextMenus.onClicked.addListener((info,tab)=>{void openMenuLink(info,tab,api).catch(()=>{});});
  api.tabs.onRemoved.addListener(id=>{void api.storage.session.remove(key(id)).catch(()=>{});});
}
