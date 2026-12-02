/** 演示内容：两栏共享同一份数据，确保对照的是「动效剖面」而不是内容差异 */

export interface ViewStat {
  label: string;
  value: string;
  hint: string;
}

export interface ViewRow {
  metric: string;
  full: string;
  reduced: string;
  parity: string;
}

export interface ViewDefinition {
  id: string;
  label: string;
  icon: 'grid' | 'chart' | 'sliders';
  heading: string;
  lead: string;
  stats: ViewStat[];
  rows: ViewRow[];
  checklist: string[];
}

export const VIEWS: ViewDefinition[] = [
  {
    id: 'overview',
    label: '概览',
    icon: 'grid',
    heading: '动效对照总览',
    lead: '同一个交互、同一份内容，分别在完整动效与减少动态剖面下运行。切换标签后，两栏最终停在同一个视图。',
    stats: [
      { label: '对照例子', value: '3 组', hint: '视图 / 展开 / 提示' },
      { label: '并排栏位', value: '6 栏', hint: '每例 full + reduced' },
      { label: '状态记录', value: '实时', hint: '含就绪落点与过期丢弃' },
    ],
    rows: [
      { metric: '视图进场', full: '280ms 位移+淡入', reduced: '0ms 即时切换', parity: '目标视图相同' },
      { metric: '展开过渡', full: '340ms 高度过渡', reduced: '0ms 即时展开', parity: '展开条目相同' },
      { metric: '提示阅读', full: '停留 5.2s', reduced: '停留 5.2s', parity: '文案与时长相同' },
    ],
    checklist: [
      '顶部同步工具条可一次驱动左右两栏',
      '每一栏也有自己的鼠标与键盘入口',
      '状态记录中标注每一次「已可继续操作」的落点',
    ],
  },
  {
    id: 'data',
    label: '数据',
    icon: 'chart',
    heading: '信息完整性对照',
    lead: '减少动态移除的是运动表达，不是信息。下表逐项核对两种剖面下用户实际能得到的内容。',
    stats: [
      { label: '内容条目', value: '100%', hint: '两栏 DOM 文案一致' },
      { label: '阅读时长差', value: '0ms', hint: 'Toast 同为 5200ms' },
      { label: '最终状态差', value: '0', hint: '令牌保证最后操作落点' },
    ],
    rows: [
      { metric: '标签页内容', full: '淡入上移后呈现', reduced: '立即呈现全部文字', parity: '文字无缺失' },
      { metric: '折叠正文', full: '高度展开后可读', reduced: '直接展开可读', parity: '段落列表完整' },
      { metric: '临时消息', full: '滑入 + 进度条', reduced: '直接出现 + 倒计时', parity: '标题正文一致' },
      { metric: '焦点位置', full: '随操作移动', reduced: '随操作移动', parity: '键盘路径一致' },
    ],
    checklist: [
      '检查右栏是否少了任何一段文字或一个按钮',
      '对比两栏状态记录里的落点与时间戳',
      '用脚本「关闭后马上再打开」验证最终展开项',
    ],
  },
  {
    id: 'settings',
    label: '设置',
    icon: 'sliders',
    heading: '动效设置与覆盖',
    lead: '页面默认跟随系统的 prefers-reduced-motion，也提供本页覆盖开关；选择会保存在本地。',
    stats: [
      { label: '默认来源', value: '系统', hint: 'matchMedia 实时监听' },
      { label: '覆盖选项', value: '3 档', hint: '跟随 / 完整 / 减少' },
      { label: '中途切换', value: '可落点', hint: '进行中动画按目标结算' },
    ],
    rows: [
      { metric: '跟随系统', full: '系统 no-preference 时', reduced: '系统 reduce 时', parity: '实时响应系统变化' },
      { metric: '强制完整', full: '所有过渡恢复时长', reduced: '覆盖右栏剖面时也会播放', parity: '仅改运动不改内容' },
      { metric: '强制减少', full: '左栏探针即时落点', reduced: '全页非必要运动归零', parity: '当前操作有明确终点' },
    ],
    checklist: [
      '把系统「减少动态效果」打开，观察顶部状态变化',
      '在探针位移动画中途切换覆盖，观察它停在终点',
      '切换后继续操作三个例子，确认没有卡住',
    ],
  },
];

