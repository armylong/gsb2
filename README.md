# 宽校勘表组件（React + TypeScript）

浏览器里的宽版校勘表：虚构训诂书《方雅校勘记》3000 条词条、9 个出处列分属 3 个版本系统（敦煌/辑佚/注疏），演示**单表 sticky 冻结 + 变高虚拟滚动 + 双层分组表头 + 键盘矩形选择**。

## 运行

```bash
npm install
npm run dev        # 开发, 默认 http://localhost:5173
npm test           # 26 个纯逻辑单测(Vitest)
npm run build      # 类型检查 + 生产构建
node scripts/e2e-check.mjs   # 37 项浏览器端到端复核(需先 npm run dev)
```

页面右侧内置「页面复核清单」，可按步骤在界面上手动复核全部需求点。

## 关键设计决策

### 为什么用单张 `<table>` + sticky，而不是左右两个同步滚动的面板

样例里 65% 的单元格是折行长句，行高参差不齐。双面板方案需要在两个独立表格间同步行高，
任何测量时序差都会导致左右串行。本组件把冻结单元格和滚动单元格放在**同一个 `<tr>`** 里，
对冻结格加 `position: sticky; left: …`，对表头加 `sticky; top: …`。左右两侧的单元格本就是
同一行的子元素，行高由表格布局天然统一——「左右串行」在结构上不可能发生（e2e 第 2 节实测
同一行冻结格与滚动格高度差为 0）。

跨冻结边界的分组表头：上层组单元格按生效冻结边界拆成两段，同色同名，分别带「续→ / ←续」
标记（`buildHeaderSegments`，`src/lib/gridModel.ts`）。

### 变高行虚拟滚动

`src/lib/virtualizer.ts`：已测量行高缓存 + 前缀和数组 + 二分查找把 scrollTop 映射到行索引，
上下各一个 spacer `<tr>` 撑开总高度，实际挂载的 body-row 始终只有一二十个（3000 行实测
DOM 节点 13 个）。行高通过一个共享 `ResizeObserver` 回写，未测量行用估算高度。

### 冻结列装不下时的处理（不挡完滚动区）

`MIN_SCROLL_VIEW = 160px`。窗口变窄时按生效冻结列从右向左临时解冻，保证右侧可滚区至少
160px，顶部出现黄色提示条；拉宽窗口自动恢复。配置里的冻结数不变，只是「生效冻结数」变小。

### 高度/数据变化后的位置保持

- 视口尺寸变化：锚定「表头下第一可见行 + 相对像素」，变化后把它钉回原位，横向位置不动。
- 筛选/排序：按行 ID 找回焦点词条；还在结果中就保持同一条并提示，否则提示焦点落回哪一行。
- 行高测量引起的前缀和重建**不**强制滚动，避免与用户/程序设置的 scrollTop 冲突。

### 键盘与复制

方向键/Tab/PageUp/PageDown/Home/End 移动焦点，Shift+方向键选矩形；从冻结区按右箭头进入
滚动区时自动横向滚动露出目标格（`scrollToColumn`）。复制输出 TSV，因为可见列数组本身
不含隐藏列，隐藏列天然不会进入复制结果。

### 配置持久化与向前兼容（schema v3）

存 localStorage：列次序、宽度、隐藏集合、冻结数，外加滚动位置。`reconcileConfig` 负责：

- 新增列：旧配置照读，新列按默认次序追加；
- 删除列：旧 id/宽度丢弃，不报错；
- 冻结数钳制到 `[1, 可见列数]`；
- 历史 schema v2（`{version, columns:[{id,w,hide}], pin}`）自动迁移，pin+词条列换算冻结数。

工具栏和复核清单里都有「模拟载入 v2 旧配置」按钮可直接验证。

## 目录

```
src/
  lib/
    types.ts          类型定义
    sampleData.ts     确定性伪随机生成 3000 条样例 + 三组双层表头列定义
    config.ts         配置持久化 / v2→v3 迁移 / 前后向兼容
    virtualizer.ts    变高行虚拟滚动(前缀和 + 二分)
    gridModel.ts      可见列/表头分段/筛选排序/矩形选择/TSV/横向露出
    *.test.ts         26 个单测
  hooks/
    useElementSize.ts ResizeObserver 尺寸 hook
  components/
    CollationGrid.tsx 主表格(sticky 冻结、虚拟滚动、键盘、选择、降级)
    Toolbar.tsx       筛选/排序/列配置面板
    Checklist.tsx     页面内置分步复核清单
  App.tsx             装配与状态
scripts/e2e-check.mjs 37 项 Playwright 端到端复核
```
