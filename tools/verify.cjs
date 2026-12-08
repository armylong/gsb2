const { chromium } = require('playwright-core');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = 'http://127.0.0.1:4960/';
(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const fails = [];
  const ok = (cond, msg) => { if (!cond) fails.push(msg); console.log((cond ? 'PASS ' : 'FAIL ') + msg); };

  // 1. width-independent readings across the fixed track
  const readings = {};
  for (const w of [390, 420, 700, 1000, 1440]) {
    const page = await browser.newPage({ viewport: { width: w, height: 820 } });
    await page.goto(`${BASE}index.html?diag=1`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
    readings[w] = await page.evaluate(async () => {
      const rep = await window.__ruler.replay({ total: 220 });
      return rep.checkpoints;
    });
    await page.close();
  }
  const base = JSON.stringify(readings[420]);
  for (const w of Object.keys(readings)) ok(JSON.stringify(readings[w]) === base, `readings match at ${w}px`);

  // 2. replay lazy: nothing replay-ish before load; exactly 2 picks at first load
  {
    const page = await browser.newPage({ viewport: { width: 1000, height: 820 } });
    const reqs = [];
    page.on('request', (r) => reqs.push(r.url().split('/').pop()));
    await page.goto(`${BASE}index.html`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
    const pre = reqs.slice();
    await page.evaluate(() => window.__ruler.loadReplay());
    ok(!pre.some((x) => x.startsWith('replay') || x.startsWith('workload')), 'replay code absent at first paint');
    const added = reqs.slice(pre.length).filter((x) => x.startsWith('replay') || x.startsWith('workload'));
    ok(added.length === 2 && added.includes('replay.js') && added.includes('workload.js'), 'first replay loads replay.js + workload.js');
    await page.close();
  }

  // 3. drag / keys / typed value land on the same position pixel-wise
  {
    const page = await browser.newPage({ viewport: { width: 1000, height: 820 } });
    await page.goto(`${BASE}index.html`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
    const geo = await page.evaluate(() => window.__ruler.geometry());
    const y = geo.paper.y + geo.paper.h / 2;
    // Space-key to move to 64.5mm? Use typed value as the source of truth, then
    // reproduce by dragging the paper so the pointer lands on the needle.
    await page.fill('#input', '64.5');
    await page.keyboard.press('Enter');
    const needleBefore = await page.evaluate(() => document.getElementById('needle').style.transform);
    const xOf = (mm) => geo.paper.x + geo.pad + mm * geo.pxPerMm;
""    // Hover reads the tick under the pointer.
    await page.mouse.move(xOf(20), y);
    await page.waitForTimeout(50);
    const hover = await page.evaluate(() => window.__ruler.reading());
    ok(Math.abs(hover.mm - 20) < 0.5, `hover on 20mm tick reads ${hover.mm.toFixed(2)}mm`);

    // Press on 64.5mm then drag the paper: the pointer rides the same tick, so the
    // reading stays 64.5mm while the paper translates. Compare against typed value.
    await page.evaluate(() => window.__ruler.setMm(64.5, '演示'));
    await page.mouse.move(xOf(64.5), y);
    await page.mouse.down();
    await page.mouse.move(xOf(64.5) - 40, y, { steps: 6 });
    await page.mouse.up();
    const afterDrag = await page.evaluate(() => window.__ruler.reading());
    ok(Math.abs(afterDrag.mm - 64.5) < 0.05, `pressed on 64.5mm tick, after dragging paper reads ${afterDrag.mm.toFixed(2)}mm`);
    // keyboard: go to 60 then 4.5mm worth of 1mm steps is not possible; use Home + steps
    await page.focus('#paper');
    await page.keyboard.press('Home');
    for (let k = 0; k < 5; k++) await page.keyboard.press('ArrowRight');
    const afterKey = await page.evaluate(() => window.__ruler.reading());
    ok(afterKey.mm === 5, `5 right-arrows from Home = ${afterKey.mm}mm`);
    // typed value reproduces exact position
    await page.evaluate(() => window.__ruler.setUnit('mm'));
    await page.fill('#input', '64.5');
    await page.keyboard.press('Enter');
    const typed = await page.evaluate(() => document.getElementById('needle').style.transform);
    ok(typed === needleBefore, `typed 64.5mm reproduces needle transform ${needleBefore}`);
    await page.close();
  }

  // 4. compare pages: clean zero-app-forced-reads, churn many, screenshots equal
  {
    let hashes = {};
    for (const variant of ['clean', 'churn']) {
      const page = await browser.newPage({ viewport: { width: 1000, height: 820 } });
      await page.goto(`${BASE}compare-${variant}.html`);
      await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
      await page.evaluate(() => window.__ruler.dragOnly(220));
      const rec = await page.evaluate(() => ({ stats: window.__ruler.ruler.log.stats(), ...(() => { const a = window.__ruler.ruler.log.entries(); return { forcedOps: a.filter(e => e.forced).map(e => e.op), writes: a.filter(e => e.role === 'write').length }; })() }));
      hashes[variant] = await page.evaluate(() => window.__ruler.reading().text);
      if (variant === 'clean') ok(rec.stats.layouts === 0, 'clean drag: 0 app-forced layout reads');
      else ok(rec.stats.layouts > 200, `churn drag: ${rec.stats.layouts} app-forced layout reads`);
      await page.close();
    }
    ok(hashes.clean === hashes.churn, `final reading equal (${hashes.clean})`);
  }

  await browser.close();
  console.log(fails.length ? `\n${fails.length} FAILED` : '\nALL PASS');
  process.exit(fails.length ? 1 : 0);
})();
