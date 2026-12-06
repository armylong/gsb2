# 双手势印章练习场（Vue 3 + TypeScript）

一颗按钮承载两个手势的教学练习：**单击盖当前章名的样章，按住（可配置时长）才打开几种章名选择**。
专门解决手机上「长按打开了选择、松手后补发的 click 又盖了一次章」——也就是**一次操作两件事都做了**的问题。

- 技术栈：Vue 3（`<script setup>` + TS）、Vite、TypeScript 严格模式、Vitest、puppeteer-core（系统 Chrome 做 E2E）
- 输入：Pointer Events 统一**触屏 / 鼠标 / 触控笔**
- 两张练习页：`纵向滚动页`（深教学 + 双工位 + 滚动测试区）、`密集按钮页`（24 颗同款组件密网格）
- 每页可**独立设置长按时长**（150–1000ms，localStorage 记忆）
- 内置**手势复现台**：向真实 DOM 派发与浏览器同构的事件序列，自动判定短按/长按互斥、压力连续操作、指针取消、失焦
- 纸上每枚印章与操作记录通过 `gestureId` / `stampId` 对账，页面顶部有实时对账条

## 快速开始

```bash
npm install
npm run dev        # 开发服务器（默认 5173，端口被占用时 Vite 自动顺延）
npm run build      # vue-tsc 类型检查 + 生产构建到 dist/
npm test           # 状态机单元测试（17 个用例）
npm run preview    # 预览构建产物（4173）
npm run e2e        # E2E 自检：脚本会自己在 127.0.0.1:4319 起 preview，并用系统 Chrome 跑 32 项断言
```

> E2E 需要本机装有 Google Chrome（脚本默认路径
> `/Applications/Google Chrome.app/Contents/MacOS/Google Chrome`，
> 可用 `E2E_CHROME` 之类的方式改 `scripts/e2e-check.mjs` 顶部常量）。
> `npm run e2e` 会自行启动/关闭预览服务器，不需要先开 `npm run preview`。

手机真机测试：`npm run dev -- --host` 后用手机访问终端打印的 Network 地址（与电脑同一局域网）。

## 两张练习页

### 01 纵向滚动页 `#/scroll`
- 教学说明 + 三条规则卡片（短按 / 长按 / 滚动中止）
- **一号台 `scroll-main`**：完整形态的主练习按钮
- **二号台 `scroll-2`**：旁边另一套同类组件，独立章名、独立面板、独立焦点，验证互不影响
- 普通操作工具栏：撤销上一章、清空练习纸（都写记录，对账可追踪）
- 长按时长设置（本页独立，默认 420ms）
- 手势复现台（目标一号台，压力序列用到二号台）
- 练习纸 + 操作记录 + 对账条
- 底部「纵向滚动测试区」与 6 条真机自测清单

### 02 密集按钮页 `#/dense`
- 24 颗 `StampButton`（A1–D6，compact 形态，每颗带编号与迷你 ▾ 入口）
- 独立的长按时长设置（默认 300ms），与滚动页分别试边界
- 复现台目标 `dense-0`，压力序列另一工位 `dense-1`；真机触屏拖选验证用 `dense-5`
- 方格印纸 + 密集页自己的操作记录与对账条

## 交互规则（与需求逐条对应）

1. **真能留下印章的普通操作 + 按住才出现的选择**
   - 主按钮单击/轻点/键盘 Enter/Space → 在当前页练习纸上盖一枚带旋转、随机缩放的印章（SVG/CSS 印面）。
   - 长按达到阈值 → 弹出 6 种章名（样章 / 已阅 / 通过 / 定稿 / 复核 / 作废）。
   - 每次最终触发都写入操作记录：`单击盖章`、`手势内选章`、`松手后点选`、`键盘选章`、`取消选择`、
     `手势中止`、`多余 click 已吞掉`、`撤销`、`清空` 等，带时间戳、工位、`gestureId`、`stampId`。
   - 选定的章名保存在该工位的 desk 状态里，之后单击就盖新章（E2E 已验证鼠标/键盘选章后回车即用新章）。

2. **三种输入同一规则；滚动/滑出不误盖**
   - 全部走 Pointer Events（`pointerdown/move/up/cancel`），按 `pointerId` 过滤会话，只响应主键。
   - 阈值前移动超过 12px slop → 判定滚动/漂移，清除长按定时器并中止；**不调用 `preventDefault`、
     不设 `touch-action: none`**（按钮用 `touch-action: manipulation`），原生滚动照常。
   - 浏览器接管滚动态会发 `pointercancel`，同样收口；真实触屏 E2E 验证了
     「按住上滑 → 页面 scrollY 增加 → 印章数不变 → 记录新增 abort-gesture」。
   - 长按后面板打开时，手指拖到选项上靠 `getBoundingClientRect` 命中检测高亮；
     拖出「按钮+面板保持区域」松手 → 取消。
   - 长按阈值触发后，组件在主按钮上以非 passive 监听 `touchmove` 并 `preventDefault`，
     让「长按后拖到章名上松手」在手机上不被滚动接管；阈值之前完全不拦截滚动。

3. **键盘与焦点**
   - 主按钮是原生 `<button>`：Enter/Space 走原生 click 盖章（与指针短按同一条 click 路径）。
   - 容易找到的打开方式：主按钮旁边的 **▾ 按钮**（`aria-haspopup="menu"`、`aria-expanded`），
     以及主按钮上的标准快捷键 **Alt + ↓**；按钮 `aria-label` 和 title 里都写明。
   - 面板内 `role="menu"` / `menuitemradio`，支持 ↑↓ / Home / End 移动、Enter 选定、Esc 取消、
     点外部取消、取消按钮。
   - 无论选完还是取消，焦点都 `focus({ preventScroll: true })` 回到**本组件的主按钮**；
     同页同时只允许一个面板（`stamp:menu-open` 总线 + 外部 pointerdown 关闭），不影响旁边另一套组件。

