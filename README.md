# 动效对照实验室 · Reduced Motion Parity Lab

回答一个具体问题：**改页面动效时，开启「减少动态效果」之后，信息会不会少一截？**

这是一个用 **React 18 + TypeScript + Vite** 做的本地演示。把三组典型有状态交互——
**视图切换、展开内容、临时提示**——各做两栏并排：左栏固定「普通动效」（完整过渡），
右栏固定「减少动态」（运动归零、即时落点）。两栏接收同一个操作协议，到达同一结果；
页面还提供系统偏好跟随、本页覆盖开关、实时状态记录、竞态守卫和 4 串可逐步走的演示脚本。

## 运行

```bash
npm install
npm run dev        # 开发服务器 http://127.0.0.1:5173
```

其他命令：

```bash
npm run build      # tsc --noEmit 类型检查 + vite 生产构建（输出 dist/）
npm run preview    # 预览生产构建 http://127.0.0.1:4173
npm run selfcheck  # 竞态引擎 / 队列的确定性自查（tsx + 假时钟，25 条断言）
npm run smoke      # Playwright + 系统 Chrome 端到端冒烟（需先 npm run preview）
```

`npm run smoke` 默认访问 `http://127.0.0.1:4173`，可用 `BASE_URL=...` 覆盖；
冒烟脚本会把截图写到 `/tmp/motion-lab-smoke/`。

## 页面结构

1. **动效设置面板**
   - 实时读取 `(prefers-reduced-motion: reduce)` 并监听系统变化；
   - 三档本页覆盖：`跟随系统 / 完整动效 / 减少动态`（选择持久化到 `localStorage`）；
   - 「中途切换落点探针」：一个 1.4s 位移补间，剖面直接来自生效设置，
     动画中途切换覆盖时引擎立即把进行中的位移落到目标终点并记录 `mode-switch` 结算。
2. **分步演示脚本**：4 串脚本，支持「执行下一步」逐步走、自动连播、从头重播。
3. **三个对照卡片**，每张卡：
   - 顶部同步工具条：一个动作同时派发左右两栏（也可直接操作任意一栏）；
   - A/B 两个独立舞台，各有完整鼠标 + 键盘入口、状态芯片、落点行、本栏剖面小开关、重置按钮；
   - 两栏内容来自同一份数据（`src/examples/content.ts`），不存在内容差异。
4. **状态记录**：七个栏位的就绪矩阵（`可操作 / 过渡中` + 最近落点）+ 可筛选的事件日志，
   每条 `settle` 都标注「✓可操作」，过期完成通知以红色 `stale` 行可见。

## 需求与实现对照

| 需求 | 实现位置 / 方式 |
| --- | --- |
| 1. 三个有状态例子 × 普通/减少并排、可并排触发比较 | `src/examples/{Views,Expand,Toast}Stage.tsx` + `src/components/CompareRig.tsx`；`src/state/registry.ts` 的 `dispatchPair` 同步派发 |
| 2. 两栏同一结果；临时消息两边都给够阅读时间；状态记录可见何时可继续 | 同一份内容数据与动作协议；Toast 阅读时长 `TIMING.*.toastReadMs = 5200` 与剖面无关（`ToastStage`）；`src/state/ledger.ts` + `src/components/StatusLedger.tsx`，settle 事件带 `ready` |
| 3. 跟随系统设置 + 本页覆盖；中途切换有明确落点、之后可操作 | `src/motion/MotionSettings.tsx`（matchMedia 实时监听 + localStorage 覆盖）；`src/engine/gate.ts` 的 `ValueTween.applyProfile`；设置面板探针与脚本 `motion-switch` |
| 4. 快速连点 / 中途反向按最后操作落状态；过时完成通知不能收掉新展开 | `GenerationGate` 代际令牌（手风琴按条目分通道），过期回调只走 `onStale` 记录、绝不写状态；纯逻辑自查见 `scripts/selfcheck.ts`，E2E 见 `scripts/smoke.mjs` |
| 5. 鼠标 + 键盘入口；焦点跟随可操作内容；重置清掉未显示的临时提示 | 原生 button / ARIA tabs（方向键 roving tabindex）/ accordion `aria-expanded`；键盘展开后焦点进入面板、面板内收起后焦点回触发钮；Toast 队列纯模型 `src/engine/toastQueue.ts`，reset 清空 `active + waiting` 并取消全部计时器 |
| 6. 几串可逐步走的脚本，含中途切换、重播、关闭后马上再打开 | `src/scripts/definitions.ts`（4 串：视图重播 / 展开竞速 / 设置中途切换 / 提示队列与重置）+ `src/scripts/ScriptRunner.tsx`（单步 / 连播 / 重播） |

## 关键设计：为什么减少动态不会「少一截」

- 剖面只改变**运动参数**（`TIMING` 中 `full` 有 280/340/1400/220ms，`reduced` 全部为 0），
  不改变渲染内容、动作语义、状态落点和 Toast 阅读时长。
- 逻辑状态在操作瞬间确定，动画/完成通知只是表现层；所有完成通知携带代际令牌，
  到达时只认当前代际，从结构上杜绝「旧动画回调关掉新内容」。
- 对照区两栏是**固定实验变量**（A 永远 full、B 永远 reduced，列头小开关可临时改），
  顶部覆盖开关作用于设置驱动的探针与页面外壳——这样并排比较不会被全局开关打乱，
  而中途切换的健壮性由探针、列剖面开关和同一套引擎共同验证。

## 目录

```
src/
  engine/            与 React 无关的时序常量、令牌门 + 补间、Toast 队列纯模型
  state/             Ledger 存储、舞台注册表、剖面存储、React 桥接 hooks
  motion/            系统偏好 + 覆盖的 Context
  components/        布局外壳、StageFrame、设置面板、探针、状态记录、图标
  examples/          三个例子的舞台组件、动作协议、共享内容
  scripts/           演示脚本定义与运行器
  App.tsx / main.tsx / styles.css
scripts/
  selfcheck.ts       竞态与队列确定性自查（npm run selfcheck）
  smoke.mjs          Playwright 端到端冒烟（npm run smoke）
public/favicon.svg
```

本项目无后端、无外部网络请求；动效覆盖选择仅存于浏览器 localStorage。
