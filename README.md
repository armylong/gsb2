# 来源标记行 · 响应式收纳示例（Vue 3 + TypeScript + Vite）

搜索结果标题旁的多来源标记，在面板变窄时按**固定优先级**收纳进一个“+N”入口，
标题始终保留最小可用空间。本项目提供一个可复用组件和两种宽度变化方式的本地示例。

## 运行

```bash
npm install
npm run dev      # 本地开发
npm run build    # 类型检查 + 生产构建
npm run preview  # 预览构建产物
```

## 目录结构

```
src/
├── components/
│   ├── SourceMarkerRow.vue   # 可复用的来源标记行组件（核心）
│   └── ResultCard.vue        # 结果卡片：标题与标记行的 flex 预算布局
├── composables/
│   └── useResponsiveMarkers.ts # 测量 + 优先级收纳 + 迟滞算法
├── data.ts                   # 来源字典、两排示例数据、搜索结果
├── types.ts                  # SourceMarker / SearchResult 类型
├── App.vue                   # 演示页：两排数据、可拖侧栏、筛选区、边界控制
└── main.ts / style.css
```

## 六项需求与实现落点

### 1. 固定优先级 + 保留阅读顺序，标题始终有空间

- `SourceMarker.priority` 与数组顺序解耦：优先级只决定“谁留下”，
  渲染前再按原数组下标还原相对顺序（`useResponsiveMarkers.ts` 中 ranked → 还原排序）。
- 贪心算法从最高优先级逐个放入，直到真实测量宽度超预算。
- 标题保宽是宿主布局职责：`ResultCard.vue` 里标题 `flex: 0 1 12em; min-width: 12em`，
  标记容器 `flex: 1 1 0; min-width: 0` 吃掉剩余空间。标记行的预算锚点
  （`data-marker-budget`）就是这个容器，组件读到的 `clientWidth` 与 flex 实际分配完全一致，
  不存在“内容把容器撑宽”的反馈环。

### 2. “+N”入口与动态重算

- 离屏测量层（`.marker-row__measure`，`visibility:hidden`）渲染全量标记和
  `+1 … +N` 共 N 个入口样本，每个数量的入口宽度都是实测值——
  剩余数量变成两位数、文案变长都会自动纳入计算，不写死宽度。
- 两个 `ResizeObserver`：观察预算容器（面板宽度）和测量层（字号、文案、选中态样式变化），
  任一变化都触发重算。

### 3. 展开中拖窄面板：焦点跟踪与键盘连续性

- 组件记录最近聚焦的标记 id（`focusedId`）。重排后 `watch(visibleMarkers, hiddenMarkers)`
  在 DOM 更新完成时把焦点送回同一标记：
  - 标记仍在可见行 → 焦点回到行内；
  - 标记被收进菜单 → **自动展开菜单**并聚焦该项（roving tabindex 同步）；
  - 数据中已不存在 → 焦点移到入口按钮。
- 每次迁移通过 `aria-live="polite"` 播报“来源 X 已收入入口/放回标记行，焦点仍在该来源上”。
- 菜单键盘模型：方向键循环、Home/End、Enter/Space 切换选择（`menuitemcheckbox` 会抑制
  原生 button 的 Enter/Space，故在 `onMenuKeydown` 显式处理）、Escape 关菜单并还焦入口。

### 4. 两排数据、两种宽度来源、状态互不影响

- 第一排随浏览器窗口宽度（页面无 max-width 限制）；第二排由可拖分隔条控制
  （Pointer Events 拖动 + 方向键/Home/End 键盘操作，`role="separator"` 带 aria 值）。
- 每排各自持有 `markers / selected / open` 状态，组件实例完全独立；
  “更新本排内容”只替换自己的数组。菜单**不监听组件外点击关闭**，
  因此操作另一排不会打断本排的展开状态。

### 5. 筛选效果与隐藏来源的可取消

- 点选标记即加入筛选（两排选择取交集），结果区实时收窄并显示 `命中数/总数`。
- 顶部筛选条列出全部已选来源——包括藏在“+N”入口里的，每项可单独取消，也可一键清空。
- “+N”按钮上的蓝点和 title 提示入口内有几个已选项。

### 6. 长标题 / 空标记 / 大字号 + 临界防抖动

- 控制区提供：超长标题开关、第一排空标记开关、默认/+20%/+40% 三档字号。
- **迟滞算法**防临界抖动：收缩方向用 0.5px 亚像素容差（放不下立即收，保护标题）；
  生长方向要求额外 12px（`GROW_SLACK`）真实余量才把标记放回来。
  逐像素扫宽验证可见数量单调不减，临界点附近小幅回弹不会在两种结果间跳。

## 可复用方式

```vue
<SourceMarkerRow
  :markers="markers"
  v-model="selectedIds"
  row-name="第一排"
  debug
/>
```

宿主只需保证组件外层是一个宽度确定、`min-width: 0` 的 flex 剩余空间容器并标注
`data-marker-budget`；标题保宽由宿主 CSS 决定，组件不耦合具体标题结构。
