// 虚构知识图素材：全部用 data: 内联 SVG，离线可渲染；把 src 改成不可达地址即可演示加载失败
import type { CourseCard, ImageAsset } from '../types.ts'

function svgDataUri(svg: string): string {
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`
}

function diagram(inner: string, label: string): string {
  return svgDataUri(`
<svg xmlns="http://www.w3.org/2000/svg" width="320" height="200" viewBox="0 0 320 200">
  <rect width="320" height="200" fill="#f4f7fb"/>
  ${inner}
  <text x="160" y="186" text-anchor="middle" font-family="sans-serif" font-size="13" fill="#5b6b7f">${label}</text>
</svg>`)
}

/** 一个刻意不可达的地址，用于演示“图没加载” */
export const BROKEN_SRC = 'https://example.invalid/missing-diagram.svg'

export const INITIAL_ASSETS: ImageAsset[] = [
  {
    id: 'a-water',
    name: '水循环示意',
    sharedAlt: '水循环示意图：蒸发、凝结、降水、汇流四个环节循环往复',
    src: diagram(
      `
      <circle cx="90" cy="80" r="34" fill="#bfe3ff" stroke="#4a90d9"/>
      <circle cx="230" cy="70" r="30" fill="#d9ecff" stroke="#4a90d9"/>
      <path d="M124 80 C160 40 196 40 200 70" stroke="#4a90d9" fill="none" stroke-dasharray="5 4"/>
      <path d="M230 100 L230 150 M90 114 L90 150" stroke="#3a7bd5" stroke-width="3"/>
      <path d="M60 158 C120 140 200 170 270 156" stroke="#79b8ff" fill="none" stroke-width="4"/>
      `,
      '虚构图：水循环',
    ),
    forceBroken: false,
    topic: '自然常识',
  },
  {
    id: 'a-water-broken',
    name: '水循环示意（故障副本）',
    sharedAlt: '水循环示意图：蒸发、凝结、降水、汇流四个环节循环往复',
    src: BROKEN_SRC,
    forceBroken: true,
    topic: '自然常识',
  },
  {
    id: 'a-pyramid',
    name: '学习金字塔',
    sharedAlt: '学习金字塔：从被动聆听到动手实践，两周后知识留存率逐级升高',
    src: diagram(
      `
      <polygon points="160,30 260,150 60,150" fill="#ffe8c2" stroke="#e0932b"/>
      <line x1="127" y1="70" x2="193" y2="70" stroke="#e0932b"/>
      <line x1="93" y1="110" x2="227" y2="110" stroke="#e0932b"/>
      <text x="160" y="62" text-anchor="middle" font-size="11" fill="#8a5a17">听讲</text>
      <text x="160" y="102" text-anchor="middle" font-size="11" fill="#8a5a17">讨论</text>
      <text x="160" y="142" text-anchor="middle" font-size="11" fill="#8a5a17">实践</text>
      `,
      '虚构图：学习金字塔',
    ),
    forceBroken: false,
    topic: '教学方法',
  },
  {
    id: 'a-timeline',
    name: '朝代时间轴',
    sharedAlt: '时间轴：三个朝代按建立年份从左到右排列，节点之间用箭头连接',
    src: diagram(
      `
      <line x1="40" y1="100" x2="280" y2="100" stroke="#7a8aa0" stroke-width="2" marker-end="url(#m)"/>
      <defs><marker id="m" markerWidth="8" markerHeight="8" refX="6" refY="4" orient="auto">
        <path d="M0,0 L8,4 L0,8 z" fill="#7a8aa0"/></marker></defs>
      <circle cx="80" cy="100" r="12" fill="#9ad0a8"/><circle cx="160" cy="100" r="12" fill="#f6c177"/><circle cx="240" cy="100" r="12" fill="#f29b9b"/>
      <text x="80" y="78" text-anchor="middle" font-size="11" fill="#445">朝代一</text>
      <text x="160" y="78" text-anchor="middle" font-size="11" fill="#445">朝代二</text>
      <text x="240" y="78" text-anchor="middle" font-size="11" fill="#445">朝代三</text>
      `,
      '虚构图：朝代时间轴',
    ),
    forceBroken: false,
    topic: '历史',
  },
  {
    id: 'a-ornament',
    name: '花边纹样',
    sharedAlt: '装饰用花边纹样（本不应被朗读）',
    src: diagram(
      `
      <g fill="none" stroke="#c3a6e8" stroke-width="2">
      ${[0, 1, 2, 3, 4, 5].map((i) => `<circle cx="${46 + i * 46}" cy="100" r="14"/>`).join('')}
      </g>
      `,
      '虚构图：装饰花边',
    ),
    forceBroken: false,
    topic: '装饰素材',
  },
]

export const INITIAL_CARDS: CourseCard[] = [
  {
    id: 'c1',
    title: '课文导入：水循环',
    purpose: 'informative',
    assetId: 'a-water',
    localAlt: '',
    caption: '',
    captionVisible: true,
    linkText: '',
    asButton: false,
    href: '',
    note: '独立说明图：朗读图的替代说明，不读图注。',
  },
  {
    id: 'c2',
    title: '教学法配图（带图注）',
    purpose: 'captioned',
    assetId: 'a-pyramid',
    localAlt: '',
    caption: '图 2-1 不同学习方式的平均知识留存率',
    captionVisible: true,
    linkText: '',
    asButton: false,
    href: '',
    note: '带图注的图：图标记为装饰，信息由图注承担，只读一遍。',
  },
  {
    id: 'c3',
    title: '拓展阅读入口（链接里的图）',
    purpose: 'linked',
    assetId: 'a-timeline',
    localAlt: '',
    caption: '',
    captionVisible: true,
    linkText: '打开朝代时间轴大图',
    asButton: false,
    href: '/resources/timeline',
    note: '链接只有图：链接的可访问名就是图的说明。',
  },
  {
    id: 'c4',
    title: '章末装饰花边',
    purpose: 'decorative',
    assetId: 'a-ornament',
    localAlt: '',
    caption: '',
    captionVisible: true,
    linkText: '',
    asButton: false,
    href: '',
    note: '纯装饰图：alt 置空，朗读时整体跳过。',
  },
  {
    id: 'c5',
    title: '练习：图没加载',
    purpose: 'informative',
    assetId: 'a-water-broken',
    localAlt: '',
    caption: '',
    captionVisible: true,
    linkText: '',
    asButton: false,
    href: '',
    note: '素材地址不可达，观察加载失败时：有 alt 读 alt，没 alt 只剩文件名。',
  },
  {
    id: 'c6',
    title: '练习：图注只在别处',
    purpose: 'captioned',
    assetId: 'a-pyramid',
    localAlt: '',
    caption: '详见第 12 页对图 2-1 的文字说明',
    captionVisible: false,
    linkText: '',
    asButton: false,
    href: '',
    note: '图注在阅读顺序里不可见（只存在于别处），模拟信息脱节。',
  },
  {
    id: 'c7',
    title: '练习：按钮名字意外变空',
    purpose: 'linked',
    assetId: 'a-removed',
    localAlt: '',
    caption: '',
    captionVisible: true,
    linkText: '',
    asButton: true,
    href: '',
    note: '按钮里只有图、链接名与说明全空，且素材已缺失 —— 空名称问题。',
  },
  {
    id: 'c8',
    title: '练习：有用图注被读两次',
    purpose: 'captioned',
    assetId: 'a-water',
    localAlt: '图 2-1 不同学习方式的平均知识留存率',
    caption: '图 2-1 不同学习方式的平均知识留存率',
    captionVisible: true,
    linkText: '',
    asButton: false,
    href: '',
    note: '图没有标记装饰，alt 与图注写成同一句 —— 同一句听两遍。',
  },
  {
    id: 'c9',
    title: '练习：引用了已撤下的图',
    purpose: 'informative',
    assetId: 'a-removed',
    localAlt: '',
    caption: '',
    captionVisible: true,
    linkText: '',
    asButton: false,
    href: '',
    note: '素材已被撤下（id: a-removed）—— 引用不存在；可在编辑抽屉里重新接上其他素材。',
  },
]
