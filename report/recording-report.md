# 展馆票务嵌入演示 · 真实 Chrome 录制核对报告

- 生成时间：2026-12-09 01:20:27
- 浏览器：**Google Chrome (channel=chrome, Playwright) 158.0.8127.108**（Playwright `channel="chrome"` 驱动本机 Google Chrome，headless=new）
- 主站：`http://127.0.0.1:8101/`（origin `http://127.0.0.1:8101`，端口 8101）
- 楼层站：`http://127.0.0.1:8102/floor.html`（origin `http://127.0.0.1:8102`，端口 8102）
- 录制耗时：25.7s；断言 **35/35 通过**，全部通过 ✅

## 1. 结论速览（对应五项要求）


1. **不同宽度 + 可切换楼层 + 两种高度 + 可独立访问**：`stable-narrow`(390) 与 `wide-stable`(1280，并在场景内切到 390) 覆盖宽度；楼层 1F/2F/3F 真实点击切换；紧凑/舒展通过 `body[data-density]` 切换，实测高度矩阵见下文；`standalone` 场景直接访问 `:8102/floor.html` 全部控件可用。
2. **首屏走主站自己的包，入口与楼层按时机加载**：主站 `index.html + main.css + main.bundle.js` 在首屏完成；`IntersectionObserver(rootMargin=600px)` 在快滚到楼层区时才创建 iframe（嵌入入口段）；`entry.bundle.js` 启动后才请求 `/api/floor/1`，每次切楼层再请求对应 JSON（楼层段）。CDP 时间线证明三段先后。
3. **稳定占位 + 窄屏最终高度回写 + 旧消息以当前楼层为准**：等待期占位高度锁定（窄屏预留 1950px，与 1F 紧凑实测约 1947px 几乎重合，首次校正仅约 -20px），等待窗口内哨兵位移为 0；窄屏实测高度经 postMessage 精确回写 iframe（样式/矩形/嵌入测量三者一致）；竞态中慢的旧 1F 响应被嵌入令牌丢弃，低 seq 假高度消息被外页序号防护丢弃。
4. **超时备选 + 单独重试**：入口人为延迟 9s、外页超时 2.5s 时出现主站备选文字与重试按钮，旧 iframe 被移除、入口请求中止；把延迟恢复为 0 后点重试，仅重建楼层区，产生第二次 `floor.html` 请求并成功恢复。
5. **真实 Chrome 三段网络 + 实际位移核对**：本报告所有网络记录来自 Chrome DevTools Protocol（`Network.*`），位移来自主站包内 rAF 采样与关键节点检查点，截图在 `report/screenshots/`；原始数据见 `network-chrome.json` 与 `layout-*.json`。


## 2. 三段网络时间线（场景 stable-narrow · 390×844）

时间为 CDP 时间戳相对该场景首个请求的毫秒数；`duration` 含服务器人为延迟。

| 段 | 方法 | 请求 | 状态 | 起始ms | 耗时ms | 字节 |
| --- | --- | --- | --- | --- | --- | --- |
| main-site | GET | :8101/?embedTimeout=7000 | 200 | 0.0 | 2.5 | 18212 |
| main-site | GET | :8101/assets/main.css | 200 | 5.0 | 5.3 | 20946 |
| main-site | GET | :8101/assets/main.bundle.js | 200 | 5.2 | 5.4 | 16211 |
| main-site | GET | :8101/favicon.svg | 200 | 41.8 | 1.4 | 424 |
| embed-entry | GET | :8102/floor.html?embed=1&parentOrigin=http%3A%2F%2F127.0.0.1%3A8101&session=1&t=1796750429086 | 200 | 1142.7 | 2203.1 | 3334 |
| embed-entry | GET | :8102/assets/entry.css | 200 | 3348.9 | 152.5 | 12787 |
| embed-entry | GET | :8102/assets/entry.bundle.js | 200 | 3349.0 | 152.6 | 16207 |
| floor-data | GET | :8102/api/floor/1 | 200 | 3505.2 | 903.3 | 2733 |

**分段汇总**

| 网络段 | 请求数 | 字节(约) | 首请求起始ms | 末请求结束ms |
| --- | --- | --- | --- | --- |
| main-site | 4 | 55793 | 0.0 | 43.0 |
| embed-entry | 3 | 32328 | 1142.7 | 3502.0 |
| floor-data | 1 | 2733 | 3505.2 | 4408.0 |

### 位移核对（哨兵 `#afterFloor` 文档绝对 Y）

| 指标 | 实测值 |
| --- | --- |
| 触发接近(approach-trigger)时 Y | 8694.03 |
| 首次高度应用前 Y（占位期） | 8694.03 |
| 首次高度应用后 Y（就绪） | 8674.03 |
| 等待窗口内最大 Y 波动 | 0.0 px |
| 就绪瞬间校正量 | -20.0 px |
| rAF 轨迹点数 | 27 |
| 累计 CLS（PerformanceObserver，非 recent-input） | 0（0 条 layout-shift） |

