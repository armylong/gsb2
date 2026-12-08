const { chromium } = require('playwright-core');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const BASE = 'http://127.0.0.1:4960/';
const OUT = path.resolve(__dirname, 'out');
fs.mkdirSync(OUT, { recursive: true });

async function cdpCounts(page, fn) {
  const client = await page.context().newCDPSession(page);
  await client.send('Performance.enable');
  const get = async () => {
    const r = await client.send('Performance.getMetrics');
    const o = {};
    for (const m of r.metrics) o[m.name] = m.value;
    return o;
  };
  const a = await get();
  const result = await page.evaluate(fn);
  const b = await get();
  await client.detach();
  return {
    result,
    layoutCount: b.LayoutCount - a.LayoutCount,
    recalcStyleCount: b.RecalcStyleCount - a.RecalcStyleCount,
    layoutMs: +((b.LayoutDuration - a.LayoutDuration) * 1000).toFixed(2),
  };
}

async function hashStage(page) {
  const box = await page.evaluate(() => {
    const r = document.querySelector('.stage').getBoundingClientRect();
    return { x: Math.floor(r.x), y: Math.floor(r.y), width: Math.floor(r.width), height: Math.floor(r.height) };
  });
  const buf = await page.screenshot({ clip: box });
  return { hash: crypto.createHash('sha1').update(buf).digest('hex').slice(0, 12), bytes: buf.length, path: null, buf };
}

async function pixelDiff(a, b) {
  if (a.bytes !== b.bytes) return { equal: false, reason: 'size', bytes: [a.bytes, b.bytes] };
  let diff = 0;
  for (let i = 0; i < a.buf.length; i++) if (a.buf[i] !== b.buf[i]) diff++;
  return { equal: diff === 0, byteDiff: diff, bytes: a.bytes };
}

