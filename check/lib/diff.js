// 双引擎对账：构建依赖图（静态）vs 真实 Chrome（实测）。
// 差异分两类：
//   onlyStatic  —— 静态算进去了、浏览器没请求：多半是 HTML 直接引用的资源
//                  被缓存/推测加载策略影响，或 manifest 闭包比真实加载更保守
//   onlyChrome  —— 浏览器请求了、静态闭包没覆盖：manifest 依赖图之外的资源
//                  （favicon、public 直出、运行时拼 URL 的请求等），静态漏算
// 同路径资源还会比压缩大小，定位是哪一边的口径多算。
import { transferSize, fmt } from './sizes.js';

export function diffEngines(staticResult, chromeResult, config, sizeTable) {
  const report = [];
  for (const route of config.routes) {
    const s = staticResult[route.id];
    const c = chromeResult[route.id];
    for (const phase of [
      ['firstScreen', '首屏'],
      ['interaction', '交互增量'],
    ]) {
      const [key, label] = phase;
      const sSet = new Set(s[key]);
      const cSet = new Set(c[key]);
      const onlyStatic = [...sSet].filter((f) => !cSet.has(f));
      const onlyChrome = [...cSet].filter((f) => !sSet.has(f));

      const sizeMismatch = [];
      for (const f of [...sSet].filter((x) => cSet.has(x))) {
        const expected = sizeTable[f] ? transferSize(f, sizeTable[f]) : null;
        const observed = c.firstScreenDetail?.[f]?.transfer;
        if (expected == null || observed == null) continue;
        // 缓存命中（0 传输）不算口径差异，只在有真实传输时比较
        if (observed > 0 && Math.abs(expected - observed) > 8) {
          sizeMismatch.push({
            file: f,
            staticBytes: expected,
            chromeBytes: observed,
            delta: observed - expected,
          });
        }
      }

      report.push({
        route: route.id,
        phase: key,
        phaseLabel: label,
        onlyStatic,
        onlyChrome,
        sizeMismatch,
        consistent: onlyStatic.length === 0 && onlyChrome.length === 0 && sizeMismatch.length === 0,
      });
    }
  }
  return report;
}

export function explainDiff(entry) {
  const lines = [];
  if (entry.onlyStatic.length) {
    lines.push(`  [静态多算] 构建闭包含、Chrome 未请求：`);
    for (const f of entry.onlyStatic) lines.push(`    - ${f}`);
    lines.push('    含义：manifest 闭包认为该资源必达，但浏览器实际没发请求（缓存命中或加载策略差异）。');
  }
  if (entry.onlyChrome.length) {
    lines.push(`  [Chrome 多算] 浏览器请求了、静态闭包没覆盖：`);
    for (const f of entry.onlyChrome) lines.push(`    - ${f}`);
    lines.push('    含义：资源在 manifest 依赖图之外（如 public 直出/favicon/运行时 URL），静态引擎漏算。');
  }
  for (const m of entry.sizeMismatch) {
    const who = m.delta > 0 ? 'Chrome 口径更大' : '静态口径更大';
    lines.push(
      `  [大小不一致] ${m.file}：静态 ${fmt(m.staticBytes)} vs Chrome ${fmt(m.chromeBytes)}（${who}，差 ${fmt(Math.abs(m.delta))}）`,
    );
  }
  return lines;
}
