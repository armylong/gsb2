# 基准分析 run-2026-12-08T20-50-56

- Node v22.23.5 · Chrome/158.0.8127.108 · puppeteer-core 26.0.0
- 轨迹：109 步（slow 66 + fling 43），终点 (982, 346) = 74.7166°C（直接读 f32 产物）

## 场景 `fast`（fast-frame，台账 108 条）

- 正确性：PASS，终点坐标 (982,346)，数值误差 0
- 鼠标事件时间戳 → 主线程绘制完成：avg 7.943 ms / p50 7.3 ms / p95 13.5 ms / p99 17.8 ms / max 17.9 ms
- 事件时间戳 → 处理开始（含排队/rAF 等待）：avg 7.742 ms / p95 13.4 ms / max 17.7 ms；轨迹末尾 20 条：等待 p95 13.7 ms / max 13.7 ms，端到端 p95 13.8 ms / max 13.8 ms
- 最后一点注入后页面状态收敛（Node 轮询）：2 ms
- 页面 LongTask（轨迹窗口）：0 个，合计 0 ms，最大 0 ms
- 帧间隔 rAF（轨迹窗口 4053ms，243 帧）：avg 16.666 ms / p50 16.7 ms / p95 16.7 ms / max 16.8 ms；>20ms 缺口 0 个，>33ms 0 个，>50ms 0 个
- CDP 指标增量：Task 0.144003s · Script 0.027556s · Layout 0.027043s · RecalcStyle 0.004078s；trace Paint 切片 252 个 / 合计 27.878ms / p95 0.153 ms
- Trace pointermove EventDispatch：108 次，avg 0.044 ms / p95 0.066 ms / max 0.075 ms

| 阶段计时（每条处理） | avg | p50 | p95 | max | 合计 |
| --- | --- | --- | --- | --- | --- |
| sampleMs | 0.026 ms | 0 ms | 0.1 ms | 0.3 ms | 2.8 ms |
| drawMs | 0.125 ms | 0.1 ms | 0.2 ms | 2.7 ms | 13.5 ms |
| domMs | 0.034 ms | 0 ms | 0.1 ms | 0.1 ms | 3.7 ms |
| totalMs | 0.201 ms | 0.2 ms | 0.3 ms | 2.8 ms | 21.7 ms |

网络阶段：
- **boot**：7 请求，2497184 B
  - `/index.html` Document 200 8129B 3.45ms
  - `/styles.css` Stylesheet 200 10989B 13.02ms
  - `/src/main.js` Script 200 10513B 9.66ms
  - `/src/viewer.js` Script 200 6496B 10.5ms
  - `/src/palette.js` Script 200 2653B 2.46ms
  - `/data/thermal-meta.json` Fetch 200 804B 6.29ms
  - `/data/thermal-display.i16` Fetch 200 2457600B 46.48ms
- **enable-sampling**：3 请求，4926993 B
  - `/src/sampling/sampling.js` Script 200 2550B 2.89ms
  - `/src/sampling/fast-strategy.js` Script 200 9243B 8.06ms
  - `/data/thermal-field.f32` Fetch 200 4915200B 10.77ms

## 场景 `legacy`（legacy-event，台账 109 条）

- 正确性：PASS，终点坐标 (982,346)，数值误差 0
- 鼠标事件时间戳 → 主线程绘制完成：avg 24.125 ms / p50 22.9 ms / p95 32.6 ms / p99 34.9 ms / max 35.1 ms
- 事件时间戳 → 处理开始（含排队/rAF 等待）：avg 7.377 ms / p95 14.9 ms / max 17.4 ms；轨迹末尾 20 条：等待 p95 14.9 ms / max 14.9 ms，端到端 p95 28.9 ms / max 28.9 ms
- 最后一点注入后页面状态收敛（Node 轮询）：1 ms
- 页面 LongTask（轨迹窗口）：0 个，合计 0 ms，最大 0 ms
- 帧间隔 rAF（轨迹窗口 6005ms，357 帧）：avg 16.853 ms / p50 16.7 ms / p95 16.7 ms / max 33.5 ms；>20ms 缺口 4 个，>33ms 3 个，>50ms 0 个
- CDP 指标增量：Task 1.932219s · Script 1.799376s · Layout 0.029817s · RecalcStyle 0.00321s；trace Paint 切片 255 个 / 合计 23.746ms / p95 0.198 ms
- Trace pointermove EventDispatch：108 次，avg 16.713 ms / p95 20.728 ms / max 23.31 ms

