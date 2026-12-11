import './app.css'
import type { Manual, Manifest } from './types'

const app = document.getElementById('app') as HTMLElement
const live = document.getElementById('live') as HTMLElement
const totalProg = document.getElementById('total-prog') as HTMLElement

/** 状态播报（读屏 + 状态栏共用） */
export function announce(msg: string): void {
  live.textContent = ''
  requestAnimationFrame(() => {
    live.textContent = msg
  })
}

/* ---------- 检查状态：localStorage 持久化，换构建版本不丢 ---------- */

const storeKey = (manualId: string): string => `gsb2:check:${manualId}`

function loadState(manualId: string): Record<string, boolean> {
  try {
    return JSON.parse(localStorage.getItem(storeKey(manualId)) ?? '{}') as Record<string, boolean>
  } catch {
    return {}
  }
}

function saveState(manualId: string, state: Record<string, boolean>): void {
  try {
    localStorage.setItem(storeKey(manualId), JSON.stringify(state))
  } catch {
    /* 低配置设备 / 隐私模式下静默降级，页面仍可操作 */
  }
}

let allManuals: Manual[] = []

function updateTotal(): void {
  let done = 0
  let all = 0
  for (const m of allManuals) {
    const s = loadState(m.id)
    all += m.items.length
    done += m.items.filter((i) => s[i.id]).length
  }
  totalProg.textContent = `已检 ${done}/${all}`
}

/* ---------- 渲染 ---------- */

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

function renderManual(manual: Manual): HTMLElement {
  const state = loadState(manual.id)

  const section = el('section', 'manual')
  section.dataset.manual = manual.id

  const head = el('div', 'm-head')
  head.appendChild(el('h2', undefined, manual.title))
  const prog = el('span', 'prog')
  head.appendChild(prog)
  section.appendChild(head)
  section.appendChild(el('p', 'm-summary', manual.summary))

  const updateProg = (): void => {
    const done = manual.items.filter((i) => state[i.id]).length
    prog.textContent = `已检 ${done}/${manual.items.length}`
    prog.dataset.done = String(done === manual.items.length)
    updateTotal()
  }

  const list = el('ul', 'checks')
  for (const item of manual.items) {
    const li = el('li')
    const cb = document.createElement('input')
    cb.type = 'checkbox'
    cb.id = `cb-${manual.id}-${item.id}`
    cb.checked = Boolean(state[item.id])
    cb.addEventListener('change', () => {
      state[item.id] = cb.checked
      saveState(manual.id, state)
      updateProg()
    })
    const label = document.createElement('label')
    label.htmlFor = cb.id
    label.textContent = item.label
    li.append(cb, label)
    list.appendChild(li)
  }
  section.appendChild(list)

  const openBtn = el('button', 'open-diagram', `查看示意图（${manual.diagrams.map((d) => d.label).join(' / ')}）`)
  openBtn.type = 'button'
  openBtn.dataset.focusKey = `open:${manual.id}`
  openBtn.addEventListener('click', () => {
    // 图解程序为独立 chunk，点击后才发起请求，不做任何预加载
    void import('./diagram/viewer')
      .then(({ openDiagram }) => openDiagram({ manual, trigger: openBtn, announce }))
      .catch(() => {
        announce(`「${manual.title}」图解程序加载失败，请检查网络后重试`)
        openBtn.focus()
      })
  })
  section.appendChild(openBtn)

  updateProg()
  return section
}

/* ---------- 启动 ---------- */

async function boot(): Promise<void> {
  const res = await fetch('./manifest.json', { cache: 'no-cache' })
  if (!res.ok) throw new Error(`manifest ${res.status}`)
  const manifest = (await res.json()) as Manifest
  allManuals = manifest.manuals
  document.getElementById('build-ver')!.textContent = manifest.version
  app.textContent = ''
  for (const m of allManuals) app.appendChild(renderManual(m))
  updateTotal()
}

void boot().catch((err: unknown) => {
  app.textContent = ''
  app.appendChild(el('p', 'fatal', '检查表加载失败，请刷新重试。'))
  announce('检查表加载失败')
  console.error(err)
})
