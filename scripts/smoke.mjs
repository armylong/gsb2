import puppeteer from 'puppeteer-core';
import { mkdirSync, rmSync } from 'node:fs';

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const URL = process.env.SMOKE_URL ?? 'http://localhost:5180/';
const SHOT_DIR = '/tmp/rename-smoke';
const PROFILE = '/tmp/rename-smoke-profile';

rmSync(PROFILE, { recursive: true, force: true });
mkdirSync(SHOT_DIR, { recursive: true });

const failures = [];
function check(name, cond, extra = '') {
  if (cond) {
    console.log(`  PASS  ${name}`);
  } else {
    failures.push(`${name} ${extra}`);
    console.log(`  FAIL  ${name} ${extra}`);
  }
}

async function clickByText(page, selector, re) {
  const handles = await page.$$(selector);
  for (const h of handles) {
    const t = (await h.evaluate((el) => el.innerText)).replace(/\s+/g, ' ');
    if (re.test(t)) {
      await h.click();
      return t;
    }
  }
  throw new Error(`未找到匹配 ${re} 的元素 (${selector})`);
}

async function waitText(page, text, timeout = 12000) {
  await page.waitForFunction((t) => document.body.innerText.includes(t), { timeout }, text);
}

async function bodyHas(page, text) {
  return page.evaluate((t) => document.body.innerText.includes(t), text);
}

async function countSelector(page, sel) {
  return page.$$eval(sel, (els) => els.length);
}

const errors = [];

async function newPage(browser) {
  const page = await browser.newPage();
  await page.setViewport({ width: 1440, height: 900 });
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      if (!text.includes('favicon') && !text.includes('Failed to load resource')) errors.push(`console.error: ${text}`);
    }
  });
  return page;
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  userDataDir: PROFILE,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
});

