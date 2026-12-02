import type {
  ChainRow,
  LayerMeta,
  LayerStyle,
  LogEntry,
  ProbeLayerState,
  ProbeResult,
  AdjustProp,
} from './types'

export const ACCENT_HEX: Record<LayerMeta['accent'], string> = {
  indigo: '#4f46e5',
  rose: '#e11d48',
  emerald: '#059669',
  amber: '#d97706',
  sky: '#0284c7',
  violet: '#7c3aed',
  slate: '#475569',
}

/** 把可调整样式转成内联 CSS */
export function toCss(s: LayerStyle): Record<string, string> {
  const t = s.transform
  const transform = t.enabled
    ? `translate(${t.tx}px, ${t.ty}px) scale(${t.scale}) rotate(${t.rotate}deg)`
    : 'none'
  return {
    position: s.position,
    'z-index': s.zIndex === 'auto' ? 'auto' : String(s.zIndex),
    opacity: String(s.opacity),
    overflow: s.overflow,
    transform,
  }
}

export function formatTransform(s: LayerStyle): string {
  const t = s.transform
  if (!t.enabled) return 'none'
  const parts: string[] = []
  if (t.tx !== 0 || t.ty !== 0) parts.push(`translate(${t.tx}, ${t.ty}px)`)
  if (t.scale !== 1) parts.push(`scale(${t.scale})`)
  if (t.rotate !== 0) parts.push(`rotate(${t.rotate}deg)`)
  // 即使全部是默认值，只要开关打开，transform 也是非 none（照样新建层叠上下文）
  return parts.length ? parts.join(' ') : 'translate(0, 0)'
}

export function cloneStyle(s: LayerStyle): LayerStyle {
  return { ...s, transform: { ...s.transform } }
}

function num(v: string): number {
  const n = parseFloat(v)
  return Number.isFinite(n) ? n : 0
}

/** 判断一个计算样式节点是否创建层叠上下文，返回原因列表 */
export function contextReasons(cs: CSSStyleDeclaration, el: HTMLElement): string[] {
  const reasons: string[] = []
  const pos = cs.position
  const z = cs.zIndex
  if ((pos === 'absolute' || pos === 'relative') && z !== 'auto') {
    reasons.push(`定位 ${pos} + z-index:${z}`)
  }
  if (pos === 'fixed' || pos === 'sticky') {
    reasons.push(`position: ${pos}（定位元素自身形成层叠上下文）`)
  }
  if (num(cs.opacity) < 0.9999) reasons.push(`opacity: ${cs.opacity} < 1`)
  if (cs.transform !== 'none') reasons.push(`transform: ${shortTransform(cs.transform)}`)
  if (cs.isolation === 'isolate') reasons.push('isolation: isolate')
  if (cs.filter !== 'none') reasons.push(`filter: ${cs.filter}`)
  if (cs.mixBlendMode && cs.mixBlendMode !== 'normal') reasons.push(`mix-blend-mode: ${cs.mixBlendMode}`)
  if (cs.clipPath && cs.clipPath !== 'none') reasons.push(`clip-path: ${cs.clipPath}`)
  if (cs.willChange && cs.willChange !== 'auto') reasons.push(`will-change: ${cs.willChange}`)
  // flex / grid 子项且 z-index 非 auto，即使 position: static 也创建上下文
  if (z !== 'auto' && pos === 'static') {
    const p = el.parentElement
    if (p) {
      const pd = getComputedStyle(p).display
      if (pd === 'flex' || pd === 'inline-flex' || pd === 'grid' || pd === 'inline-grid') {
        reasons.push(`${pd} 容器的子项 + z-index:${z}`)
      }
    }
  }
  return reasons
}

function shortTransform(t: string): string {
  if (t.length > 42) return t.slice(0, 42) + '…'
  return t
}

/**
 * 从选中元素向外走到舞台根，生成每一层的遮挡相关属性。
 * 顺序：选中元素（最内）→ … → 演示舞台（最外）。
 */
