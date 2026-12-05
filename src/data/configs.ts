import type { Config, Decl, GroupDef, RuleDef, LonghandProp } from '../cascade/types'

/* 规则数据是唯一数据源：decls 喂分析引擎，css 文本生成真实样式表。 */

function d(prop: LonghandProp, value: string, important = false, shorthand?: 'border'): Decl {
  return { prop, value, important, shorthand }
}

/** 生成一条完整 border 简写对应的三个长手声明 */
function borderDecls(width: string, style: string, color: string, important = false): Decl[] {
  return [
    d('border-width', width, important, 'border'),
    d('border-style', style, important, 'border'),
    d('border-color', color, important, 'border'),
  ]
}

function borderCss(width: string, style: string, color: string, important = false): string {
  return `border: ${width} ${style} ${color}${important ? ' !important' : ''};`
}

function mkRule(
  id: string,
  groupId: string,
  title: string,
  selector: string,
  css: string,
  decls: Decl[],
  note?: string,
  enabled = true,
): RuleDef {
  return { id, groupId, title, selector, css, decls, note, enabled }
}

function group(id: string, title: string, caption: string | undefined, enabled: boolean, rules: RuleDef[]): GroupDef {
  return { id, title, caption, enabled, rules }
}

/* ================================================================== */
/* 预设一：默认练习台 —— “改了类名，边线还是页面那条”的完整现场          */
/* ================================================================== */