4. **手势内换章 / 松手后再点 / 异常收口**
   - 长按达到阈值即进入 `menu` 阶段：移动高亮跟随，在选项上松手 = `pick-drag`；
     在保持区域松手 = 面板保留（`menu-stay`），之后点选项 = `pick-tap`；键盘 = `pick-keyboard`。
   - 短时间连续操作：每个会话有递增 `gestureId`，机器只跟踪当前会话指针，
     第二根手指的按下被忽略；复现台④连点 14 次 + 两次长按中 `pointercancel` + 一次窗口 `blur`，
     最终印章增量恰好 14，对账 0 问题。
   - `pointercancel`、`window blur`、`document visibilitychange(hidden)` 都会结束会话并写记录。
   - **双触发的根因处理**：长按 `up` 时武装 `ClickGuard`（700ms 窗、携带 gestureId），
     组件在 `document` 捕获阶段监听 click，命中抑制窗就 `stopPropagation + preventDefault`
     并写一条「多余 click 已吞掉」记录。抑制只在「长按松手」这条确定有尾随 click 的路径武装，
     取消/失焦/滚动中止不武装，避免吞掉之后的新手势点击（这一点由压力复现和单测覆盖）。

5. **两张练习页 + 边界复现**
   - 页 1 可纵向滚动（含 150px 滚动测试条与自测清单）；页 2 是 6×4 密网格。
   - 两页的 `longPressMs` 存在各自的 `DeskState`，滑块/预设分别修改并持久化。
   - 复现台四个脚本 + 一键全部：① 短按（可选触屏/鼠标/触控笔）② 长按拖动选章
     ③ 长按松手后再点 ④ 压力/取消/失焦；每份报告逐步给出 ✓/✗、实际计数与总结论。
     E2E 中这 8 份报告（两页各 4 份）全部通过。

## 架构与目录

```
src/
  main.ts                 入口
  App.vue                 页头 + Hash 切换两个练习页（#/scroll、#/dense）
  styles.css              全局纸张/印泥主题
  seals.ts                6 种章名定义（id/名称/印面文字/颜色/形状）
  gesture/
    StampGestureMachine.ts  框架无关的手势仲裁状态机 + ClickGuard（纯逻辑，可单测）
    StampGestureMachine.test.ts  17 个 vitest 用例
  stores/
    useDesk.ts            每页一个 reactive DeskState：印章、日志、当前章名、时长、对账
  components/
    StampButton.vue       核心双手势组件（按钮 + ▾ 入口 + fixed 定位选择面板 + 全部接线）
    SealMark.vue          印面视觉（圆/方、单字/双字、颜色、旋转）
    StampPaper.vue        练习纸（注册自身 rect、渲染印章、空态）
    OperationLog.vue      记录列表 + 过滤 + 实时对账条
    DurationSetting.vue   长按时长滑块与预设
    GestureRepro.vue      真实事件序列复现台
  pages/
    PageScroll.vue        练习页 1
    PageDense.vue         练习页 2（24 颗）
scripts/
  e2e-check.mjs           puppeteer-core + 系统 Chrome 的 32 项端到端自检
```

### 状态机概览

```
idle ──pointerdown(主键)──▶ holding ──< longPressMs 到点 >──▶ menu
                              │                              │
                    位移 > slop                     选项上松手 → pick(drag)
                              ▼                              保持区松手 → menu-stay（面板留）
                          abort-move                      区域外松手 → cancel-outside
                    pointercancel/blur                pointercancel/blur（menu 阶段）→ cancel
holding ──阈值内 pointerup──▶ idle（等原生 click → 盖章）
任意阶段 pointercancel / blur → 收口并写对应中止/取消日志
```

对账规则（`auditDesk`）：每枚在场印章恰好有一条 `tap-stamp` 且 `stampId` 对应；
每条盖章记录指向的章必须在场，或有 `undo`/`clear-paper` 记录解释其消失。

## 已执行的验证

- `npm test`：17/17 通过（短按/长按边界、slop 中止、取消/失焦、指针过滤、右键/多指、ClickGuard TTL）。
- `npm run build`：`vue-tsc --noEmit` 严格类型检查 + Vite 构建通过。
- `npm run e2e`：32/32 通过，覆盖两页 8 份复现报告、对账条、键盘 Enter 盖章、
  Alt+↓/▾ 选章与 Esc/选定后的焦点归还、键盘选章后用新章盖章、真实鼠标长按拖选、
  鼠标拖选后回车用新章、24 格渲染、真实触屏轻点、触屏按住滑动滚动中止、
  密集格真实触屏长按拖选「复核」、无页面 JS 错误。

## 给练习者的建议路径

1. 先在桌面用鼠标把「一键全部复现」跑一遍，读每份报告的步骤和右侧操作记录。
2. 打开浏览器设备模拟（或手机真机），分别用触屏做：快按、按住不动、按住后滑动、按住拖到选项。
3. 把长按时长调到 150ms / 1000ms 各试一次，观察阈值边界与日志时间。
4. 用键盘完整走一遍：Tab 到主按钮 Enter 盖章；Tab 到 ▾ 或 Alt+↓ 打开选择，方向键 + Enter，
   再试 Esc；确认焦点始终回到原按钮，再切到旁边二号台重复一次。
5. 跑复现④后看对账条；也可以手动快速连点、切后台再回来，核对纸上印章数与记录数。
