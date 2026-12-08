# 蜡版印痕样页 · 真实浏览器两版对照报告

- 生成时间（UTC）：2026-12-08T21:06:42.604Z
- 被测服务：**生产构建** http://127.0.0.1:4321（vite preview 托管 dist 产物）
- 浏览器：Playwright 1.65.2 自带真实 Chromium 159.0.8154.6（headless，1440×900）
- 对照图：`test-rubbing.png` 4960×7016，43.50 MiB，sha256 `87a2faeb51ef9cb5617b191efcb8f73e…`（固定种子可重放）
- 对照参数：选区 CROP_A={"x":620,"y":877,"w":3720,"h":5262}；两版均导出 **高清版 4960×7016**，JPEG 质量 0.85
- 构建产物：app-BFywJsQr.js, chunk-dialog-BI0pnVOx.js, worker-export.worker-b8HiDSH_.js
- 检查项：**45/45 通过**

## 1. 结论

| 指标（任务生成窗口） | 旧版 legacy（主线程同步） | 新版 worker（Worker 分片） |
|---|---:|---:|
| 最长 Long Task | **522 ms** | 0 ms（窗口内无长任务） |
| Long Task 总数 / 总时长 | 2 个 / 727 ms | 0 个 / 0 ms |
| 按键排队延迟 p95 / max（页面探针，24 次方向键突发） | 510.7 / **510.7 ms** | 0.4 / 1.4 ms |
| 按键→下一帧 中位 / p95 / max | 9.5 / 707.2 / **707.2 ms** | 11.9 / 20 / 27.5 ms |
| Event Timing keydown 输入延迟 max | 510.6 ms | 1.3 ms |
| 慢帧(>100ms) / 总帧 | 2 / 215 | 0 / 224 |
| 导出任务内耗时（Worker/页面测量） | 861.1000000014901 ms | 1596.7000000029802 ms |
| 下载文件大小 | 5.29 MiB | 5.41 MiB |

旧版在主线程执行大图缩放与 3480 万像素的 3×3 强化、同步 JPEG 编码，任务窗口内出现 2 段 Long Task、累计 727ms（单段最长 522ms）；24 次方向键突发中，按键到下一帧的最大延迟达 707.2ms（排队延迟 max 510.7ms），页面按钮在阻塞期间“点不动”被稳定复现。新版把图片解码、缩放、像素强化与编码全部放进 Worker，同一任务窗口主线程 Long Task 最长仅 0ms（共 0ms），按键到下一帧最大 27.5ms、排队 p95 0.4ms，生成期间选区仍可被方向键连续调整。两版产物像素相关 0.9991（见第 4 节），说明对照的是同一张图、同一选区与同一设置。

## 2. 生产构建的导出包请求（懒加载边界）
### worker（http://127.0.0.1:4321/?engine=worker）

| 资源 | 阶段 | 编码体积 | 传输体积 | 页面时钟 startTime(ms) |
|---|---|---:|---:|---:|
| `app-BFywJsQr.js` | 首屏入口（静态） | 4.5 KB | 4.8 KB | 11.9 |
| `chunk-dialog-BI0pnVOx.js` | **点击“保存/导出”打开面板时才请求** | 5.7 KB | 6.0 KB | 897.1（打开标记 842） |
| `worker-export.worker-b8HiDSH_.js` | **点击“开始导出”后才请求（Worker）** | 1.5 KB | 1.7 KB | 1356.6（任务开始标记 1349） |
| `test-rubbing.png` | 首屏测试大图 | 43.50 MiB | 43.50 MiB | 耗时 118.1 ms |

完整请求记录见 `benchmark/results/network/har-worker.har` 与 `metrics.json -> runs.worker.network`；Playwright trace：`benchmark/results/traces/perf-worker.zip`（可用 `npx playwright show-trace …` 打开）。

### legacy（http://127.0.0.1:4321/?engine=legacy）

| 资源 | 阶段 | 编码体积 | 传输体积 | 页面时钟 startTime(ms) |
|---|---|---:|---:|---:|
| `app-BFywJsQr.js` | 首屏入口（静态） | 4.5 KB | 4.8 KB | 4.5 |
| `chunk-dialog-BI0pnVOx.js` | **点击“保存/导出”打开面板时才请求** | 5.7 KB | 6.0 KB | 824.8（打开标记 784） |
| `test-rubbing.png` | 首屏测试大图 | 43.50 MiB | 43.50 MiB | 耗时 89.8 ms |

完整请求记录见 `benchmark/results/network/har-legacy.har` 与 `metrics.json -> runs.legacy.network`；Playwright trace：`benchmark/results/traces/perf-legacy.zip`（可用 `npx playwright show-trace …` 打开）。

