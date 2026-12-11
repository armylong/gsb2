# 真实浏览器性能与稳定性实测报告

本文件是任务要求第 5 条的实测说明。所有数字均由仓库内脚本在本机真实 Chrome 中自动测得，
可按文末命令原样复跑；机器生成的原始数据见 [`../bench/results/report.md`](../bench/results/report.md)
与 [`../bench/results/latest.json`](../bench/results/latest.json)，功能/韧性断言见
[`../bench/results/verify-latest.json`](../bench/results/verify-latest.json)。

## 1. 测量对象与固定规模

- 应用：`npm run build` 产出的 `dist/`（TypeScript + Vite，无运行时第三方框架/库），
  由 `scripts/serve.mjs` 零依赖静态服务器在环回地址提供（不做压缩，便于核对传输字节）。
- 浏览器：本机 **Google Chrome 159.0.8154.59**（`/Applications/Google Chrome.app`），
  经 `playwright-core` 以 headless 方式驱动，视口 1440×900、`deviceScaleFactor=1`、
  `locale=zh-CN`、`timezone=Asia/Shanghai`。
- 固定夹具（`scripts/make-fixtures.mjs` 确定性生成，同脚本重复运行逐字节一致，
  规模与 sha256 见 `bench/results/fixture-scale.json`）：
  - 2 份中文手册，各 16 页；A《PX-400 数控立式铣床操作与维护手册》表页在
    0-based `[4,7,10,12]`，B《RT-120 便携式频谱分析仪检定规程》表页在 `[4,7,9,11]`
    （两份手册正文页数分布不同，索引不做对称假设，运行时以 `pane.tablePages` 为准）。
  - 共 **8 张高精度表 PNG，全部 2600×1800**（RGB），逻辑规模固定为 5–12 列、
    26–44 数据行；磁盘合计 **619.7 KB**（单张 56–102 KB）。

## 2. 复现命令

```bash
npm install        # 仅安装 typescript / vite / playwright-core（脚本复用本机 Chrome，不下载浏览器）
npm run fixtures   # 可选：重新生成固定夹具（产物已提交）
npm run verify     # 构建 + 46 项真实浏览器功能/韧性断言 → bench/results/verify-latest.json
npm run bench      # 构建 + 性能基准 → bench/results/latest.json、report.md 与截图
```

若 Chrome 不在默认路径，设置 `CHROME_PATH=/path/to/Chrome` 即可。
手动体验：`npm start` 后访问 <http://127.0.0.1:4317/>，
双栏默认地址 `#/compare/manual-cnc-milling/manual-spectrum-analyzer`，
单份直达如 `#/doc/manual-spectrum-analyzer`。

## 3. 关键结果（最终一次 `npm run bench`，17/17 断言通过）

### 3.1 构建体积（离线、无外部请求）

| 产物 | 原始 | gzip |
| --- | ---: | ---: |
| `dist/index.html` | 917 B | — |
| `dist/assets/index-*.js`（全部应用逻辑） | 35.8 KB | 12.2 KB |
| `dist/assets/index-*.css` | 18.6 KB | 4.8 KB |

应用运行时不加载任何 CDN、字体或第三方脚本；中文字体走系统字体栈。

### 3.2 纯正文路径：高精度表零下载

打开默认双栏并把两栏翻到正文页停留，Resource Timing 与网络台账一致显示：

| 类别 | 请求数 | 传输字节 |
| --- | ---: | ---: |
| 导航文档 | 1 | 1.2 KB |
| JS | 1 | 36.1 KB |
| CSS | 1 | 18.9 KB |
| 档案索引 + 2 份清单/正文 JSON | 3 | 32.5 KB |
| **高精度表 PNG** | **0** | **0 B** |
| 合计 | 6 | **88.7 KB** |

即：普通正文（两份清单内含全部条款文字）在表资源完全不参与的情况下即可阅读；
`/tables/*.png` 请求数为 0 由断言 A1/A2 与验证 V1.1 双重守护。

**首个输入呈现时间**定义为：从导航起点（`timeOrigin`）到窗格工具条首个输入控件
（页码输入框/缩放控件）所在骨架完成双 rAF 绘制并打下 `apc:first-input` 标记的耗时。
本次为 **30.3 ms**（多次运行在 30–46 ms 区间，属本机环回热态）。同次：
首个正文标记 `apc:first-text` **58.7 ms**，First Paint / FCP **64 ms**，
DOMContentLoaded 14.3 ms，load 28 ms；真实点击放大按钮的处理器同步耗时 **0.6 ms**
（比例 0.772 → 0.926，且另一栏比例不变）。

### 3.3 固定规模全量表工作负载：资源总量与呈现

依次在两栏浏览完全部 8 个表页（真实页码输入 + 等待 `img.complete` 且
`naturalWidth/Height=2600/1800`）：

- 8 张 PNG 各请求一次、全部 HTTP 200，网络传输合计 **622.1 KB**
  （磁盘夹具 619.7 KB，差额为响应头）；
