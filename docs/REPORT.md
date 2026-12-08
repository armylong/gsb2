# 热成像读图页 · 真实 Chrome 性能取证报告（任务 49440）

- 定版证据运行：`bench/results/run-2026-12-08T20-50-56/`
- 归档精选证据：[`evidence/run-2026-12-08T20-50-56/`](evidence/run-2026-12-08T20-50-56/)（本报告所有截图、JSON 均来自该次真实运行）
- 被测浏览器：**本机 Google Chrome 158.0.8127.108**（系统安装的正式版，无头模式），由 `puppeteer-core@26.0.0` 通过 CDP 驱动；Node `v22.23.5`，macOS Darwin 27.2.0（arm64），视口 1440×1000、deviceScaleFactor=1。
- 复现命令：`npm install && npm run gen-data && npm run bench && npm run analyze`（基准约 1–2 分钟；会自己起随机端口的静态服务）。

---

## 1. 结论先行：卡顿是「层层重画」，不是取样算慢

在同一份 1280×960 可重复热图、同一条 109 点坐标轨迹、同一个真实 Chrome 上，对照三条路径：

| 指标（拖动轨迹窗口内） | `fast` 交付路径 | `legacy` 旧架构复现 | `legacy-redraw-only` 消融（跳过取样） |
| --- | ---: | ---: | ---: |
| 台账记录数 | 108（rAF 合并 1 次） | 109（每事件一条） | 109 |
| 每条处理总耗时 avg / p95 / max | **0.20 / 0.3 / 2.8 ms** | 16.75 / 21.7 / 26.8 ms | 16.58 / 24.5 / 37.4 ms |
| 其中「每次移动全量逐像素重绘彩图」`heatMs` avg / 合计 | 拖动时**不重绘**（仅切温标时一次 LUT） | **16.20 ms / 1765.6 ms** | 16.21 ms / 1767.3 ms |
| 其中局部取样 `sampleMs` avg / 合计 | 0.026 ms / 2.8 ms | 0.027 ms / 2.9 ms | 0.007 ms / 0.8 ms（已跳过） |
| DOM 写入+强制布局 `domMs` 合计 | 3.7 ms | 39.7 ms | 27.0 ms |
| 台账阶段耗时总和 | **21.7 ms** | **1825.5 ms** | **1807.1 ms** |
| 鼠标事件时间戳→绘制完成 avg / p95 / max | 7.9 / 13.5 / 17.9 ms | 24.1 / 32.6 / 35.1 ms | 24.6 / 33.1 / 43.0 ms |
| Chrome trace `pointermove` EventDispatch avg / max | **0.044 / 0.075 ms**（处理在 rAF 里） | 16.71 / 23.31 ms | 16.60 / 37.51 ms |
| CDP 指标增量 `ScriptDuration` | 0.028 s | 1.800 s | 1.794 s |
| CDP 指标增量 `TaskDuration` | 0.144 s | 1.932 s | 1.923 s |
| rAF 帧窗口 / 帧数 | 4053 ms / 243 | 6005 ms / 357 | 6235 ms / 364 |
| 帧间隔最大值 / >33 ms 双倍帧缺口 | **16.8 ms / 0** | 33.5 ms / 3 | 33.4 ms / 3（>20ms 缺口 10 个） |
| LongTask（>50 ms）条目 | 0 | 0 | 0 |
| 终点数值核对 | ✅ 误差 0 | ✅ 误差 0 | ✅ 误差 0 |

三个决定性事实：

1. **取样计算可以忽略。** 21×21 窗口（441 个单元）的极值扫描在 1280×960 的 Float32 场上平均 0.01–0.03 ms，整段轨迹合计不到 3 ms；旧路径里它占每条处理时间的 **约 0.16%**。
2. **重画是绝对大头。** 旧路径每个 `pointermove` 都用「逐像素找色带停靠段」的慢路径把 1280×960 = 122.8 万像素的彩图整张重算并 `putImageData`，单次平均 16.2 ms（已经超过 60 Hz 一帧 16.7 ms 的预算边缘），占旧路径总工作量的 **约 97.6%**；再叠加网格层/窗口层/十字标记层三张 canvas 的全部 clear+重画、`shadowBlur` 辉光，以及连续写 DOM 后读 `offsetWidth/Height` 的强制同步布局。
3. **消融实验一锤定音。** `legacy-redraw-only` 把取样计算完全跳过，每事件成本（16.58 ms）、trace 事件时长（16.60 ms）、CDP Script 增量（1.794 s）、帧缺口（3 个 >33 ms）与完整旧路径（16.75 ms / 16.71 ms / 1.800 s / 3 个）几乎完全一致。**删掉取样，卡顿照旧；删掉层层重画（fast 路径），卡顿消失。**

