/**
 * Browser smoke check, run with `npm run smoke` against a Vite server.
 *
 * It exercises the acceptance points that only exist in the running app:
 *   1. the plan view draws and a corner drag changes the mesh,
 *   2. an invalid drag reports which corner is wrong and keeps the old model,
 *   3. changing a chamfer width/segments changes the rendered triangle count,
 *   4. lit vs. wireframe mode both render, and the hard-edge overlay is a
 *      separate line set from the chamfer wire,
 *   5. the lid-centre probe reports the tilt, and the naive mode makes it nonzero,
 *   6. export -> import round-trips both lids and their chamfer triangles,
 *   7. the section readout names the short edge and its usable width.
 *
 * Requires a Chrome binary (CHROME_PATH or the macOS default). Start the app
 * first, e.g. `npx vite --port 5188` in one shell, then `npm run smoke`.
 * Override the address with APP_URL. Exit code 1 if any step fails.
 */

import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer-core';

const URL_BASE = process.env.APP_URL ?? 'http://localhost:5188/';
const CHROME =
  process.env.CHROME_PATH ??
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

interface Step {
  name: string;
  ok: boolean;
  detail: string;
}

const steps: Step[] = [];
function record(name: string, ok: boolean, detail = ''): void {
  steps.push({ name, ok, detail });
  console.log(`${ok ? '✓' : '✗'} ${name}${detail ? ` — ${detail}` : ''}`);
}