export function analyzeChain(
  selected: HTMLElement,
  stage: HTMLElement,
  metaOf: (id: string) => LayerMeta | undefined,
): ChainRow[] {
  const rows: ChainRow[] = []
  let node: HTMLElement | null = selected
  const guard = new Set<HTMLElement>()
  while (node && !guard.has(node)) {
    guard.add(node)
    const id = node.getAttribute('data-el-id') ?? ''
    const isStage = node === stage || id === '__stage__'
    // 只把带 data-el-id 的注册样例层（含舞台）放进参照列表；
    // 纯布局包裹节点继续向上遍历，但不占一行，保证样例与列表一一对应
    if (id || isStage) {
      const meta = metaOf(id)
      const cs = getComputedStyle(node)
      const reasons = contextReasons(cs, node)
      const overflowUsed = cs.overflow
      rows.push({
        id: id || '__stage__',
        name: meta?.name ?? (isStage ? '演示舞台' : node.tagName.toLowerCase()),
        role: meta?.role ?? (isStage ? '层叠边界（isolation: isolate）' : ''),
        isStage,
        tag: node.tagName.toLowerCase(),
        position: cs.position,
        zIndex: cs.zIndex,
        opacity: cs.opacity,
        transform: cs.transform === 'none' ? 'none' : shortTransform(cs.transform),
        overflow: cs.overflow,
        overflowUsed,
        isolation: cs.isolation,
        createsContext: reasons.length > 0,
        contextReasons: reasons,
        clips: ['hidden', 'clip', 'auto', 'scroll'].includes(overflowUsed),
        el: node,
      })
    }
    if (node === stage) break
    node = node.parentElement
  }
  // 若 selected 不在 stage 内（兜底），把 stage 补到末尾
  if (!rows.some((r) => r.isStage) && stage) {
    const cs = getComputedStyle(stage)
    rows.push({
      id: '__stage__',
      name: '演示舞台',
      role: '层叠边界（isolation: isolate）',
      isStage: true,
      tag: stage.tagName.toLowerCase(),
      position: cs.position,
      zIndex: cs.zIndex,
      opacity: cs.opacity,
      transform: cs.transform,
      overflow: cs.overflow,
      overflowUsed: cs.overflow,
      isolation: cs.isolation,
      createsContext: true,
      contextReasons: ['isolation: isolate（演示隔离边界）'],
      clips: false,
      el: stage,
    })
  }
  return rows
}

function paddingBoxContains(el: HTMLElement, x: number, y: number): boolean {
  const r = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  const bl = num(cs.borderLeftWidth)
  const br = num(cs.borderRightWidth)
  const bt = num(cs.borderTopWidth)
  const bb = num(cs.borderBottomWidth)
  return (
    x >= r.left + bl - 0.5 &&
    x <= r.right - br + 0.5 &&
    y >= r.top + bt - 0.5 &&
    y <= r.bottom - bb + 0.5
  )
}

/** 找到把 el 挡住/裁掉的最近裁切祖先（在舞台范围内） */
function findClipper(
  el: HTMLElement,
  stage: HTMLElement,
  x: number,
  y: number,
  idOf: (n: HTMLElement) => string,
): { id: string; name: string } | null {
  let a = el.parentElement
  while (a) {
    const cs = getComputedStyle(a)
    if (['hidden', 'clip', 'auto', 'scroll'].includes(cs.overflow)) {
      if (!paddingBoxContains(a, x, y)) {
        return { id: idOf(a), name: a.getAttribute('data-el-name') ?? idOf(a) }
      }
    }
    if (a === stage) break
    a = a.parentElement
  }
  return null
}

export interface ProbeRegistry {
  meta: Map<string, LayerMeta>
}

/**
 * 在客户端坐标 (clientX, clientY) 做命中探测。
 * 全部基于事件时刻的 getBoundingClientRect / elementsFromPoint，
 * 所以页面滚动、容器滚动后坐标依然对得上。
 */