let page;
try {
  page = await newPage(browser);
  await page.goto(URL, { waitUntil: 'networkidle0' });
  await page.waitForSelector('.scenario-chip');
  check('初始加载 4 个示例场景', (await countSelector(page, '.scenario-chip')) === 4);
  check('默认载入示例 A（两项对调）', await bodyHas(page, '两张图对调编号'));
  await page.screenshot({ path: `${SHOT_DIR}/01-initial.png` });

  // ---------- 流程 A：两项对调 → 清单 → 执行完成 → 保存记录 ----------
  console.log('\n[A] 两项对调完整流程');
  await clickByText(page, 'button', /生成有序执行清单/);
  await page.waitForFunction(() => document.querySelectorAll('.step-item').length === 3, { timeout: 8000 });
  check('对调清单生成 3 步（中转/直接/归位）', (await countSelector(page, '.step-item')) === 3);
  check('叙述识别为两项互换', await bodyHas(page, '两项互换'));
  check('清单含临时名步骤', await bodyHas(page, '~tmp-rn-'));
  await page.screenshot({ path: `${SHOT_DIR}/02-plan-swap.png`, fullPage: false });

  await clickByText(page, 'button', /开始执行清单/);
  await page.waitForSelector('.status-pill.completed', { timeout: 15000 });
  await new Promise((r) => setTimeout(r, 500));
  check('A 自动执行到 completed', await bodyHas(page, '已完成'));
  check('A 3 步全部 done', (await countSelector(page, '.step-item.status-done')) === 3);
  check('日志显示全部 3 步完成', await bodyHas(page, '全部 3 步执行完成'));
  await page.screenshot({ path: `${SHOT_DIR}/03-run-done.png` });

  await clickByText(page, 'button', /保存练习记录/);
  await waitText(page, '练习记录已保存');
  await clickByText(page, '.nav-btn', /练习记录/);
  await page.waitForSelector('.record-card');
  check('记录页出现记录卡片', (await countSelector(page, '.record-card')) >= 1);
  check('记录详情含原预览 vs 实做对照', await bodyHas(page, '原预览 vs 实做结果'));
  check('对照中含对调目标 IMG_02.png', await bodyHas(page, 'IMG_02.png'));
  await page.screenshot({ path: `${SHOT_DIR}/04-record.png` });
  await clickByText(page, '.nav-btn', /练习台/);
  await page.waitForSelector('.scenario-chip');

  // ---------- 流程 B：三项互占 + 第 2 步失败 + 回滚 + 清除注入重试 ----------
  console.log('\n[B] 三项互占 / 中途失败 / 回滚 / 重试');
  await clickByText(page, '.scenario-chip', /三项互占/);
  await page.waitForSelector('.exec-bar');
  const failVal = await page.$eval('.failure-select select', (el) => el.value);
  check('示例 B 预置失败步骤=2', failVal === '2', `实际 ${failVal}`);
  check('载入 B 后自动切到执行清单页', (await page.$eval('.tab-btn.active', (el) => el.innerText)).includes('执行清单'));

  await clickByText(page, 'button', /开始执行清单/);
  await page.waitForSelector('.status-pill.failed', { timeout: 15000 });
  check('第 2 步注入失败并停止', await bodyHas(page, '第 2 步失败'));
  await new Promise((r) => setTimeout(r, 300));
  check('已动项表显示第 1 步已动', await bodyHas(page, '已动 · 第 1 步'));
  check('已动项当前名含临时名', await bodyHas(page, '~tmp-rn-'));
  check('失败信息说明模拟故障', await bodyHas(page, '模拟故障'));
  await page.screenshot({ path: `${SHOT_DIR}/05-failed.png` });

  await clickByText(page, 'button', /撤回本次执行/);
  await page.waitForSelector('.verify-card');
  await waitText(page, '撤回核对报告');
  await waitText(page, '全部一致');
  check('回滚报告：基线与原名全部一致', await bodyHas(page, '场景初始原名核对：全部一致'));
  check('回滚报告：无临时名残留', await bodyHas(page, '临时名残留：无'));
  await page.screenshot({ path: `${SHOT_DIR}/06-rollback.png` });

  await clickByText(page, 'button', /清除失败注入并完整重试/);
  await page.waitForSelector('.status-pill.completed', { timeout: 20000 });
  await new Promise((r) => setTimeout(r, 600));
  check('清注入后重试 4 步全部完成', await bodyHas(page, '全部 4 步执行完成'));
  const tmpInLog = await page.evaluate(() => {
    const log = document.querySelector('.log-console')?.innerText ?? '';
    return log.includes('~tmp-rn-') && log.includes('撤回');
  });
  check('重试日志为新一轮执行（无旧回滚混淆）', !tmpInLog);
  await clickByText(page, 'button', /保存练习记录/);
  await waitText(page, '练习记录已保存');
  await page.screenshot({ path: `${SHOT_DIR}/07-retry-done.png` });

  // ---------- 流程 C：预览后目录变化 → 计划失效 ----------
  console.log('\n[C] 预览后目录变化的陈旧检查');
  await clickByText(page, '.scenario-chip', /两张图对调编号/);
  await clickByText(page, 'button', /生成有序执行清单/);
  await page.waitForFunction(() => document.querySelectorAll('.step-item').length === 3, { timeout: 8000 });
  await clickByText(page, '.dir-footer button', /模拟目录在预览后发生变化/);
  await waitText(page, '计划已经不成立');
  check('陈旧预警定位到最后一步(第 3 步)目标占用', await bodyHas(page, '第 3 步'));
  check('陈旧预警说明目标名被占据', await bodyHas(page, '该名字此刻还被'));
  await page.screenshot({ path: `${SHOT_DIR}/08-stale.png` });
  await clickByText(page, 'button', /撤销外部改动并恢复目录/);
  await page.waitForFunction(() => !document.body.innerText.includes('计划已经不成立'), { timeout: 8000 });
  check('撤销外部改动后陈旧预警消失', true);

  // ---------- 流程 D：大小写规则切换 + 三类冲突分类 ----------
  console.log('\n[D] 大小写规则切换与冲突分类');
  await clickByText(page, '.scenario-chip', /大小写规则与三类冲突/);
  await page.waitForSelector('.issue-card');
  check('C 报多项抢同名', await bodyHas(page, '多项抢同一个名字'));
  check('C 报撞到不会移动的文件', await bodyHas(page, '撞到不会移动的文件'));
  check('不区分模式下大小写变化为 warn', await bodyHas(page, '仅大小写变化（当前规则视为同名）'));
  check('不区分模式下目录变体告警存在', await page.evaluate(() =>
    [...document.querySelectorAll('.issue-card')].some((c) => c.innerText.includes('目录中存在大小写变体')),
  ));
  await page.screenshot({ path: `${SHOT_DIR}/09-case-insensitive.png` });

  await clickByText(page, '.case-switch .seg button', /区分大小写/);
  await waitText(page, '仅大小写变化（当前规则视为不同名）');
  const variantGone = await page.evaluate(() =>
    ![...document.querySelectorAll('.issue-card')].some((c) => c.innerText.includes('目录中存在大小写变体')),
  );
  check('切区分大小写后目录变体卡消失', variantGone);
  check('区分模式下抢名仍是错误', await bodyHas(page, '多项抢同一个名字'));
  await page.screenshot({ path: `${SHOT_DIR}/10-case-sensitive.png` });

  // ---------- 流程 E：排序重算差异 + 手填名跨排序跟随 ----------
  console.log('\n[E] 排序差异标记与手工名跟随');
  await clickByText(page, '.scenario-chip', /自由练习/);
  await page.waitForSelector('.preview-table');
  await page.select('.dir-tools .select', 'name');
  await waitText(page, '排序变化导致');
  check('排序后出现编号变动横幅', await bodyHas(page, '项编号结果改变'));
  const firstInput = await page.$('.preview-table .target-input');
  await firstInput.click({ clickCount: 3 });
  await page.keyboard.type('my_hand_name');
  await new Promise((r) => setTimeout(r, 200));
  check('手工输入后出现手工标记', await bodyHas(page, '手工目标名（跟文件走）'));
  await page.select('.dir-tools .select', 'order');
  await new Promise((r) => setTimeout(r, 500));
  const handKept = await page.evaluate(() =>
    [...document.querySelectorAll('.preview-table .target-input')].some((i) => i.value.includes('my_hand_name')),
  );
  check('切回目录顺序后手工名仍跟原文件', handKept);
  await page.screenshot({ path: `${SHOT_DIR}/11-manual-persist.png` });

  await page.close();
} catch (e) {
  failures.push(`脚本异常: ${e.stack || e.message}`);
  console.error(e);
  if (page) await page.screenshot({ path: `${SHOT_DIR}/error.png` }).catch(() => {});
} finally {
  await browser.close();
}