> 口径说明：本机同时有其他评测任务的 Chrome/服务在跑（取证期间观察到同机 49443 等任务进程），绝对毫秒在多次运行间有波动（旧路径 `heatMs` 多次运行均值落在 13.8–18.2 ms），但「重画占 ~98%、取样 <0.3%、fast 总工作量低约两个数量级、帧缺口只在旧路径出现」的结论在 6 次运行中一致。旧路径单任务时长 14–40 ms，未达到 PerformanceObserver LongTask 的 50 ms 阈值，因此 LongTask 计数为 0；停顿以 rAF 帧缺口、trace EventDispatch 时长和事件→绘制延迟体现，这三者更贴合「晚好几拍」的主观现象。

对原问题的直接回答：**在这类热图页面上，「极值/单位晚好几拍」的主因是拖动链路上的层层全量重画与未合并的事件处理（外加 DOM 布局抖动）把主线程占满、输入与绘制排队；局部极值计算本身在正常窗口大小下不是瓶颈。** 报告第 6 节给出可直接搬到你们现有页面的埋点方法。

---

## 2. 交付的页面与需求对照

页面是零构建原生 ES Module 应用，`npm start` 后浏览器访问即可给维修师傅使用；数据内置、可重复。

| 需求 | 实现 | 取证/验证 |
| --- | --- | --- |
| ① 内置可重复热图数据，供浏览、改变温标、开关局部取样 | `tools/field-model.mjs` 用固定种子 `49440` + 解析热源（电机壳/功率芯片/接头/母线/冷区/噪声）生成 1280×960 场；`npm run gen-data` 产出 `thermal-display.i16`（Int16×0.1°C，2,457,600 B）与 `thermal-field.f32`（Float32°C，4,915,200 B）及带 sha256/极值的 `thermal-meta.json`，重复生成逐字节一致 | 生成器自检 argmax 往返；基准直接读 f32 计算真值；`docs/evidence/.../index.json` 记录 expected |
| ② 彩图浏览独立运行；取样代码和数值数据只随启用加载 | 首屏只静态加载 `index.html / styles.css / main.js / viewer.js / palette.js / meta / display.i16`；开关 ON 时才 `await import('./sampling/sampling.js')`，其静态依赖 `fast-strategy.js` 与 `fetch('thermal-field.f32')` 随后发起；旧对照引擎 `legacy-engine.js` 仅 `?engine=legacy` 时二次动态 import | CDP Network 分阶段记录（第 4 节）：boot 7 请求中没有任何 sampling/f32；enable 阶段才出现 3–4 个新请求 |
| ③ 拖十字线读数与当前坐标对应；快速拖完最后一点可核对实际值 | 客户端坐标按 canvas 实时 rect 反算数据像素（与 CSS 缩放/DPR 无关）；fast 路径 rAF 合并、每帧用最新坐标算值并同帧写 DOM/画覆盖层；轨迹终点精确设为 f32 全场 argmax | 三个性能场景终点断言全部 PASS、数值误差 **0**；鲁棒场景在 °F+30–60 量程下终值 `166.49 °F` 与 `74.7166 °C` 换算一致（第 5 节） |
| ④ 换温标或关闭取样不留晚来旧图/读数；彩图始终可用 | 开关状态机带单调 `generation` 代际令牌：加载中再点=取消，任何在途 `import/fetch` 回来后先比对代际，不匹配则丢弃并 dispose（含 `AbortController`）；关闭即移除覆盖 canvas/三层旧画布、清空全部读数与标记、恢复提示条；温标/量程变化只重绘彩图与色标，取样帧读最新状态 | `fast-robust` 4 项断言全过（含关闭后 `state=null`、`overlayHidden=true`、读数 `—`、彩图仍有 256 级颜色）；`fast-race-cancel` 7 项断言全过（第 6 节） |
| ⑤ 真实 Chrome 跑同次坐标轨迹，给出各阶段请求与鼠标→绘制证据，对比主线程停顿 | `bench/run-bench.mjs` 用 CDP `Input.dispatchMouseEvent` 注入**同一份** 109 步轨迹；同时采集 Network 全请求、`Tracing`（devtools.timeline）、`Performance.getMetrics` 差值、页面内台账（事件时间戳/各阶段 `performance.now`）、PerformanceObserver longtask/event-timing、全局 rAF 帧间隔、截图 | 本报告第 4–7 节与 `docs/evidence/run-2026-12-08T20-50-56/` 全部原始 JSON/截图；`bench/analyze.mjs` 可重新汇总 |

