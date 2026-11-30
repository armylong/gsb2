# 键盘操作验收工作台

面向内部网页键盘无障碍验收的前端工具：在自带的练习页上采集键盘操作步骤、自动执行并记录每一步的焦点轨迹，对照预期定位第一处偏离，并支持回放与两次结果对齐，方便把问题交接给页面开发同学。

技术栈：React 18 + TypeScript + Vite，测试用 Vitest + Testing Library（jsdom）。

## 快速开始

```bash
npm install
npm run dev        # 本地开发
npm test           # 运行全部用例（30 个）
npm run build      # 类型检查 + 生产构建
```

## 功能与需求对照

| 需求 | 实现 |
| --- | --- |
| 含分区导航、列表、嵌套对话框的练习页 | `src/core/practiceConfigs.ts`：banner/navigation/main/complementary/contentinfo 五个 landmark 分区 + 任务列表（组内方向键）+ 三层嵌套弹窗（新建→设置→高级设置）与删除确认弹窗 |
| 挑起始/目标控件、选动作、保存为验收步骤 | 「步骤采集」标签页（`StepsPanel.tsx`），起始控件可一键取练习页当前焦点；支持增删、上移/下移，引用控件失效时给出标记 |
| 记录动作前后焦点与可操作区域，区分多种情况 | `PageRuntime` 每次动作产出 `ActionFrame`，结果分 `ok / region-moved（移到另一区）/ hidden-skipped（隐藏后跳过）/ no-effect（动作无作用）/ focus-lost（焦点丢失）`，并记录动作前后快照、被跳过控件 id、当时可操作分区 |
| 对照预期检查第一次偏离并定位界面状态 | `runner.ts` 的 `runAcceptance`：首个不符步骤写入 `firstDeviationIndex` 与偏离说明，后续步骤继续执行留痕；每条记录可一键把练习页重建到该步后的状态 |
| 弹窗关闭、原物件消失时说明规则替代位置 | 按 WAI-ARIA 对话框实践：优先归还触发控件；触发控件已移除时取文档顺序中其后的第一个可聚焦控件，再没有则取前面的最近一个；说明写入 `fallbackNote` 并在界面展示 |
| 增删步骤/换练习页保留记录、两次结果对齐、刷新可复核 | 步骤与运行记录按配置分键存入 localStorage（`storage.ts`）；`alignRuns` 用步骤哈希校验同版本后逐行对齐，高亮第一处分歧；步骤版本不一致时拒绝对齐并提示 |
| 内置通过/焦点丢失两套配置 | `PASSING_CONFIG`（19 步全通过）与同构的 `FLAWED_CONFIG`（弹窗关闭不归还焦点、删除行后焦点落 body），同一份预期步骤在两套页面上跑出不同结果 |
| 导出步骤与问题记录 | 顶栏「导出步骤」导出步骤 JSON；「导出问题交接包」跨配置汇总所有偏离记录（含配置、步骤、问题运行）；历史表内可单条导出 |
| 用例覆盖嵌套弹窗退出与控件动态移除 | `runtime.test.ts` 覆盖三级弹窗 Escape/按钮退出的焦点归还链、隐藏跳过、删除后替代位置；`runner.test.ts` 覆盖整套验收、首次偏离、对齐；`app.test.tsx` 覆盖回放重建、持久化、对齐高亮等 UI 流程 |

## 核心模块

```
src/core/
  types.ts            领域模型（配置/步骤/快照/记录，全部可 JSON 序列化）
  practiceConfigs.ts  两套内置练习页与 19 步示例验收步骤
  PageRuntime.ts      与 DOM 解耦的键盘引擎：Tab 顺序、F6 分区、组内方向键、
                      弹窗栈、控件隐藏/移除、焦点归还规则、结果分类
  runner.ts           整套验收执行、首次偏离定位、步骤哈希、两次运行对齐
  storage.ts          localStorage 持久化与 JSON 导出
src/components/       PracticePage（练习页渲染）/ StepsPanel / RunPanel /
                      ReplayPanel（焦点轨迹回放）/ HistoryPanel（对齐）
src/App.tsx           外壳：配置切换、标签页、键盘事件、回放状态重建
```

### 引擎为什么与 DOM 解耦

`PageRuntime` 用配置驱动的内存模型模拟可聚焦性与 Tab 顺序，不直接操作真实 DOM：

- 同一套引擎同时服务 React 渲染与 Vitest，测试无需浏览器即可覆盖嵌套弹窗等复杂流程；
- 运行记录中的 `before/after` 快照是纯数据，可序列化、可导出、可在刷新后重放重建；
- 真实物理键盘事件在 App 层拦截后同样交给引擎，手工探索与自动执行走同一条代码路径。

## 验收步骤的数据结构

```jsonc
{
  "id": "step-10",
  "title": "关闭新建弹窗，焦点归还顶栏“新建任务”",
  "startControlId": "dlg-new-cancel",   // 起始控件
  "action": "Enter",                     // 键盘动作
  "expectedControlId": "btn-new",        // 预期焦点目标
  "expectedRegionId": "r-header"         // 预期所在分区
}
```

运行记录的每一步包含动作前后 `FocusSnapshot`（焦点控件、分区、可操作区域列表、当前 Tab 序列）、结果分类、被跳过控件与规则说明，可直接作为交接材料。
