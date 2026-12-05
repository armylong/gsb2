# 双手柄范围滑块 RangeSlider

React + TypeScript 从零实现的双手柄范围输入组件，可直接放进任意表单作为受控控件。
内部把所有运算收敛到**整数刻度索引**上，因此即使步长是 `0.1` 这类无法被二进制浮点
精确表示的小数，反复拖动也不会产生 `0.30000000000000004` 式的累积误差。

## 快速开始

```bash
npm install
npm run dev        # 本地演示（含负数刻度、小数步长、RTL 镜像两组示例）
npm test           # 45 个单元/组件测试
npm run build      # 类型检查 + 生产构建
node scripts/browser-smoke.mjs   # 真实 Chromium 端到端冒烟（需先 npm run dev）
```

## 在表单里使用

```tsx
import { useState } from 'react';
import { RangeSlider, type RangeValues } from './components/rangeSlider';
import './components/rangeSlider/rangeSlider.css';

function FilterForm() {
  const [range, setRange] = useState<RangeValues>({ low: -8, high: 12 });

  return (
    <RangeSlider
      scale={{ min: -20, max: 40, step: 1 }}
      value={range}
      minGap={5}                       // 两端至少隔 5 个刻度；0 表示允许重合
      lowLabel="低温端"
      highLabel="高温端"
      onChange={setRange}              // 拖动过程实时触发
      onCommit={(final) => submit(final)} // 松手/键盘/输入确认时触发
      onScaleAdjust={(message) => toast(message)} // 父表单改量程后的去向说明
    />
  );
}
```

### Props

| 属性 | 类型 | 说明 |
| --- | --- | --- |
| `scale` | `{ min, max, step }` | 量程与步长。跨度必须是步长的整数倍，否则抛 `RangeSliderError` |
| `value` | `{ low, high }` | 受控当前值，真实数值；越界会就近量化 |
| `onChange` | `(next) => void` | 拖动过程实时回调 |
| `onCommit?` | `(next) => void` | 指针松开、键盘调整、数字框确认时触发，适合提交查询 |
| `minGap?` | `number` | 两端最少相隔的刻度数，默认 `0`（允许重合到同一位置） |
| `lowLabel` / `highLabel` | `string` | 两端可读名字，同时用于 `aria-label` |
| `dir?` | `'ltr' \| 'rtl'` | 镜像布局；指针/键盘/读出方向自动保持自洽 |
| `disabled?` | `boolean` | 禁用整个组件 |
| `pageStep?` | `number` | PageUp/PageDown 的大步进刻度数，默认 10 |
| `onScaleAdjust?` | `(message, next) => void` | `scale` 变更且旧值确实被挪动时触发 |
| `tickMarks?` | `number[]` | 轨道上的刻度标注（刻度索引数组） |
| `id?` | `string` | 同页多实例时区分内部控件 id |

## 需求落点对照

1. **两端可读名字 + 当前值，支持拖动 / 键盘 / 直接填数**
   - 每个手柄带 `role="slider"` 与 `aria-valuenow`，旁边是带 label 的数字框。
   - 键盘：方向键 ±1 格、PageUp/PageDown ±`pageStep` 格、Home/End 到两端。
   - 演示 A 用 `-20~40` 的负数刻度，演示 B 用 `0~1 / step 0.1` 的小数步长；
     所有值经 `indexToValue` 按步长小数位抹掉浮点尾巴。

2. **最小间隔与重合**
   - `minGap` 以刻度数为单位；`moveThumb` 让每个手柄只在自己一侧移动，被另一个
     手柄（加间隔）挡住就停，**绝不推动另一个手柄**，所以键盘焦点不会换手。
   - `minGap={0}` 时两端可重合到同一刻度；重合后两个手柄仍是独立 DOM 节点，
     Tab 可分别聚焦，最近活跃的手柄叠在上层并带光晕提示。

3. **整段平移 + 取消回滚**
   - 点轨道空白处进入 track 拖拽，`moveTrack` 保持两端间隔整体移动，撞到量程
     边缘时停住、间隔不被压缩。
   - 拖拽开始时把刻度快照存进 `DragSession.origin`；按 Escape 或收到
     `pointercancel` 会整体回滚到拖拽前的值。

4. **输入字面态 + 量程变更说明**
   - 数字框用 `type="text" + inputMode="decimal"`（而非 `type=number`），
     输入 `-`、`.`、`1.` 等未完成内容时由 `parseInput` 判定为字面态并保留，
     只有 Enter/失焦解析成功才经 `commitInput` 量化进正式范围。
   - 父表单修改 `scale` 时 `remapRange` 就近量化旧值、修复顺序/间隔，
     仅在确实挪动时通过 `onScaleAdjust` 给出「低端 x → y；高端 …」的说明。

5. **LTR / RTL 互核 + 各自重置**
   - `pointerToIndex` 在 RTL 下翻转坐标换算，CSS 用 `inset-inline-start` 等
     逻辑属性镜像物理定位；演示页让 LTR 与 RTL 两个组件共享同一份 value，
     起点终点、指针、键盘、读出可直接互相对照。
   - 重置由父表单把 `value` 设回初始值驱动，同页多个实例各自维护独立状态，
     「同页全部重置」与「重置本组」互不干扰。

## 目录结构

```
src/components/rangeSlider/
├── logic.ts              纯逻辑层：刻度换算、约束、平移、输入解析、量程重映射
├── logic.test.ts         逻辑层单测（30 个）
├── RangeSlider.tsx       受控组件：指针/键盘/拖拽会话/外部同步
├── RangeSlider.test.tsx  组件集成测试（jsdom，15 个）
├── NumberInput.tsx       保留字面态的数字输入框
├── rangeSlider.css       样式（含 RTL 逻辑属性、重合态、禁用态）
├── pointerTestUtils.ts   jsdom 下模拟 PointerEvent 的测试辅助
├── types.ts              对外 Props 类型
└── index.ts              桶导出
```

## 关键设计：为什么用整数刻度索引

浮点步进（`0.1`）连加会累积二进制误差。组件内部只存 `{ low: number; high: number }`
的整数索引，真实值只在两个边界出现：

- 输入/指针 → `valueToIndex` 量化成索引；
- 显示/回调 → `indexToValue(min + index * step)` 并按步长小数位四舍五入抹尾。

因此无论拖多少次，状态空间始终是有限的合法刻度集合，末端值永远精确等于 `max`。