默认页（只显示一张彩图，取样开关关闭）：

![默认页](evidence/run-2026-12-08T20-50-56/fast/shots/01-default.png)

---

## 3. 同一条坐标轨迹

`bench/trajectory.mjs` 是所有场景唯一的轨迹来源（坐标为热图像素，路径先在 320×240 设计空间定义再等比映射到 1280×960）：

- **slow 段 66 步**：42 ms/步、约 10 设计像素间距，依次经过常温起点 (80,80)、最冷风扇区 (204,256)、接头热源 (288,672)、电机壳中心 (752,528)、功率芯片 (984,344)、右下冷区 (1200,880) 等；
- **fling 段 43 步**：3 设计像素间距、4 ms 注入节奏（叠加 CDP 往返，实际事件间隔见时间线），从 (600,680) 一带快速甩到**全精度场全局最高点 (982,346) = 74.71660614013672 °C**；
- 基准在 Node 侧直接 `readFileSync('web/data/thermal-field.f32')` 取 argmax 作为地面真值，页面读到的是同一批字节，终点断言容差 `1e-6`。

三个性能场景（fast / legacy / legacy-redraw-only）跑的是同一轨迹、同一节奏、同一视口；鲁棒与竞态场景复用同一轨迹的坐标序列，只在指定下标插入真实控件点击。

---

## 4. 各阶段请求与拆包证据（CDP Network）

以 `fast` 场景为例（`fast/network.json`，全部 HTTP 200，`Cache-Control: no-store`，本地回环）：

**阶段 boot（页面加载 + 基础彩图）——7 个请求，共 2,497,184 B，没有任何取样代码/数据：**

| 请求 | 类型 | 大小 | CDP 计时 |
| --- | --- | ---: | ---: |
| `/index.html` | Document | 8,129 B | 3.45 ms |
| `/styles.css` | Stylesheet | 10,989 B | 13.02 ms |
| `/src/main.js` | Script（入口） | 10,513 B | 9.66 ms |
| `/src/viewer.js` | Script（静态依赖） | 6,496 B | 10.50 ms |
| `/src/palette.js` | Script（静态依赖） | 2,653 B | 2.46 ms |
| `/data/thermal-meta.json` | Fetch | 804 B | 6.29 ms |
| `/data/thermal-display.i16` | Fetch（显示场） | 2,457,600 B | 46.48 ms |

**阶段 enable-sampling（用户打开开关后）——才出现取样拆包，3 个请求共 4,926,993 B：**

| 请求 | 类型 | 大小 | CDP 计时 |
| --- | --- | ---: | ---: |
| `/src/sampling/sampling.js` | 动态 import 的取样入口 | 2,550 B | 2.89 ms |
| `/src/sampling/fast-strategy.js` | sampling.js 的静态依赖（快速策略） | 9,243 B | 8.06 ms |
| `/data/thermal-field.f32` | Fetch（全精度数值场，仅取样用） | **4,915,200 B** | 10.77 ms |

`legacy` 场景在 enable 阶段额外二次动态加载 `/src/sampling/legacy-engine.js`（11,133 B）；`fast-race-cancel` 在 200 ms 网络延迟节流下记录到两个取样 JS 请求各耗时约 206–209 ms。所有请求的完整瀑布（含 `requestWillBeSent/responseReceived/loadingFinished` 时间戳、MIME、资源类型）在各场景 `network.json` 中。

拆包设计与需求②的对应关系：

- 首屏关键路径只有约 **28 KB 代码/样式 + 2.46 MB 显示场**；彩图由显示场经 256 级 LUT 一次性 `putImageData` 得到，浏览、换色带、换量程都不再请求网络。
- 取样功能是独立模块图 + 独立数值场，**不开开关就不下载、不解析、不执行**；开关 ON 的请求由真实点击触发，Network 阶段标签 `enable-sampling` 与 `boot` 清晰可分。
- 取样场用 Float32 全精度（读数/极值核对到 0.01 °C 以上），显示场用 Int16×0.1 °C 足够伪彩映射——两层数据各尽其用，避免把 4.9 MB 分析数据塞进首屏。

