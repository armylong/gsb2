# 底部弹层键盘实验室（Vue 3 + TypeScript）

给一组小屏表单重做的底部弹层组件与两张可跑示例页。核心要回答的问题只有一个：

> **手机软键盘弹起、甚至突然占用下半屏并转屏之后，底部那颗「继续 / 提交」键还能不能点到，焦点所在行还露不露得出来？**

项目自带一个桌面浏览器里的「设备实验台」：模拟窄屏档位、软键盘高度（含聚焦输入自动弹起）、转屏、保存失败 / 迟到回执脚本，以及一个每 140ms 实测按钮几何与命中的**键位探针**。右侧控制台会直接显示「继续键可点到 / 被遮挡 / 命中的是哪一层」。

- 技术栈：Vue 3.5（`<script setup>` + TypeScript 严格模式）、Vue Router 4（hash 路由）、Vite 6、vue-tsc
- 无 UI 组件库、无状态库；样式为手写 CSS 变量 + Flex 布局
- 附带 Playwright（playwright-core，复用系统 Chrome）端到端自查脚本，**56 项断言全部通过、浏览器控制台 0 错误**

---

## 快速开始

```bash
npm install

# 开发（默认 http://127.0.0.1:5173，端口被占用会自动顺延，以终端打印地址为准）
npm run dev

# 类型检查 + 生产构建
npm run build

# 本地预览构建产物
npm run preview

# 端到端自查（先另开一个终端跑 npm run dev；默认打 5173）
npm run verify
# 若 dev 端口不是 5173：
BASE_URL=http://127.0.0.1:5180 npm run verify
```

`npm run verify` 使用 `playwright-core` 启动**系统安装的 Google Chrome**（`channel: 'chrome'`，失败时回退到本机 Playwright 缓存的 Chromium），不需要额外下载浏览器。截图与结果写到 `scripts/.shots/`（已 gitignore）。

> 本机 5173 可能被其他进程占用：`npm run dev` 会自动改用 5174 等端口，以终端打印的 Local 地址为准。

---

## 两张示例页

| 路由 | 页面 | 内容 | 打开后焦点 |
| --- | --- | --- | --- |
| `#/` | 实验说明首页 | 两张示例入口 + 六项验收复现路线 + 真机说明 | — |
| `#/short` | 示例一 · 活动快速登记（短表单） | 姓名、手机号、城市、邀请码、备注（4 行短输入 + 选填） | `#sf-name` |
| `#/long` | 示例二 · 项目需求登记（长表单） | 9 个字段：项目名 / 联系人 / 手机 / 邮箱 / 类型 / 预算单选 / 日期 / 多行描述 / 协议勾选，含多行说明与 9 个必填 | `#lf-project` |

两个页面的表单数据都由页面自己的 `useForm` 模型持有，**弹层开关只切换 `open`，从不销毁或清空数据**；只有顶部「重新开始」或页内「重新开始本示例」会显式复位。

---

## 实验台（页面外的模拟器控制台）

顶部工具条 + 右侧控制台构成测试装置，模拟的是「设备屏幕」而不是浏览器窗口：

- **视口档位**：桌面（1080×760 浏览器框）/ 手机 390 / 360 / 320；舞台尺寸按工作区实测可用空间钳制，不会把布局测量成反馈环。
- **转屏**：手机档位下交换宽高（如 390×844 → 844×390），舞台、弹层、键盘全部重排。
- **软键盘**：收起 / 260 / 360 / 半屏 460 四档；另有「聚焦联动」开关——在弹层内聚焦输入框时自动弹起 320px 键盘，还原真机「点输入框 → 键盘升起」。
- **键位实时探针**：测量 `[data-sheet-continue]` 相对模拟键盘顶边的间距，并用 `document.elementFromPoint` 验证按钮中心点真正命中按钮（确认层打开时会如实报告命中 `confirm-backdrop`）；同时显示舞台尺寸、键盘占位、背景滚动锁定状态。
- **保存场景脚本**：
  - 「下一次保存失败」：下一次提交在 850ms 后收到模拟 HTTP 500，开关一次性自动复位，表单内容保留，可点横幅「重试」。
  - 「下一次迟到回执（6.5s）」：提交后请求挂 6.5 秒；按复现路线关闭弹层 → 重开 → 修改字段，回执到达时比对表单修订号，判定为过期快照，只写日志 + 提示「已忽略」，**绝不回填或清空**。
