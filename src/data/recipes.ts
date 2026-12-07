import type { RecipePatch } from '../state/acceptance'

export interface RecipeStep {
  /** 步骤说明，键位用 keys 单独渲染为 <kbd> */
  text: string
  keys?: string[]
}

export interface Recipe {
  id: string
  category: string
  title: string
  summary: string
  /** 从头复现所需的精确起点组合 */
  start: string[]
  patch: RecipePatch
  steps: RecipeStep[]
  /** 完成每步后应能看到/读到的判据（不依赖单一颜色） */
  cues: string[]
  /** 该剧本核对的指标来源说明 */
  provenance: string
}

export const RECIPES: Recipe[] = [
  {
    id: 'switch-basic',
    category: '01 二态开关',
    title: '主开关：关 → 开 → 键盘往返',
    summary: '验证一颗开关在普通栏与对照栏同步，且开/关不依赖颜色。',
    start: [
      'switchMain = false（主开关在“关”位）',
      'drills.collision = false / iconFillOff = false / systemBorders = false',
      '窄屏当前栏：普通视觉（可在顶部切换）',
    ],
    patch: {
      switchMain: false,
      drills: { collision: false, iconFillOff: false, systemBorders: false },
      stage: 'normal',
      view: 'workbench',
    },
    steps: [
      { text: '在普通视觉栏找到“课程消息通知”开关，观察关位：旋钮在左、无对勾、右侧文字为“已关闭”。' },
      { text: '用鼠标点击开关，或把焦点移到开关后按空格 / 回车切换。', keys: ['Tab', 'Space', 'Enter'] },
      { text: '切到高对比对照栏（宽屏直接看右栏；窄屏用顶部“高对比对照”切换），确认同一开关已是开位。' },
      { text: '在任一栏再次按空格切回关，另一栏同步回到关位；用 Shift+Tab 离开再 Tab 回来，焦点环位置正确。', keys: ['Shift+Tab', 'Tab'] },
    ],
    cues: [
      '开：旋钮右移 + 旋钮内对勾 + “已开启”文字 + aria-checked="true"',
      '关：旋钮在左 + 无对勾 + “已关闭”文字 + aria-checked="false"',
      '键盘焦点：开关外圈有 3px 偏移焦点环；两栏焦点各自保留',
      '禁用探针行：禁用且开启的开关保留位置/对勾，并有“不可用”标签与 not-allowed 光标',
    ],
    provenance:
      '开关轨道色、旋钮色、焦点环来自本页 styles/app.css 的阶段令牌（.stage--normal / .stage--contrast）；MetricsPanel 的对比度与 outline 数值由 getComputedStyle 实测。无演练注入。',
  },
  {
    id: 'switch-collision',
    category: '01 二态开关',
    title: '同色预设：四种状态颜色压成同一个墨色',
    summary: '开启“状态同色”演练开关后，选中/悬停/焦点/轨道颜色相同，检验形状与文字兜底。',
    start: [
      'drills.collision = true（其余演练关）',
      'switchMain = true（让开关处在开位接受组合核对）',
      '建议同时打开 MetricsPanel 的“同色核验”',
    ],
    patch: {
      switchMain: true,
      drills: { collision: true, iconFillOff: false, systemBorders: false },
      stage: 'normal',
      view: 'workbench',
    },
    steps: [
      { text: '应用起点后，逐一看主开关：开位轨道、关位轨道（可点一下再点回）、悬停边框、焦点环是否变成同一墨色。' },
      { text: '把鼠标在开关上划过（悬停），再用 Tab 把焦点移到开关上，观察组合：开 + 悬停 + 焦点同时发生。', keys: ['Tab'] },
      { text: '打开下方“本栏实测指标”，查看“同色核验”的 RGB 是否一致、焦点环 outline 是否仍在。' },
      { text: '切到对照栏重复一次；对照栏在同色预设下同样被压平为系统墨色/纸色。' },
    ],
    cues: [
      '仍能判读开：旋钮在右 + 白色旋钮上的深色对勾 + “已开启”',
      '仍能判读焦点：与轨道之间有 2px 间隔的外圈实线环（形状/间距，不是颜色）',
      '仍能判读悬停：旋钮轻微放大、光标为 pointer、状态读数“悬停”点亮',
      '禁用+选中组合：核心探针行靠对勾、横杠图形与“不可用”文字区分，而非颜色',
      '若对比度数值变红属预设预期（故意压平）；判据是轮廓/图形/文字通道是否完整',
    ],
    provenance:
      '同色是页面顶部“演练开关”注入的令牌覆盖（.drill-collision .stage 把状态令牌统一为 CanvasText/Canvas），不是课程页真实样式；MetricsPanel 中对应行带“演练注入”说明。',
  },
  {
    id: 'markers-combo',
    category: '02 标记组',
    title: '标记组：多选、禁用选中、焦点与悬停组合',
    summary: '原生 checkbox 芯片组，覆盖勾选/不可用/键盘焦点/悬停及其组合。',
    start: [
      'markers = { vue:true, ts:true, a11y:false, css:false, workshop:false, core:true }',
      'drills 全部关闭',
      '（core 为 disabled 且勾选的固定探针项）',
    ],
    patch: {
      markers: { vue: true, ts: true, a11y: false, css: false, workshop: false, core: true },
      drills: { collision: false, iconFillOff: false, systemBorders: false },
      stage: 'normal',
      view: 'workbench',
    },
    steps: [
      { text: '核对初始：Vue 3、TypeScript 为已选（实心图形 + 对勾 + 汇总文字“已选 3 项”含核心必修）。' },
      { text: '点击“无障碍”芯片选中它，再点“样式令牌”；两栏的已选汇总文字与图形同步。' },
      { text: '用 Tab 在芯片间移动，观察当前芯片整体外圈焦点环；在已选芯片上按空格取消。', keys: ['Tab', 'Space'] },
      { text: '鼠标划过未选/已选/禁用三类芯片，对比悬停底色、边框与光标；注意“核心必修”不可点击且带“不可用”标签。' },
      { text: '开启“边框套用系统颜色”演练，再 Tab 遍历：所有边框变为 CanvasText，焦点环与芯片轮廓仍可辨。' },
    ],
    cues: [
      '已选：实心填充方块 + 白色对勾 + 边框加重 + 底部汇总列出名称',
      '未选：空心方框、无对勾',
      '禁用+选中（核心必修）：灰调方块 + 对勾 + “不可用”标签 + not-allowed；原生 disabled 不接收焦点（正确行为）',
      '焦点：芯片整体 3px 偏移外环，不依赖芯片自身颜色',
      '组合“已选 + 焦点 + 悬停”：对勾与填充仍表明选中，外环表明焦点',
    ],
    provenance:
      '芯片样式为示例页真实 CSS（.marker 系列令牌）；选中集合来自共享 reactive store；“边框系统色”是演练开关注入（--border: CanvasText）。',
  },
  {
    id: 'warning-field',
    category: '03 警告字段',
    title: '警告字段：阈值触发、焦点共存与文字兜底',
    summary: '课程时长输入框在越界时出现警告，但不阻止输入；警告同时有图标与文字。',
    start: ['duration = "90"（合法区间 15–120，无警告）', 'drills 全部关闭'],
    patch: {
      duration: '90',
      drills: { collision: false, iconFillOff: false, systemBorders: false },
      stage: 'normal',
      view: 'workbench',
    },
    steps: [
      { text: '初始 90 分钟：只有建议提示，没有警告盒；点击“填入 150（触发警告）”。' },
      { text: '确认警告盒出现：三角警告图形 + “时长警告”标题 + 具体原因文字，且输入框边框转为警告色。' },
      { text: '把焦点放入输入框（点击或 Tab），观察警告边框与焦点外环同时存在（组合状态）。', keys: ['Tab'] },
      { text: '点击“填入 45（正常）”，警告消失；再手动输入 abc，观察非数字警告；点“清空”回到无警告。' },
      { text: '开启“关闭图标填充”演练：警告三角退化为轮廓，确认三角轮廓 + 感叹号 + 文字仍能表达警告。' },
    ],
    cues: [
      '警告不只是琥珀色：三角图标 + 标题“时长警告” + 可读原因（含当前数值）',
      '警告区 role="status" aria-live="polite"，输入框 aria-describedby 关联提示',
      '焦点环在警告边框之外，两层轮廓可同时分辨',
      '图标填充关闭后：轮廓三角 + 感叹号 + 文字说明三重兜底',
    ],
    provenance:
      '警告色令牌（--warning*）与警告盒 DOM 是示例页真实样式；阈值逻辑在 WarningFieldExample 组件内；“关闭图标填充”为演练注入（强制 SVG 实心形状 fill:none + stroke）。',
  },
  {
    id: 'current-list',
    category: '04 当前项短清单',
    title: '章节清单：切换当前项、aria-current 与滚动保留',
    summary: '5+1 节短清单，当前项有多重标记；验证两栏同步与窄屏切换后的滚动/焦点。',
    start: ['currentLessonId = "l2"（第 2 节为当前）', 'drills 全部关闭'],
    patch: {
      currentLessonId: 'l2',
      drills: { collision: false, iconFillOff: false, systemBorders: false },
      stage: 'normal',
      view: 'workbench',
    },
    steps: [
      { text: '核对第 2 节：左侧色条、浅底、“当前”标签 + 播放图形、标题加粗，按钮带 aria-current="true"。' },
      { text: '点击第 4 节“高对比与系统样式对接”，当前标记移动；两栏与底部“当前播放”汇总同步。' },
      { text: '用 Tab 把焦点移到第 3 节并按 Enter 选择，再继续 Tab 到锁定的第 6 节：锁定项 disabled、带锁图形与“未解锁”。', keys: ['Tab', 'Enter'] },
      { text: '把所在栏向下滚动到图例矩阵/指标面板，然后切换到另一栏（宽屏直接操作右栏；窄屏用顶部切换器）。' },
      { text: '窄屏：在普通栏滚动到中部并聚焦某个控件 → 切到对照栏 → 再切回普通栏，确认滚动位置与焦点回到原处。' },
    ],
    cues: [
      '当前项四通道：左侧竖条 + 底色/边框 + “当前”文字标签（含播放图形）+ aria-current',
      '切换后旧项完全恢复普通样式，不存在两个“当前”',
      '锁定项不可点击：disabled、锁形图形、“未解锁”文字、not-allowed',
      '每栏独立滚动容器；窄屏两栏常驻 DOM，切换时恢复各自 scrollTop 与 data-focus-key 焦点',
    ],
    provenance:
      '清单样式与 aria-current 为示例页真实实现；当前 id 存于共享 store；滚动/焦点恢复逻辑在 StageColumn（保存 scrollTop 与最近 data-focus-key），属于验收台框架行为，不是课程页功能。',
  },
  {
    id: 'legend-audit',
    category: '05 图例矩阵',
    title: '图例核对：12 种图例 × 4 字号 × 明暗底板 × 故障注入',
    summary: '图形图例与短文字图例在不同尺寸、明暗背景下的可识别性审计。',
    start: [
      'drills 全部关闭，先看默认令牌',
      '矩阵位于每栏示例区最下方（05 图例核对矩阵）',
    ],
    patch: {
      drills: { collision: false, iconFillOff: false, systemBorders: false },
      view: 'workbench',
      stage: 'normal',
    },
    steps: [
      { text: '逐行核对 6 个图形图例（已选/未选/不可用/焦点/当前/警告）在 12、14、18、24px 四档与白/深两块底板上的轮廓。' },
      { text: '核对 6 个短文字图例（开/关/已选/不可用/焦点/警告）在同尺寸矩阵中的边界与可读性。' },
      { text: '打开“关闭图标填充”，重看图形行：实心框变轮廓后，对勾/横杠/感叹号是否仍在。' },
      { text: '关闭填充演练、打开“边框套用系统颜色”：所有框线变为系统文字色，检查最小 12px 下边界是否仍清楚。' },
      { text: '再打开“状态同色”，在明暗两块底板上分别确认：图形靠轮廓、文字靠字面说明仍可判读。' },
      { text: '用矩阵底部的核对清单逐项打勾（进度保存在本地）。' },
    ],
    cues: [
      '12px 下：对勾、横杠、感叹号、焦点虚线外环仍可分辨',
      '深底上：图形使用提亮的图例令牌，文字图例保持足够对比',
      '填充关闭后：已选=方框+对勾；警告=三角轮廓+感叹号；当前=播放轮廓',
      '系统边框后：轮廓即说明，配合行首名称与单元格语义不丢含义',
    ],
    provenance:
      '矩阵底板与图例令牌（--lm-*）是本页真实 CSS；三次故障注入均为顶部演练开关；MetricsPanel 对 lm-checked-box / lm-warning-triangle 等探针实测 fill/stroke 与对比度。',
  },
]
