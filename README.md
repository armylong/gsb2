# 展板介绍表单 · 错误摘要与定位方案（Vue 3 + TypeScript）

针对学院「多页展板介绍表」的痛点——**错误藏在已收起的折叠区 / 另一个步骤里，顶部只提示「有问题」却找不到**——从零实现的一套可复用方案：

- 提交后在表单顶部集中列出全部待处理项，明确写出位置（第几步、哪个折叠区、**第几条图注**）；
- 点摘要条目（或键盘 Tab + 回车）自动**切回对应步骤、展开折叠区、把焦点放到具体字段**并高亮滚动；
- 动态列表（图注）用**稳定 uid** 做锚点身份，交换顺序 / 删除后摘要依然定位到眼下的字段；
- 条件必填（选了「长条通栏」才出现的通栏标语）、跨两项数值的联合校验（图片像素宽 ÷ 展板宽度 → DPI，且随版面门槛变化）随上一步编辑实时更新；
- 延迟的本地模拟检查用「会话 + 车道代次」守卫，**提交后立刻改字段，迟到的旧错误不会盖回来**，同轮其他仍适用的错误保留；
- 字段旁「修好了，去下一项」串联修复；打字不抢焦点；重新提交焦点回到摘要；两张表单均可**纯键盘完成**「发现错误 → 改完 → 提交成功」。

仓库里有两个示例表单（一个单页短表单、一个两步展板表）和一套与业务无关的 `src/error-nav/` 内核，可直接套到别的表单。

## 快速开始

```bash
npm install        # 已配置跳过 Playwright 浏览器下载；E2E 默认用系统 Google Chrome
npm run dev        # 开发服务器 http://127.0.0.1:5173
npm run build      # vue-tsc 类型检查 + 生产构建
npm test           # Vitest：21 个单元/组件测试
npm run e2e        # 构建后跑 Playwright 键盘演练（自动起 preview，26 项断言）
```

E2E 说明：`scripts/e2e-drill.mjs` 优先用本机 Google Chrome（`channel: 'chrome'`），失败则回退 Playwright 自带 Chromium（如缺浏览器可 `npx playwright install chromium`）。也可先 `npm run preview`，再 `E2E_BASE=http://127.0.0.1:4173 npm run e2e:only` 连已有服务；`E2E_ONLY=short|wizard|caption|stale|conditional` 可只跑单个场景。

## 五分钟键盘演练（人工）

1. 打开页面，默认是 **表单 A · 短表单**（已预填一份有问题的草稿）。
2. 用 Tab 把焦点移到「提交演练」按 Enter（或鼠标点击）。焦点会落到顶部摘要标题；摘要列出 5 项，其中预约码查重是约 0.9s 的延迟检查，稍后会多出「ZB-2026 已被占用」。
3. Tab 到第一条摘要按 Enter → 焦点跳到「展板标题」。用键盘改对（示例值见下）。
4. 输入框下方会出现「修好了，去下一项 →」按钮（它在错误消失后仍在原位），Tab 一次到它、Enter → 下一字段获得焦点。重复直到最后一项。
5. 再按「提交演练」→ 全部通过，出现成功卡且焦点在成功标题。
6. 切到 **表单 B · 两步展板表**：先在第 1 步 Tab 到「下一步」回车进入第 2 步，再提交。摘要共 6 项（标题、展板编号查重、通栏标语、DPI、图注 2 为空、图注 3 含占位词），其中两项在默认收起的「图片素材与图注」「版面附加设置」折叠区里。点任一条都会自动归位。

建议修复值：标题 `智能学院十年成果展`；编号 `ZB-1024`；通栏标语 `明德笃学 智创未来`；主图宽 `8000`；图注 2 `校门广场晨景`；图注 3 `图书馆自习区全景`。短表单对应：标题 `智能学院成果展`、单位 `计算机学院团委`、电话 `13800138000`、邮箱 `li@college.edu.cn`、预约码 `ZB-1024`。

## 需求与实现对照

