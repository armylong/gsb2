# 光谱实验台 · 滚动颜色条与故障说明抽屉（性能剖析 + 拆包对照）

一个本地运行的光谱实验说明页：用**确定性生成信号**驱动实时滚动的光谱瀑布颜色条；页面可打开「故障说明」抽屉，包含**短稿（值班速查）**与**较长图文（完整手册，8 章 / 10 张同源 SVG 图 / 台账表格）**两种文稿，均可滚动、调速、关闭，并支持 `#fault=short|long` 深链直达。

仓库同时交付一个**基线对照版**（复现「抽屉越长、旁边动画越掉帧」的布局扩散问题）和一个**优化版**（把抽屉展开时被迫重算/重画的区域缩到抽屉子树与新列），并用**真实 Google Chrome 159 + CDP** 采集请求瀑布、Paint 绘制区域、rAF 长帧与 Trace，所有结论记录在 `evidence/records/` 与 [`report/性能剖析报告.md`](report/性能剖析报告.md)。

## 快速开始

```bash
npm install        # 仅两个开发依赖：vite（构建/拆包）、pngjs（对齐像素 diff）
npm run build      # 产出 dist/optimized 与 dist/baseline 两份真实构建
npm run serve      # 静态服务器 http://127.0.0.1:4187
```

打开：

- 优化版：<http://127.0.0.1:4187/optimized/>
- 基线对照版：<http://127.0.0.1:4187/baseline/baseline.html>
- 短稿直达：<http://127.0.0.1:4187/optimized/#fault=short>
- 长稿直达：<http://127.0.0.1:4187/optimized/#fault=long>

也可以 `npm run dev` 跑 Vite 开发服务器（默认入口即优化版 `index.html`；基线页为 `/baseline.html`）。

页面操作：右上角两个按钮打开短稿/长图文；抽屉内 Tab 切换；短稿正文有「跳转长图文」链接；速度滑块 0.25×–3×；暂停/继续；`Esc`、右上角 ×、点击遮罩关闭；抽屉独立滚动。

## 一条命令复现全部证据

```bash
npm run evidence
```

它依次执行：`vite build`（两变体）→ `node scripts/verify-alignment.mjs`（同 Chrome 会话对齐校验）→ `node scripts/collect-evidence.mjs`（CDP 瀑布/长帧/Trace/绘制区域/生命周期/深链）→ `node scripts/build-report.mjs`（生成报告）。

也可以分步：

```bash
npm run align      # 对齐验证 → evidence/records/alignment.json + evidence/shots/align-*.png
npm run profile    # 证据采集 → evidence/records/*.json、evidence/shots/*.png、tmp/traces/*.json
npm run report     # 由记录重新生成 report/性能剖析报告.md
```

采集脚本会自动找到系统安装的 Google Chrome（macOS 路径 `/Applications/Google Chrome.app`），使用独立 `--user-data-dir` 与固定调试端口，以 `--headless=new`、1440×900、DSF=1 启动；加 `--headed` 可改为有头模式。采集期间会跑多轮并发场景（原生速度长稿/短稿，以及 `Emulation.setCPUThrottlingRate(rate=10)` 的节流对照；倍率选 10 是因为实测 r8 在高负载机器上长帧复现有波动，r10 能稳定让基线出现 ≥50ms 长帧而优化版仍保持 60fps）。

## 需求与实现对照

