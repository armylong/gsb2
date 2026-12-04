# 容器查询试用台（Vue 3 + TypeScript + Vite）

## 要讲明白的现象

同一个图文卡片放进窄侧栏，却仍按浏览器窗口的宽度排成宽版——因为卡片用的是
`@media`，它只认**窗口**宽度，窗口宽就永远命中宽版档，跟容器实际多窄无关。

本试用台在**不改变浏览器窗口大小**的前提下，只拖动容器宽度，把
`@media`（认窗口）与 `@container`（认容器）两种写法并排对比。

```bash
npm install
npm run dev      # 本地试用
npm run build    # 类型检查 + 生产构建
npm run preview  # 预览构建产物（含对照组 control.html）
```

## 页面结构与需求对应

| 需求 | 实现位置 |
| --- | --- |
| 两组可独立拖宽的容器、同一种卡片、内外嵌套且各按各的宽度选档 | `ResizablePanel.vue` + `App.vue` 第 3 区；画布带 `container-type: inline-size`，内外层是两个独立查询上下文 |
| 至少三种布局，图/长标题/附注不总在同一边 | `lib/card-css.ts`：compact 竖排图在上；comfy 图在左附注横排；wide 图换到右边、附注变成标题左侧徽章 |
| 试用台可改切换宽度，并标出实际宽度与命中区间 | `BreakpointControls.vue`（数字+滑杆，两档间强制 40px 间隔）+ `TierRuler.vue`（三色区间带 + 三枚实测宽度标记） |
| 跟着窗口变的对照组，窗口与容器可落在不同档 | `control.html` + `src/control/main.ts`，独立 iframe 窗口，同款卡片改用 `@media`，通过 `postMessage` 回传测量结果 |
| 拖拽把手能输入数值或键盘微调 | 把手 `role="slider"`：方向键 ±1、Shift ±10、PageUp/Down ±20、Home/End 到极值；旁边数字输入框可直接键入像素 |
| 大字/长标题/长按钮素材，挤掉了能在检查区找到，切档不丢焦点 | `lib/registry.ts` 的 large 素材；`ScenarioCard.vue` + `lib/dom.ts` 逐元素检测溢出（含按钮省略号截断）；`InspectionPanel.vue` 列出每枚卡片并可定位闪烁；定位只滚动不抢焦点 |
| 可重开的验收场景（边界 + 各容器独立宽度），含边界相等、内外反着档 | `lib/scenarios.ts` 四个内置场景；状态自动存 localStorage，可导出/导入 JSON（`WorkbenchState`） |

### 三个内置验收场景

1. **边界刚好相等**：载入后自动把 b₁ 吸附到外层卡片的**实测内容宽度**（不受面板内边距影响），
   验证 `min-width` 查询按 `≥` 命中；再收窄 1px 立即掉档。
2. **内外容器反着落档**：外层 wide / 内层 compact，对照组窗口落在中间 comfy，三实例三宽度。
3. **窗口很宽 · 侧栏很窄**：事故最小复现——对照组 1080px 横排（@media），外层容器三百多像素竖排（@container）。
4. 另有大字长按钮挤压巡检场景。

## 关键实现说明

- **同一份卡片样式，两种查询模式**：`buildCardCss(bp, mode)` 生成完全相同的三档规则，
  仅外层包装在 `@container cardbox (...)` 或 `@media (...)`，保证对比的是查询对象而非样式差异。
- **容器查询上下文**：`.rp__canvas { container-type: inline-size; container-name: cardbox; }`，
  卡片量到的永远是所在画布的内容宽度，嵌套画布各自独立。
- **实测宽度为准**：卡片档位由 `ResizeObserver` 上报的 `clientWidth` 经 `tierForWidth` 计算，
  与 CSS 命中结果同源；检查区、标尺、面板徽章共用这份数据。
- **焦点保持**：定位卡片用 `scrollIntoView` + class 闪烁，不 focus 卡片本身；
  所有宽度调整控件自身保持焦点，连续切窄切宽不跳动。

## 验证记录

无头 Chrome（puppeteer-core）自动化覆盖，共 48 项断言全部通过：

- 落档正确性、`@container` 与 `@media` 在同宽窗口下的排版分歧（实测 flex-direction）
- 场景①宽度 == b₁ 时升档、-1px 掉档；场景②反着落档预期自动核对
- 指针拖拽（右拖 +80 / 左拖 -50 / 超 max 钳制）、键盘微调（±1、Shift ±10）、数字键入与钳制
- 大字素材三枚卡片均报挤压、检查区定位闪烁且焦点留在按钮上
- localStorage 自动存档与刷新重开、JSON 导出导入往返、损坏文件拒绝
- 全程无控制台错误
