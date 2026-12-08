# 热成像读图台（任务 49440）

给维修师傅用的**本地**热成像读图页：内置固定种子生成的可重复热图，默认只渲染一张伪彩图；
打开「局部取样」后才动态加载取样代码与全精度温度场，提供十字线读数、窗口极值（最高/最低/平均）
与标记。仓库同时附带一套**真实 Chrome 轨迹性能取证**工具，用来回答：拖动时的延迟到底来自
取样计算，还是来自层层重画。

- 纯原生 HTML/CSS/ES Module，页面运行零依赖、无需构建。
- 自动化取证使用 `puppeteer-core` 驱动本机 Google Chrome（不下载浏览器）。

## 快速开始

```bash
# 1. 生成（或重新生成）内置热图数据（已随仓库生成，可跳过）
npm run gen-data

# 2. 启动本地静态服务（默认 http://127.0.0.1:8137 ，端口占用会自动回退随机端口）
npm start
# 或：node serve.mjs 8137
# 或在 web/ 目录用任意静态服务器：python3 -m http.server 8137
```

浏览器打开 <http://127.0.0.1:8137/>：

1. 默认只有一张彩图 + 温标控件（单位 °C/°F/K、量程预设/自定义、三种色带）。
2. 打开右侧「局部取样」开关：此时才发起 `src/sampling/sampling.js` 动态导入与
   `data/thermal-field.f32`（约 4.9 MB）请求，随后出现十字线、取样窗口、极值标记和读数。
3. 在彩图上移动/按住拖动：读数与十字线同帧更新；快速甩到芯片最高点可核对数值
   （终点 (982,346) = 74.72 °C，与数据文件同字节真值一致）。
4. 切换温标/量程立即重绘彩图与色标；关闭取样立即移除十字线、标记与全部读数，彩图不受影响。

## 目录结构

```
web/
  index.html                 页面结构（默认不含任何取样 UI 逻辑依赖）
  styles.css                 深色工业风样式
  src/
    main.js                  入口：启动基础浏览、控件接线、取样开关状态机与代际守卫、性能桥
    viewer.js                基础彩图层：加载显示场、LUT 渲染、温标/量程/色带、坐标映射
    palette.js               热成像色带停靠点 + 256 级 LUT（颜色全部可计算）
    sampling/
      sampling.js            取样功能懒加载入口：动态 import + fetch 全精度场 + 取消/守卫
      fast-strategy.js       交付路径：rAF 合并、TypedArray 窗口极值、单层覆盖画布
      legacy-engine.js       旧架构对照（仅 ?engine=legacy 时二次动态加载，基准用）
  data/
    thermal-display.i16      1280×960 Int16LE（0.1°C）显示场，首屏彩图用，2.46 MB
    thermal-field.f32        1280×960 Float32LE（°C）全精度场，仅开启取样时加载，4.92 MB
    thermal-meta.json        维度/种子/极值/sha256
tools/
  field-model.mjs            确定性热图模型（mulberry32 种子 49440 + 解析热源），前后端同源
  generate-data.mjs          生成上述数据文件并自检
bench/
  trajectory.mjs             所有场景共用的 109 步坐标轨迹（慢扫 + 快速甩到全局最高点）
  run-bench.mjs              真实 Chrome（CDP）矩阵：网络/trace/指标/台账/帧/断言/截图
  analyze.mjs                汇总分析 -> analysis.md/json，并归档精选证据到 docs/evidence/
  timeline.mjs               把台账/标记/帧缺口对齐到同一 performance 时间轴
  smoke.mjs                  单页冒烟脚本
docs/
  REPORT.md                  性能取证报告（结论、请求瀑布、鼠标→绘制证据、停顿对比、复现）
  evidence/<run-id>/         定版运行的 JSON 证据与截图（trace 原始大文件留在 bench/results/）
serve.mjs                    零依赖静态服务器（含 Content-Length 与端口回退）
```

## 跑性能取证

```bash
npm install          # 仅安装 puppeteer-core（不下载 Chromium，使用系统 Chrome）
npm run bench        # 启动临时静态服务 + 真实 Chrome 跑 5 个场景，产物在 bench/results/run-<时间戳>/
npm run analyze      # 分析 LATEST 运行，输出 analysis.md/json 并复制证据到 docs/evidence/
node bench/timeline.mjs                 # 查看默认运行 legacy 的对齐时间线
node bench/timeline.mjs <run-id> fast   # 指定运行与场景
```

可用环境变量：`CHROME_BIN`（自定义 Chrome 路径）、`BENCH_PORT`（固定服务端口，默认随机）、
`BENCH_BASE`（复用已运行的服务）、`FLING_PACE_MS`（甩动段注入节奏，默认 4ms）。

矩阵场景：

| 场景 | URL | 目的 |
| --- | --- | --- |
| `fast` | `/` | 交付的优化路径，同轨迹取证 |
| `legacy` | `/?engine=legacy` | 复现典型旧架构：每事件全量逐像素重绘彩图 + 三层叠加 + 朴素取样 + DOM 布局抖动 |
| `legacy-redraw-only` | `/?engine=legacy&compute=none` | 消融：旧架构但跳过取样计算，隔离「层层重画」成本 |
| `fast-robust` | `/` | 轨迹中途真实点击切 °F / 30–60 量程，再关闭取样，校验无旧值残留 |
| `fast-race-cancel` | `/` + 网络节流 | 开启后 70ms 内立即取消，验证晚到模块/数据被代际守卫丢弃 |

最近一次定版结果与完整数字见 [`docs/REPORT.md`](docs/REPORT.md)。

## 数据可重复性

`node tools/generate-data.mjs` 用固定种子 `49440` 的伪随机噪声与一组可解释热源
（电机壳、功率芯片、接头、对角母线、风扇冷区等）生成两份二进制场与 `thermal-meta.json`
（含 sha256、极值坐标）。重复生成逐字节一致；基准脚本直接从磁盘读取 `thermal-field.f32`
计算终点真值，与页面读数比对，不存在「页面和测试各用一份数据」。

## 说明

- 页面是本地工具，不上传任何数据；所有请求都在 `127.0.0.1`。
- 基准在无头 Chrome 中运行；`docs/evidence` 内截图为真实运行产物。
- `bench/results/` 含体积较大的原始 trace，已被 `.gitignore` 忽略；报告引用的精选证据
  （分析 JSON、网络/台账摘要、截图）归档在 `docs/evidence/`。
