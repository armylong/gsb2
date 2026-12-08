# 地质剖面浏览器 · 缩略总览 + 分区细图按需加载（两版对比基准）

一个本机生成、可离线运行的地质剖面图浏览器：首屏只显示固定的剖面总览小图；
放大 / 平移进入细节后，按视口按需加载 10 个分区的 60 张固定细图图块，
支持滚轮缩放、拖拽平移、点击分区看一句说明、会话缓存辨认与细图失败时的缩略图兜底。
仓库同时提供**智能调度版**与**基线对照版**，以及在真实 Chrome 中执行同一段
快速缩放 / 平移脚本的 Playwright 基准，量化对比「同时在途请求、被使用图块比例、
画面响应时间」。

## 快速开始

环境：Python 3.10+（生成资产与基准用，需 Pillow、playwright）、Node 18+（仅语法自检可选）、
本机 Google Chrome（Playwright 以 `channel="chrome"` 驱动，无需额外下载浏览器）。

```bash
# 1) 生成本地固定资产（种子 49436，可复现；仓库已附带生成结果，可跳过）
python3 tools/generate_assets.py
#   -> web/assets/overview.png            总览小图 1920×768
#   -> web/assets/zones.json              10 个分区元数据（首屏轻量加载）
#   -> web/assets/tiles-manifest.json     60 张细图图块清单（进入细节才加载）
#   -> web/assets/tiles/zXX-rYcC.png      10 区 × 2 列 × 3 行 = 60 张细图

# 2) 启动带确定性延迟的本地服务器（140–400ms/图块，按 tile id 哈希，两版同条件）
python3 tools/serve.py --port 8765

# 3) 浏览器打开
#    智能调度版（交付版）： http://127.0.0.1:8765/index.html
#    基线对照版（v1 ）  ： http://127.0.0.1:8765/naive.html
```

交互：滚轮以光标为中心缩放；按住拖拽平移；点击分区（或右侧导航）弹出一句地质说明；
说明卡内「放大查看此分区细图」与顶栏「进入分区细图」可直接定位；「复位缩略」回到总览。
右侧面板实时显示每分区图块缓存进度（`z03 6/6`，全绿=整区齐）、缓存复用与取消计数；
回到已访问区域时，命中缓存的图块会闪现「缓存」角标并出现 Toast。

故障兜底演示（单独起一个注入故障的服务器）：

```bash
python3 tools/serve.py --port 8766 --fail z04-r1c1,z05-r0c0
# 打开 http://127.0.0.1:8766/index.html ，导航到 Z4 页岩夹煤层区
# 失败图块位置保留总览缩略图底层，画布出现琥珀虚线框与「细图缺失 · 缩略图兜底」角标，
# 底部横幅可重试，平移 / 点击分区不受影响。
```

## 跑对比基准（需求 5）

```bash
pip install pillow playwright          # 若环境尚未安装
python3 tools/run_bench.py             # 两版各 2 轮 + 故障场景，约 3 分钟
python3 tools/build_report.py          # 由 benchmark.json 生成 report.md / report.html
python3 tools/run_bench.py --runs 1 --skip-fault   # 快速自检（约 1 分钟）
```

产物在 `bench/results/`：

- `benchmark.json`：每轮全部请求记录（开始/结束/状态/发起时视口）、绘制事件、
  100ms 并发采样、rAF 帧分布、Playwright 网络层事件、落点校验、卡片文本、截图清单；
- `report.md` / `report.html`：中文对比报告（表格 + SVG 图表 + 截图）；
- `shots/`：两版在同一脚本关键时刻的截图与报告图表截图；
- `server-*.log`、`bench-run*.log`：服务器与基准运行日志（gitignore 忽略 `*.log`）。

基准脚本对两版执行**逐事件相同**的真实输入（Playwright 驱动本机 Chrome 158，
视口 1440×900）：10 段覆盖全部 10 个分区、跨区来回跳跃的快速「缩放 + 单次拖拽平移」
（每段到点停留 500ms），随后重返 z03 验证缓存、两次真实点击分区、点击复位按钮、收尾等待。
每段后用页面相机状态校验落点（`centerZone` 必须等于目标分区），两轮全部精确命中。

### 指标口径

| 指标 | 定义 |
|---|---|
| 同时在途请求 | 页面内 `window.__METRICS__` 对 fetch 开始/结束计数（峰值），并用 Playwright `request/finished/failed` 网络事件独立计数互证；另对请求区间做最大重叠扫描 |
| 被使用图块比例 | 渲染器只把**真正画进当前画面**的已解码图块上报为 used；报告同时给出「窗口内曾上屏/去重请求」累计口径与更严格的「落点视口所需图块在该段窗口内的到位覆盖率」 |
| 画面响应时间 | 每段 `leg-go` 页面性能时钟标记 → 目标分区首张图块 `noteTileDrawn` 事件的毫秒数；另统计重返 z03 的缓存命中响应与 rAF p95 |
| 竞速窗口 | 页面标记 `sweep-start → sweep-end`（10 段爆发 + 终点 900ms 观察），恢复/点击/复位阶段单列 |

网络条件对两版完全一致：服务器对每个 tile id 用 MD5 取确定性延迟（140–400ms），
所有响应 `Cache-Control: no-store`，避免浏览器 HTTP 缓存掩盖应用层缓存。

### 最近一次正式结果（每版 2 轮中位数，详见 `bench/results/report.md`）

