# 内部化验读数台 · 生产构建与浏览器开销核对报告

- 生成时间：2026-12-08T16:57:02.875Z
- 运行环境：darwin arm64；Node v22.23.5；158.0.8127.108；Playwright Core 1.65.2
- 测量方式：Playwright Core 驱动系统 Google Chrome（headless，1440x900，zh-CN，每场景全新 BrowserContext 且无缓存）；字节取自 Resource Timing（transferSize/encodedBodySize/decodedBodySize，服务器 gzip level 6）并与发布包文件 + zlib 复核；脚本执行取自 CDP Performance.getMetrics 的 ScriptDuration（首屏为稳定后累计值，开手册为点击前后同页采样差值）。
- 断言结果：**37/37 通过**

## 1. 结论（先看这里）

两种构建的唯一源码差异是手册的依赖写法：优化版 `src/main.ts` 用 `() => import('./manual')` 动态加载；对照版 `src/main.bundleall.ts` 用 `import * as manualApi from './manual'` 静态引入。

- **多带进来的部分**：`src/manual/handbook-data.ts` 生成的 **700 条换算规则 / 15 个量纲章节**（源文件 696.07 KiB，minify 后进入 chunk）以及手册面板代码。
- 优化版把它切成独立的 `assets/manual-*.js`：发布包原始 **556.15 KiB**、gzip **49.05 KiB**，首屏**不加载**。
- 对照版没有 manual chunk，这部分被合进首屏入口 `assets/index.bundleall-DrFWvy1k.js`：入口原始 **571.09 KiB** / gzip **55.49 KiB**；而优化版首屏入口 `assets/index-DpjbStYk.js` 仅 **15.97 KiB** / gzip **6.66 KiB**。
- 浏览器实测首屏脚本线上字节（transferSize 合计）：对照版比优化版多 **49997 字节（48.83 KiB）**；解压后脚本字节多 **568443 字节（555.12 KiB）**，与 manual chunk 体量吻合。
- **脚本执行（精确到被多带的模块）**：生成的手册数据模块内置 `performance.measure('handbook-data-eval')`，只包裹 700 条规则字面量的求值：优化版在**首次打开手册时**求值 **0.2 ms**（位于 manual chunk）；对照版在**首屏**就求值 **0.3 ms**（合入入口）。浏览器级 CDP ScriptDuration 首屏累计也同向：对照版 **3.2 ms** vs 优化版 **1.6 ms**；首屏 JS 堆占用对照版 3453.63 KiB vs 优化版 2933.58 KiB（手册数据常驻）。
- **首次开手册阶段**：优化版新增请求 manual chunk（线上 **50525 字节** / 解压 **569500 字节**），页面内打点 `manual-open-total`（chunk 加载 + 数据求值 + 700 张卡片渲染）**28.9 ms**；对照版**零新增脚本请求**，同一面板渲染的 `manual-open-total` 为 **12.6 ms**。CDP 同页 ScriptDuration 增量分别为 1.2 / 7.3 ms（毫秒级差值受后台流式编译与采样噪声影响，仅作旁证；确定性的差异看字节、模块求值打点与首屏累计值）。

- 故障场景：手册资源被服务器置为 404 时，读数组切换 / 单位换算全部正常；两次打开均失败后恢复资源，点重试成功渲染 700 条规则，主读数快照在重试前后完全一致。

## 2. 发布包核对（dist 实物 + zlib 复核）

### 2.1 优化版 `dist/`（`npm run build`，动态 import）

| 发布包文件 | 原始字节 | gzip 字节（level 6 复核） |
| --- | ---: | ---: |
| `assets/manual-CjEf1LWn.js` | 569500（556.15 KiB） | 50225（49.05 KiB） |
| `assets/index-DpjbStYk.js` | 16351（15.97 KiB） | 6824（6.66 KiB） |
| `assets/style-BWpTg9MR.css` | 12260（11.97 KiB） | 3360（3.28 KiB） |
| `index.html` | 473（0.46 KiB） | 350（0.34 KiB） |

JS 合计：原始 585851 字节（572.12 KiB），gzip 57049 字节（55.71 KiB）。

### 2.2 对照版 `dist-bundleall/`（`npm run build:bundleall`，静态 import）

