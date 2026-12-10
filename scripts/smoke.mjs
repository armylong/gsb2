// 临时冒烟：验证构建产物在真实 Chrome 里能跑、抽屉按需 chunk 能加载、像素哈希稳定。
import path from 'node:path';
import fs from 'node:fs';
import { startStaticServer, REPO_ROOT } from './lib/static-server.mjs';
import { launchChrome, connectPage, sleep, waitForExpr } from './lib/cdp.mjs';

const OUT = path.join(REPO_ROOT, 'tmp', 'smoke');
fs.mkdirSync(OUT, { recursive: true });

const server = await startStaticServer({ port: 4187 });
console.log('[smoke] server', server.baseUrl);
const chrome = await launchChrome({
  port: 9341,
  profileDir: path.join(REPO_ROOT, 'tmp', 'profiles', 'smoke'),
  headless: true,
  width: 1440,
  height: 900,
});
console.log('[smoke] chrome', chrome.version.Browser);

try {
  const cdp = await connectPage(chrome.port);
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: 1440,
    height: 900,
    deviceScaleFactor: 1,
    mobile: false,
  });

  for (const [variant, url, doc] of [
    ['optimized', `${server.baseUrl}/optimized/`, 'short'],
    ['baseline', `${server.baseUrl}/baseline/baseline.html`, 'long'],
  ]) {
    await cdp.send('Page.navigate', { url });
    await cdp.eval(`new Promise((res)=>{ if(document.readyState==='complete') res(); else window.addEventListener('load',()=>res()); setTimeout(res, 8000); })`);
    await waitForExpr(cdp, 'window.__app && window.__app.ready === true', { timeout: 10000, label: variant + '-app' });
    await sleep(1200);
    const s1 = await cdp.eval(`window.__app.stage.view.snapshot()`);
    await sleep(1000);
    const s2 = await cdp.eval(`window.__app.stage.view.snapshot()`);
    console.log(`[smoke:${variant}] columns ${s1.columnIndex} -> ${s2.columnIndex}, mode=${s2.mode}, hash=${s2.hash}, frames=${s2.stats.frames}`);

    const state = await cdp.eval(`(async () => { await window.__lab.openDoc('${doc}'); await window.__lab.wait(400); return window.__lab.drawerState(); })()`);
    console.log(`[smoke:${variant}] drawer`, JSON.stringify({ open: state.open, doc: state.docId, sections: state.sectionCount, strategy: state.strategy, scrollH: state.scrollHeight, stats: state.strategyStats }));

    const res = await cdp.eval(`performance.getEntriesByType('resource').map(r=>({name:r.name.replace('${server.baseUrl}',''), start:Math.round(r.startTime), size:r.transferSize, enc:r.encodedBodySize}))`);
    console.log(`[smoke:${variant}] resources:`, JSON.stringify(res, null, 0));

    const shot = await cdp.send('Page.captureScreenshot', { format: 'png' });
    fs.writeFileSync(path.join(OUT, `${variant}-${doc}.png`), Buffer.from(shot.data, 'base64'));
    console.log(`[smoke:${variant}] screenshot saved`);
  }

  await cdp.close();
} finally {
  await chrome.close();
  await server.close();
  console.log('[smoke] done');
}
