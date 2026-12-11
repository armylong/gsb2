import type { DiagramRef, Manual } from '../types'

export interface OpenDiagramOptions {
  manual: Manual
  /** 本次打开图解的触发元素；关闭或加载失败时焦点回到这里 */
  trigger: HTMLElement
  announce: (msg: string) => void
}

/**
 * 会话令牌：每次打开 / 切换视图 / 关闭都会让此前所有未完成的
 * 异步回调（图片 onload、动态 import 等）失效，防止旧图加载完成
 * 后把焦点、已选项或按键响应带回已关闭的图解。
 */
class Session {
  private alive = true
  private op = 0
  /** 每开始一次新的异步操作（切换视图）就递增 */
  nextOp(): number {
    return ++this.op
  }
  /** 回调触发时校验：会话已关闭，或期间又有新操作，即为过期 */
  stale(op: number): boolean {
    return !this.alive || op !== this.op
  }
  close(): void {
    this.alive = false
  }
}

let active: { session: Session; dispose: () => void } | null = null

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag)
  if (className) node.className = className
  if (text !== undefined) node.textContent = text
  return node
}

export function openDiagram({ manual, trigger, announce }: OpenDiagramOptions): void {
  // 打开新图解前让旧图解彻底退场（令牌失效 + 移除 DOM + 解绑按键）
  if (active) {
    active.session.close()
    active.dispose()
    active = null
  }

  const session = new Session()
  const views: DiagramRef[] = manual.diagrams
  if (views.length === 0) {
    announce(`「${manual.title}」暂无示意图`)
    trigger.focus()
    return
  }

  /* ---------- DOM ---------- */

  const panel = el('div', 'diagram-panel')
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', `${manual.title} 示意图`)

  const head = el('div', 'dp-head')
  const titleEl = el('strong', 'dp-title')
  const tabList = el('div', 'dp-tabs')
  tabList.setAttribute('role', 'tablist')
  const closeBtn = el('button', 'dp-close', '关闭 Esc')
  closeBtn.type = 'button'
  head.append(titleEl, tabList, closeBtn)

  const body = el('div', 'dp-body')
  const canvas = el('div', 'dp-canvas')
  canvas.tabIndex = -1
  // 图盒先按图纸宽高比占位，图加载完成前后布局不移动（CLS 防护）
  const imgBox = el('div', 'dp-imgbox')
  const skeleton = el('div', 'dp-skeleton', '示意图加载中…')
  const img = new Image()
  img.decoding = 'async'
  img.draggable = false
  img.hidden = true
  imgBox.append(skeleton, img)
  const statusEl = el('p', 'dp-status')
  statusEl.setAttribute('role', 'status')
  const hint = el('p', 'dp-hint', '← / → 或 1 / 2 切换柜门、走线 · Esc 关闭并返回检查表')
  canvas.append(imgBox, statusEl, hint)
  body.appendChild(canvas)
  panel.append(head, body)

  /* ---------- 视图切换 ---------- */

  let current = 0
  const tabs: HTMLButtonElement[] = views.map((d, i) => {
    const tab = el('button', 'dp-tab', d.label)
    tab.type = 'button'
    tab.setAttribute('role', 'tab')
    tab.addEventListener('click', () => showView(i))
    tabList.appendChild(tab)
    return tab
  })

  function showView(index: number): void {
    current = index
    const op = session.nextOp() // 此前未完成的加载全部作废
    const d = views[index]

    tabs.forEach((t, i) => t.setAttribute('aria-selected', String(i === index)))
    titleEl.textContent = `${d.label} — ${manual.title}`
    img.alt = `${manual.title}${d.label}`
    imgBox.style.aspectRatio = `${d.width} / ${d.height}` // 预留盒，换图不抖动
    img.hidden = true
    skeleton.hidden = false
    statusEl.textContent = '示意图加载中…'

    img.onload = () => {
      if (session.stale(op)) return // 过期回调：不改 DOM、不动焦点
      img.hidden = false
      skeleton.hidden = true
      statusEl.textContent = `${d.label} · ${d.width}×${d.height}`
    }
    img.onerror = () => {
      if (session.stale(op)) return
      fail(`「${manual.title}」${d.label}加载失败，已返回检查表`)
    }
    img.width = d.width
    img.height = d.height
    img.src = d.src

    // 命中缓存时同步完成，直接揭示（同一 op 内，安全）
    if (img.complete && img.naturalWidth > 0) {
      img.hidden = false
      skeleton.hidden = true
      statusEl.textContent = `${d.label} · ${d.width}×${d.height}`
    }
  }

  /* ---------- 关闭 / 失败：焦点回到本次触发位置 ---------- */

  function restoreFocus(): void {
    const fallback = document.getElementById('app')
    const target = trigger.isConnected ? trigger : fallback
    target?.focus()
  }

  function dispose(): void {
    session.close() // 令牌失效：之后任何迟到回调都是空操作
    document.removeEventListener('keydown', onKey, true)
    panel.remove()
  }

  function finish(msg: string): void {
    if (active?.session === session) active = null
    dispose()
    announce(msg)
    restoreFocus()
  }

  function fail(msg: string): void {
    finish(msg)
  }

  /* ---------- 键盘 ---------- */

  function onKey(ev: KeyboardEvent): void {
    if (session.stale(session['op'] as never)) return
    if (ev.key === 'Escape') {
      ev.preventDefault()
      finish(`已关闭「${manual.title}」示意图`)
      return
    }
    // 方向键 / 数字键只在焦点位于面板内时生效，不劫持列表页按键
    if (!panel.contains(document.activeElement)) return
    if (ev.key === 'ArrowRight' || ev.key === 'ArrowDown') {
      ev.preventDefault()
      showView((current + 1) % views.length)
    } else if (ev.key === 'ArrowLeft' || ev.key === 'ArrowUp') {
      ev.preventDefault()
      showView((current - 1 + views.length) % views.length)
    } else if (ev.key === '1' || ev.key === '2') {
      const i = Number(ev.key) - 1
      if (i < views.length) {
        ev.preventDefault()
        showView(i)
      }
    }
  }
  document.addEventListener('keydown', onKey, true)
  closeBtn.addEventListener('click', () => finish(`已关闭「${manual.title}」示意图`))

  /* ---------- 挂载 ---------- */

  document.body.appendChild(panel)
  active = { session, dispose }
  showView(0)
  canvas.focus() // 焦点进入面板，方向键立即可用；主页面保持可操作
  announce(`已打开「${manual.title}」示意图`)
}
