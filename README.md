# 标本图「放大 / 导出」双功能打包对照

一个最小可跑的 Vite 示例，回答一个具体问题：

> 浏览器里“放大”和“导出”报出的两个大数字，是**真的分别需要**，还是**同一个图片库被两份包各拷了一份**？

结论（由 `npm run reproduce` 实测得出）：**是后者**。
两套构建功能完全一致，但 `before` 把 pica 按两个入口（ESM / CJS）各打了一份；
`after` 把两个入口钉到同一模块后，pica 变成两个功能共用的一个 chunk，
“两个都开”的文件字节从 185 837 B 降到 132 258 B（未压缩）。

---

## 1. 快速开始

```bash
npm install                # 已包含 pica / upng-js / vite / playwright
npm run reproduce          # 构建两套 → 冒烟 → 真实 Chrome 记录 → 审计/汇总 → 断言 → 截图
```

单独运行：

| 命令 | 作用 |
| --- | --- |
| `npm run build` | 生成 `measurements/builds/before` 与 `measurements/builds/after` |
| `npm run analyze` | 按模块归类“共享 / 功能独占 / 重复依赖”，写 `measurements/build-analysis.{json,md}`；若已有 Chrome 记录，同时生成 `measurements/SUMMARY.md` |
| `npm run record` | 用本机真实 Chrome 跑 2×5 个场景，写 `measurements/chrome/records.{json,md}` 与导出文件 |
| `npm run smoke` | 两套构建各走一遍主路径，失败即非零退出 |
| `npm run verify` | 10 条断言，任何一条不成立即非零退出 |
| `npm run dev` | 本地开发服务器（默认别名配置 = before；端口可用 `-- --port 5273` 指定） |
| `npm run screenshot` | 两套构建三种状态的页面截图 |

---

## 2. 页面与入口

- `app/index.html`：一行公告 + 一张内置标本图（`app/public/specimen.png`，1024 × 768，由 `scripts/make-specimen.mjs` 确定性生成）。
- 放大入口：点附图本身；导出入口：点「导出当前标本」。
- 两个入口互不依赖，**任意顺序**打开都可以；页面入口 `app/src/main.js` 不静态 import 任何图像库，
  两个功能都是首次点击时才 `import()`。

```
app/src/
  main.js                 入口：只有路由 + 事件绑定
  features/
    router.js             功能名归一（入口静态引用）
    zoom.js               ✅ 放大（动态入口）
    export-panel.js       ✅ 导出（动态入口）
  shared/                 两个功能共用的站点代码
    specimen.js           标本原图 → ImageBitmap（单次加载，模块级缓存）
    panel.js              面板外壳 / 状态 / 聚焦
    format.js             字节、耗时、下载链接
    probe.js              模块执行计数（测量用）
    pica-registry.js      记录两个功能拿到的 pica 模块命名空间对象
```

---

## 3. 两套构建到底差在哪

同一份页面源码，只换 pica 的解析入口（见 `vite.config.base.js`）：

| 构建 | 放大功能的 pica | 导出功能的 pica | 结果 |
| --- | --- | --- | --- |
| `before` | `pica/dist/pica.mjs`（ESM） | `pica/dist/pica.js`（CJS） | 两个模块 id，各成一块，**库被拷两份** |
| `after` | `pica/dist/pica.mjs` | 同一 `pica.mjs` | 一个模块 id，打包器自动提升为共享 chunk |

本示例为让“同一库两入口”可控可复现，两个功能用两个别名引用同一个发行包：
`zoom.js` 用 `#pica`，`export-panel.js` 用 `#pica-export`，别名在 `vite.config.base.js` 里统一解析。
`before` 让其中一条落到 CJS 产物、另一条落到 ESM 产物；`after` 把两条都钉到 ESM 产物。
真实项目里等价的情形是：一处按包名 `import pica from 'pica'`（走 `module`/ESM），
另一处写 `import pica from 'pica/dist/pica.js'` 或 `require('pica')`（走 `main`/CJS）。

> 构建用 `manualChunks` 把 `pica`、`pako`、`upng`、`app/src/shared` 各自命名成独立 chunk，
> 让“谁在哪个包里、重复了几份”一眼可见；两个 pica 入口产物**故意分到不同 chunk**，
> 否则合并命名会把重复掩盖掉。