## 3. 生成期间长任务与按键响应（原始数据摘要）
### worker

长任务（生成窗口，>50ms 全部列出）：
无 >50ms 长任务。

按键突发：24 次 ArrowRight，间隔 120ms（点击开始后立即并发，全程约 3.3s）。

按键排队延迟（事件时间戳→捕获监听）：n=23 中位 0.1 · p95 0.4 · max 1.4（ms）
按键→下一帧延迟：n=23 中位 11.9 · p95 20 · max 27.5（ms）；Event Timing keydown 输入延迟：n=22 中位 0.1 · p95 0.4 · max 1.3（ms）。

| 按键 | at(ms) | 排队延迟(ms) | 到下一帧(ms) |
|---|---:|---:|---:|
| ArrowRight (ArrowRight) | 1355 | 1.4 | 27.5 |
| ArrowRight (ArrowRight) | 1493 | 0.1 | 20 |
| ArrowRight (ArrowRight) | 1616 | 0.1 | 13.6 |
| ArrowRight (ArrowRight) | 1942 | 0.2 | 5.1 |
| ArrowRight (ArrowRight) | 2156 | 0 | 7.5 |
| ArrowRight (ArrowRight) | 2280 | 0.1 | 0.7 |
| ArrowRight (ArrowRight) | 2404 | 0.3 | 2.5 |
| ArrowRight (ArrowRight) | 2527 | 0.2 | 17.1 |
| ArrowRight (ArrowRight) | 2648 | 0.4 | 11.9 |
| ArrowRight (ArrowRight) | 2772 | 0.4 | 3.1 |
| ArrowRight (ArrowRight) | 2895 | 0.1 | 19.7 |
| ArrowRight (ArrowRight) | 3019 | 0.1 | 17.8 |
| ArrowRight (ArrowRight) | 3142 | 0.1 | 12.4 |
| ArrowRight (ArrowRight) | 3265 | 0 | 15.9 |
| ArrowRight (ArrowRight) | 3388 | 0.1 | 9.1 |
| ArrowRight (ArrowRight) | 3512 | 0.1 | 2.2 |
| ArrowRight (ArrowRight) | 3634 | 0 | 12.5 |
| ArrowRight (ArrowRight) | 3758 | 0.2 | 5.1 |
| ArrowRight (ArrowRight) | 3881 | 0.1 | 16 |
| ArrowRight (ArrowRight) | 4005 | 0.1 | 9.3 |
| ArrowRight (ArrowRight) | 4126 | 0.1 | 4.1 |
| ArrowRight (ArrowRight) | 4249 | 0.1 | 14.2 |
| ArrowRight (ArrowRight) | 4372 | 0.2 | 8.4 |

帧间隔：n=224 中位 16.7 · p95 33.3 · max 33.4（ms）；>100ms 卡顿帧 0/224。

### legacy

长任务（生成窗口，>50ms 全部列出）：

| startTime(ms) | duration(ms) |
|---:|---:|
| 1465 | 522 |
| 1988 | 205 |

按键突发：24 次 ArrowRight，间隔 120ms（点击开始后立即并发，全程约 3.7s）。

按键排队延迟（事件时间戳→捕获监听）：n=14 中位 0.1 · p95 510.7 · max 510.7（ms）
按键→下一帧延迟：n=14 中位 9.5 · p95 707.2 · max 707.2（ms）；Event Timing keydown 输入延迟：n=12 中位 0.1 · p95 510.6 · max 510.6（ms）。

| 按键 | at(ms) | 排队延迟(ms) | 到下一帧(ms) |
|---|---:|---:|---:|
| ArrowRight (ArrowRight) | 1344 | 0.2 | 37.9 |
| ArrowRight (ArrowRight) | 1988 | 510.7 | 707.2 |
| ArrowRight (ArrowRight) | 2316 | 0.2 | 3.4 |
| ArrowRight (ArrowRight) | 2439 | 0.1 | 1 |
| ArrowRight (ArrowRight) | 2562 | 0.1 | 10.7 |
| ArrowRight (ArrowRight) | 2685 | 0.1 | 3.8 |
| ArrowRight (ArrowRight) | 2809 | 0.1 | 13.4 |
| ArrowRight (ArrowRight) | 2932 | 0.2 | 7.2 |
| ArrowRight (ArrowRight) | 3056 | 0.1 | 0.6 |
| ArrowRight (ArrowRight) | 3178 | 0.1 | 12.4 |
| ArrowRight (ArrowRight) | 3301 | 0.1 | 6.5 |
| ArrowRight (ArrowRight) | 3423 | 0.1 | 17.4 |
| ArrowRight (ArrowRight) | 3546 | 0.2 | 9.5 |
| ArrowRight (ArrowRight) | 3670 | 0.2 | 3.9 |

