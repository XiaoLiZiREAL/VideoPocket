// Run with Playwright installed and EDGE_PATH set to an Edge executable.
// All pages and downloads belong to a fresh test profile.
const {chromium} = require('playwright');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const http = require('node:http');
const os = require('node:os');

async function main() {
  const extension = path.resolve(__dirname, '../VideoPocket');
  const tmp = await fs.mkdtemp(path.join(os.tmpdir(), 'vp-smoke-'));
  let clip, context;
  const server = http.createServer((req, res) => {
    if (req.url === '/clip.webm' && clip) {
      res.writeHead(200, {'Content-Type':'video/webm','Content-Length':clip.length});
      res.end(clip);
    } else {
      res.setHeader('Content-Type','text/html');
      res.end('<title>VideoPocket test</title>' + (clip ? '<video width="320" height="200" controls autoplay muted src="/clip.webm"></video>' : ''));
    }
  });
  try {
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
    const origin = 'http://127.0.0.1:' + server.address().port;
    context = await chromium.launchPersistentContext(path.join(tmp,'profile'), {
      executablePath:process.env.EDGE_PATH, channel:'chromium', headless:true,
      downloadsPath:path.join(tmp,'downloads'), args:[
        '--disable-extensions-except=' + extension, '--load-extension=' + extension
      ]
    });
    const worker = context.serviceWorkers()[0] || await context.waitForEvent('serviceworker', {timeout:15000});
    const popupUrl = new URL('popup.html', worker.url()).href;
    const page = context.pages()[0];
    await page.goto(origin);
    clip = Buffer.from(await page.evaluate(async () => {
      const c = document.createElement('canvas'); c.width = 160; c.height = 90;
      const ctx = c.getContext('2d'), stream = c.captureStream(10);
      const record = new MediaRecorder(stream, {mimeType:'video/webm;codecs=vp8'});
      const chunks = []; record.ondataavailable = e => chunks.push(e.data);
      const stopped = new Promise(resolve => record.onstop = resolve);
      record.start(); for (let i = 0; i < 8; i++) {
        ctx.fillStyle = i % 2 ? 'navy' : 'orange'; ctx.fillRect(0,0,160,90);
        await new Promise(resolve => setTimeout(resolve,100));
      }
      record.stop(); await stopped; stream.getTracks().forEach(t => t.stop());
      return [...new Uint8Array(await new Blob(chunks).arrayBuffer())];
    }));
    await page.reload();
    await page.waitForFunction(() => document.querySelector('video').readyState >= 2);
    const sourceTab = await worker.evaluate(async origin => (await chrome.tabs.query({})).find(t=>t.url.startsWith(origin)),origin);
    const popup = await context.newPage(), errors=[];
    popup.on('pageerror',e=>errors.push(e.message));
    // A tab displaying popup.html is itself active. Supply the source-tab selection
    // that the toolbar popup normally receives, keeping worker and download APIs real.
    await popup.addInitScript(tab => { chrome.tabs.query = async () => [tab]; },sourceTab);
    await popup.goto(popupUrl);
    await popup.waitForFunction(() => document.body.dataset.mode === 'ready');
    await popup.locator('#primary').click();
    let saved;
    for(let i=0;i<60&&!saved;i++) {
      saved = await worker.evaluate(async url => (await chrome.downloads.search({url})).find(d=>d.state==='complete'),origin+'/clip.webm');
      if (!saved) await new Promise(resolve => setTimeout(resolve,200));
    }
    assert.ok(saved, 'the extension must complete the local video download');
    assert.equal(saved.fileSize, clip.length);
    assert.deepEqual(await fs.readFile(saved.filename), clip);
    await popup.evaluate(async () => {
      const {drawQueue} = await import('./popup-queue.mjs'), box=document.getElementById('queue');
      let canceled;
      const jobs = [{id:'1',title:'A'},{id:'2',title:'B'},{id:'3',title:'C'}];
      const render = jobs => drawQueue(box,jobs,false,id=>{canceled=id;});
      render(jobs); box.open=true;
      const second=box.querySelectorAll('button')[1]; second.focus(); render(jobs);
      if (document.activeElement !== second) throw Error('Queue lost focus on poll');
      second.click(); if (canceled !== '2') throw Error('Wrong queue item');
      render([jobs[0],jobs[2]]);
      if(box.querySelectorAll('li').length!==2 || document.activeElement!==box.querySelector('summary')) throw Error('Queue did not reconcile');
      render([]); if(!box.hidden || box.open) throw Error('Queue did not close');
    });
    assert.deepEqual(errors, []);
    console.log('PASS: Edge discovered and saved the local WebM byte for byte. Queue selection, focus and empty state passed.');
  } finally {
    await context?.close();
    server.closeAllConnections(); server.close();
    await fs.rm(tmp,{recursive:true,force:true,maxRetries:3});
  }
}
main().catch(e=>{ console.error(e);process.exitCode=1; });