---

## 4. 哪些代码共享、哪些只随单个功能（构建事实）

数据来源是 Vite 8 / Rolldown 的 `generateBundle`：每个 chunk 的 `modules`、静态 `imports`、
动态 `dynamicImports`（`scripts/build.mjs` 落盘，`scripts/analyze-builds.mjs` 归类）。
判定规则：

- 从**入口**出发只沿静态 import 走 → 打开任何功能前的代码（`entry-only`）
- 从**功能 chunk** 出发沿静态 import 走 → 该功能需要的代码
- 一个模块同时属于两个功能的闭包 → `shared-by-both-features`
- 第三方包出现多个模块 id，且分别被不同功能到达 → `duplicatedAcrossFeatures`

`after` 构建的实际归类（`measurements/build-analysis.md`）：

**两个功能共用（打开任一功能时出现一次）**

| 模块 | 源模块未压缩长度 |
| --- | ---: |
| `node_modules/pica/dist/pica.mjs` | 80 425 B |
| `app/src/shared/specimen.js` | 1 016 B |
| `app/src/shared/panel.js` | 1 816 B |
| `app/src/shared/format.js` | 775 B |
| `app/src/shared/probe.js` | 618 B |
| `app/src/shared/pica-registry.js` | 697 B |
| `rolldown/runtime.js` | 1 975 B |

**只随导出加载**：`upng-js/UPNG.js` + `pako` 的 16 个模块 + `features/export-panel.js`（共 18 个模块）。
**只随放大加载**：`features/zoom.js`（唯一一个，pica 已归入共享）。
**入口必需、不属于任何功能**：`main.js`、`features/router.js`、Vite 的 `preload-helper` / `modulepreload-polyfill`、`index.html`（共 5 个模块）。
**入口访问时两个功能均未启动**：冷开只请求 1 个 JS（`index-*.js`，约 4 KB）+ 标本图 + favicon，
服务端记录与浏览器 `PerformanceResourceTiming` 都能看到这一点。

`before` 构建的唯一差别：`pica` 拆成两个模块 id ——
`pica/dist/pica.js`（84 095 B，导出功能）与 `pica/dist/pica.mjs`（80 425 B，放大功能）。

---

## 5. 连续点开两个功能：共享内容只下载、只执行一次

真实 Chrome、每个场景全新 `BrowserContext`（冷缓存），先开放大再开导出：

`after` 在该场景中实际到达服务端的脚本集合（浏览器会并行拉取，先后顺序不稳定，
因此这里只列集合与次数）：

| 脚本 | 请求次数 |
| --- | ---: |
| `index-*.js`（入口，冷开时已下） | 1 |
| `zoom-*.js` | 1 |
| `app-shared-*.js`（共享站点代码） | 1 |
| `vendor-pica-esm-*.js` | 1 |
| `rolldown-runtime-*.js` | 1 |
| `export-panel-*.js` | 1 |
| `vendor-upng-*.js` | 1 |
| `vendor-pako-*.js` | 1 |

- 全部 8 个脚本各请求一次：`vendor-pica-esm-*.js` 在第一次开放大时下载，
  第二次点导出时直接复用，不再请求。
- `before` 同一场景是 9 个：多一个 `vendor-pica-cjs-*.js`（53 530 B），与 ESM 那份各占一块。
- 反向顺序（先导出后放大）同样只有 8 个脚本：此时 `vendor-pica-esm-*.js` 由导出路径第一次下载，
  放大路径随后不再请求它；`sameNamespaceObject` 仍为 `true`。
- 逐场景完整请求清单见 `measurements/chrome/records.md` / `records.json`。

运行时身份判据：两个功能各自 `import` 后把模块命名空间登记下来。

| 构建 | `distinctNamespaces` | `sameNamespaceObject` |
| --- | ---: | --- |
| before | 2 | false |
| after | 1 | true |

---

## 6. 真实 Chrome 记录

Chrome 158.0.8127.108（Playwright `channel: 'chrome'`，headless），未压缩传输。

### 构建产物字节（磁盘）