关键检查点：

| 检查点 | afterFloorY | slotH | frameH | phase | 楼层 | 应用高度 | CLS |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 00-首屏加载完成(票务主内容) | 8694.03 | 1976 | None | idle | None | None | 0 |
| 01-主站内容滚动中 | 8694.03 | 1976 | None | idle | None | None | 0 |
| 02-嵌入入口等待中(稳定占位) | 8694.03 | 1976 | 1950 | loading | None | None | 0 |
| 03-首层已接入(窄屏实测高度同步) | 8691.03 | 1973 | 1947 | ready | 1 | 1947 | 0 |
| 04-舒展高度 | 9621.03 | 2903 | 2877 | ready | 1 | 2877 | 0 |

高度矩阵（390 窄屏，iframe 内宽 332）：

| 状态 | 嵌入实测高度px | 校验 |
| --- | --- | --- |
| 1F 紧凑 | 1947 | 1 |
| 1F 舒展 | 2877 | grid |
| 1F 切回紧凑 | 1947 | compact |

## 3. 宽屏场景：双高度、楼层竞态与旧消息防护（1280→390）

| 状态 | 实测高度 px | 备注 |
| --- | --- | --- |
| 1F 紧凑 @1280(iframe宽994) | 1365 |
| 1F 舒展 @1280 | 1731 |
| 竞态后 3F 紧凑 @1280 | 1340 | activeTab=3 zones=4 |
| 切到 390 视口后 3F 紧凑 | 1923 | innerW=332 |

- 竞态事件：`stale-response-discarded` → {"id": "1", "token": 2, "currentToken": 3, "currentFloor": "3", "ms": 1806}
- 注入低 seq 旧消息：`stale-message-ignored` → {"floor": "1", "density": "compact", "seq": 1, "lastSeq": 5, "height": 99999}

竞态/切换期间的楼层段请求（注意 1F 慢响应与 3F 快响应的时间交叠）：

| 楼层请求 | 状态 | 起始ms | 耗时ms |
| --- | --- | --- | --- |
| :8102/api/floor/1 | 200 | 1891.2 | 654.2 |
| :8102/api/floor/1 | 200 | 4036.8 | 1804.8 |
| :8102/api/floor/3 | 200 | 4067.9 | 154.3 |
| :8102/api/floor/3 | 200 | 7484.3 | 153.3 |

## 4. 对照模式 naive：慢启动如何把下一段挤走（390）

| 指标 | 实测 |
| --- | --- |
| naive 入口 floor.html 发起时刻(Chrome 事件时钟) | ≈32.3ms（主站包执行后立即，未等滚动） |
| goto(domcontentloaded) 返回耗时 | 32ms（naive iframe 随主站包即刻创建） |
| 高度应用前 #afterFloor Y | 6981.36 |
| 高度应用后 #afterFloor Y | 8751.36 |
| **实际位移跳变** | **1770.0 px** |
| 上报最终高度 | 1930 |
| 累计 CLS（非 recent-input） | 0.2597（1 条 layout-shift） |

对比：稳定方案在同样 390 窄屏、首层紧凑下的就绪校正量为 **-20.0 px**，且等待期间最大波动 **0.0 px**；naive 模式在慢启动完成瞬间产生 **1770.0 px** 的突发位移。（截图 `naive-narrow-01-pending-160.png` / `naive-narrow-02-after-jump.png`）

## 5. 超时备选与单独重试（1280，超时阈值 2500ms，入口人为延迟 9000ms）

| 项 | 实测 |
| --- | --- |
| 超时事件耗时 | 2502ms |
| 备选文字开头 | 楼层简表（主站备选文字） OFFLINE FALLBACK  楼层交互版暂时无法接入，以下为主站整理的楼层概览，可先按此规划参观：  1F 序厅 · 城市记忆特展：18 米沿革浮雕与整点灯光展演、城市记忆老照片展、临展「江畔人家」；服务台、 |
| floor.html 请求次数（含被中止的首轮） | 2 |
| floor.html 起始ms | 状态 | 失败原因 | 耗时ms |
| --- | --- | --- | --- |
| 47.5 | ABORT | net::ERR_ABORTED blocked=None | None |
| 3047.8 | 200 |  | 1.1 |

重试后检查点：

| 项 | 值 |
| --- | --- |
| phase | ready |
| retryCount | 1 |
| fallbackHidden | True |
| appliedHeight | 1365 |
| frameH | 1365 |
| 嵌入实测 contentH | 1365 |

## 6. 楼层站独立访问

