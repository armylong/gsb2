# 静态说明册 · 本地体验记账

一个纯静态的假「零件说明册」样例。阅读页只加载被动采集用的阅读包；点击右下角
「体验记账」才会动态加载面板，按访问编号查看与导出本浏览会话已归档的指标。

## 快速开始

```bash
npm install          # esbuild + puppeteer-core（仅开发/核验用）
npm run build        # 产出 dist/assets/{site.js, shared-*.js, shared-panel-*.js, panel.css}
npm run serve        # http://127.0.0.1:8787（python3 scripts/serve.py）
```

浏览器打开 `http://127.0.0.1:8787/`。样例：

| 页面 | 样例 |
| --- | --- |
| `/chapter/bearing.html` | 常规阅读 |
| `/chapter/slow-image.html` | 慢首图（`?slow=3000` 延迟 3s）+ 一个 2.6s 才返回的明细请求 |
| `/chapter/slow-input.html` | 慢输入（每次键入同步忙等 45ms） |
| `/chapter/shift.html` | 版面挪动（首图无尺寸，1.2s 后才投放） |

## 结构

```
src/reading/      阅读包（首屏加载，被动采集）
  visit-store.js    访问归档：visitId / docId / 时间窗归因 / 落盘节流
  collectors.js     PerformanceObserver：LCP/CLS/Event/Resource/longtask
  lifecycle.js      硬导航、pagehide、BFCache、同文档前进后退的访问边界
  typing-probe.js   keydown → 下一帧的键入帧探针
  ledger-loader.js  点击开关时的 lazy import 钩子（十几行）
  index.js          阅读包入口 + softNavigate
src/ledger/       记账区（单独分块，点击后才请求）
  panel.js          面板：按 visitId 查询、显示、导出
  panel.css         面板样式（随面板一起懒加载）
src/shared/       阅读包与面板共享的归档/快照逻辑
  attribution.js    时间窗归因纯函数
  snapshot.js       buildVisitSnapshot：显示与导出共用
src/pages/site.js 页面交互（软切页、慢输入样例、开关）
site/             静态说明册
scripts/          serve.py（含测试用延迟端点）、两个核验/基准脚本
tests/            node:test 单测（归因、缺失状态）
```

## 记账口径

- **访问编号**：每次导航（硬导航、同文档 pushState/popstate、BFCache 恢复）都新开
  一个 `visitId`，并绑定产生它的文档（`docId = performance.timeOrigin`）。
- **归因**：资源、LCP、版面挪动、Event Timing、长任务都按事件发生时间落进
  「时间窗覆盖它」的访问，而不是回调执行时的当前访问。上一页发起、下一页才返回的
  请求仍归上一页；慢首图发起于旧访问但绘制在新访问时，LCP 按资源归属归旧访问。
- **缺失状态**：`ok` / `empty`（0 是有效值）/ `unsupported` / `not-applicable`
  （软切页与 BFCache 没有新的文档导航计时）/ `not-found`。
- **显示与导出**：同一个 `buildVisitSnapshot(visit)`，面板里的 JSON 即导出内容。
- **开销**：记账面板不参与首屏；打开前首屏只有 `site.js` + 共享块。采集器只在
  浏览器已有的 PerformanceObserver 之上工作，键入路径上仅记录时间戳。

## 核验

```bash
npm test             # 归因与快照单测
npm run verify       # 真实 Chrome 混合路径核验 → reports/verification.{json,md}
npm run bench        # 打开记账前后的初始请求 / 输入开销 → reports/overhead.json
```

`npm run verify` 走：索引 → 软切页慢首图 → 图未回就软切页慢输入 → 键入 → 打开记账
→ 键入 → 硬导航版面挪动 → `history.back()` 回慢输入 → 再退一个软切页历史。它用
Chrome 自己的 CDP 网络记录独立核验归因，并对照面板显示与导出文件。
</content>
