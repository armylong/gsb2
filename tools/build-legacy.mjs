#!/usr/bin/env node
/* ============================================================
 * build-legacy.mjs —— 生成「拆分前」对照站点 legacy/assets/
 *
 * 拆分前的形态是：基础样式 + 两套解释的长样式合并成一个首屏
 * 渲染阻塞 all.css；基础逻辑 + 两套解释模块合并成一个 defer
 * 经典脚本 all.js，并在 DOMContentLoaded 时把两套解释面板
 * 全部预先构建（而不是打开时按需加载）。
 *
 * 为保证对照公平，legacy 直接复用 web 下同一套解释渲染源码与
 * 作用域 CSS（内容/排版完全一致），额外拼入 tools/legacy-global.css
 * 复刻旧长样式中未作用域选择器误伤摘要行的问题。
 *
 * 用法：node tools/build-legacy.mjs
 * ============================================================ */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => readFile(join(root, p), 'utf8');
const banner = (title) =>
  `/* ============================================================
   ${title}
   由 tools/build-legacy.mjs 生成，请勿手改；源文件见 web/ 与 tools/。
   生成时间：${new Date().toISOString()}
   ============================================================ */\n\n`;

await mkdir(join(root, 'legacy/assets'), { recursive: true });

/* ---------------- all.css ---------------- */
const baseCss = await read('web/assets/base.css');
const leakCss = await read('tools/legacy-global.css');
const thermalCss = await read('web/explain/thermal/thermal.css');
const insulationCss = await read('web/explain/insulation/insulation.css');

const allCss = [
  banner('legacy/assets/all.css —— 拆分前单体样式（首屏全量）'),
  '/* ===== 1/4 基础摘要页样式 web/assets/base.css ===== */\n',
  baseCss,
  '\n/* ===== 2/4 旧版未作用域全局规则（问题复刻） tools/legacy-global.css ===== */\n',
  leakCss,
  '\n/* ===== 3/4 解释包 A 样式 web/explain/thermal/thermal.css ===== */\n',
  thermalCss,
  '\n/* ===== 4/4 解释包 B 样式 web/explain/insulation/insulation.css ===== */\n',
  insulationCss
].join('\n');
await writeFile(join(root, 'legacy/assets/all.css'), allCss);

/* ---------------- all.js ---------------- */
let thermalJs = await read('web/explain/thermal/thermal.js');
let insulationJs = await read('web/explain/insulation/insulation.js');

// 去掉 ESM 导出，改名为各自的工厂函数，放进同一个经典脚本作用域
thermalJs = thermalJs.replace('export function mount(', 'function mountThermal(');
insulationJs = insulationJs.replace('export function mount(', 'function mountInsulation(');