export function createPainConfig(): Config {
  return {
    groups: [
      group(
        'g-page',
        '页面样式表 · 已有规则',
        '课件页工程自带，通常先于你的组件样式加载',
        true,
        [
          mkRule(
            'r-old-card',
            'g-page',
            '旧类名规则 .card',
            '.card',
            borderCss('1px', 'dashed', '#94a3b8'),
            borderDecls('1px', 'dashed', '#94a3b8'),
            '类名已经从 card 改成 lesson-card，这条规则在当前结构上不再命中——它不是现在边线的来源，可以在右侧「未命中」里看到它。',
          ),
          mkRule(
            'r-page-article',
            'g-page',
            '页面结构规则 .deck-page > article',
            '.deck-page > article',
            borderCss('2px', 'solid', '#0f766e'),
            borderDecls('2px', 'solid', '#0f766e'),
            '它根本不依赖你改掉的类名：卡片仍是 <article>，且是 .deck-page 的直接子级。特异性 (0,1,1) 高于单类 .lesson-card 的 (0,1,0)，所以页面的青绿色边线获胜。',
          ),
          mkRule(
            'r-page-frame',
            'g-page',
            '页面对内框的后代规则 .deck-page .card-frame',
            '.deck-page .card-frame',
            `${borderCss('2px', 'solid', '#0e7490')} background-color: #ecfeff;`,
            [...borderDecls('2px', 'solid', '#0e7490'), d('background-color', '#ecfeff')],
            '后代选择器跨层命中第三层内框；两个类的特异性 (0,2,0) 压过 .card-frame 自己的单类规则。',
          ),
          mkRule(
            'r-page-color',
            'g-page',
            '页面文字色 .deck-page',
            '.deck-page',
            'color: #334155;',
            [d('color', '#334155')],
            'color 是可继承属性：课件页这一层的深灰会传给页眉标题与页码（它们之间没有更近的 color 规则）。卡片区域则不同——r-mine-card 直接给 .lesson-card 设了近黑色，卡片内所有文字改从卡片层继承。',
          ),
        ],
      ),
      group(
        'g-mine',
        '我的组件规则 · 改类名之后',
        '新写的 .lesson-card，位置在页面样式表之后',
        true,
        [
          mkRule(
            'r-mine-card',
            'g-mine',
            '新卡片主规则 .lesson-card',
            '.lesson-card',
            `${borderCss('3px', 'solid', '#e11d48')} color: #111827; background-color: #ffffff;`,
            [...borderDecls('3px', 'solid', '#e11d48'), d('color', '#111827'), d('background-color', '#ffffff')],
            '你期望的玫瑰红 3px 边线。但特异性只有 (0,1,0)：输给 .deck-page > article 的 (0,1,1)——哪怕你的规则在样式表里更晚。这就是“改了类名边线没变”的直接原因。',
          ),
          mkRule(
            'r-mine-active',
            'g-mine',
            '激活态复合规则 .lesson-card.is-active',
            '.lesson-card.is-active',
            borderCss('3px', 'solid', '#7c3aed'),
            borderDecls('3px', 'solid', '#7c3aed'),
            '两个类的复合选择器特异性 (0,2,0)，高于页面结构规则 (0,1,1)。点卡片上的「激活」按钮，紫色边线会接管；状态一改变，分析结果立即重算。',
          ),
          mkRule(
            'r-mine-open',
            'g-mine',
            '展开态底色 .lesson-card.is-open',
            '.lesson-card.is-open',
            'background-color: #fff7ed;',
            [d('background-color', '#fff7ed')],
            '展开详情时给卡片一层暖橙底色；注意它只改底色，不动边线。',
          ),
          mkRule(
            'r-frame-mine',
            'g-mine',
            '内框自己的规则 .card-frame',
            '.card-frame',
            `${borderCss('1px', 'solid', '#9333ea')} background-color: #faf5ff;`,
            [...borderDecls('1px', 'solid', '#9333ea'), d('background-color', '#faf5ff')],
            '单类特异性 (0,1,0)，同样输给页面组的后代规则 (0,2,0)。',
          ),
          mkRule(
            'r-frame-hover',
            'g-mine',
            '内框悬停 .card-frame:hover',
            '.card-frame:hover',
            'border-color: #f59e0b;',
            [d('border-color', '#f59e0b')],
            '类 + 伪类 = (0,2,0)，与 .deck-page .card-frame 同特异性，但在样式表中更晚；把鼠标移到内框上，边线变琥珀色。',
          ),
          mkRule(
            'r-chip',
            'g-mine',
            '重点标记 .lesson-card__chip',
            '.lesson-card__chip',
            'background-color: #fef3c7; color: #92400e; border: 1px solid #f59e0b;',
            [
              d('background-color', '#fef3c7'),
              d('color', '#92400e'),
              ...borderDecls('1px', 'solid', '#f59e0b'),
            ],
            '卡片里的「重点」小标签：前景、底色、边线三条声明都在这一条规则里，可用来逐属性观察同一条规则的不同命运。',
          ),
          mkRule(
            'r-frame-tag',
            'g-mine',
            '内框标签 .card-frame__tag',
            '.card-frame__tag',
            'background-color: #ede9fe; color: #5b21b6;',
            [d('background-color', '#ede9fe'), d('color', '#5b21b6')],
            '第三层内框里的 CSS 小标签。',
          ),
        ],
      ),
      group(
        'g-force',
        '强力覆盖组 · !important',
        '默认关闭：打开它，观察重要标记如何无视特异性与顺序',
        false,
        [
          mkRule(
            'r-force-card',
            'g-force',
            '重要覆盖 .lesson-card !important',
            '.lesson-card',
            `${borderCss('4px', 'double', '#b91c1c', true)} background-color: #fee2e2 !important;`,
            [
              ...borderDecls('4px', 'double', '#b91c1c', true),
              d('background-color', '#fee2e2', true),
            ],
            '普通 !important 声明优先于一切普通作者声明：哪怕它只有单类特异性、哪怕组排在最后。打开组开关即可看到双线深红边线 + 浅红底色同时接管。',
          ),
          mkRule(
            'r-force-title',
            'g-force',
            '标题重要色 .lesson-card__title !important',
            '.lesson-card__title',
            'color: #b91c1c !important;',
            [d('color', '#b91c1c', true)],
            '给卡片标题加一条 !important 前景色，方便对照三个属性的变化。',
          ),
        ],
      ),
    ],
  }
}

/* ================================================================== */
/* 预设二：同特异性，顺序决定胜负                                       */
/* ================================================================== */

