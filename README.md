# 平面鞋带穿线练习（辅导课用）

一个纯前端的 React + TypeScript 小工具：把示范图翻成左脚后，清楚展示**哪个孔该从上面穿、哪个孔该从下面穿**。鞋面只画孔位和两根线端（A 端 / B 端），没有多余装饰。

## 本地运行

```bash
npm install
npm run dev        # 打开 http://localhost:5173
```

其他命令：

```bash
npm test           # vitest，模型单测 + 组件冒烟/交互测试（共 21 个）
npm run build      # 类型检查 + 生产构建到 dist/
npm run preview    # 预览生产构建
```

数据全部存在浏览器 `localStorage`，无后端、无网络请求。

## 读图约定

- 孔按 `列 + 排` 命名，如 `B3` = B 列第 3 排；排号从鞋头（第 1 排）往鞋口数。
- **A / B 是抽象列**：右脚视角 A 在左、B 在右；左脚是镜像，屏幕上两列左右对调，但线端叫法、上下压线关系保持不变。
- 孔上的小三角表示该孔线端的进出方向：
  - ▲ 从孔下方向上穿出（线露在鞋面上方）；
  - ▼ 从孔上方向下穿入（线落到鞋舌下，对应虚线走线）。
- 实线 = 鞋面上方走线，虚线 = 贴鞋舌下走线。
- 交叉处圆点可点击，用来调换哪根线端压在上面。

## 需求对应

| # | 需求 | 实现位置 |
|---|------|----------|
| 1 | 左右线端、指定起点、每端穿几排、进出方向可选；平面图与分步说明同一份穿法 | `model/lacing.ts` 的 `Lacing/Pass/Dir`；`ShoePlan.tsx` 与 `StepList.tsx` 都消费同一个 `lacing` |
| 2 | 交叉处调压线；临时提线端时高亮它经过的孔、显示回起点的路线 | `withCrossingOver`/`findCrossings`；`App` 的 `lifted` 状态 + `ShoePlan` 的 `hole-lift-ring` |
| 3 | 从某段插入/移除穿孔，预览后续交叉影响；不能保留的交叉逐个确认，未涉及的继续保留 | `simulateInsert/simulateRemove/simulateFlipDirection` + `EditImpact`；`EditPanel.tsx` 的 removed/added/kept 三块，确认前不改动 |
| 4 | 左右脚并排镜像；孔位方向、线端叫法、上下关系一致；点任一边步骤联动另一只 | `screenCol(col, foot)` 镜像；两个 `ShoePlan` 共享 `selectedStep/cursor/lacing` |
| 5 | 前进/回退检查中间状态；回退暂看保留后续步骤；从中间改先展示影响 | `useLacingApp` 的 `cursor` 与 `passes` 解耦；编辑统一走 `pending` 影响预览，确认后才 `commit` |
| 6 | 直排式、多交叉两个例子 + 一处绕错方向练习；保存后可继续改 | `straightPreset/crissPreset/wrongWayPreset`；`model/storage.ts` 命名存档 + 自动草稿 |

## 内置例子

- **直排式（横杠）**：鞋面上方是水平横杠，换排竖段藏在鞋舌下，交叉为 0。生成器用确定性构造，保证每个孔恰好穿一次、线端上下严格交替。
- **交叉式（X 形）**：每段都在鞋面上方斜跨两列，相邻排形成连续 X，交叉较多。
- **绕错方向练习**：在交叉式中故意翻转一处进出方向，该段掉到鞋舌下形成 X 缺口，图上 `!` 标记和步骤里的提示会指出来。

## 代码结构

```
src/
  model/
    lacing.ts        核心纯函数模型：穿法数据、线段展开、交叉识别、镜像、插入/移除影响、预设
    storage.ts       localStorage 草稿与命名存档
    useLacingApp.ts  useReducer 状态机：游标、选中步骤、提线端、待确认改动
    lacing.test.ts   模型层单测（12）
  components/
    ShoePlan.tsx     单只脚的 SVG 平面图（孔、线、方向箭头、交叉、警告、提线高亮）
    StepList.tsx     分步骤说明 + 每步的翻转/插入/移除操作
    EditPanel.tsx    插入表单与影响分析（丢失/新增/保留交叉、自动修正、错误）
    Toolbar.tsx      预设切换、分步前进回退、保存读取
  App.tsx            总装：左右脚并排、共享状态
  App.*.test.tsx     组件冒烟（4）与高级交互（5）测试
```

核心穿法逻辑都在 `model/lacing.ts`，是不依赖 React 的纯函数，因此可以脱离界面直接单测。