- **回执记录**：每条请求的 `进行中 / 成功 / 失败 / 已忽略` 事件流（含回执号、场景、时间、说明）。
- **重新开始**：`requestReset()` 自增 `resetTick`，当前示例页 watch 后重置表单 / 视图 / 滚动位置；同时清空场景开关与回执日志、收起键盘。视口与转屏档位保留，方便反复复现同一环境。

在普通浏览器里也可以直接把窗口拖窄或用 DevTools 设备工具栏——应用本身是响应式的；核心组件在真机上默认通过 `visualViewport` 感知键盘（见下）。

---

## 核心组件：`src/components/BottomSheet.vue`

可复用的底部弹层，不依赖实验台。

### Props

| 属性 | 类型 | 默认 | 说明 |
| --- | --- | --- | --- |
| `open` | `boolean` | — | 受控开关（配合 `@update:open`，父级可拦截关闭做脏检查） |
| `title` | `string` | — | 弹层标题（关联 `aria-labelledby`） |
| `subtitle` | `string` | `''` | 标题下说明 |
| `maxWidth` | `number` | `560` | 面板最大宽度 px，桌面端居中收窄 |
| `teleportTo` | `HTMLElement \| string \| null` | `null`（`document.body`） | Teleport 目标；实验台传入舞台屏幕元素，使弹层与模拟键盘共享坐标系 |
| `keyboardInset` | `number \| 'auto'` | `'auto'` | 键盘占位 px；`auto` 时用 `visualViewport` 实时测量（`innerHeight - offsetTop - height`） |
| `initialFocus` | `string \| HTMLElement \| null` | `null` | 打开后优先聚焦的元素；否则依次找 `[autofocus]` / 第一个输入控件 / 面板 |
| `closeOnOverlay` | `boolean` | `true` | 点遮罩是否关闭 |
| `closeOnEscape` | `boolean` | `true` | 是否注册 Esc 层级（经全局栈派发） |
| `showClose` | `boolean` | `true` | 右上角关闭按钮 |
| `lockTarget` | `HTMLElement \| string \| null` | `null` | 要锁定滚动的背景容器；不传则用 `body position:fixed` 方案并还原 `scrollY` |
| `ariaLabel` | `string` | — | 对话框 aria-label |

### Events / Slots / Expose

- 事件：`update:open`、`close`（请求关闭时）、`opened`、`closed`（离场动画结束）。
- 插槽：默认（**滚动内容区** `.sheet-body`）、`footer`（**常驻操作区**）、`layers`（弹层内绝对定位的最上层，如 `ConfirmDialog`）。
- 暴露方法：`revealTarget(target: string | HTMLElement)`——聚焦并把指定字段滚动露出，供错误摘要跳转使用。

### 布局与键盘策略

面板是 flex 列：`header`（不滚动）→ `body`（唯一滚动容器，`flex:1; min-height:0; overscroll-behavior:contain`）→ `footer`（常驻）→ `layers`。

- 键盘高度通过 CSS 变量 `--kb-inset` 驱动面板 `bottom` 与 `max-height`，带 220ms 过渡；JS 实测图层高度写入 `--sheet-avail`，给错误摘要设置**确定性的 px 上限**，9 条错误时列表内部滚动、「定位第一处错误」按钮永远可见。
- 焦点落入表单控件、键盘 inset 变化、body / 图层 ResizeObserver、窗口 resize 时，用手工几何计算（`src/utils/reveal.ts` 的 `revealElementWithin`，不用 `scrollIntoView`，避免连带滚动祖先）把焦点行滚进可视区并留 18px 边距；过渡后 120/280/420ms 补三次。
- 矮舞台 / 横屏 + 键盘时面板加 `.sheet-panel--compact`：隐藏把手与副标题、压缩头部 / 底部 / 按钮高度，把空间让给字段行。
- 进出场为遮罩淡入 + 面板上滑，尊重 `prefers-reduced-motion`。

