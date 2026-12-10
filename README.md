# 样图锚点复核：慢图 / 晚到字体下的双产物对照

同一篇含六幅图例的长文，构建成两个本地静态产物，在真实浏览器里复现并测量
“目录或外部地址直达样图时，先落对行、随后被资源加载推偏”的问题：

| 产物 | 做法 | 预期表现 |
| --- | --- | --- |
| `naive/` | 无图尺寸占位、原生 `#hash` 锚点、浏览器默认历史；可 `?sa=1` 打开内置滚动锚定做对照 | 慢图/字体到达时页面持续位移，`?target=` 直达残留上千 px 误差 |
| `fixed/` | `aspect-ratio` 占位预留最终尺寸、字体度量覆写、资源驱动的锚点补偿、手动历史位置、用户滚动即锁定 | CLS = 0，锚点全程贴住视口参考线，用户滚走后绝不拉回 |

## 目录结构

```
tools/
  build.py      生成 dist/：六张不同高度的慢图 PNG、晚到字体、两个产物的 HTML/CSS/JS
  serve.py      本地静态服务器，按 dist/delays.json 给资源注入人工 TTFB 延迟
  run_tests.py  Playwright 六场景实测，输出探针 JSON + 同帧截图
  report.py     把一次 run 汇总成单个自包含 report.html（截图已 base64 内嵌）
src/
  fixed-app.js  修正产物的锚点补偿 / 历史位置 / 用户意图锁定逻辑（可独立审阅）
dist/           构建产物（git 忽略），两个产物共用 common/ 与 assets/
reports/        实测产物（git 忽略）：每次 run 一个时间戳目录，含 report.html
```

## 使用步骤

```bash
# 1. 构建（仅标准库 + Pillow）
python3 tools/build.py

# 2. 起带延迟的本地服务器（默认 8123，延迟表见 dist/delays.json）
python3 tools/serve.py
#   手动入口：
#     http://127.0.0.1:8123/naive/#fig-5          朴素产物深链
#     http://127.0.0.1:8123/fixed/#fig-5          修正产物深链
#     http://127.0.0.1:8123/fixed/?target=fig-5   外部参数直达
#     http://127.0.0.1:8123/naive/?sa=1#fig-5     打开浏览器内置 scroll anchoring
#   --no-delay 可关闭全部人工延迟做对照；单请求可加 ?_delay=2.5 临时指定

# 3. 真实浏览器实测并生成对照报告（默认 headless Chromium）
python3 tools/run_tests.py
#   --headed 有头模式；--browser firefox|webkit 换引擎；--keep-server 保留服务器
open "$(ls -td reports/run-* | head -1)/report.html"
```

> 注意：PIL 与 Playwright 装在用户 site-packages，脚本请用普通 `python3` 运行，
> 不要加 `-I`（隔离模式会排除用户 site-packages）。

## 内置的六个实测场景

1. `deeplink_hash` —— `#fig-5` 冷启动，慢图（0.8–5.8s）与晚到字体（3.5s）全程复现
2. `deeplink_query` —— `?target=fig-5` 外部参数直达，模拟没有片段的外部地址
3. `history_back` —— 目录跳到图 2 再后退，核对该历史条目离开时记录的位置
4. `user_scroll` —— 资源加载途中滚轮主动滚走，之后不得被程序拉回
5. `zoom_lazy` —— 普通跳转不请求 `zoom.js`，点击图例才按需加载（模块自身另加 0.9s）
6. `scroll_anchor_sa1` —— naive 打开浏览器内置 scroll anchoring 的兜底对照

## 探针量了什么（`common/probe.js`，两个产物共用）

- **资源请求顺序**：PerformanceObserver 记录每个 png/ttf/js 的开始、耗时、完成时间与字节数
- **布局位移**：LayoutShift 明细条目与累计 CLS
- **滚动成因分类**：`user`（wheel/touch/keydown/pointerdown 250ms 内）、
  `program`（scrollTo/scrollBy 包装，300ms 窗口）、`resource-shift`（其余被动滚动）
- **锚点双坐标**：每 500ms 同时记录
  - `targetTop` / `capTop`：figure 顶边与图注（可见锚点）相对视口参考线 y=0 的误差
  - `targetDocY` / `capDocY`：同一元素在文档中的绝对位置
  - 两条数据分开看，才能区分“参考位置本身变了”与“滚动位置被推走”
- **场景边界标记**：主动跳转、历史后退前后的样本分开统计，避免把程序意图的跳转误算成跑偏

## 最近一次实测结论（headless Chromium，完整数据见 reports/ 下最新 run）

| 指标 | naive | fixed |
| --- | --- | --- |
| 深链 CLS | 0.16 | **0.00** |
| `?target=` 直达最终误差 | **1798 px**（图注 2249px） | **0 px** |
| 加载途中资源位移滚动次数 | 6 次 | **0 次** |
| 用户滚走后净位移保持 | 被资源再推 1205px | **0px（不拉回）** |
| 后退位置误差 / 迟到资源再漂移 | 0 / 0（本布局下原生恢复恰好命中） | **0 / 0** |
| `zoom.js` 请求时机 | 点击前 0 → 点击后 1 | 同左 |

补充观察：

- `#hash` 深链下 naive 的 figure 顶边终态误差为 0，是因为目标图自身加载后恰好把
  自己推到视口顶；但加载途中图注始终偏离 451px、页面被资源推着滚了 6 次，
  报告时间线与截图可清楚看到这个过程。
- `?sa=1` 打开 Chromium 内置 scroll anchoring 后结果与默认相同：目标图在到达前
  是 0 高度元素，浏览器选不到稳定锚点，原生能力对这类“无尺寸图”场景无能为力。
- 同样的六场景在本机真实 Chrome（`channel="chrome"`）复验，数据一致。
