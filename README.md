# 乐器课照片选片小样 · 懒加载对照

给乐器老师整理照片的选片原型。核心是用**同一套页面、同一个真实 Chrome**，对比两种缩略图加载策略在
「展开批次 → 快速纵向滚动 → 停下」过程中的**网络请求、图像解码、帧与布局**差异，并明确区分
「没取到的图」和「取了但没显示的图」。

## 目录结构

```
site/
  index.html          入口页（只静态加载浅览所需脚本）
  styles.css          骨架/网格/错误态样式，宽高比占位保证不跳动
  js/
    main.js           入口脚本；批次视图 batch-view.js 在展开时才动态 import
    store.js          全局状态 + renderToken（换批次/换视图递增，防过期回调）
    debug.js          运行期事件记录 window.__pick
    photo-card.js     <photo-card> 自定义元素：懒/急加载、重试、token+loadSeq 双闸
    lazy-loader.js    IntersectionObserver 懒加载器（150% 视口预取）
    overview.js       浅览视图（每批次仅 4 张封面）
    batch-view.js     展开批次的全量缩略网格（lazy / eager 共用，只换加载策略）
    hud.js            右下角实时计数
  data/manifest.json  样图清单（由生成器产出）
  data/flaky.json     抖动失败配置（某路径前 N 次请求 500）
  samples/batch-*/*.png  本地样图
tools/
  generate-samples.mjs  纯 Node 生成可重复样图（横竖方比例、缺图、抖动失败）
  server.mjs            静态服务器 + 404/500 失败注入 + 可选延迟
  measure.mjs           puppeteer-core 驱动系统 Chrome，产出 reports/
  screenshots.mjs       人工核对用截图
reports/                测量结果（*-trace.json 已被 gitignore）
```

## 快速开始

```bash
npm install
npm run gen          # 生成 site/samples 与 data/manifest.json（确定性，可重复）
npm run serve        # http://localhost:8123
# 另开一个终端：
npm run measure      # 跑 lazy/eager 两版 + 可靠性场景，产出 reports/summary.md
npm run shots        # 生成 reports/shots/*.png 截图
```

浏览器打开后：

- 浅览页每个批次只显示 4 张封面；点「展开本批全看」才加载批次视图代码并渲染整批缩略网格。
- 顶部可切换 **懒加载 / 全量立即加载（对照版）**，切换后当前批次重挂载。
- URL 也可预设：`/?strategy=eager`、`/?batch=batch-a`。

## 样图设计（可重复）

- 纯 Node（zlib）手写 PNG 编码，无第三方图像库；固定随机种子，每次生成结果一致。
- 三种宽高比循环：横图 288×216、竖图 216×288、方图 240×240，图内带编号与几何装饰。
- 固定位置注入两类异常：
  - **缺图**：每 17 张 1 张，服务器对该路径永久返回 404；
  - **抖动失败**：每 11 张 1 张，前两次请求 500、第三次起成功，用于演示重试。
- 服务器支持 `LATENCY_MS` 环境变量给图片注入固定延迟，模拟真实网络并制造可复现的竞态。

## 关键实现点（对应需求）

1. **浅览与展开分离、按需取码取图**
   - 浅览只创建 12 个封面卡（每批 4 张），其余缩略图连 DOM 都没有，更不会发图片请求。
   - `batch-view.js` 通过动态 `import()` 在点击展开时才加载，浅览阶段的脚本请求清单里没有它。
   - 测量报告第 1 节单独列出浅览入口的全部脚本与图片请求。

2. **懒加载只给“即将显示”的图花成本**
   - 卡片骨架先按图片真实宽高比（`aspect-ratio`）占位，`<img>` 绝对定位叠在骨架上，
     图片成功/失败/晚到都不改变盒子尺寸（报告中 CLS≈0.006，接近 0）。
   - 懒加载用独立 `IntersectionObserver`，`rootMargin: 150% 0px` 只预取视口前后约 1.5 屏。
   - 另有一个**不带外扩 margin** 的观察器专门判定「真实进入视口」，用于区分预取与显示。
   - 不使用原生 `loading="lazy"`，所有取图都由代码显式 `startLoad()`，统计口径完全可控。

3. **缺图重试 + 换批次防覆盖（双闸）**
   - 每张卡持有 `renderToken`（视图/批次切换时全局递增）和 `loadSeq`（本卡每次重试递增）。
   - 图片 `onload/onerror` 回调先核对 `loadSeq`（旧重试回调作废），再核对 `renderToken`
     （旧批次回调作废，只发 `stale:drop` 事件、绝不触碰当前 DOM）。
   - 测量的可靠性场景用 300ms 延迟强制让旧请求在新 token 生效后回包，断言过期回调被丢弃。

## 测量方法与读数

`measure.mjs` 对每版各起独立 server（端口随机）和独立 user-data-dir（无缓存、flaky 计数重置），
通过 Chrome DevTools Protocol 同时采集：

- **Network 域**：每个请求的状态码、字节、按 wall-time 划分到
  `entry / expand / scroll / after` 四个阶段，并完整保留重试的多次状态码。
- **Tracing**：开启 `devtools.timeline` 与 frame 类别，统计 `Decode Image`、`ImageDecodeTask`、
  `DrawFrame`、`DroppedFrame`；trace 时钟用 `navigationStart` 对齐页面 `performance.now()`。
- **页面内**：rAF 帧间隔、`longtask`、`layout-shift`（CLS），以及所有卡片的终态/滚动前快照。

图片四分类（报告第 5 节，滚动前 + 终态两个时点）：

| 分类 | 含义 |
|---|---|
| 没取到 | 从未 `startLoad`，网络层无请求 |
| 取了但没显示 | 已发请求，但卡片从未真实进入视口 |
| 已显示加载中/失败 | 进了视口，仍在加载或处于错误态 |
| 已显示已加载 | 进了视口且图片加载完成 |

### 一个重要机制：取了 ≠ 解码

Chrome 只对**真正要上屏绘制**的图片做位图解码，离屏 `<img>` 即使已下载完成也不会解码。
因此两版「最终解码事件数」接近，懒加载在本场景的主要收益是**网络请求/带宽与并发压力**，
解码都被推迟到滚动期按需发生。报告第 0、3 节用「滚动前请求数 vs 滚动前解码事件数」量化了这一点。
图片更大、网络更慢或批次更长时，滚动期的解码与长任务差异会更明显。

## 复现实验稳定性说明

- 样图与异常位置由固定种子决定；每轮测量独立 server 与浏览器配置，结果可重复。
- 本仓库图片较小（约 1–2KB/张），两版帧间隔都稳定在 ~16.6ms（60fps）、无丢帧；
  这是小样素材的预期结果，差异主要体现在请求时序而非掉帧。
- 想放大差异可调大 `tools/generate-samples.mjs` 的图片尺寸/批次数量，或调高 server 的 `LATENCY_MS`。
