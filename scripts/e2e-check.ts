/* 临时端到端验证：驱动真实浏览器检查核心交互，验证完即删 */
import puppeteer from 'puppeteer-core';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = 'http://localhost:5180/';
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const results: string[] = [];
const check = (name: string, cond: boolean, extra = '') => {
  results.push(`${cond ? 'PASS' : 'FAIL'} · ${name}${extra ? ' :: ' + extra : ''}`);
};

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--disable-gpu', '--window-size=1500,1800'],
});
const page = await browser.newPage();
await page.setViewport({ width: 1500, height: 1800 });
const errors: string[] = [];
page.on('pageerror', (e) => errors.push(String(e)));
await page.goto(URL, { waitUntil: 'networkidle0' });

// 1. 切到板 B
const tabs = await page.$$('.tab');
await tabs[1].click();
await sleep(300);
const boardTitle = await page.$eval('.board-header h1', (el) => el.textContent);
check('切换到板 B', boardTitle?.includes('环路') ?? false, boardTitle ?? '');
await page.screenshot({ path: '/tmp/e2e-boardb.png' });

// 2. 板 B 全开时出口 D 有两个水源、E 只有低区、F 无水
const chipText = async () =>
  page.$$eval('.chip', (els) => els.map((e) => e.textContent?.replace(/\s+/g, ' ').trim()));
let chips = await chipText();
check('板B 出口D 两水源', chips.some((t) => t?.includes('出口 D') && t.includes('高区') && t.includes('低区')) ?? false, chips.join(' | '));
check('板B 出口E 仅低区', chips.some((t) => t?.includes('出口 E') && t.includes('低区') && !t.includes('高区')) ?? false);
check('板B 出口F 无水', chips.some((t) => t?.includes('出口 F') && t.includes('无水')) ?? false);

// 3. 点出口 F，应显示 no-wiring 原因
const chipsEls = await page.$$('.chip');
await chipsEls[2].click(); // 出口 F
await sleep(200);
const detailText = await page.$eval('.detail-box', (el) => el.textContent).catch(() => '');
check('出口F 阻断分类为没接线', detailText.includes('根本没接线'), detailText.slice(0, 60));

// 4. 应用"上管全关"预设，出口 D 应只剩低区（环路救场）
const presets = await page.$$('.preset-btn');
await presets[1].click(); // 检修：上管两个阀全关
await sleep(300);
chips = await chipText();
check('上管全关后 D 靠环路仍有低区水', chips.some((t) => t?.includes('出口 D') && t.includes('低区') && !t.includes('高区')) ?? false, chips.join(' | '));
const wetCount = await page.$$eval('.pipe-wet', (els) => els.length);
check('环路管段仍显示通水', wetCount >= 5, `wet pipes=${wetCount}`);

// 5. 选中出口 D，路径列表应出现经 C2 的绕环路径
const chips2 = await page.$$('.chip');
await chips2[0].click();
await sleep(200);
const pathItems = await page.$$eval('.path-item', (els) => els.map((e) => e.textContent));
check('D 至少一条倒查路径', pathItems.length >= 1, `${pathItems.length} 条`);
check('路径经过 C2 单向阀', pathItems.some((p) => p?.includes('C2')) ?? false);
await page.screenshot({ path: '/tmp/e2e-boardb-paths.png' });

// 6. 检修求解：锁 V4，目标 D、隔离 E，应无解并报冲突
await presets[2].click(); // 锁住上管 V4 工况（仅摆阀位，锁在面板里点）
await sleep(200);
const lockItems = await page.$$('.lock-item');
// 找到 V4 那项并锁定
for (const li of lockItems) {
  const t = await li.evaluate((e) => e.textContent);
  if (t?.includes('V4')) {
    await li.click();
    break;
  }
}
await sleep(150);
// 目标默认出口 D；勾选出口 E 隔离
await page.evaluate(() => {
  const labels = [...document.querySelectorAll('.check-pill')];
  const ePill = labels.find((l) => l.textContent?.includes('出口 E'));
  (ePill?.querySelector('input') as HTMLInputElement)?.click();
});
await page.click('.repair-form .primary-btn');
await sleep(400);
const resultText = await page.$eval('.result-box', (el) => el.textContent).catch(() => '');
check('求解器报无解', resultText.includes('无解'), resultText.slice(0, 50));
check('无解原因是条件冲突', resultText.includes('冲突') || resultText.includes('一定跟着来水'), resultText.slice(0, 80));
await page.screenshot({ path: '/tmp/e2e-repair-conflict.png' });

// 7. 快照对比：拍下快照后开 V4，检查 diff 表
await page.click('.snapshot-actions .primary-btn');
await sleep(150);
// 直接点画布上的 V4 阀（当前锁定状态先解锁）
for (const li of await page.$$('.lock-item')) {
  const t = await li.evaluate((e) => e.textContent);
  if (t?.includes('V4')) {
    await li.click();
    break;
  }
}
await sleep(100);
const valves = await page.$$('.valve-group');
await valves[0].click(); // 第一个阀（V4）
await sleep(300);
const diffRows = await page.$$eval('.diff-table tbody tr', (els) =>
  els.map((e) => e.textContent?.replace(/\s+/g, ' ').trim()),
);
check('快照对比表有出口行', diffRows.length >= 3, `${diffRows.length} 行`);
check('对比表含状态标签', diffRows.some((r) => r?.includes('换了供水来源') || r?.includes('来水') || r?.includes('无水') || r?.includes('多了一条路')) ?? false);

// 8. 撤销可用
const undoDisabled = await page.$eval('.header-actions .ghost-btn', (el) => (el as HTMLButtonElement).disabled);
check('撤销按钮可点', !undoDisabled);

check('无运行时 JS 错误', errors.length === 0, errors.join('; '));

console.log(results.join('\n'));
await browser.close();
const failed = results.filter((r) => r.startsWith('FAIL'));
process.exit(failed.length ? 1 : 0);
