import type { MatchContext, MatchOutcome, Specificity } from './types'

/* ------------------------------------------------------------------ */
/* 选择器解析：只实现练习台规则用到的语法，但按真实 CSS 语义计算特异性 */
/* ------------------------------------------------------------------ */

export interface SimpleSelector {
  kind: 'type' | 'id' | 'class' | 'attr' | 'pseudo'
  name?: string
  attr?: string
  op?: string
  value?: string | null
  pseudo?: string
  /** :where / :is / :not 的参数（已解析的选择器列表） */
  args?: ParsedSelectorList
}

export interface Compound {
  simples: SimpleSelector[]
}

export interface ChainStep {
  compound: Compound
  /** 与前一个步骤之间的组合符；steps[0] 无意义 */
  combinator: ' ' | '>' | '+' | '~'
}

export interface Chain {
  steps: ChainStep[]
}

export interface ParsedSelectorList {
  chains: Chain[]
}

export interface TreeNodeLike {
  id: string
  tag: string
  classes: string[]
  domId?: string
  attrs?: Record<string, string>
}

export interface TreeIndex {
  getNode: (id: string) => TreeNodeLike | undefined
  parentOf: (id: string) => string | null
  prevSiblingOf: (id: string) => string | null
  prevSiblingsOf: (id: string) => string[]
  isFirstChild: (id: string) => boolean
  isLastChild: (id: string) => boolean
}

const IDENT_RE = /[A-Za-z0-9_-]/

function isIdentChar(ch: string): boolean {
  return IDENT_RE.test(ch)
}

function readIdent(s: string, i: number): [string, number] {
  let j = i
  let out = ''
  while (j < s.length && isIdentChar(s[j])) {
    out += s[j]
    j++
  }
  return [out, j]
}

/** 解析括号内的选择器列表（处理嵌套括号与引号） */
function parseArgList(text: string): ParsedSelectorList {
  return parseSelectorList(text)
}

function parseCompound(s: string, i: number): [Compound, number] {
  const simples: SimpleSelector[] = []
  let started = false
  while (i < s.length) {
    const ch = s[i]
    if (ch === ' ' || ch === '>' || ch === '+' || ch === '~' || ch === ',') break
    if (ch === '#') {
      const [name, j] = readIdent(s, i + 1)
      simples.push({ kind: 'id', name })
      i = j
      started = true
    } else if (ch === '.') {
      const [name, j] = readIdent(s, i + 1)
      simples.push({ kind: 'class', name })
      i = j
      started = true
    } else if (ch === '[') {
      const end = findBracketEnd(s, i)
      const inner = s.slice(i + 1, end)
      const m = inner.match(/^\s*([A-Za-z0-9_-]+)\s*(?:([~|^$*]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\]\s]+))?)?\s*$/)
      if (m) {
        simples.push({
          kind: 'attr',
          attr: m[1],
          op: m[2] ?? undefined,
          value: m[3] ?? m[4] ?? m[5] ?? null,
        })
      }
      i = end + 1
      started = true
    } else if (ch === ':') {
      const [pseudo, j] = readIdent(s, i + 1)
      let k = j
      let args: ParsedSelectorList | undefined
      if (s[k] === '(') {
        const end = findParenEnd(s, k)
        args = parseArgList(s.slice(k + 1, end))
        k = end + 1
      }
      simples.push({ kind: 'pseudo', pseudo, args })
      i = k
      started = true
    } else if (ch === '*') {
      simples.push({ kind: 'type', name: '*' })
      i += 1
      started = true
    } else if (/[A-Za-z]/.test(ch)) {
      const [name, j] = readIdent(s, i)
      simples.push({ kind: 'type', name: name.toLowerCase() })
      i = j
      started = true
    } else {
      // 遇到无法识别的字符，跳过避免死循环
      i += 1
    }
  }
  if (!started) {
    // 空复合（理论上不会发生）
    i += 1
  }
  return [{ simples }, i]
}

function findBracketEnd(s: string, start: number): number {
  for (let i = start + 1; i < s.length; i++) {
    if (s[i] === ']') return i
  }
  return s.length - 1
}

function findParenEnd(s: string, start: number): number {
  let depth = 0
  let inQuote: string | null = null
  for (let i = start; i < s.length; i++) {
    const ch = s[i]
    if (inQuote) {
      if (ch === inQuote) inQuote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      inQuote = ch
    } else if (ch === '(') depth++
    else if (ch === ')') {
      depth--
      if (depth === 0) return i
    }
  }
  return s.length - 1
}