帧间隔：n=215 中位 16.7 · p95 16.8 · max 566.7（ms）；>100ms 卡顿帧 2/215。

## 4. 功能与一致性校验

### 4.1 下载产物

| 文件 | 尺寸 | 字节 | sha256(前16) |
|---|---:|---:|---|
| `perf-worker-hd-q85.jpg` | 4960×7016 | 5,673,741 | `04d848f71ba97e01` |
| `perf-legacy-hd-q85.jpg` | 4960×7016 | 5,550,498 | `f9409ea4f2b87258` |
| `workerStd → consist-worker-std.jpg` | 2480×3508 | 1,729,150 | `106fcf545792734a` |
| `workerHd → consist-worker-hd.jpg` | 4960×7016 | 5,673,741 | `04d848f71ba97e01` |
| `qualityLow → quality-low.jpg` | 2480×3508 | 492,233 | `2073c9e9c921d06a` |
| `qualityHigh → quality-high.jpg` | 2480×3508 | 3,601,251 | `ab39533c152d16c5` |
| `cropB → cropb-worker-std.jpg` | 2480×3508 | 1,645,913 | `a4df72b408800fde` |
| `png → format-worker-png.png` | 2480×3508 | 21,126,884 | `6954a63a1eb832c9` |
| `legacyHd → parity-legacy-hd.jpg` | 4960×7016 | 5,550,498 | `f9409ea4f2b87258` |
| `stale-c-standard.jpg` | 2480×3508 | 1,729,150 | `106fcf545792734a` |

### 4.2 像素一致性度量（Node 解码比对）

- 两尺寸一致：高清版 2× 盒式下采样 → 标准版：MAE/通道 = **3.4**，亮度相关 = **0.9947**。
- 选区映射：CROP_A 产物 vs 源图同选区双线性参照 corr=0.9951；CROP_B 产物 vs B 参照 corr=0.9954，vs A 参照 corr=0.0054。
- 跨引擎同参数（worker vs legacy 高清）：MAE/通道 = **1.46**，亮度相关 = **0.9991**，字节完全相同 = false。

### 4.3 取消与过期任务

- 取消：进度到 35% 后取消，任务状态 `canceled`；取消后 4 秒下载事件：0 个。
- 改尺寸重导：旧高清任务 progress≥35% 时改为 standard 并点击“用新设置重新导出”；最终下载事件 = ["stale-c.jpg"]；最终任务 `done/a4-standard`。
- 代际防护自检（应用内 JobGeneration 真实代码，乱序完成 B=2 先、A=1 后）：{"committed":[2],"discarded":[1],"order":[2,1]}。

## 5. 检查清单