| # | 要求 | 实现位置 | 自动化验证 |
|---|------|----------|-----------|
| 1 | 短表单 + 两步表单；后者有折叠区、可增减图注栏；摘要集中列出并指明哪条图注 | `src/forms/ShortForm.vue`、`src/forms/BoardWizardForm.vue`、`src/forms/wizardForm.ts`（`location` 含「图注 N」）、`src/error-nav/ErrorSummary.vue` | E2E `short` / `wizard` 场景；`forms.test.ts` |
| 2 | 点摘要展开隐藏部分、回步骤、聚焦；交换/删除图注后仍找到眼下字段 | 锚点 key 用 `caption.<uid>.text`；`ErrorHub.locate` 执行 `stepNavigator → anchor.reveal → nextTick/raf → focus/scroll/flash`；图注操作只动数组顺序/长度 | `ErrorHub.test.ts`（重排/删除/游标）、`BoardWizardForm.test.ts`、E2E `caption` 场景 |
| 3 | 选版面后才出现的必填项；同时看两项数值的问题；上一步改变后其他步骤待修正信息更新 | `layout === 'banner'` 才渲染 `#wz-slogan` 且 `validateWizard` 条件判必填；DPI = `imageWidthPx ÷ (boardWidthCm/2.54)`，门槛随 `LAYOUT_OPTIONS[].minDpi` 变化；每次输入都全量重算 | `forms.test.ts`（条件/DPI/重排派生）、E2E `conditional` 场景（13→6 DPI 读数随板宽变化） |
| 4 | 延迟本地模拟检查；提交后马上改字段，旧错误不盖回；同轮其他错误保留 | `src/mock/localChecks.ts`（900/800ms 延迟）；`FormErrorController` 的 **session + AsyncGate 车道 token + 编辑即撤旧结果并防抖重跑**；异步结果与展示文案分离（`toIssue(state)` 每次按最新状态派生） | `FormErrorController.test.ts`（3 个竞态用例）、E2E `stale` 场景 |
| 5 | 修完方便去下一项；打字保持焦点；重新提交回摘要；两张表单纯键盘可完成 | `NextIssueButton.vue`（绑定 `activeFieldKey` + `canAdvanceActiveField`，错误消失后按钮仍在）；导航只由显式触发；提交后 `hub.focusSummary()`；原生控件 + 完整 Tab 序 + `aria-*` | E2E `short`/`wizard` 键盘演练断言修复顺序与摘要顺序完全一致、重提交流程与成功焦点 |

## 架构：error-nav 内核（套用到别的表单）

```
src/error-nav/
├── types.ts                  # Issue / FieldAnchor / 稳定 fieldKey 约定
├── AsyncGate.ts              # 车道代次守卫 + delay()
├── ErrorHub.ts               # 问题列表、锚点注册表、locate/上一项/下一项、焦点与高亮
├── FormErrorController.ts     # 编排：同步 validate + 异步任务、会话/代次、实时联动、重置
├── ErrorSummary.vue          # 顶部摘要（按钮列表 + 上/下一项工具栏 + 检查中状态）
├── FieldError.vue            # 字段错误文案（role=alert，aria-describedby 关联）
└── NextIssueButton.vue       # 字段旁「修好了，去下一项」（不抢打字焦点）
src/components/
├── CollapsePanel.vue         # 可访问折叠区（aria-expanded、键盘可用、grid 高度动画）
└── ReuseGuide.vue            # 页面内的复用说明
src/forms/
├── shortForm.ts / ShortForm.vue          # 示例 A：单页短表单
├── wizardForm.ts / BoardWizardForm.vue   # 示例 B：两步 + 折叠 + 动态图注
src/mock/localChecks.ts       # 本地延迟模拟（编号查重、图注校对）
```

接入新表单的 5 步：

1. `const hub = createErrorHub()`，表单根元素 `onMounted` 时 `hub.attachRoot(el)`；模板里放 `<ErrorSummary :hub="hub" />`。
2. 每个控件写稳定的 `data-field-key`（动态列表用业务 id，**不要用下标**）；需要切步骤/展开折叠时 `hub.setStepNavigator()` 与 `hub.registerAnchor({ key, step, reveal })`。
3. 写纯函数 `validateX(state): Issue[]`（Issue 带稳定 `id`、`fieldKey`、`message`、`location`、`order`）和 `buildXAsyncTasks(state)`（每条异步任务给 `issueId/deps/run/toIssue`）。
4. `new FormErrorController({ hub, getState: () => form, validate, buildAsyncTasks })`；控件用 `:value` + `@input` 先写模型再调 `controller.notifyChange(fieldKey)`；列表增删排序调 `controller.notifyStructureChange()`；提交按钮调 `controller.submit()`。
5. 每个字段下挂 `<FieldError :hub :field-key>` 与 `<NextIssueButton :hub :field-key>`，控件绑定 `aria-invalid` / `aria-describedby`（用 `fieldDomId(key)`）。

关键不变量：**导航身份永远是稳定 key**；焦点只在用户显式导航时移动；异步结果必须过代次守卫；摘要文案可随当前数据重新派生。

## 测试

- `npm test`：Vitest + jsdom + `@vue/test-utils`。
  - `ErrorHub.test.ts`：锚点查找、步骤/reveal 顺序、冒号 key、图注重排/删除不失锚、游标与「下一项」边界。
  - `FormErrorController.test.ts`：旧结果丢弃、其他车道保留、防抖重跑、重新提交轮次失效、结构删除剪枝。
  - `forms.test.ts`：两张表单的规则、条件必填、DPI 联算、图注序号派生与 uid 稳定。
  - `BoardWizardForm.test.ts`：挂载真实组件，提交 → 点摘要 → 切步/展开/聚焦 → 重排后仍定位同一 uid；条件字段显隐。
- `npm run e2e`：Playwright + 系统 Chrome，5 个场景 26 项断言，全部通过（退出码 0）。

## 说明

- 所有「服务端检查」都是 `src/mock/localChecks.ts` 里的本地延迟模拟；替换为真实接口时保持 `run()` 的输入/输出形状即可，竞态守卫无需改动。
- 样式为自包含设计令牌（`src/styles.css`），含焦点环、定位高亮动画、`prefers-reduced-motion` 与移动端响应式。
- 本仓库未提交 `node_modules/`、`dist/`、`e2e-results/`（见 `.gitignore`）。