export function probeAt(
  stage: HTMLElement,
  clientX: number,
  clientY: number,
  metaOf: (id: string) => LayerMeta | undefined,
): ProbeResult {
  const stageRect = stage.getBoundingClientRect()
  const els = document.elementsFromPoint(clientX, clientY)

  // 命中列表 → 映射到最近的带 data-el-id 的样例层（去重，保序）
  const stack: { id: string; name: string }[] = []
  const hitOrder = new Map<string, number>()
  for (const h of els) {
    const host = (h as HTMLElement).closest?.('[data-el-id]') as HTMLElement | null
    if (!host || !stage.contains(host)) continue
    const id = host.getAttribute('data-el-id')!
    if (id === '__stage__') continue
    if (!hitOrder.has(id)) {
      hitOrder.set(id, stack.length)
      stack.push({ id, name: metaOf(id)?.name ?? id })
    }
  }

  // 探测点落在视口外（典型：样例还没滚动到可视区就做了自动判定）：
  // elementsFromPoint 此时为空，不能据此判胜负，返回 offscreen 让上层保持“观测中”
  const offscreen =
    clientX < 0 || clientY < 0 || clientX > window.innerWidth || clientY > window.innerHeight
  if (offscreen) {
    return {
      clientX,
      clientY,
      stageX: clientX - stageRect.left,
      stageY: clientY - stageRect.top,
      topId: null,
      topName: null,
      stack,
      states: [],
      summary: '检查点当前在可视区域之外 —— 滚动到该样例后会自动重新判定',
      offscreen: true,
    }
  }

  // 舞台内全部样例层的几何盒子
  const candidates = Array.from(stage.querySelectorAll<HTMLElement>('[data-el-id]')).filter(
    (n) => n.getAttribute('data-el-id') !== '__stage__',
  )

  const states: ProbeLayerState[] = []
  for (const el of candidates) {
    const id = el.getAttribute('data-el-id')!
    const meta = metaOf(id)
    const r = el.getBoundingClientRect()
    const rectContains =
      clientX >= r.left - 0.5 &&
      clientX <= r.right + 0.5 &&
      clientY >= r.top - 0.5 &&
      clientY <= r.bottom + 0.5
    const paintedOrder = hitOrder.has(id) ? hitOrder.get(id)! : null

    const base: ProbeLayerState = {
      id,
      name: meta?.name ?? id,
      accent: meta?.accent ?? 'slate',
      rectContains,
      paintedOrder,
      fate: 'none',
      detail: '',
    }

    if (paintedOrder === 0) {
      base.fate = 'top'
      base.detail = '该点实际绘制在最前面的就是它'
    } else if (paintedOrder !== null) {
      // elementsFromPoint 返回该点完整命中栈：它在栈里但不是第一个，
      // 说明它确实被前面的层盖住（叠在后面）
      base.fate = 'behind'
      const top = stack[0]
      base.blockerId = top?.id
      base.blockerName = top?.name
      base.detail = `它也在该点的命中栈中，但绘制顺序靠后，被「${top?.name ?? '?'}」压在下面`
    } else if (rectContains) {
      // 盒子覆盖该点，却没有被绘制命中 → 要么被裁切，要么被压在后面
      const clipper = findClipper(el, stage, clientX, clientY, (n) => n.getAttribute('data-el-id') ?? '?')
      if (clipper) {
        base.fate = 'clipped'
        base.clipperId = clipper.id
        base.clipperName = metaOf(clipper.id)?.name ?? clipper.name
        base.detail = `盒子延伸到了该点，但被「${base.clipperName}」的 overflow 裁切，像素没有画出来`
      } else if (stack[0]) {
        base.fate = 'behind'
        base.blockerId = stack[0].id
        base.blockerName = stack[0].name
        base.detail = `没有被裁切，但该点被「${stack[0].name}」完全盖住，按层叠顺序它输了`
      } else {
        base.fate = 'none'
        base.detail = '该点没有命中任何绘制层'
      }
    } else {
      base.fate = 'outside'
      base.detail = '它的盒子不经过这个点'
    }
    states.push(base)
  }

  const top = stack[0] ?? null
  const active = states.filter((s) => s.fate === 'top' || s.fate === 'behind' || s.fate === 'clipped' || s.fate === 'above')
  const clipped = active.filter((s) => s.fate === 'clipped')
  const behind = active.filter((s) => s.fate === 'behind' || s.fate === 'above')

  const parts: string[] = []
  parts.push(top ? `该点最前面是「${top.name}」` : '该点没有命中任何样例层')
  for (const c of clipped) parts.push(`「${c.name}」被「${c.clipperName}」裁切`)
  for (const b of behind) {
    if (b.fate === 'behind') parts.push(`「${b.name}」叠在「${b.blockerName}」后面`)
  }

  return {
    clientX,
    clientY,
    stageX: clientX - stageRect.left,
    stageY: clientY - stageRect.top,
    topId: top?.id ?? null,
    topName: top?.name ?? null,
    stack,
    states,
    summary: parts.join('；'),
  }
}

