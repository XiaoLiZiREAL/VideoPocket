import {streamablePage} from './streamable.mjs';
import {tedShare} from './ted.mjs';

export function xPublisherPages(urls){
  const pages=new Map();
  for(const raw of urls){
    if(typeof raw!=='string' || raw.length>4096)continue;
    let u;try{u=new URL(raw);}catch{continue;}
    if(u.username || u.password || u.hash)continue;
    let page,label;
    if(['http://svs.gsfc.nasa.gov','https://svs.gsfc.nasa.gov'].includes(u.origin) && !u.search && /^\/\d{1,8}\/?$/.test(u.pathname)){
      const id=u.pathname.split('/')[1];page='https://svs.gsfc.nasa.gov/'+id+'/';label='NASA 动画 '+id;
    }else if((page=streamablePage(u.href)))label='Streamable 视频 '+new URL(page).pathname.slice(1);
    else if((page=tedShare(u.href)))label='TED 演讲 '+new URL(page).pathname.split('/').pop();
    if(page)pages.set(page,{page,label});
  }
  return [...pages.values()];
}