---

## 5. 鼠标 → 绘制证据

### 5.1 页面侧同一时钟台账

每个被处理的指针事件/帧都写入 `ledger.json`，字段含 `tEvent`（`PointerEvent.timeStamp`，与 `performance.now()` 同一时间原点）、`tStart`（处理入口）、各阶段 `performance.now()` 差值、`tDone`（绘制调用完成）、坐标与数值。`bench/timeline.mjs` 把台账、`bench.mark` 标记和 rAF 帧缺口对齐到一条时间轴。

轨迹**最后一个点 (982,346)** 的三条路径记录（定版运行）：

| 路径 | 记录 | 事件→处理开始 | 处理工作量 | 事件→绘制完成 |
| --- | --- | ---: | ---: | ---: |
| fast | seq 107（合并后的末帧） | 11.9 ms（等下一个 rAF） | **0.2 ms** | **12.1 ms（约 1 帧）** |
| legacy | seq 108 | 11.9 ms | 13.9 ms（其中彩图重绘为主） | 25.8 ms（约 1.5 帧） |
| legacy-redraw-only | seq 108 | 6.4 ms | 27.1 ms（该机载负载尖峰） | 33.5 ms（约 2 帧） |

甩动段最后 43 条记录的汇总（`node bench/timeline.mjs run-2026-12-08T20-50-56 <scenario>` 输出）：

| 路径 | 事件注入时间跨度 | 段内处理工作量合计 | 最大事件→完成 |
| --- | ---: | ---: | ---: |
| fast | 712.4 ms | **6.5 ms** | 13.8 ms |
| legacy | 1421.0 ms（主线程饱和反过来拉长输入投递） | 669.1 ms | 34.9 ms |
| legacy-redraw-only | 1520.1 ms | 704.3 ms | 37.2 ms |

三条路径坐标序列完全相同；旧路径的事件注入跨度被拉长约 2 倍，正是主线程被重画占满后输入排队的表现。

### 5.2 浏览器侧独立证据（CDP Trace）

`Tracing` 类别 `devtools.timeline` 等采集的 trace（原始 `trace.json` 每场景约 20–60 MB，留在 `bench/results/`，未入库）由 `analyze.mjs` 解析：

- `EventDispatch`（`args.data.type==="pointermove"`）：fast 108 次平均 **0.044 ms**、最大 0.075 ms——快速路径的事件监听只记录坐标并请求 rAF，重活在帧回调里；legacy 108 次平均 **16.71 ms**、p95 20.7、最大 23.3 ms——事件处理本身就是整条重画管线；消融场景 16.60 ms，一致。
- `Paint` 切片数量三场景相近（252–255 个，合计 17–28 ms），说明**浏览器实际光栅化开销不是差异来源**；差异在主线程 JS（`ScriptDuration` 相差约 65 倍）。
- 全局 rAF 监视器（页面内 `requestAnimationFrame` 循环记录每帧 dt）在轨迹标记窗口内：fast 243 帧全部 16.7 ms 上下、**零 >20 ms 缺口**；legacy 出现 4 个 >20 ms、3 个 >33 ms（最大 33.5 ms，即丢/延一整帧）；消融场景 10 个 >20 ms、3 个 >33 ms。

### 5.3 真实输入与截图

输入全部走 CDP `Input.dispatchMouseEvent`（`mousePressed/mouseMoved/mouseReleased`，带按键位），是 Chrome 视为可信的真实输入，不是页面内 `dispatchEvent` 伪造；控件切换用 CDP 在元素实时包围盒中心按下/抬起（等价真实点击）。测量窗口内不插截图，截图一律在证据采集与 trace 停止之后做回放，避免截图合成污染计时。

Fast 路径终点屏（十字线精确落在全局最高点，读数 74.72 °C，MAX/MIN 标签带引导线并做了边界避让）：

![fast 终点](evidence/run-2026-12-08T20-50-56/fast/shots/03-final.png)

Legacy 路径同终点屏：可见额外的网格层（每 32 数据像素一条）与右上角「旧架构对照 · legacy」徽标；读数与数值同样正确，但每一帧都在做第 1 节的全量重画：

![legacy 终点](evidence/run-2026-12-08T20-50-56/legacy/shots/03-final.png)

---

## 6. 需求④：换温标 / 关取样的陈旧结果防护（断言证据）