| 指标 | 智能版 v2 | 基线版 v1 |
|---|---:|---:|
| 扫段峰值同时在途（应用层 / 网络层） | **6 / 8.5** | 30 / 30 |
| 过期请求取消（AbortController） | 38.5 次 | 0 |
| 10 个落点视口图块到位覆盖率 | **100%** | 80% |
| 竞速前段 z09 / z02 覆盖率（智能 vs 基线） | 100% / 60% | **20% / 0%** |
| z09 / z02 首屏响应中位数（智能 vs 基线，ms） | 453 / 844 | 1909.5 / 2081 |
| 10 段响应总中位 / rAF p95 / JS 错误 | 327.5 ms / 16.8 ms / 0 | 327.8 ms / 16.8 ms / 0 |

总中位两者接近，是因为基线的全量预取在风暴排空后（后 5 段）也把图块备齐；
差距集中在**快速换区的前几段**——这正是题目描述的痛点场景。智能版以固定 6 并发、
中心优先和过期取消，把在途请求压到浏览器同源连接数内，并保证当前位置优先上屏。
故障场景（`--fail z04-r1c1,z05-r0c0`）下智能版正确落点 Z4、记录 2 个失败图块、
显示兜底角标与横幅，且平移 / 点击说明全程可用、0 JS 错误。

## 架构与两版差异

```
tools/
  generate_assets.py     固定种子生成母图(3× 超采样) → 总览小图 + 60 图块 + JSON
  serve.py               标准库静态服务器 + 确定性延迟 + --fail 故障注入
  run_bench.py           Playwright 同脚本对比（两版 ×N 轮 + 故障场景）
  build_report.py        benchmark.json → report.md / report.html（SVG 图表）
web/
  index.html             智能调度版（交付版）
  naive.html             基线对照版（v1 反例）
  css/app.css            两版共用样式（data-tip 图表之外的 UI）
  js/common/
    metrics.js           请求/绘制/并发采样/帧耗时/标记采集
    camera.js            世界↔屏幕变换、光标中心缩放、指针拖拽、点击区分
    render.js            Canvas 渲染：总览底图 + 世界锚定图块 + 视口裁剪 + 角标
    geo.js               zones.json 加载与分区命中
    shell.js             两版共用外壳：懒加载门控、HUD、缓存面板、横幅、__APP__ 钩子
  js/smart/app.js        入口（动态 import ./loader.js）
  js/smart/loader.js     SmartLoader：视口裁剪 + 中心优先队列 + 6 并发 +
                         AbortController 取消（保留带策略）+ 会话缓存 + 失败集合/重试
  js/naive/app.js        入口
  js/naive/loader.js     NaiveLoader：视角涉及分区整区 6 块全发、无上限、不取消、
                         仅 id 去重、无缓存识别
  assets/                生成产物（overview.png / zones.json / tiles-manifest.json / tiles/）
bench/results/           基准数据、报告、截图（运行产物中的 *.log 不入库）
```

智能版的关键机制如何对应需求：

1. **固定资产 + 完整交互**：所有图片由脚本本机生成、路径与世界坐标写入清单；
   相机变换与 Canvas 绘制严格使用同一世界坐标系，图块与总览天然对齐。
2. **首屏轻量、细节资源懒加载**：首屏只有 `overview.png`（约 1.2MB）与 3KB `zones.json`；
   越过 1.5× 缩放阈值或点击按钮时，才动态 `import` 加载器并请求 `tiles-manifest.json`
   与图块（基准用网络事件断言 `lazyInitialOk=true`）。
3. **快速移动优先当前位置、旧画面不覆盖**：
   - 调度集合 = 与当前视口相交的图块（双向裁剪 + 64 世界单位预取边距）；
   - 按图块中心到视口中心距离排序，中心优先；
   - 并发上限 6；视角变化后，彻底离开「视口 + 240 保留带」的在途请求立即
     `AbortController.abort()`，解码完成后再查 `signal.aborted` 双重保险；
   - 所有图块按世界坐标绘制并做视口裁剪，过期响应即使晚到也不会错位覆盖当前画面。
4. **缓存辨认与失败兜底**：完成图块进入会话缓存（Blob URL + Image），重返旧区零请求；
   缓存命中时闪现「缓存」角标、Toast，并在侧栏按分区显示 `x/6` chips 与复用计数；
   总览缩略图始终是最底层，图块 500/网络失败时该格继续显示缩略内容，
   画布给琥珀虚线框与角标、顶部横幅与重试，平移/点击/说明不受影响。
5. **同脚本真实浏览器对比**：见上「跑对比基准」，原始数据与报告可复现。

## 手动验证建议

- 打开 `index.html`，DevTools Network 勾选 Slow 3G 或直接用 `serve.py` 的延迟，
  快速滚轮+拖拽横扫 10 个分区：Network 中智能版同时在途基本不超过 6，
  切走后旧图块请求出现 `(canceled)`；
- 横扫后回到 z03：面板对应 chip 变绿、出现「缓存」角标/Toast，Network 无新图块请求；
- 用 `--fail` 服务器验证兜底；
- `python3 tools/run_bench.py` 后打开 `bench/results/report.html` 查看图表与截图。

## 备注

- 资产为程序化生成的示意地质剖面（固定随机种子），不含任何外部图片/网络资源，可离线运行。
- 基准中的网络延迟是服务器端确定性模拟，用于让竞速/排队/取消行为可复现；
  真实网络下差异只会更明显。
- 仓库未引入 npm 依赖；浏览器自动化使用本机已安装的 Playwright Python 与 Google Chrome。