| 阶段计时（每条处理） | avg | p50 | p95 | max | 合计 |
| --- | --- | --- | --- | --- | --- |
| heatMs | 16.198 ms | 16.4 ms | 21.2 ms | 22.4 ms | 1765.6 ms |
| gridMs | 0.022 ms | 0 ms | 0.1 ms | 0.3 ms | 2.4 ms |
| sampleMs | 0.027 ms | 0 ms | 0.1 ms | 0.3 ms | 2.9 ms |
| fxMs | 0.009 ms | 0 ms | 0.1 ms | 0.3 ms | 1 ms |
| crossMs | 0.109 ms | 0.1 ms | 0.2 ms | 2.2 ms | 11.9 ms |
| domMs | 0.364 ms | 0.3 ms | 0.5 ms | 1.3 ms | 39.7 ms |
| renderMs | 16.339 ms | 16.6 ms | 21.4 ms | 25.2 ms | 1780.9 ms |
| totalMs | 16.748 ms | 16.9 ms | 21.7 ms | 26.8 ms | 1825.5 ms |

网络阶段：
- **boot**：7 请求，2497184 B
  - `/index.html` Document 200 8129B 3.62ms
  - `/styles.css` Stylesheet 200 10989B 6.38ms
  - `/src/main.js` Script 200 10513B 6.36ms
  - `/src/viewer.js` Script 200 6496B 1.9ms
  - `/src/palette.js` Script 200 2653B 1.85ms
  - `/data/thermal-meta.json` Fetch 200 804B 4.05ms
  - `/data/thermal-display.i16` Fetch 200 2457600B 10.67ms
- **enable-sampling**：4 请求，4938315 B
  - `/src/sampling/sampling.js` Script 200 2550B 3.16ms
  - `/src/sampling/fast-strategy.js` Script 200 9243B 4.75ms
  - `/data/thermal-field.f32` Fetch 200 4915200B 11.03ms
  - `/src/sampling/legacy-engine.js` Script 200 11322B 6.21ms

## 场景 `legacy-redraw-only`（legacy-event，台账 109 条）

- 正确性：PASS，终点坐标 (982,346)，数值误差 0
- 鼠标事件时间戳 → 主线程绘制完成：avg 24.648 ms / p50 23.3 ms / p95 33.1 ms / p99 37.2 ms / max 43 ms
- 事件时间戳 → 处理开始（含排队/rAF 等待）：avg 8.069 ms / p95 14.3 ms / max 17.6 ms；轨迹末尾 20 条：等待 p95 15.9 ms / max 15.9 ms，端到端 p95 37.2 ms / max 37.2 ms
- 最后一点注入后页面状态收敛（Node 轮询）：11 ms
- 页面 LongTask（轨迹窗口）：0 个，合计 0 ms，最大 0 ms
- 帧间隔 rAF（轨迹窗口 6235ms，364 帧）：avg 17.124 ms / p50 16.7 ms / p95 16.8 ms / max 33.4 ms；>20ms 缺口 10 个，>33ms 3 个，>50ms 0 个
- CDP 指标增量：Task 1.923103s · Script 1.79448s · Layout 0.017975s · RecalcStyle 0.002704s；trace Paint 切片 255 个 / 合计 21.948ms / p95 0.157 ms
- Trace pointermove EventDispatch：108 次，avg 16.602 ms / p95 24.561 ms / max 37.514 ms

| 阶段计时（每条处理） | avg | p50 | p95 | max | 合计 |
| --- | --- | --- | --- | --- | --- |
| heatMs | 16.214 ms | 15 ms | 24.2 ms | 36.9 ms | 1767.3 ms |
| gridMs | 0.017 ms | 0 ms | 0.1 ms | 0.2 ms | 1.9 ms |
| sampleMs | 0.007 ms | 0 ms | 0.1 ms | 0.1 ms | 0.8 ms |
| fxMs | 0.003 ms | 0 ms | 0 ms | 0.1 ms | 0.3 ms |
| crossMs | 0.072 ms | 0.1 ms | 0.2 ms | 0.6 ms | 7.9 ms |
| domMs | 0.248 ms | 0.2 ms | 0.4 ms | 0.5 ms | 27 ms |
| renderMs | 16.306 ms | 15.1 ms | 24.2 ms | 37 ms | 1777.4 ms |
| totalMs | 16.579 ms | 15.4 ms | 24.5 ms | 37.4 ms | 1807.1 ms |

网络阶段：
- **boot**：7 请求，2497184 B
  - `/index.html` Document 200 8129B 3.84ms
  - `/styles.css` Stylesheet 200 10989B 10.65ms
  - `/src/main.js` Script 200 10513B 10.67ms
  - `/src/viewer.js` Script 200 6496B 4.63ms
  - `/src/palette.js` Script 200 2653B 1.71ms
  - `/data/thermal-meta.json` Fetch 200 804B 1.66ms
  - `/data/thermal-display.i16` Fetch 200 2457600B 12.16ms
- **enable-sampling**：4 请求，4938315 B
  - `/src/sampling/sampling.js` Script 200 2550B 2.1ms
  - `/src/sampling/fast-strategy.js` Script 200 9243B 1.02ms
  - `/data/thermal-field.f32` Fetch 200 4915200B 3.53ms
  - `/src/sampling/legacy-engine.js` Script 200 11322B 1.43ms
