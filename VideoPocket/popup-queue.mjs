// STATUS already scopes the waiting list to this tab and browsing mode.
export function drawQueue(box, jobs, busy, cancel) {
  const list = box.querySelector('ol');
  const rows = new Map([...list.children].map(row => [row.dataset.jobId, row]));
  const focusedJob = list.contains(box.ownerDocument.activeElement);
  const ids = new Set(jobs.map(job => job.id));
  for (const [id, row] of rows) if (!ids.has(id)) row.remove();
  box.hidden = !jobs.length;
  box.querySelector('summary').textContent = '等待下载（' + jobs.length + '）';
  for (const [index, job] of jobs.entries()) {
    let row = rows.get(job.id);
    if (!row) {
      row = box.ownerDocument.createElement('li');
      row.dataset.jobId = job.id;
      row.append(box.ownerDocument.createElement('span'), box.ownerDocument.createElement('button'));
      row.lastChild.type = 'button';
      row.lastChild.textContent = '取消';
    }
    const title = job.title || '视频';
    row.firstChild.textContent = (index + 1) + '. ' + title;
    row.lastChild.setAttribute('aria-label','取消第 ' + (index + 1) + ' 条下载，' + title);
    row.lastChild.disabled = busy;
    row.lastChild.onclick = () => cancel(job.id);
    if (list.children[index] !== row) list.insertBefore(row,list.children[index] || null);
  }
  if (!jobs.length) box.open = false;
  if (focusedJob && !list.contains(box.ownerDocument.activeElement)) {
    (jobs.length ? box.querySelector('summary') : box.ownerDocument.getElementById('refresh')).focus();
  }
}
