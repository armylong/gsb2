# 首屏包预算门槛（Vite 样例 + 可本地重放的检查器）

只统计整个产物目录的大小，分不清「首页那条改动」和「只在工具页用的代码」。
本项目用 Vite 搭了一个最小多页应用，并实现一套按入口算的首屏预算检查：

- 按**路由入口**分别算首屏预算、按**第一次交互**算增量预算
- 同一条访问里的共用资源只计一次（静态图去重 + 浏览器真实缓存双重保证）
- 超限时列出每个实际参与的资源、gzip 压缩大小、原始大小和引入入口
- 静态目录里没被任何访问命中的文件，再大也不影响门槛
- 两个独立引擎交叉验证：**构建依赖图**（快、CI 友好）与**真实 Chrome 实测**（可信），
  并自动对账，出现差异时指出是哪一边多算

## 快速开始

```bash
npm install
npm run build        # 生成夹具 + 生产构建到 dist/
npm run check        # 双引擎检查，通过时退出码 0
npm run selftest     # 一键重放全部场景（含失败例、孤儿膨胀、对账演练）
```

Chrome 实测引擎用 `puppeteer-core` 驱动系统 Chrome，不会额外下载 Chromium。
找不到 Chrome 时设置 `CHROME_PATH` 环境变量，或用 `npm run check:static` 只跑静态引擎。

## 目录结构

```
index.html                     唯一 HTML 入口
src/
  main.js                      入口脚本
  router.js                    hash 路由，页面用动态 import() 懒加载
  pages/home.js                首页：静态 import DetailPanel（提前加载）
  pages/tools.js               工具页：动态 import DetailPanel（按需加载，对照组）
  components/DetailPanel.js    「点明细才用」的组件
  shared/common.js             两页共用模块（拆成共享 chunk）
  gen/                         构建期生成的路由专属夹具（gitignore）
public/gen/                    无人引用的孤儿文件（gitignore）
scripts/gen-fixtures.js        夹具生成器，FAIL=1 产出膨胀版
check/
  budgets.json                 预算配置（正常版，按路由独立门槛）
  budgets.fail.json            失败例配置（指向 dist-fail）
  budgets.schema.json          配置的 JSON Schema
  run-check.js                 检查入口
  selftest.sh                  6 步可重放自检
  lib/
    static-graph.js            引擎一：Vite manifest 依赖闭包
    chrome-runner.js           引擎二：puppeteer-core 驱动真实 Chrome
    static-server.js           带 gzip 协商的本地静态服务器
    evaluator.js               预算评估、超限资源清单、孤儿识别
    diff.js                    双引擎对账与差异归因
    sizes.js                   gzip 大小与产物尺寸表
```

## 样例应用：怎么做出「明细提前加载」的构建

`DetailPanel` 是用户点「查看明细」才需要的组件，但两个页面的引入方式不同：

- `src/pages/home.js` 用**静态 import**：Rollup 把它放进首页的静态依赖闭包，
  构建后首页一打开就会下载 `DetailPanel-[hash].js`，点击只是 `display` 切换，**交互增量为 0**
- `src/pages/tools.js` 用**动态 `import()`**：组件单独成 chunk，点击时才发请求，
  产生真实的交互增量（本样例约 0.8 KB gzip）

跑一次检查就能在报告里看到这个区别：home 首屏资源清单包含 DetailPanel，
tools 首屏不含、点击后才出现。

## 预算口径

- 计量基准是**上线传输字节**：js/css/html/svg/json 按 gzip level 6 压缩后大小，
  其余类型按原始大小。夹具用确定性伪随机文本填充，避免重复字符被 gzip 压没而失真。
- **首屏闭包**（静态引擎）：`index.html` 直接引用（含 favicon、入口脚本、CSS）
  ＋ 入口 chunk 静态 imports 闭包 ＋ 路由 chunk 静态 imports 闭包；动态 import 停在边界外。
- **交互增量**：配置声明的动态入口及其静态闭包，**减去该路由首屏已计入的文件**。
  这就是「共用资源同一条访问只记一次」：共享 chunk 若首屏已下载，交互阶段不再计费；
  Chrome 引擎里它命中浏览器缓存、根本不发请求，两个引擎结论天然一致。
