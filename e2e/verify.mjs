import { chromium } from 'playwright-core';

const BASE = 'http://localhost:5199';
const results = [];
function check(name, cond, detail = '') {
  results.push({ name, ok: cond, detail });
  if (!cond) console.error(`FAIL: ${name} ${detail}`);
}

const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1280, height: 1000 } });
// 打印对话框在无头环境会阻塞，直接 stub
await page.addInitScript(() => {
  window.print = () => {};
});
page.on('pageerror', (e) => console.error('PAGE ERROR:', e.message));
page.on('console', (m) => {
  if (m.type() === 'error') console.error('CONSOLE ERROR:', m.text());
});

await page.goto(BASE);
await page.waitForSelector('.bitcell');

/* ---- 第 1 步：编码 ---- */
check('(7,4) 渲染 7 个位块', (await page.locator('.bitcell').count()) === 7);
await page.screenshot({ path: '/tmp/e2e-01-encode.png', fullPage: true });

// 点 P2 看覆盖
await page.getByRole('button', { name: /P2/ }).first().click();
const p2Detail = await page.locator('.parity-detail').innerText();
check('P2 详情显示覆盖位置 2、3、6、7', p2Detail.includes('2、3、6、7'), p2Detail.slice(0, 120));
check('P2 详情给出异或算式', p2Detail.includes('XOR') || p2Detail.includes('⊕'));

// 翻转 D1 输入，码字摘要应变化
const before = await page.locator('.encoded-summary code').innerText();
await page.locator('.data-toggle').first().click();
const after = await page.locator('.encoded-summary code').innerText();
check('改数据后码字刷新', before !== after, `${before} -> ${after}`);
await page.locator('.data-toggle').first().click(); // 改回 1011

/* ---- 切到 (8,4) ---- */
await page.getByRole('tab', { name: /方案 B/ }).click();
check('(8,4) 渲染 8 个位块', (await page.locator('.bitcell').count()) === 8);
await page.getByRole('button', { name: /P0/ }).first().click();
const p0Detail = await page.locator('.parity-detail').innerText();
check('P0 详情覆盖全部 8 个位置', p0Detail.includes('1、2、3、4、5、6、7、8'));
check('P0 说明自己不参与定位', p0Detail.includes('不参与定位'));

/* ---- 第 2 步：抄写，翻 3、5 两位 ---- */
await page.getByRole('button', { name: '下一步 →' }).click();
await page.waitForSelector('.flip-picker');
await page.locator('.flip-picker').getByRole('button', { name: '位置 3', exact: true }).click();
await page.locator('.flip-picker').getByRole('button', { name: '位置 5', exact: true }).click();
check('最多两位限制：其余 chip 禁用', await page.locator('.chip-disabled').count() >= 6);
const summary = await page.locator('.flip-summary').innerText();
check('翻转摘要显示 3、5', summary.includes('3') && summary.includes('5'));
await page.screenshot({ path: '/tmp/e2e-02-copy.png', fullPage: true });

// 未确认时第 3 步锁定
await page.locator('.stepper').getByRole('button', { name: /检查/ }).click();
check('未确认时点检查被弹回第 2 步', (await page.locator('.step-tab-on .step-name').innerText()) === '抄写');
await page.getByRole('button', { name: '确认抄写结果' }).click();

/* ---- 第 3 步：(8,4) 两位错 → detectable ---- */
await page.getByRole('button', { name: '下一步 →' }).click();
await page.waitForSelector('.verdict-banner');
const banner8 = await page.locator('.verdict-banner').innerText();
check('SECDED 两位错判为能发现无法定位', banner8.includes('能发现，无法定位'), banner8);
check('SECDED 两位错 P0 仍通过', (await page.locator('.syndrome-box').innerText()).includes('P0') && (await page.locator('.syndrome-box').innerText()).includes('通过'));
const failCards = page.locator('.check-fail');
check('两项分组检查没过、P0 不在失败列', (await failCards.count()) === 2);
await page.screenshot({ path: '/tmp/e2e-03-check-secded.png', fullPage: true });

// 点开 P4 检查卡，算式出现
await page.locator('.check-list').getByRole('button', { name: /P4/ }).click();
const detail = await page.locator('.parity-detail .formula').innerText();
check('检查详情给出 4 位异或算式', detail.includes('⊕') && detail.includes('没过'));