export function parseSelectorList(text: string): ParsedSelectorList {
  const chains: Chain[] = []
  // 按逗号切分（括号内的逗号不切）
  const parts: string[] = []
  let depth = 0
  let buf = ''
  let quote: string | null = null
  for (const ch of text) {
    if (quote) {
      buf += ch
      if (ch === quote) quote = null
      continue
    }
    if (ch === '"' || ch === "'") {
      quote = ch
      buf += ch
    } else if (ch === '(' || ch === '[') {
      depth++
      buf += ch
    } else if (ch === ')' || ch === ']') {
      depth--
      buf += ch
    } else if (ch === ',' && depth === 0) {
      parts.push(buf)
      buf = ''
    } else {
      buf += ch
    }
  }
  if (buf.trim()) parts.push(buf)

  for (const part of parts) {
    const chain = parseChain(part)
    if (chain.steps.length) chains.push(chain)
  }
  return { chains }
}

function parseChain(text: string): Chain {
  const steps: ChainStep[] = []
  let i = 0
  let pendingCombinator: ChainStep['combinator'] = ' '
  while (i < text.length) {
    while (i < text.length && text[i] === ' ') i++
    if (i >= text.length) break
    if (text[i] === '>' || text[i] === '+' || text[i] === '~') {
      pendingCombinator = text[i] as ChainStep['combinator']
      i++
      while (i < text.length && text[i] === ' ') i++
      continue
    }
    const [compound, next] = parseCompound(text, i)
    steps.push({ compound, combinator: pendingCombinator })
    pendingCombinator = ' '
    i = next
  }
  return { steps }
}

/* ----------------------------- 特异性 ----------------------------- */

function compoundSpecificity(c: Compound): Specificity {
  let a = 0
  let b = 0
  let cCount = 0
  for (const s of c.simples) {
    if (s.kind === 'id') a++
    else if (s.kind === 'class' || s.kind === 'attr') b++
    else if (s.kind === 'type') {
      if (s.name !== '*') cCount++
    } else if (s.kind === 'pseudo') {
      const p = s.pseudo?.toLowerCase() ?? ''
      if (p === 'where') {
        // :where() 及其参数特异性恒为 0
      } else if (p === 'is' || p === 'not') {
        // :is()/:not() 取参数列表中最高特异性
        const max = maxListSpecificity(s.args)
        a += max[0]
        b += max[1]
        cCount += max[2]
      } else if (p.startsWith('::')) {
        cCount++
      } else {
        // 普通伪类（:hover / :first-child …）算一个类
        b++
      }
    }
  }
  return [a, b, cCount]
}

function chainSpecificity(chain: Chain): Specificity {
  let a = 0
  let b = 0
  let c = 0
  for (const step of chain.steps) {
    const [x, y, z] = compoundSpecificity(step.compound)
    a += x
    b += y
    c += z
  }
  return [a, b, c]
}

function maxListSpecificity(list: ParsedSelectorList | undefined): Specificity {
  if (!list || !list.chains.length) return [0, 0, 0]
  let best: Specificity = [0, 0, 0]
  for (const chain of list.chains) {
    const sp = chainSpecificity(chain)
    if (sp[0] > best[0] || (sp[0] === best[0] && sp[1] > best[1]) || (sp[0] === best[0] && sp[1] === best[1] && sp[2] > best[2])) {
      best = sp
    }
  }
  return best
}

export function selectorSpecificity(selector: string): Specificity {
  const list = parseSelectorList(selector)
  return maxListSpecificity(list)
}

export function specificityText(sp: Specificity): string {
  return `(${sp[0]}, ${sp[1]}, ${sp[2]})`
}

export function specificityBreakdown(sp: Specificity): string {
  const parts: string[] = []
  if (sp[0]) parts.push(`${sp[0]} 个 ID`)
  if (sp[1]) parts.push(`${sp[1]} 个类/属性/伪类`)
  if (sp[2]) parts.push(`${sp[2]} 个类型`)
  return parts.length ? parts.join(' + ') : '0（:where 或通配）'
}

/* ----------------------------- 匹配 ----------------------------- */

function effectiveClasses(node: TreeNodeLike, ctx: MatchContext): string[] {
  const classes = [...node.classes]
  const st = ctx.states[node.id]
  if (st?.active) classes.push('is-active')
  if (st?.open) classes.push('is-open')
  if (ctx.hoveredId === node.id) classes.push('is-hover')
  return classes
}

function pseudoReason(pseudo: string): string {
  switch (pseudo.toLowerCase()) {
    case 'hover':
      return '需要 :hover（鼠标正悬停在该层上）'
    case 'active':
      return '需要 :active（鼠标按下中）'
    case 'focus':
      return '需要 :focus（该元素获得焦点）'
    case 'first-child':
      return '需要是父级的第一个子元素'
    case 'last-child':
      return '需要是父级的最后一个子元素'
    default:
      return `伪类 :${pseudo} 的状态在本练习台模型中未开启`
  }
}

