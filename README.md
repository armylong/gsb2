# 表单规则对比台（form-rule-diff）

一个给表单维护人员用的前端工具：把**同一组输入**分别带入两版表单定义试填，
快速定位「旧表单能继续、改完规则却走不到下一页」到底是哪条规则、哪个联动条件造成的。

技术栈：React 18 + TypeScript + Vite，状态纯前端持久化（localStorage），
单元测试 Vitest，浏览器测试 Playwright（Chromium）。

## 启动

```bash
npm install
npx playwright install chromium   # 仅首次跑浏览器测试需要
npm run dev                        # http://localhost:5173
```

## 测试与构建

```bash
npm run test:unit    # Vitest：引擎/生命周期/草稿升级，14 个用例
npm run test:e2e     # Playwright：真实浏览器操作，6 个用例
npm test             # 两者依次跑
npm run build        # tsc 严格类型检查 + 生产构建
```

## 五项需求与实现对应

1. **两份内置表单 + 稳定 id 对齐**
   `src/engine/forms.ts` 内置差旅申请单 v1/v2，覆盖数字、日期、复选组、单复选和联动显隐。
   字段以跨版本稳定的 `id` 对齐（`src/engine/diff.ts#alignFields`），
   v2 中 `age`（年龄→申请人年龄）、`amount`（金额→申请金额(元)）改了名称仍对应同一行。
   「两版定义对齐」表直接标出改名、规则变更、显隐条件变更、隐藏策略变更等。

2. **同一组输入分别试填，展示可见字段/默认值/被拦原因，差异可回指条件**
   左侧「共享试填输入」编辑一次，两版各自执行（`runTrialOnBoth`）。
   两个版本面板展示字段可见性、默认值、逐条拦截原因（含规则来源，如 `min = 21`）。
   顶部「两版结果冲突」面板只列出一版通过、另一版被拦的字段，
   每张卡片回指触发冲突的定义差异与具体规则文本（`findConflicts`）。

3. **分段往返 + 隐藏值保留/清空**
   版本面板带分段导航与分段门槛（`sectionGate`）。隐藏后的处置由表单定义决定：
   `hiddenValuePolicy: 'keep' | 'clear'`（`src/engine/lifecycle.ts`）。
   v1 的 `budget` 隐藏后保留旧值，v2 改为隐藏即清空；
   面板底部的「当前隐藏字段及其存储值」和「联动生命周期流水」
   可检查切换前后的值，清空后的字段重新显示也不会被共享草稿重新注入。

4. **多试填方案 + 关页续比 + 失效字段提示**
   顶部方案栏可新建/切换/重命名/删除多个方案，互不串值；
   全部状态自动写入 localStorage（`src/state/scenario.ts`），关页再开恢复活动方案与数据。
   草稿里存在、但当前版本已删除的字段会在对应版本面板顶部提示「已不适用」，
   样例值保留不静默删除（`inapplicableFields`）。

5. **日期边界、互斥复选与浏览器测试**
   日期支持闭区间窗口、跨字段先后（after/onOrAfter 等）和最小间隔天数（v2 新增 3 天）；
   复选组支持最少/最多勾选数与互斥组（如「不出差」与具体方式互斥）。
   `tests/e2e/compare.spec.ts` 在真实浏览器里覆盖：
   两版结果冲突及规则回指、改名对齐、分段往返中的保留/清空、
   多方案切换与刷新续比、日期越界与互斥勾选的拦截定位。

## 目录结构

```
src/
  engine/            纯逻辑引擎（无 React 依赖，可独立测试）
    types.ts         表单 schema 领域模型
    forms.ts         内置 v1/v2 两份表单定义
    visibility.ts    显隐条件迭代求值
    validation.ts    字段校验、分段门槛、条件中文化
    lifecycle.ts     隐藏值 keep/clear 生命周期
    diff.ts          稳定 id 对齐、双版试跑、冲突定位
  state/             方案与 localStorage 持久化
  components/        React 面板
tests/unit           Vitest 单元测试
tests/e2e            Playwright 浏览器测试
```

## 内置两版的关键差异（试填时可直接复现冲突）

| 字段 id | v1 | v2 |
| --- | --- | --- |
| `age` | 18–65，名称「年龄」 | 21–60，改名「申请人年龄」 |
| `amount` | 0–5000 | 100–3000 |
| `endDate` | 晚于出发日即可 | 与出发日至少间隔 3 天，比较改为 onOrAfter |
| `invoiceChannels` | 仅要求至少 1 项 | 新增最多 2 项 |
| `companion` | 选「住宿」时显示 | 改为选「飞机」时显示 |
| `budget` | 隐藏保留 | 隐藏清空 |

一组可复现「v1 全通过、v2 被拦」的输入：age=20、出差方式勾飞机+住宿、
出发 2026-03-01 / 返程 2026-03-02、金额 4000、预算 5000、发票勾 3 项、两个必勾项勾上。