| 状态 | 高度px | 备注 |
| --- | --- | --- |
| 1F 紧凑 @1280 | 1365 | zones=4 |
| 2F 紧凑 @1280 | 1365 | zones=5 |
| 2F 舒展 @1280 | 1789 | extra=grid |
| 390 窄屏 | 2972 | innerW=390 |

## 7. 断言清单

| 结果 | 场景 | 断言 | 实测细节 |
| --- | --- | --- | --- |
| ✅ | stable-narrow | 主站段包含首页/main.css/main.bundle.js 且均 200 | ["/:200", "/assets/main.css:200", "/assets/main.bundle.js:200", "/favicon.svg:200"] |
| ✅ | stable-narrow | 嵌入入口段包含 floor.html 与 entry.bundle.js | ["http://127.0.0.1:8102/floor.html?embed=1&parentOrigin=http%3A%2F%2F127.0.0.1%3A8101&session=1&t=1796750429086", "http://127.0.0.1:8102/assets/entry.css", "http://127.0.0.1:8102/assets/entry.bundle.js"] |
| ✅ | stable-narrow | 楼层段包含 /api/floor/1（首层详情按需加载） | ["/api/floor/1:200 903.3ms"] |
| ✅ | stable-narrow | 懒加载时机：嵌入入口在主站包完成之后才发起 | "main.bundle end≈11ms; floor.html start=1142.7ms" |
| ✅ | stable-narrow | 等待期占位高度恒定且下一段哨兵位移≈0 | "pendingWindowShiftMax=0.0px" |
| ✅ | stable-narrow | 窄屏最终高度精确回写外页(iframe样式/矩形=嵌入实测) | "outer=1947 frameContent=1947 frameRect=1947 style=1947px" |
| ✅ | stable-narrow | 预留值接近首层实测，首次同步校正量小(≤250px) | "readyCorrection=-20.0px reserve=1950 final=1947" |
| ✅ | stable-narrow | 紧凑/舒展两种高度均可切换且不同 | "compact=1947 comfortable=2877 backCompact=1947" |
| ✅ | stable-narrow | 无页面 JS 错误 | [] |
| ✅ | wide-stable | 宽屏三段网络齐全 | {"main-site": 4, "embed-entry": 3, "floor-data": 4} |
| ✅ | wide-stable | 竞态：慢的旧 1F 响应被嵌入站令牌丢弃 | {"id": "1", "token": 2, "currentToken": 3, "currentFloor": "3", "ms": 1806} |
| ✅ | wide-stable | 竞态结束后渲染/上报的是当前 3F | {"frame": {"innerW": 994, "innerH": 1340, "contentH": 1340, "rootScrollH": 1340, "floor": "3", "density": "compact", "seq": 5, "contentReady": true, "zones": 4, "activeTab": "3", "extraDisplay": "none"}, "outerFloor": "3 |
| ✅ | wide-stable | 旧消息防护：低 seq 假高度(99999)被外页丢弃，真实高度不变 | {"before": 1340, "afterApplied": 1340, "dropped": 1, "ignoredEvent": true, "outerSeq": 5} |
| ✅ | wide-stable | 宽屏密度切换高度变化且同步 | {"compact": 1365, "comfortable": 1731} |
| ✅ | wide-stable | 宽→窄后窄屏高度重新测量并精确同步 | {"cp": {"viewport": {"w": 390, "h": 844}, "appliedHeight": 1923, "frameH": 1923, "frameStyleH": "1923px"}, "frame": {"innerW": 332, "innerH": 1923, "contentH": 1923, "rootScrollH": 1923, "floor": "3", "density": "compact |
| ✅ | wide-stable | 无页面 JS 错误 | [] |
| ✅ | naive-narrow | naive 模式复现大幅位移(跳变≥800px) | "afterY 6981.36 -> 8751.36，jump=1770.0px；上报高度=1930" |
| ✅ | naive-narrow | naive 嵌入随主站立即发起(早于滚动) | "floor.html Chrome事件发起≈32.3ms，goto返回≈32ms，滚动在goto之后" |
| ✅ | naive-narrow | naive 最终高度仍与嵌入实测一致 | {"outer": 1930, "frame": 1930, "rect": 1930} |
| ✅ | naive-narrow | naive 无稳定占位元素参与(placeholder不存在于流程) | {"label": "00-naive等待期(iframe仅160px)", "t": 1103.7, "scrollY": 6314, "afterY": 6981.36, "slotH": 263.33, "frameH": 160, "frameStyleH": "160px", "placeholderHidden": null, "fallbackHidden": null, "phase": "naive", "curren |
| ✅ | naive-narrow | 无页面 JS 错误 | [] |
| ✅ | timeout-retry | 超时事件在约 2.5s 阈值后触发 | {"gen": 1, "elapsedMs": 2502, "timeoutMs": 2500} |
| ✅ | timeout-retry | 超时后外页备选文字与重试按钮可见 | {"fallbackVisible": true, "retryVisible": true} |
| ✅ | timeout-retry | 超时后旧 iframe 被移除且其入口请求中止 | {"phase": "timeout", "entryDocs": 2, "aborted": ["net::ERR_ABORTED blocked=None"]} |
| ✅ | timeout-retry | 重试单独恢复楼层区：retry 轮次就绪且备选隐藏 | {"label": "01-重试后楼层区恢复", "t": 3189.1, "scrollY": 3434, "afterY": 5301.52, "slotH": 1403, "frameH": 1365, "frameStyleH": "1365px", "placeholderHidden": true, "fallbackHidden": true, "phase": "ready", "currentFloor": "1",  |
| ✅ | timeout-retry | 重试产生第二次嵌入入口请求（楼层区独立重建） | [{"start": 47.5, "status": null, "failed": "net::ERR_ABORTED blocked=None"}, {"start": 3047.8, "status": 200, "failed": null}] |
| ✅ | timeout-retry | 恢复后楼层数据正常渲染 | {"innerW": 994, "innerH": 1365, "contentH": 1365, "rootScrollH": 1365, "floor": "1", "density": "compact", "seq": 2, "contentReady": true, "zones": 4, "activeTab": "1", "extraDisplay": "none"} |
| ✅ | timeout-retry | 无页面 JS 错误 | [] |
| ✅ | standalone | 独立访问返回楼层页且渲染 3 个楼层标签 | 3 |
| ✅ | standalone | 首层详情自动加载(4 个区域) | {"innerW": 1280, "contentH": 1365, "floor": "1", "density": "compact", "zones": 4, "activeTab": "1"} |
| ✅ | standalone | 独立页切换楼层正常(2F 5 区域) | {"floor": "2", "zones": 5, "contentH": 1365} |
| ✅ | standalone | 独立页两种高度切换生效(舒展显示动线区且更高) | {"compactF2": {"floor": "2", "zones": 5, "contentH": 1365}, "comfortableF2": {"density": "comfortable", "extra": "grid", "contentH": 1789}} |
| ✅ | standalone | 窄屏独立访问高度正常 | {"innerW": 390, "contentH": 2972} |
| ✅ | standalone | 独立访问同样记录入口+楼层两段网络 | {"embed-entry": 4, "floor-data": 2} |
| ✅ | standalone | 无页面 JS 错误 | [] |

## 8. 复现方式


```bash
# 终端 1：启动两个本地站点（或 bash scripts/start.sh）
node server/serve.mjs
# 主站（外页）        http://127.0.0.1:8101/
# 楼层站（可独立访问） http://127.0.0.1:8102/floor.html
# 问题对照模式         http://127.0.0.1:8101/?mode=naive
# 超时演练            http://127.0.0.1:8101/?embedTimeout=2500 （可用 POST :8102/__control 调大 entryDelayMs）

# 终端 2：真实 Chrome 录制并生成本报告
python3 scripts/record_chrome.py            # 加 --headed 可观看浏览器动作
```
延迟控制接口（仅监听 127.0.0.1）：`GET/POST http://127.0.0.1:8102/__control`，
字段 `entryDelayMs / entryAssetDelayMs / floorDelayMs / floorDelays.{1,2,3}`；
`POST /__control/reset` 恢复默认。


## 9. 截图索引

- `screenshots/stable-narrow-01-first-screen.png`
- `screenshots/stable-narrow-02-main-content-reading.png`
- `screenshots/stable-narrow-03-pending-placeholder.png`
- `screenshots/stable-narrow-04-ready-compact.png`
- `screenshots/stable-narrow-05-comfortable.png`
- `screenshots/wide-stable-01-first-screen.png`
- `screenshots/wide-stable-02-pending.png`
- `screenshots/wide-stable-03-ready-f1-compact.png`
- `screenshots/wide-stable-04-f1-comfortable.png`
- `screenshots/wide-stable-05-race-f3-wins.png`
- `screenshots/wide-stable-06-stale-ignored.png`
- `screenshots/wide-stable-07-resized-narrow.png`
- `screenshots/naive-narrow-01-pending-160.png`
- `screenshots/naive-narrow-02-after-jump.png`
- `screenshots/timeout-retry-01-timeout-fallback.png`
- `screenshots/timeout-retry-02-after-retry.png`
- `screenshots/standalone-01-wide-1f.png`
- `screenshots/standalone-02-f2-comfortable.png`
- `screenshots/standalone-03-narrow.png`

---
*本报告由 `scripts/record_chrome.py` 自动生成，所有数值来自本次真实 Chrome 运行。*
