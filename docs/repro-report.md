# 资源请求详情面板 · 真实 Chrome 复现报告

- 采集时间：2026-12-08T21:53:47.920Z
- 浏览器：Chrome/158.0.8127.108（真实本机 Chrome，CDP 真实事件，非模拟数据）
- 本地服务：http://127.0.0.1:8090，慢请求延迟配置见 `server/delay-config.json`（缩放 ×1）
- 复现命令：`node tools/repro.mjs`（重新生成 `traces/*.json` 与 `screenshots/`）

## 结论：首个可见结果之前的等待落在哪些真实请求上

### 串联等待构建 legacy（串联等待构建）

页面点击到首个可见结果（双 rAF 打点 `first-visible-result`）：**4005ms**。

点击轴上的关键路径（时间均来自 PerformanceResourceTiming / CDP 实测）：

| 顺序 | 真实请求 | 角色 | 开始(相对点击) | 耗时 | 与上一段间隙 | 状态/取缓存 |
| --- | --- | --- | ---: | ---: | ---: | --- |
| 1 | `chunk-ZVEN4X6C.js` | coreChunk | 1ms | 1413ms | 1ms | done · 实际网络 · HTTP 200 |
| 2 | `inspect-panel-N2I2NQ45.css` | panelCss | 1415ms | 923ms | 1ms | done · 实际网络 · HTTP 200 |
| 3 | `analysis` | analysisApi | 2340ms | 1638ms | 1ms | done · 实际网络 · HTTP 200 |

- 关键请求耗时合计：**3974ms**；渲染/绘制约 28ms。
- 模式判定：`serial-chain`。
- 浏览器触发边（CDP initiator + sourcemap 映射）共 16 条；请求总数 22（实际网络 15 / 缓存 7 / 失败或错误 1）。
- 失败链路：`analysis` → HTTP 500（http-error），面板中红色失败态展示。

> 定位结论：从点击到首个可见结果（页面双 rAF 打点）为 4.01 秒；关键等待是一串真实的串行请求：延迟脚本 chunk 1413ms → 面板样式 CSS 923ms → 分析数据 API 1638ms；三段请求耗时合计约 3974ms，占首屏等待的 99%；前一个完成后下一个才发起；数据返回后渲染/绘制约 28ms；故障样本链路中 analysis 返回 500，面板中以失败状态展示且不影响依赖树展开。

同一脚本的多个引用入口（实际请求与取缓存分列）：

| 脚本 | 出现步骤（关联入口） | 本次交付 | 耗时 | 传输字节(transferSize) | 状态 |
| --- | --- | --- | ---: | ---: | --- |
| `chunk-ZVEN4X6C.js` | 点击「开始检视」（主依赖链） | 实际请求 | 1413ms | 7526 | done / HTTP 200 |
| `chunk-ZVEN4X6C.js` | 重开后点击「开始检视」（同一 chunk 的缓存引用） | 取缓存 | 0ms | 0 | done / HTTP 200 |
| `wq-common-E2G7ODVL.js` | 打开浊度说明页（冷启动） | 实际请求 | 135ms | 1951 | done / HTTP 200 |
| `wq-common-E2G7ODVL.js` | CTA 进入检视页 · 首屏资源加载（共享脚本跨页缓存） | 取缓存 | 0ms | 0 | done / HTTP 200 |
| `wq-common-E2G7ODVL.js` | 重新打开检视页（新文档，哈希资源走缓存） | 取缓存 | 0ms | 0 | done / HTTP 200 |

注：同一文档内「高级比对」按钮对核心 chunk 的第二次注入被浏览器脚本缓存整体复用（页面 chain 有 `script-inject:load[compare-secondary]` 与二次 `core:executed`，但 CDP 不产生新请求条目）；跨文档重开后的引用在上方表中以「取缓存」单列。

截图证据：
- 01-explain：![01-explain](../screenshots/legacy/01-explain-legacy.png)
- 02-inspect-loaded：![02-inspect-loaded](../screenshots/legacy/02-inspect-loaded-legacy.png)
- 03-result：![03-result](../screenshots/legacy/03-result-legacy.png)
- 04-compare：![04-compare](../screenshots/legacy/04-compare-legacy.png)
- 05-failure：![05-failure](../screenshots/legacy/05-failure-legacy.png)
- 06-reopen：![06-reopen](../screenshots/legacy/06-reopen-legacy.png)
- 07-reopen-result：![07-reopen-result](../screenshots/legacy/07-reopen-result-legacy.png)

