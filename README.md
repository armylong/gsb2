# 采集方式 · 分段控件（SegmentedControl）

把帮助页表单里的“采集方式”选项做成一块可复用的分段控件，给两个站点共用。
基于 **React 19 + TypeScript + Vite**，提交、必填校验、重置全部走浏览器原生表单能力。

## 运行

```bash
npm install
npm run dev        # 本地开发
npm run build      # 类型检查 + 生产构建
npm run preview    # 预览生产构建（默认 http://localhost:4173）
npm run e2e        # 用本机 Chrome 跑端到端验证（需先 preview）
```

`npm run e2e` 通过 puppeteer-core 驱动本机已安装的 Google Chrome，不额外下载浏览器。
截图脚本：`node --experimental-strip-types scripts/screenshot.ts`（输出到 `scripts/shots/`，已 gitignore）。

## 目录

```
src/
  components/SegmentedControl.tsx   可复用控件本体
  components/SegmentedControl.css   三态分离的样式（悬停 / 选中 / 键盘焦点）
  App.tsx                           两个站点表单的演示页
scripts/e2e.ts                      34 项端到端断言
scripts/screenshot.ts               视觉状态截图
```

## 设计要点

### 1. 真实表单控件，而非自绘按钮
每一段都是原生 `<input type="radio">`，`name` 即字段名，因此：

- 提交值直接进 `FormData`；
- `required`、`:invalid`、校验气泡、自动定位都是浏览器原生行为；
- `form.reset()` 由浏览器按 `defaultChecked` 复位，组件再监听 `reset` 事件同步派生视觉；
- Tab 在整组只停留一次，方向键在段间移动并自动跳过禁用段，回车/空格选择，另补 Home/End。

### 2. 必填校验代理（一个隐藏 checkbox）
浏览器有两条硬规则会让“普通 required radio 组”在已选项被禁用时失效：

1. **被禁用的控件不参与约束校验**（`willValidate === false`）；
2. radio 组只要同组还存在 `checked`，`required` 的 `valueMissing` 就为 false。

因此 required 时额外渲染一个视觉隐藏、同名的 `<input type="checkbox" required>`：

| 状态 | 代理 checkbox | 结果 |
| --- | --- | --- |
| 存在有效可见选择 | 勾选 + `disabled` | 满足 required；disabled 使其不进 FormData，不污染业务字段 |
| 无有效可见选择 | 未勾选 + 启用 | 命中 `valueMissing`，浏览器弹原生提示并定位 |

它 `tabIndex=-1`、不属于 `radiogroup`，屏幕阅读器在非必填时根本不会被渲染；
`setCustomValidity` 把通用的“请选中此框”换成“请选择「采集方式」”。

### 3. fieldset 整区禁用
Chrome 中设置 `fieldset.disabled` **只会**让内部控件不可交互、不参与提交，
**不会**把子控件的 `.disabled` 属性动态置真。组件用 `MutationObserver` 监听最近的
`fieldset` 的 `disabled` 变化，再由 React 真正把组内 radio 与清除按钮置为 disabled，
并同步 `aria-disabled`。`disabled` prop 与外层 fieldset 两种方式可叠加。

### 4. 已选项变不可用
之前选中的段被禁用后，保留“被选中过”的置灰轮廓并加“已失效”徽标与说明文字；
该字段不进 FormData，required 场景下由代理拦下提交。

### 5. 外部标签与辅助说明
控件内部不内置可见文案，通过 `aria-labelledby` / `aria-describedby` 关联外部元素；
每个 radio 又各自包在 `<label>` 里，拥有独立可朗读名称。

## 演示页两个表单

- **站点 A（必选，4 段）**：起始值 `api`；可禁用单段、可把整个控件移出/移回表单验证重新绑定。
- **站点 B（可选 + 可清空，3 段）**：起始值 `upload`；放在可整体禁用的 fieldset 内，
  外部标签 + 辅助说明，提供“清除选择”。

两个表单字段名同为 `collectionMethod`，各自的提交/重置只作用于所属表单，互不串扰。