| 检查 | 结果 | 证据 |
|---|---|---|
| perf-worker 导出尺寸=4960×7016 | ✅ 通过 | 4960×7016, 5673741 B |
| perf-legacy 导出尺寸=4960×7016 | ✅ 通过 | 4960×7016, 5550498 B |
| worker 标准版尺寸=2480×3508 | ✅ 通过 | {"width":2480,"height":3508} |
| worker 高清版尺寸=4960×7016 | ✅ 通过 | {"width":4960,"height":7016} |
| CROP_B 产物尺寸=2480×3508 | ✅ 通过 | {"width":2480,"height":3508} |
| PNG 产物尺寸=2480×3508 且为 PNG | ✅ 通过 | format-worker-png.png |
| legacy 跨版对照产物尺寸=4960×7016 | ✅ 通过 | {"width":4960,"height":7016} |
| 过期重导产物尺寸=2480×3508 | ✅ 通过 | {"width":2480,"height":3508} |
| 两尺寸内容一致（高清2×下采样 vs 标准版） | ✅ 通过 | MAE/通道=3.4, 亮度相关=0.9947 |
| CROP_A 导出与源选区参照高相关 | ✅ 通过 | corr=0.9951, MAE=11.98 |
| CROP_B 导出与 CROP_B 选区参照高相关 | ✅ 通过 | corr=0.9954, MAE=11.86 |
| 不同选区产物对应各自选区（交叉相关 discrimination） | ✅ 通过 | CROP_B产物 vs B参照=0.9954；vs A参照=0.0054 |
| 压缩设置生效：q95 文件 > q40 文件 | ✅ 通过 | q40=492233 B, q95=3601251 B |
| PNG 无损体积大于 JPEG q85 | ✅ 通过 | png=21126884 B, jpeg85=1729150 B |
| 产物记录完整：workerStd | ✅ 通过 | consist-worker-std.jpg 1729150 B |
| 产物记录完整：workerHd | ✅ 通过 | consist-worker-hd.jpg 5673741 B |
| 产物记录完整：qualityLow | ✅ 通过 | quality-low.jpg 492233 B |
| 产物记录完整：qualityHigh | ✅ 通过 | quality-high.jpg 3601251 B |
| 产物记录完整：cropB | ✅ 通过 | cropb-worker-std.jpg 1645913 B |
| 产物记录完整：png | ✅ 通过 | format-worker-png.png 21126884 B |
| 产物记录完整：legacyHd | ✅ 通过 | parity-legacy-hd.jpg 5550498 B |
| worker/legacy 同参数产物内容一致 | ✅ 通过 | corr=0.9991, MAE=1.46, 字节相同=false |
| 取消场景任务状态=canceled | ✅ 通过 | status=canceled, progress=0.34566704675028503 |
| 取消后 4 秒内无下载 | ✅ 通过 | [] |
| 改尺寸重导只产生一份最新尺寸下载 | ✅ 通过 | events=["stale-c.jpg"] |
| 重导最终任务为 standard 且 done | ✅ 通过 | {"id":5,"status":"done","presetId":"a4-standard","downloadName":"stale-c.jpg","bytes":1729150} |
| 代际防护自检：仅最新任务提交 | ✅ 通过 | {"committed":[2],"discarded":[1],"order":[2,1]} |
| [worker] 初始入口包存在 | ✅ 通过 | app-BFywJsQr.js |
| [worker] 导出 chunk 在打开面板后才请求 | ✅ 通过 | chunk.start=897.1, openMark=842 |
| [worker] Worker 包在开始导出后才请求 | ✅ 通过 | worker.start=1356.6, jobStart=1349 |
| [worker] 首屏未提前加载导出依赖 | ✅ 通过 | 无 |
| [legacy] 初始入口包存在 | ✅ 通过 | app-BFywJsQr.js |
| [legacy] 导出 chunk 在打开面板后才请求 | ✅ 通过 | chunk.start=824.8, openMark=784 |
| [legacy] Worker 包在开始导出后才请求 | ✅ 通过 | legacy 无 worker 包（符合预期） |
| [legacy] 首屏未提前加载导出依赖 | ✅ 通过 | 无 |
| [对照] Worker 生成窗口主线程无 >200ms 长任务 | ✅ 通过 | max=0ms total=0ms 窗口 1349→2990 |
| [对照] Legacy 旧版复现 >500ms 主线程长任务 | ✅ 通过 | max=522ms total=727ms 窗口 1341→2203 |
| [对照] Worker 生成期间方向键排队延迟 p95 < 20ms | ✅ 通过 | queueLag 中位=0.1 p95=0.4 max=1.4ms；帧延迟 p95=20 |
| [对照] Worker 生成期间按键到下一帧 max < 150ms | ✅ 通过 | frameDelay 中位=11.9 p95=20 max=27.5ms |
| [对照] Legacy 生成期间出现 >250ms 按键帧延迟（冻结可感知） | ✅ 通过 | frameDelay 中位=9.5 p95=707.2 max=707.2ms；排队 max=510.7ms；EventTiming 输入延迟 max=510.6ms |
| [对照] Legacy 按键帧延迟最大值 > Worker 的 5 倍 | ✅ 通过 | legacyMax=707.2ms vs workerMax=27.5ms |
| [对照] 生成窗口长任务总时长 worker 不足 legacy 的 1/5 | ✅ 通过 | worker=0ms vs legacy=727ms |
| [对照] 两版均为单次任务（job id=1，无重复触发） | ✅ 通过 | workerJobId=1 legacyJobId=1 |
| [对照] Worker 版页面无 pageerror | ✅ 通过 | 无 |
| [对照] Legacy 版页面无 pageerror | ✅ 通过 | 无 |

## 6. 复现方式

```bash
npm install
npm run gen:image     # 固定种子重放 public/test-rubbing.png（字节一致）
npm run bench         # 构建生产包 + 启动 vite preview + Playwright 两版对照 + 校验 + 出报告
# 或：npm run build && npm run preview 后，另开终端 npm run bench:server
```

人工对照：打开 `http://localhost:4319/?engine=worker` 与 `http://localhost:4319/?engine=legacy`，
分别点“保存/导出印痕”→ 选高清版 → 开始导出，生成期间按方向键/点击其他按钮观察响应差异；
截图见 `benchmark/results/screenshots/`，trace 见 `benchmark/results/traces/`。
