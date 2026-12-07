export function newer(active, disk) {
  if (!active || !disk || active.name !== disk.name || disk.manifest_version !== 3 ||
      disk.background?.service_worker !== active.background?.service_worker ||
      disk.action?.default_popup !== active.action?.default_popup) return false;
  const parse = value => typeof value === 'string' && /^\d{1,5}\.\d{1,5}\.\d{1,5}$/.test(value) && value.split('.').map(Number);
  const a = parse(active.version), b = parse(disk.version);
  if (!a || !b) return false;
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return b[i] > a[i];
  return false;
}

export async function updateReady(api, read) {
  const active = api.runtime.getManifest();
  const response = await read(api.runtime.getURL('manifest.json')+'?update='+Date.now(), {cache:'no-store'});
  if (!response.ok) return null;
  const disk = await response.json();
  return newer(active, disk) ? disk.version : null;
}

export async function applyUpdate(api, read) {
  if (!await updateReady(api, read)) return '没有检测到待启用的新版。';
  const downloads = await api.downloads.search({state:'in_progress'});
  const keys = downloads.map(d=>'download:'+d.id);
  const tasks = keys.length ? await api.storage.session.get(keys) : {};
  const contexts = await api.runtime.getContexts({contextTypes:['OFFSCREEN_DOCUMENT']});
  const busy = '视频口袋还有任务，等下载或录制结束后再点。';
  if (downloads.some(d=>d.byExtensionId === api.runtime.id || ('download:'+d.id) in tasks)) return busy;
  if (contexts.length) {
    const status = await api.runtime.sendMessage({to:'engine',action:'status'});
    if (!status?.ok || !('recording' in status) || !('assembly' in status)) throw new Error();
    if (status.recording || status.assembly || status.transferring) return busy;
    if (typeof status.transferring !== 'boolean') throw new Error();
  }
  api.runtime.reload();
  return '正在启用新版。回到 X，移到视频上即可。其他网页或没有按钮时，请刷新网页。';
}

if (typeof document !== 'undefined') {
  const box = document.getElementById('local-update'), button = box.querySelector('button'), label = box.querySelector('span');
  updateReady(chrome, fetch).then(version=>{
    if (!version) return;
    label.textContent = '已准备好 '+version+'。请在下载结束后启用。已打开的 X 页面通常不用刷新。';
    box.hidden = false;
    button.addEventListener('click', async ()=>{
      button.disabled = true;
      try { label.textContent = await applyUpdate(chrome, fetch); }
      catch { label.textContent = '无法确认任务状态。下载结束后，请在扩展管理页点「重新加载」。'; }
      finally { button.disabled = false; }
    });
  }).catch(()=>{});
}
