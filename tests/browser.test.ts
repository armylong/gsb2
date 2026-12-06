// 无头浏览器验证：真实 Canvas 量字 + Vue 渲染 + 交互 + 剪贴板。
// 运行：先 npm run dev，再 npx tsx tests/browser.test.ts
import puppeteer from 'puppeteer-core'

const URL = process.env.PROOF_URL ?? 'http://localhost:5173'
const CHROME =
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'

let failures = 0
function assert(cond: unknown, msg: string): void {
  if (!cond) {
    failures++
    console.error(`✗ ${msg}`)
  } else {
    console.log(`✓ ${msg}`)
  }
}

async function setNarrowWidth(px: number): Promise<void> {
  const slider = await page.$('.col-narrow input[type=range]')
  await slider?.evaluate((el, v) => {
    const input = el as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, String(v))
    input.dispatchEvent(new Event('input', { bubbles: true }))
  }, px)
}

const browser = await puppeteer.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-sandbox', '--allow-file-access-from-files'],
})
const page = await browser.newPage()
await page.setViewport({ width: 1500, height: 1000 })
const consoleErrors: string[] = []
page.on('console', (m) => {
  if (m.type() === 'error') consoleErrors.push(m.text())
})
page.on('pageerror', (e) => consoleErrors.push(String(e)))

await page.goto(URL, { waitUntil: 'networkidle0' })

// ---------- 初始渲染 ----------
const colCount = await page.$$eval('.proof-col', (els) => els.length)
assert(colCount === 2, '渲染出两个校样栏')
const wideLines0 = await page.$$eval('.col-wide .proof-line', (els) => els.length)
const narrowLines0 = await page.$$eval('.col-narrow .proof-line', (els) => els.length)
assert(wideLines0 > 0 && narrowLines0 > 0, `两栏都有排版行（宽 ${wideLines0} / 窄 ${narrowLines0}）`)
assert(narrowLines0 > wideLines0, '小栏行数多于大栏')

// ---------- 软/硬连字符颜色区分 ----------
await page.$$eval('.sample-btn', (els) => {
  ;(els[1] as HTMLButtonElement).click()
})
await new Promise((r) => setTimeout(r, 200))
// 先把小栏拖到很窄，逼出硬/软两类断点
await setNarrowWidth(80)
await new Promise((r) => setTimeout(r, 300))
const softCount = await page.$$eval('.frag.hyp-soft', (els) => els.length)
const hardCount = await page.$$eval('.frag.hyp-hard', (els) => els.length)
assert(hardCount >= 2, `原文硬连字符断点可见（${hardCount} 处）`)
assert(softCount >= 1, `词表软连字符断点可见（${softCount} 处）`)

// ---------- 点词 → 检视面板显示断点来源 ----------
{
  const target = await page.$('.col-narrow .frag.hyp-soft')
  assert(!!target, '小栏中存在可点击的软断词片段')
  await target?.click()
}
await new Promise((r) => setTimeout(r, 200))
const inspectorText = await page.$eval('.inspector', (el) => el.textContent ?? '')
assert(inspectorText.includes('选中的词'), '点词后检视面板打开该词')
assert(inspectorText.includes('词表软断点'), '断点来源标为词表软断点')
assert(inspectorText.includes('在两栏中的位置'), '显示该词在两栏的行号')

// ---------- 样本 3：编号不可断，拖到极窄出现溢出标记 ----------
await page.$$eval('.sample-btn', (els) => {
  ;(els[2] as HTMLButtonElement).click()
})
await new Promise((r) => setTimeout(r, 200))
const slider = await page.$('.col-narrow input[type=range]')
if (slider) {
  const min = await slider.evaluate((el) => Number((el as HTMLInputElement).min))
  await setNarrowWidth(min)
}
await new Promise((r) => setTimeout(r, 300))
const overflowLines = await page.$$eval('.col-narrow .proof-line.is-overflow-line', (els) => els.length)
const overflowFlags = await page.$$eval('.overflow-flag', (els) => els.length)
assert(overflowLines >= 1 && overflowFlags >= 1, `无合法断点处有可见溢出状态（${overflowLines} 行）`)

// ---------- 样本 1：连续挪动两行 ----------
await page.$$eval('.sample-btn', (els) => {
  ;(els[0] as HTMLButtonElement).click()
})
await new Promise((r) => setTimeout(r, 200))
// 找 demonstration 在小栏占据的行数
const demoLines = await page.$$eval(
  '.col-narrow .proof-line',
  (els) =>
    els.filter((el) =>
      Array.from(el.querySelectorAll<HTMLElement>('.frag')).some((f) =>
        f.dataset.token !== '' &&
        (f.textContent ?? '').match(/dem|on|stra|tion/i),
      ),
    ).length,
)
assert(demoLines >= 2, `demonstration 折到多行（${demoLines} 行），需要连续挪动`)

// ---------- 第一个被挤下行的词卡片 ----------
const pushCard = await page.$eval('.push-card', (el) => el.textContent ?? '').catch(() => '')
assert(pushCard.includes('第一个被挤到下一行的词'), '对比卡片指出第一个被挤下行的词')
assert(/断点来源/.test(pushCard) || /大栏第/.test(pushCard), '卡片给出断点来源或行号对照')