/** 读取某个锚点中心并探测，用于检查任务的自动判定 */
export function evaluateAnchor(
  stage: HTMLElement,
  anchor: string,
  metaOf: (id: string) => LayerMeta | undefined,
  expectTopId?: string,
): { pass: boolean | null; topId: string | null; topName: string | null; detail: string } {
  const anchorEl = stage.querySelector<HTMLElement>(`[data-anchor="${anchor}"]`)
  if (!anchorEl) {
    return { pass: null, topId: null, topName: null, detail: `找不到检查锚点 ${anchor}` }
  }
  const r = anchorEl.getBoundingClientRect()
  const x = r.left + r.width / 2
  const y = r.top + r.height / 2
  const res = probeAt(stage, x, y, metaOf)
  if (res.offscreen) {
    return { pass: null, topId: null, topName: null, detail: '检查点在可视区域外，滚动到该样例后自动判定' }
  }
  if (!expectTopId) {
    return { pass: null, topId: res.topId, topName: res.topName, detail: res.summary }
  }
  const pass = res.topId === expectTopId
  const expectName = metaOf(expectTopId)?.name ?? expectTopId
  return {
    pass,
    topId: res.topId,
    topName: res.topName,
    detail: pass
      ? `检查点最前正是「${res.topName}」，符合预期（${expectName} 盖住交叠区）`
      : `检查点最前是「${res.topName ?? '无'}」，预期应为「${expectName}」`,
  }
}