const bootstrap = `
/* ===== 旧版引导：首屏即构建两套解释面板，切换只做显隐 ===== */
(function () {
  var trace = window.__BENCH_TRACE__ || (window.__BENCH_TRACE__ = {
    events: [], samples: [], marks: {},
    event: function (t, d) { var r = { t: Math.round(performance.now() * 100) / 100, type: t }; if (d) Object.assign(r, d); this.events.push(r); },
    mark: function (n) { this.marks[n] = Math.round(performance.now() * 100) / 100; this.event('mark:' + n); }
  });
  var $ = function (s, r) { return (r || document).querySelector(s); };
  var $$ = function (s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); };

  function markSummaryVisible() {
    var rootEl = $('#summaryPage');
    if (!rootEl) return false;
    var rect = rootEl.getBoundingClientRect();
    var cs = getComputedStyle(rootEl);
    if (rect.height > 0 && cs.display !== 'none' && cs.visibility !== 'hidden') {
      trace.mark('summary-visible');
      trace.event('baseline-captured', { variant: 'legacy' });
      return true;
    }
    return false;
  }

  document.addEventListener('DOMContentLoaded', function () {
    // 旧架构：两套解释的 DOM 与交互逻辑在首屏全部执行/构建
    var tSlot = $('#legacyThermalSlot');
    var iSlot = $('#legacyInsulationSlot');
    var tPanel = mountThermal(tSlot, { trace: trace });
    var iPanel = mountInsulation(iSlot, { trace: trace });
    trace.event('legacy:both-panels-eager-mounted', {
      thermal: !!tPanel, insulation: !!iPanel, t: Math.round(performance.now() * 100) / 100
    });

    var drawer = $('#explainDrawer'), scrim = $('#drawerScrim');
    var drawerTitle = $('#drawerTitle'), drawerKind = $('#drawerKind');
    var META = {
      thermal: { kind: '解释包 A · 时序诊断排版（首屏已含）', title: '母排接头过热 · 故障解释' },
      insulation: { kind: '解释包 B · 表格分级处置排版（首屏已含）', title: '绝缘电阻偏低 · 故障解释' }
    };
    function openKind(kind) {
      drawer.hidden = false; scrim.hidden = false;
      document.body.style.overflow = 'hidden';
      tSlot.hidden = kind !== 'thermal';
      iSlot.hidden = kind !== 'insulation';
      drawerKind.textContent = META[kind].kind;
      drawerTitle.textContent = META[kind].title;
      $$('.switch-btn[data-switch]').forEach(function (b) {
        b.classList.toggle('is-active', b.dataset.switch === kind);
      });
      trace.event('legacy:open', { kind: kind, t: Math.round(performance.now() * 100) / 100 });
    }
    function closeDrawer() {
      drawer.hidden = true; scrim.hidden = true;
      document.body.style.overflow = '';
      $$('.switch-btn[data-switch]').forEach(function (b) { b.classList.remove('is-active'); });
      trace.event('legacy:close', { t: Math.round(performance.now() * 100) / 100 });
    }
    $$('[data-open]').forEach(function (btn) { btn.addEventListener('click', function () { openKind(btn.dataset.open); }); });
    $$('.switch-btn[data-switch]').forEach(function (btn) { btn.addEventListener('click', function () { openKind(btn.dataset.switch); }); });
    $('#drawerClose').addEventListener('click', closeDrawer);
    scrim.addEventListener('click', closeDrawer);
    document.addEventListener('keydown', function (e) { if (e.key === 'Escape' && !drawer.hidden) closeDrawer(); });

    var lightToggle = $('#lightToggle'), lightNote = $('#lightNote');
    lightToggle.addEventListener('click', function () {
      var next = lightToggle.getAttribute('aria-expanded') !== 'true';
      lightToggle.setAttribute('aria-expanded', String(next));
      lightNote.hidden = !next;
      lightToggle.innerHTML = next
        ? '<span class="btn-light__plus" aria-hidden="true">－</span>收起轻量说明'
        : '<span class="btn-light__plus" aria-hidden="true">＋</span>展开轻量说明';
    });

    requestAnimationFrame(function () {
      requestAnimationFrame(function () { if (!markSummaryVisible()) setTimeout(markSummaryVisible, 50); });
    });
    window.addEventListener('load', function () {
      if (trace.marks['summary-visible'] == null) markSummaryVisible();
      trace.mark('window-load');
    });
    trace.event('legacy:ready');
  });
})();
`;

const allJs = [
  banner('legacy/assets/all.js —— 拆分前单体脚本（基础逻辑 + 两套解释模块，defer 首屏执行）'),
  '/* ===== 解释包 A（原 web/explain/thermal/thermal.js，去 ESM 导出） ===== */\n',
  thermalJs,
  '\n/* ===== 解释包 B（原 web/explain/insulation/insulation.js，去 ESM 导出） ===== */\n',
  insulationJs,
  '\n/* ===== 旧版引导 ===== */\n',
  bootstrap
].join('\n');
await writeFile(join(root, 'legacy/assets/all.js'), allJs);

console.log('[build-legacy] wrote legacy/assets/all.css (%d bytes)', Buffer.byteLength(allCss));
console.log('[build-legacy] wrote legacy/assets/all.js (%d bytes)', Buffer.byteLength(allJs));