// ---------- 复制还原：合成 copy 事件，验证组件拦截与原文还原 ----------
// 样本 2 含硬连字符；先拖窄逼出软/硬两类折行
await page.$$eval('.sample-btn', (els) => {
  ;(els[1] as HTMLButtonElement).click()
})
await new Promise((r) => setTimeout(r, 200))
await setNarrowWidth(95)
await new Promise((r) => setTimeout(r, 300))
const copied = await page.evaluate(() => {
  const root = document.querySelector('.col-narrow .proof-body') as HTMLElement
  const range = document.createRange()
  range.selectNodeContents(root)
  const sel = window.getSelection()!
  sel.removeAllRanges()
  sel.addRange(range)
  const dt = new DataTransfer()
  const ev = new ClipboardEvent('copy', { bubbles: true, cancelable: true, clipboardData: dt })
  root.dispatchEvent(ev)
  return dt.getData('text/plain')
})
assert(!copied.includes('-\n') && !copied.includes('-\r'), '剪贴板没有残留行尾连字符')
assert(copied.includes('well-known'), '原文硬连字符在复制结果中保留')
assert(copied.includes('editor-in-chief'), '复合硬连字符词完整还原')
assert(copied.includes('hyphenation'), '被软断开的词在复制结果中恢复完整拼写')
assert(!/­/.test(copied), '复制结果不含软连字符控制符')

// “复制原文”按钮也能产出还原文本（不依赖剪贴板权限时只校验不抛错）
const buttonOk = await page.$$eval('.col-narrow button.mini-btn', (els) => {
  const btn = Array.from(els).find((b) => b.textContent?.includes('复制原文')) as HTMLButtonElement
  btn.click()
  return true
})
assert(buttonOk, '复制原文按钮可点击')

// ---------- 行选择 → 源文字符区间 ----------
await page.$$eval('.col-wide .proof-line', (els) => {
  ;(els[1] ?? els[0]).dispatchEvent(new MouseEvent('click', { bubbles: true }))
})
await new Promise((r) => setTimeout(r, 200))
const lineCard = await page.$eval('.inspector', (el) => el.textContent ?? '')
assert(lineCard.includes('选中的行'), '选行后显示该行检视卡片')
assert(lineCard.includes('源文'), '卡片列出本行使用的源文字符区间')

// ---------- 从源文点词 → 两栏高亮与检视联动 ----------
await page.$$eval('.sample-btn', (els) => {
  ;(els[0] as HTMLButtonElement).click()
})
await new Promise((r) => setTimeout(r, 200))
// 选一个字典里有断点的词，确保后续自定义操作有目标
const wordBox = await page.evaluate(() => {
  const words = Array.from(document.querySelectorAll<HTMLElement>('.editor-overlay .src-word'))
  const w = words.find((x) => x.textContent === 'demonstration') ?? words[0]
  const r = w.getBoundingClientRect()
  return { x: r.left + r.width / 2, y: r.top + r.height / 2 }
})
assert(!!wordBox, '源文渲染出可点的词')
// 走真实路径：click-catch 层接收坐标点击，再按 Range 探测命中词
await page.mouse.click(wordBox.x, wordBox.y)
await new Promise((r) => setTimeout(r, 200))
const selectedInProof = await page.$$eval('.frag.is-selected', (els) => els.length)
assert(selectedInProof >= 1, `源文点词后两栏校样同步高亮（${selectedInProof} 处）`)
const inspectorWord = await page.$eval('.inspector .word-text', (el) => el.textContent ?? '')
assert(inspectorWord.length > 2, '检视面板显示该词')

// ---------- 单次出现自定义断点，同形词其他出现不受影响 ----------
{
  // 打开第二个 demonstration（同形词），先记录兄弟出现数
  const sibButtons = await page.$$('.sib-list .link-btn')
  assert(sibButtons.length >= 3, `同形词列出全部出现（${sibButtons.length} 个）`)
  // 在自定义输入框加一个新断点 index=7（词表断点是 3/5/9，7 是全新位置）
  await page.$$eval('.add-row input', (els) => {
    const input = els[0] as HTMLInputElement
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
    setter.call(input, '7')
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('加断点'),
    ) as HTMLButtonElement
    btn.click()
  })
  await new Promise((r) => setTimeout(r, 200))
  const inspector = await page.$eval('.inspector', (el) => el.textContent ?? '')
  assert(inspector.includes('本次出现自定义'), '新断点来源标为本次出现自定义')
  const sibText = await page.$$eval('.sib-list .link-btn', (els) =>
    els.map((e) => e.textContent ?? ''),
  )
  const untouched = sibText.filter((t) => t.includes('走原规则'))
  assert(untouched.length >= 2, `同形词其他出现仍走原规则（${untouched.length} 个）`)
  // 恢复按钮可用
  const hasReset = await page.evaluate(() =>
    Array.from(document.querySelectorAll('button')).some((b) =>
      b.textContent?.includes('恢复词表'),
    ),
  )
  assert(hasReset, '可一键恢复该出现的原规则')
}

// ---------- 字号变化后重新排版，临界宽度更新 ----------
const critBefore = await page.$eval('.col-wide .hint b', (el) => el.textContent)
const fsSlider = await page.$('.top-controls input[type=range]')
await fsSlider?.evaluate((el) => {
  const input = el as HTMLInputElement
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
  setter.call(input, '24')
  input.dispatchEvent(new Event('input', { bubbles: true }))
})
await new Promise((r) => setTimeout(r, 300))
const critAfter = await page.$eval('.col-wide .hint b', (el) => el.textContent)
assert(critBefore !== critAfter, `字号变化后临界宽度重算（${critBefore} → ${critAfter}）`)
const bodyFont = await page.$eval('.col-wide .proof-body', (el) =>
  getComputedStyle(el).fontSize,
)
assert(bodyFont === '24px', '校样实际字号变为 24px')

// ---------- 控制台无报错 ----------
assert(consoleErrors.length === 0, `浏览器控制台无报错（${consoleErrors.join(' | ')}）`)

await browser.close()
if (failures > 0) {
  console.error(`\n${failures} 项验证失败`)
  process.exit(1)
}
console.log('\n浏览器验证全部通过')