### 滚动锁定与位置还原

打开时记录背景滚动容器的 `overflow` 与 `scrollTop`，设 `overflow:hidden`；关闭（或组件卸载）时还原。实验台里背景页是舞台内独立的 `.stage-scroll`，弹层 Teleport 到与之同级的 `.stage-screen`，所以弹层自己滚动绝不会带动背景；关闭后背景精确回到打开前的滚动位置（E2E 断言 `520 → 520`）。

### 焦点与退出键层级

- 打开时记录 `document.activeElement`（即打开弹层的按钮），关闭后 `focus({ preventScroll: true })` 还原；焦点不会留在被移除的内容里。
- `src/composables/overlayStack.ts` 是全局 Esc 层级栈（document capture 单监听）：每个覆盖物打开时注册 `onEscape`，Esc 只调用栈顶。`BottomSheet` 先注册，`ConfirmDialog` 后注册，因此**确认层打开时 Esc 只关确认层并把焦点还给打开它的 ✕；再按一次才走弹层的关闭流程**。
- `ConfirmDialog` 自带 Tab 焦点圈禁，打开默认聚焦安全的「继续填写」；Esc / 遮罩 / 取消按钮关闭后还原触发控件焦点；「确认」路径不还原（父级会连带关弹层，由 BottomSheet 把焦点还给页面打开按钮）。
- 示例页对「脏表单点 ✕ / 取消 / Esc」统一走 `requestCloseSheet()`：有未提交修改时先弹确认层，确认文案为「保留草稿并关闭」（不清数据）；空白表单直接关闭。

---

## 错误摘要 ↔ 底部操作区切换

`src/components/ErrorSummary.vue` 是 footer 的两种视图之一：

- 提交校验失败 → `footerMode='errors'`，底部操作区切换为错误摘要：按字段顺序列出全部错误（序号 + 字段名 + 文案），每条是跳转按钮，底部固定「定位第一处错误」，右上「返回操作」可切回。
- 点任意错误条 / 第一处按钮 → 切回操作区 → `nextTick + rAF` 后调用 `sheetRef.revealTarget('#lf-<key>')`，聚焦并露出该字段，用户直接接着改。
- 输入时单字段即时重校；当错误数归零，watch 自动把 footer 切回操作区，「继续 / 提交」键恢复。

校验模型在 `src/forms/useForm.ts` + `src/forms/validators.ts`（必填、最小长度、手机号、邮箱、正则等），字段顺序数组同时决定摘要顺序与「第一处错误」。

---

## 保存模拟与迟到回执防护（`src/composables/useSaveFlow.ts`）

- 每次保存获得单调递增 `generation` 令牌；`reset()` 调用 `invalidate()` 使在途回执作废，回调返回 `stale`，页面不更新任何 UI。
- 失败开关由实验台注入并一次性消费。
- 迟到场景额外传入 `checkSnapshotStale()`：页面记录提交时的 `form.revision`（每次输入自增），6.5s 后回执到达时若修订号已变（关弹层、重开、继续编辑），回执标记 `stale` 并弹提示。
- **保存层永远不持有 / 清空表单**；成功路径也不 reset 表单，只有显式「重新开始」重置。

---

## 目录结构