function matchSimple(
  s: SimpleSelector,
  node: TreeNodeLike,
  classes: string[],
  index: TreeIndex,
  ctx: MatchContext,
): { ok: boolean; reason?: string } {
  switch (s.kind) {
    case 'type':
      if (s.name === '*') return { ok: true }
      return node.tag.toLowerCase() === s.name
        ? { ok: true }
        : { ok: false, reason: `主体标签是 <${node.tag}>，不是 <${s.name}>` }
    case 'id':
      return node.domId === s.name
        ? { ok: true }
        : { ok: false, reason: `主体没有 id="#${s.name}"（当前 id="${node.domId ?? '无'}"）` }
    case 'class': {
      if (classes.includes(s.name!)) return { ok: true }
      if (s.name?.startsWith('is-')) {
        return { ok: false, reason: `状态类 .${s.name} 未出现（对应交互状态当前未开启）` }
      }
      return {
        ok: false,
        reason: `主体缺少类 .${s.name}（当前类：${classes.length ? classes.join('、') : '无'}）`,
      }
    }
    case 'attr': {
      const actual = node.attrs?.[s.attr!]
      if (actual === undefined) {
        return { ok: false, reason: `主体没有属性 [${s.attr}]` }
      }
      if (!s.op) return { ok: true }
      const expected = s.value ?? ''
      let ok = false
      switch (s.op) {
        case '=':
          ok = actual === expected
          break
        case '~=':
          ok = actual.split(/\s+/).includes(expected)
          break
        case '|=':
          ok = actual === expected || actual.startsWith(`${expected}-`)
          break
        case '^=':
          ok = actual.startsWith(expected)
          break
        case '$=':
          ok = actual.endsWith(expected)
          break
        case '*=':
          ok = actual.includes(expected)
          break
      }
      return ok ? { ok: true } : { ok: false, reason: `属性 [${s.attr}${s.op}="${expected}"] 不匹配（当前值 "${actual}"）` }
    }
    case 'pseudo': {
      const p = s.pseudo?.toLowerCase() ?? ''
      if (p === 'hover') return ctx.hoveredId === node.id ? { ok: true } : { ok: false, reason: pseudoReason('hover') }
      if (p === 'first-child') return index.isFirstChild(node.id) ? { ok: true } : { ok: false, reason: pseudoReason('first-child') }
      if (p === 'last-child') return index.isLastChild(node.id) ? { ok: true } : { ok: false, reason: pseudoReason('last-child') }
      if (p === 'where' || p === 'is') {
        return matchListAny(s.args, node, index, ctx)
          ? { ok: true }
          : { ok: false, reason: `:${p}(…) 内部选择器没有命中该元素` }
      }
      if (p === 'not') {
        const anyMatch = matchListAny(s.args, node, index, ctx)
        return anyMatch ? { ok: false, reason: ':not(…) 内部选择器命中了该元素，因此整个 :not 不匹配' } : { ok: true }
      }
      return { ok: false, reason: pseudoReason(p) }
    }
  }
}

function matchCompound(
  compound: Compound,
  node: TreeNodeLike,
  index: TreeIndex,
  ctx: MatchContext,
): { ok: boolean; reason?: string } {
  const classes = effectiveClasses(node, ctx)
  for (const s of compound.simples) {
    const r = matchSimple(s, node, classes, index, ctx)
    if (!r.ok) return r
  }
  return { ok: true }
}

function matchListAny(
  list: ParsedSelectorList | undefined,
  node: TreeNodeLike,
  index: TreeIndex,
  ctx: MatchContext,
): boolean {
  if (!list) return false
  return list.chains.some((chain) => matchChain(chain, node.id, index, ctx).matches)
}