| 构建 | 冷开 | 只开放大 | 只开导出 | 两个都开 | pica 份数（审计判定的重复数） |
| --- | ---: | ---: | ---: | ---: | ---: |
| before | 4 004 | 64 659 | 129 664 | **185 837** | 2 份独立模块 |
| after | 3 967 | 64 622 | 129 455 | **132 258** | 1 份（重复数 0） |

### 浏览器请求（服务端日志与 `encodedBodySize`）

| 构建 | 场景 | 服务端请求 | 服务端字节 | 浏览器 encodedBodySize |
| --- | --- | ---: | ---: | ---: |
| before | 冷开 | 4 | 531 305 | 524 632 |
| before | 只开放大 | 8 | 591 960 | 585 287 |
| before | 只开导出 | 10 | 656 965 | 650 292 |
| before | 两个都开 | 12 | 713 138 | 706 465 |
| after | 冷开 | 4 | 531 268 | 524 595 |
| after | 只开放大 | 8 | 591 923 | 585 250 |
| after | 只开导出 | 10 | 656 756 | 650 083 |
| after | 两个都开 | 11 | 659 559 | 652 886 |

两处依据的对应关系：

- **服务端**：`scripts/lib/static-server.mjs` 自己记账每个请求路径、状态码、返回字节，且响应不压缩，
  所以“构建里某 chunk 多少字节”与“服务端发出多少字节”直接相等。
- **浏览器**：`PerformanceResourceTiming` 的 `encodedBodySize` 是响应体字节、`decodedBodySize` 相等；
  `transferSize` 额外含每个请求约 300 B 的响应头。冷开的差值来自 HTML（`index.html` 本体）。
- 冷开的 524 595 B（资源项合计）里，标本图 520 558 B、入口 JS 3 967 B、favicon 70 B；HTML 本身 6 673 B 记在导航项，不计入资源项合计。
- 以上数值来自本次 `npm run reproduce`；重跑后以 `measurements/chrome/records.json` 为准。

### 功能结果一致性

| 指标 | before | after |
| --- | --- | --- |
| 放大输出尺寸 | 535 × 401 | 535 × 401 |
| 放大像素指纹 | `65a34a29` | `65a34a29` |
| 导出尺寸 | 1024 × 768 | 1024 × 768 |
| 导出 SHA-256 | `a875fa92…af09` | `a875fa92…af09` |
| 导出字节 | 474 141 | 474 141 |

实际导出文件只保留一份（内容相同即去重）：`measurements/exports/a875fa92256b-specimen-1024px.png`。

---

## 7. 为什么“去掉重复”不会改变功能

- 两个功能都通过 `#pica` / `#pica-export` 别名引用 pica，`after` 把两条别名都指向 `dist/pica.mjs`。
  模块只被求值一次，导出对象相同；功能代码本身没有改动。
- 但 **pica 是两个功能都在用的库，不是任一功能独占**：所以去重后它进入共享 chunk，
  只在第一次打开任一功能时下载/执行一次——这正是“连续点开只下一次”的来源。
- 反之，`upng-js` + `pako` 只在导出路径出现，去重方案不会把它们挪到放大包里。

---

截图见 `measurements/screenshots/`（两套构建 × 冷开/放大/两功能全开）。

## 8. 目录

```
app/                       页面源码（两套构建共用）
  public/specimen.png      内置标本图（确定性生成）
  src/...
scripts/
  make-specimen.mjs        生成标本图
  build.mjs                两套构建 + chunk/module 元数据
  analyze-builds.mjs       共享/独占/重复归类
  record-chrome.mjs        真实 Chrome 2×5 场景记录
  verify.mjs               10 条断言
  screenshot.mjs           页面截图
  lib/static-server.mjs    记账式静态服务器
  lib/smoke.mjs            冒烟检查（npm run smoke）
vite.config.base.js        两套别名与公共路径
measurements/              构建产物、审计 JSON/MD、Chrome 记录、导出文件、截图
```

`measurements/` 已加入 `.gitignore`，每次 `npm run reproduce` 重新生成。
其中 `SUMMARY.md` 是给人工核对用的合并总表；`build-analysis.md` 是共享/独占/重复的归类明细；
`chrome/records.md` 是逐场景请求清单。
