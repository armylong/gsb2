import { connectExercise } from '../src/exercise-sdk'

const session = connectExercise({ root: document.querySelector<HTMLElement>('#content')! })

const reveal = document.querySelector<HTMLButtonElement>('#reveal')!
const answer = document.querySelector<HTMLDivElement>('#answer')!
const options = document.querySelector<HTMLUListElement>('#options')!
const prompt = document.querySelector<HTMLParagraphElement>('#prompt')!
const well = document.querySelectorAll<HTMLSpanElement>('#options .ex__option span:last-child')
const nextWord = document.querySelector<HTMLButtonElement>('#next-word')!
const note = document.querySelector<HTMLParagraphElement>('#note')!
const extra = document.querySelector<HTMLDivElement>('#extra')!

interface Round {
  bold: string
  question: string
  choices: string[]
  correct: string
  explain: string
}

const rounds: Round[] = [
  {
    bold: '谨慎',
    question: '哪一个词与“谨慎”最接近？',
    choices: ['勇敢', '周到细致', '随性', '沉默寡言'],
    correct: 'B',
    explain:
      '“谨慎”强调的是对外部风险的重视和行动上的小心。B 的“周到细致”最接近这一层。A 与 C 在语义上都有偏离，D 描述的是说话方式，与本题无关。',
  },
  {
    bold: '犹豫',
    question: '哪一个词与“犹豫”最接近？',
    choices: ['果断', '拿不定主意', '焦急', '厌倦'],
    correct: 'B',
    explain: '“犹豫”指难以做出决定，“拿不定主意”最贴近；其余三项分别指决断、情绪与态度。',
  },
  {
    bold: '简陋',
    question: '哪一个词与“简陋”最接近？',
    choices: ['寒酸', '干净', '宽敞', '温暖'],
    correct: 'A',
    explain: '“简陋”强调设施简单、不完备，“寒酸”最接近。干净、宽敞、温暖都不涉及“不完备”。',
  },
]

let roundIndex = 0
let picked: string | null = null

function renderRound(round: Round): void {
  const boldTarget = document.querySelector<HTMLElement>('.ex__lede b')
  if (boldTarget) boldTarget.textContent = round.bold
  prompt.textContent = round.question
  well.forEach((node, index) => {
    node.textContent = round.choices[index] ?? ''
  })
  for (const item of options.querySelectorAll('.ex__option')) {
    item.classList.remove('ex__option--picked', 'ex__option--correct')
  }
  answer.hidden = true
  reveal.setAttribute('aria-expanded', 'false')
  reveal.textContent = '显示答案'
  picked = null
}

options.addEventListener('click', (event) => {
  const option = (event.target as HTMLElement).closest<HTMLElement>('.ex__option')
  if (!option) return
  picked = option.dataset.key ?? null
  for (const item of options.querySelectorAll('.ex__option')) {
    item.classList.toggle('ex__option--picked', item === option)
  }
})

reveal.addEventListener('click', () => {
  const expanded = reveal.getAttribute('aria-expanded') === 'true'
  const round = rounds[roundIndex]!
  if (expanded) {
    answer.hidden = true
    reveal.setAttribute('aria-expanded', 'false')
    reveal.textContent = '显示答案'
    reveal.focus()
    return
  }
  const heading = answer.querySelector<HTMLHeadingElement>('.ex__answer-title')
  if (heading) {
    heading.textContent = picked
      ? `答案：${round.correct}（你选了 ${picked}）`
      : `答案：${round.correct}`
  }
  const body = answer.querySelector<HTMLParagraphElement>('p')
  if (body) body.textContent = round.explain
  answer.hidden = false
  reveal.setAttribute('aria-expanded', 'true')
  reveal.textContent = '收起答案'
  options
    .querySelector<HTMLElement>(`[data-key="${round.correct}"]`)
    ?.classList.toggle('ex__option--correct', picked !== null)
})

nextWord.addEventListener('click', () => {
  roundIndex = (roundIndex + 1) % rounds.length
  renderRound(rounds[roundIndex]!)
  // The hint block belongs to the first question only; removing it makes the
  // exercise noticeably shorter, so the host has to shrink its box.
  extra.hidden = roundIndex !== 0
  note.textContent =
    roundIndex === 0
      ? '提示：点击“换一题”会换成更短的题目，容器应当跟着缩回去，而下方的文章正文不应跳动。'
      : '换题完成：内容变短，容器会收缩；再换回第一题，容器会重新变高。'
  // Move focus somewhere sensible after content changes under the click.
  reveal.focus()
})

for (const button of document.querySelectorAll<HTMLButtonElement>('[data-exit]')) {
  button.addEventListener('click', () => {
    session.exit(button.dataset.exit === 'prev' ? 'prev' : 'next')
  })
}

window.addEventListener('keydown', (event) => {
  if (event.key === 'Escape') {
    event.preventDefault()
    session.exit('next')
  }
})

session.setStatus('ready')