function findLeftStep(
  combinator: ChainStep['combinator'],
  compound: Compound,
  rightId: string,
  index: TreeIndex,
  ctx: MatchContext,
): { id: string | null; reason?: string } {
  const tryNode = (id: string | null): { ok: boolean; reason?: string } => {
    if (!id) return { ok: false }
    const node = index.getNode(id)
    if (!node) return { ok: false }
    return matchCompound(compound, node, index, ctx)
  }

  if (combinator === '>') {
    const pid = index.parentOf(rightId)
    const r = tryNode(pid)
    if (r.ok && pid) return { id: pid }
    const node = index.getNode(rightId)
    const parent = pid ? index.getNode(pid) : undefined
    const desc = compoundHuman(compound)
    return {
      id: null,
      reason: parent
        ? `直接父级是 <${parent.tag}>.${parent.classes.join('.')}，不满足 ${desc}（${r.reason ?? ''}）`
        : `该元素没有父级，无法满足子组合符 ${desc}`,
    }
  }

  if (combinator === '+') {
    const sid = index.prevSiblingOf(rightId)
    const r = tryNode(sid)
    if (r.ok && sid) return { id: sid }
    return { id: null, reason: `前面的相邻兄弟不满足 ${compoundHuman(compound)}` }
  }

  if (combinator === '~') {
    for (const sid of index.prevSiblingsOf(rightId)) {
      if (tryNode(sid).ok) return { id: sid }
    }
    return { id: null, reason: `前面的兄弟中找不到满足 ${compoundHuman(compound)} 的节点` }
  }

  // 后代组合符：沿父链向上找
  let cur = index.parentOf(rightId)
  const tried: string[] = []
  while (cur) {
    const node = index.getNode(cur)
    if (node) {
      const r = matchCompound(compound, node, index, ctx)
      if (r.ok) return { id: cur }
      tried.push(`<${node.tag}>.${node.classes.join('.')}`)
    }
    cur = index.parentOf(cur)
  }
  return {
    id: null,
    reason: `祖先链上找不到满足 ${compoundHuman(compound)} 的节点（已检查：${tried.length ? tried.join(' → ') : '无'}）`,
  }
}

export function compoundHuman(compound: Compound): string {
  return compound.simples
    .map((s) => {
      if (s.kind === 'type') return s.name === '*' ? '*' : s.name
      if (s.kind === 'id') return `#${s.name}`
      if (s.kind === 'class') return `.${s.name}`
      if (s.kind === 'attr') return `[${s.attr}${s.op ?? ''}${s.value != null ? `"${s.value}"` : ''}]`
      if (s.kind === 'pseudo') {
        if (s.args) return `:${s.pseudo}(${s.args.chains.map(chainHuman).join(', ')})`
        return `:${s.pseudo}`
      }
      return ''
    })
    .join('')
}

export function chainHuman(chain: Chain): string {
  return chain.steps
    .map((step, i) => `${i === 0 ? '' : step.combinator === ' ' ? ' ' : ` ${step.combinator} `}${compoundHuman(step.compound)}`)
    .join('')
}

export function matchChain(chain: Chain, nodeId: string, index: TreeIndex, ctx: MatchContext): MatchOutcome {
  const node = index.getNode(nodeId)
  if (!node) return { matches: false, specificity: [0, 0, 0], reason: '节点不存在' }

  const subject = chain.steps[chain.steps.length - 1]
  if (!subject) return { matches: false, specificity: [0, 0, 0], reason: '空选择器' }
  const subjectMatch = matchCompound(subject.compound, node, index, ctx)
  if (!subjectMatch.ok) {
    return { matches: false, specificity: chainSpecificity(chain), reason: subjectMatch.reason }
  }

  let rightId = nodeId
  for (let i = chain.steps.length - 1; i >= 1; i--) {
    const rightStep = chain.steps[i]
    const left = chain.steps[i - 1]
    const found = findLeftStep(rightStep.combinator, left.compound, rightId, index, ctx)
    if (!found.id) {
      return { matches: false, specificity: chainSpecificity(chain), reason: found.reason }
    }
    rightId = found.id
  }

  return { matches: true, specificity: chainSpecificity(chain) }
}

const selectorCache = new Map<string, ParsedSelectorList>()

export function parseSelectorCached(selector: string): ParsedSelectorList {
  let parsed = selectorCache.get(selector)
  if (!parsed) {
    parsed = parseSelectorList(selector)
    selectorCache.set(selector, parsed)
  }
  return parsed
}

/** 一条规则（可能是逗号列表）对某节点的命中结果：任一部分命中即命中，特异性取命中部分的最大值 */
export function matchRuleSelector(
  selector: string,
  nodeId: string,
  index: TreeIndex,
  ctx: MatchContext,
): MatchOutcome {
  const list = parseSelectorCached(selector)
  let best: MatchOutcome | null = null
  let firstFailure: MatchOutcome | null = null
  for (const chain of list.chains) {
    const outcome = matchChain(chain, nodeId, index, ctx)
    if (outcome.matches) {
      if (
        !best ||
        outcome.specificity[0] > best.specificity[0] ||
        (outcome.specificity[0] === best.specificity[0] && outcome.specificity[1] > best.specificity[1]) ||
        (outcome.specificity[0] === best.specificity[0] &&
          outcome.specificity[1] === best.specificity[1] &&
          outcome.specificity[2] > best.specificity[2])
      ) {
        best = outcome
      }
    } else if (!firstFailure) {
      firstFailure = outcome
    }
  }
  if (best) return best
  return firstFailure ?? { matches: false, specificity: selectorSpecificity(selector), reason: '选择器无法解析' }
}