export function createOrderConfig(): Config {
  return {
    groups: [
      group('g-order-base', '基础组 · 先给边线', '没有 solid 边框时只改颜色是看不见的', true, [
        mkRule(
          'r-order-base',
          'g-order-base',
          '卡片基础边线 .lesson-card',
          '.lesson-card',
          'border: 2px solid #111827; background-color: #f8fafc;',
          [...borderDecls('2px', 'solid', '#111827'), d('background-color', '#f8fafc')],
          '提供 2px 实线 + 浅灰底，让后面的 border-color 覆盖有可见载体。',
        ),
      ]),
      group('g-order-red', '红色组 · 排在前', '与蓝色规则选择器完全相同', true, [
        mkRule(
          'r-order-red',
          'g-order-red',
          '红色边线 .lesson-card',
          '.lesson-card',
          'border-color: #dc2626;',
          [d('border-color', '#dc2626')],
          '特异性 (0,1,0)。它和蓝色规则一模一样，唯一差别是位置。',
        ),
      ]),
      group('g-order-blue', '蓝色组 · 排在后', '同特异性时靠后者胜', true, [
        mkRule(
          'r-order-blue',
          'g-order-blue',
          '蓝色边线 .lesson-card',
          '.lesson-card',
          'border-color: #2563eb;',
          [d('border-color', '#2563eb')],
          '默认顺序下它最后进样式表，蓝色生效。用 ↑ 把蓝色组移到红色组前面，结果立刻翻红；也可以关掉蓝组直接看红。',
        ),
      ]),
    ],
  }
}

/* ================================================================== */
/* 预设三：!important 让低特异性规则反转                                */
/* ================================================================== */

export function createImportantConfig(): Config {
  return {
    groups: [
      group('g-imp-force', '!important 组 · 虽然排在最前', '故意把它放在高特异性组前面', true, [
        mkRule(
          'r-imp-force',
          'g-imp-force',
          '琥珀重要边线 .lesson-card !important',
          '.lesson-card',
          borderCss('1px', 'solid', '#f59e0b', true),
          borderDecls('1px', 'solid', '#f59e0b', true),
          '单类 (0,1,0)、1px、排在最前——但带 !important，压过下面所有普通声明。关掉这条规则，天空蓝高特异性边线立即接管。',
        ),
      ]),
      group('g-imp-high', '普通高特异性组', '两个类的复合选择器', true, [
        mkRule(
          'r-imp-high',
          'g-imp-high',
          '天空蓝结构边线 .deck-page > .lesson-card',
          '.deck-page > .lesson-card',
          borderCss('3px', 'solid', '#0ea5e9'),
          borderDecls('3px', 'solid', '#0ea5e9'),
          '(0,2,0) 的普通声明，在普通规则里已经很强；但遇到 !important 仍要让路。',
        ),
        mkRule(
          'r-imp-base',
          'g-imp-high',
          '卡片底色 .lesson-card',
          '.lesson-card',
          'background-color: #ffffff;',
          [d('background-color', '#ffffff')],
          '白色底色。',
        ),
      ]),
    ],
  }
}

/* ================================================================== */
/* 预设四：:where() 零特异性陷阱                                       */
/* ================================================================== */

export function createWhereConfig(): Config {
  return {
    groups: [
      group('g-where-class', '普通单类组 · 排在前', '正常的类选择器', true, [
        mkRule(
          'r-where-class',
          'g-where-class',
          '红色边线 .lesson-card',
          '.lesson-card',
          'border: 2px solid #dc2626; background-color: #ffffff;',
          [...borderDecls('2px', 'solid', '#dc2626'), d('background-color', '#ffffff')],
          '特异性 (0,1,0)。',
        ),
      ]),
      group('g-where-zero', ':where() 组 · 排在后且“看起来更强”', '类名写在 :where 里，权重为 0', true, [
        mkRule(
          'r-where-zero',
          'g-where-zero',
          '绿色粗边线 :where(.lesson-card)',
          ':where(.lesson-card)',
          borderCss('3px', 'solid', '#16a34a'),
          borderDecls('3px', 'solid', '#16a34a'),
          ':where() 包裹的选择器特异性恒为 0：里面的 .lesson-card 不计任何权重。它确实命中卡片、也确实在后面，但在普通声明比较中输给 (0,1,0) 的红色规则。关掉红规则，绿色才会出现。',
        ),
      ]),
    ],
  }
}

/* ================================================================== */
/* 预设五：属性选择器与类同权 + 状态复合                                */
/* ================================================================== */

