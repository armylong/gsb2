# 读谱顺序核对页（Repeat Score Checker）

乐团排练用的读谱顺序核对工具：把一排小节画成编号小卡片，在上面标注
**简单反复**、**两遍换结尾（第一房 / 第二房）** 以及允许嵌套的
**内层无换结尾反复**，然后把乐谱展开成实际演奏的小节顺序，支持逐步走步、
原谱 ↔ 展开位置互相定位、错误记号定位与「上次有效展开」保留，以及
可打印的 A4 演奏顺序核对单。

技术栈：**Vue 3 + TypeScript + Vite**，核心展开 / 校验逻辑为纯函数并带
Vitest 单测；无后端、无外部服务，所有状态在浏览器本地。

## 运行

```bash
npm install
npm run dev        # 开发服务器 http://127.0.0.1:5173
npm test           # Vitest 单元测试（引擎 / 校验 / store 联动）
npm run typecheck  # vue-tsc 类型检查
npm run build      # 类型检查 + 生产构建到 dist/
npm run preview    # 预览生产构建
```

## 页面结构与需求对应

1. **原谱小节条（Section 1）**：编号小卡片一排，可拖动换位、用 ‹ › 按钮
   移动、双击改编号、删除、末尾添加。卡片用稳定 `id` 与记号互相引用，
   移动 / 重排只改数组顺序，**编号和记号始终跟着原小节**。
   卡片上方的 SVG 彩色括号与跳回弧线按车道绘制，颜色与下方记号行一一对应；
   卡片上的彩色圆点表示它属于哪个记号的哪一段（共同段 / 第一房 / 第二房）。
   「挑简单反复」「挑两遍换结尾」会进入谱面点选向导，按步骤点卡片定端点；
   也可以在记号行的下拉框里直接改端点。
2. **展开顺序条（Section 2）**：同一小节每读一次就生成一张独立位置卡
   （`#pos`），卡上带当时的遍 / 圈上下文；卡间连接符标注顺读、
   `↩ a→b 反复`、`↩ 第一房末跳回`、`⤳ 跳过第一房` 及完整原因（悬停）。
   点位置卡 → 原谱对应卡片滚动、闪烁并选中；选中原谱卡片 → 下方列出它的
   全部出现位置，点位置即可跳到走步器。
3. **逐步核对（Section 3）**：上一节 / 下一节 / 首 / 尾 / 自动走步，
   支持键盘 ← →、Home、End。当前位置展示「第几遍 / 第几圈 / 哪个房」、
   到达本步的原因和下一步原因；从展开条任意位置起步时，使用该次出现
   自带的帧快照继续，结果与全量展开一致。
4. **校验与容错**：目标小节被删（`missing-target`）、首尾交叉
   （`order-cross`）、结尾区间重叠（`ending-overlap`）、记号区间交叉 /
   重复起点（`interval-overlap` / `duplicate-start`）、内层记号跨出外层
   单段（`nesting-conflict`）、两房不紧邻（`ending-gap`）、共同段为空
   （`empty-body`）都会给出**带记号名与端点编号的中文问题**，在顶部
   横幅和记号行内同时列出，可一键「定位记号」。任一 error 存在时不重新
   展开，页面继续显示**上一次有效展开**并打「当前记号有误」标记供比对；
   修正后立即恢复。
5. **内置练习与打印**：
   - 练习一：10 小节两遍换结尾（共同 1–6，第一房 7–8，第二房 9–10），
     展开 16 个位置；
   - 练习二：11 小节外层换结尾（起点 2，第一房 6–7，第二房 8–9），
     共同段 2–5 内含 3–4 的简单反复，展开 19 个位置；
   - 空白画布：8 小节，自行建记号。
   「打印演奏顺序」打开打印预览，打印样式只输出核对单：带跳转箭头的
   顺序条、跳转 / 跳过明细表（从哪小节到哪小节 + 原因）、每小节出现
   次数与位置表、只读一次的小节清单（第一房 / 第二房 / 记号外），
   可直接打印或另存 PDF（A4）。

## 代码组织

```
src/
  core/
    types.ts      # Measure / Mark(Repeat|Volta) / Step / Transition / Issue
    engine.ts     # 纯函数 expandScore：递归扫描 + 反复帧栈 + 跳转边
    validation.ts # validateScore：引用 / 顺序 / 重叠 / 嵌套几何校验 + 配色
    presets.ts    # 两个内置练习与空白画布
    format.ts     # 帧文案、连接符短文案、只读一次原因
    layout.ts     # 谱面条卡片与 SVG 几何常量
    store.ts      # Vue reactive 单例状态与全部动作 / 点选向导
    score.test.ts # Vitest：两个练习的展开序列、跳转、校验、store 联动
  components/
    ScoreStrip.vue      # 原谱卡片条 + 选中出现位置栏
    MarkOverlay.vue     # SVG 括号 / 弧线覆盖层
    MeasureCard.vue     # 编号卡片（拖拽 / 移动 / 改名 / 删除）
    ExpansionStrip.vue  # 展开位置条 + 连接符
    StepperPanel.vue    # 逐步核对面板
    MarksPanel.vue      # 记号列表与端点编辑 / 规则说明
    IssuesBanner.vue    # 校验问题横幅
    PrintSheet.vue      # 打印预览与 A4 核对单（Teleport + 打印 CSS）
  App.vue / main.ts / styles.css
```

## 展开语义约定

- 简单反复 `[start, end]`：整块按当前嵌套上下文渲染两遍，两遍之间插入
  `repeat-jump`（end → start）。
- 换结尾记号：第一遍渲染 `[start, firstStart-1]` 共同段与
  `[firstStart, firstEnd]` 第一房，随后 `volta-jump`（firstEnd → start）；
  第二遍重走共同段，再用 `volta-skip` 从共同段末直接到 `secondStart`，
  渲染第二房 `[secondStart, secondEnd]`。
- 记号区间只能互不相交或严格包含；内层记号必须完整落在外层 volta 的
  共同段 / 第一房 / 第二房之一内。
