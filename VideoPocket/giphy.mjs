// Match a single public GIF, preserving the case of its media identifier.
export function giphyGif(raw){
  if(typeof raw!=='string' || raw.length>8192 || /[\s\\\u0000-\u001f]/.test(raw))return null;
  const m=/^https:\/\/(?:www\.)?giphy\.com\/(?:gifs\/(?:[a-zA-Z0-9_]+(?:-[a-zA-Z0-9_]+)*-)?([a-zA-Z0-9]{8,32})|embed\/([a-zA-Z0-9]{8,32}))\/?(?:\?[^#]*)?$/i.exec(raw);
  const cdn=/^https:\/\/media[0-4]?\.giphy\.com\/media\/(?:v1\.[a-zA-Z0-9_=-]{1,1024}\/)?([a-zA-Z0-9]{8,32})\/giphy\.gif(?:\?[^#]*)?$/i.exec(raw);
  const id=m?.[1] || m?.[2] || cdn?.[1];
  if(!id || !/[A-Z0-9]/.test(id))return null;
  return {id,page:'https://giphy.com/embed/'+id,url:'https://media.giphy.com/media/'+id+'/giphy.mp4',title:'GIPHY-'+id};
}
