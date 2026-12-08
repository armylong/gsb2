# 天气预警说明页 · 首屏激活开销实验

同一个暴雨橙色预警说明页，做两版 React 实现，用来定位“**正文已经出来、但风险解释按钮还没响应**”这段时间到底花在哪。

## 两版差异

| | 对照版 `pages/eager/` | 延迟版 `pages/lazy/` |
|---|---|---|
| 正文 | 构建时预渲染进 HTML，打开即见 | 同一份预渲染 HTML，两版标记逐字节一致 |
| 交互块代码 | React + ReactDOM + RiskIsland 全部在首屏入口链 | 入口仅 ~2 KiB；交互块独立成动态 chunk，点击/深链时才下载 |
| 首屏 JS（未 gzip） | **226.7 KiB** | **2.64 KiB** |
| 点击后追加加载 | — | 223 KiB（island 链，含 React） |
| 最早点击处理 | 注水前点击丢失，必须等全量注水 | 内联排队脚本先记下意图，chunk 加载注水后兑现，只展开一次 |

## 关键设计

- **可收藏段落定位**：每个 `<section>` 有稳定 id（`#sec-overview`、`#sec-risk`、`#sec-thresholds` …）；展开交互块时用 `history.replaceState` 写入 `#sec-risk`，不污染历史栈。
- **点击意图排队**（`public/inline-queue.js`）：零依赖内联脚本，在模块 JS 下载前就挂上监听，只记录点击/深链意图与时间戳，不改 DOM，避免与 React 注水竞争；按钮置 `aria-busy`。
- **注水兑现**（`src/shared/RiskIsland.jsx`）：effect 里读取队列，有点击或 hash 即展开并把焦点还给按钮，随后清空队列，保证只展开一次。
- **bfcache / 深链**：`pageshow` 与 `hashchange` 校正展开态和焦点；切走返回时 React 堆状态保留，深链首屏直接展开并落焦。

## 运行

```bash
npm install
npm run build          # vite build + 预渲染 + 产物体积报告
npm run measure        # Playwright + CDP：4x CPU 降速 + Fast 4G，复现最早点击
npm run verify:bfcache # 真实 bfcache 验证（headed，不能挂 CDP）
npm run screenshot     # 同档降速下“等待中 / 已展开”两张截图
```

测量条件与结果写入 `measurements/`：

- `bundle-report.json`：每个 chunk 的原始/gzip 体积与两条首屏加载链
- `timing-report.json`：FCP、点击时刻、展开时刻、注水标记、解析事件、深链功能验证
- `bfcache-report.json`：bfcache 堆恢复后的展开态、hash、焦点
- `measure-run.log`：测量控制台摘要

> bfcache 有两个环境前提：Playwright 默认带 `--disable-back-forward-cache` 要显式忽略，
> 且 headless Chrome 以 `masked` 原因禁用 bfcache，所以验证用 `headless:false`。
> 时序测量里挂了 CDP（`Network.enable` 本身也会禁 bfcache），故其中 bfcache 场景标记为跳过。

## 目录

```
pages/{eager,lazy}/index.html   两版 HTML 入口（构建后注入预渲染正文）
src/shared/                     预警内容、Article、RiskIsland、样式（两版共用）
src/eager/entry.jsx             对照版入口：首屏全量注水
src/lazy/entry.jsx              延迟版入口：轻量，按需 import island
src/lazy/island.jsx             交互块动态 chunk
public/inline-queue.js          首屏点击排队脚本
scripts/prerender.mjs           react-dom/server 预渲染
scripts/bundle-report.mjs       构建产物体质核算
scripts/measure.mjs             真实浏览器降速测量
```
