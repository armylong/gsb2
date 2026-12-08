# 内部化验读数台 · Vite + TypeScript

一个可演示「**一处依赖写法如何把整本单位换算手册拖进首包**」的内部化验读数页。
主页面只显示化验读数的数字与单位；班组临时需要时再展开换算手册查 700 条规则。
仓库同时保留**优化版（手册按需加载）**与**对照版（整本手册静态进首包）**两个生产构建，
并用真实 Chrome 跑测量，实打实核对发布包体积与浏览器开销。

- 技术栈：Vite 5 + TypeScript 5（严格模式），原生 DOM，无运行时框架/第三方运行时依赖
- 测量：Playwright Core 驱动系统 Google Chrome + CDP（`Performance.getMetrics`）+ Resource Timing
- 本次测量环境：macOS arm64 / Node v22 / Google Chrome 158 / 全新上下文无缓存，结果见 [`report/measurement-report.md`](report/measurement-report.md)

---

## 快速开始

```bash
npm install

npm run dev            # 优化版开发服务器（默认 5173，内置故障注入中间件）

npm run build:all      # 重新生成手册数据，并分别构建 dist/ 与 dist-bundleall/
npm run measure        # 用真实 Chrome 测量两个构建 + 故障恢复，重写 report/ 下报告
npm run measure:all    # 上面两步合一（build:all && measure）
```

手动预览两个生产包（零依赖静态服务器，带 gzip 与故障开关）：

```bash
npm run serve:opt          # 优化版  http://127.0.0.1:4180  -> dist/
npm run serve:bundleall    # 对照版  http://127.0.0.1:4181  -> dist-bundleall/
```

> 测量脚本默认使用 `/Applications/Google Chrome.app`；不存在时回退 Playwright 自带 Chromium。

## 建议的 3 分钟演示路径

1. `npm run dev` 打开页面：默认温度组，切换 **温度 / 长度** 两个页签，再切 `°C/°F/K`、`mm/cm/m/in` 单位 chips。
2. 看表格的显示精度（补零，如 `25.4 mm → 25.40`）和底部「精度与显示舍入示例」（`99.996 → 100.00` 连续进位、`0.125 → 0.13` 半值进位等）。
3. 点右上角 **打开换算手册**：抽屉里可展开 15 个量纲章节、搜索 `psi` / `摄氏度` / `HB-LENGTH`。
   打开前记住主表数字，打开中、关闭后用自动化快照（或肉眼）确认主读数 DOM 与数值不变。
4. 故障演练（三种方式任选）：
   - 点页面琥珀色故障条上的 **「让手册资源加载失败」**（页面直接调服务器开关）；
   - 或 `curl -X POST http://127.0.0.1:4180/__fault/on`；
   - 然后打开手册 → 出现错误面板与「重新加载手册」；关闭错误面板后切量纲/单位，读数照常；
   - `curl -X POST http://127.0.0.1:4180/__fault/off`（或点「恢复手册资源」）后点重试 → 手册成功渲染。
5. 换 `npm run serve:bundleall`（4181）打开对照版，打开 DevTools Network：首屏入口 JS 就是 ~571 KiB（gzip ~55 KiB）的单包，**首次开手册没有任何新脚本请求**——手册成本在首屏已全部支付。

## 两种构建：差异只有「手册的依赖写法」

共享同一份读数页代码 `src/lab-page.ts`，手册 API 通过依赖注入传入，读数核心不 import 手册：

| | 优化版（默认） | 对照版 |
| --- | --- | --- |
| 入口 | `src/main.ts` | `src/main.bundleall.ts` |
| 手册写法 | `loadManual: () => import('./manual')`（动态） | `import * as manualApi from './manual'`（静态） |
| Vite 配置 | `vite.config.ts`，`manualChunks: { manual: ['src/manual/index.ts'] }` | `vite.config.bundleall.ts`，单 HTML 入口 |
| 产物目录 | `dist/` | `dist-bundleall/` |
| 首屏 JS | `assets/index-*.js` ≈ 16 KiB（gzip 6.7 KiB） | `assets/index.bundleall-*.js` ≈ 571 KiB（gzip 55.5 KiB） |
| 手册 JS | `assets/manual-*.js` ≈ 556 KiB（gzip 49 KiB），**首次开手册才请求** | 无独立 chunk，已合进首屏入口 |

> 发布包字节为磁盘 UTF-8 实际字节；Vite 构建日志里的 `348 kB` 是按 JS 字符串 UTF-16 长度统计的展示值（中文多），与磁盘字节不同，报告以磁盘文件 + zlib 与浏览器 Resource Timing 三方核对。

本次实测（详见报告）首屏浏览器脚本线上字节：优化版 **7,124 B** vs 对照版 **57,121 B**（多约 48.8 KiB gzip 线上量）；
解压后脚本：**16,351 B vs 584,794 B**（多约 555 KiB）。优化版首次开手册才拉取 manual chunk（线上 ~50.5 KB / 解压 ~569.5 KB）。

## 目录结构

