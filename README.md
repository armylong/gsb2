# 浮标数据录入样例：生产包代码覆盖率对照

一个只跑本地的浮标观测数据录入样例，用来回答一个问题：

> 构建报告里「看起来必用」的依赖和代码，打开第一页、填一条记录时到底跑到没有？
> 哪些是**实现里已经没走到**的（含无用死代码），哪些是**本来就该延后到第二入口**的（导入、批量复核）？

做法是把同一份业务源码装成两个生产包，用**真实 Chrome** 分别执行三段操作，再按 CDP 的
Precise Coverage 数据回查到**原始源文件 + 功能标记**，而不是回查到带 hash 的产物文件名。

## 两个版本

| 版本 | 入口装配 | 首屏载入 |
|---|---|---|
| `ref`（参考版） | `src/entry` 与 `src/secondary` 全部静态 `import` | 一级页 + 二级页代码全在首屏 chunk |
| `split`（拆分版） | 一级页静态载入，二级页走动态 `import()` | 首屏只有一级页；二级页在打开时下载 |

两版共用 `src/` 下完全相同的业务代码，差异只在 `vite.config.mjs` 里的 `virtual:buoy-loader`
如何装配入口，所以「普通录入行为一致」是结构上保证的，报告里还会用实际状态断言一次。

## 目录

```
src/
  main.js                启动路径：先挂一级页；?goto=secondary 才直接进二级页
  entry/index.js         一级页：单条录入 + 即时校验 + 失焦改值
  secondary/index.js     二级页壳：导入 / 复核两个面板
  secondary/import.js    CSV 导入检测（papaparse 只被这里用到）
  secondary/review.js    批量复核（改值留痕逐条确认）
  app/domain.js          两页共用的领域规则
  app/dom.js, samples.js 共享 DOM 小工具与样例装载
samples/                 两页可直接运行的样例数据（页面与脚本共用同一份文件）
tools/
  build.mjs              构建 ref / split 两版
  run-all.mjs            真实 Chrome 跑两版 × 两场景，产出 reports/raw.json
  analyze.mjs            回查原始源、分类、生成 reports/summary.json 与报告
  lib/                   静态站点、浏览器驱动、场景、sourcemap 映射
reports/                 生成结果（raw.json / summary.json / coverage-report.md）
dist/ref, dist/split     两版生产产物（含 sourcemap 与 build-manifest.json）
```

### 样例数据

- 一级页：`samples/quick-record.json`
  - `valid`：直接提交的合法记录
  - `invalid`：越界 / 非数字，观察即时校验
  - `coerce`：多余小数位，观察失焦改值
- 二级页：`samples/import.csv`（6 行，含超量程、非数字、缺时间、未知站号）
  与 `samples/review-records.json`（4 条，其中 2 条带改值留痕）

页面上点「载入样例」即可跑；这些样例在构建期内联，点击时同步填充，不绕过校验与改值路径。

## 运行

```bash
npm install          # 仅本地，无服务端
npm run build        # 产出 dist/ref 与 dist/split
npm run coverage     # 真实 Chrome 跑 2 版 × 2 场景 → reports/raw.json
npm run report       # 回查并生成 reports/summary.json 与 reports/coverage-report.md
npm test             # 校验报告里的关键不变量（需先跑 coverage + report）
```

需要本机安装 Google Chrome（脚本默认用
`/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，可在 `tools/lib/browser.mjs`
的 `CHROME_PATH` 改）。`puppeteer-core` 只通过 CDP 驱动这个真实浏览器，不下载自带 Chromium。

## 三段操作与场景

普通录入路径（`normal`）：

1. `cold` —— 冷开录入页（新浏览器上下文、新端口、`no-store`）
2. `record` —— 载入样例、真实键盘输入 `6.3456`、失焦改值、提交保存
3. `import` —— 点一级页「打开导入与复核」进第二入口；导入检测样例；复核逐条确认并批量提交

直接进入二级页（`direct-secondary`）：

4. `?goto=secondary` 不经一级页直接进入，导入检查 + 复核逐条退回、批量提交

每段之间调用一次 `Profiler.takePreciseCoverage`：该调用会**清零计数**，所以每段数据是增量，
报告里再累加成「冷开后 / 填一条后 / 打开导入后」的变化。

## 回查原理（为什么两版文件名、代码位置不同也能对上）

1. **不按行号也不按文件名回查**。业务源码里用 `// BUOY: <tag>` 给功能打稳定标记，
   报告以「源文件 + 功能标记」为单位，两版行号、合并方式不同都不影响。
2. **产物 → 原始源**通过各自 chunk 的 `.map` 建立。Vite 8 / rolldown 的 `chunk.modules`
   元信息为空，所以模块归属一律以 sourcemap 的 `sources` 为准。
3. **CDP ranges 按「最内层区间优先」解释**。顶层模块函数的 `ranges[0]` 恒为 `count=1` 并覆盖
   整个文件，若直接采用会把整份文件算成已执行；实际要用覆盖该偏移的最小跨度区间。
4. **一行多归属**。打包器会把多个短语句合并进同一生成行，因此映射按
   `generated line → 多个 (source, original line)` 记录，避免漏记被合并的原始行。
5. 行级口径之外还有**语句级复核**：对未覆盖/部分覆盖的函数，把函数体、各语句、`if` 分支逐点
   用 CDP 块区间判定，用来证明「整个函数没跑」和「某条分支没跑」的区别。

## 报告如何区分两类未覆盖

以「主路径 = 冷开 + 填一条」的覆盖为准：

- **实现中已没走到**：主路径 0 覆盖，且直接进入二级页仍 0 覆盖（无调用方的死代码等）。
- **应延后到第二入口**：主路径 0 覆盖，但直接进入二级页能覆盖（导入、批量复核的功能）。
- **分支未覆盖**：功能整体在主路径执行，但部分分支没走到。

样例中用 `direct-secondary` 场景专门验证第二类：它在首屏完全不执行，但单独进入二级页后
函数体与语句都会执行，说明「延后」不是「废弃」。

## 已知边界

- 覆盖率是**行/语句**粒度，不是分支覆盖率；同一条 `if` 两个方向走同一行的写法无法区分。
- 映射按「生成行 → 原始行」一一对应，并支持一行承载多个原始行；两版用的是同一份源码和同一套
  映射规则，实测冷开/填一条/导入三段的已执行行数在两版完全一致（`npm test` 会断言这一点）。
  若换用 tree-shaking 更激进的构建，个别被常量折叠的短语句仍可能并到相邻行，此时以语句级复核为准。
- 只统计业务源码（`src/`）；`node_modules`（如 papaparse）与打包器运行时/预载 polyfill
  的注入行不计入业务覆盖，但会在「加载量」里作为产物字节体现。
- 语句级探针依赖 sourcemap 能反向定位到具体语句；构建时关闭压缩（`minify: false`）就是为了保留
  这些位置，若对压缩包跑同一流程，行级结论仍可用，语句级会退化。
