# 表面材质光照试片 · 真实浏览器实测报告

- 开始时间：2026-12-08T17:19:07.735Z
- 浏览器：159.0.8154.6（/Users/zhangzelong/Library/Caches/ms-playwright/chromium-1255/chrome-mac-arm64/Google Chrome for Testing.app/Contents/MacOS/Google Chrome for Testing）
- UA：Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/159.0.0.0 Safari/537.36
- WebGL：ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (LLVM 10.0.0) (0x0000C0DE)), SwiftShader driver)
- 视口：1440×900，DPR=1，headless + SwiftShader
- 结论：**全部断言通过 ✅**（61/61）

复现：`npm install && npm run measure`（脚本会先 `npm run build`，再用 Playwright 驱动真实 Chromium 访问 `http://127.0.0.1:4173/`）。

## 1. 构建产物与拆包

| 产物 | 原始体积 | gzip |
| --- | --- | --- |
| assets/swatch-stage-B3U9_jNO.js | 32.32 KB | 11.08 KB |
| assets/index-DeKHH-AD.js | 20.23 KB | 7.72 KB |
| assets/style-CQ5fSXCV.css | 11.56 KB | 3.37 KB |

首屏只加载 `index-*.js`（列表 + 2D 缩略图 + 编排）与 `style.css`；`swatch-stage-*.js` 包含全部 WebGL 渲染器、GLSL、几何与程序化纹理生成，仅在首次打开试片时经 `import()` 请求。懒 chunk 通过 `import` 复用主包内的运行时注册表，保证计数单例。

## 2. 段 A · 首屏列表

| 导航计时 | ms |
| --- | --- |
| responseStart | 3 |
| domInteractive | 15 |
| DOMContentLoaded | 414 |
| loadEvent | 414 |
| FCP | - |
| LCP(Observer) | - |

逐帧 rAF 间隔（探针独立采样）：

