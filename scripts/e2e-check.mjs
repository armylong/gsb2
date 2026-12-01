// 端到端复核脚本: 用本机缓存的 Chromium 驱动真实页面
// 运行: node scripts/e2e-check.mjs
import { chromium } from 'playwright-core';

const EXE =
  process.env.HOME +
  '/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing';
const URL = 'http://localhost:5199';

let pass = 0;
let fail = 0;
function check(name, cond, extra = '') {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}`);
  } else {
    fail++;
    console.log(`  ✗ ${name} ${extra}`);
  }
}

const browser = await chromium.launch({ executablePath: EXE, headless: true });
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
const errors = [];
page.on('pageerror', (e) => errors.push(String(e)));
page.on('console', (m) => {
  if (m.type() === 'error') errors.push(m.text());
});

await page.goto(URL);
await page.waitForSelector('.body-row');
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForSelector('.body-row');

console.log('1) 虚拟滚动: 3000 行只挂载少量 DOM');
const mounted = await page.locator('.body-row').count();
check('挂载行数 < 60(实际 ' + mounted + ')', mounted < 60);
const total3000 = await page.evaluate(() => {
  const scroller = document.querySelector('.grid-scroller');
  return scroller.scrollHeight;
});
check('滚动总高度 > 10 万 px(实际 ' + total3000 + ')', total3000 > 100000);

console.log('2) 跳到第 2000 行, 核对左右行高一致 / 表头吸顶对齐');
await page.getByRole('button', { name: '跳到第 2000 行' }).first().click();
await page.waitForTimeout(300);
const rowInfo = await page.evaluate(() => {
  const scroller = document.querySelector('.grid-scroller');
  const rows = [...document.querySelectorAll('.body-row')];
  const target = rows.find((r) => r.dataset.rowIndex === '1999');
  if (!target) return { found: false, scrollTop: scroller.scrollTop };
  const frozenCell = target.querySelector('.body-cell.is-frozen');
  const normalCell = target.querySelector('.body-cell:not(.is-frozen)');
  const fr = frozenCell.getBoundingClientRect();
  const nr = normalCell.getBoundingClientRect();
  const groupTh = document.querySelector('.group-th').getBoundingClientRect();
  const colTh = document.querySelector('.column-th').getBoundingClientRect();
  const scrollerRect = scroller.getBoundingClientRect();
  return {
    found: true,
    sameTop: Math.abs(fr.top - nr.top) < 1,
    sameHeight: Math.abs(fr.height - nr.height) < 1,
    frozenTop: fr.top,
    normalTop: nr.top,
    heights: [fr.height, nr.height],
    groupHeaderTop: groupTh.top - scrollerRect.top,
    colHeaderTop: colTh.top - scrollerRect.top,
    scrollTop: scroller.scrollTop,
  };
});
check('第 2000 行已渲染', rowInfo.found, JSON.stringify(rowInfo));
check('冻结格与滚动格 top 一致(无串行)', rowInfo.sameTop, JSON.stringify(rowInfo));
check('冻结格与滚动格高度一致(差 0, 实际 ' + rowInfo.heights + ')', rowInfo.sameHeight);
check('组表头吸顶在视口顶部 0px(实际 ' + rowInfo.groupHeaderTop + ')', Math.abs(rowInfo.groupHeaderTop) < 1);
check('列表头紧跟其下 30px(实际 ' + rowInfo.colHeaderTop + ')', Math.abs(rowInfo.colHeaderTop - 30) < 1);

console.log('3) 横向滚动: 冻结列 left 不变, 普通列移动');
const stickyInfo = await page.evaluate(() => {
  const scroller = document.querySelector('.grid-scroller');
  const before = document.querySelector('.body-cell.is-frozen').getBoundingClientRect().left;
  const normalBefore = document.querySelector('.body-cell:not(.is-frozen)').getBoundingClientRect().left;
  scroller.scrollLeft += 400;
  scroller.dispatchEvent(new Event('scroll'));
  return new Promise((resolve) =>
    setTimeout(() => {
      const after = document.querySelector('.body-cell.is-frozen').getBoundingClientRect().left;
      const normalAfter = document.querySelector('.body-cell:not(.is-frozen)').getBoundingClientRect().left;
      resolve({ before, after, normalBefore, normalAfter, moved: normalAfter - normalBefore });
    }, 150),
  );
});
check('冻结列 left 不变', Math.abs(stickyInfo.after - stickyInfo.before) < 1, JSON.stringify(stickyInfo));
check('普通列随滚动左移 ~400px(实际 ' + stickyInfo.moved + ')', Math.abs(stickyInfo.moved + 400) < 2);

console.log('4) 跨冻结边界的同组表头分两段且同色');
await page.evaluate(() => {
  const raw = localStorage.getItem('collation-grid:column-config:v3');
  const cfg = JSON.parse(raw);
  cfg.frozenCount = 4; // 词条 + 敦煌3列 => 敦煌组被切? 4 => 词条+敦a+敦b+敦c 整组; 改成 3 切敦煌组
  cfg.frozenCount = 3;
  localStorage.setItem('collation-grid:column-config:v3', JSON.stringify(cfg));
  location.reload();
});
await page.waitForSelector('.body-row');
const segInfo = await page.evaluate(() => {
  const ths = [...document.querySelectorAll('.group-th')];
  return ths.map((t) => ({
    text: t.textContent.trim(),
    tag: t.querySelector('.split-tag')?.textContent ?? '',
    border: getComputedStyle(t).borderTopColor,
  }));
});
const dunSegs = segInfo.filter((s) => s.text.includes('敦煌'));
check('敦煌组被切成两段(实际 ' + dunSegs.length + ')', dunSegs.length === 2, JSON.stringify(dunSegs));
check('两段分别带续接标记', dunSegs.some((s) => s.tag.includes('续→')) && dunSegs.some((s) => s.tag.includes('←续')));
check('两段同色', dunSegs.length === 2 && dunSegs[0].border === dunSegs[1].border);

console.log('5) 列宽拖拽: 表头与正文同步变宽');
const widthInfo = await page.evaluate(async () => {
  const before = document.querySelectorAll('.column-th')[1].getBoundingClientRect().width;
  const resizer = document.querySelectorAll('.col-resizer')[1];
  const r = resizer.getBoundingClientRect();
  const events = (type, x, y) =>
    resizer.dispatchEvent(new MouseEvent(type, { bubbles: true, clientX: x, clientY: y, button: 0 }));
  events('mousedown', r.x + 4, r.y + 4);
  window.dispatchEvent(new MouseEvent('mousemove', { clientX: r.x + 104, clientY: r.y + 4 }));
  window.dispatchEvent(new MouseEvent('mouseup', { clientX: r.x + 104, clientY: r.y + 4 }));
  await new Promise((r) => setTimeout(r, 100));
  const thAfter = document.querySelectorAll('.column-th')[1].getBoundingClientRect().width;
  const tdAfter = document.querySelectorAll('.body-row .body-cell')[1].getBoundingClientRect().width;
  return { before, thAfter, tdAfter };
});
check('表头列宽增加约 100px', widthInfo.thAfter - widthInfo.before > 90, JSON.stringify(widthInfo));
check('正文同列宽度与表头一致', Math.abs(widthInfo.thAfter - widthInfo.tdAfter) < 1, JSON.stringify(widthInfo));

console.log('6) 键盘导航 + 跨冻结边界自动横向露出');
await page.locator('.body-row').first().locator('.body-cell').first().click();
await page.waitForSelector('.body-cell.is-focus');
await page.keyboard.press('Control+Home'); // 回到 (0,0)
await page.waitForFunction(() => {
  const c = document.querySelector('.body-cell.is-focus');
  return c && c.cellIndex === 0 && c.closest('tr').dataset.rowIndex === '0';
});
await page.keyboard.press('ArrowRight'); // 0,0 -> 0,1
await page.waitForFunction(() => {
  const c = document.querySelector('.body-cell.is-focus');
  return c && c.cellIndex === 1 && c.closest('tr').dataset.rowIndex === '0';
});
const k1 = await page.evaluate(() => ({
  focus: document.querySelector('.body-cell.is-focus')?.cellIndex,
  row: document.querySelector('.body-cell.is-focus')?.closest('tr')?.dataset.rowIndex,
}));
check('右箭头移到同行 (0,1)', k1.focus === 1 && k1.row === '0', JSON.stringify(k1));
// 连续右移直到进入滚动区, 检查目标格横向可见
await page.keyboard.press('Control+Home');
const reveal = await page.evaluate(async () => {
  const scroller = document.querySelector('.grid-scroller');
  for (let i = 0; i < 8; i++) scroller.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
  await new Promise((r) => setTimeout(r, 150));
  const cell = document.querySelector('.body-cell.is-focus');
  const r = cell.getBoundingClientRect();
  const sr = scroller.getBoundingClientRect();
  return { left: r.left - sr.left, right: r.right - sr.left, vw: sr.width, visible: r.left >= sr.left && r.right <= sr.right };
});
check('跨冻结区后焦点格完整露出', reveal.visible, JSON.stringify(reveal));

console.log('7) 矩形选择 + 复制排除隐藏列');
// 先隐藏一列
await page.evaluate(() => {
  const cfg = JSON.parse(localStorage.getItem('collation-grid:column-config:v3'));
  cfg.hidden = ['ji-b'];
  cfg.frozenCount = 2;
  localStorage.setItem('collation-grid:column-config:v3', JSON.stringify(cfg));
  location.reload();
});
await page.waitForSelector('.body-row');
await page.evaluate(() => {
  const scroller = document.querySelector('.grid-scroller');
  scroller.focus();
  scroller.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
});
await page.waitForTimeout(50);
for (let i = 0; i < 2; i++) await page.keyboard.press('Shift+ArrowDown');
for (let i = 0; i < 3; i++) await page.keyboard.press('Shift+ArrowRight');
await page.waitForTimeout(100);
const copyText2 = await page.evaluate(() => {
  const dt = new DataTransfer();
  const ev = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: dt });
  document.querySelector('.grid-scroller').dispatchEvent(ev);
  return dt.getData('text/plain');
});
const copyLines = copyText2.split('\n');
check('复制 3 行', copyLines.length === 3, String(copyLines.length));
check('每行 4 列(词条+3可见出处, 隐藏列已排除)', copyLines.every((l) => l.split('\t').length === 4), copyLines[0]);
// 隐藏列 ji-b 的内容不应出现: 取数据里 ji-b 的值反查不到 —— 用页面列头确认 ji-b 不存在
const headers = await page.locator('.column-th .column-label').allInnerTexts();
check('表头中无被隐藏的 说郛辑', !headers.some((h) => h.includes('说郛')));

console.log('8) 筛选后焦点保持 / 被筛掉后回退提示');
await page.evaluate(() => localStorage.clear());
await page.reload();
await page.waitForSelector('.body-row');
// 点第一行词条格
await page.locator('.body-row').first().locator('.body-cell').first().click();
const firstHeadword = await page.locator('.body-row').first().locator('.headword-text').innerText();
// 选一个大概率保留该行的筛选: 直接选该行的 category
const cat = await page.evaluate(() => {
  const row = document.querySelector('.body-row');
  // category 不直接渲染, 改用: 依次试筛选直到有结果即可; 这里返回行 data
  return row.dataset.rowIndex;
});
void cat;
await page.selectOption('.toolbar select', '释诂');
await page.waitForTimeout(200);
const notice1 = await page.locator('.notice').first().innerText().catch(() => '');
check('筛选后出现焦点提示', /焦点保持|焦点回退/.test(notice1), notice1);
const focusStillThere = await page.evaluate((hw) => {
  const focused = document.querySelector('.body-cell.is-focus');
  return focused ? focused.textContent.includes(hw.replace(/^\d+/, '')) : false;
}, firstHeadword);
check('提示为焦点保持且仍选在同词条(若该词条属释诂)', /焦点保持/.test(notice1) ? focusStillThere : true, notice1);
// 再切到一个很小的类别制造回退场景, 确认提示文案存在
await page.selectOption('.toolbar select', '释天');
await page.waitForTimeout(200);
const notice2 = await page.locator('.notice').first().innerText().catch(() => '');
check('任一筛选下都有明确焦点去向提示', /焦点保持|焦点回退/.test(notice2), notice2);

console.log('9) 刷新恢复列配置与滚动位置');
await page.evaluate(() => localStorage.clear());
await page.goto(URL);
await page.waitForSelector('.body-row');
await page.evaluate(() => {
  const cfg = JSON.parse(localStorage.getItem('collation-grid:column-config:v3'));
  cfg.order = ['zhu-c', ...cfg.order.filter((x) => x !== 'zhu-c')];
  cfg.widths['dun-a'] = 333;
  cfg.frozenCount = 3;
  localStorage.setItem('collation-grid:column-config:v3', JSON.stringify(cfg));
});
await page.getByRole('button', { name: '跳到第 2000 行' }).first().click();
await page.waitForTimeout(200);
await page.evaluate(() => {
  const s = document.querySelector('.grid-scroller');
  s.scrollLeft = 250;
  s.dispatchEvent(new Event('scroll'));
});
await page.waitForTimeout(400); // 等持久化防抖
await page.reload();
await page.waitForSelector('.body-row');
await page.waitForTimeout(300);
const restored = await page.evaluate(() => {
  const labels = [...document.querySelectorAll('.column-th .column-label')].map((e) => e.textContent);
  const dunAIndex = labels.indexOf('P.2638');
  const dunA = document.querySelectorAll('.column-th')[dunAIndex].getBoundingClientRect().width;
  const s = document.querySelector('.grid-scroller');
  return { labels, dunA, scrollTop: s.scrollTop, scrollLeft: s.scrollLeft };
});
check('刷新后列次序恢复(首出处列为 和刻本)', restored.labels[1] === '和刻本', JSON.stringify(restored.labels.slice(0, 3)));
check('刷新后列宽恢复 333(实际 ' + restored.dunA + ')', Math.abs(restored.dunA - 333) < 2);
check('刷新后纵向位置恢复(scrollTop=' + Math.round(restored.scrollTop) + ')', restored.scrollTop > 50000);
check('刷新后横向位置恢复 ~250(实际 ' + restored.scrollLeft + ')', Math.abs(restored.scrollLeft - 250) < 30);

console.log('10) v2 旧配置迁移 + 新增列前向兼容');
await page.evaluate(() => {
  const legacy = {
    version: 2,
    columns: [
      { id: 'dun-a', w: 271 },
      { id: 'dun-b', w: 200 },
      { id: 'dun-c', w: 200, hide: true },
      { id: 'ji-a', w: 200 },
      { id: 'ji-b', w: 200 },
      { id: 'ji-c', w: 200 },
      { id: 'zhu-a', w: 200 },
      { id: 'zhu-b', w: 200 },
      { id: 'zhu-c', w: 200 },
    ],
    pin: 1,
  };
  localStorage.setItem('collation-grid:column-config:v3', JSON.stringify(legacy));
  location.reload();
});
await page.waitForSelector('.body-row');
const migrated = await page.evaluate(() =>
  JSON.parse(localStorage.getItem('collation-grid:column-config:v3')),
);
check('迁移后 schemaVersion=3', migrated.schemaVersion === 3);
check('v2 宽度迁移(dun-a=271)', migrated.widths['dun-a'] === 271);
check('v2 隐藏迁移(dun-c 隐藏)', migrated.hidden.includes('dun-c'));
check('v2 pin=1 + 词条 => frozenCount=2', migrated.frozenCount === 2);
check('9 列全部保留有序', migrated.order.length === 9);

console.log('11) 窄窗口: 冻结降级且滚动区不被挡完');
await page.setViewportSize({ width: 520, height: 800 });
await page.waitForTimeout(300);
const narrow = await page.evaluate(() => {
  const warning = document.querySelector('.frozen-warning');
  const scroller = document.querySelector('.grid-scroller');
  const frozenCells = [...document.querySelectorAll('.body-row .body-cell.is-frozen')];
  const frozenRight = Math.max(...frozenCells.map((c) => c.getBoundingClientRect().right));
  const sr = scroller.getBoundingClientRect();
  return {
    hasWarning: !!warning,
    scrollViewKept: sr.right - frozenRight >= 150,
    gap: sr.right - frozenRight,
  };
});
check('出现冻结降级提示', narrow.hasWarning);
check('可滚区保留 >=150px(实际 ' + Math.round(narrow.gap) + ')', narrow.scrollViewKept);
// 降级后横向滚动: 生效冻结列保持粘滞, 被临时解冻的列必须随滚动移走
const degradeScroll = await page.evaluate(() => {
  const scroller = document.querySelector('.grid-scroller');
  const row = document.querySelector('.body-row');
  const cells = [...row.querySelectorAll('.body-cell')];
  const before = cells.map((c) => c.getBoundingClientRect().left);
  const frozenCount = cells.filter((c) => c.classList.contains('is-frozen')).length;
  scroller.scrollLeft += 200;
  scroller.dispatchEvent(new Event('scroll'));
  return new Promise((resolve) =>
    setTimeout(() => {
      const after = cells.map((c) => c.getBoundingClientRect().left);
      resolve({
        frozenCount,
        // 生效冻结列 left 不变
        frozenStuck: before.slice(0, frozenCount).every((v, i) => Math.abs(after[i] - v) < 1),
        // 第一个被临时解冻的列随滚动左移(不再错误粘滞)
        unfrozenMoves: frozenCount < cells.length && Math.abs(after[frozenCount] - before[frozenCount] + 200) < 2,
      });
    }, 200),
  );
});
check('降级后生效冻结列仍粘滞(实际 ' + degradeScroll.frozenCount + ' 列)', degradeScroll.frozenStuck);
check('被临时解冻的列随横向滚动移走(不残留粘滞)', degradeScroll.unfrozenMoves, JSON.stringify(degradeScroll));
await page.setViewportSize({ width: 1440, height: 900 });
await page.waitForTimeout(200);
const recovered = await page.evaluate(() => !document.querySelector('.frozen-warning'));
check('拉宽窗口后降级提示消失、冻结恢复', recovered);

console.log('12) 页面无运行时报错');
check('pageerror/console error 为 0', errors.length === 0, errors.join(' | '));

console.log('13) 高度变化后保持眼前词条与横向位置');
// 浏览器侧: 取表头下沿附近的第一行及其相对像素位置
const pickInPage = () => {
  const sr = document.querySelector('.grid-scroller').getBoundingClientRect();
  const headerBottom = sr.top + 64;
  let picked = null;
  for (const r of document.querySelectorAll('.body-row')) {
    const c = r.querySelector('.body-cell').getBoundingClientRect();
    if (c.bottom > headerBottom) {
      picked = {
        rowIndex: r.dataset.rowIndex,
        top: Math.round((c.top - headerBottom) * 10) / 10,
      };
      break;
    }
  }
  return picked;
};
await page.setViewportSize({ width: 1440, height: 900 });
await page.evaluate(() => localStorage.clear());
await page.goto(URL);
await page.waitForSelector('.body-row');
await page.evaluate(() => {
  const s = document.querySelector('.grid-scroller');
  s.scrollLeft = 320;
  s.dispatchEvent(new Event('scroll'));
});
// 滚到中段并记录视口顶的词条(等待虚拟滚动渲染稳定)
await page.evaluate(() => {
  const s = document.querySelector('.grid-scroller');
  s.scrollTop = 90000;
  s.dispatchEvent(new Event('scroll'));
});
await page.waitForFunction(
  () => {
    const sr = document.querySelector('.grid-scroller').getBoundingClientRect();
    return [...document.querySelectorAll('.body-row')].some(
      (r) => r.querySelector('.body-cell').getBoundingClientRect().top > sr.top + 64,
    );
  },
  { timeout: 3000 },
);
// 等行高测量稳定: 锚点行的屏幕位置连续两次采样不再变化
await page.waitForFunction(
  () => {
    const s = document.querySelector('.grid-scroller');
    const sr = s.getBoundingClientRect();
    const row = [...document.querySelectorAll('.body-row')].find((r) => {
      const c = r.querySelector('.body-cell').getBoundingClientRect();
      return c.bottom > sr.top + 64;
    });
    if (!row) return false;
    const top = Math.round(row.querySelector('.body-cell').getBoundingClientRect().top);
    if (window.__lastTop === top) return true;
    window.__lastTop = top;
    return false;
  },
  { timeout: 3000 },
);
await page.waitForTimeout(150);
const beforeResize = await page.evaluate((fnSrc) => {
  const pick = new Function(`return (${fnSrc})`)();
  const s = document.querySelector('.grid-scroller');
  return { picked: pick(), left: s.scrollLeft };
}, pickInPage.toString());
await page.setViewportSize({ width: 1440, height: 560 });
await page.waitForTimeout(400);
const afterResize = await page.evaluate((fnSrc) => {
  const pick = new Function(`return (${fnSrc})`)();
  const s = document.querySelector('.grid-scroller');
  return {
    picked: pick(),
    left: s.scrollLeft,
    dbg: { scrollTop: s.scrollTop, clientHeight: s.clientHeight },
  };
}, pickInPage.toString());
// 用"resize 前锚定的那一行"在 resize 后的实际屏幕位置做判定, 避开 overscan 行集合差异
const anchorRowKey = beforeResize.picked.rowIndex;
const anchorPositionCheck = await page.evaluate((key) => {
  const s = document.querySelector('.grid-scroller');
  const colTh = document.querySelector('.column-th');
  const row = [...document.querySelectorAll('.body-row')].find((r) => r.dataset.rowIndex === key);
  if (!row) return { mounted: false };
  const c = row.querySelector('.body-cell').getBoundingClientRect();
  return {
    mounted: true,
    topBelowHeader: Math.round((c.top - colTh.getBoundingClientRect().bottom) * 10) / 10,
    scrollTop: s.scrollTop,
    left: s.scrollLeft,
  };
}, anchorRowKey);
check(
  '高度变化后锚点行 ' + anchorRowKey + ' 仍挂载且相对表头位置不变',
  anchorPositionCheck.mounted === true && Math.abs(anchorPositionCheck.topBelowHeader - beforeResize.picked.top) < 2,
  JSON.stringify({ before: beforeResize.picked, after: anchorPositionCheck }),
);
check('横向位置保持 320(实际 ' + afterResize.left + ')', Math.abs(afterResize.left - 320) < 2);
await page.setViewportSize({ width: 1440, height: 900 });

console.log(`\n结果: ${pass} 通过, ${fail} 失败`);
await browser.close();
process.exit(fail ? 1 : 0);