| 发布包文件 | 原始字节 | gzip 字节（level 6 复核） |
| --- | ---: | ---: |
| `assets/index.bundleall-DrFWvy1k.js` | 584794（571.09 KiB） | 56821（55.49 KiB） |
| `assets/style-BWpTg9MR.css` | 12260（11.97 KiB） | 3360（3.28 KiB） |
| `index.bundleall.html` | 483（0.47 KiB） | 355（0.35 KiB） |

JS 合计：原始 584794 字节（571.09 KiB），gzip 56821 字节（55.49 KiB）。

> 两个构建的 CSS 内容哈希一致（同一份 `src/styles.css`）；差异全部在 JS 分包方式。

## 3. 优化版（lazy）浏览器实测

### 3.1 首屏请求

ScriptDuration 累计 **1.6 ms**；TaskDuration 38.3 ms；JSHeapUsed 2933.58 KiB

| 请求文件 | 类型 | 状态 | 编码 | 线上字节 transfer | 压缩体 encoded | 原始 decoded | 耗时 ms |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| `/` | document | 200 | gzip | 650 | 350 | 473 | 16 |
| `/assets/index-DpjbStYk.js` | script | 200 | gzip | 7124 | 6824 | 16351 | 6 |
| `/assets/style-BWpTg9MR.css` | stylesheet | 200 | gzip | 3660 | 3360 | 12260 | 6.6 |
| `/__fault/state` | other | 200 | identity | 315 | 15 | 15 | 1.3 |

首屏合计：请求 4 个；线上字节 11749（11.47 KiB，含响应头）；其中脚本线上 7124 字节、解压脚本 16351 字节；样式线上 3660 字节。

首屏应用打点：`lab-entry-to-first-render`=1.2 ms

### 3.2 首次打开换算手册（点击 → 规则渲染完成）

墙钟（含 chunk 下载）**468 ms**；ScriptDuration 增量 **1.2 ms**；TaskDuration 增量 31.1 ms；渲染规则卡片 **700** 张。

| 请求文件 | 类型 | 状态 | 编码 | 线上字节 transfer | 压缩体 encoded | 原始 decoded | 耗时 ms |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| `/assets/manual-CjEf1LWn.js` | script | 200 | gzip | 50525 | 50225 | 569500 | 4.9 |

新增请求合计：线上 50525 字节（49.34 KiB），压缩体 50225 字节，解压原始 569500 字节（556.15 KiB）。

应用层 performance 打点：
- `lab-entry-to-first-render` = 1.2 ms
- `manual-open-total` = 28.9 ms
- `handbook-data-eval` = 0.2 ms
搜索 “psi”：搜索“psi”：命中 14 / 700 条；DOM 中可见卡片 14 张。

### 3.3 一致性与功能

- 主读数表快照长度 413 字符；手册打开中一致：**true**；关闭后一致：**true**。
- 换算/舍入取值：{"t2401C":"21.57","t2401F":"70.82","l1102Mm":"25.40","l1102In":"1.0000","demo0125":"0.13","demo99996":"100.00"}

截图：`report/screenshots/optimized-home.png`、`optimized-manual.png`、`optimized-manual-search.png`。

## 4. 对照版（bundle-all）浏览器实测

### 4.1 首屏请求

ScriptDuration 累计 **3.2 ms**；TaskDuration 40.1 ms；JSHeapUsed 3453.63 KiB

| 请求文件 | 类型 | 状态 | 编码 | 线上字节 transfer | 压缩体 encoded | 原始 decoded | 耗时 ms |
| --- | --- | --- | --- | ---: | ---: | ---: | ---: |
| `/` | document | 200 | gzip | 655 | 355 | 483 | 23.8 |
| `/assets/index.bundleall-DrFWvy1k.js` | script | 200 | gzip | 57121 | 56821 | 584794 | 10.4 |
| `/assets/style-BWpTg9MR.css` | stylesheet | 200 | gzip | 3660 | 3360 | 12260 | 5.6 |
| `/__fault/state` | other | 200 | identity | 315 | 15 | 15 | 0.9 |

首屏合计：请求 4 个；线上字节 61751（60.30 KiB）；其中脚本线上 57121 字节、解压脚本 584794 字节。

首屏应用打点：`handbook-data-eval`=0.3 ms；`lab-entry-to-first-render`=2.7 ms

### 4.2 首次打开换算手册

