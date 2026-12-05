# 动效对照实验室 · Reduced-Motion Parity Lab

回答一个具体问题：**改页面动效时，开启「减少动态效果」之后，信息会不会也少一截？**

这是一个用 **React 18 + TypeScript + Vite** 写的纯本地演示。三组典型有状态交互——
**视图切换、展开内容、临时提示**——各做左右两栏并排：左栏 A 固定「普通动效」（完整过渡），
右栏 B 固定「减少动态」（运动归零、即时落点）。两栏渲染同一份内容、走同一套动作协议，
到达同一结果；页面还提供系统偏好跟随、本页覆盖开关、实时状态记录、代际竞态守卫，
以及 4 串可逐步走的演示脚本和两套自动化验证。

## 运行

```bash
npm install
npm run dev        # 开发服务器 http://127.0.0.1:5173
```

其他命令：

```bash
npm run build      # tsc --noEmit 类型检查 + vite 生产构建（输出 dist/）
npm run preview    # 预览生产构建（默认 http://127.0.0.1:4173，端口被占用时自动顺延）
npm run selfcheck  # 竞态引擎 / Toast 队列 / 补间的确定性断言（tsx + 假时钟，8 组场景）
npm run smoke      # Playwright 端到端冒烟（优先系统 Chrome，失败回退自带 Chromium）
```

跑端到端冒烟前先在另一个终端启动预览：

```bash
npm run build && npm run preview
npm run smoke                      # 默认访问 http://127.0.0.1:4173
BASE_URL=http://127.0.0.1:4174 npm run smoke   # 端口顺延时用 BASE_URL 覆盖
```

冒烟截图输出到 `/tmp/motion-parity-smoke/`。本项目无后端、无外部网络请求；
动效覆盖选择只存浏览器 `localStorage`。

## 页面怎么用

1. **动效偏好面板（`#settings`）**：实时读取并监听 `(prefers-reduced-motion: reduce)`；
   三档本页覆盖 `跟随系统 / 完整动效 / 减少动态`（持久化）。右侧是
   **1.6s 位移「中途切换落点探针」**：播放到一半切换档位，补间立即落到终点并写
   `mode-switch` 记录，之后可重播。
2. **分步演示脚本（`#scripts`）**：4 串剧本，支持「执行第 N 步」逐步走、
   「自动连播 / 暂停」、「从头重播」、切换剧本（切换会先把整个实验室恢复初始）。
   每一步都写清了该对照观察什么。
3. **三个对照卡片（`#example-views / #example-expand / #example-toast`）**：
   每张卡顶部同步工具条把同一动作同时派发左右两栏；每栏也有独立鼠标 / 键盘入口、
   实时状态条、以及本栏「普通 / 减少」剖面小开关（可在过渡中途切换，验证即时落点）。
4. **状态记录中心（右侧常驻栏，`#ledger`）**：7 个通道的就绪矩阵
   （`✓ 可操作` / `过渡中 · 仍可点击` + 最近落点）+ 可筛选的毫秒级事件时间线；
   过期完成通知以红色「过期丢弃」行可见，每条落点带 `✓可继续`。

## 需求与实现对照

| 需求 | 实现位置与方式 | 验证 |
| --- | --- | --- |
| 1. 三个有状态例子 × 普通/减少并排、可并排触发比较 | `src/examples/ViewsStage.tsx`、`ExpandStage.tsx`、`ToastStage.tsx`；`src/components/StagePane.tsx`；同步工具条经 `src/lib/bridge.ts` 的 `dispatchPair` 双发 | smoke [1][2]：6 栏、剖面顺序 `full/reduced ×3`、同步后两栏标题一致 |
| 2. 两栏同一结果；提示两边都给够阅读时间；记录可见何时可继续 | 两栏共用 `src/content/content.ts` 同一份数据；阅读时长 `TIMING.*.toastReadMs = 5200` 与剖面无关（`src/lib/timing.ts`、`src/lib/toastController.ts`）；`src/lib/ledger.ts` + `src/lib/matrix.ts` + `src/components/StatusLedger.tsx`，settle 事件带 `ready` | selfcheck [4][5]；smoke [6] 断言两边 `5.2s`、同文案、矩阵 `就绪 7/7` |
| 3. 跟随系统 + 本页覆盖；中途切换有明确落点、之后可操作 | `src/motion/MotionContext.tsx`（matchMedia 实时监听 + localStorage + 首帧内联脚本）；`src/lib/gate.ts` 的 `ValueTween.applyProfile` 与 `GuardedChannel.landCurrent`；探针在 `src/components/MotionSettings.tsx`，栏位剖面开关在各 Stage | smoke [7]（中途切 reduced → 探针 100% 终点 + mode-switch 记录 + 可重播）、[9]（`emulateMedia` 模拟系统 reduce 跟随）；selfcheck [2][8] |
| 4. 连点 / 中途反向按最后操作落状态；过期完成通知不能收掉新展开 | `GuardedChannel` 代际令牌（手风琴按条目分通道）：新操作 `begin()` 作废旧代际，旧定时器**不取消**、到达时只走 `onStale` 记录，绝不写状态；`ExpandStage` 的 `race` 同一拍三连 | selfcheck [1][2][3] 假时钟断言；smoke [4]：三连后最终展开、两栏新增 ≥4 条 stale、关闭后马上再打开 `aria-expanded=true` |
| 5. 鼠标 + 键盘入口；焦点跟随可操作内容；重置清掉未显示提示 | 原生 button；视图 ARIA tabs + 方向键 roving tabindex；手风琴 `aria-expanded/controls`、Enter/Space、Esc、键盘展开后焦点进「收起这条」、收起后焦点回触发钮；Toast 关闭后焦点回发送钮；`ToastController.reset` 清空 active+waiting+全部计时器；`lab.resetAll/resetExample` | smoke [3] 方向键焦点、[5] 手风琴焦点往返、[6] 重置后无残留（含排队）与恢复；selfcheck [6][7] |
| 6. 几串可逐步走的脚本，含中途切换、重播、关闭后马上再打开 | `src/scripts/definitions.ts`（4 串共 24 步：视图重播 5 步 / 展开竞速 7 步 / 设置中途切换 6 步 / 提示阅读与清场 6 步）+ `src/components/ScriptConsole.tsx`（单步/连播/暂停/重播） | smoke [8]：展开脚本自动连播到 `7/7`、7 步全 done、脚本日志 ≥7、重播归 `0/7`、单步到 `1/7` |