/* ---- 同错误位切回 (7,4) → beyond ---- */
await page.getByRole('tab', { name: /方案 A/ }).click();
await page.waitForSelector('.flip-picker');
// 切方案后确认失效并退回第 2 步，第 3/4 步重新锁定
const tabLocked = await page.locator('.step-tab-locked').count();
check('切方案后退回抄写步且第 3/4 步重新锁定', tabLocked === 2 && (await page.locator('.step-tab-on .step-name').innerText()) === '抄写');
await page.getByRole('button', { name: '确认抄写结果' }).click();
await page.locator('.stepper').getByRole('button', { name: /检查/ }).click();
await page.waitForSelector('.verdict-banner');
const banner7 = await page.locator('.verdict-banner').innerText();
check('(7,4) 两位错判为超出保证', banner7.includes('超出本方案保证'), banner7);
check('症候指向位置 6（3 XOR 5）', banner7.includes('位置 6'));
await page.locator('.stepper').getByRole('button', { name: /读取/ }).click();
await page.waitForSelector('.compare-table');
const read7 = await page.locator('.compare-table').innerText();
check('读取页展示错误“修正”结果与不一致标记', read7.includes('不一致'));
check('读取页展示保证边界', (await page.locator('.guarantee-box').innerText()).includes('保证边界'));
await page.screenshot({ path: '/tmp/e2e-04-read-beyond.png', fullPage: true });

/* ---- 回退改一位：翻 3、5 改成只翻 5，结论应刷新为可修正 ---- */
await page.locator('.stepper').getByRole('button', { name: /抄写/ }).click();
await page.locator('.flip-picker').getByRole('button', { name: '位置 3', exact: true }).click(); // 取消 3，只剩 5
await page.getByRole('button', { name: '确认抄写结果' }).click();
await page.locator('.stepper').getByRole('button', { name: /检查/ }).click();
const bannerOne = await page.locator('.verdict-banner').innerText();
check('改成一位错后结论刷新为可确认修正', bannerOne.includes('可确认修正') && bannerOne.includes('位置 5'), bannerOne);
await page.locator('.stepper').getByRole('button', { name: /读取/ }).click();
const readOne = await page.locator('.compare-table').innerText();
check('一位错修正后与原始输入一致', readOne.includes('与原始输入一致'));

/* ---- SECDED 下 P0 自身翻转的样例 ---- */
await page.getByRole('tab', { name: /方案 B/ }).click();
await page.locator('.stepper').getByRole('button', { name: /抄写/ }).click();
await page.locator('.flip-picker').getByRole('button', { name: '位置 5', exact: true }).click(); // 清空
await page.getByRole('button', { name: '总校验位 P0 自己变了' }).click();
await page.getByRole('button', { name: '确认抄写结果' }).click();
await page.locator('.stepper').getByRole('button', { name: /检查/ }).click();
const bannerP0 = await page.locator('.verdict-banner').innerText();
check('P0 自翻判为可修正且定位位置 8', bannerP0.includes('可确认修正') && bannerP0.includes('位置 8'), bannerP0);
const syndromeBox = await page.locator('.syndrome-box').innerText();
check('P0 自翻时分组症候 = 0、总校验没过', syndromeBox.includes('指向位置 0') && syndromeBox.includes('没过'));
await page.screenshot({ path: '/tmp/e2e-05-p0-flip.png', fullPage: true });

/* ---- 零错误路径 ---- */
await page.locator('.stepper').getByRole('button', { name: /抄写/ }).click();
await page.locator('.flip-picker').getByRole('button', { name: '位置 8', exact: true }).click();
await page.getByRole('button', { name: '确认抄写结果' }).click();
await page.locator('.stepper').getByRole('button', { name: /检查/ }).click();
const bannerClean = await page.locator('.verdict-banner').innerText();
check('零翻转判为无错直接读取', bannerClean.includes('无错，直接读取'), bannerClean);

/* ---- 打印视图 ---- */
await page.getByRole('button', { name: '打印练习单' }).click();
await page.waitForSelector('.print-page');
const practice = await page.locator('.print-page').innerText();
check('练习单含 6 道练习', (await page.locator('.p-exercise').count()) === 6);
check('练习单含填空表', practice.includes('症候指向位置'));
await page.screenshot({ path: '/tmp/e2e-06-print-practice.png', fullPage: true });

await page.getByRole('button', { name: '关闭打印视图' }).click();
await page.getByRole('button', { name: '打印参考页' }).click();
await page.waitForSelector('.print-page');
check('参考页含 7 个案例（含位置表）', (await page.locator('.p-case').count()) === 7);
const ref = await page.locator('.print-page').innerText();
check('参考页含两位错指向 6 的案例', ref.includes('症候却指向 6'));
check('参考页含 P0 自身变掉案例', ref.includes('P0 自身变掉'));
check('参考页每个案例有逐步异或表', (await page.locator('.p-table').count()) >= 7);
await page.screenshot({ path: '/tmp/e2e-07-print-reference.png', fullPage: true });

await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
if (failed.length) process.exit(1);