`fast-robust` 场景在轨迹中途用真实点击切换控件（完整 4 项断言全过，`fast-robust/checks.json`）：

1. 慢扫到电机附近（当时十字点 65.513 °C）后点击 `°F`：DOM 立即变为 `149.92 °F`，状态 `unit=F`，换算正确（65.513×9/5+32=149.92）。
2. 甩动途中点击量程预设 `30–60`：桥接状态 `getScale()` 返回 `{rangeMode:"preset", minC:30, maxC:60}`，彩图与色标立即按新量程重映射（低于 30 °C 压黑、高于 60 °C 裁白）。
3. 快速甩到终点后核对：DOM `166.49 °F`、坐标 `X 982 · Y 346`，状态内 `tempC=74.71660614013672`，与 f32 真值换算一致；窗口极值 `max 74.72 @(982,346)`、`min 70.24 @(972,356)`、`avg 73.04`（21×21=441 单元）。
4. 点击关闭取样并等待 500 ms：`phase=off`、`samplingReady=false`、`getState()=null`、覆盖 canvas `hidden=true`、读数与三个极值全部回到 `—`、`.legacy-layer` 数量 0、开关 `aria-checked=false`；对基础彩图 `getImageData` 采样得到 256 种 LUT 颜色，证明彩图仍在正常显示。

切换到 °F + 30–60 量程后的终点（色标变为 86.0–140.0 °F，读数/极值/画布标签全部同步为华氏度）：

![鲁棒：°F 与 30–60 量程](evidence/run-2026-12-08T20-50-56/fast-robust/shots/05-final-f-range.png)

关闭取样后：十字线、窗口、标记、读数全部消失，提示条回归，彩图与当前温标/量程色标保留：

![关闭取样后](evidence/run-2026-12-08T20-50-56/fast-robust/shots/06-after-disable.png)

`fast-race-cancel` 场景用 CDP 给所有请求加 200 ms 延迟、5 MB/s 限速，第一次点击开启后 70 ms 第二次点击取消（7 项断言全过，`fast-race-cancel/checks.json`、`race-state.json`）：

- 取消后 `phase=off / ready=false / state=null / overlayHidden=true / 读数='—' / 加载遮罩隐藏 / 台账 0 条 / 页面与桥接均无错误`；
- 网络日志证明被节流的取样模块请求确实发生（`sampling.js` 209.48 ms、`fast-strategy.js` 206 ms）；由于代际令牌在 `await import` 返回后发现代际已变，初始化直接 return——**连 `thermal-field.f32` 请求都不会发出，晚到的旧模块/旧数据没有任何机会上屏**；
- 截图与默认页完全一致：

![竞态取消后](evidence/run-2026-12-08T20-50-56/fast-race-cancel/shots/01-after-race-cancel.png)

代码层面的防护点：`web/src/main.js` 的 `enableSampling/disableSampling` 用单调 `generation` 令牌包住动态导入与 `createSampling` 两个 await 边界；`sampling.js` 内的 fetch 带 `AbortSignal`，`dispose()` 会 abort 并移除监听/画布、复位 DOM；fast 帧回调只持有最新 `pending` 坐标，rAF 合并天然不会让旧坐标任务排队绘制。

---

## 7. 为什么 fast 路径没有停顿（架构对照）

| 环节 | legacy 复现路径 | fast 交付路径 |
| --- | --- | --- |
| 事件调度 | 每个 `pointermove` 同步跑完整管线，快速拖动时事件任务排队 | 监听里只存最新坐标，`requestAnimationFrame` 合并，一帧最多处理一次 |
| 彩图层 | 每次移动对 122.8 万像素逐点做停靠段插值 + `putImageData`（弃用 LUT） | 256 级 LUT 查表 + `putImageData`，**只在温标/量程/色带变化时执行一次**；拖动期间彩图零重绘 |
| 图层结构 | 彩图 + 网格 + 窗口 + 十字/标记共 4 张 canvas，每层每事件 clear+全量重画，十字带 `shadowBlur` | 彩图 1 张（静态）+ 覆盖层 1 张（十字/窗口/标记/标签一次画完） |
| 取样 | 朴素双层循环 + 额外空值分支（实测仍 <0.03 ms） | 同一窗口算法的 TypedArray 版本（实测 <0.03 ms），结果同值 |
| DOM | 每个字段逐个写并穿插 `offsetWidth/Height` 强制同步布局 | 每帧最多写一次、无布局读取；文本用 `tabular-nums` 避免数字宽度抖动 |
| 陈旧结果 | 同步管线无跨代问题，但队列里的旧事件会依次画出旧坐标 | 代际令牌 + 取消/abort + 最新值覆盖，切温标/关闭/快速取消都不残留 |