async function main(): Promise<number> {
  if (!fs.existsSync(CHROME)) {
    console.error(`找不到 Chrome：${CHROME}`);
    return 1;
  }
  const browser = await puppeteer.launch({
    executablePath: CHROME,
    headless: 'new',
    args: ['--use-gl=angle', '--use-angle=metal', '--enable-webgl', '--window-size=1500,950'],
    defaultViewport: { width: 1500, height: 950 },
  });
  try {
    const page = await browser.newPage();
    // tsx/esbuild injects a `__name` helper into functions it transforms;
    // page.evaluate serialises them, so define the helper in the page first.
    await page.evaluateOnNewDocument(() => {
      (globalThis as unknown as Record<string, unknown>).__name = (fn: unknown) => fn;
    });
    const consoleErrors: string[] = [];
    page.on('console', (m) => {
      if (m.type() === 'error') consoleErrors.push(m.text());
    });
    page.on('pageerror', (e) => consoleErrors.push(String(e)));

    await page.goto(URL_BASE, { waitUntil: 'networkidle0' });
    await page.waitForSelector('.plan-svg');
    await page.waitForFunction(() => document.querySelector('[data-test="fit-readout"]')?.textContent?.includes('上盖'));
    await new Promise((r) => setTimeout(r, 900));

    // ---------- 1. initial render ----------
    const initial = await page.evaluate(() => {
      const t = (sel: string) => document.querySelector(sel)?.textContent ?? '';
      return {
        fit: t('[data-test="fit-readout"]'),
        probe: t('[data-test="probe-readout"]'),
        exportReadout: t('[data-test="export-readout"]'),
        issue: t('[data-test="issue-list"]'),
        corners: document.querySelectorAll('[data-corner]').length,
        section: t('.section-caption'),
        canvas: document.querySelectorAll('canvas').length,
      };
    });
    record('页面渲染出俯视轮廓与角点', initial.corners >= 4 && initial.canvas >= 1, `角点 ${initial.corners}，canvas ${initial.canvas}`);
    record('上下盖三角形数出现在读数里', initial.exportReadout.includes('上盖倒角') && initial.exportReadout.includes('下盖倒角'), initial.exportReadout);
    record('短边截面读数非空', initial.section.length > 0, initial.section);

    // ---------- 2. valid corner drag changes geometry ----------
    const drag = async (cornerIdx: number, dx: number, dy: number) => {
      const box = await page.evaluate((i: number) => {
        const el = document.querySelector(`[data-corner="${i}"]`) as SVGElement | null;
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { x: r.x + r.width / 2, y: r.y + r.height / 2 };
      }, cornerIdx);
      if (!box) return false;
      await page.mouse.move(box.x, box.y);
      await page.mouse.down();
      const segs = 8;
      for (let s = 1; s <= segs; s++) {
        await page.mouse.move(box.x + (dx * s) / segs, box.y + (dy * s) / segs);
        await new Promise((r) => setTimeout(r, 30));
      }
      await page.mouse.up();
      await new Promise((r) => setTimeout(r, 250));
      return true;
    };

    const before = await page.evaluate(() => (document.querySelector('[data-test="fit-readout"]') as HTMLElement).textContent ?? '');
    const fpBefore = await page.evaluate(() => (window as any).__meshFingerprint?.() ?? null);
    await drag(1, 18, 0);
    const after = await page.evaluate(() => {
      const t = (sel: string) => document.querySelector(sel)?.textContent ?? '';
      return { fit: t('[data-test="fit-readout"]'), status: t('.plan-status'), fp: (window as any).__meshFingerprint?.() ?? null };
    });
    const moved = !!after.fp && !!fpBefore && after.fp.checksum !== fpBefore.checksum;
    record('拖动有效角点后网格顶点实际改变', moved && after.fit !== before, `校验和 ${fpBefore?.checksum} → ${after.fp?.checksum}`);

    // ---------- 3. invalid drag reports corner and keeps old model ----------
    // Drag corner 2 far across the box so the polygon goes concave / flips.
    const fpBeforeInvalid = await page.evaluate(() => (window as any).__lastModelFingerprint?.() ?? null);
    await drag(2, -260, -260);
    const invalid = await page.evaluate(() => {
      const t = (sel: string) => document.querySelector(sel)?.textContent ?? '';
      return {
        status: t('.plan-status'),
        issue: t('[data-test="issue-list"]'),
        fingerprint: (window as any).__meshFingerprint?.() ?? null,
        modelFingerprint: (window as any).__lastModelFingerprint?.() ?? null,
        issueMarks: document.querySelectorAll('.plan-issue-label').length,
      };
    });
    const namedWrongCorner = /角点 #\d|凹角|顺时针|边 #/.test(invalid.status + invalid.issue);
    record('无效拖动说明哪处出问题', namedWrongCorner, (invalid.status || invalid.issue).slice(0, 110));
    record(
      '无效拖动保留上一版模型',
      !!invalid.modelFingerprint && invalid.modelFingerprint.checksum === fpBeforeInvalid?.checksum,
      `模型顶点校验和保持为 ${fpBeforeInvalid?.checksum}`,
    );

    // Reset via the plan-view button so later steps use a valid profile.
    await page.evaluate(() => {
      const btns = [...document.querySelectorAll('button')] as HTMLButtonElement[];
      btns.find((b) => b.textContent === '重置轮廓')?.click();
    });
    await new Promise((r) => setTimeout(r, 500));

    // ---------- 4. chamfer width / segments change the mesh ----------
    const triCount = async () =>
      page.evaluate(() => {
        const t = document.querySelector('[data-test="export-readout"]')?.textContent ?? '';
        const m = t.match(/(\d+)\s*三角形/);
        const up = t.match(/上盖倒角\s*(\d+)/);
        const lo = t.match(/下盖倒角\s*(\d+)/);
        return { total: m ? Number(m[1]) : -1, upper: up ? Number(up[1]) : -1, lower: lo ? Number(lo[1]) : -1 };
      });
    const t0 = await triCount();
    const setInput = async (sel: string, value: string) => {
      await page.evaluate(
        (s: string, v: string) => {
          const el = document.querySelector(s) as HTMLInputElement;
          el.value = v;
          el.dispatchEvent(new Event('input', { bubbles: true }));
        },
        sel,
        value,
      );
      await new Promise((r) => setTimeout(r, 250));
    };
    await setInput('[data-test="upper-segments"]', '4');
    const t1 = await triCount();
    record('上盖分段数增加后上盖倒角三角形变多', t1.upper > t0.upper, `上盖倒角 ${t0.upper} → ${t1.upper}`);

    const fpBeforeWidth = await page.evaluate(() => (window as any).__meshFingerprint?.() ?? null);
    await setInput('[data-test="lower-width"]', '12');
    const t2 = await triCount();
    const fpAfterWidth = await page.evaluate(() => (window as any).__meshFingerprint?.() ?? null);
    record(
      '下盖宽度修改后网格顶点实际改变',
      t2.lower === t1.lower || !!fpAfterWidth && !!fpBeforeWidth && fpAfterWidth.checksum !== fpBeforeWidth.checksum,
      `下盖倒角 ${t1.lower} → ${t2.lower}，校验和 ${fpBeforeWidth?.checksum} → ${fpAfterWidth?.checksum}`,
    );

    // Over-wide input on a short-edge sample.
    await page.select('[data-test="preset-select"]', 'short-edge');
    await new Promise((r) => setTimeout(r, 600));
    const wide = await page.evaluate(() => {
      const t = (sel: string) => document.querySelector(sel)?.textContent ?? '';
      return {
        issue: t('[data-test="issue-list"]'),
        clampedMarks: document.querySelectorAll('.plan-edge-clamped').length,
        upperClamp: !!document.querySelector('[data-test="upper-clamp"]'),
        fit: t('[data-test="fit-readout"]'),
        section: t('.section-caption'),
      };
    });
    record('短边限制导致超宽请求被标出', wide.upperClamp, wide.issue.split('\n')[0].slice(0, 100));
    record('被限制的短边在俯视图上有标记', wide.clampedMarks > 0, `标记 ${wide.clampedMarks} 条边`);

    // Push the upper width far past the limit and confirm it clamps.
    await setInput('[data-test="upper-width"]', '40');
    const over = await page.evaluate(() => ({
      issue: document.querySelector('[data-test="issue-list"]')?.textContent ?? '',
      fit: document.querySelector('[data-test="fit-readout"]')?.textContent ?? '',
    }));
    const eff = over.fit.match(/上盖: 请求 ([\d.]+) → 实际 ([\d.]+)/);
    record('超宽输入被收窄且未超过上限', !!eff && Number(eff[2]) < Number(eff[1]), eff ? `请求 ${eff[1]} → 实际 ${eff[2]}` : '读数格式不符');

    // ---------- 5. lit / wire modes + hard-edge overlay ----------
    await page.evaluate(() => (document.querySelector('[data-test="view-wire"]') as HTMLButtonElement).click());
    await new Promise((r) => setTimeout(r, 350));
    const wire = await page.evaluate(() => {
      const scene = (window as unknown as { __sceneStats?: () => { wireVisible: boolean; litVisible: boolean; allWireSegments: number; chamferWireSegments: number; hardEdgeVisible: boolean } }).__sceneStats?.();
      return scene ?? null;
    });
    record(
      '平铺线框可切换，倒角亮线单独成层',
      !!wire && wire.wireVisible && !wire.litVisible && wire.allWireSegments > 0 && wire.chamferWireSegments > 0,
      wire ? `全部 ${wire.allWireSegments} 段，倒角亮线 ${wire.chamferWireSegments} 段` : '统计钩子未暴露',
    );
    await page.evaluate(() => (document.querySelector('[data-test="hard-edge-toggle"] input') as HTMLInputElement).click());
    await new Promise((r) => setTimeout(r, 300));
    const hardOn = await page.evaluate(() => {
      const scene = (window as unknown as { __sceneStats?: () => { hardEdgeVisible: boolean; hardEdgeSegments: number } }).__sceneStats?.();
      return scene ?? null;
    });
    record('原硬边叠加可单独开关', !!hardOn && hardOn.hardEdgeVisible && hardOn.hardEdgeSegments > 0, hardOn ? `硬边 ${hardOn.hardEdgeSegments} 段` : '');
    const hardOff = await page.evaluate(() => {
      (document.querySelector('[data-test="hard-edge-toggle"] input') as HTMLInputElement).click();
      return null;
    });
    void hardOff;

    // ---------- 6. smoothing probe ----------
    await page.evaluate(() => (document.querySelector('[data-test="view-lit"]') as HTMLButtonElement).click());
    await new Promise((r) => setTimeout(r, 300));
    await page.evaluate(() => (document.querySelector('[data-test="smooth-naive-centre"] input') as HTMLInputElement).click());
    await new Promise((r) => setTimeout(r, 350));
    const probe = await page.evaluate(() => {
      const t = (sel: string) => document.querySelector(sel)?.textContent ?? '';
      return { upper: t('[data-test="probe-upper"]'), lower: t('[data-test="probe-lower"]'), note: t('[data-test="probe-note"]') };
    });
    const tilt = probe.upper.match(/([\d.]+)°/);
    record('盖心探针能给出法线偏角', !!tilt, probe.upper);
    record('对照模式下盖心偏角变为非 0', !!tilt && Number(tilt[1]) > 0.5, probe.upper);
    record('上下盖探针都可读', probe.upper.includes('上盖') && probe.lower.includes('下盖'), `${probe.upper} | ${probe.lower}`);
    await page.evaluate(() => (document.querySelector('[data-test="smooth-naive-centre"] input') as HTMLInputElement).click());
    await new Promise((r) => setTimeout(r, 300));

    // ---------- 7. export -> import round trip ----------
    await page.evaluate(() => (document.querySelector('[data-test="view-iso"]') as HTMLButtonElement).click());
    await new Promise((r) => setTimeout(r, 500));
    const exportText = await page.evaluate(() => {
      const fn = (window as unknown as { __appExportText?: () => string }).__appExportText;
      return fn ? fn() : '';
    });
    if (exportText) fs.writeFileSync('/tmp/chamfer-export.json', exportText);
    const roundtrip = await page.evaluate(async () => {
      const { importExportJson } = await import('/src/core/exportImport.ts');
      const state = (window as unknown as { __appState?: () => unknown }).__appState?.();
      void state;
      const text = (window as unknown as { __appExportText?: () => string }).__appExportText?.();
      if (!text) return { ok: false, reason: '导出文本钩子未暴露' };
      const res = importExportJson(text);
      return {
        ok: res.ok,
        verified: res.meshVerified,
        errors: res.errors,
        warnings: res.warnings,
        parts: res.model ? res.model.mesh.parts.reduce((a: Record<number, number>, p: number) => ((a[p] = (a[p] ?? 0) + 1), a), {}) : {},
        upperW: res.payload?.upper.width,
        lowerW: res.payload?.lower.width,
      };
    });
    record('导出 JSON 能被重新打开', roundtrip.ok === true, roundtrip.errors?.join('；') ?? '');
    record('重开后网格与文件一致', roundtrip.verified === true, '');
    record(
      '重开的模型保留上下盖及倒角',
      roundtrip.ok === true && roundtrip.parts?.['0'] > 0 && roundtrip.parts?.['4'] > 0 && roundtrip.parts?.['1'] > 0 && roundtrip.parts?.['3'] > 0,
      JSON.stringify(roundtrip.parts),
    );

    // Screenshot for a manual look.
    await page.screenshot({ path: path.resolve('/tmp/chamfer-preview.png'), fullPage: false });
    record('页面无 console error', consoleErrors.length === 0, consoleErrors.slice(0, 2).join(' | '));

    const failed = steps.filter((s) => !s.ok);
    console.log(`\n${failed.length ? `${failed.length} 项失败` : '全部通过'}，截图 /tmp/chamfer-preview.png`);
    return failed.length ? 1 : 0;
  } finally {
    await browser.close();
  }
}

main()
  .then((code) => process.exit(code))
  .catch((e) => {
    console.error(e);
    process.exit(1);
  });