```
src/
├── main.ts / App.vue            # 入口与应用骨架（工具条 + 舞台 + 控制台）
├── router/index.ts             # hash 路由：/、/short、/long
├── styles/main.css             # 设计令牌、按钮、表单控件、示例页、弹层内业务样式
├── lab/
│   ├── labStore.ts             # 实验台响应式状态、键盘钳制、回执日志、toast、reset
│   └── stageContext.ts         # 舞台屏幕 / 背景滚动容器的 DOM 引用
├── components/
│   ├── BottomSheet.vue         # ★ 可复用底部弹层
│   ├── ConfirmDialog.vue       # 弹层内确认层（Esc 栈顶 + 焦点圈禁/归还）
│   ├── ErrorSummary.vue        # 底部错误摘要
│   ├── FieldItem.vue           # 字段包装（label/说明/错误/aria）
│   ├── LabStage.vue            # 设备舞台（尺寸测量、焦点联动键盘）
│   ├── LabToolbar.vue         # 视口/转屏/键盘/联动/重新开始工具条
│   ├── LabConsole.vue          # 探针 + 场景开关 + 回执日志 + 复现路线
│   ├── FakeKeyboard.vue        # 模拟软键盘
│   └── StageToast.vue          # 舞台内提示
├── pages/
│   ├── HomePage.vue            # 说明首页
│   ├── ShortFormPage.vue       # 示例一：短表单
│   └── LongFormPage.vue       # 示例二：长表单
├── forms/
│   ├── useForm.ts              # 响应式表单模型 / 校验 / 修订号 / 重置
│   └── validators.ts           # 校验器
├── composables/
│   ├── overlayStack.ts        # Esc 层级栈
│   └── useSaveFlow.ts          # 模拟保存 + 代次/快照过期防护
└── utils/reveal.ts             # 滚动露出 + 焦点选择器 + Tab 圈禁
scripts/verify.mjs              # Playwright 56 项端到端自查
```

---

## 需求对照与自查结果

`scripts/verify.mjs` 用真实 Chrome 走了一遍完整链路（最新结果：**56/56 PASS，0 console error**，截图在 `scripts/.shots/`）：

1. **两个示例 + 焦点 + 背景锁定**：长表单打开焦点为 `#lf-project`、短表单为 `#sf-name`；`.stage-scroll` 计算样式 `overflow-y: hidden`，打开前后 `scrollTop` 均为 520。
2. **窄屏 / 键盘 / 转屏**：390 档位下聚焦自动弹 320px 键盘；460 半屏、横屏 844×390（键盘自适应钳到 164px）、真实 390px 浏览器窗口下，探针均测得继续键 `gap ≥ 10px`、`elementFromPoint` 命中 `BUTTON`、无遮挡；转屏后首字段与 body 可视区交集 ≥ 80%。
3. **错误摘要跳转 + 位置还原**：空提交列出 9 条错误；「定位第一处错误」聚焦 `#lf-project` 且整行露出；点手机号条目聚焦 `#lf-phone`；关闭弹层后背景滚动从 520 还原到 520，焦点回到 `#open-long-mid`。
4. **确认层 / Esc 层级 / 焦点**：确认层出现 → Esc 后确认层移除且 `activeElement` 带 `data-sheet-close`；再 Esc 重新拉起确认；「继续填写」同样归还 ✕；「保留草稿并关闭」后焦点回到页面打开按钮 `#open-short` / `#open-long-mid`。
5. **失败 + 迟到回执**：武装失败后提交出现失败横幅、日志有 `failed`、内容保留、开关自动复位；武装迟到后提交 → 关闭 → 重开（草稿完整）→ 修改项目名 → 6.5s 内出现 `stale` 回执与「已忽略」提示，输入值仍是修改后的内容。
6. **窄屏与桌面走通 + 重新开始**：桌面档位（面板宽度实测 540 居中）两个示例分别走完成功视图；390 真实窗口无横向溢出；顶部「重新开始」关闭弹层、清空日志、表单回空；短表单在手机档位完成确认层往返与成功提交。

人工复现按右侧控制台「逐项复现路线」或首页六项清单操作即可；每一步都有探针状态与回执日志作为即时反馈。
