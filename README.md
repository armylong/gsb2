# Vite 拆包账本

一套虚构的桥梁养护资料站（首页 / 材料说明 / 巡检图解），加上一套用真实 Chrome 请求记录做依据的
**拆包账本**：回答“某个包到底是被哪里带进来的”，并对照磁盘上的产物与本次实际下载。

![账本总览](ledger/public/preview-ledger.jpg)

## 一分钟上手

```bash
npm install
npm run refresh     # 构建坏/好两套产物 → Chrome 捕获 5 条访问路径 → 生成账本数据 → 自检
npm run ledger      # 打开 http://127.0.0.1:4180/
```

`npm run refresh` 需要本机安装 Google Chrome。捕获通过 Chrome DevTools Protocol 逐条记录
`Network.requestWillBeSent` / `responseReceived` / `loadingFinished`，并用 `Network.getResponseBody`
记录响应体 SHA-256；捕获服务器与常见 CDN 一样对文本资源启用 gzip，账本里的“传输”就是这条记录的
`content-length`（gzip 后字节），与磁盘上的未压缩字节、源码展开字节分列显示。所有证据落在
`captures/`，账本只读这些记录。

## 样例里能遇上的三种情况

| 情况 | 例子 | 在账本里怎么看 |
|---|---|---|
| 静态共用包 | `format-core-*.js`（3 个入口）、`bridge-svg-*.js`、`settlement-*.js` | “构建报表说的‘共用’”一节；访问行里的「静态」链 |
| 点图解才取 | `atlas-table` / `atlas-verify` / `station-graph` / `inspection-rows` / `atlas-legend` | 「按需」链 + 点击触发点 + 点击后阶段条 |
| 同名模块重复进产物 | `list.js` 同时打进首页、材料说明、巡检图解三个入口包 | “同名模块被打进不同入口”一节 |

## 账本的五个能力

1. **入口与访问路径可选**：`构建产物 → 入口 → 访问路径`。入口是首页 / 材料说明 / 巡检图解，
   每条入口下有“仅打开 / 点击后”的路径；每条路径都有自己独立的捕获记录。
2. **依赖依据**：每行的「依赖依据」列是从入口到该资源的链路。静态包沿 `import` 链回溯到入口包；
   按需包标出源码里真实的 `dynamic import` 调用点（`文件:行`）和触发它的按钮，点开还会给出这一步做什么。
   同一行同时给出「已下载 / 仅磁盘」和磁盘字节——**磁盘上有 ≠ 这次下载了**。
3. **传输成本只记一份**：同一路径在一次访问中被多处引用，只计一次网络传输，行内标注
   `N 处引用 · 1 次请求`。传输大小（网络实际字节）与展开大小（源码未压缩字节）分两列；
   概览还给一个对照值：若按引用重复计费会是多少。
4. **两次产物比较**：先按“模块集合 + 代码哈希”认内容，文件名变了也能配成同一组（`改名`）；
   真正的**新增依赖**列在模块级清单里，并标出触发它的入口与调用点。源码层的
   `src/shared/format.js → src/shared/format-core.js` 纯改名会被单独识别、不计新增。
5. **坏构建与修好构建 + Chrome 证据**：坏构建缺图集校验、路线端点写错，**首页正常、点开图解后报
   `Cannot read properties of undefined (reading 'y')`**。证据页把“首页结果”和“点开图解后的结果”
   分成两段各看一次，附截图、请求时间线（点击处有分隔线）与可直接重放的请求记录。

## 坏构建是怎么来的

不是运行时开关。`scenario/variants.mjs` 从同一份源码派生出坏构建的源码文本
（去掉校验块、把 `K14+240` 写成 `K14:240`、去掉点位图的端点保护），
`tools/build-scenarios.mjs` 把两份源码分别落到 `.work/broken/` 与 `.work/fixed/` 再各自构建。
修好构建同时把共享格式化模块改名，用来验证比较逻辑。

## 目录

```
index.html / materials.html / guides.html   三个入口
src/pages/          页面入口（含按需 import 与点击触发）
src/shared/         共用模块（utils、CSS、SVG、格式化）
src/assets/         业务数据与按需模块（含三份同名 list.js）
scenario/           坏/好构建的源码派生规则与动态触发点清单
tools/              构建、捕获、预览、自检、本地服务
builds/<variant>/   构建元数据 + 可被 Chrome 加载的静态站点
captures/<variant>-<path>.json / .jpg   一次访问的请求证据与截图
ledger/             账本前端（public/）与分析脚本、生成的 ledger-data.json
```

## 其他命令

```bash
npm run build:scenarios   # 只重建两套产物
npm run capture           # 只重跑 Chrome 捕获
npm run analyze           # 只重算账本数据
npm run verify            # 对账本数据断言 5 条要求（148 项）
node tools/preview.mjs    # 重新生成 README 预览图
node tools/serve-build.mjs fixed 4188   # 单独起修好构建，便于用浏览器 DevTools 复核
```
