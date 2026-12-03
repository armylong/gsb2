# 图标校样台 Icon Proof Bench

用 React + TypeScript 从零实现的图标系统与校样页，解决多枚内联 SVG 同页混排时
**镂空 / 渐变互相串色**的经典问题（根因是 `gradient` / `mask` 的 `id` 在文档内全局唯一，
多枚实例共用同一套写死 id 时，后出现的会劫持先出现的引用），并支持把挑选的图标
导出成完全自包含、可独立打开复检的 SVG 样稿。

## 启动

```bash
npm install
npm run dev        # 开发：http://localhost:5173
npm run build      # 类型检查 + 生产构建
npm run check:core # 纯逻辑校验（解析/导出/缺料，无需浏览器）
npm run check:e2e  # Playwright 端到端校验（需先 npm run dev，并装好 chromium）
```

## 三层模型

| 层 | 文件 | 职责 |
| --- | --- | --- |
| 图形部件 Part | `src/icons/geometry.ts` | 纯 path 数据，24×24 视图盒，不含颜色与 id；`shared.*` 可跨套装复用 |
| 图标定义 Icon | `src/icons/sets.ts` | layer 组合、镂空声明、渐变、配色角色；两套套装允许同名不同形 |
| 实例 Instance | `src/icons/Icon.tsx` + `App.tsx` | React `useId` 生成独立命名空间，按 uid + layer 存放配色覆盖 |

颜色只有一个决策点：`src/icons/resolve.ts` 的 `resolveIcon()`。React 渲染、
独立 SVG 导出、复检重绘都走同一份解析结果，三处结果天然一致。

## 六条需求如何落地

1. **同名不同形、切套装/排序/删除互不影响**
   - Aurora（圆润暖色）与 Meridian（棱角冷色）各含 `home/bell/heart/star/user`，
     内部名相同但引用的 part 完全不同。
   - 每枚实例的 `linearGradient` / `mask` id 都带 `useId` 命名空间；
     校样台顶部有「id 命名空间隔离」开关，关掉即复现同套同名实例的 id 冲突
     （重复 id、镂空被另一枚劫持），重新打开即恢复。
2. **共享小图形 + 实例级配色 + 依赖清单**
   - `shared.sparkle` / `shared.dot` / `shared.heart-mini` 是跨套装小图形；
     `meridian/spark` 整枚由两个 shared 小图形组成，`gift`、`rocket`、`badge` 也引用它们。
   - 配色覆盖存在实例的 `overrides[layerId]` 上，只改选中那一枚。
   - 每枚卡片可展开「依赖清单」：实际依赖的 part（含引用是否有效）、每个 layer 的
     颜色来源（默认色/渐变/覆盖/镂空）、渐变与镂空声明，缺料处直接标红。
3. **三种用法 + 键盘可达 + 主题默认色**
   - `TextButton`（文字按钮，图标 `aria-hidden`）、`IconOnlyButton`（纯图标，
     操作名完全来自必填的 `aria-label`）、`StatusNote`（`role=status` + `aria-live`）。
   - `ThemeContext` 提供浅色/深色默认色；给单枚指定颜色后，同区其他图标仍走默认色。
4. **自包含 SVG 导出**（`src/icons/exportSvg.ts`）
   - 全部 path、渐变停靠色、镂空 mask、尺寸内联；每枚是独立嵌套 `<svg>`，
     id 带确定性命名空间；`<metadata>` 内嵌结构化清单（含几何指纹）。
   - 无任何外部样式表/字体/网络依赖，浏览器直接 `file://` 打开即可，镂空渐变组合图形都在。
5. **重开复检**（`src/icons/verifySvg.ts`）
   - 解析 metadata 清单，逐项核对：part 引用是否失效、path 几何是否一致、
     配色/渐变停靠色是否对得上、镂空 mask 是否完整，左侧样稿与右侧当前重绘并排展示。
   - 「从样稿中删掉该部件」按钮可篡改文件模拟缺料；页面底部的部件库开关能在
     渲染侧移除部件——不依赖它的图标照常出样，依赖它的显示虚线缺料标记。
6. **完整演示路径**：种子数据已摆好两套同名对照 + 组合款（其中一枚带覆盖色），
   页面按 ① 混排校样 → ② 主题/覆盖 → ③ 键盘走查 → ④ 导出 → ⑤ 重开复检 → ⑥ 缺料模拟 分区。

## 目录

```
src/icons/        图标系统内核（数据模型、几何、解析、渲染、导出、复检）
src/components/   校样台 UI（实例卡片、依赖面板、导出、复检、缺料控制台、键盘走查）
scripts/          纯逻辑与 Playwright 校验脚本
```