墙钟 **453 ms**；ScriptDuration 增量 **7.3 ms**；新增请求 **0** 个；渲染规则卡片 **700** 张。

_（无新增请求）_


应用层 performance 打点：
- `handbook-data-eval` = 0.3 ms
- `lab-entry-to-first-render` = 2.7 ms
- `manual-open-total` = 12.6 ms
搜索 “psi”：搜索“psi”：命中 14 / 700 条；DOM 中可见卡片 14 张。

一致性：打开中 **true**；关闭后 **true**。

截图：`report/screenshots/bundle-all-home.png`、`bundle-all-manual.png`、`bundle-all-manual-search.png`。

## 5. 两种构建并排对比

| 口径 / 指标 | 优化版 lazy | 对照版 bundle-all | 说明 |
| --- | --- | --- | --- |
| 发布包 JS 产物（磁盘原始） | 入口 `index-DpjbStYk.js` 15.97 KiB + 异步 `manual-CjEf1LWn.js` 556.15 KiB | 单包 `index.bundleall-DrFWvy1k.js` 571.09 KiB | 代码总量几乎相同，差异只在分包 |
| 发布包 JS gzip（level 6） | 入口 6.66 + 手册 49.05 KiB | 单包 55.49 KiB | 对照版首屏就要下载接近 55 KiB gzip JS |
| **首屏实际加载脚本（浏览器）** | 线上 7124 B / 解压 16351 B（仅入口） | 线上 57121 B / 解压 584794 B（含手册） | 对照版首屏多 **+49997 B 线上 / +568443 B 解压** |
| 首屏 CDP ScriptDuration 累计 | 1.6 ms | 3.2 ms | 对照版约为优化版 2.0× |
| 首屏 JSHeapUsed | 2933.58 KiB | 3453.63 KiB | 手册数据字面量常驻堆 |
| 手册数据模块求值 `handbook-data-eval` | 首次开手册时 **0.2 ms** | 首屏 **0.3 ms** | 同一模块，求值时机被依赖写法改变 |
| 首次开手册新增脚本请求 | 1 个 manual chunk：线上 50525 B / 解压 569500 B | **0 个** | 优化版把字节与求值推迟到真正查阅时 |
| 开手册应用打点 `manual-open-total` | 28.9 ms（含 chunk 加载） | 12.6 ms（仅面板渲染） | 同机两次运行的量级对比 |
| 开手册 CDP ScriptDuration 增量 | 1.2 ms | 7.3 ms | 毫秒级差值含采样噪声，仅作旁证 |

## 6. 故障注入与恢复（优化版，真实 404）

| 尝试 | 手册资源 | 状态 | 编码 | 响应 Content-Length |
| --- | --- | ---: | --- | ---: |
| 1 | `manual-CjEf1LWn.js` | 404 | identity | 41 |
| 2 | `manual-CjEf1LWn.js` | 404 | identity | 41 |
| 3 | `manual-CjEf1LWn.js` | 200 | gzip | 50225 |

- 失败时错误详情：`Failed to fetch dynamically imported module: http://127.0.0.1:4180/assets/manual-CjEf1LWn.js`
- 恢复后渲染规则卡片：**700**；重试前后读数快照一致：**true**；开尔文读数保持：**true**。

截图：`report/screenshots/fault-manual-404.png`、`fault-manual-second-fail.png`、`fault-recovered-manual.png`。

## 7. 全部自动化断言