export interface ExpandItem {
  id: string;
  title: string;
  tag: string;
  paragraphs: string[];
  points: string[];
  meta: string;
}

export const EXPAND_ITEMS: ExpandItem[] = [
  {
    id: 'faq-motion',
    title: '开启减少动态后，页面内容会被裁掉吗？',
    tag: '核心问题',
    meta: '展开过渡 · 340ms / 0ms',
    paragraphs: [
      '不会。减少动态（prefers-reduced-motion: reduce）要求移除的是位移动画、视差、自动播放等可能引起不适的运动，而不是隐藏信息。本演示的右栏把高度过渡时长降为 0，内容仍然完整渲染、可滚动、可聚焦。',
      '真正需要小心的是：不要把「动画结束」当成「内容就绪」的唯一信号。如果代码在动画完成回调里才写入展开状态，那么快速连点或中途反向时，一个过时的完成通知就可能把新展开的内容收回去。',
    ],
    points: [
      '逻辑状态（open）在点击瞬间就确定，视觉过渡只负责表现',
      '每个动画完成通知携带代际令牌，过期通知直接丢弃并记录',
      '重置时取消所有未触发的完成通知与排队提示',
    ],
  },
  {
    id: 'faq-race',
    title: '快速连点和中途反向，最后听谁的？',
    tag: '竞态',
    meta: '令牌通道 · 按条目隔离',
    paragraphs: [
      '规则只有一条：以最后一次操作为准。每次操作开启新一代令牌，旧动画的完成通知到达时发现令牌过期，就只在状态记录里留一条「丢弃过时通知」，绝不触碰当前状态。',
      '手风琴的每个条目拥有独立通道，所以展开 A 再展开 B 互不干扰；但对同一条目执行「展开 → 收起 → 立刻展开」时，只有最后一次「展开」的结算会生效，条目最终保持展开。',
    ],
    points: [
      '同步工具条与脚本派发的是同一个动作协议',
      '两栏各自维护令牌，但观察到的最终结果一致',
      '状态记录里可以看到 stale 警告与最终 settle 的配对',
    ],
  },
  {
    id: 'faq-toast',
    title: '临时提示在减少动态下会不会一闪而过？',
    tag: '可读性',
    meta: '阅读时长 · 两栏均 5200ms',
    paragraphs: [
      '不会。提示的停留时间属于「信息可达性」，不属于动效。本演示两种剖面使用同一个 toastReadMs = 5200，右栏只是去掉滑入滑出，提示本身照样停留足够阅读的时间，并带倒计时进度。',
      '多条提示会排队依次展示；点击重置会把正在展示的提示关闭，同时把还没轮到、尚未显示的排队消息一并清空，避免重置后突然弹出旧消息。',
    ],
    points: [
      '每条提示都有手动关闭按钮，键盘可聚焦',
      'aria-live 区域向辅助技术播报新消息',
      '队列长度与当前剩余时间在状态栏可见',
    ],
  },
  {
    id: 'faq-keyboard',
    title: '键盘和读屏用户怎么操作这些例子？',
    tag: '无障碍',
    meta: '鼠标 / 键盘双入口',
    paragraphs: [
      '所有入口都是原生 button：标签页支持方向键切换并带 roving tabindex；手风琴标题是 aria-expanded 的按钮，展开区域带 aria-labelledby；提示条有关闭按钮并进入 tab 顺序。',
      '键盘触发展开时，焦点会移动到展开区域的标题，让用户紧接着读到内容；鼠标操作时焦点保留在触发按钮上，不抢焦点。',
    ],
    points: [
      '清晰的 focus-visible 焦点环',
      '跳转链接与语义化 landmark',
      '动效设置本身是原生单选按钮组，可用键盘切换',
    ],
  },
];
