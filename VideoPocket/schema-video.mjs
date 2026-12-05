// A contentUrl denotes media bytes. embedUrl, thumbnailUrl and the object's
// own @id may instead lead to players, images or descriptions.
const videoType=t=>['VideoObject','https://schema.org/VideoObject','http://schema.org/VideoObject'].includes(t);
function types(o){return [].concat(o?.['@type'] || []);}
function urls(value){
  const list=Array.isArray(value)?value:[value];
  if(list.length>32)return [];
  return list.map(x=>typeof x==='string'?x:x && Object.keys(x).length===1?x['@id']:null)
    .filter(x=>typeof x==='string' && x.trim() && x.length<=16384 && !x.trimStart().startsWith('#'));
}
export function schemaVideoSources(item){
  if(!types(item).some(videoType))return null;
  const result=[];
  function add(obj){
    if(obj.encodingFormat!=null && typeof obj.encodingFormat!=='string')return;
    const size=n=>typeof n==='number' || typeof n==='string' ? /^[1-9]\d{0,4}$/.test(String(n)) && Number(n)<=32768 : false;
    const name=typeof obj.name==='string'?obj.name:item.name;
    const label=size(obj.width) && size(obj.height)?(typeof name==='string' && name.trim()?name.trim()+' · ':'')+obj.width+'×'+obj.height:name;
    for(const url of urls(obj.contentUrl))result.push({url,name:label,mime:obj.encodingFormat});
  }
  add(item);
  const children=[].concat(item.encoding || []);
  if(children.length<=32){
    for(const child of children){
      if(!child || !types(child).some(t=>videoType(t) || ['MediaObject','https://schema.org/MediaObject','http://schema.org/MediaObject'].includes(t)))continue;
      if(!types(child).some(videoType) && !(typeof child.encodingFormat==='string' && /^(?:video\/|application\/(?:dash\+xml|vnd\.apple\.mpegurl|x-mpegurl)$)/i.test(child.encodingFormat)))continue;
      add(child);
    }
  }
  return result;
}

export function microdataVideos(root){
  const objects=new Map(),ignored='noscript,template,[hidden],[inert],[aria-hidden="true"]';
  for(const node of root.querySelectorAll('[itemscope][itemtype]')){
    if(node.closest(ignored) || node.hasAttribute('itemref') || !node.getAttribute('itemtype').split(/\s+/).some(t=>/^https?:\/\/schema\.org\/VideoObject$/.test(t)))continue;
    objects.set(node,{'@type':'VideoObject',contentUrl:[],mimes:new Set()});
  }
  if(!objects.size)return [];
  for(const node of root.querySelectorAll('[itemprop]:not([itemscope])')){
    const owner=objects.get(node.closest('[itemscope]'));if(!owner || node.closest(ignored))continue;
    const props=node.getAttribute('itemprop').split(/\s+/);
    if(!props.some(p=>['name','encodingFormat','contentUrl','width','height'].includes(p)))continue;
    const attr={META:'content',LINK:'href',A:'href',VIDEO:'src',SOURCE:'src',DATA:'value'}[node.tagName];
    if(!attr && node.children.length)continue;
    const value=(attr?node.getAttribute(attr):node.textContent)?.trim();
    if(!value || value.length>16384)continue;
    if(props.includes('contentUrl') && owner.contentUrl.length<=32)owner.contentUrl.push(value);
    if(props.includes('encodingFormat'))owner.mimes.add(value);
    if(props.includes('name') && !owner.name)owner.name=value;
    for(const k of ['width','height'])if(props.includes(k))owner[k]=owner[k]===undefined || owner[k]===value?value:'';
  }
  return [...objects.values()].flatMap(o=>o.mimes.size>1?[]:schemaVideoSources({...o,encodingFormat:[...o.mimes][0]}));
}
