// These share services publish X status paths with the original attachment
// number. Only that path is needed to ask the official X player for the clip.
export const xChatHosts=['fxtwitter.com','fixupx.com','d.fxtwitter.com','d.fixupx.com','vxtwitter.com','fixvx.com'];
// Older Twitter permalinks can be plain HTTP or use the plural "statuses".
// Only read the post and attachment identifiers. Never request the HTTP URL.
export function officialTextPost(raw){
  if(typeof raw!=='string' || raw.length>16384 || /[\s\\\u0000-\u001f]/.test(raw))return null;
  const match=/^(?:https?:\/\/)?(?:(?:www|mobile)\.)?(?:twitter|x)\.com\/(?:(?:[\w]{1,15}|i\/web)\/(?:status|statuses)|statuses)\/(\d{1,22})(?:\/(video|photo)\/([1-4]))?\/?(?:[?#][^\s]*)?$/i.exec(raw);
  return match?'https://x.com/i/status/'+match[1]+(match[2]?'/'+match[2].toLowerCase()+'/'+match[3]:''):null;
}
export function isXChatHost(value){
  if(typeof value!=='string' || value.length>16384)return false;
  try{return xChatHosts.includes(new URL(/^[a-z][\w+.-]*:/i.test(value)?value:'https://'+value).hostname);}
  catch{return false;}
}
export function xChatPostUrl(raw){
  if(typeof raw!=='string' || raw.length>16384)return null;
  const s=raw.trim();
  if(/[\s\\\u0000-\u001f]/.test(s))return null;
  const m=/^(?:https:\/\/)?([a-z\d.-]+)\/(?:[\w]{1,15}|i\/web)\/status\/(\d{1,22})(?:\/(video|photo)\/([1-4]))?\/?(?:[?#][^\s]*)?$/i.exec(s);
  return m && xChatHosts.includes(m[1].toLowerCase())?'https://x.com/i/status/'+m[2]+(m[3]?'/'+m[3].toLowerCase()+'/'+m[4]:''):null;
}
export function bareXChatLinks(text){
  if(typeof text!=='string' || text.length>32768)return [];
  const links=[];
  for(const m of text.matchAll(/(?:^|[\s（(【「“，。："'\[])([a-z\d.-]+\/[a-z\d_][^\s<>"'“”‘’「」【】《》，。！？；)）!\]]*)/gi)){
    const candidate=m[1].replace(/[.,;]+$/,''),url=xChatPostUrl(candidate) || officialTextPost(candidate);if(url)links.push(url);
  }
  return links;
}
