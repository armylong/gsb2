# 秦岭植物志 · 静态站双挂载发布样例与按需资源浏览器检查器

一份可直接用于交付前自检的植物志静态站样例。它复现并修复了那个典型事故：

> 站点在办公室根目录下首页一切正常；部署到档案网站的一层子目录后，首页看起来仍正常，
> 但一点「图解」就出现「找不到文件」——因为**按需加载的脚本/样式/数据用了硬编码的站点根绝对路径**
> （`/assets/...`），请求越过了子目录前缀。

本仓库提供：同一套源码的**根目录**与**指定子目录**两种生产构建、一个**故意损坏的发布样例**、
以及一个驱动**真实 Chromium** 跑遍首次访问 / 深链接刷新 / 功能交互的检查器，
产出带「完整请求地址 · 功能归属 · 是否通过」的报告与故障路径诊断。

## 五条需求的对应实现

| 需求 | 实现 |
|---|---|
| 1. 首页、可收藏的分类深链接、分类里单独打开的例图/测量工具 | 首页 `index.html`；分类深链接 `categories/<slug>/`（4 类 × 3 标本）；每个标本有「查看图解」「测量工具」浮层，以及可单独打开、可收藏、可刷新的 `categories/<slug>/diagram.html?spec=…` 与 `measure.html?spec=…` |
| 2. 同一源码在根目录和指定子目录启动生产产物，导航/返回可用 | `scripts/build.mjs --base=/` 与 `--base=/flora/` 产出 `dist/root`、`dist/sub`；`scripts/serve.mjs` 支持 `--mount /前缀`；导航、面包屑、独立页返回链接、浏览器后退均在浏览器场景中实测 |
| 3. 故意坏掉的发布样例，检查能说明哪条访问路径把包请求到错误位置 | `samples/broken-release/`（由同一源码按 `/archive/flora/` 构建后注入 2 处硬编码 `/assets/js/*.js`）；检查器捕获 `…:8790/assets/js/diagram.js → 404`，并生成 `reports/broken-diagnosis.md` 证据链 |
| 4. 好版本校对按需脚本、工具样式、辅助数据，深链接刷新也能找到 | 14 项资源校对清单（`diagram.js`、`diagram.css`、`diagram-art.css`、`tool.css`、`diagram-render.js`、`diagrams.json`、`measure-presets.json`、`flora.json`、两个独立页入口等）；G4/G6 场景对独立深链接做 `goto + reload` 后逐项核对 |
| 5. 真实浏览器跑两种挂载的首次访问与交互，报告含完整地址/归属/通过 | `scripts/check.mjs`（Playwright + Chromium 159）对 3 个独立挂载目标跑 19 个场景、304 条请求记录；`reports/resource-report.md` / `.json` 与 `reports/shots/*.png` |

## 快速开始

```bash
npm install        # 安装 playwright（本机已缓存匹配的 Chromium；缺失时检查器会回退系统 Chrome）
npm run verify     # 一键：构建两种产物 → 生成损坏样例 → 启动 3 个挂载服务 → 浏览器检查 → 写报告
```

`npm run verify` 退出码为 0 当且仅当：两个好版本目标全部场景通过、且损坏样例的两条错误路径被成功定位诊断。
当前仓库内已附带一次成功运行的报告（见 [`reports/`](reports/)）。

> 全程约 10–30 秒（本机本地服务）。检查器只访问 `127.0.0.1` 的三个本地端口。

## 常用命令

```bash
# 构建（不带参数 = 同时构建 dist/root(base=/) 与 dist/sub(base=/flora/)）
npm run build
npm run build:root
npm run build:sub

# 生成故意损坏样例 samples/broken-release（base=/archive/flora/ + 路径故障注入）
npm run make:broken

# 分别手动启动某个产物（生产形态的静态服务器）
npm run serve:root          # http://127.0.0.1:8788/                 ← dist/root，根挂载
npm run serve:sub           # http://127.0.0.1:8789/flora/           ← dist/sub，子目录挂载
npm run serve:broken        # http://127.0.0.1:8790/archive/flora/   ← 损坏样例

# 一条命令同时起三个样例，方便人工点击核对（Ctrl-C 全停）
npm run serve:all

# 服务已启动时，单独跑浏览器检查并重新生成报告
npm run check

# 自定义任意一层子目录（例如档案站的 /archives/qinling-flora/）
node scripts/build.mjs --base=/archives/qinling-flora/ --out=dist/qinling
node scripts/serve.mjs dist/qinling --mount /archives/qinling --port 8792
```

`serve.mjs` 是零依赖 Node 静态服务器：目录自动映射 `index.html`、按扩展名给 MIME（ESM 脚本为
`text/javascript`）、防路径穿越；**只服务 `--mount` 前缀之下的路径**，前缀之外一律 404——
这让损坏样例里硬编码的根路径请求能真实复现「没找到文件」。

## 三个检查目标与场景

| 目标 | 服务 | 挂载前缀 | 场景 |
|---|---|---|---|
| `good-root` | `127.0.0.1:8788` | `/` | G1 首页首访 → G2 蕨类深链接直达+刷新 → G3 图解按需加载+标注交互 → G4 例图独立页刷新+返回 → G5 测量工具真实鼠标两点测距+比例尺切换+清除 → G6 测量独立页刷新 → G7 跨分类导航/兰科深链接/浏览器后退 |
| `good-sub` | `127.0.0.1:8789` | `/flora/` | 同上 7 个场景，所有 URL 必须带 `/flora/` 前缀 |
| `broken-sub` | `127.0.0.1:8790` | `/archive/flora/` | B1/B2 证明首页与分类深链接正常；B3/B4 点击图解/测量，捕获错误根路径 404 并对照探活正确地址 200；B5 对照未被注入的独立页路径仍可用 |

