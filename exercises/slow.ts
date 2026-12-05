import { connectExercise } from '../src/exercise-sdk'

const session = connectExercise({ root: document.querySelector<HTMLElement>('#content')! })
const statusLine = document.querySelector<HTMLParagraphElement>('#status-line')!

// The host bumps `mount` on every remount (including "retry in place").
// Mount 0 never becomes ready; later mounts do, so retry visibly recovers.
const mount = Number.parseInt(new URLSearchParams(window.location.search).get('mount') ?? '0', 10)
const willRecover = mount > 0

const readyTimer = window.setTimeout(() => {
  if (willRecover) {
    statusLine.textContent = '当前状态：重载后已就绪（这次会发送就绪信号）'
    session.setStatus('ready')
  } else {
    statusLine.textContent = '当前状态：仍在等待就绪信号（不会发送）'
  }
}, willRecover ? 1200 : 0)

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-exit]')) {
  button.addEventListener('click', () => {
    session.exit(button.dataset.exit === 'prev' ? 'prev' : 'next')
  })
}

window.addEventListener('pagehide', () => {
  window.clearTimeout(readyTimer)
})
