# 检查与验收清单

这份清单说明怎么自己复核「资源优先级演习台」的每一件交付物，以及每一步应该看到什么。

## 1. 两份生产入口是同一份东西

```bash
npm run build
node tools/check.mjs
```

应看到：

- `shared assets across entries: 9 byte-identical files` —— 样式表、共享脚本、两张主图、四张缩略图、星表在两个入口里 sha256 完全相同；
- 两个入口的差异只有 `index.html`（head 提示不同）和 `assets/js/entry.js`；
- 方案 A 的 `index.html` 预载高清图与全部可选资源，方案 B 的 `index.html` 完全不含高清图 URL；
- `records/analysis.json` 中每组慢网 × 每条路径下，两版首屏截图逐像素一致。

演习台页面顶部「两份产物确实是同一份东西」这个面板显示的也是同一份比对结果。

## 2. 高清图只给真正打开细节的访问

- 直接打开 <http://127.0.0.1:8787/priority/>，不动页面：详情层是 `hidden`，`#detail-image` 没有 `src`，网络面板里不会出现 `hero-hires.webp`。
- 点「打开高清细节」：`#detail-image` 的 `src` 在点击处理函数里才被赋值，网络面板出现且仅出现这一个新请求。
- 方案 A 相反：页面加载时 `#detail-image` 就被赋了 `src`，点击只是把已经下好的图显示出来。

`tools/check.mjs` 会核对：浏览路径下方案 B `hiresPlate.requestStartMs` 为空且点击阶段 0 字节；点击路径下方案 B 高清图请求时间晚于点击、方案 A 早于点击。

## 3. 两条路径都能完成

`node harness/run.mjs` 的每条记录里都有 `completion`：

- `completion.document.readyState === "complete"`；
- 点击路径另有 `completion.detail.stage === "ready"`、`imageComplete: true`、`imageWidth: 2400`。

演习台时间线每条入口右边的绿色标记就是这两项的实时结果。两组慢网下两条路径都通过（`tools/check.mjs` 会逐条断言）。

## 4. 关键图何时发现、何时开始、和谁抢网

演习台「请求时间线」面板：每条横条左端的细竖线是发现时刻，实色段是真正占用管道的区间，淡色尾巴是排队；关键图一行加粗描边。悬停标签给出「发现 X ms · 开始 Y ms」。

「关键图身边的竞争者」面板列出关键图自己的下载窗口内所有重叠请求、优先级、字节与重叠毫秒数。「Chrome 自己的发送顺序」面板则直接来自 Chrome trace 的 `ResourceSendRequest`，展示浏览器何时决定发出、排队多久、何时真正开始收字节。

## 5. 真实 Chrome 时间线与两版字节

```bash
npm run measure   # 2 慢网 × 2 入口 × 2 路径 = 8 次真实 Chrome 运行
npm run analyze
npm run report
```

- 原始记录：`records/<entry>-<path>-<preset>.json`（Network 事件、trace、页面时间线、截图路径）
- 汇总：`records/analysis.json`
- 报告：`docs/measurements.md`（逐慢网、逐路径的完整清单与结论）
- 字节表：`docs/bytes-by-phase.md`

## 6. 在演习台里重跑

打开 <http://127.0.0.1:8787/harness/>，选好慢网档位 / 路径 / 方案，点「按当前条件再跑一次」。服务会异步启动 `harness/run.mjs` 与 `harness/analyze.mjs`，跑完自动刷新页面数据。服务本身的静态响应不会被测量进程阻塞。

## 常见问题

- **没装 Chrome / 路径不对**：设置 `CHROME_BIN` 环境变量指向 Chrome 可执行文件。
- **想看原始 trace**：`SAVE_RAW_TRACE=1 node harness/run.mjs --preset slow-a --path click` 会把完整 trace 与 Network 事件写进记录（文件较大）。
- **改了素材**：`npm run assets && npm run build && npm run measure && npm run analyze && npm run report`。
