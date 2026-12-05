import { connectExercise } from '../src/exercise-sdk'

const session = connectExercise({ root: document.querySelector<HTMLElement>('#content')! })
const countdown = document.querySelector<HTMLSpanElement>('#countdown')!
const note = document.querySelector<HTMLParagraphElement>('#note')!
const statusLine = document.querySelector<HTMLParagraphElement>('#status-line')!
const reloadNow = document.querySelector<HTMLButtonElement>('#reload-now')!
const cancelReload = document.querySelector<HTMLButtonElement>('#cancel-reload')!

const mount = Number.parseInt(new URLSearchParams(window.location.search).get('mount') ?? '0', 10)
statusLine.textContent = mount > 0
  ? '当前状态：重载完成，已就绪（这是第 ' + mount + ' 次挂载）'
  : '当前状态：已就绪'

session.setStatus('ready')

let remaining = 4
let cancelled = false

const tick = window.setInterval(() => {
  if (cancelled) return
  remaining -= 1
  countdown.textContent = String(Math.max(0, remaining))
  if (remaining <= 0) {
    window.clearInterval(tick)
    note.textContent = '正在原位重载……'
    window.location.reload()
  }
}, 1000)

reloadNow.addEventListener('click', () => {
  cancelled = true
  window.clearInterval(tick)
  note.textContent = '正在原位重载……'
  window.location.reload()
})

cancelReload.addEventListener('click', () => {
  cancelled = true
  window.clearInterval(tick)
  note.textContent = '已取消本次自动重载。'
  countdown.textContent = '—'
})

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-exit]')) {
  button.addEventListener('click', () => {
    session.exit(button.dataset.exit === 'prev' ? 'prev' : 'next')
  })
}

window.addEventListener('pagehide', () => window.clearInterval(tick))
