export function shareAddress(value) {
  if(typeof value!=='string' || value.length>32768)return '';
  const text=value.trim();
  if(!text)return '';
  // A standalone URL can contain literal Unicode punctuation in a filename or signature.
  if(/^https?:\/\//i.test(text) && !/\s/.test(text) && !/[，。！？；]https?:\/\//i.test(text))return text;
  const links=[];
  for(const m of text.matchAll(/https?:\/\/[^\s<>"“”‘’【】《》，。！？；]+/gi)) {
    let link=m[0];
    const opener=text[m.index-1], end=opener==='('?')':opener==='['?']':opener==='（'?'）':null;
    if(end && link.endsWith(end))link=link.slice(0,-1);
    links.push(link);
  }
  const unique=[...new Set(links)];
  if(unique.length>1)throw Error('这段文字里有多个链接，请只粘贴想下载的那一个。');
  return unique[0] || text;
}
