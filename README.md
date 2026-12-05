# Cascade Lab · CSS 层叠优先级练习台

一个用 **Vue 3 + TypeScript + Vite** 做的课件卡片样式试验台：用几条短规则，现场验证浏览器到底听谁的。
为「改了类名，卡片边线却还是页面上那条」这个真实问题而建。

## 运行

```bash
npm install
npm run dev      # 开发服务器，默认 http://127.0.0.1:5173（端口被占会自动顺延）
npm run build    # vue-tsc 类型检查 + 生产构建到 dist/
npm run preview  # 预览构建产物
```

## 三个工作台

1. **① 练习台**
   - 左侧是三层嵌套卡片（课件页 `.deck-page` → 课件卡片 `.lesson-card` → 内框 `.card-frame`），
     每层都可点击选中；卡片有可真实点开的「激活 `is-active`」「展开 `is-open`」状态，内框支持激活与悬停 `:hover`。
   - 右侧检查器对选中层逐属性（前景 `color`、底色 `background-color`、边线的 `border-color/width/style`）
     给出完整级联阶梯：每条命中声明按「重要性 → 特异性 → 样式表顺序」排队，标出**最终生效**与**命中但输掉**的规则及具体落败原因；
     没有本层声明时沿 DOM 父链追踪**继承来源**。
   - 下方规则组面板可整组开关、单条规则开关、用 ↑↓ 或拖拽移动组顺序；每条规则带特异性徽标、
     以及相对当前选中层的「命中 / 未命中 / 已关闭」状态点。
   - 顶部内置 6 个场景预设：改类名痛点、同特异性拼顺序、`!important` 反转、`:where()` 零权重、属性/状态特异性、继承寻源。
   - 检查器每个属性都显示真实 `getComputedStyle` 实测值与引擎预测的一致性；顶部有全树「引擎 vs 浏览器」自检计数。

2. **② 双栏对照**
   - 可把任意当前配置**锁定为 A 参照快照**（开关与组顺序冻结）；B 栏与练习台共用实时配置，可直接换组顺序、开关规则。
   - 两栏是同一棵结构树，选中节点与激活/展开状态同步，逐行比较前景、底色、边线的浏览器实测值与获胜规则，
     并给出「相同 / 不同」结论；重新锁定即可让 A 追上 B。

3. **③ 样例核验**
   - 第一组「类名很难猜的优先例子」：改类名仍被后代结构选择器命中、`:where(.x)` 特异性恒 0、
     属性选择器与类同权 + `.is-active` 复合反超。
   - 第二组「带标准答案的浏览器核验」：顺序对决、`!important` 反转、颜色继承寻源。
     点「运行浏览器核验」会真实读取 `getComputedStyle` 与生效规则，逐条给出 ✓/✗ 和实际值；
     每个样例都能关规则、换顺序，并用「恢复试验」一键还原。

## 设计要点（为什么分析结果能和画面对上）

- **单一数据源**：`src/data/configs.ts` 里每条规则同时持有原始 CSS 文本（`css`）与结构化声明（`decls`，
  `border` 简写已展开为三个长手）。`buildStyleCss()` 用它生成真实 `<style>` 注入每个预览窗格
  （选择器统一加 `[data-pane-id="..."]` 作用域前缀，A/B/样例互不干扰）——画面完全由浏览器按真实 CSS 级联渲染。
- **独立引擎**：`src/cascade/selector.ts` 实现了本练习所需的选择器解析/匹配与特异性计算
  （类、id、属性、后代/子/相邻/兄弟组合符、`:hover`、`:first/last-child`、`:where/:is/:not`）；
  `engine.ts` 按 CSS 级联规则排序并生成落败原因与继承链。
- **双向互验**：`verify.ts` 在每次配置/状态变化后读取所有节点的 `getComputedStyle`，与引擎预测归一化比对
  （颜色经 `color.ts` 归一为 `rgb()`）。端到端核验脚本见下。

## 自动化验证

```bash
# 引擎纯逻辑断言（45 项）：esbuild 打包后用 node 跑
npx esbuild scripts/engine-smoke.ts --bundle --platform=node --format=esm --outfile=/tmp/engine-smoke.mjs
node /tmp/engine-smoke.mjs

# 真实 Chrome 端到端（需本机有 Google Chrome；脚本零依赖，用 CDP）
npm run dev &            # 先起 dev server
node scripts/cdp-check.mjs http://127.0.0.1:5173/
```

`scripts/cdp-check.mjs` 会驱动无头 Chrome 完成：默认痛点样式实测、激活重算、关组反转、`!important` 反转、
重置恢复、对照锁定/差异/重锁、三个样例的浏览器核验，并检查控制台异常，最后输出 33 项断言与截图到 `/tmp/cascade-shots/`。

## 目录

```
src/
  cascade/        类型、选择器解析匹配、级联引擎、颜色归一、浏览器核验
  data/           共享嵌套树 tree.ts、规则组与预设 configs.ts、核验样例 cases.ts
  state/lab.ts    全局响应式状态（配置、选中、共享交互状态、对照快照）
  components/     PreviewPane / NodeView / RuleGroupBoard / InspectorPanel / PropertyLadder / CompareTable / CaseRunner
  views/          LabView / CompareView / CasesView
  styles/global.css
scripts/          engine-smoke.ts 引擎断言；cdp-check.mjs / cdp-debug.mjs 浏览器核验
```
