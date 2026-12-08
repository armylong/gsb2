# 纸桥承压示范 · 本地可测样例

一个零构建的原生 ES Module 静态站：先看纸桥承压的**静态说明**，再任选两个**结构不同的压重动画**。
样例的重点不是动画本身，而是把「首次点击才启动动画」与「低配机器首次点击出现长空白」之间的取舍，
做成可以在真实浏览器里反复测量的本地工程。

## 运行

```bash
npm install          # 仅安装 Playwright（浏览器内核用本机已有的缓存）
npm start            # http://localhost:8127 ，零依赖 Node 静态服务器
# 模拟慢网（观察首交互空白）：
node tools/server.cjs --port 8127 --latency js=400:svg=800
```

打开 <http://localhost:8127/>：

- `#/` 静态说明页（首屏，不含任何动画分包）
- `#/demo/flat` 平板纸桥（无筋，薄板积分模型）
- `#/demo/corrugated` 瓦楞纸桥（拱形加强，折面单元 + 拱推力迭代）
- 两个 demo 均支持 **开始加压 / 暂停 / 复位 / 返回说明**，且必须点一次才启动动画
- 顶栏可切换预载策略、手动模拟「减弱动态效果」，右上角「加载核对面板」可核对加载范围、资源字节与事件流

## 三种加载策略（取舍两端都可量化）

| 策略 | 行为 | 冷开代价 | 首次点击 |
|---|---|---|---|
| `on-demand` 按需（基线） | 点击才拉动画分包与材料图 | 最小 | 等待最长 |
| `eager` 即时预载 | 说明页挂载后立即准备两个动画 | 冷开即多付两个分包的全部字节 | 范围加载 0ms |
| `idle` 空闲预载 | `requestIdleCallback`（2s 兜底）等日常浏览空闲再准备 | 同 eager，但不抢首屏主线程 | 空闲已过则 0ms，未到则仍等待 |

额外消耗不凭感觉：调试面板的资源表、页脚的预载计数、以及 `results/` 里的测试 JSON/Markdown 都能查到
每条资源的传输字节与每次预载的 `extraBytes`。也可用 URL 参数固定策略做隔离测试：
`?strategy=eager|idle|on-demand`、`?motion=reduced`。

## 关键工程设计

- **声明式加载范围**：`js/manifest.js` 声明每个路由的 chunk 与本地材料图；动态 `import()` 分包，
  说明页与两个动画的加载范围互不重叠，直链刷新只取该路由声明的资源（测试有断言）。
- **竞向保护，过期初始化不接管界面**：每次 hash 导航领取递增 token 并创建 `AbortController`；
  分包加载完成后若 token 已过期，结果直接丢弃（`navigate:stale-drop`），旧导航的材料图下载会被 abort。
  快速互切专项测试在 450ms 延迟服务器上制造确定性竞态，断言被丢弃的导航从未 commit、界面始终归属最后一次导航。
- **减弱动态效果仍看得到关键阶段**：系统 `prefers-reduced-motion: reduce` 或手动勾选后，
  连续 rAF 动画替换为四个关键阶段定格（空载→弹性加载→接近临界→失稳），可逐阶段跳转，播放按钮禁用。
- **帧等待分两个口径**：`avgDeltaMs`（rAF 帧间隔，反映掉帧）与 `avgWorkMs`（每帧实际计算+绘制耗时，
  CPU 降速时单调上升）。两个 demo 的逐帧结构计算量刻意做成结构性差异，便于横向比较。

## 真实浏览器测试

```bash
npm test                 # 完整矩阵：Chromium/Firefox/WebKit × 快/慢/极慢CPU × 动效开关 × 三策略
npm run test:quick       # 冒烟：Chromium × 快/慢 CPU × 三策略
node tools/screenshot.mjs # 输出说明页/两动画/减弱动效截图到 results/shots/
```

测试运行器会自动起主服务器（8127）与竞态专用延迟服务器（8128），每次都是全新浏览器上下文 +
`Cache-Control: no-store`，保证冷开真实回源。测量与断言覆盖：

1. **冷开**：三策略的传输字节、资源数、动画分包是否在冷开下载（eager/idle 必须大于 on-demand）
2. **首次交互**：点击 → 路由 commit 的墙钟等待、分包范围加载耗时、点击新增字节
3. **帧等待**：慢/极慢 CPU（Chromium CDP 4×/6× 节流）的逐帧耗时必须 ≥ 快 CPU；瓦楞桥成本高于平板桥；长帧数
4. **关动效路**：四个阶段定格可见、可直达失稳阶段、连续播放禁用
5. **快速互切**：过期初始化被守卫拦截且从未 commit，界面归属最后一次导航（正反两个方向）
6. **直链**：`#/demo/flat`、`#/demo/corrugated` 各只加载 MANIFEST 声明范围，不泄漏另一个 demo 的分包

每次运行在 `results/` 生成带时间戳的 JSON（全量原始指标）与 Markdown（汇总表 + 全部断言清单）。

## 目录

```
index.html              单页外壳（顶栏、视图挂载点、调试面板）
css/styles.css
js/
  main.js               入口、控件接线、调试面板、window.__PAPER_BRIDGE__ 测试探针
  manifest.js           路由 → chunk/材料图 的加载范围声明
  loader.js             竞向 token、模块/材料图缓存、AbortController、预载原语
  router.js             hash 路由，过期结果丢弃（stale-drop）
  preload.js            eager / idle / on-demand 三策略
  settings.js           策略与减弱动效设置（localStorage + URL 参数 + 系统偏好）
  telemetry.js          事件流、资源计时、帧采样器（deltaMs + workMs）
  views/                intro / loading / error / demo-view 四个视图
  demos/
    engine.js           rAF 引擎（连续模式 + 减弱动效阶段定格）
    draw-common.js      支座/砝码/HUD/纸面纹理绘制（材料图缺失有矢量兜底）
    flat.js             平板纸桥：挠度物理 + 薄板逐段弯矩积分
    corrugated.js       瓦楞拱桥：拱推力迭代 + 折面单元计算 + 应力分流示意
assets/                 5 个自绘本地 SVG（纹理、瓦楞、砝码、两张缩略图）
tools/
  server.cjs            零依赖静态服务器，可按扩展名注入延迟
  run-tests.mjs         Playwright 矩阵测试，产出 results/
  screenshot.mjs        验收截图
```
