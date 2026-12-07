# 可复用对话框 · 焦点与滚动管理演示

Vue 3 + TypeScript + Vite，无第三方 UI 库。一套可复用的对话框层，解决「对话框里再开选择器，关闭后光标跑到页面底部」这类焦点与滚动问题。

## 运行

```bash
npm install
npm run dev          # 打开浏览器访问终端里给出的地址
```

其他命令：

```bash
npm run build        # 类型检查 + 生产构建
npm run typecheck    # 仅类型检查
npm run e2e          # 端到端交互断言（需先启动 dev server，可用 DIALOG_DEMO_URL 指定地址）
```

## 目录结构

```
src/
├─ lib/
│  ├─ dialogStack.ts   # 全局层栈 + inert 隔离（只有最上层可交互）
│  ├─ scrollLock.ts    # 页面滚动锁（引用计数，记录并还原阅读位置）
│  └─ focus.ts         # 可聚焦元素查询、焦点圈与关闭后还原
├─ components/
│  ├─ BaseDialog.vue           # 核心：层注册、Esc/Tab 委托、焦点圈、关闭拦截、焦点还原
│  ├─ ConfirmDialog.vue        # 通用确认框（继续编辑 / 放弃）
│  ├─ OrderDialog.vue          # 例子一主框 A：订单表单，内含子框
│  ├─ TemplatePickerDialog.vue # 例子一子框：带搜索的模板选择器，含未保存脏检查
│  ├─ SettingsDialog.vue       # 例子二主框 B：结构不同的长表单
│  └─ StatusPanel.vue          # 不抢焦点的演示提示区
└─ App.vue                     # 长页面 + 两个主框入口 + 提示区
```

## 六条需求如何落地

1. **多入口、多层结构**：页面两个按钮分别打开主框 A（内含子框选择器，子框还能再弹确认框）和结构完全不同的主框 B。
2. **最上层接管键盘、下层隔离、主框文字保留**：全局层栈在每次变化后给非最上层和页面主体打标准 `inert`（同时屏蔽点击、Tab、辅助技术）；Esc/Tab 由 document 捕获阶段委托给栈顶对话框，Tab 在框内循环。表单状态由父组件持有，子框 Teleport 开关不重置已录入文字。
3. **关闭后回到入口，入口消失则回到表单内可操作位置**：`restoreEntry` 优先，入口被 `v-if` 收掉时落到 `restoreFallback`（备注栏）；`OrderDialog` 在应用模板、入口移除的 DOM 更新后显式聚焦备注栏。
4. **未保存拦截、连按 Esc 只处理一次**：子框 `beforeClose` 检测脏状态，弹出「继续编辑 / 放弃改动并关闭」第三层确认框；`closing` 重入锁 + Esc 的 `repeat` 过滤 + 层代次令牌，保证确认期间的连续按键不穿透、不连关多层。
5. **阅读位置保持、框体各自可滚**：滚动锁用引用计数，第一层打开时记录 `scrollY` 并以 `position: fixed` 固定页面，全部关闭后精确还原；面板 `max-height` + flex 列布局，只有 `.dlg-body` 滚动，footer 操作按钮始终可达。
6. **不抢焦点的提示区**：`StatusPanel` 位于 `data-app-root` 之外（不被 inert），只读轮询展示当前层栈、锁定的阅读位置、当前焦点元素，并提供「强制收掉入口」开关复现入口消失场景；它本身从不调用 `focus()`，Tab 也不会进入。

## 端到端验证

`tests/e2e.spec.ts` 用 Playwright 驱动真实 Chromium，覆盖上述全部场景共 29 条断言。注意测试通过 DOM `click()` 打开对话框（`clickWithoutScroll`），避免 Playwright 自动把视口外的打开按钮滚入视图而污染阅读位置——这是测试驱动方式，与产品逻辑无关。
