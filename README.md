# 工位台 · 分拣 / 三维堆放复盘（本地工位页）

面向仓库工位的纯本地 TypeScript 应用。普通班组在小屏上连扫箱号看回执；主管进入三维复盘，
在慢链路上回放整批几万箱的堆放关系。两个入口相互独立，扫码能力不依赖复盘模块的生命周期。

## 快速开始

```bash
npm install
npm run build     # 类型检查 + 生成班次数据 + 双版本生产构建 + 100KB 体积闸门
npm start         # http://localhost:5177/  （入口页可选 /v1/ 或 /v2/）
npm test          # build + 真实 Chromium 端到端验证（Playwright 驱动本机缓存浏览器）
npm run shots     # 真实浏览器截图，输出到 tmp/shots/（分拣 / 三维复盘 / 资源记录）
```

## 实测结果（headless Chromium，本机）

`npm test` 共 19 项断言全部通过，关键数字：

- 首屏脚本压缩传输 **≈5.9 KB gzip**（限制 100 KB），首屏复盘资源请求数 **0**
- 输入可用时刻 **14~27ms**（导航后 `performance.now()` 口径）
- slow 链路（400kbps/400ms）加载 4.2 万箱数据期间，4 箱/秒 × 20 秒实扫：
  **P95 录入→可见 28~30ms**（限制 120ms），最大单条 ≈34ms，80 条回执全部归属当前班次
- edge 链路活跃传输中切班：旧流 abort，页面出现「迟到事件拦截」记录（如 *fetch 异常晚到（会话已切换）*），
  新班次 epoch 不被覆盖；退出后 canvas=0，无 WebGL/Worker 残留
- v1/v2 应用侧复盘资源哈希不同、类型对应；测量条件 localStorage 跨版本保留

## 需求与实现对照

| 要求 | 实现 |
| --- | --- |
| 分拣 / 复盘独立进入 | 哈希路由 `#/sort`、`#/review`；扫码框在常驻外壳（header）内，路由切换不销毁；复盘模块 `await import()` 懒加载 |
| 首屏脚本 ≤100KB，复盘脚本/数据零请求 | 无框架原生 TS，入口 gzip ≈ 5.6KB；three.js / 复盘视图 / 解析 Worker 全部动态分块，进入复盘才产生请求；`scripts/build.mjs` 内置体积闸门 |
| 慢链路可退出、可切班，晚到事件不覆盖新班次 | `ReviewSession` 单调 epoch + `AbortController` 断流 + `worker.terminate()` + WebGL `dispose()/forceContextLoss()`；视图层再持一层 viewEpoch 引用守卫，迟到回调只进“迟到事件拦截”提示，不写 UI |
| 加载中 4 箱/秒，P95 录入→可见 ≤120ms | 文本解析全部在 Worker（Transferable 定型数组回传），主线程只做本地同步回执；双 `requestAnimationFrame` 口径测“绘制到屏幕”；端到端测试以 250ms 间隔实扫验证 |
| 回执始终属于当前班次 | `ScanRegistry` 按班次持有独立 `ScanSession`，回执生成时写入 `shiftId`，切班不丢历史 |
| 两个独立生产构建可重访，条件可比较 | 构建 v1/v2 到 `dist/v1`、`dist/v2`，版本标记注入使应用侧资源哈希不同（three 等第三方库哈希稳定可缓存）；测量条件存 localStorage，同源跨版本保留 |

## 页面上能看到的测量信息

- 页脚：本次访问的脚本启动时刻与**输入可用时刻**（`performance.now()` 口径）
- 右上「测量条件与资源记录」抽屉：
  - 设备 / 链路画像 / CPU 节流 / 备注（localStorage 持久化，跨构建版本保留）
  - `PerformanceResourceTiming` 全量资源表（线上传输体积 / 解码体积 / 协议 / 耗时）
  - 首屏脚本压缩传输合计与 100KB 闸门对比、FCP、DOMContentLoaded、长任务统计
- 分拣页：当前班次的实时 P95 / 最大录入→可见延迟与样本数
- 复盘页：当前会话 epoch、下载/解析进度、被拦截的迟到事件清单

## 慢链路模拟

服务端 `/api/stream?shift=...&profile=...` 按画像节流推送（首包延迟 + 令牌式定速）：

| profile | 带宽 | 延迟 |
| --- | --- | --- |
| lan | 不限速 | 0 |
| fast4g | 1.5 Mbps | 80ms |
| slow | 400 kbps | 400ms |
| edge | 150 kbps | 800ms |

客户端 abort 后服务端收到 `close` 立即停止推送，不做无用功。

## 目录结构

```
src/
  main.ts               常驻外壳：导航、扫码框、路由、测量抽屉
  scan/                 扫码会话、回执、延迟统计（无网络依赖）
  sort/                 分拣视图
  review/
    session.ts          加载生命周期：epoch 守卫 / abort / terminate
    parse.worker.ts     流文本解析 Worker
    scene.ts            three.js InstancedMesh 三维堆放与回放
    view.ts             复盘视图状态机
  telemetry/perf.ts     Performance API 资源记录、长任务观察
  state/conditions.ts   测量条件持久化
server/server.mjs       静态服务 + 节流数据流 + gzip
scripts/build.mjs       双版本构建 + 体积/哈希闸门
scripts/gen-data.mjs    确定性班次数据（3.8 万 / 4.2 万 / 5 千箱）
tests/e2e.mjs           真实浏览器端到端验证
```

## 端到端验证覆盖（tests/e2e.mjs）

- A 首屏：输入可用时刻、复盘资源零请求、脚本 ≤100KB
- B slow 链路加载 4.2 万箱数据期间，20 秒内 4 箱/秒实扫，P95 ≤120ms、回执班次正确
- C 加载中切班：epoch 递增、旧流迟到事件被拦截、退出后 canvas 回收、小班次三维渲染与回放
- D 重访 v2：独立构建打开、条件跨版本保留、变化的复盘资源可渲染、v2 延迟同样达标
- E 全程无页面脚本异常
