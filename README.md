# 基线校样台 · Baseline Grid Proofer

用 React + TypeScript + Vite 做的浏览器内「文字基线网格」校样页，面向一个具体场景：
课程页左栏新增了说明小字、右栏标题没变，但两栏正文向下阅读时基线慢慢错开。
工具把两栏当作可独立调参的校样稿，逐行测量**真实基线**相对网格的偏移，
支持变动前后对比、单段/整栏对网格试排、屏幕/打印两种宽度、锁栏、CSV 检查表导出。

样文全部使用系统字体栈（`-apple-system / Segoe UI / PingFang SC / Hiragino Sans GB / Microsoft YaHei …`），
无需联网加载字体或图片；占位图是内联 SVG。

## 运行

```bash
npm install
npm run dev        # http://127.0.0.1:5199
npm run build      # tsc --noEmit && vite build，产物在 dist/
npm run preview   # 预览构建产物（同样占用 5199）
```

自动化校验（需要本机安装 Google Chrome；脚本用 puppeteer-core 驱动，不下载浏览器）：

```bash
npm run dev &      # 先启动 dev server
npm run verify     # node scripts/verify.mjs：21 项端到端断言 + 截图 + CSV 下载验证
```

校验脚本会在 `os.tmpdir()/baseline-proofer-shots` 输出各状态截图，
在 `os.tmpdir()/baseline-proofer-downloads` 检查下载的 CSV。

## 功能与需求对应

| 需求 | 实现 |
| --- | --- |
| 两栏各放标题、正文、说明小字、占位图；网格间距/起点可改；网格覆盖真实页面；选中一行看偏移 | 两个 `ColumnSheet` 栏纸（`src/components/ColumnSheet.tsx`）；网格间距 4–32px、起点 0–120px、容差可调；网格层可用开关切到文字之上/之下；点击文字行或右侧徽章/行表选中，Dock「行检查」显示基线 Y、网格 Y、Δ、网格序号与示意图 |
| 改字号/行高/段距后对比前后哪一行先脱节；窄栏重折行后重算；不用段落框顶边充行位置 | 每栏独立三个排版滑块，手势开始时冻结「变动前」参数；`src/compare.ts` 按**字符区间重叠**匹配变动前后的行（重折行后行号会变、字符偏移稳定），输出 `firstWorsen / firstImprove` 并在画布打脉冲标记；测量引擎逐字符 Range 聚类 + 字体度量校准，得到每条真实基线 |
| 单段/整栏对网格试排；看清消耗多少留白；小字/突起符号行不能盖内容 | `src/snap.ts` 在一次性克隆体上求解：多行行块把**无单位行高倍率**提升到「不小于自然行距的最小网格倍数」（倍率按块字号换算，避免 px 行高被子元素继承后撑大上标行），首基线用流内 `padding-top` 向下补到下一条网格线；侧栏报告每块行距增量/补白与合计 px、格数，画布用斜纹带标出补白；Dock「覆盖审计」检查块框与相邻行墨迹框重叠 |
| 普通屏幕/打印宽度两种校样；锁住一栏改另一栏；标记跟随实际行；换行后原段可找回 | 宽度切换：屏幕栏宽 368px、打印 A4@96dpi 双栏栏宽 336px（并带 `@media print` 打印样式与「打印校样」按钮）；每栏独立锁定，锁定后滑块/试排禁用；测量由 `useLayoutEffect + ResizeObserver + document.fonts.ready` 调度；选择锚点是 `{col, blockId, charOffset}`，重排后经 `resolveLine` 重新解析到当前行 |
| 下载基线偏移检查表；提供长标题、不足一行、两栏起点不同的样稿 | 顶栏「下载基线检查表 CSV」（带 UTF-8 BOM，19 列：样稿/宽度/栏位/区块/行号/字符区间/摘录/基线Y/网格Y/序号/Δ/判定/变动前Δ/Δ变化/试排行距与补白）；五个样稿：`course-drift`（默认错位现场）、`long-title`（中英超长标题折行）、`one-line`（内容不足一行）、`different-origin`（两栏起点 +12px 不同相位）、`marks-stress`（行内小字/上标/† ※ 防覆盖压力稿） |

## 测量原理（为什么不是拿段落框顶边）

1. 对块内每个文本字符建单字符 `Range`，取 `getBoundingClientRect()`——同一视觉行内
   基线对齐字符的矩形是一致的「字体文本框」，与段落框、margin、半行距无关。
2. 在离屏校准宿主里，用一个零尺寸 `inline-block` 探针（空 inline-block 的基线即其底边，
   且插在文本节点 0 偏移，避开换行边界的归属歧义）测出每种
   `weight/size/family` 字体的 `ascent/descent`，于是
   `基线Y ≈ rect.top + ascent ≈ rect.bottom - descent`（两者取平均吸收亚像素误差）。
3. 每个字符用**自身字体**的校准值估计基线；基线对齐字符按 ~2.2px 容差聚类成视觉行——
   这样行内 `<small>` 小字与主文本共享同一条基线，整行小字也不会丢行；
   `<sup>`/剑号等 `vertical-align` 偏移字符不作为种子，按距离归入最近行，
   其墨迹外沿进入覆盖审计。
4. 「变动前」测量用同结构克隆并覆盖排版 CSS 变量；试排方案也在克隆体上迭代求解，
   真实 React DOM 除校准宿主外不被测量过程修改。

> 曾用 Puppeteer + 本机 Chrome 做过独立交叉验证：App 输出的基线与另一套独立
> 探针/聚类实现逐行一致（maxDiff ≈ 0.00px）；21 项 E2E 断言覆盖测量间距、
> 点击选择、试排闭环（目标行最大偏差 < 0.3px）、对比首次脱节、五个样稿切换、
> 锁栏、CSV 落盘与 BOM、控制台无错误。

## 目录

```
src/
  App.tsx                  状态、测量调度、对比/审计 memo、下载/打印/样稿切换
  types.ts                 全部领域类型
  grid.ts                  网格数学、栏宽、试排行距选择、判定
  samples.ts               五个可试样稿数据
  measure.ts               基线测量引擎、克隆测量、选择解析、覆盖审计
  compare.ts               变动前后逐行匹配与首次脱节
  snap.ts                  单段/整栏试排方案求解
  csv.ts                   检查表 CSV 生成与下载
  styles.css               全部样式（含响应式与打印）
  components/
    controls.tsx           SliderRow / Toggle / Segmented / 图标
    ColumnSheet.tsx        栏纸：块渲染、网格层、标记、选中层、试排带
    SidePanel.tsx          左栏：网格设置 + 两栏排版/锁定/试排
    InspectorDock.tsx      底部 Dock：行检查 / 变动对比 / 覆盖审计
scripts/verify.mjs         Puppeteer-core E2E 校验
```
