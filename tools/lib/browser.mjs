import puppeteer from 'puppeteer-core';

export const CHROME_PATH = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

export async function launchChrome({ headless = true } = {}) {
  return puppeteer.launch({
    executablePath: CHROME_PATH,
    headless,
    args: ['--no-first-run', '--no-default-browser-check', '--disable-extensions', '--window-size=1280,900'],
  });
}

// 一轮 = 一个浏览上下文内的若干段操作，每段之间 takePreciseCoverage 取增量并清零。
// 返回每段：脚本请求（加载量）与 CDP 原始覆盖增量。
export async function runScenario({ browser, url, samples, phases, origin }) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const cdp = await page.createCDPSession();
  await cdp.send('Profiler.enable');
  await cdp.send('Profiler.startPreciseCoverage', { callCount: true, detailed: true });

  const loaded = [];
  const requests = [];
  let currentPhase = 'cold';
  page.on('response', (res) => {
    const u = res.url();
    if (!u.startsWith(origin)) return;
    const rel = new URL(u).pathname.replace(/^\/+/, '');
    requests.push({ path: rel, status: res.status(), phase: currentPhase });
    if (/\.js$/.test(rel)) loaded.push({ path: rel, phase: currentPhase });
  });

  const takes = [];
  const states = [];
  const errors = [];
  page.on('pageerror', (err) => errors.push({ phase: currentPhase, message: String(err) }));

  for (const phase of phases) {
    currentPhase = phase.id;
    try {
      await phase.act({ page, samples, phase, url, baseUrl: url.replace(/\/$/, '') });
    } catch (err) {
      errors.push({ phase: phase.id, message: String(err), lastStep: phase.lastStep });
    }
    await settle(page);
    states.push({ phase: phase.id, state: await phase.snapshot(page).catch(() => null) });
    const take = await cdp.send('Profiler.takePreciseCoverage');
    takes.push({ phase: phase.id, take });
  }

  await page.close();
  await context.close();
  return { loaded, requests, takes, states, errors };
}

async function settle(page) {
  await page.evaluate(
    () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 60))),
      ),
  ).catch(() => {});
}