let logSeq = 1
export function makeLog(
  target: Pick<LayerMeta, 'id' | 'name'>,
  prop: AdjustProp,
  from: string,
  to: string,
  after: LayerStyle,
  chain: ChainRow[],
): LogEntry {
  const now = new Date()
  const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(
    now.getSeconds(),
  ).padStart(2, '0')}`

  const selfRow = chain.find((r) => r.id === target.id)
  // 最近的层叠上下文：从选中元素往外第一个 createsContext 的行
  const ctxRow = chain.find((r) => r.createsContext)
  const ctxName = ctxRow?.name ?? '根上下文'
  const trappedByAncestor = !!ctxRow && ctxRow.id !== target.id && ctxRow.id !== '__stage__' ? ctxRow : null

  let kind: LogEntry['kind'] = 'order'
  let title = ''
  let body = ''

  switch (prop) {
    case 'zIndex': {
      const staticNoZ = after.position === 'static'
      title = `z-index ${from} → ${to}`
      if (staticNoZ) {
        kind = 'none'
        body = `「${target.name}」当前是 position: static，z-index 不参与层叠排序（flex/grid 子项除外）。所以这次数字变化不会改变它所在的层——这也是“改层级数字没用”的常见原因之一。先把定位改成 relative/absolute 再试。`
      } else if (selfRow?.createsContext && selfRow.contextReasons.some((r) => r.startsWith('定位'))) {
        kind = 'context'
        body = `z-index 生效：定位元素 + z-index:${to} 让「${target.name}」自身建立了层叠上下文，它在父上下文「${ctxName}」里的层位就是 ${to}（数值越大越靠前，auto 按 0 级普通定位层处理）。`
      } else {
        kind = 'order'
        body = `在最近层叠上下文「${ctxName}」内部，「${target.name}」的排序键变为 z-index:${to}，会与同一上下文内的定位元素按数值比较。`
        if (trappedByAncestor) {
          body += ` 注意：「${trappedByAncestor.name}」本身是层叠上下文边界，「${target.name}」的 z-index 再大也被封装在它内部，对外只按「${trappedByAncestor.name}」自己的层位比较——改子层数字无法越过这层边界。`
        }
      }
      break
    }
    case 'position': {
      title = `定位 ${from} → ${to}`
      if (to === 'static') {
        kind = 'layout'
        body = `改为 static 后元素回到普通流：z-index:${after.zIndex} 对它失效（除非父级是 flex/grid），原本以它为包含块的绝对定位后代也会向上寻找包含块。`
      } else if (after.zIndex !== 'auto') {
        kind = 'order'
        body = `改为 ${to} 后，z-index:${after.zIndex} 开始生效，「${target.name}」按该数值参与「${ctxName}」内的层叠排序，并可能自身形成层叠上下文。`
      } else {
        kind = 'layout'
        body = `改为 ${to} 且 z-index 保持 auto：它成为定位元素、可以充当绝对定位子元素的包含块，但不会仅凭定位创建层叠上下文，层序仍按 DOM 顺序/普通规则处理。`
      }
      break
    }
    case 'opacity': {
      title = `透明度 ${from} → ${to}`
      if (after.opacity < 0.9999 && Number(from) >= 0.9999) {
        kind = 'context'
        body = `opacity 降到 ${to}（< 1）会让「${target.name}」**新建一个层叠上下文**：它内部所有元素的 z-index 被封装成一个整体，对外只按「${target.name}」自身的层位参与比较。视觉上只是半透明，层叠结构却已经变了。`
      } else if (after.opacity >= 0.9999 && Number(from) < 0.9999) {
        kind = 'context'
        body = `opacity 恢复到 1：由 opacity < 1 产生的层叠上下文消失（若该元素没有 transform / z-index 定位等其他创建条件），内部层序重新并入父上下文「${ctxName}」。`
      } else {
        kind = 'context'
        body = `透明度微调为 ${to}：元素仍处在 opacity<1 造成的层叠上下文之中，上下文边界没有新增或消失，变化的只是绘制透明度。`
      }
      break
    }
    case 'transform': {
      const wasNone = from === 'none'
      const nowNone = to === 'none'
      title = `变换 ${wasNone ? 'none' : from} → ${nowNone ? 'none' : to}`
      if (!nowNone) {
        kind = 'context'
        body = `transform 变为非 none（${to}）：即使只是 translate(0,0)，「${target.name}」也会新建层叠上下文，内部 z-index 被封装；同时变换后的渲染位置立即改变，交叠关系可能随之变化。`
      } else {
        kind = 'context'
        body = `transform 清除为 none：变换造成的层叠上下文消失，盒子回到布局位置，内部层序重新并入父上下文「${ctxName}」。`
      }
      break
    }
    case 'overflow': {
      title = `裁切 overflow: ${from} → ${to}`
      if (to === 'visible') {
        kind = 'clip'
        body = `overflow 改为 visible：裁切解除，超出容器 padding box 的后代（包括绝对定位浮层）会完整绘制；它们与外部元素的交叠改由层叠顺序决定。注意 overflow 本身从不创建层叠上下文。`
      } else {
        kind = 'clip'
        body = `overflow 改为 ${to}：「${target.name}」成为裁切容器，超出其 padding box 的后代会被裁掉（auto/scroll 还能滚动查看溢出部分）。这只影响“画不画得出来”，不改变 z-index 层序，也不创建层叠上下文。`
      }
      break
    }
  }

  return { id: logSeq++, time, targetId: target.id, targetName: target.name, prop, from, to, kind, title, body }
}

/** 步骤按钮直接改样式时，生成日志用的可读值 */
export function displayValue(prop: AdjustProp, style: LayerStyle): string {
  switch (prop) {
    case 'zIndex':
      return String(style.zIndex)
    case 'position':
      return style.position
    case 'opacity':
      return style.opacity.toFixed(2)
    case 'transform':
      return formatTransform(style)
    case 'overflow':
      return style.overflow
  }
}
