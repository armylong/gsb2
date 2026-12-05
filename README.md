# 拓印工序回报台（Vue 3 + TypeScript）

给拓印课演示用的「虚构工序事件实时回报」页面：几百条带**批次名 / 发生时间 / 到达时间**的工序事件逐批送达；迟到条目按实际发生时刻插回时间线并加盖「补到」标记；支持滚动锚定、走开期间新条依次跳转、原位更正留痕、筛选与回位、键盘操作，以及两套可暂停 / 调速 / 重放的脚本样例（其中样例二会在翻到中段时连续补旧并更正一条已展开的条目）。

## 运行

```bash
npm install
npm run dev        # 开发服务器 http://127.0.0.1:5173
npm run build      # vue-tsc 类型检查 + 生产构建到 dist/
npm run preview    # 预览生产构建（默认 http://127.0.0.1:4173）
```

## 自检

```bash
npm run selftest   # 纯逻辑自检：两套样例规模、排序归位、补到标记、更正前后内容、中段锚点
node scripts/browser-check.mjs   # 需先 npm run dev；用本机 Chrome + puppeteer-core 做端到端验证
```

`browser-check.mjs` 会驱动真实 Chrome 验证：键盘导航、暂停/继续/调速、样例二中段闸门与 21 条补录、
锚点位移（实测 Δ≈0.1px）、N / Shift+N 跳转与已读标记、筛选清除后回位（Δ≈6px）、空状态、
Esc、更正定位、样例切换与重放、快捷键弹窗，并输出截图到 `tmp/shots/`。

> 浏览器自动化依赖 `puppeteer-core`（devDependency）并复用 `/Applications/Google Chrome.app`。
> 仅做页面演示不需要运行它。

## 功能与需求对照

| 需求 | 实现 |
| --- | --- |
| 几百条逐批到来，含批次名、发生/到达时间；迟到条目按发生时刻插回并保留补到标记 | `src/data/generator.ts` 确定性生成样例一 359 条 / 33 节拍、样例二 194 条；`src/store/console.ts` 按 `(occurredAt, arriveSeq)` 有序插入；卡片有「补到」印章、迟报时长与专属色条 |
| 底部开启跟随；翻到旧段后保持位置；上方补插或展开变高时文字稳定 | `src/ui/keeper.ts` 滚动锚定器：DOM 变更前抓锚点相对位置、更新后补偿 `scrollTop`；`EventFeed.vue` 用 `flush:'pre'/'post'` 成对 watcher；展开/收起同样走锚定补偿；跟随态自动钉底 |
| 记下走开期间新条目并依次跳转；旧条目更正原处标注、留变更前后 | `away` 队列（按送达顺序 + 已读标记）；`JumpBar` 与右栏队列、`N/Shift+N` 依次跳转；更正写入 `Revision`，`EventCard` + `RevisionList` 在原卡片展示 before → after、原因与更正到达时间，右栏「更正动态」可直达 |
| 临时按工序 / 异常筛选，解除后回到原阅读位置；无匹配可清楚退回 | `FilterToolbar`（8 工序 chips + 只看异常 + 计数）；进入筛选时保存锚点记忆，清除后双帧布局完成再 `placeAt` 回位；`EmptyState` 提供清除按钮与 Esc 提示；跳转到被筛选隐藏的条目会临时显示全部并提示 |
| 键盘上下移动、跳到新事件；切回跟随后待读标记按真实浏览更新；快流可继续翻 | `controller.ts` 全局快捷键（↑/↓、J/K、N、Shift+N、Enter、F、Esc、?）；`ReadTracker` 用 IntersectionObserver 判定停留浏览，选择/跳转立即标记；切回跟随只改滚动模式不清标记；选择基于稳定 id，快速插入不影响方向键 |
| 两套可暂停重放样例，其二在翻到中段时连续补旧并更正已展开条目 | `src/engine/replay.ts` 虚拟时钟节拍引擎（暂停/继续/1×2×4×/重放）；样例二含 `mid-scroll` 闸门：滚动到中段自动触发（或右栏「模拟翻到中段」按钮），随后 5 组 21 条补旧归位，并优先更正用户当前展开的视口内卡片，否则锚定展开核心条目 `B-CORE-01` 后更正 41% → 46% |

## 目录结构

```
src/
  types.ts              数据模型与脚本节拍类型
  main.ts / App.vue     入口与整体布局
  style.css             宣纸 / 松烟墨 / 朱砂主题与基础样式
  data/
    processes.ts        8 道工序的文案、事实项与配色
    generator.ts       种子随机内容 + 两套回放脚本
  engine/
    replay.ts           节拍回放引擎（暂停/调速/闸门）
    controller.ts       样例装载、传输控制、全局快捷键、中段触发
  store/
    console.ts          响应式数据流：有序入库、更正、重置、Toast
    navigation.ts       筛选派生、选择/跳转/已读、更正目标解析
  ui/
    keeper.ts           滚动锚定与定位（单例）
    read-tracker.ts     IntersectionObserver 真实浏览判定
  components/           TopBar / FilterToolbar / JumpBar / EventFeed /
                        EventCard / RevisionList / FollowFab / EmptyState /
                        RightRail / ShortcutsModal / Toasts
scripts/
  selftest.ts           数据与排序不变量自检（esbuild 打包后 Node 运行）
  browser-check.mjs     Chrome 端到端验证
```

所有事件均为虚构的课堂演示数据（固定种子，重放结果一致），不涉及真实用户信息。