```
repo/
├── index.html                     # 优化版 HTML 入口（/src/main.ts）
├── index.bundleall.html           # 对照版 HTML 入口（/src/main.bundleall.ts）
├── vite.config.ts                 # 优化构建 + dev 故障注入插件 + manualChunks 命名
├── vite.config.bundleall.ts       # 对照构建（静态手册，单包）
├── tsconfig.json                  # strict + noUnusedLocals
├── src/
│   ├── main.ts                    # 优化入口：动态 import('./manual')
│   ├── main.bundleall.ts          # 对照入口：静态 import * as manualApi（唯一写法差异）
│   ├── lab-page.ts                # 共享读数页：切组/单位、舍入、手册懒加载编排、失败重试、故障条、测试钩子
│   ├── styles.css                 # 全部样式（读数页 + 手册抽屉 + 错误态）
│   ├── perf.ts                    # performance mark/measure 封装
│   ├── global.d.ts                # window.__LAB_* 测量钩子类型
│   ├── readings/
│   │   ├── data.ts                # 温度/长度两组假读数、显示单位、舍入示例
│   │   └── format.ts              # 半值向上舍入、补零、有效数字
│   └── manual/
│       ├── handbook-data.ts       # 【生成】700 条规则 / 15 量纲章节（~698 KiB 源数据）
│       ├── manual-panel.ts        # 抽屉面板：章节折叠、搜索、规则卡片
│       └── index.ts               # 手册模块唯一出口（两种入口各自以动态/静态方式消费）
├── scripts/
│   ├── generate-handbook.mjs      # 确定性生成 handbook-data.ts（npm run gen:manual）
│   ├── serve-dist.mjs             # 生产静态服务器：gzip、immutable 缓存、/__fault 开关、手册 chunk 404
│   └── measure-browser.mjs        # 真实浏览器测量 + 断言 + 生成 report/measurement-report.md
└── report/
    ├── measurement-report.md      # 自动生成的核对报告（字节/脚本执行/断言/结论）
    ├── measurements.json          # 原始采样数据
    └── screenshots/               # 首屏、手册、搜索、404、恢复等截图
```

## 需求与证据对照

1. **本地假读数 + 温度/长度切换 + 精度舍入示例**：`src/readings/data.ts` 内置 12 条读数与每组 6 条舍入 demo；
   测量脚本对 `21.5678 °C → 21.57`、`21.5678 °C → 70.82 °F`、`25.4 mm → 1.0000 in`、`0.125 → 0.13`、`99.996 → 100.00` 等做了 DOM 断言（37/37 通过）。
2. **手册展开查规则，主页面数值打开前后不变**：手册是独立抽屉/覆盖层，`lab-page.ts` 不在打开时重渲染读数；
   测量脚本通过 `window.__LAB_READINGS_SNAPSHOT__()` 取主表全文，断言打开中、关闭后与打开前 **413 字符完全相等**（两个构建均验证）。
3. **保留把整套手册拖进首包的对照构建，优化版读数代码独立可用**：`dist-bundleall/` 即对照构建；
   优化版首屏入口不含手册（`dist/assets/index-*.js` 16 KiB），手册在 `dist/assets/manual-*.js`；读数页 `src/readings/` 与 `lab-page.ts` 不静态依赖手册。
4. **手册资源临时失败、读数继续、恢复后再次打开成功**：`serve-dist.mjs`（及 dev 插件）可把 `/assets/manual-*.js` 置为 404（`no-store`）；
   测量场景实测两次 404 期间完成温度/长度/开尔文切换断言，恢复后点重试拿到 200 gzip chunk 并渲染 700 条规则，快照一致。
5. **真实浏览器跑两次生产构建并记录字节与脚本执行**：`npm run measure` 用系统 Chrome 对两个构建各跑完整场景，
   记录首屏与首次开手册的逐请求 `transferSize/encodedBodySize/decodedBodySize`、CDP `ScriptDuration`/`TaskDuration`/堆占用、
   页面内 `performance` 打点，并自动产出报告与截图；结论明确指出多带的是 `handbook-data.ts` 的 700 条规则及面板代码。

## 测量口径说明

- **请求字节**来自浏览器 Resource Timing：`transferSize` 为线上传输字节（同源含响应头），`encodedBodySize` 为 Content-Encoding 压缩后载荷，
  `decodedBodySize` 为解压后原始字节；服务器对文本资源开 gzip level 6。发布包另用 `fs` 字节数与 `zlib.gzipSync` 独立复核，三者一致。
- **脚本执行**有三层证据：
  1. CDP `Performance.getMetrics` 的 `ScriptDuration`（渲染进程脚本执行累计；首屏取稳定后采样，开手册取点击前后同页差值），并附 `TaskDuration`、`JSHeapUsedSize`；
  2. 生成的手册数据模块内置 `performance.mark/measure('handbook-data-eval')`，只包裹 700 条规则字面量求值——直接显示同一模块在 lazy 版于打开时、bundle-all 版于首屏被求值；
  3. 页面打点 `lab-entry-to-first-render` 与 `manual-open-total`（后者含 chunk 加载 + 数据求值 + 700 张卡片渲染）。
- 毫秒级耗时随机器负载波动，**字节数、chunk 分包结构、请求有无、功能断言是确定性结论**；报告每次 `npm run measure` 都会按当时环境重写。
- 测量使用全新 BrowserContext、无缓存；故障场景在同一优化版服务器上通过控制端点切换，不修改任何源码或构建产物。

## 故障注入契约

| 端点 | 行为 |
| --- | --- |
| `POST /__fault/on` | 开启故障：生产服务器对 `/assets/manual-*.js` 返回 404 + `Cache-Control: no-store`；dev 中间件对 `/src/manual/` 请求返回 404 |
| `POST /__fault/off` | 关闭故障，资源恢复 |
| `GET /__fault/state` | 返回 `{ "fault": boolean }` |

页面故障条按钮与测量脚本都调用同一契约；`FAULT_INIT=on node scripts/serve-dist.mjs dist 4180` 可让服务器启动即处于故障态。

## 重新生成手册数据

手册是为了让「整本手册」的体量差异真实可测而生成的确定性假数据（15 个量纲、700 条两两换算规则，含公式、代入示例、说明、复核提示、规程编号）。
修改 `scripts/generate-handbook.mjs` 后执行 `npm run gen:manual`，再 `npm run build:all`。生成结果已提交在 `src/manual/handbook-data.ts`，正常构建不依赖生成步骤。