每个场景记录断言明细与截图；每条请求记录：序号、方法、**完整 URL**、路径、资源类型、
**归属功能**（图解 / 测量工具 / 图解测量共享 / 站点框架 / 植物例图 / 页面导航）、资源角色、
HTTP 状态（含缓存标记）、挂载前缀是否正确、最终是否通过。结构化全量数据在
[`reports/resource-report.json`](reports/resource-report.json)，适合二次分析或接入 CI。

### 报告怎么读

- [`reports/resource-report.md`](reports/resource-report.md)：总览结论、14 项按需资源校对清单、
  每场景断言、截图与**逐请求明细表**。
- [`reports/broken-diagnosis.md`](reports/broken-diagnosis.md)：损坏样例的完整访问路径链
  （深链接 → 点击按钮 → app.js 算出的错误地址 → 完整请求 → 404 → 面板报错 → 正确地址对照 200）、
  故障注入记录表、浏览器控制台证据与修复约定。
- `reports/shots/`：19 张关键状态截图（首页、分类、图解展开、测距结果、独立页、损坏报错面板等）。

判定口径：请求成功（2xx/3xx 或缓存）**且** URL 路径以目标 `base` 前缀开头才算通过。
子目录挂载下，缺少前缀的请求即使在源根上碰巧存在同名资源也判 ❌。
浏览器合并重复图片请求产生的 `net::ERR_ABORTED`（同名 URL 另有 2xx）标 ⚠️ 不计失败，但保留在表中。

## 为什么双挂载不会再坏

路径真相只有一个：构建时把 `--base` 写进每个页面的
`<script>window.FLORA_BASE = "…"</script>` 与所有 HTML 链接前缀；运行时
[`src/assets/js/base.js`](src/assets/js/base.js) 的 `asset('assets/...')` 统一拼接。
所有按需资源都走它：

- 动态脚本：`await import(asset('assets/js/diagram.js'))`（见 `app.js` / `diagram-page.js` / `measure-page.js`）
- 按需样式：`injectCss(asset('assets/css/diagram.css'))`、`tool.css`、共享的 `diagram-art.css`
- 辅助数据：`fetch(asset('assets/data/diagrams.json'))`、`measure-presets.json`、`flora.json`
- 例图：`<img src="${asset(category.illustration)}">`

模块之间的相对导入（`./base.js`、`./diagram-render.js`）天然随模块 URL 解析，子目录安全。
**唯一被禁止的写法**是硬编码 `"/assets/..."`——损坏样例正是故意这么写的。

## 目录结构

```
repo/
├── src/
│   ├── data/                 # flora.json（分类/标本）、diagrams.json（图解标注）、measure-presets.json（比例尺）
│   ├── assets/
│   │   ├── css/              # base.css 首屏；diagram.css / diagram-art.css / tool.css 按需
│   │   ├── js/                # base.js 基路径运行时；app.js 导航+按需加载器；
│   │                          # diagram.js / measure.js 功能模块；diagram-render.js 共享绘图；
│   │                          # diagram-page.js / measure-page.js 独立深链接入口
│   │   └── img/               # 4 张手写分类 SVG 例图
│   └── pages/                # home.html / category.html / feature.html 模板（{{BASE}} 等占位符）
├── scripts/
│   ├── build.mjs             # 参数化构建（可被 verify import）
│   ├── serve.mjs             # 单产物静态服务器（--mount / --port）
│   ├── serve-all.mjs         # 同时起三个样例服务
│   ├── make-broken.mjs       # 生成故意损坏样例并写入 FAULT-INJECTION.json
│   ├── check.mjs             # Playwright 场景检查器 + 请求归因（可独立运行）
│   ├── report.mjs             # Markdown/JSON/诊断报告渲染
│   └── verify.mjs            # 一键编排：构建→损坏样例→服务→检查→报告→退出码
├── dist/                     # 构建产物（gitignore）：root/ 与 sub/
├── samples/broken-release/   # 故意损坏的发布样例（含 BROKEN-WHAT-IS-WRONG.md、FAULT-INJECTION.json）
└── reports/                   # 检查报告与截图（随仓库附带一次成功运行的证据）
```

## 部署到真实档案网站

1. 确定档案站给植物志分配的子目录，例如 `https://archive.example.org/herbarium/flora/`。
2. 用该前缀构建：`node scripts/build.mjs --base=/herbarium/flora/ --out=dist/flora`。
3. 把 `dist/flora/` 的**内容**上传到站点的 `herbarium/flora/` 目录（保持 `assets/` 相对结构）。
4. 确认静态服务器对目录 URL 提供 `index.html`（Apache `DirectoryIndex`、Nginx `index`、
   多数对象存储/静态托管默认支持）；本样例的深链接使用目录形式 `categories/fern/`。
   若托管环境不支持目录索引，可把导航改为 `categories/<slug>/index.html` 显式地址。
5. 交付前在本机用 `node scripts/serve.mjs dist/flora --mount /herbarium/flora` 起服务，
   并把 `scripts/check.mjs` 顶部 `DEFAULT_TARGETS` 换成对应地址后运行 `npm run check`
   （或直接参照 `scripts/verify.mjs` 的编排改端口/目录）。

## 环境说明

- Node.js ≥ 18（开发于 Node 22）；仅依赖 `playwright`（devDependency）。
- 浏览器优先使用 Playwright 缓存的 Chromium（本机版本 159.0.8154.6）；启动失败时自动回退
  系统安装的 Google Chrome（`channel: 'chrome'`）。如两者都没有：`npx playwright install chromium`。
- 所有脚本均为原生 ESM，无打包步骤；产物保持可读的原生 ES 模块，便于人工核对路径。
