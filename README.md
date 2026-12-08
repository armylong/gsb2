# 自然标本页 · 抽拉放大镜

一个纯本地静态页面：默认是静态标本介绍（基础样式 + 低清图），**按住标本图**才懒加载高清图并浮出放大镜，松开即收起；键盘用户可聚焦图片后用 Enter 打开、方向键移动、`+/-` 缩放、Esc 收起。

仓库内同时维护两个实现，用于真实浏览器下的性能归因对比：

| 目录 | 实现策略 |
|---|---|
| `version-good/` | 放大镜 `position: fixed` + `transform/opacity` 合成层动画，不进入文档流；高清图与放大镜节点首次触发才创建；竞态令牌丢弃迟到响应 |
| `version-bad/` | 刻意保留的反模式对照：`absolute` + `width/height/top/left` 几何属性动画、移动时强制同步布局、打开时插入占位节点推挤文档流 |

## 目录结构

```
assets/                 本地标本图(脚本生成): *-low.svg 默认页用, *-high.svg 触发才取
tools/generate-assets.py  图片生成器(纯标准库, python3 -I tools/generate-assets.py)
version-good/           优化版 index.html / styles.css / app.js
version-bad/            对照版(同构功能, 反模式渲染路径)
perf/                   Playwright + CDP 真实浏览器测量
  lib/server.js           本地静态服务器
  lib/chrome.js           定位本机 Chrome
  lib/scenarios.js        5 个性能场景 + 6 组功能断言
  lib/parse-trace.js      Chrome trace 解析, 渲染阶段归因到每次 lens: 交互
  lib/analyze.js          rAF 掉帧 / CLS / longtask / trace 合并分析
  run-perf.js             入口: node run-perf.js [--quick]
  screenshot.js           两版本开合过程视觉对比截图
```

## 本地运行

页面是纯静态文件，在仓库根目录起任意静态服务器即可（资源路径是相对路径，不要用 file:// 直接打开）：

```bash
python3 -m http.server 8000
# 浏览器访问 http://127.0.0.1:8000/version-good/index.html
```

## 性能测试

```bash
cd perf
PLAYWRIGHT_SKIP_BROWSER_DOWNLOAD=1 npm install   # 只装 playwright-core, 复用系统 Chrome
node run-perf.js            # 5 场景 × 2 版本 × 3 轮(中位数) + 全部功能断言
node run-perf.js --quick    # 单轮冒烟
node screenshot.js <报告目录名>   # 补视觉对比图
```

产物在 `perf/reports/<时间戳>/`：

- `report.md`：场景级汇总、**逐交互事件归因**（每个 `lens:activate/move/zoom/handoff/deactivate` 的 Layout/Paint/Raster/Composite 毫秒数、掉帧、CLS、LongTask）、开关回合汇总、功能断言
- `data.json`：全部原始指标
- `traces/*.json`：Chrome trace，可用 https://ui.perfetto.dev 打开，搜 `lens:` 即定位到具体哪次交互
- `visual/`、`screenshots/`：两版本开合过程截图

## 测量口径（如何区分"页面重排"还是"放大镜在画"）

- **重排成本**：trace 中 `Layout` / `UpdateLayoutTree` / `PrePaint` 事件的次数与耗时，按最近的 `lens:*` 埋点切片归因；另用 Layout Instability API 统计 CLS
- **绘制成本**：`Paint` / `PaintImage`（主线程）、`RasterTask`（光栅工作线程）、合成线程 `Commit` 与 GPU 任务分列，不混进同一个数字
- **掉帧**：页面内 rAF 时钟记录每帧间隔，>18.2ms 计掉帧、>33.3ms 计严重长帧，并按 500ms 时间窗归因到触发交互
- **布局稳定性**：打开期间以 40ms 间隔实时采样 `scrollHeight` 与页脚位置，捕捉开合进行中的推挤（结束后再采样会被布局回弹掩盖）
- trace 汇总只统计首个 `lens:boot` 埋点之后的渲染工作，页面初始加载成本不计入交互对比

## 最近一次测量结论（4x CPU 节流，3 轮中位数）

- 优化版所有场景 **CLS 恒为 0、打开中文档高度变化 0px**；对照版 CLS 0.24–0.71、打开中文档被推高 663px
- 开合场景 Layout 次数 70 vs 272（3.9×）、光栅次数 49 vs 265（5.4×）、渲染总耗时 136ms vs 280ms（2.1×）
- 全部功能断言两版本均通过：懒加载、加载中松开的竞态处理、跨区域按住交接、滚页不打断、缩放锚点不漂移、键盘通路