## 关键设计：为什么减少动态不会「少一截」

- **剖面只改运动参数**：`full` 为 300/360/1600/240/220ms，`reduced` 全部为 0；
  唯独提示阅读时长两栏都是 5200ms。渲染内容、动作语义、状态落点完全共享。
- **逻辑状态先行，动画只是表现层**：点击瞬间按最后一次输入确定目标状态；
  完成通知携带代际令牌，到达时只认当前代际。结构上杜绝「旧动画回调关掉新内容」。
- **对照栏是固定实验变量**：A 永远默认普通、B 永远默认减少，这样并排比较不会被
  顶部全局开关打乱；全局设置驱动「偏好解析 + 设置探针 + 页面外壳」，而中途切换的
  健壮性由探针、每栏剖面小开关和同一套守卫引擎共同验证。即使操作系统开启了减少动态，
  A 栏仍保留完整动效作为对照控制组——这是有意的实验设计，不是忽略系统设置。
- **重置是全量结算**：取消所有待发定时器、作废旧代际、清空 Toast 的展示与排队，
  旧回调即使残留也会因代际失效而无法推进状态。

## 目录

```
index.html               首帧前解析生效剖面的内联脚本（防闪烁）
src/
  main.tsx               入口；seedMatrix() 后挂载 MotionProvider + App
  App.tsx                页头 / 设置 / 锚点导航 / 三例 + 记录侧栏 / 页脚
  styles.css             全部样式（设计令牌、双栏、动效变量、响应式、焦点）
  lib/
    timing.ts            剖面时序、文案元数据、时钟格式化
    ledger.ts            事件台账外部 store + useLedgerEvents
    matrix.ts            七通道就绪矩阵 store + useMatrixCells
    gate.ts              Scheduler / GuardedChannel 代际守卫 / ValueTween 补间
    toastController.ts   Toast 队列状态机（阅读/退场/排队/重置，可注入时钟）
    actions.ts           三个例子 + 探针的动作协议与 StageHandle
    bridge.ts            LabBridge 注册表、dispatchPair、resetAll、window.__motionLab
    useStageHandle.ts    栏位挂载时注册最新处理函数
  motion/MotionContext.tsx  系统偏好 + 本页覆盖 + 生效剖面
  content/content.ts     两栏共享的视图文档与 FAQ 内容、Toast 预设
  components/            Icons / StagePane / MotionSettings(含探针) / ScriptConsole / StatusLedger
  examples/              ViewsStage / ExpandStage / ToastStage
  scripts/definitions.ts 4 串脚本定义
scripts/
  engine-selfcheck.ts    假时钟确定性自查（npm run selfcheck）
  smoke.mjs              Playwright 端到端冒烟（npm run smoke）
public/favicon.svg
```

## 自动化验证记录

- `npm run typecheck` / `npm run build`：TypeScript strict + `noUnusedLocals` 下零错误，
  生产构建通过。
- `npm run selfcheck`：8 组场景全部通过（三连点 last-wins、过期通知 stale、
  landCurrent 中途落点、invalidate 清场、Toast 5.2s 阅读、FIFO 排队、
  重置清排队并恢复、退场中途切 reduced、ValueTween 中途切换与重播）。
- `npm run smoke`（系统 Chrome，1440×1000）：10 个段约 60 项断言全部通过，
  含零控制台错误；截图见 `/tmp/motion-parity-smoke/`。
