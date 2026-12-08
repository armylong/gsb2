# 蜡版印痕 · 浏览器样页（任务 49441）

一个可在浏览器中查看**蜡版印痕**的样页：显示区常年只有一张固定的、可确定性重放的本地大图，
支持预览与选区调整；点击「保存 / 导出印痕」后才出现文件名、两种明确尺寸与压缩设置。
导出提供两版管线用于真实浏览器对照：

- **`worker`（新版，默认）**：导出依赖在打开面板时才动态加载；像素处理在 Web Worker 中分带执行，
  有进度、可取消、可改尺寸重新导出；任务代际防护保证旧任务晚到的结果不会触发过期下载。
- **`legacy`（旧版对照，`?engine=legacy`）**：同一套像素核在主线程一次性同步执行 + `toDataURL`
  同步编码，复现「导出大图时页面上别的按钮刹那间都点不动」的长任务冻结。

两版使用**同一张图、同一选区、同一尺寸与设置**，由 Playwright + 真实 Chromium 对**生产构建**
记录导出包请求、生成期间 Long Tasks 与真实按键响应，并自动校验产物一致性。

## 快速开始

```bash
npm install
npm run gen:image     # 固定种子生成 public/test-rubbing.png（4960×7016，重复运行字节一致）
npm run dev           # 开发服务器
npm run build         # 类型检查 + 生产构建到 dist/
npm run preview       # 托管生产构建（默认 4319 端口）
```

打开 `http://localhost:4319/`（新版 Worker）或 `http://localhost:4319/?engine=legacy`（旧版对照）。

## 一键真实浏览器对照

```bash
npm run bench
```

该命令会：`vite build` → 在 4321 端口启动 `vite preview` → 用 Playwright 自带的真实 Chromium
依次跑 worker / legacy 性能场景与功能场景 → 用 Node 解码下载产物做像素级校验 → 生成：

- `benchmark/results/report.md` —— 两版对照报告（网络包、长任务、按键延迟、一致性、检查清单）
- `benchmark/results/metrics.json` —— 全部原始指标
- `benchmark/results/screenshots/` —— 首屏 / 面板 / 生成后 / 取消重导截图
- `benchmark/results/traces/perf-*.zip` —— Playwright trace（`npx playwright show-trace <file>`）
- `benchmark/results/network/har-*.har` —— 生产构建请求 HAR
- `benchmark/results/downloads/` —— 两尺寸 / 两引擎 / 质量档 / 选区 / 取消重导的真实下载产物

也可以先 `npm run preview`（4319），再 `npm run bench:server` 复用外部服务器。

### 最近一次实测摘要（`npm run bench`，45/45 检查通过，2026-12-09）

同一生产构建、同一张 `test-rubbing.png`（sha256 `87a2faeb…`）、同一 CROP_A 选区、高清 4960×7016、JPEG q85，
真实 Chromium 159（Playwright 1.65.2）headless 对照：

| 生成窗口指标（24 次方向键突发期间） | 旧版 `legacy`（主线程同步） | 新版 `worker`（Worker 分片） |
| --- | ---: | ---: |
| 最长 Long Task / 累计 | 522 ms / 727 ms（2 段） | **0 ms / 0 ms（无长任务）** |
| 按键排队延迟 p95 / max | **510.7 / 510.7 ms** | 0.4 / 1.4 ms |
| 按键→下一帧 max | **707.2 ms** | 27.5 ms |
| Event Timing keydown 输入延迟 max | 510.6 ms | 1.3 ms |
| 下载产物（字节 / sha 前缀） | 5,550,498 B / `f9409ea4…` | 5,673,741 B / `04d848f7…` |

功能校验：标准版 2480×3508 与高清版 4960×7016 尺寸精确；高清 2× 下采样与标准版亮度相关 0.9947
（MAE 3.4）；导出内容与源选区参照相关 0.995，换选区后交叉相关仅 0.005；worker/legacy 同参数产物
相关 0.9991；q40/q95 文件 0.49 MB / 3.60 MB 符合设置；取消后 4 秒零下载；改尺寸重导只落一份
`stale-c.jpg`（2480×3508，与同参数标准版字节完全相同）；代际防护乱序自检 `{committed:[2], discarded:[1]}`。
网络时间线证实：入口包 `app-*.js` 首屏加载，`chunk-dialog-*.js` 在点击打开导出后才请求，
`worker-export.worker-*.js` 在点击开始导出后才请求，legacy 页面永不请求 worker 包。
完整数据与逐键记录见 [`benchmark/results/report.md`](benchmark/results/report.md) 与 `metrics.json`。