### 改进产物 improved（改进产物（预加载 + 并行））

页面点击到首个可见结果（双 rAF 打点 `first-visible-result`）：**1683ms**。

点击轴上的关键路径（时间均来自 PerformanceResourceTiming / CDP 实测）：

| 顺序 | 真实请求 | 角色 | 开始(相对点击) | 耗时 | 与上一段间隙 | 状态/取缓存 |
| --- | --- | --- | ---: | ---: | ---: | --- |
| 1 | `analysis` | analysisApi | 2ms | 1655ms | 2ms | done · 实际网络 · HTTP 200 |

页面加载阶段提前完成、点击时已不在关键路径上的资源：

- `chunk-6M4SMLCS.js`（coreChunk）：导航轴 4ms–1318ms，耗时 1313ms，点击前完成=是，实际网络
- `inspect-panel-N2I2NQ45.css`（panelCss）：导航轴 4ms–926ms，耗时 922ms，点击前完成=是，实际网络

- 关键请求耗时合计：**1655ms**；渲染/绘制约 26ms。
- 模式判定：`parallel-preload`。
- 浏览器触发边（CDP initiator + sourcemap 映射）共 16 条；请求总数 22（实际网络 15 / 缓存 7 / 失败或错误 1）。
- 失败链路：`analysis` → HTTP 500（http-error），面板中红色失败态展示。

> 定位结论：从点击到首个可见结果（页面双 rAF 打点）为 1.68 秒；改进版把核心脚本 preload、样式改为 HTML 直链，二者在页面打开阶段就并行下载完成；页面打开阶段就并行完成了延迟脚本 chunk（1313ms，预加载真实网络）、面板样式 CSS（922ms，预加载真实网络），点击时均已就绪；点击后关键路径上只剩数据请求：分析数据 API 1655ms，样式与数据不再串联；数据返回后渲染/绘制约 26ms；故障样本链路中 analysis 返回 500，面板中以失败状态展示且不影响依赖树展开。

同一脚本的多个引用入口（实际请求与取缓存分列）：

| 脚本 | 出现步骤（关联入口） | 本次交付 | 耗时 | 传输字节(transferSize) | 状态 |
| --- | --- | --- | ---: | ---: | --- |
| `chunk-6M4SMLCS.js` | CTA 进入检视页 · 首屏资源加载（共享脚本跨页缓存） | 实际请求 | 1313ms | 7528 | done / HTTP 200 |
| `chunk-6M4SMLCS.js` | 重新打开检视页（新文档，哈希资源走缓存） | 取缓存 | 0ms | 0 | done / HTTP 200 |
| `wq-common-E2G7ODVL.js` | 打开浊度说明页（冷启动） | 实际请求 | 158ms | 1951 | done / HTTP 200 |
| `wq-common-E2G7ODVL.js` | CTA 进入检视页 · 首屏资源加载（共享脚本跨页缓存） | 取缓存 | 0ms | 0 | done / HTTP 200 |
| `wq-common-E2G7ODVL.js` | 重新打开检视页（新文档，哈希资源走缓存） | 取缓存 | 0ms | 0 | done / HTTP 200 |

注：同一文档内「高级比对」按钮对核心 chunk 的第二次注入被浏览器脚本缓存整体复用（页面 chain 有 `script-inject:load[compare-secondary]` 与二次 `core:executed`，但 CDP 不产生新请求条目）；跨文档重开后的引用在上方表中以「取缓存」单列。

截图证据：
- 01-explain：![01-explain](../screenshots/improved/01-explain-improved.png)
- 02-inspect-loaded：![02-inspect-loaded](../screenshots/improved/02-inspect-loaded-improved.png)
- 03-result：![03-result](../screenshots/improved/03-result-improved.png)
- 04-compare：![04-compare](../screenshots/improved/04-compare-improved.png)
- 05-failure：![05-failure](../screenshots/improved/05-failure-improved.png)
- 06-reopen：![06-reopen](../screenshots/improved/06-reopen-improved.png)
- 07-reopen-result：![07-reopen-result](../screenshots/improved/07-reopen-result-improved.png)

## 两版相同的查看操作

面板 `/panel/` 顶部切换 legacy / improved 后，均可使用：依赖树、瀑布时间线、节点详情（触发栈/时序/缓存）、同一脚本多入口回查、等待定位、失败态查看。两份 trace 的步骤序列与操作完全一致。
