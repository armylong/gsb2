# 层叠遮挡实验室（Stacking & Occlusion Lab）

用 Vue 3 + TypeScript 做的一页交互式前端练习，专门用来搞清楚一件事：
**为什么提示框跑到隔壁卡片底下之后，把自己的 `z-index` 改到 999 也没用。**

页面把常见的遮挡情况拆成 4 个可动手的演示区 + 1 个左右对照预览，所有判定都基于浏览器实时计算样式与
`document.elementsFromPoint` 命中结果，改属性即时生效。

## 快速开始

```bash
npm install
npm run dev        # http://127.0.0.1:5173
```

其他命令：

```bash
npm run typecheck  # vue-tsc 类型检查
npm run build      # 生产构建到 dist/
npm run preview    # 预览构建产物
```

## 页面地图

| 区块 | 遮挡情形 | 建议的检查操作（2~3 步） |
| --- | --- | --- |
| 01 父层包住子层 | 提示框 `tip` 的 z-index 已是 999，但父卡片 `relative + z-index:1` 形成层叠上下文，被隔壁 `z-index:2` 的卡片 B 整体压住 | 选中「父卡片 A」→ 把它的 z-index 改成 3 |
| 02 浮层超出滚动区 | 浮层尾巴伸出 `overflow:auto` 容器的 padding box，被**裁切**（不是被盖住）；容器可滚动 | 选中「裁切容器」→ overflow 改 `visible`；或点「滚动到浮层」验证滚动后判定仍正确 |
| 03 两个同层元素互挡 | A、B 同为 `relative + z-index:auto`，按 DOM 顺序绘制，后写的 B 盖住 A | 选中 A → z-index 设为 2 |
| 04 层叠上下文制造机 | 给祖先 `wrap` 加 `opacity:0.98`（或非 none 的 transform）会新建层叠上下文，把内部 `z-index:10` 的 badge 封装，反而输给外部 `z-index:5` 的邻层 | 选中 wrap → opacity 调到 0.98，复现“改子层数字无效” |
| 05 对照预览 | 同样的 tip z-index / 邻卡 z-index，左栏改在元素自身（生效），右栏祖先可被施加 opacity / transform / z-index 上下文条件（被封装） | 点「一键复刻原 bug（tip=999 + 祖先 opacity）」，再点「改成无上下文对照」 |
| 原理速查 | 6 条规范级结论：上下文排序、上下文创建条件、overflow 只管裁切、同 z 比 DOM 顺序、命中探测坐标、排查顺序 | — |

每个演示区右侧（窄屏时在样例下方）都有：

- **元素选择 chips + 直接点选舞台元素**：选中态在样例上用品牌色描边，角标 id 与参照列表一一对应；
- **参照列表**：从选中元素向外逐层列出真实计算值（position / z-index / opacity / transform / overflow / isolation），
  并标注「◈ 层叠上下文」的具体成因和「✂ 裁切后代」；点列表行也会反向选中样例元素；
- **属性调整器**：z-index 数字/auto、position 五种定位、opacity 滑块、transform（位移/缩放/旋转开关）、overflow 五种裁切；
- **层变化记录**：每次调整都会解释这次改动影响的是「层序」「层叠上下文边界」「裁切」「定位布局」还是「改动无效」，
  并在命中祖先上下文边界时直接提示“子层 z-index 被封装，越不过这层”；
- **探测条**：鼠标移到交叠处显示该点命中栈最前面的元素、红色准星，以及每个相关层的结局——
  `盖在最前` / `叠在「X」后面` / `被「Y」裁切`，两种结果分开说明；页面或容器滚动后用最后悬停点重算，坐标始终对得上；
- **检查情形**：带步骤的复现任务，每步可单独执行或「一键复现」，检查点（绿色圆点）中心用 `elementsFromPoint` 自动判定通过/未通过；
- **↺ 恢复本样例**：一键把该演示区全部元素还原到初始状态（另有「重置此元素」）。

窄屏（≤720px）下舞台列 sticky、探测/判定条变成贴底停靠坞，保证选中的样例和判断结果同屏可见。

## 代码结构

```
src/
├─ App.vue                     # 页头、锚点导航、五个区块与原理速查
├─ style.css                   # 设计令牌、舞台/样例原语、响应式与停靠坞
├─ lab/
│  ├─ types.ts                 # 共享类型
│  ├─ stacking.ts              # 样式→CSS、祖先链分析、elementsFromPoint 探测、
│  │                           # 裁切/叠后分类、锚点判定、改动解释文案
│  ├─ useStageProbe.ts         # 指针探测 + 滚动/resize 重算 + 检查判定
│  └─ useScenario.ts           # 每个演示区的状态/选择同步/链重建/变化日志/重置
├─ components/
│  ├─ ElementPicker.vue        # 样例元素 chips
│  ├─ ChainList.vue            # 向外每层的参照列表（双向选择）
│  ├─ StyleControls.vue        # 五项遮挡相关属性调整
│  ├─ ProbeStrip.vue           # 实时命中结论 + 检查判定条（窄屏停靠坞）
│  ├─ CheckTask.vue            # 2~3 步检查情形与一键复现
│  ├─ ChangeLog.vue            # 层变化解释记录
│  └─ CompareLab.vue           # 同调整、不同祖先的左右对照预览
└─ scenarios/                  # 01~04 四个独立演示区（各自几何与检查任务）
```

## 已做的验证

- `vue-tsc --noEmit` 与 `vite build` 均通过；
- 用 Playwright + 本机 Chromium 跑了 29 项端到端断言：四个样例的初始判定、一键复现翻转、
  悬停探测的「叠后 / 裁切」分类、滚动后坐标一致性、参照列表双向同步与行数、对照预览三种祖先条件、
  390px 窄屏四样例「舞台 + 检查判定」同屏、控制台无错误，全部通过；
- 另用 390×844 真实移动视口逐一点击顶部导航，确认四个样例的检查行都在视口内且判定文案正确。
