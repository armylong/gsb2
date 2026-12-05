import type { NodeStates } from '../cascade/types'
import type { TreeIndex, TreeNodeLike } from '../cascade/selector'

/**
 * 所有预览（练习台 / 对照 A/B / 样例）共用的同一棵嵌套卡片树。
 * 规则里的选择器只允许引用这棵树上真实存在的标签、类、id、属性与结构关系。
 */
export interface NodeDef {
  /** 稳定数据 id，也是 DOM 上的 data-node-id */
  id: string
  /** 界面上显示的中文层名 */
  label: string
  tag: string
  classes: string[]
  /** 渲染到 DOM 的 id 属性（选择器里的 #xxx 对应它；多窗格靠样式作用域前缀消歧） */
  domId?: string
  attrs?: Record<string, string>
  /** 布局形状：box=带内边距的层；其余为纯内容节点 */
  shape?: 'box' | 'text' | 'inline'
  /** 该层提供的可点开状态 */
  controls?: Array<'active' | 'open'>
  /** 纯文本内容（标题/段落/标签） */
  text?: string
  children?: NodeDef[]
}

export const TREE: NodeDef = {
  id: 'stage',
  label: '练习舞台',
  tag: 'div',
  classes: ['lab-stage'],
  domId: 'deck-stage',
  shape: 'box',
  children: [
    {
      id: 'page',
      label: '课件页 · 页面层',
      tag: 'section',
      classes: ['deck-page'],
      shape: 'box',
      children: [
        {
          id: 'page-head',
          label: '页眉',
          tag: 'header',
          classes: ['deck-page__head'],
          shape: 'box',
          children: [
            { id: 'page-title', label: '页标题', tag: 'h2', classes: ['deck-page__title'], shape: 'text', text: '第三讲 · 卡片样式示范' },
            { id: 'page-meta', label: '页码', tag: 'span', classes: ['deck-page__meta'], shape: 'inline', text: 'Slide 07 / 12' },
          ],
        },
        {
          id: 'card',
          label: '课件卡片 · 你改类名的那层',
          tag: 'article',
          classes: ['lesson-card'],
          attrs: { 'data-kind': 'featured' },
          shape: 'box',
          controls: ['active', 'open'],
          children: [
            {
              id: 'card-head',
              label: '卡片头',
              tag: 'div',
              classes: ['lesson-card__head'],
              shape: 'box',
              children: [
                { id: 'card-title', label: '卡片标题', tag: 'h3', classes: ['lesson-card__title'], shape: 'text', text: '为什么我的边线没变色？' },
                { id: 'chip', label: '重点标记', tag: 'span', classes: ['lesson-card__chip'], shape: 'inline', text: '重点' },
              ],
            },
            {
              id: 'card-body',
              label: '卡片正文',
              tag: 'div',
              classes: ['lesson-card__body'],
              shape: 'box',
              children: [
                {
                  id: 'text',
                  label: '正文段落',
                  tag: 'p',
                  classes: ['lesson-card__text'],
                  shape: 'text',
                  text: '类名改成 lesson-card 之后，卡片边线仍然是页面样式表里的那条。',
                },
                {
                  id: 'detail',
                  label: '展开的详情',
                  tag: 'div',
                  classes: ['lesson-card__detail'],
                  shape: 'text',
                  text: '详情：层叠优先级按「重要性 → 特异性 → 样式表顺序」比较；改类名只改变选择器匹配，不会删掉别的规则。',
                },
                {
                  id: 'frame',
                  label: '内框卡片 · 第三层嵌套',
                  tag: 'section',
                  classes: ['card-frame'],
                  shape: 'box',
                  controls: ['active'],
                  children: [
                    { id: 'frame-title', label: '内框标题', tag: 'h4', classes: ['card-frame__title'], shape: 'text', text: '讲义摘录' },
                    {
                      id: 'frame-text',
                      label: '内框正文',
                      tag: 'p',
                      classes: ['card-frame__text'],
                      shape: 'text',
                      text: '嵌套越深，后代选择器越容易跨层命中。',
                    },
                    { id: 'frame-tag', label: '内框标签', tag: 'span', classes: ['card-frame__tag'], shape: 'inline', text: 'CSS' },
                  ],
                },
              ],
            },
          ],
        },
      ],
    },
  ],
}

export const ALL_NODES: NodeDef[] = []
const PARENT_MAP = new Map<string, string | null>()
const SIBLINGS_MAP = new Map<string, string[]>()

function walk(node: NodeDef, parentId: string | null, siblings: string[]): void {
  ALL_NODES.push(node)
  PARENT_MAP.set(node.id, parentId)
  SIBLINGS_MAP.set(node.id, siblings)
  if (node.children) {
    const childIds = node.children.map((c) => c.id)
    for (const child of node.children) walk(child, node.id, childIds)
  }
}
walk(TREE, null, [TREE.id])

const NODE_MAP = new Map<string, NodeDef>(ALL_NODES.map((n) => [n.id, n]))

export function getNodeDef(id: string): NodeDef | undefined {
  return NODE_MAP.get(id)
}

export function createInitialStates(): NodeStates {
  const states: NodeStates = {}
  for (const n of ALL_NODES) states[n.id] = { active: false, open: false }
  return states
}

export function nodePath(id: string): string[] {
  const path: string[] = []
  let cur: string | null = id
  while (cur) {
    const def = NODE_MAP.get(cur)
    if (def) path.unshift(def.label)
    cur = PARENT_MAP.get(cur) ?? null
  }
  return path
}

export function nodeClassText(id: string, states?: NodeStates): string {
  const def = NODE_MAP.get(id)
  if (!def) return ''
  const classes = [...def.classes]
  const st = states?.[id]
  if (st?.active) classes.push('is-active')
  if (st?.open) classes.push('is-open')
  return classes.map((c) => `.${c}`).join(' ')
}

function toTreeNode(def: NodeDef): TreeNodeLike {
  return { id: def.id, tag: def.tag, classes: def.classes, domId: def.domId, attrs: def.attrs }
}

/** 给选择器引擎用的树索引（结构关系不随交互状态变化） */
export const TREE_INDEX: TreeIndex = {
  getNode: (id) => {
    const def = NODE_MAP.get(id)
    return def ? toTreeNode(def) : undefined
  },
  parentOf: (id) => PARENT_MAP.get(id) ?? null,
  prevSiblingOf: (id) => {
    const siblings = SIBLINGS_MAP.get(id) ?? []
    const idx = siblings.indexOf(id)
    return idx > 0 ? siblings[idx - 1] : null
  },
  prevSiblingsOf: (id) => {
    const siblings = SIBLINGS_MAP.get(id) ?? []
    const idx = siblings.indexOf(id)
    return idx > 0 ? siblings.slice(0, idx) : []
  },
  isFirstChild: (id) => (SIBLINGS_MAP.get(id) ?? [])[0] === id,
  isLastChild: (id) => {
    const siblings = SIBLINGS_MAP.get(id) ?? []
    return siblings[siblings.length - 1] === id
  },
}