- 含文档/JS/CSS/清单的整页资源总量：**14 个请求、710.8 KB**；
- 每张表从提交翻页到原图解码可呈现约 **128–142 ms**（环回、冷 fetch + Blob 解码），
  8 张表全流程墙钟 **1.09 s**；首个表图标记 `apc:first-table-image` 69.6 ms；
- 表格框在图片到达前即以 `aspect-ratio:2600/1800` 预留，验证 V8 测得
  表格加载全程累计 **CLS = 0.0013**，页面无横向溢出。

### 3.4 关闭档案后的后台活动（任务核心痛点回归）

全量表看完后依次关闭两栏并观察 3 秒：

| 观测项 | 结果 |
| --- | ---: |
| 关闭窗口内新增网络请求 | **0** |
| 应用下载台账中关闭后新增条目 | **0** |
| 活动下载数 / 待重试定时器数 | **0 / 0** |
| 残留 `.pane` DOM | **0** |
| 顶栏活动指示器 | 回到「高精度表按需加载 · 后台空闲」 |

随后通过空槽选择器重开两栏：状态仓库按档案 id 恢复到各自最后表页（A 第 13 页、
B 第 12 页），成功过的表走会话内 Blob 缓存即时呈现，**表网络请求 8 → 8，新增 0**；
再次关闭后活动仍为 0/0。

针对“下载到一半关掉”的更苛刻场景（场景 C，两张表响应各延迟 2 s，在途时关闭两栏）：

- 两个在途 `fetch` 均被 `AbortController` 联动取消，网络事件为
  `net::ERR_ABORTED`（断言 C1，验证 V4.1 同样观测到）；
- 关闭后发起的表请求 **0**，活动下载/重试队列归零（C2/C3）；
- 未被关闭的另一栏（V4 中右栏）在左栏关闭后照常加载成功，证明两栏生命周期隔离。

### 3.5 慢网与临时失败（`npm run verify` V4–V6）

- **V4 慢下载中关闭**：A 表响应延迟 2.5 s，在途关闭左栏 → A 请求
  `net::ERR_ABORTED`，关闭后无 A 新请求，台账无悬挂加载；右栏（含 250 ms 延迟
  的并发下载）最终 ready；重开 A 恢复原表页并加载成功；两栏关闭后活动归零。
- **V5 临时失败自动重试**：B 首表前两次请求被注入 `abort('failed')`，
  应用按 300/600 ms 退避重试，第 3 次成功（网络记录恰为 3 次请求，台账
  `retries=2, outcome=ok`），重试横幅与状态条可见；同期 A 正常就绪；
  关闭再重开 B/A 均命中 Blob 缓存，表请求数不变（3→3、1→1）。
- **V6 持续失败与手动恢复**：某表持续返回 503 时，应用完成首次 + 3 次退避重试
  （约 2.1 s）后进入错误态，显示原因与「重新加载本表」；路由恢复后点击重试成功；
  同页另一栏始终可用。
- 其余断言覆盖：双栏缩放/翻页互不回改（V1.3–V1.8，原 bug 的直接回归）、
  三种视口尺寸（1440×900 / 1280×720 / 1024×768）下页码/固定比例/归一化滚动比
  精确复位（V2，纵向比例误差 ≤ 0.001）、`#/doc/<id>` 单份直达与浏览器后退恢复
  页码/比例/滚动（V3）、未知档案错误面板可返回（V7）、全部 8 表顺序浏览与
  夹具索引一致性（V9）。**合计 46/46 通过**。

## 4. 指标口径与局限

- 时间指标基于 `performance.mark`（相对 `timeOrigin`）与 Resource Timing，
  在本机环回、headless、固定合成夹具下测得；绝对值随机器负载波动（首输入在
  30–46 ms 之间多次复测），但结构性结论（纯正文 0 表请求、关闭后 0 后台请求、
  在途请求被中止、重开 0 新请求、46 项断言全绿）是稳定门禁。
- 静态服务器不做压缩，因此 JS/CSS 的“传输字节”略大于 gzip 后体积；
  真实部署若启用 gzip/br，首屏传输会更小，懒加载边界与请求计数不变。
- 夹具图片为脚本绘制的确定性高精度表格光栅（含点阵文字与网格），规模（像素、
  行列、字节、sha256）固定，足以复现“几张高精度表并排审查”的资源与并发模型；
  它不代表真实扫描件的压缩率，但懒加载/中止/隔离逻辑与图片内容无关。

## 5. 产物与证据索引

- 自动报告：[`bench/results/report.md`](../bench/results/report.md)
- 原始指标：[`bench/results/latest.json`](../bench/results/latest.json)
- 验证结果：[`bench/results/verify-latest.json`](../bench/results/verify-latest.json)
- 夹具规模/哈希：[`bench/results/fixture-scale.json`](../bench/results/fixture-scale.json)
- 实测截图：`bench/results/shot-text-only.png`（纯正文双栏）、
  `shot-all-tables.png`（两栏最后一张高精度表）、`shot-reopened.png`（关闭重开后缓存呈现）
- 测试代码：[`scripts/verify.mjs`](../scripts/verify.mjs)、
  [`scripts/benchmark.mjs`](../scripts/benchmark.mjs)、
  [`scripts/lib/harness.mjs`](../scripts/lib/harness.mjs)
