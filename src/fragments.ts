import type { InjectionKey, Ref } from 'vue'

/** 预览片段节点：只声明用了哪些 token，颜色由渲染器按主题注入 */
export interface FNode {
  label: string
  cls?: string
  text?: string
  /** 常态使用的 token */
  bg?: string
  fg?: string
  bd?: string
  /** 悬停态 */
  hover?: { bg?: string; fg?: string }
  /** 可点选（选中态） */
  selectable?: boolean
  initialSelected?: boolean
  selected?: { bg?: string; fg?: string }
  children?: FNode[]
}

export interface Fragment {
  id: string
  title: string
  root: FNode
}

export const fragments: Fragment[] = [
  {
    id: 'actions',
    title: '按钮与操作',
    root: {
      label: '页面',
      cls: 'page',
      bg: 'surface',
      children: [
        {
          label: '主按钮',
          cls: 'btn',
          text: '保存修改',
          bg: 'btn-bg',
          fg: 'btn-text',
          hover: { bg: 'btn-bg-hover' },
        },
        {
          label: '次按钮',
          cls: 'btn ghost',
          text: '查看更多',
          fg: 'link',
          bd: 'border',
          hover: { bg: 'hover-bg', fg: 'link-hover' },
        },
        {
          label: '文字链接',
          cls: 'linklike',
          text: '忘记密码？',
          fg: 'link',
          hover: { fg: 'link-hover' },
        },
      ],
    },
  },
  {
    id: 'list',
    title: '列表卡片',
    root: {
      label: '页面',
      cls: 'page',
      bg: 'surface',
      children: [
        {
          label: '卡片',
          cls: 'card',
          bg: 'raised',
          bd: 'border',
          children: [
            { label: '卡片标题', cls: 'card-title', text: '最近账单', fg: 'text' },
            {
              label: '列表项·云存储',
              cls: 'row',
              selectable: true,
              hover: { bg: 'hover-bg' },
              children: [
                { label: '行标题', cls: 'row-title', text: '云存储订阅', fg: 'text' },
                { label: '行副标题', cls: 'row-sub', text: '每月 6 元 · 自动续费', fg: 'text-dim' },
              ],
            },
            {
              label: '列表项·音乐会员',
              cls: 'row',
              selectable: true,
              initialSelected: true,
              hover: { bg: 'hover-bg' },
              selected: { bg: 'selected-bg' },
              children: [
                { label: '行标题', cls: 'row-title', text: '音乐会员', fg: 'text' },
                { label: '行副标题', cls: 'row-sub', text: '每年 98 元 · 2027-01 到期', fg: 'text-dim' },
              ],
            },
            {
              label: '行内标签',
              cls: 'chip',
              text: '已自动续费',
              bg: 'selected-bg',
              fg: 'link',
            },
          ],
        },
      ],
    },
  },
  {
    id: 'form',
    title: '表单与链接',
    root: {
      label: '页面',
      cls: 'page',
      bg: 'surface',
      children: [
        { label: '字段标签', cls: 'field-label', text: '邮箱', fg: 'text-dim' },
        {
          label: '输入框',
          cls: 'input',
          text: 'you@example.com',
          bg: 'raised',
          bd: 'border',
          fg: 'text',
        },
        { label: '帮助文本', cls: 'helper', text: '我们不会向任何人透露你的邮箱。', fg: 'text-dim' },
        {
          label: '链接',
          cls: 'linklike',
          text: '查看隐私政策',
          fg: 'link',
          hover: { fg: 'link-hover' },
        },
        {
          label: '提示条',
          cls: 'banner',
          text: '提示：新设备登录需要二次验证。',
          bg: 'selected-bg',
          fg: 'text',
        },
      ],
    },
  },
]

export type SlotState = '正常' | '悬停' | '选中'
export type SlotRole = 'text' | 'border' | 'bg'

/** 一个被检查的预览位：某片段某元素在某状态下用到的某个 token */
export interface CheckEntry {
  fragmentId: string
  fragmentTitle: string
  label: string
  state: SlotState
  role: SlotRole
  token: string
  /** 该元素背后的背景 token 链（最外层在前），用于半透明合成 */
  bgStack: string[]
}

interface Stacks {
  normal: string[]
  hover: string[]
  selected: string[]
}

function sameStack(a: string[], b: string[]): boolean {
  return a.length === b.length && a.every((v, i) => v === b[i])
}

/** 遍历片段，产出所有检查位（文字对比度、边框、背景占用） */
export function walkFragment(f: Fragment): CheckEntry[] {
  const out: CheckEntry[] = []

  function visit(node: FNode, stacks: Stacks): void {
    // 本节点在三种状态下各自的背景栈
    const own: Stacks = {
      normal: node.bg ? [...stacks.normal, node.bg] : stacks.normal,
      hover: node.hover?.bg
        ? [...stacks.hover, node.hover.bg]
        : node.bg
          ? [...stacks.hover, node.bg]
          : stacks.hover,
      selected: node.selected?.bg
        ? [...stacks.selected, node.selected.bg]
        : node.bg
          ? [...stacks.selected, node.bg]
          : stacks.selected,
    }

    if (node.bg) {
      out.push({
        fragmentId: f.id,
        fragmentTitle: f.title,
        label: node.label,
        state: '正常',
        role: 'bg',
        token: node.bg,
        bgStack: stacks.normal,
      })
    }
    if (node.hover?.bg) {
      out.push({
        fragmentId: f.id,
        fragmentTitle: f.title,
        label: node.label,
        state: '悬停',
        role: 'bg',
        token: node.hover.bg,
        bgStack: stacks.hover,
      })
    }
    if (node.selected?.bg) {
      out.push({
        fragmentId: f.id,
        fragmentTitle: f.title,
        label: node.label,
        state: '选中',
        role: 'bg',
        token: node.selected.bg,
        bgStack: stacks.selected,
      })
    }

    if (node.fg) {
      const states: { state: SlotState; token: string; stack: string[] }[] = [
        { state: '正常', token: node.fg, stack: own.normal },
      ]
      const hoverToken = node.hover?.fg ?? node.fg
      if (hoverToken !== node.fg || !sameStack(own.hover, own.normal)) {
        states.push({ state: '悬停', token: hoverToken, stack: own.hover })
      }
      if (node.selected || node.selectable) {
        const selToken = node.selected?.fg ?? node.fg
        if (selToken !== node.fg || !sameStack(own.selected, own.normal)) {
          states.push({ state: '选中', token: selToken, stack: own.selected })
        }
      }
      for (const s of states) {
        out.push({
          fragmentId: f.id,
          fragmentTitle: f.title,
          label: node.label,
          state: s.state,
          role: 'text',
          token: s.token,
          bgStack: s.stack,
        })
      }
    }

    if (node.bd) {
      out.push({
        fragmentId: f.id,
        fragmentTitle: f.title,
        label: node.label,
        state: '正常',
        role: 'border',
        token: node.bd,
        bgStack: own.normal,
      })
    }

    for (const child of node.children ?? []) visit(child, own)
  }

  visit(f.root, { normal: [], hover: [], selected: [] })
  return out
}

/** 片段内用到的全部 token */
export function fragmentTokens(f: Fragment): string[] {
  return [...new Set(walkFragment(f).map((e) => e.token))]
}

export interface SelectionCtx {
  selected: Ref<string | null>
  select: (path: string) => void
}
export const SEL_KEY: InjectionKey<SelectionCtx> = Symbol('fragment-selection')