- ✅ [optimized] 温度°C 精度舍入 T-2401 21.5678 → 21.57（actual=21.57）
- ✅ [optimized] 温度换算 °C→°F T-2401 → 70.82（actual=70.82）
- ✅ [optimized] 长度 mm 补零 L-1102 25.4 → 25.40（actual=25.40）
- ✅ [optimized] 长度 mm→in L-1102 25.4mm → 1.0000in（actual=1.0000）
- ✅ [optimized] 舍入示例 0.125 保留2位 → 0.13（actual=0.13）
- ✅ [optimized] 舍入示例 99.996 保留2位连续进位 → 100.00（actual=100.00）
- ✅ [optimized] 读数快照钩子返回真实表格文本（>100 字符）（len=413）
- ✅ [optimized] 首次开手册新增 1 个 manual chunk 且 200（/assets/manual-CjEf1LWn.js:200）
- ✅ [optimized] 手册渲染 700 条规则卡片（count=700）
- ✅ [optimized] 手册数据模块求值耗时打点在开手册后可读（懒求值）（handbook-data-eval=0.2ms）
- ✅ [optimized] 首屏阶段手册数据尚未求值（无 handbook-data-eval 打点）（firstScreen=undefined）
- ✅ [optimized] 手册搜索 “psi” 命中规则（搜索“psi”：命中 14 / 700 条）
- ✅ [optimized] 手册打开期间主读数快照与打开前完全一致（before=413 chars while=413 chars）
- ✅ [optimized] 手册关闭后主读数快照仍一致（after=413 chars）
- ✅ [bundle-all] 温度°C 精度舍入 T-2401 21.5678 → 21.57（actual=21.57）
- ✅ [bundle-all] 温度换算 °C→°F T-2401 → 70.82（actual=70.82）
- ✅ [bundle-all] 长度 mm 补零 L-1102 25.4 → 25.40（actual=25.40）
- ✅ [bundle-all] 长度 mm→in L-1102 25.4mm → 1.0000in（actual=1.0000）
- ✅ [bundle-all] 舍入示例 0.125 保留2位 → 0.13（actual=0.13）
- ✅ [bundle-all] 舍入示例 99.996 保留2位连续进位 → 100.00（actual=100.00）
- ✅ [bundle-all] 读数快照钩子返回真实表格文本（>100 字符）（len=413）
- ✅ [bundle-all] 首次开手册零新增脚本请求（手册已在首包）（new scripts=0）
- ✅ [bundle-all] 手册渲染 700 条规则卡片（count=700）
- ✅ [bundle-all] 手册数据模块求值在首屏已完成并打点（静态进首包）（handbook-data-eval@first=0.3ms）
- ✅ [bundle-all] 手册搜索 “psi” 命中规则（搜索“psi”：命中 14 / 700 条）
- ✅ [bundle-all] 手册打开期间主读数快照与打开前完全一致（before=413 chars while=413 chars）
- ✅ [bundle-all] 手册关闭后主读数快照仍一致（after=413 chars）
- ✅ [fault] 故障前长度读数 L-1101 12.3456 → 12.35（actual=12.35）
- ✅ [fault] 手册资源请求真实返回 404（[{"url":"manual-CjEf1LWn.js","status":404,"encoding":"identity","contentLength":41}]）
- ✅ [fault] 故障期间切回温度组，T-2402 36.5678 → 36.57（actual=36.57）
- ✅ [fault] 故障期间切开尔文单位 T-2401 294.7178 → 294.72（actual=294.72）
- ✅ [fault] 故障场景读数快照钩子可用（>100 字符）（len=410）
- ✅ [fault] 恢复后重试成功渲染 700 条规则（count=700）
- ✅ [fault] 恢复后 manual chunk 出现 200 请求（[{"url":"manual-CjEf1LWn.js","status":404,"encoding":"identity","contentLength":41},{"url":"manual-CjEf1LWn.js","status":404,"encoding":"identity","contentLength":41},{"url":"manual-CjEf1LWn.js","status":200,"encoding":"gzip","contentLength":50225}]）
- ✅ [fault] 两次失败均为 404 且恢复后 200（[{"url":"manual-CjEf1LWn.js","status":404,"encoding":"identity","contentLength":41},{"url":"manual-CjEf1LWn.js","status":404,"encoding":"identity","contentLength":41},{"url":"manual-CjEf1LWn.js","status":200,"encoding":"gzip","contentLength":50225}]）
- ✅ [fault] 重试成功前后主读数快照不变
- ✅ [fault] 恢复后开尔文读数保持 294.72（actual=294.72）

## 8. 复现方式

```bash
npm install
npm run build:all        # 重新生成手册数据并分别构建 dist 与 dist-bundleall
npm run measure          # 启动两个静态服务器 + 系统 Chrome 跑测量，重写本报告与 measurements.json

# 也可以手动演示故障开关：
npm run serve:opt        # 另开终端
curl -X POST http://127.0.0.1:4180/__fault/on    # 手册 chunk 随即 404
curl -X POST http://127.0.0.1:4180/__fault/off   # 恢复
```

---
_本报告由 `scripts/measure-browser.mjs` 自动生成；原始采样数据见 `report/measurements.json`。_