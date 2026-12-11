# 设备巡检工作台

本地可运行的真实工作台（TypeScript + React + Vite + Express）。巡检人只看当前站点；
少数人打开约 4 万条历史采样；历史按需加载，冷开只取 79 KB 左右。

## 运行

```bash
npm install
npm run dev        # 开发：Vite HMR (5173) + API (4173, API_ONLY)
npm run build      # tsc --noEmit + vite build → dist/
npm run serve      # 生产：单端口 4173 同时服务静态资源与 API（固定慢网配置）
```

### 固定慢网配置（真实链路延迟 + 带宽，非"点得快"）

浏览器访问 `http://localhost:4173`，服务端对 **API 与静态资源** 统一施加：

| 环境变量 | 默认 | 含义 |
|---|---|---|
| `LINK_LATENCY_MS` | `250` | 每个请求首字节延迟 |
| `LINK_BPS` | `187500` | 每响应带宽（≈1500 kbps，chunked 发送 + gzip） |
| `SUBMIT_DELAY_MS` | `0` | 提交处理的额外确定性延迟（仅供功能测试） |

关闭慢网：`LINK_LATENCY_MS=0 LINK_BPS=0 npm run serve`。

## 可重现的站点数据

- 12 个站点写死在 `server/data.ts`，每站有测点、单位、额定/预警/临界阈值。
- 信号是指定时种子 + 时间的确定性曲线（`mulberry32` + 正弦 + 分钟级噪声/尖峰），
  同一站点同一分钟永远得到同一读数；`/api/bootstrap` 的读数按 10 秒桶对齐。
- 历史窗口对齐 60 秒网格，重复请求逐点相同，并带 `fingerprint`（站点 + 版本 + 窗口）。
- 值班记录种子按站点确定性生成；新提交按 `stationId + requestId` 幂等去重。

## 需求 → 实现对照

1. **站点清单 / 当前读数 / 可编辑值班记录 / 可直接打开的历史详情**
   `src/App.tsx` 左侧站点栏 + 读数卡 + 值班记录表单 + 历史卡片一步打开。
   历史详情含 Canvas 折线、预警/临界/额定参考线、十字准线 tooltip、数据表视图。

2. **冷开首页独立可用，历史大资源按需下载**
   - 图表模块只通过 `src/App.tsx` 里唯一的 `import('./TrendChart')` 动态引入；
     Vite 产出独立的 `TrendChart-*.js` chunk（约 3 KB gzip）。
   - 历史 API 只在点击"打开历史详情"时请求（约 21 KB gzip / 40,000 点）。
   - 实测冷开请求 0 个 history、0 个图表块（见下方测量）。
   - 冷开读数与录入不依赖历史：即使图表 chunk 被网络阻断，读数与录入照常工作
     （`tests/inspection.spec.ts` 的冷开用例直接 abort 该 chunk 验证）。

3. **反复换站 / 返回 / 历史未显示时提交，旧结果不覆盖新站**
   - 所有异步结果都带 `stationId + requestKey`；reducer 在 `src/store.ts` 拒绝
     不匹配当前站点或已被新请求取代的结果。历史载荷还校验 `payload.stationId`。
   - 每个站点有独立 `Histories` 槽；切换站点只读取当前站点的槽，绝不把旧站图表搬过来。
   - 换站会中止旧站点尚未开始的读数/记录加载（历史下载保留，返回时秒开），提交永不中止。
   - 草稿按站点保存；提交回执记录"提交时的站点名 + 规范化文本"，确认与输入一致；
     只有确认成功的**那条原文**才会被清空（之后继续输入不会被误删）。
   - 关闭历史会 bump slot epoch，迟到载荷不会把已收起的历史重新弹出来。

4. **数据不可用时读数与新记录照常；重试只更新仍在看的有效详情**
   - 读数失败：保留该站点 bootstrap 读数并显示非阻塞告警，表单不禁用。
   - 记录列表 404/5xx：显示告警，新记录仍可提交，确认后即时出现在列表。
   - 历史失败：读数与录入完全不受影响；重试只针对当前屏幕上的站点/详情，
     其它站点的槽不受影响；重试失败时保留上一次成功的图（不闪空）。

5. **真实浏览器固定慢网测量 + 连续换站 10 次以上 + 稳定后资源回落**
   `npm run perf` 启动 250ms/183KB/s 的服务端，用本机 Google Chrome（headless，
   1280×960）实测并输出 `tmp/perf-report.json`，任何一项不达标即退出非 0。

## 测量结果（本机，2026-12-11）

链路：250 ms 延迟 / 183 KB/s / gzip，真实 Chrome。

| 指标 | 实测 | 阈值 |
|---|---|---|
| 冷开首次可操作（读数可见 + 录入框可输入） | **1.28 s** | < 8 s |
| 冷开传输字节 | **79.2 KB**（0 history / 0 chart chunk） | — |
| 值班记录录入响应（点击→确认回执） | **0.33 s** | < 5 s |
| 历史打开 | 0.83 s（20.7 KB 载荷 + 3.1 KB 图表块） | — |
| 连续换站 12 次 | 平均 33 ms / 最大 37 ms | ≥10 次 |
| 稳定后在途请求 | **0** | = 0 |
| 稳定后 3 s 空闲任务耗时 | **0.3 ms**（初始 6.6 ms） | ≤ 120 ms 且 ≤ 初始×3 |
| 堆内存 | 2.93 MB → 3.63 MB | ≤ max(初始×1.35, 初始+8 MB) |

资源回落机制：历史载荷按 LRU 只保留 3 个站点、关闭即释放；读数/记录请求在换站时中止；
图表无动画循环/timer；所有监听器在组件卸载时清理。

## 验证

```bash
npm test          # build + Playwright 功能套件（12 个用例，真实 Chrome）
npm run perf      # build + 固定慢网测量（8 项断言）
```

功能套件覆盖：迟到历史载荷不串站、10 次快速换站收敛、历史加载中提交、草稿跨站保留、
关闭后迟到载荷不重开、冷开零历史请求、图表 chunk 阻断仍可录入、读数/记录/历史三类不可用、
重试只刷新当前详情等。测试用 `page.route` 主动挂起/失败/阻断请求，可确定性复现慢网。

## 目录

```
shared/types.ts       前后端共享类型与阈值判定
server/data.ts        站点 fixture、确定性信号、历史/记录生成
server/index.ts       本地服务：慢网中间件、gzip、API、静态资源
src/store.ts          单 reducer 状态机（站点隔离 / 请求 key / 回执 / LRU）
src/TrendChart.tsx    ~4 万点 Canvas 趋势（动态 import，独立 chunk）
src/components.tsx    读数卡、值班记录表单、回执、历史面板
src/App.tsx           页面装配 + 唯一的图表懒加载入口
tests/                Playwright 功能套件（Chromium/Chrome）
scripts/perf.mjs      固定慢网实测脚本
```
