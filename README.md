# 练习稿 · 选区工具条（Vue 3 + TypeScript）

在一份“练习稿”上实现的文字选区浮动工具条组件与完整演示页。选中真实文字后，工具条贴在选区旁；支持跨行/跨段锚点、按当前栏与滚动裁剪链定位、靠边翻转、空间不足停靠退路、键盘全流程、标注列表回跳高亮，以及两个压力样例（很窄的两层滚动、靠底部跨行文字）。

## 运行

```bash
npm install
npm run dev      # http://127.0.0.1:5173
npm run build    # vue-tsc 类型检查 + vite 构建
npm run preview  # 预览构建产物
```

## 交互对照（对应需求）

| 需求 | 实现位置 / 操作 |
| --- | --- |
| 真实选区打开工具条，跨行贴附，标注后找回原文 | `src/lib/selection.ts`（Range→块偏移锚点、行矩形并集）、`src/components/SelectionToolbar.vue`、`src/actions/session.ts` |
| 页面滚动 / 框内滚动，边界按当前栏计算，靠边换向，空间挤光有退路 | `getBoundaryRect`（裁剪祖先 ∩ `[data-boundary]` 栏 ∩ 视口）+ `computePlacement`（above/below/dock）；`document` 捕获阶段 scroll 与 ResizeObserver 实时重定位 |
| 键盘选字 / 唤起 / 标注 / 焦点自然切换，连续选区以最新为准 | `src/composables/useSelectionCapture.ts`：Shift+方向键后提交、`Alt/Option+T` 唤起并聚焦、`Alt/Option+A` 直接标注、`Esc` 归还焦点；`openToolbar` 整体替换会话锚点 |
| 长按 / 拖手柄等选定再显示；点别处、折叠、关面板收起 | 指针手势 `pointerup` 后才提交；全局 `pointerdown` 点外部即 `hideToolbar`；`CollapseNote` 切换时收起；`App.vue` 监听 `ui.panelOpen` 关闭即收起 |
| 列表回原文高亮；折叠段落先展开；位置按展开版面决定 | `AnnotationPanel.vue` + `locateAnnotation`（展开→等过渡→滚动→重建 Range→打开 annotation 工具条，RO/scroll 持续重算） |
| 很窄两层滚动 + 靠底部跨行 + 调宽可操作 | `src/components/samples/NestedScrollSample.vue`、`BottomCrossLineSample.vue`；控制条宽度滑块 320–1180px 与预设 |

## 键盘快捷键

- `Shift + ↑/↓/←/→`：键盘选字（先点一下正文让稿根获得焦点）
- `Alt/Option + T`：用当前选区唤起工具条并把焦点送到「标注」按钮
- `Alt/Option + A`：用默认颜色直接标注当前选区
- `Tab / Enter`：进入工具条并执行按钮动作
- `Esc`：关闭工具条并把焦点还给正文

## 目录结构

```
src/
  types.ts                    # 领域类型（Annotation / SelectionAnchor / ...）
  data/draft.ts               # 练习稿文案与两个样例的块数据（锚点偏移的唯一真值）
  lib/selection.ts            # 选区<->偏移锚点、矩形并集、裁剪边界、定位算法
  stores/ui.ts                # 面板 / 宽度 / 折叠集合 / 高亮脉冲 / toast
  stores/annotations.ts       # 标注列表与预置两条（含一条在折叠段内）
  stores/toolbar.ts           # 工具条会话状态（Range 与焦点元素存模块变量）
  actions/session.ts          # 标注 / 复制 / 删除 / 列表跳转定位
  composables/useSelectionCapture.ts  # 指针、键盘、快捷键、外部点击
  components/
    SelectionToolbar.vue      # 浮动工具条（定位、箭头翻转、dock 说明）
    HighlightedText.vue       # 按标注偏移切分渲染 <mark>
    TextBlock.vue             # 可登记到锚点注册表的文本块
    CollapseNote.vue          # 折叠说明（grid-rows 动画，内容常驻 DOM）
    ControlBar.vue            # 宽度滑块 / 预设 / 样例跳转 / 边界描边
    AnnotationPanel.vue       # 右侧标注列表 + 快捷键与覆盖说明
    PracticeDraft.vue         # 练习稿版面组装
    samples/                  # 样例 A 两层滚动 / 样例 B 底部跨行
  App.vue / main.ts / styles/global.css
```

## 锚点模型说明

每条标注保存 `segments: { blockId, start, end }[]`，偏移基于 `data/draft.ts` 中的纯文本；渲染高亮只是把同一字符串切成原子片段，不修改数据模型。因此折叠展开（内容始终在 DOM 中，仅网格高度动画）、宽度变化、高亮重绘都不会使锚点失效；跨段选区由多个 segment 表达，跳转时用 TreeWalker 重建 Range。