| 要求 | 实现位置 | 证据 |
|---|---|---|
| 1. 生成信号动画；抽屉有短稿/长图文，可滚动、调速、关闭 | `src/core/signal.js`（种子 49445，5 漂移峰 + chirp + 固定干扰 + 三类周期故障签名）、`src/core/SpectrogramView.js`、`src/drawer/docs/short.js`、`long.js`、`figures.js` | 截图 `evidence/shots/initial-*.png`、`align-*.png`；功能断言在 `collection-summary.json` |
| 2. 动画与抽屉资源按使用阶段拆分，直达故障稿可用 | 优化版入口只静态依赖舞台；`src/drawer/drawer-loader.js` 动态加载外壳；`short/long/figures` 各自独立 chunk；`#fault=short|long` 启动即打开 | `evidence/records/waterfall.json`、`deeplink-optimized.json`、构建产物 `dist/optimized/assets/` |
| 3. 画面与抽屉滚动并发正确更新；重复打开不叠加任务 | 单例 `DrawerShell`（监听/绑定一次、文稿 Promise 缓存）；渲染器单一 rAF 循环；优化滚动策略 passive + rAF 合并 + 单帧标志 | `lifecycle-optimized.json`、`perf-*-long.json` 的 `samples/animationChanged`、单次滚动计数 |
| 4. 重现布局扩散对照；同尺寸同数据验证文字/边界/动画对齐 | `baseline.html` + `src/baseline/`（full 整幅重绘 + `scroll-strategies.js` 的 `baseline-thrash` 读写抖动 + 单包）；`verify-alignment.mjs` 双变体同帧哈希/几何/样式/文案/像素比对 | `evidence/records/alignment.json`、`evidence/shots/align-*.png`、`align-diff.png`、`align-side-by-side.png` |
| 5. 真实 Chrome 采集绘制区域与长帧；瀑布定位抽屉包加入时机；给出解释掉帧的记录 | `scripts/lib/cdp.mjs`（零依赖 CDP 客户端）、`scripts/lib/harness.mjs`、`scripts/lib/analyze-trace.mjs`、`collect-evidence.mjs` | `evidence/records/perf-*.json`、`throttled-comparison.json`、`paint-rects-*.png`、原始 Trace `tmp/traces/`、结论报告 |

## 两种变体的技术差异（对照的核心）

**基线版（故障复现，`src/baseline/` + `styles/baseline.css`）**

- 抽屉外壳、短稿、长图文、SVG 插图全部静态 import，打进唯一 `baseline-bundle.js`（首屏即包含全部抽屉资源）。
- 颜色条渲染器每一个 rAF 都把当前 240 列重建为一块 960×384 `ImageData` 并 `putImageData`（即使该帧没有新列）。
- 抽屉滚动回调对 8 个章节逐章执行 `getBoundingClientRect()` → 写 `width` 进度 → 读 `offsetTop/offsetHeight/offsetWidth`，构成经典读写交替的强制同步布局；监听器不做帧合并。
- 不使用 `contain` / `content-visibility` / 合成层隔离，长文档所有章节与 SVG 处于同一失效上下文。

**优化版（`src/main.js` + `styles/optimized.css`）**

- 阶段拆包：首屏入口只含信号与动画核心；抽屉外壳 chunk 与 `short/long/figures` chunk 在首次打开或深链时才 `import()`；重复打开复用控制器与缓存文稿，不重复请求。
- 颜色条增量渲染：列节拍到达时只光栅化新的 4px 列，旧画面一次整数像素 `drawImage` 左移，再局部 `putImageData`；画布独立合成层。
- 抽屉滚动：passive 监听 + 单 rAF 合并；先一次性读全部章节几何、再统一写 `transform: scaleX()` 与显现类（读/写分离，无每章强制布局）。
- 布局/绘制隔离：`.drawer{contain:layout paint}`、`.drawer__scroll{contain:layout paint}`、`.doc-section/.doc-figure{content-visibility:auto;contain-intrinsic-size:auto …}`；顶栏与舞台卡片也建立包含边界。
- 单例控制器：Chrome 绑定只发生一次，开合只切换 `data-open`/`aria-hidden` 与遮罩；Esc/遮罩/关闭按钮路径完整。

两版共享同一套 `src/styles/app.css` 几何与同一份信号/文案，HTML 骨架逐元素一致；`html[data-variant]` 只切换进度条驱动属性（基线 `width`、优化 `transform`）与优化隔离样式，不改变任何尺寸。

## 关键证据怎么读

