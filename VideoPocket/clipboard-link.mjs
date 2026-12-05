// Only called from a paste event. Never read the system clipboard on startup.
export function richShareAddress(data,recognizes,htmlLinks){
  const plain=data?.getData('text/plain') || '';
  // A visible address takes precedence over any hidden hyperlink target.
  if(!data || plain.length>32768 || /(?:[a-z][\w+.-]*:\/\/|\b[\w-]+(?:\.[\w-]+)+\/)/i.test(plain))return null;
  const uri=data.getData('text/uri-list') || '',html=data.getData('text/html') || '';
  if(uri.length>32768 || html.length>131072 || (!uri && !html))return null;
  const entries=uri.split(/\r?\n/).map(v=>v.trim()).filter(v=>v && !v.startsWith('#'));
  if(html)entries.push(...htmlLinks(html));
  if(!entries.length || entries.length>32)return null;
  const candidates=new Set();
  for(const raw of entries){
    if(!/^https:\/\//i.test(raw) || raw.length>16384 || /[\s\\\u0000-\u001f]/.test(raw))return null;
    let url;try{url=new URL(raw);}catch{return null;}
    if(url.username || url.password || !recognizes(url.href))return null;
    candidates.add(url.href);
  }
  return candidates.size===1?[...candidates][0]:null;
}

export function inertClipboardLinks(markup){
  const template=document.createElement('template');
  template.innerHTML=markup;
  // The template is never attached. Do not resolve relative URLs against an
  // embedded base or load thumbnails, players or scripts from copied markup.
  return Array.from(template.content.querySelectorAll('a[href]'),a=>a.getAttribute('href'));
}