量化收益（定版运行同轨迹）：拖动窗口主线程 JS 阶段总和 **1825.5 ms → 21.7 ms（约 84×）**；CDP `ScriptDuration` 增量 **1.80 s → 0.028 s（约 65×）**；trace 中指针事件处理 **16.7 ms → 0.044 ms 均值**（工作移到 rAF 后帧内总工作仅 0.2 ms）；帧间隔从出现 33 ms 缺口变为全程 16.67 ms 稳定。终点数值两条路径完全一致且与真值误差为 0——**优化的是调度与重画结构，不是牺牲正确性或取样精度**。

---

## 8. 把这套测量用到你们现有页面

本仓库的 harness 与具体实现解耦的部分（CDP 网络/trace/指标、同轨迹注入、时间轴对齐）可以直接复用；若要测你们自己的读图页，建议按同样口径埋点：

1. 在拖动处理里把「取样计算」和「各层重画/DOM 写入」分别 `performance.now()` 计时并写入环形台账（本仓库 `window.__THERMAL__.bench.push` 即此模式），关键是区分 `event.timeStamp → 处理入口`（排队）与 `处理入口 → 绘制完成`（工作量）。
2. 用 CDP 同时开 `Network`（按操作阶段打标）、`Tracing: devtools.timeline`（看 `EventDispatch/Paint/RunTask`）、`Performance.getMetrics` 前后差值（`ScriptDuration/TaskDuration/LayoutDuration`）。
3. 页面内挂 `PerformanceObserver`（`longtask` 与 `type:'event', durationThreshold:0` 的 `pointermove`）和一个 rAF 帧间隔记录器；注意 LongTask 只报 >50 ms，16–40 ms 的卡顿要靠帧缺口和事件时长发现。
4. 轨迹固定成一份坐标序列（含快速甩到已知极值点），所有候选实现跑同一条；终点值用数据源离线算真值比对，避免「看起来跟上了」但坐标/数值错位。
5. 对异步取样/加载加代际令牌或 AbortController，并在快速开关/切温标时断言 DOM 与覆盖层状态——这正是本任务 `fast-robust`/`fast-race-cancel` 的做法。

经验判据：如果阶段计时里「重绘/布局」占比 >90% 且跳过取样的消融运行卡顿不变，就应先做 LUT 化、彩图静态化、rAF 合并与图层合并；取样本身通常不是这类 320×240–1280×960 热图窗口扫描的瓶颈。

---

## 9. 产物与复现

- 应用代码：`web/`（零依赖，`npm start` 后访问 <http://127.0.0.1:8137/>）。
- 数据生成：`node tools/generate-data.mjs`（固定种子，可重复）。
- 基准：`npm run bench`（5 场景：fast / legacy / legacy-redraw-only / fast-robust / fast-race-cancel），原始产物在 `bench/results/run-<时间戳>/`（含每场景 `network.json / ledger.json / frames.json / observers.json / metrics-diff.json / correctness.json / checks.json / trace.json / shots/` 与顶层 `index.json`）。
- 分析归档：`npm run analyze` 读取 `bench/results/LATEST`，生成 `analysis.md/json` 并把精选 JSON 与截图复制到 `docs/evidence/<run-id>/`。
- 时间线：`node bench/timeline.mjs [run-id] [scenario]`。
- 本次定版运行：`run-2026-12-08T20-50-56`，`index.json` 中 `allPass=true`（3 个性能场景正确性 PASS、鲁棒 4 项、竞态 7 项断言全过、无页面 JS 错误）。

### 口径与局限

- 取证在无头 Chrome 中进行；有头/人工交互的绝对延迟会因窗口合成、GPU 与机器负载略有差异，但阶段归因与相对对比不依赖无头模式。
- `legacy` 是按题目描述的典型旧架构写的**可运行对照实现**（同样的数据与真值），不是你们线上那份源码的逐行复刻；它的作用是在受控条件下分离「取样」与「层层重画」两类成本。把第 8 节的埋点接到你们的真实实现，即可得到你们页面自己的归因数字。
- 基准运行期间本机存在其他并发任务，绝对耗时有波动；报告采用单次定版运行的数字，并用此前多次运行验证了结论稳定性。
