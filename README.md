# 留白单位练习场（spacing-lab）

用 Vue 3 + TypeScript 做的前端尺寸练习页：把「页面 > 卡片 > 内层内容」三层盒子**真实画出来**，
用来搞清楚同一个数字写成 `px / rem / em / %`（以及一层两项 `calc` 加减式）时，
为什么「两边都写了 2，放进卡片就不一样宽」，以及改哪一层会影响到哪一边。

## 运行

```bash
npm install
npm run dev        # 优先 http://127.0.0.1:5173；端口被占用时 Vite 自动顺延，以终端输出为准
npm run build      # vue-tsc 类型检查 + vite 生产构建
npm run preview    # 预览构建产物（优先 http://127.0.0.1:4173）
npm run expr:selftest   # 表达式解析/求值引擎的 node 断言
npm run verify:browser  # 无头浏览器端到端核对（默认连 5173，可用 BASE_URL=http://127.0.0.1:<端口> 指定）
```

`verify:browser` 使用 `playwright-core` 驱动本机 Google Chrome（或
`~/Library/Caches/ms-playwright` 里的 headless shell），会直接进入两个 srcdoc iframe
用 `getComputedStyle` / `getBoundingClientRect` 量取真实值，并驱动案例载入、非法输入、
撤销、缩放、独立根字号、框选、对齐尺填入等交互；截图输出到 `/tmp/spacing-lab-shots`。

## 页面结构与需求对应

- **两个并排舞台**：`实验台`（可编辑、有撤销/重做）与 `参照框`（独立设定，可一键
  「📌 保留实验台设定」快照）。每个舞台是一个独立的 srcdoc iframe，各自拥有独立的
  `<html>` 根字号，因此两侧的 `rem` 基准互不干扰；显示缩放只是对舞台外层做
  `transform: scale()`，不改任何配置与实测像素。
- **三层结构**：`.page`（父框宽度可调）→ `.card`（卡片字号表达式可调）→ `.inner`
  （内层字号、左右水平留白表达式可调）。点画面中的框或解释面板的层级标签可切换选中层；
  默认选中内层，解释面板逐步给出字号链与每一项「数值 × 基准 = 像素」的推导。
- **写法支持**：`16px`、`2rem`（相对根字号）、`1.5em`（相对字号）、`50%`（百分数），
  以及一层两项加减，如 `2em + 8px`、`calc(1rem - 4px)`。非法写法在输入旁就地报错，
  画面继续保留上一次生效的布局。
- **基准区分（核心）**：
  - `font-size` 上的 `em / %` 相对**父级**字号（内层字号看卡片计算字号；卡片字号看根字号）；
  - `padding` 上的 `em` 相对**设置留白的元素自己**的计算字号（内层留白看内层自身字号，
    即使内层字号本身是 em 套出来的）；
  - `padding` 上的 `%` 相对**包含块宽度**（卡片内容盒宽度 = 父框宽 − 96px 固定边框/内边距）。
- **影响标记**：每次修改前记录派生值基线，浏览器回传新实测后逐项 diff，
  在解释链节点、数值块和控件旁标出「受影响 ±Npx」；解释里的基准胶囊 / 链节点 /
  对齐尺 owner  chip 都可点击，平滑滚动并高亮、聚焦到对应控件。
- **撤销**：滑杆拖拽/数字输入的连续改动合并为一条历史；表达式合法提交、预设载入、
  快照同步、重置都是一条历史。一次载入案例会同时改根字号、宽度、卡片字号、内层字号、
  左右留白多项，撤销一次全部恢复，尺寸标线与解释都从同一份配置 + 实测重新派生。
  快捷键 `Ctrl/⌘+Z` 撤销实验台，`Ctrl/⌘+Shift+Z` / `Ctrl/⌘+Y` 重做（输入框内不抢占原生撤销）。
- **同值对齐尺**：每组以当前实测像素为目标，列出各单位等价写法的像素条
  （同一零基线，末端对齐即等价），可一键把某写法回填到对应输入。
- **两个内置易错案例**（同页案例库 + 面板内快捷按钮）：
  - 案例 A「同名的 2，不同的命」：根 16 / 卡片 24px / 内层 `1em`=24 / 左 `2rem`=32 /
    右 `2em`=48，直观复现「都写 2 却不等宽」。
  - 案例 B「两层 em 套娃」：根 16 → 卡片 `1.25em`=20 → 内层 `1.5em`=30 →
    留白 `2em`=60（容易算反成 40 或 32）。
- **实测核对**：每个舞台的解释面板底部有核对表，对根字号、卡片字号、内层字号、
  左右留白、卡片内容宽逐行对照「本页表达式说明值 / `getComputedStyle` / 几何量」，
  偏差超阈值即标红；面板头部有「说明数 = 实测」状态胶囊。

## 代码地图

```
src/
  types.ts                 配置 / 实测指标 / 影响标记类型
  lib/expr.ts              表达式解析、CSS 编译、按属性语境求值、拆解、等价写法
  lib/layout.ts            iframe 舞台固定边框/内边距常量（与 stage-frame.html 同步）
  lib/presets.ts           默认配置、参照初始配置、案例 A/B、对齐起点
  lib/verify.ts            说明值 vs 浏览器实测对照行
  composables/useStage.ts  舞台状态、批量历史/撤销/重做、模型推导
  iframe/stage-frame.html  独立舞台文档：真实盒模型 + 测量/点击回传脚本
  iframe/stageDoc.ts       注入 stageId 生成 srcdoc
  components/
    StagePanel.vue         单舞台编排（历史、影响 diff、控件定位）
    StageCanvas.vue        iframe 通信、显示缩放、测量消息
    DimensionOverlay.vue   SVG 尺寸标线 + HTML 标签（坐标取自实测矩形）
    ExplainPanel.vue       字号链、逐项推导、影响标记、核对表
    ControlPanel.vue       根字号/父框宽/卡片字号/内层字号/左右留白控件
    ExprInput.vue          表达式输入、就地校验与预览
    AlignRuler.vue         同值写法对齐尺
  App.vue                  页头、双舞台布局、案例库、全局快捷键
  styles.css               设计系统与全部样式
scripts/
  selftest-expr.mjs        表达式引擎断言
  verify-browser.mjs      Playwright 端到端核对
```

## 测量与模型如何保证一致

iframe 内脚本在样式应用后等两帧并经 `ResizeObserver` 触发 `measure()`，回传
`getComputedStyle` 的字号/留白计算值、卡片 `clientWidth − padding` 内容宽、
各层 `getBoundingClientRect`，以及用文本框与内边框几何算出的留白。
父页面的解释值用同一个解析器、以这批实测基准求值；尺寸标线直接使用回传矩形坐标，
因此标线长度、解释数字与浏览器实际布局同源。`scripts/verify-browser.mjs`
会在无头浏览器里独立再量一遍并断言所有关键数字。
