const uuid='[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}';
const groups={
  capture:['video-pocket-recordings',new RegExp('^capture-'+uuid+'\\.webm$')],
  live:['video-pocket-live',new RegExp('^live-'+uuid+'\\.(?:mp4|ts)$')]
};
const getRoot=()=>navigator.storage.getDirectory();
async function existing(root,name){
  try{return await root.getDirectoryHandle(name);}
  catch(error){if(error.name==='NotFoundError')return null;throw error;}
}
// The worker only inspects names. The sole writer (the offscreen document)
// owns deletion, including when startup overlaps a new download.
export async function hasTemporaryFiles(rootProvider=getRoot){
  const root=await rootProvider();
  for(const [dirName,pattern] of Object.values(groups)){
    const dir=await existing(root,dirName);if(!dir)continue;
    for await(const [name,handle] of dir.entries())if(handle.kind==='file' && pattern.test(name))return true;
  }
  return false;
}
export function temporaryDirectories(rootProvider=getRoot){
  const prepared=new Map();
  function prepare(kind){
    if(!prepared.has(kind)){
      const [dirName,pattern]=groups[kind];
      const task=(async()=>{
        const root=await rootProvider(),dir=await existing(root,dirName);
        if(dir)for await(const [name,handle] of dir.entries()){
          if(handle.kind==='file' && pattern.test(name))await dir.removeEntry(name).catch(()=>{});
        }
        return dir;
      })().catch(error=>{prepared.delete(kind);throw error;});
      prepared.set(kind,task);
    }
    return prepared.get(kind);
  }
  return {
    sweep:()=>Promise.all(Object.keys(groups).map(prepare)),
    async open(kind){
      const dir=await prepare(kind);
      return dir || (await rootProvider()).getDirectoryHandle(groups[kind][0],{create:true});
    }
  };
}
export const offscreenTemporary=temporaryDirectories();