// ---------- 重开浏览器：localStorage 记录仍在 ----------
console.log('\n[F] 重开应用校验记录持久化');
const browser2 = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  userDataDir: PROFILE,
  args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-gpu'],
});
try {
  const page = await newPage(browser2);
  await page.goto(URL, { waitUntil: 'networkidle0' });
  await clickByText(page, '.nav-btn', /练习记录/);
  await page.waitForSelector('.record-card', { timeout: 10000 });
  const n = await countSelector(page, '.record-card');
  check('重开后记录仍在（>=2 条）', n >= 2, `实际 ${n}`);
  check('重开后能对照示例 B 记录', await bodyHas(page, '三项互占'));
  await page.screenshot({ path: `${SHOT_DIR}/12-reopen-records.png` });
  await page.close();
} catch (e) {
  failures.push(`重开校验异常: ${e.message}`);
  console.error(e);
} finally {
  await browser2.close();
}

console.log('\n========== 控制台错误 ==========');
if (errors.length === 0) console.log('无页面/控制台错误');
else errors.forEach((e) => console.log(e));

console.log(`\n========== 结果：${failures.length === 0 ? '全部通过' : failures.length + ' 项失败'} ==========`);
if (failures.length) {
  failures.forEach((f) => console.log(' - ' + f));
  process.exit(1);
}