- **请求瀑布**：`evidence/records/waterfall.json` 中 `optimizedInitial`（无抽屉包）、`optimizedShortNew`（点击后约 3.3s 出现 `drawer-loader/short/figures`）、`optimizedLongNew`（长稿包）、`baselineInitial`（单个 39.9KB bundle 含全部）；`deeplink-optimized.json` 显示 `#fault=short` 时抽屉包在导航后 36–65ms 的启动突发中加入、`long` 包不请求。
- **长帧与归因**：`perf-baseline-long-throttled-r10.json` 的 `frame.longFrameList` 与 `attribution`（每条 ≥50ms 帧对齐到同钟的颜色条重绘环与抽屉滚动处理环）、`trace.topLongSlices`、`trace.paintByNode`；汇总见 `throttled-comparison.json` 与报告第 6 节。节流是 Chrome DevTools 的标准 CPU 模拟（当前 ×10），用于在快速采集机上稳定复现低端机掉帧；未节流的原生对照在 `perf-*-long.json`，页面内计时环与 Trace 类别总量的对比表由 `scripts/build-report.mjs` 从最终记录生成（基线每帧整幅重绘、滚动读写抖动的耗时为优化版的数倍至数十倍）。
- **绘制区域**：Trace `Paint` 事件的 `args.data.clip`（8 点四边形）与 `nodeName` 聚合在 `trace.paintByNode`；`evidence/shots/paint-rects-{baseline,optimized}.png` 是 `Overlay.setShowPaintRects` 实时高亮截图。
- **对齐**：`alignment.json` 记录帧 120/300 两变体画布 FNV 哈希相同、~40 个元素盒模型零超差、边框样式零差异、全文 textContent 相同；像素 diff 仅在文字字形边缘（合成层子像素光栅），位移扫描确认无整层偏移。

## 目录结构

```
repo/
├── index.html                 # 优化版入口页面（共享外壳标记）
├── baseline.html              # 基线对照版入口（同构标记，换入口脚本）
├── vite.config.js             # VARIANT=optimized|baseline 双产物配置
├── package.json
├── src/
│   ├── core/signal.js         # 确定性信号、inferno LUT、网格几何、FNV
│   ├── core/SpectrogramView.js# full（基线）/ incremental（优化）两种同像素渲染
│   ├── ui/createStage.js      # 舞台控件、FPS、对齐快照钩子
│   ├── main.js                # 优化版入口 + 懒加载抽屉 + __lab/__app 调试面
│   ├── styles/app.css         # 两版共享视觉与几何
│   ├── styles/optimized.css   # 隔离/ containment / 合成层
│   ├── styles/baseline.css    # 基线（刻意不隔离）
│   ├── drawer/
│   │   ├── DrawerShell.js     # 单例抽屉外壳（开合/Tab/Esc/委托/缓存）
│   │   ├── scroll-strategies.js # baseline-thrash vs optimized-batched-transform
│   │   ├── drawer-loader.js   # 优化版异步抽屉入口（动态 chunk 目标）
│   │   └── docs/short.js long.js figures.js doc-helpers.js
│   └── baseline/
│       ├── baseline-main.js  # 基线入口
│       └── baseline-drawer.js# 静态装配全部文稿
├── scripts/
│   ├── lib/cdp.mjs            # 零依赖 CDP 客户端 + Chrome 启动
│   ├── lib/static-server.mjs   # dist 双产物静态服务器
│   ├── lib/harness.mjs        # 采集测试台/监测注入/点击/瀑布
│   ├── lib/analyze-trace.mjs  # Trace/帧/绘制区域/归因分析
│   ├── collect-evidence.mjs   # 需求 5 采集主脚本
│   ├── verify-alignment.mjs    # 需求 4 对齐验证
│   ├── build-report.mjs       # 记录 → 报告
│   └── smoke.mjs              # 链路冒烟（可选）
├── evidence/records/           # 结构化证据记录（提交物）
├── evidence/shots/            # 截图与 diff（提交物）
└── report/性能剖析报告.md       # 自动生成的结论报告
```

## 环境说明

- 开发与采集环境：macOS（Darwin）、Node v22（使用内置 `WebSocket`/`fetch`，CDP 客户端无第三方依赖）、Google Chrome 159、npm registry 可达；像素 diff 使用 `pngjs`，构建使用 Vite 6。
- 所有运行期大文件（`node_modules/`、`dist/`、`tmp/`、`*.log`）已在 `.gitignore`；`evidence/` 下的记录与截图是本次交付的证据，会保留在工作区。
- 采集脚本只启动自己的 Chrome 实例与临时 profile，结束时关闭浏览器、静态服务器并清理 profile；不会触碰系统中已打开的 Chrome。
