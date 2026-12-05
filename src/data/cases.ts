import type { Config, LonghandProp } from '../cascade/types'
import {
  createImportantConfig,
  createInheritConfig,
  createOrderConfig,
  createPainConfig,
  createSpecificityConfig,
  createWhereConfig,
} from './configs'

export interface CheckState {
  active?: boolean
  open?: boolean
}

export interface CaseCheck {
  id: string
  label: string
  nodeId: string
  prop: LonghandProp
  /** 期望的作者声明值（会归一化后与 getComputedStyle 实测比较） */
  expectValue?: string
  /** 期望最终生效的规则 id（继承时为来源规则 id） */
  expectWinner?: string
  /** 核验前先把该节点切到的交互状态 */
  state?: CheckState
}

export interface CaseDef {
  id: string
  category: 'tricky' | 'verify'
  title: string
  tagline: string
  /** 现场故事 */
  story: string
  /** 结论与说明 */
  lesson: string
  /** 关掉哪条规则可以直接看到反转 */
  tryHint: string
  targetId: string
  config: Config
  checks: CaseCheck[]
}

export const CASES: CaseDef[] = [
  {
    id: 'c-rename',
    category: 'tricky',
    title: '改了类名，边线还是页面那条',
    tagline: '选择器根本没依赖你改的类名',
    story:
      '课件卡片的类名从 card 改成了 lesson-card，自己写的 .lesson-card 玫瑰红边线却一直不出现，卡片上仍是一条青绿色边线。',
    lesson:
      '浏览器不是“记住旧类名”，而是逐条检查选择器是否命中。真正生效的是页面组的 .deck-page > article：它只认标签和结构关系，类名怎么改都命中；而且特异性 (0,1,1) 高于 .lesson-card 的 (0,1,0)。旧的 .card 规则其实已经掉到「未命中」里。',
    tryHint: '在左侧规则组里关掉「页面样式表」整组（或单关 r-page-article），玫瑰红 3px 边线立刻出现；点「恢复试验」回到初始现场。',
    targetId: 'card',
    config: createPainConfig(),
    checks: [
      { id: 'rename-border-color', label: '卡片边线颜色 = 页面青绿 #0f766e', nodeId: 'card', prop: 'border-color', expectValue: '#0f766e', expectWinner: 'r-page-article' },
      { id: 'rename-border-width', label: '卡片边线宽度 = 2px', nodeId: 'card', prop: 'border-width', expectValue: '2px', expectWinner: 'r-page-article' },
      { id: 'rename-card-color', label: '卡片前景 = 我的近黑 #111827', nodeId: 'card', prop: 'color', expectValue: '#111827', expectWinner: 'r-mine-card' },
      { id: 'rename-active', label: '开启激活后边线变紫 #7c3aed', nodeId: 'card', prop: 'border-color', expectValue: '#7c3aed', expectWinner: 'r-mine-active', state: { active: true } },
    ],
  },
  {
    id: 'c-where',
    category: 'tricky',
    title: ':where(.lesson-card) 看起来更强，权重却是 0',
    tagline: '类名包进 :where() 后特异性归零',
    story:
      '绿色规则写在红色规则后面，选择器里也明明白白带着 .lesson-card，直觉上“后写的 + 同样的类名”应该是绿色赢，结果卡片仍是红色。',
    lesson:
      ':where() 的特异性恒为 0，参数里的选择器不贡献任何权重。于是绿规则特异性 (0,0,0)，红规则 .lesson-card 是 (0,1,0)；普通声明先比特异性，红规则即使写在前面也获胜。这正是“只靠类名和先后很难猜”的典型。',
    tryHint: '单关红色规则 r-where-class，绿色 3px 粗边立即出现；再打开即恢复红胜。也可以把两组顺序对调——结果不变，证明这里是特异性而非顺序在决定。',
    targetId: 'card',
    config: createWhereConfig(),
    checks: [
      { id: 'where-default', label: '默认红色 #dc2626 生效（单类 > :where）', nodeId: 'card', prop: 'border-color', expectValue: '#dc2626', expectWinner: 'r-where-class' },
    ],
  },
  {
    id: 'c-specificity',
    category: 'tricky',
    title: '属性选择器与类同权，状态复合再反超',
    tagline: '[data-kind] 不比 .lesson-card 强，但 .is-active 复合更强',
    story:
      '三条边线颜色规则：单类蓝、属性选择器粉、状态复合绿。默认看到粉色；点开卡片激活态后变成绿色。',
    lesson:
      '[data-kind="featured"] 与 .lesson-card 的特异性都是 (0,1,0)，同权时由样式表顺序决定，粉色组更晚所以默认胜。.lesson-card.is-active 是两个类级选择器 (0,2,0)，状态类一加上就压过所有 (0,1,0) 规则。',
    tryHint: '关掉粉色属性规则，默认会翻蓝（蓝组现在是同权中最靠后的剩余规则）；切换卡片「激活」按钮可直接看到绿色接管。',
    targetId: 'card',
    config: createSpecificityConfig(),
    checks: [
      { id: 'spec-default', label: '默认粉色 #db2777（同特异性，顺序靠后）', nodeId: 'card', prop: 'border-color', expectValue: '#db2777', expectWinner: 'r-spec-attr' },
      { id: 'spec-active', label: '激活后绿色 #16a34a（(0,2,0) 反超）', nodeId: 'card', prop: 'border-color', expectValue: '#16a34a', expectWinner: 'r-spec-active', state: { active: true } },
    ],
  },
  {
    id: 'c-order',
    category: 'verify',
    title: '同特异性：顺序在后的蓝色胜',
    tagline: '两条一模一样的 .lesson-card，只差位置',
    story: '红、蓝两条规则选择器完全相同，分别放在两个可排序的组里。浏览器最终画蓝边。',
    lesson:
      '特异性相同（都是 (0,1,0)）且都不是 !important 时，样式表中后出现的声明胜出。把蓝色组用 ↑ 移到红色组前面，或关掉蓝组，红色立刻生效——这是可以现场反复核验的顺序规则。',
    tryHint: '点蓝色组的 ↑ 把它移到红色组之前，核验结果会变成红色；或直接关掉蓝色规则后点「运行浏览器核验」。',
    targetId: 'card',
    config: createOrderConfig(),
    checks: [
      { id: 'order-blue', label: '默认实测边线颜色 = #2563eb（后写的蓝）', nodeId: 'card', prop: 'border-color', expectValue: '#2563eb', expectWinner: 'r-order-blue' },
      { id: 'order-width', label: '边线宽度沿用基础组 2px', nodeId: 'card', prop: 'border-width', expectValue: '2px', expectWinner: 'r-order-base' },
    ],
  },
  {
    id: 'c-important',
    category: 'verify',
    title: '!important 改写一切：1px 琥珀压过 3px 天蓝',
    tagline: '重要性优先于特异性与顺序',
    story: '带 !important 的琥珀规则只有单类权重、还排在最前面；普通的天蓝规则是 (0,2,0) 的高特异性结构选择器。浏览器最终给琥珀双线？不，是 1px 实线琥珀。',
    lesson:
      '级联第一步比较来源与重要性：作者样式中的 !important 声明整体优先于普通声明，之后才在重要声明内部比特异性、比顺序。所以 r-imp-force 获胜与权重、位置无关。关掉它，天蓝高特异性规则立即接管。',
    tryHint: '单关 r-imp-force（或关掉整个 !important 组），再点核验：边线应变为 #0ea5e9 / 3px，获胜规则变为 r-imp-high。',
    targetId: 'card',
    config: createImportantConfig(),
    checks: [
      { id: 'imp-color', label: '实测边线颜色 = 琥珀 #f59e0b（!important）', nodeId: 'card', prop: 'border-color', expectValue: '#f59e0b', expectWinner: 'r-imp-force' },
      { id: 'imp-width', label: '实测边线宽度 = 1px（重要声明自带）', nodeId: 'card', prop: 'border-width', expectValue: '1px', expectWinner: 'r-imp-force' },
    ],
  },
  {
    id: 'c-inherit',
    category: 'verify',
    title: '颜色从外层传进来：正文段落的青色来源',
    tagline: '本层没有 color 声明时沿父链找来源',
    story: '页面层设了青色文字，卡片只设边线和底色，标题则被单独设成深色。选中正文段落，它的颜色从哪来？',
    lesson:
      'color 是继承属性：元素自身没有获胜的 color 声明时，使用父元素的计算值，并继续向上追溯到最近的、在该祖先身上生效的 color 规则。右侧检查器会把来源定位到 .deck-page 的 r-inh-page；而卡片标题有直接声明，继承链在它自己这一层被切断。',
    tryHint: '选中「正文段落」查看继承溯源；再选中「卡片标题」对比——标题由 r-inh-title 直接命中，不走继承。关掉页面组的颜色规则后，正文会回退到浏览器默认黑色。',
    targetId: 'text',
    config: createInheritConfig(),
    checks: [
      { id: 'inh-text', label: '正文段落实测文字色 = 页面继承的 #0d9488', nodeId: 'text', prop: 'color', expectValue: '#0d9488', expectWinner: 'r-inh-page' },
      { id: 'inh-title', label: '卡片标题实测 = 直接声明的 #0f172a（切断继承）', nodeId: 'card-title', prop: 'color', expectValue: '#0f172a', expectWinner: 'r-inh-title' },
    ],
  },
]

export const TRICKY_CASES = CASES.filter((c) => c.category === 'tricky')
export const VERIFY_CASES = CASES.filter((c) => c.category === 'verify')

export function getCase(id: string): CaseDef | undefined {
  return CASES.find((c) => c.id === id)
}