- 每条路由独立配置 `firstScreenKb` / `interactionKb`，互不影响。

## 配置说明（`check/budgets.json`）

```jsonc
{
  "distDir": "dist",
  "routes": [
    {
      "id": "home",                 // 报告里的路由标识
      "path": "/home",              // hash 路由，Chrome 实测访问 /#/home
      "manifestKey": "src/pages/home.js",  // Vite manifest 里的路由入口 key
      "budgets": { "firstScreenKb": 70, "interactionKb": 5 }
    }
  ],
  "interactions": [
    {
      "id": "open-detail",
      "route": "home",
      "manifestKey": "src/components/DetailPanel.js", // 动态 import 目标
      "clickSelector": "#open-detail"                  // Chrome 点击选择器
    }
  ]
}
```

字段约束见 `check/budgets.schema.json`。

## 报告解读

### 通过（`npm run check`，退出码 0）

两个引擎各自给出每个路由的首屏/交互总量与门槛对比，随后是双引擎对账。
正常构建设下两引擎资源集合与压缩大小完全一致。

「未被任何访问命中的产物」一节列出孤儿文件——它们不参与任何预算，
这正是需求里「静态目录里没访问到的文件变大，门槛仍通过」的落点。

### 失败（`npm run build:fail && npm run check:fail`，退出码 1）

`FAIL=1` 会把首页专属夹具从 60KB 膨胀到 140KB（gzip 后约 105KB），
home 首屏从 ~49KB 涨到 ~110KB，超过 70KB 门槛。报告逐行列出：

```
- assets/gen-home-extra-xxx.js  105.39 KB（原始 140.10 KB）
  引入: src/pages/home.js -> 共享 chunk: gen-home-extra
```

包含资源路径、压缩大小、原始大小、完整引入链；tools 路由不受影响（独立门槛生效）。
复现完跑 `npm run build:normal` 恢复正常夹具与 dist。

### 双引擎对账怎么归因

| 差异 | 含义 | 典型原因 |
| --- | --- | --- |
| `[静态多算]` | manifest 闭包含、Chrome 没请求 | 依赖图声称必达但浏览器有缓存/加载策略差异，或图里有脏边 |
| `[Chrome 多算]` | 浏览器请求了、静态闭包没覆盖 | 资源在 manifest 之外（public 直出、favicon、运行时拼 URL），静态漏算 |
| `[大小不一致]` | 同资源两引擎压缩字节不同 | gzip 口径或响应头差异，报告会注明哪边更大、差多少 |

`npm run selftest` 的第 6 步会人为篡改 manifest 制造「静态多算」，证明归因有效。

## 自检脚本（6 步，全部可本地重放）

| 步骤 | 场景 | 断言 |
| --- | --- | --- |
| 1 | 正常构建 | 检查退出码 0 |
| 2 | 孤儿文件膨胀到 160KB | 门槛仍通过，且孤儿只出现在未访问清单 |
| 3 | FAIL=1 膨胀构建 | 退出码 1，报告点名超限资源及引入入口 |
| 4 | 同上 | 仅 home 超限，tools 与交互增量不受影响 |
| 5 | 正常构建 | 两引擎完全一致；DetailPanel 首页提前加载、交互增量为 0 |
| 6 | 篡改 manifest | 对账准确识别「静态多算」并点名资源 |

每次检查还会在 `check/reports/` 落一份带时间戳的 JSON 报告，便于 CI 归档与事后比对。

## 设计取舍

- **为什么保留两个引擎而不是只信 Chrome**：静态引擎毫秒级、无浏览器依赖，适合 CI 每次跑；
  Chrome 引擎慢但反映真实网络与缓存，用来兜底和校准。两者不一致时以对账报告暴露问题，
  而不是静默选一个。
- **为什么 gzip 大小由本地静态服务器真实协商**：`response.buffer()` 会自动解压，
  拿不到传输字节；服务器在响应头 `X-Transfer-Bytes` 里给出真实压缩字节，
  与静态引擎 `zlib.gzip`（同为 level 6）口径对齐。
- **为什么用 hash 路由**：产物是纯静态文件，hash 路由不需要服务端 rewrite 配合，
  本地最小静态服务器即可完整复现访问路径。
