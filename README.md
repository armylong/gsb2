# 课程图例与开关 · 高对比验收台

为课程页的**图例**和**二态开关**做的高对比验收页。起因：之前只在卡片上加了一圈淡边，
切换系统样式（高对比 / 强制颜色）后很难分辨开关到底开没开。本项目用 Vue 3 + TypeScript + Vite
从零搭建，把状态识别做成**颜色 / 图形轮廓 / 短文字 / ARIA 语义**多通道，并提供可复现的验收剧本与实测指标。

## 运行

```bash
npm install
npm run dev        # http://127.0.0.1:5173
npm run build      # vue-tsc 类型检查 + 生产构建（输出 dist/）
npm run preview    # 预览构建产物 http://127.0.0.1:4173
npm run typecheck  # 只跑类型检查
```

## 页面结构（三个视图，顶部导航切换）

1. **对照验收台**
   - 左右两栏：`普通视觉栏`（课程页默认浅色令牌）与 `高对比对照栏`（用 `Canvas / CanvasText /
     Highlight / HighlightText / ButtonFace / GrayText` 系统色关键字做的等价模拟）。
   - 两栏渲染同一组组件、共享同一个 reactive store：任一栏操作，另一栏得到相同结果。
   - 桌面宽屏两栏各自独立滚动、焦点互不干扰；`≤1079px` 窄屏出现「普通视觉 / 高对比对照」
     切换器，两栏常驻 DOM，切换时恢复各自的 `scrollTop` 与最近聚焦的 `data-focus-key` 元素。
   - 每栏包含五类示例：
     - `01 二态开关`：可操作主开关 + 「禁用且开启 / 禁用且关闭」两个探针行；
     - `02 标记组`：原生 checkbox 芯片多选，含「禁用且选中」的核心必修项；
     - `03 带警告的字段`：课程时长输入，越界（>120 / <15 / 非数字）出现带图标与文字的警告；
     - `04 当前项短清单`：6 节章节列表，当前项有竖条 + 底色 + “当前”标签 + 播放图形 + `aria-current`，含锁定项；
     - `05 图例核对矩阵`：12 个图例（6 图形 + 6 短文字）× 4 档字号（12/14/18/24px）× 白/深两块底板，附本机核对清单。
   - 每栏底部 `本栏实测指标`：对带 `data-probe` 的真实元素读取 `getComputedStyle`，计算 WCAG
     对比度与等级；开启同色演练时自动做“五采样同色核验”；Tab 聚焦 / 鼠标悬停会追加活动元素行。
2. **验收剧本**：6 张剧本卡，每张给出精确起点组合（store 值 + 三个演练开关）、编号步骤（含键位）、
   通过判据与指标来源；「应用起点并前往验收台」一键复位到该组合。
3. **指标与来源**：浏览器三种对照开启方式（页内对照栏 / DevTools 强制 `forced-colors` / 操作系统
   高对比）、实时媒体查询状态、“实测样式 vs 演练注入”来源说明、状态判据总表、持久化总验收清单。

## 页头演练开关（故障注入，不属于课程页真实样式）

| 开关 | 注入效果 | 用来验证 |
| --- | --- | --- |
| 状态同色预设 | 把选中/开启/焦点/悬停等状态色统一压成 `CanvasText`/`Canvas`（明暗底板各用一组同色墨/纸色） | 颜色失效后能否靠旋钮位置、对勾、横杠、焦点外环、文字判读 |
| 关闭图标填充 | 强制 SVG 实心形状 `fill:none + stroke:currentColor` | 图标填充丢失后轮廓 + 说明是否仍可识别 |
| 边框套用系统色 | 所有边框令牌改为 `CanvasText`（图例框改 `--lm-border`） | 边框被系统颜色接管后边界是否连续清楚 |

页面同时原生响应真实媒体查询：`@media (forced-colors: active)` 下整页（含普通栏与页头）切换到
系统色令牌；`@media (prefers-contrast: more/high)` 下加粗边框与焦点环；并尊重
`prefers-reduced-motion`。

## 关键代码地图

```
src/
  state/acceptance.ts        # 唯一共享状态、演练标志、剧本起点 applyRecipe / resetAll
  data/course.ts             # 标记、章节、图例矩阵数据
  data/recipes.ts           # 6 份可复现验收剧本
  lib/contrast.ts            # 颜色解析 + WCAG 对比度/等级
  composables/               # useMediaQuery（媒体查询）、useInteraction（焦点/悬停读数）
  components/
    AppHeader.vue            # 导航 + 实时环境徽章 + 演练开关条 + 全部复位
    StageColumn.vue          # 视觉栏：独立滚动容器 + 窄屏滚动/焦点恢复
    SwitchButton.vue         # role="switch" 纯展示开关
    Glyph.vue                # SVG 图形集（实心形状带 .g-fill-shape 降级钩子）
    StateReadout.vue         # 值/可用性/焦点/悬停 四维文字读数
    LegendMatrix.vue / LegendMark.vue
    MetricsPanel.vue         # 实测样式表 + 对比度 + 同色核验
    AcceptanceChecklist.vue
    examples/                # ToggleExample/ToggleRow、MarkerGroup/MarkerChip、
                             # WarningFieldExample、CurrentListExample
  views/                     # WorkbenchView / RecipesView / SourceView
  styles/app.css             # 全部令牌与样式（含演练覆盖与 forced-colors 媒体块）
```

## 验收建议路径

1. `npm run dev` 打开页面，先在默认状态下操作四类示例，确认两栏同步。
2. 打开「验收剧本」，从「主开关：关 → 开 → 键盘往返」开始逐张执行，每张卡可一键应用起点。
3. 回到验收台打开三个演练开关逐一核对；在「指标与来源」按方式 B 用 DevTools 强制
   `forced-colors: active`，确认页头徽章翻转、整页令牌切换。
4. 窄屏（或 DevTools 设备工具栏 ≤1079px）测试两栏切换的滚动与焦点保留。
5. 在每栏「本栏实测指标」中核对对比度数值；同色预设下查看同色核验结果。