(async () => {
  const browser = await chromium.launch({ executablePath: CHROME, headless: true });
  const report = {
    chrome: await (async () => {
      const p = await browser.newPage();
      const v = await p.evaluate(() => navigator.userAgent);
      await p.close();
      return v;
    })(),
    viewports: {}, pages: {}, pixel: {}, frames: {}, replayLoad: {},
  };

  // ---- comparison: clean vs churn at identical size and gesture ------------
  for (const w of [420, 1000]) {
    report.viewports[w] = {};
    let cleanShot = null;
    for (const variant of ['clean', 'churn']) {
      const page = await browser.newPage({ viewport: { width: w, height: 800 } });
      await page.goto(`${BASE}compare-${variant}.html`);
      await page.waitForFunction(() => document.documentElement.dataset.ready === '1');

      // Warm up so first-run init (labels, units) does not land in the measurement.
      await page.evaluate(() => { window.__ruler.dragOnly(220); window.__ruler.scriptedGesture(220); });

      const drag = await cdpCounts(page, () => window.__ruler.dragOnly(220));
      const full = await cdpCounts(page, () => window.__ruler.scriptedGesture(220));
      // Capture the gesture-end frame and the recording before anything resets state.
      const attribution = await page.evaluate(() => {
        const all = window.__ruler.ruler.log.entries();
        const forced = all.filter((e) => e.forced);
        const first = forced.slice(0, 6).map((e) => ({ seq: e.seq, op: e.op, target: e.target, afterWrite: all[e.seq - 1] ? all[e.seq - 1].op : null }));
        const last = forced.slice(-2).map((e) => ({ seq: e.seq, op: e.op, target: e.target, afterWrite: all[e.seq - 1] ? all[e.seq - 1].op : null }));
        const skippedSample = all.filter((e) => e.skipped).slice(0, 3).map((e) => ({ seq: e.seq, op: e.op, target: e.target }));
        return { forcedTotal: forced.length, first, last, skippedSample, writes: all.filter((e) => e.role === 'write').length };
      });
      const shot = await hashStage(page);
      if (variant === 'clean') { cleanShot = shot; fs.writeFileSync(path.join(OUT, `clean-${w}.png`), shot.buf); }
      else { fs.writeFileSync(path.join(OUT, `churn-${w}.png`), shot.buf); report.pixel[`${w}`] = await pixelDiff(cleanShot, shot); }

      const unitOnly = await cdpCounts(page, () => {
        window.__ruler.reset();
        window.__ruler.ruler.log.begin();
        window.__ruler.setUnit('cm');
        window.__ruler.setUnit('in');
        window.__ruler.setUnit('mm');
        const st = window.__ruler.ruler.log.end();
        return { stats: st };
      });

      const shotLabel = full.result.final;

      report.viewports[w][variant] = {
        attribution,
        dragOnly: { cdpLayouts: drag.layoutCount, cdpRecalc: drag.recalcStyleCount, cdpLayoutMs: drag.layoutMs, appLayouts: drag.result.stats.layouts, appWrites: drag.result.stats.writes, appSkipped: drag.result.stats.skipped, frames: drag.result.total, checkpoints: drag.result.checkpoints },
        unitSwitchOnly: { cdpLayouts: unitOnly.layoutCount, appLayouts: unitOnly.result.stats.layouts, appWrites: unitOnly.result.stats.writes },
        withUnits: { cdpLayouts: full.layoutCount, cdpRecalc: full.recalcStyleCount, cdpLayoutMs: full.layoutMs, appLayouts: full.result.stats.layouts, appWrites: full.result.stats.writes, appSkipped: full.result.stats.skipped, frames: full.result.total, final: shotLabel, checkpoints: full.result.checkpoints },
        screenshot: shot.hash,
      };

      await page.close();
    }
  }

  // ---- frame cadence + gesture layout on the teaching page ----------------
  for (const w of [420, 1000]) {
    const page = await browser.newPage({ viewport: { width: w, height: 800 } });
    await page.goto(`${BASE}index.html?diag=1`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
    const frames = await page.evaluate(async () => {
      const deltas = [];
      let last = 0; let stop = false;
      function tick(ts) { if (last) deltas.push(ts - last); last = ts; if (!stop) requestAnimationFrame(tick); }
      requestAnimationFrame(tick);
      const rep = await window.__ruler.replay({ total: 220 });
      stop = true;
      return { deltas, rep: { fps: rep.fps, dropped: rep.dropped, wall: rep.wall, width: rep.width, loadMs: rep.loadMs } };
    });
    const hist = {};
    for (const x of frames.deltas.slice(5, -5)) {
      const b = x < 16 ? '<16' : x < 17 ? '16–17' : x < 17.5 ? '17–17.5' : x < 34 ? '17.5–34' : '≥34';
      hist[b] = (hist[b] || 0) + 1;
    }
    const d = frames.deltas.slice(5, -5).sort((a, b) => a - b);
    report.frames[w] = {
      histogram: hist,
      samples: d.length,
      p50: +d[Math.floor(d.length * 0.5)].toFixed(2),
      p95: +d[Math.floor(d.length * 0.95)].toFixed(2),
      max: +d[d.length - 1].toFixed(2),
      mean: +(d.reduce((x, y) => x + y, 0) / d.length).toFixed(2),
      replay: frames.rep,
    };
    await page.close();
  }

  // ---- resources fetched on first replay ----------------------------------
  {
    const page = await browser.newPage({ viewport: { width: 1000, height: 800 } });
    const seen = [];
    page.on('request', (r) => seen.push({ url: r.url().replace(BASE, ''), type: r.resourceType() }));
    await page.goto(`${BASE}index.html`);
    await page.waitForFunction(() => document.documentElement.dataset.ready === '1');
    const initial = seen.slice();
    await page.evaluate(() => window.__ruler.loadReplay());
    await page.waitForTimeout(200);
    const fetched = seen.slice(initial.length);
    const sizes = await page.evaluate(() => performance.getEntriesByType('resource')
      .filter((e) => /replay\.js|workload\.js|ruler\.js|ui\.js|measure\.js|main\.js/.test(e.name))
      .map((e) => ({ name: e.name.split('/').pop(), transfer: e.transferSize, encoded: e.encodedBodySize, dur: +e.duration.toFixed(1) })));
    report.replayLoad = { initial, fetched, sizes };
    await page.close();
  }

  await browser.close();
  report.pixel.equal = Object.values(report.pixel).every((p) => p.equal);
  fs.writeFileSync(path.join(OUT, 'bench.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify({
    viewports: report.viewports,
    pixel: report.pixel,
    frames: report.frames,
    replayLoad: { initial: report.replayLoad.initial.map((x) => x.url), fetched: report.replayLoad.fetched.map((x) => x.url) },
  }, null, 2));
})();