export function createSpecificityConfig(): Config {
  return {
    groups: [
      group('g-spec-base', '基础组', '提供边线载体', true, [
        mkRule(
          'r-spec-base',
          'g-spec-base',
          '中性基础边线 .lesson-card',
          '.lesson-card',
          'border: 2px solid #111827; background-color: #ffffff;',
          [...borderDecls('2px', 'solid', '#111827'), d('background-color', '#ffffff')],
          '基础边线。',
        ),
      ]),
      group('g-spec-class', '单类颜色组 · 排在前', '类选择器 (0,1,0)', true, [
        mkRule(
          'r-spec-class',
          'g-spec-class',
          '蓝色边线 .lesson-card',
          '.lesson-card',
          'border-color: #2563eb;',
          [d('border-color', '#2563eb')],
          '和属性选择器同特异性，位置靠前，默认输掉。',
        ),
      ]),
      group('g-spec-attr', '属性选择器组 · 排在后', '[data-kind="featured"] 与类同权', true, [
        mkRule(
          'r-spec-attr',
          'g-spec-attr',
          '粉色边线 [data-kind="featured"]',
          '[data-kind="featured"]',
          'border-color: #db2777;',
          [d('border-color', '#db2777')],
          '属性选择器的特异性和一个类完全相同 (0,1,0)；卡片带 data-kind="featured"，且本组更晚，所以默认粉色获胜。',
        ),
      ]),
      group('g-spec-active', '状态复合组', '两个类级选择器 = (0,2,0)', true, [
        mkRule(
          'r-spec-active',
          'g-spec-active',
          '激活绿边 .lesson-card.is-active',
          '.lesson-card.is-active',
          'border-color: #16a34a;',
          [d('border-color', '#16a34a')],
          '开启卡片的激活状态后，复合选择器 (0,2,0) 压过所有 (0,1,0) 规则，绿色接管，与组顺序无关。',
        ),
      ]),
    ],
  }
}

/* ================================================================== */
/* 预设六：继承寻源                                                     */
/* ================================================================== */

export function createInheritConfig(): Config {
  return {
    groups: [
      group('g-inh-page', '页面组 · 只给页面设文字色', 'color 会沿 DOM 树继承', true, [
        mkRule(
          'r-inh-page',
          'g-inh-page',
          '页面青色文字 .deck-page',
          '.deck-page',
          'color: #0d9488;',
          [d('color', '#0d9488')],
          '课件页这一层设置 color；它的后代（含正文段落、内框文字）自己没有 color 声明时，全部继承这个青色。',
        ),
      ]),
      group('g-inh-card', '卡片组 · 只定边线和底色', '卡片自身没有 color', true, [
        mkRule(
          'r-inh-card',
          'g-inh-card',
          '卡片边线与底色 .lesson-card',
          '.lesson-card',
          'border: 2px solid #cbd5e1; background-color: #ffffff;',
          [...borderDecls('2px', 'solid', '#cbd5e1'), d('background-color', '#ffffff')],
          '卡片直接声明了边线和底色，但刻意不声明 color——所以卡片自己的文字色同样继承自页面。',
        ),
      ]),
      group('g-inh-title', '标题组 · 切断继承', '更近的直接声明', true, [
        mkRule(
          'r-inh-title',
          'g-inh-title',
          '标题深色 .lesson-card__title',
          '.lesson-card__title',
          'color: #0f172a;',
          [d('color', '#0f172a')],
          '标题在自己身上有直接 color 声明，于是不再继承页面青色；选中正文段落则能看到完整继承来源链。',
        ),
      ]),
    ],
  }
}

export interface PresetEntry {
  id: string
  name: string
  hint: string
  create: () => Config
}

export const LAB_PRESETS: PresetEntry[] = [
  { id: 'pain', name: '改类名痛点', hint: '后代/特异性压过新类名', create: createPainConfig },
  { id: 'order', name: '同特异性拼顺序', hint: '红蓝两条同权规则', create: createOrderConfig },
  { id: 'important', name: '!important 反转', hint: '低权重重要声明胜出', create: createImportantConfig },
  { id: 'where', name: ':where 零权重', hint: '看起来更强实则权重 0', create: createWhereConfig },
  { id: 'specificity', name: '属性/状态/特异性', hint: '同权拼顺序，状态复合反超', create: createSpecificityConfig },
  { id: 'inherit', name: '继承寻源', hint: '颜色从外层传进来', create: createInheritConfig },
]

export function createPreset(id: string): Config {
  const entry = LAB_PRESETS.find((p) => p.id === id) ?? LAB_PRESETS[0]
  return entry.create()
}
