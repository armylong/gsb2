import { connectExercise } from '../src/exercise-sdk'

const session = connectExercise({ root: document.querySelector<HTMLElement>('#content')! })

const reveal = document.querySelector<HTMLButtonElement>('#reveal')!
const answer = document.querySelector<HTMLDivElement>('#answer')!
const options = document.querySelector<HTMLUListElement>('#options')!
const lateFigure = document.querySelector<HTMLButtonElement>('#late-figure')!
const figureSlot = document.querySelector<HTMLDivElement>('#figure-slot')!

let picked: string | null = null
let figureInserted = false
let figureTimer: number | null = null

options.addEventListener('click', (event) => {
  const option = (event.target as HTMLElement).closest<HTMLElement>('.ex__option')
  if (!option) return
  picked = option.dataset.key ?? null
  for (const item of options.querySelectorAll('.ex__option')) {
    item.classList.toggle('ex__option--picked', item === option)
  }
  if (!answer.hidden) renderAnswer()
})

function renderAnswer(): void {
  const title = answer.querySelector<HTMLHeadingElement>('.ex__answer-title')
  if (!title) return
  title.textContent = picked ? `参考答案：B（你选了 ${picked}）` : '参考答案：B'
  const b = options.querySelector<HTMLElement>('[data-key="B"]')
  b?.classList.toggle('ex__option--correct', picked !== null)
}

reveal.addEventListener('click', () => {
  const expanded = reveal.getAttribute('aria-expanded') === 'true'
  answer.hidden = expanded
  reveal.setAttribute('aria-expanded', String(!expanded))
  reveal.textContent = expanded ? '显示参考答案（会变长）' : '收起参考答案'
  if (expanded) {
    reveal.focus()
    return
  }
  renderAnswer()
  // Keep the reader oriented: bring the answer's first line into view inside
  // the frame, without touching the outer article scroll position.
  requestAnimationFrame(() => {
    answer.scrollIntoView({ block: 'nearest' })
    const title = answer.querySelector<HTMLHeadingElement>('.ex__answer-title')
    if (title) {
      title.tabIndex = -1
      title.focus({ preventScroll: true })
    }
  })
})

function buildFigure(): HTMLElement {
  const figure = document.createElement('figure')
  figure.className = 'ex__figure'
  figure.innerHTML = `
    <svg viewBox="0 0 520 200" role="img" aria-label="湿地调蓄洪水的示意图">
      <rect width="520" height="200" fill="#f8fafc" />
      <path d="M0 140 Q65 115 130 140 T260 140 T390 140 T520 140" fill="#bae6fd" opacity="0.7" />
      <path d="M0 162 Q65 140 130 162 T260 162 T390 162 T520 162" fill="#7dd3fc" opacity="0.6" />
      <g fill="#0f172a" font-family="sans-serif" font-size="13">
        <text x="24" y="30">丰水期：湿地吸水</text>
        <text x="24" y="52" fill="#0369a1">水位下降更平缓</text>
        <text x="360" y="30">枯水期：缓慢释放</text>
        <text x="360" y="52" fill="#0369a1">下游流量更稳定</text>
      </g>
      <g stroke="#0f172a" stroke-width="1.5" fill="none" opacity="0.45">
        <path d="M24 85 L150 85" />
        <path d="M24 95 L120 95" />
        <path d="M24 105 L140 105" />
      </g>
      <g fill="#166534" font-family="sans-serif" font-size="12">
        <text x="24" y="190">↑ 水被储存在土壤与植被中</text>
      </g>
    </svg>
    <figcaption>示意图：湿地在丰水期吸收雨水，在枯水期缓慢释放。</figcaption>
  `
  return figure
}

lateFigure.addEventListener('click', () => {
  if (figureInserted) return
  lateFigure.disabled = true
  lateFigure.textContent = '示意图加载中…'
  figureTimer = window.setTimeout(() => {
    figureTimer = null
    figureSlot.append(buildFigure())
    figureInserted = true
    lateFigure.textContent = '已插入示意图'
  }, 900)
})

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-exit]')) {
  button.addEventListener('click', () => {
    const direction = button.dataset.exit === 'prev' ? 'prev' : 'next'
    session.exit(direction)
  })
}

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault()
    session.exit('next')
  }
})

window.addEventListener('pagehide', () => {
  if (figureTimer !== null) window.clearTimeout(figureTimer)
})

// The page is interactive from here on; tell the host to drop its indicator.
session.setStatus('ready')