## 需求与实现对照

| 需求 | 实现 |
| --- | --- |
| 可重放的本地大图，能预览并调选区，导出两种明确尺寸 | `scripts/generate-image.mjs` 固定种子零依赖生成 4960×7016 PNG + sha256 元数据；`src/crop.ts` 指针框选/八控制点/方向键微调；尺寸固定为标准版 `2480×3508`（A4@300dpi）与高清版 `4960×7016`（A4@600dpi，恰为标准版 2×） |
| 预览入口独立，导出依赖打开导出时再加载 | `src/main.ts` 只静态加载预览/选区/探针；`src/preview.ts` 在按钮点击时 `await import('./export/dialog')`；构建产物中 `app-*.js` 与 `chunk-dialog-*.js`、`worker-export.worker-*.js` 分离，基准脚本校验首屏不请求导出 chunk |
| 进度、取消、改尺寸重导、旧任务不产生过期下载 | `src/export/dialog.ts` 任务代际 `JobGeneration`（只有最新代可提交下载）；Worker 版取消即 `terminate()`；进行中改表单出现「用新设置重新导出」；基准覆盖取消后 4s 无下载、旧高清被新标准取代只落一份 `stale-c.jpg`，并调用应用内真实 `JobGeneration` 乱序自检 |
| 两尺寸结果与选区、文件大小、设置一致，生成中仍能调预览 | 导出开始时快照选区/参数；`bench` 解码两版产物做 2× 下采样相关性、源图选区参照相关性、跨选区 discrimination、质量档体积排序、worker/legacy 同参数像素对照；生成期间基准脚本持续按方向键并移动选区 |
| 真实浏览器记录生产构建的导出包请求、长任务、按键响应，同图对照两版 | `scripts/bench/run-benchmark.mjs` + `src/perf/probe.ts`（LongTask / EventTiming / 按键派发延迟 / 帧间隔）；报告见 `benchmark/results/report.md` |

## 目录结构

```
scripts/
  image-spec.mjs            # 图规格 / 固定选区 / 尺寸预设（生成器与基准共享）
  generate-image.mjs        # 确定性蜡版印痕大图生成器（内置 PNG 编码器）
  bench/run-benchmark.mjs   # 真实浏览器两版对照 + 产物校验 + 报告
  bench/smoke.mjs           # 手动冒烟脚本（可选）
src/
  main.ts / preview.ts      # 预览入口（静态包，不含导出）
  crop.ts                   # 选区交互与几何换算
  styles.css                # 档案/拓片风格样式
  perf/probe.ts             # 性能探针 → window.__WAX_PERF__
  config.ts / types.ts      # 常量与 window 钩子契约
  export/
    dialog.ts               # 导出面板（懒加载 chunk）：表单/进度/取消/重导/代际防护
    pipeline.ts             # 两版共享的像素核与分带强化
    export.worker.ts        # Worker 管线（OffscreenCanvas + 分带 + convertToBlob）
    worker-client.ts        # Worker 客户端（ImageBitmap 转移 / cancel terminate）
    legacy-exporter.ts      # 旧版主线程同步管线（对照）
    job-token.ts            # 任务代际防护
    protocol.ts / runner.ts
public/
  test-rubbing.png          # 生成的测试大图（43 MiB，可随时重新生成）
  test-rubbing.meta.json    # 尺寸 / 种子 / 字节数 / sha256
benchmark/results/          # 基准记录与报告（运行 npm run bench 后产出）
```

## 自动化钩子

页面暴露三个全局对象供基准/自动化使用：

- `window.__WAX_STATE__`：引擎、图片状态、当前选区、当前任务（进度样本/结果/错误）、下载记录；
- `window.__WAX_PERF__`：`longtasks`、`events`、`keys`（按键派发延迟）、`marks`、`frameIntervals`；
- `window.__WAX__`：`setCrop/getCrop/resetCrop/openExportDialog` 与 `exportApi.selftestStaleGuard()`。
