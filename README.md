# 影展版面编排台 · Photo Layout Console

一个纯本地运行的在线摄影展版面编排工具: 把「一组带编号的色块样图」摆进宽屏 / 窄屏两种版面,
重点看版面如何**从宽到窄**变化。React 18 + TypeScript + Vite, 无后端、无外部服务,
布局数据可导出为 JSON 再读回来完整重现。

## 快速开始

```bash
npm install
npm run dev        # 开发服务器: http://127.0.0.1:5173
npm run build      # 类型检查 (tsc) + 生产构建到 dist/
npm run preview    # 预览生产构建: http://127.0.0.1:4173
```

## 验证

```bash
npm run check      # build + 18 组纯逻辑断言 + SSR 冒烟
npm run selftest   # 落点吸附 / 键盘移动 / 继承审计 / 导出导入往返
npm run smoke      # 服务端渲染冒烟(所有面板关键内容)
node scripts/e2e-check.mjs   # 可选: Playwright + 本机 Chrome 的真实浏览器交互校验
```

`scripts/e2e-check.mjs` 会自动起…(不对, 它连接已在 `127.0.0.1:4173` 运行的 `npm run preview`),
覆盖: 双预览选择同步、拖拽真实卡片浮层与锁定封面吸附、Alt+方向键移动、`+/-` 调列宽、
窗口缩放换行后的焦点锚定、审计 → 定位 → 修复闭环、导出/导入往返。

## 需求与实现对照

| 需求 | 实现 |
| --- | --- |
| 1. 宽屏调某块占几列、设封面或小图组; 小屏默认按浏览顺序; 两种预览同时看、选择互相同步定位 | 宽屏为 12 栅格, 每个组可设「封面+小图 / 全小图组 / 通栏封面」、封面占列 2–12、小图占列 1–6、任选封面; 窄屏默认按组内编号顺序纵排, 也可切双列/三列。顶栏可切「双预览对比 / 宽屏 / 窄屏」; 任一侧点选组, 两侧卡片同步高亮并 `scrollIntoView` 到同一组, 右侧属性面板随之切换到对应尺寸 |
| 2. 拖到前面时先看到实际被移动的块; 成组图片不可拆开、整组一起挪; 固定封面挡住位置时给出最近可放位置 | 拖拽浮层通过 Portal 复用同一个 `GroupCard`(真实色块、编号、列宽), 跟随指针; 拖拽最小单元是组, 组内图片永不单独移动。样例《山影序章》含**锁定封面**, 在宽屏固定第 1 位; 落点解析器 `resolveDrop` 会检测锚点是否被挤动, 自动吸附到最近合法间隙, 并同时显示琥珀色指示线、落点说明条和 toast(例如拖《湖畔四季》到最前 → 吸附到「封面之后 · 第 2 位」)。锁定组自身的拖拽手柄与移动按钮禁用并给出说明 |
| 3. 某一版面可临时改组顺序并看到与共同布局的差异; 公共组增/撤图后各尺寸的继承情况可点出 | 每个尺寸有独立 `order` 与 `orderCustomized` 标记; 卡片上有「较共同布局上移/下移 N 位」徽标, 「差异与继承」页签列出全部顺序差异并可一键恢复共同顺序。公共组增删图片后 `auditState` 实时重算: 不绑定照片坐标的窄屏顺序排版与宽屏角色化列宽自动**可继承**; 引用了被撤封面/锁定封面的宽屏摆法标为**需核对**。继承矩阵与清单条目均可点击 → 切换到对应尺寸、滚动并闪烁定位该组、自动打开属性页; 失效封面可在修复框里选新图重新锁定或解除锁定, 核对项随即清零 |
| 4. 纯键盘移动相邻组、调整大小; 窗口缩放换行不丢焦点 | 卡片可聚焦, `Alt+↑/↓` 与相邻组交换(遵守锁定封面边界并提示), 卡片聚焦时 `+/-` 调整主块列宽; 属性面板另有上移/下移按钮与原生滑块(均可 Tab 到达), `Ctrl/Cmd+Z / Shift+Z` 撤销重做。所有可聚焦元素带稳定的 `data-focus-key`(基于 `尺寸:组:控件` 而非行列坐标), React 按 key 复用 DOM 节点; `useFocusAnchor` 在缩放/重排防抖后兜底夺回丢失的焦点, 状态栏实时显示当前焦点锚定与换行重排次数 |
| 5. 自带同标题图与锁定封面组样例; 导出再读回重现两边顺序与特殊摆法 | 内置 5 组 / 17 张编号色块: 《雾中君山》4 张共用标题, 《山影序章》3 张含锁定封面; 宽/窄各自带不同摆法。「导出布局数据」下载带时间戳的 JSON(外壳 `{app, kind, schemaVersion, exportedAt, state}`); 「导入布局」校验并规范化数据(接受裸 state、补全缺失字段、钳制越界值), 读回后两边顺序、临时改组标记与全部特殊摆法原样重现 |

## 数据模型(见 `src/types.ts`)

```
ExhibitionState
├─ groups: Group[]            # 公共组库: 组标题 + photos[](id/no/title/color 浏览顺序)
│                            #   + lockedCoverPhotoId?(锁定封面)
├─ commonOrder: string[]      # 共同布局: 组的公共顺序
├─ wide:  Profile<WideSpec>   # 宽屏: order + orderCustomized + specs[groupId]
│                            #   WideSpec = { mode, coverPhotoId?, coverSpan(2-12), thumbSpan(1-6) }
└─ narrow:Profile<NarrowSpec> # 窄屏: order + orderCustomized + specs[groupId]
                             #   NarrowSpec = { layout: 'stack' | 'grid2' | 'grid3' }
```

所有状态变更都是纯函数(`src/lib/model.ts`), 经 `useExhibition` 的 reducer 维护最多 60 步撤销历史;
导出文件即上述状态的 JSON 序列化, 不依赖任何服务端。

## 目录结构

```
index.html
public/favicon.svg
src/
  main.tsx / App.tsx / styles.css
  types.ts                  # 领域类型与常量
  data/sample.ts            # 内置样例(5 组 17 图)
  lib/model.ts              # 纯逻辑: 变更/落点解析/差异/审计/导入导出
  lib/model-types.ts         # 审计与定位等 UI 类型
  lib/useExhibition.ts       # 状态 + undo/redo
  lib/useFocusAnchor.ts     # 缩放换行后的焦点锚定守护
  components/                # Header / PreviewPane / GroupCard / PhotoBlock
                            # Inspector / AuditPanel / Toast / icons
scripts/
  selftest.ts               # 逻辑断言 (tsx)
  ssr-smoke.tsx             # SSR 渲染冒烟 (tsx)
  e2e-check.mjs             # Playwright 浏览器交互校验(可选)
```

## 键盘快捷键

| 焦点位置 | 按键 | 作用 |
| --- | --- | --- |
| 组卡片 | `Alt + ↑/↓` | 整组与相邻组交换位置 |
| 组卡片(宽屏) | `+` / `−` | 调整封面列宽(全小图模式下调小图列宽) |
| 任意非输入框 | `Ctrl/Cmd + Z` | 撤销 |
| 任意非输入框 | `Ctrl/Cmd + Shift + Z` / `Ctrl + Y` | 重做 |
| 拖拽中 | `Esc` | 取消本次拖拽 |

> 说明: 样图为带编号与共同标题的 CSS 色块(颜色即占位图), 不加载任何外部图片或网络资源。
