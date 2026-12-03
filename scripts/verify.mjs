// Behavioural verification through the real browser:
//  A) half-column wide layout,  B) 860/861 boundary,  C) rule reorder,
//  D) validation blocks apply but keeps the previous preview,
//  E) restart-round causes a real re-fetch.
import { chromium } from 'playwright';

const URL = process.env.LAB_URL ?? 'http://localhost:5188/';
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1720, height: 1300 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()));

const requests = [];
page.on('request', (r) => {
  if (r.url().includes('/images/')) requests.push(r.url().replace(/^.*\/images\//, ''));
});

await page.goto(URL, { waitUntil: 'networkidle' });
await settle();

function settle() {
  return page.waitForTimeout(900);
}

async function paneState() {
  const frames = page.frames().filter((f) => f.url().startsWith('about:srcdoc'));
  const out = [];
  for (const f of frames) {
    out.push(
      await f.evaluate(() => {
        const img = document.getElementById('target');
        return {
          inner: window.innerWidth,
          src: (img.currentSrc || img.src).replace(/^.*\/images\//, '').split('?')[0],
          natural: `${img.naturalWidth}x${img.naturalHeight}`,
          hud: document.getElementById('hud')?.innerText.replace(/\s+/g, ' '),
        };
      }),
    );
  }
  return out;
}

function check(label, cond, detail) {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${label}${detail ? `  — ${detail}` : ''}`);
  if (!cond) process.exitCode = 1;
}

// ---- A. half-column ----
let panes = await paneState();
console.log('A panes', JSON.stringify(panes));
check('A: P1 wide layout 1500', panes[0].inner === 1500, `inner=${panes[0].inner}`);
check('A: P1 uses same-ratio set (A*)', panes[0].src.startsWith('sr-'), panes[0].src);
check('A: P1 picks 1080 at DPR 1 (need 732)', panes[0].src === 'sr-1080.png', panes[0].src);
check('A: P2 portrait set', panes[1].src.startsWith('pt-'), panes[1].src);

// ---- B. boundary ----
await page.getByText('场景 B · 横竖裁切换边界').click();
await settle();
panes = await paneState();
console.log('B panes', JSON.stringify(panes));
check('B: left inner 860', panes[0].inner === 860, `inner=${panes[0].inner}`);
check('B: left still portrait (<861)', panes[0].src.startsWith('pt-'), panes[0].src);
check('B: right inner 861', panes[1].inner === 861, `inner=${panes[1].inner}`);
check('B: right switched to landscape? (860 boundary: 861 not <=860, land range 720-1100 hits)', panes[1].src.startsWith('ls-'), panes[1].src);

const cards = await page.locator('.comparison-card').evaluateAll((els) =>
  els.map((el) => el.innerText.replace(/\s+/g, ' ')),
);
console.log('B cards', JSON.stringify(cards, null, 1));
check('B: left rule #1 portrait', cards[0].includes('竖裁') && cards[0].includes('生效'), cards[0]);
check('B: right rule #2 landscape', cards[1].includes('横图') && cards[1].includes('生效'), cards[1]);

// ---- C. reorder rules ----
const before = (await paneState())[0].src;
await page.locator('.rule-list .rule-card').nth(1).getByText('↑ 上移').click();
await settle();
panes = await paneState();
console.log('C panes', JSON.stringify(panes));
check('C: reorder changed left pane crop (860px now landscape first)', panes[0].src !== before, `${before} -> ${panes[0].src}`);
check('C: left now landscape', panes[0].src.startsWith('ls-'), panes[0].src);
const thumbs = await page.locator('.rule-thumb').evaluateAll((els) => els.map((el) => el.innerText.replace(/\s+/g,' ')));
console.log('C thumbs', JSON.stringify(thumbs));
check('C: thumbnail order reflects new source order', thumbs[0].includes('720–1100'), thumbs[0]);

// ---- D. validation: duplicate width / empty width / missing image ----
await page.locator('.set-tab', { hasText: '窄屏竖裁组' }).click();
const widthInputs = page.locator('.cand-input');
await widthInputs.nth(1).fill('600'); // duplicate of first candidate
await page.waitForTimeout(300);
const issueText = await page.locator('.issue-list').innerText();
check('D: duplicate width flagged', issueText.includes('都写了宽度 600'), issueText.replace(/\s+/g,' '));
const applyBtn = page.locator('.primary-btn');
check('D: apply disabled while invalid', await applyBtn.isDisabled());
const beforePreview = (await paneState())[1].src;
await widthInputs.nth(2).fill('');
await page.waitForTimeout(300);
check('D: empty width flagged', (await page.locator('.issue-list').innerText()).includes('宽度为空'));
await page.locator('.cand-select').nth(2).selectOption('');
await page.waitForTimeout(300);
const issuesNow = await page.locator('.issue-list').innerText();
check('D: missing image flagged', issuesNow.includes('没有关联到任何图片'), issuesNow.replace(/\s+/g,' '));
check('D: preview unchanged while invalid', (await paneState())[1].src === beforePreview, `${beforePreview}`);

// one-click repair
await page.getByText('一键纠正本组').click();
await page.waitForTimeout(400);
check('D: repair cleared issues', (await page.locator('.issue-list').count()) === 0);
check('D: apply re-enabled', !(await applyBtn.isDisabled()));
await applyBtn.click();
await page.waitForTimeout(600);
const foot = await page.locator('.app-foot .mono').innerText();
check('D: revision bumped past rule-reorder revision', /revision (\d+)/.test(foot) && Number(foot.match(/revision (\d+)/)[1]) >= 3, foot);

// ---- E. restart round triggers real refetch ----
const beforeReq = requests.length;
await page.getByText('↻ 重新开始一轮加载').click();
await page.waitForTimeout(1500);
const newReq = requests.slice(beforeReq).filter((r) => r.includes('round=2'));
check('E: restart re-fetches images with new round token', newReq.length > 0, newReq.join(','));

// ---- F. disable both rules -> baseline fallback ----
await page.locator('.rules-panel .switch input').evaluateAll((els) => els.forEach((el) => el.checked && el.click()));
await page.waitForTimeout(900);
panes = await paneState();
console.log('F panes', JSON.stringify(panes));
const hudF = await page.locator('.comparison-card').evaluateAll((els) => els.map((el) => el.innerText.replace(/\s+/g,' ')));
check('F: fallback to baseline set when no rule matches', hudF.every((c) => c.includes('基准组')), hudF.join(' || '));

await page.screenshot({ path: '/tmp/lab-boundary.png', fullPage: true });
console.log('ERRORS', errors);
await browser.close();
console.log('REQUESTS', JSON.stringify(requests));
