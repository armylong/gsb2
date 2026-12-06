# 教具试用表 · 别名标签输入框（React + TypeScript）

一个「把词变成小标签」的可复用输入组件，用于教具试用表填写别名；演示页在同一页面里摆放了
**宽表单** 和 **窄侧栏** 两种用法。针对中文录入和复杂交互做了完整处理。

## 运行

```bash
npm install
npm run dev        # 开发服务器，默认 http://127.0.0.1:5173 （端口被占会自动顺延）
```

其他脚本：

```bash
npm run build      # 类型检查 + 生产构建（输出 dist/）
npm run preview    # 预览生产构建，默认 http://127.0.0.1:4173
npm test           # 核心归并 / 切分 / 导入明细的单元测试（Vitest）
npm run typecheck  # 只做 TypeScript 检查
```

## 已实现的需求点

1. **常用名 + 自造短名**：可直接输入回车 / 空格成标签，也可从慢回复建议里选。
   内置教具词库带规范名与大量中文同义名（如「尺子/格尺」→ 直尺、「三角板」→ 三角尺、
   「半圆仪」→ 量角器）。去重以规范项 `canonicalId` 为准：同义名命中已存在的项时
   **不新增标签**，而是闪烁 + 滚动 + 聚焦定位到已有标签，并用提示条解释原因。
2. **中文输入法（IME）**：组词期间（`compositionstart/end` + `isComposing`/`keyCode===229`
   双重判断）回车、空格不会提交，输入原文保留；候选收起后再按键才成词。
   输入框为空时 `←` 走到最后一枚标签，标签上 `← →` 按阅读顺序移动、`↑ ↓` 按折行后的
   行列几何位置移动；标签上 `Backspace/Delete` 删除后焦点落到相邻标签，删光则回输入框。
3. **插入 / 编辑 / 锁定 / 粘贴明细**：每枚标签左侧有 `＋`，可把新词插到两枚标签之间
   （带闪烁插入位标记与位置提示）；点标签文字可就地编辑显示名，冲突（空 / 重名 / 同项）
   会拦下并保持编辑态；演示了一枚带锁、不可移除也不可编辑的标签「教具编号 JY-0912」。
   粘贴（`Ctrl/Cmd+V` 真实剪贴板或「粘入示例词」按钮）按换行 / 中英文逗号 / 顿号 /
   分号等切分，只加入能用的词；重名、空项写入**导入明细**，每条可「定位」或「编辑已有标签」，
   连续分隔符产生的空段也会被保留为待处理空项。
4. **两套慢回复建议 + 故障隔离**：主框接 `常用教具词库`（约 0.4–0.95s），侧栏接
   `教研组别名沉淀库`（约 0.65–1.5s），均为本地模拟（`src/lib/mockSuggestions.ts`，
   换成 fetch 即可接真实接口）。请求带序号，过期响应一律丢弃，快速切换输入不会串结果；
   顶部开关可分别让两套建议模拟失败，面板显示错误并可重试，**已有标签和手动录入完全不受影响**。
   两个组件实例各自持有草稿 / 标签 / 建议 / 明细状态，来回切换互不干扰。
5. **同页两种布局 + 重置**：左侧短表单（含教师、学校、教具选择、日期、备注等真实表单控件，
   可提交并预览数据）与右侧 340px 窄侧栏；窄屏下布局单列、标签更早折行，键盘顺序仍按
   DOM 阅读顺序。「清空表单」会把主框的标签、草稿、建议（含在途请求作废）、插入位、
   编辑态和导入明细全部恢复到该框初始状态；侧栏有独立重置，顶部可一键重置两个框。

## 目录结构

```
src/
├── main.tsx                     # 入口
├── App.tsx                      # 演示页：短表单 + 窄侧栏 + 故障开关 + 验收点指南
├── styles.css                   # 全部样式（设计变量、响应式、动画）
├── components/
│   ├── AliasTagInput.tsx        # 核心可复用组件（forwardRef 暴露 reset/focus/getTags）
│   ├── SuggestionPanel.tsx     # 建议下拉：加载骨架 / 错误重试 / 列表 / 空结果
│   ├── ImportReport.tsx         # 粘贴导入明细（重名 / 空项 + 定位 / 编辑动作）
│   └── icons.tsx                # 内联 SVG 图标
├── data/
│   └── teachingAids.ts          # 教具词库（规范名 + 同义名）、第二别名库、演示种子与示例文本
└── lib/
    ├── tagCore.ts               # 纯逻辑：归一化、切分、同义归并去重、批量导入规划
    ├── tagCore.test.ts          # Vitest 单测（11 用例）
    └── mockSuggestions.ts       # 两套慢回复建议源（含可开关的故障模拟）
```

## 组件用法

```tsx
import { AliasTagInput } from './components/AliasTagInput'
import { catalogProvider } from './lib/mockSuggestions'
import { CATALOG_INDEX } from './data/teachingAids'
import type { TagItem } from './lib/tagCore'

const initialTags: TagItem[] = [
  { id: 'seed-1', label: '教具编号 JY-0912', locked: true, origin: 'seed' },
  { id: 'seed-2', label: '三角板', canonicalId: 'cat-triangle', canonicalName: '三角尺', linked: true },
]

<AliasTagInput
  ref={tagRef}                       // tagRef.current.reset() / focus() / getTags()
  fieldId="main-aliases"
  label="教具别名 / 曾用名"
  initialTags={initialTags}
  provider={catalogProvider}         // 任意 SuggestionProvider
  catalogIndex={CATALOG_INDEX}
  pasteSample="直尺，尺子，三角尺、三角板；；半圆仪，，弹簧秤"
  onTagsChange={(tags) => console.log(tags)}
/>
```

## 自查情况

- `npm run build`（`tsc --noEmit` + `vite build`）通过；
- `npm test`：11 个纯逻辑用例全部通过（同义归并、跨文字去重、粘贴切分与批量明细）；
- 已用 Playwright + 本机 Chrome 做过一轮端到端交互走查：重复定位解释、IME 组词屏蔽、
  方向键遍历与删除落点、中间插入、编辑冲突、锁定标签、粘贴明细、两套建议故障隔离与重试、
  草稿状态保留、390px 折行键盘导航、清空/重置均通过，控制台无运行时报错。