| 样本数 | 平均 FPS | 平均间隔ms | p50 | p95 | p99 | 最大 | 掉帧(>33ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 49 | 60.2 | 16.62 | 16.7 | 16.7 | 16.8 | 16.8 | 0 |

长任务：1 个，合计 372ms，最长 372ms。

本段资源：

| 资源 | 类型 | 传输KB | 编码KB | 耗时ms |
| --- | --- | --- | --- | --- |
| assets/index-DeKHH-AD.js | script | 8 | 7.7 | 6 |
| assets/style-CQ5fSXCV.css | link | 3.7 | 3.4 | 5 |
| /favicon.svg | other | 0.7 | 0.5 | 1 |

截图：[01-list-first-screen.png](shots/01-list-first-screen.png)

## 3. 段 B · 首次进入 3D 试片（高光釉瓷）

- 点击到就绪（Playwright 墙钟）：**1489ms**（首次含 chunk 下载/解析、程序化纹理生成、着色器编译，允许的一次性卡顿）
- 帧推进：5 → 21（500ms 窗口）
- 拖拽 110,-60px：光源 26°/20° → 72°/45°；像素哈希 3599243578 → 2110049156（变化=true）
- 固定预览：1110×834 dataURL，约 1291KB；切回实时=true

应用内逐帧开销（rAF 间隔 + GL 绘制段耗时，最近 300 帧环形缓冲）：

| 样本 | FPS | 帧间隔p50 | 帧间隔p95 | 帧间隔max | GL绘制均值ms | GL绘制p95 | GL绘制max |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 67 | 26.982401030969356 | 33.399999999999636 | 50.099999999999454 | 83.30000000000018 | 0.1492753626535768 | 0.4000000022351742 | 0.5 |

浏览器探针逐帧间隔：

| 样本数 | 平均 FPS | 平均间隔ms | p50 | p95 | p99 | 最大 | 掉帧(>33ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 74 | 28.3 | 35.36 | 33.4 | 50.1 | 83.3 | 83.3 | 25 |

长任务：2 个，合计 1244ms，最长 908ms（初始化集中在加载态，退出后不再出现）。

本段新增资源（懒加载）：

| 资源 | 类型 | 传输KB | 编码KB | 耗时ms |
| --- | --- | --- | --- | --- |
| assets/swatch-stage-B3U9_jNO.js | script | 11.4 | 11.1 | 3 |

截图：[默认基准实时画面](shots/02-stage-glaze-default.png) · [拖拽后](shots/02b-stage-glaze-dragged.png) · [固定预览图](shots/03-fixed-preview.png)

## 4. 段 C · 退出后（列表文字区）

- 返回点击到循环/会话归零：**182ms**
- 退出后 #stage-host 画布数：0；全页 canvas 数：3（即三张缩略图）

退出后 1.6s 列表逐帧节奏：

| 样本数 | 平均 FPS | 平均间隔ms | p50 | p95 | p99 | 最大 | 掉帧(>33ms) |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 61 | 60.9 | 16.42 | 16.7 | 16.7 | 16.8 | 16.8 | 0 |

长任务：1 个，合计 105ms，最长 105ms。

setTimeout(0) 事件循环 ping（15 次）：

| p50 ms | p95 ms | max ms |
| --- | --- | --- |
| 5 | 5.4 | 5.4 |

截图：[04-list-after-exit.png](shots/04-list-after-exit.png)

## 5. 连续三次进出 · 绘制数量核对

| # | 试片 | 进入墙钟ms | 就绪时帧计数 | 帧推进 | 进入循环 | 退出归零ms | 退出循环/会话 | 会话Δ | 循环启动/取消Δ | 上下文Δ | p95帧间隔ms | GL p95 ms |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| 1 | glaze | 402 | 0 | 1→15 | 1 | 151 | 0/0 | 1/1 | 1/1 | 1/1 | 50 | 0.30000000074505806 |
| 2 | brush | 434 | 0 | 1→14 | 1 | 153 | 0/0 | 1/1 | 1/1 | 1/1 | 66.70000000000073 | 0.3999999985098839 |
| 3 | matte | 413 | 0 | 1→14 | 1 | 171 | 0/0 | 1/1 | 1/1 | 1/1 | 50.099999999998545 | 0.3999999985098839 |

每一次进入都恰好 1 个 rAF 绘制循环、1 个会话、1 个 WebGL 上下文；退出后三者全部归零，三次累计启动/取消、创建/释放一一对应，不存在多循环叠更新。

## 6. 竞态与绘制环境恢复

### 6.1 同一任务连点两个试片

| 项 | 结果 |
| --- | --- |
| 最终接管画面 | brush |
| 活动循环 / 会话 | 1 / 1 |
| 舞台画布数 | 1 |
| brush 帧推进 | 5→17 |
| glaze 被中止事件 | true |
| R1 内新增会话数 | 1 |

### 6.2 快速 open→close→open→close 突发

| 打开状态 | 活动循环 | 活动会话 | 残留画布 | 新增会话 |
| --- | --- | --- | --- | --- |
| false | 0 | 0 | 0 | 0 |

### 6.3 初始化检查点期间退出（慢初始化钩子 320ms）

| 退出后打开 | 活动循环 | 活动会话 | 残留画布 | matte 生命周期事件 |
| --- | --- | --- | --- | --- |
| false | 0 | 0 | 0 | loop-stop → session-dispose → open-intent → open-imported → close → open-aborted |

### 6.4 WebGL 上下文丢失 → 恢复

| 项 | 结果 |
| --- | --- |
| loseContext 调用 | true |
| contextlost 计数 | 1 |
| 丢失期间循环仍在 | true |
| 丢失期间帧计数仍增长 | true |
| restoreContext 调用 | true |
| contextrestored 计数 / 重建错误 | 1 / 0 |
| 恢复后像素哈希（拖动前→后） | 18958527 → 3869088603 |
| 恢复后继续绘制且拖拽生效 | true |
| 截图 | [07-context-restored.png](shots/07-context-restored.png) |

## 7. 断言清单

| 结果 | 断言 | 细节 |
| --- | --- | --- |
| ✅ | 首屏注入了 __matlab 核验 API |  |
| ✅ | 三张 2D 小图全部生成 | 3/3 |
| ✅ | 三张卡片标题与说明文字开页可见 | glaze:高光釉瓷/42字；brush:拉丝金属/43字；matte:磨砂微水泥/45字 |
| ✅ | 首屏未请求 3D 懒加载 chunk | assets/index-DeKHH-AD.js, assets/style-CQ5fSXCV.css, /favicon.svg |
| ✅ | 列表主包保持轻量（JS 原始 < 40KB） | assets/index-DeKHH-AD.js 20.23KB |
| ✅ | 3D 代码独立为懒加载 chunk（>10KB） | assets/swatch-stage-B3U9_jNO.js 32.32KB |
| ✅ | 首屏逐帧节奏正常（采样≥30，p95 间隔 < 50ms） | {"samples":49,"fps":60.2,"avgMs":16.62,"p50Ms":16.7,"p95Ms":16.7,"p99Ms":16.8,"maxMs":16.8,"jankyFrames":0} |
| ✅ | 首次进入后活动绘制循环 = 1 | activeLoops=1 |
| ✅ | 首次进入后会话数 = 1 | alive=1 |
| ✅ | 试片帧计数持续推进 | 5 → 21 |
| ✅ | 首进懒加载了 swatch-stage chunk | assets/swatch-stage-B3U9_jNO.js |
| ✅ | 拖拽改变了光源角度读数 | before 26/20 → after 72/45 |
| ✅ | 拖拽改变了画布像素（光源确实在动） | 3599243578 → 2110049156 |
| ✅ | 固定预览图为真实渲染 dataURL 且尺寸正常 | {"width":1110,"height":834,"srcPrefix":"data:image/png;base64,","srcKB":1291} |
| ✅ | 从固定预览切回实时 3D 成功 |  |
| ✅ | 首进初始化长任务在可接受范围内（最长 < 2500ms） | longTasks=2 个 / 最长 908ms |
| ✅ | 退出后绘制循环归零 |  |
| ✅ | 退出后试片会话归零 |  |
| ✅ | 退出后舞台画布被移除 | #stage-host canvas=0 |
| ✅ | 列表只剩 3 张缩略图画布 | document canvas=3 |
| ✅ | 退出后列表逐帧 p95 < 50ms（文字区不卡） | {"samples":61,"fps":60.9,"avgMs":16.42,"p50Ms":16.7,"p95Ms":16.7,"p99Ms":16.8,"maxMs":16.8,"jankyFrames":0} |
| ✅ | 退出后事件循环 ping p95 < 30ms | p95=5.4 max=5.4 |
| ✅ | 退出后无长任务堆积 | {"count":1,"totalMs":105,"maxMs":105,"tasks":[{"start":10010,"duration":105}]} |
| ✅ | 第 1 次进入 glaze：绘制循环恰为 1 |  |
| ✅ | 第 1 次进入 glaze：帧仍在推进 | 1→15 |
| ✅ | 第 1 次退出 glaze：循环与会话归零 |  |
| ✅ | 第 1 次进出计数平衡 | {"sessionsCreated":1,"sessionsDisposed":1,"loopsStarted":1,"loopsCancelled":1,"contextsCreated":1,"contextsDisposed":1} |
| ✅ | 第 1 次退出后无残留画布 |  |
| ✅ | 第 2 次进入 brush：绘制循环恰为 1 |  |
| ✅ | 第 2 次进入 brush：帧仍在推进 | 1→14 |
| ✅ | 第 2 次退出 brush：循环与会话归零 |  |
| ✅ | 第 2 次进出计数平衡 | {"sessionsCreated":1,"sessionsDisposed":1,"loopsStarted":1,"loopsCancelled":1,"contextsCreated":1,"contextsDisposed":1} |
| ✅ | 第 2 次退出后无残留画布 |  |
| ✅ | 第 3 次进入 matte：绘制循环恰为 1 |  |
| ✅ | 第 3 次进入 matte：帧仍在推进 | 1→14 |
| ✅ | 第 3 次退出 matte：循环与会话归零 |  |
| ✅ | 第 3 次进出计数平衡 | {"sessionsCreated":1,"sessionsDisposed":1,"loopsStarted":1,"loopsCancelled":1,"contextsCreated":1,"contextsDisposed":1} |
| ✅ | 第 3 次退出后无残留画布 |  |
| ✅ | 连续三次进出：会话创建/销毁各 3 | 3/3 |
| ✅ | 连续三次进出：rAF 循环启动/取消各 3（无叠更新） | 3/3 |
| ✅ | 连续三次进出：WebGL 上下文创建/释放各 3 | 3/3 |
| ✅ | 三次进出后全局活动循环仍为 0 |  |
| ✅ | 连点两个试片后只接管后选的 brush | activeId=brush |
| ✅ | 连点后画面只有一个舞台画布/一个循环 | canvas=1 loops=1 |
| ✅ | 后到的 brush 会话正常出帧 |  |
| ✅ | 先点的 glaze 被中止且未创建会话 | createdDelta=1 |
| ✅ | 快速开关突发后无打开的舞台 |  |
| ✅ | 快速开关突发后无循环/会话/画布残留 | {"open":false,"activeLoops":0,"aliveSessions":0,"canvasLeft":0,"createdDelta":0,"disposedDelta":0} |
| ✅ | 快速开关突发没有创建任何会话（过期内容全部丢弃） |  |
| ✅ | 初始化中退出后舞台关闭且零循环零会话 |  |
| ✅ | 初始化中退出后无画布残留 |  |
| ✅ | 被中止的初始化没有留下未释放计数 | {"status":{"open":false,"loops":0,"sessions":0},"canvasLeft":0,"createdDelta":0,"disposedDelta":0,"matteEvents":["loop-stop","session-dispose","open-intent","open-imported","close","open-aborted"]} |
| ✅ | 初始化中止后可重新进入试片并正常出帧 |  |
| ✅ | 能触发 WebGL 上下文丢失事件 |  |
| ✅ | 丢失期间绘制循环不退出（数量仍为 1） |  |
| ✅ | 上下文恢复后重建资源并收到 restored | restored=1 errors=0 |
| ✅ | 恢复后当前 brush 试片继续绘制且拖拽生效 | 18958527→3869088603 |
| ✅ | 全程无未捕获页面异常 |  |
| ✅ | 全程无应用级 console error |  |
| ✅ | 最终舞台关闭且零活动循环 |  |
| ✅ | 最终 DOM 无舞台画布残留 | {"stageCanvases":0,"allCanvases":3,"overlayHidden":true} |
