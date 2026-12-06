// 浏览器交互自查脚本（开发辅助，不属于应用产物）。
// 用 playwright-core 驱动系统 Google Chrome，验证关键交互并截图。
// 运行：node scripts/verify-ui.mjs （需要 dev server 在 127.0.0.1:5181）
import { chromium } from 'playwright-core'
import { readFileSync } from 'node:fs'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const URL = process.env.LAB_URL ?? 'http://127.0.0.1:5181/'
const SHOT_DIR = '/tmp/lab-shots'

const errors = []
const checks = []
function check(name, cond, extra = '') {
  checks.push({ name, ok: !!cond, extra })
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${name}${extra ? '  — ' + extra : ''}`)
}

const browser = await chromium.launch({
  executablePath: CHROME,
  headless: true,
  args: ['--no-first-run', '--no-default-browser-check', '--disable-gpu'],
})
const page = await browser.newPage({ viewport: { width: 1600, height: 1000 }, deviceScaleFactor: 1 })
page.on('console', (msg) => {
  if (msg.type() === 'error') errors.push(`console.error: ${msg.text()}`)
})
page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`))

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
const shot = async (name, full = false) => {
  await page.screenshot({ path: `${SHOT_DIR}/pw-${name}.png`, fullPage: full })
  console.log(`shot -> pw-${name}.png`)
}
const bodyText = () => page.locator('body').innerText()

try {
  await page.goto(URL, { waitUntil: 'networkidle' })
  await page.waitForSelector('canvas', { timeout: 10000 })
  await sleep(1200) // 等首帧绘制与 watchEffect
  await shot('01-default')
  check('默认页标题', (await bodyText()).includes('李萨如图 · 相位差实验台'))
  check('默认相位读数 +52.0°', (await bodyText()).includes('+52.0'))
  check('默认判定 CH2 超前', (await bodyText()).includes('CH2 先到峰 ⇒ CH2 超前'))

  // 键盘逐点：先点时间图设置探针，再按右键
  const timeCanvas = page.locator('.chart-card').first().locator('canvas')
  const box = await timeCanvas.boundingBox()
  await page.mouse.click(box.x + box.width * 0.35, box.y + box.height * 0.5)
  await sleep(200)
  const metaBefore = await page.locator('.scrub-meta').innerText()
  await page.keyboard.press('ArrowRight')
  await sleep(150)
  const metaAfter = await page.locator('.scrub-meta').innerText()
  check('右键逐点使样点号 +1', /#(\d+)/.exec(metaBefore)?.[1] !== /#(\d+)/.exec(metaAfter)?.[1] &&
    Number(/#(\d+)/.exec(metaAfter)?.[1]) === Number(/#(\d+)/.exec(metaBefore)?.[1]) + 1,
    `${metaBefore.replace(/\n/g, ' ')} => ${metaAfter.replace(/\n/g, ' ')}`)
  await page.keyboard.press('Shift+ArrowRight')
  await sleep(150)
  const metaShift = await page.locator('.scrub-meta').innerText()
  check('Shift+右键一次 10 点', Number(/#(\d+)/.exec(metaShift)?.[1]) === Number(/#(\d+)/.exec(metaAfter)?.[1]) + 10, metaShift.replace(/\n/g, ' '))

  // 样例二：粗采样跳刻度
  await page.getByRole('button', { name: /整圈附近跳刻度/ }).click()
  await sleep(700)
  await shot('02-tick')
  let t = await bodyText()
  check('tick 样例载入 Δφ=85', t.includes('+85.0'))
  check('tick 诊断含非整数分划', t.includes('不是整数'))
  check('tick 低可信标记', t.includes('偏低可信度'))
  const tickRows = await page.locator('.phase-card .data-table tbody tr').count()
  check('tick 峰对表有 3 行', tickRows === 3, `rows=${tickRows}`)

  // 样例三：不同频率 → 不适用
  await page.getByRole('button', { name: /不同频率/ }).click()
  await sleep(700)
  await shot('03-ratio')
  t = await bodyText()
  check('异频显示读数不适用', t.includes('相位差读数现在不能用') && t.includes('读数不适用'))
  check('异频说明频率不同', t.includes('频率不同'))
  check('异频显示漂移速度', t.includes('漂移速度'))
  check('异频识别 1:2 闭合周期', t.includes('f1:f2 = 1:2'))

  // 样例一：近直线
  await page.getByRole('button', { name: /接近一条直线/ }).click()
  await sleep(700)
  await shot('04-line')
  t = await bodyText()
  check('近直线样例 Δφ=6', t.includes('+6.0'))
  check('近直线截距法约 6°', /\|Δφ\| = 6\.\d°/.test(t) || t.includes('6.0°'))

  // 保存参照
  await page.locator('.btn-primary-mini').first().click()
  await sleep(300)
  check('参照列表出现 1 条', await page.locator('.ref-item').count() === 1)
  check('保存提示出现', (await bodyText()).includes('已保存「参照 1」'))

  // 锁定 XY 两轴当前刻度
  const axisRows = page.locator('.axis-row')
  await axisRows.nth(1).locator('button.capture').click() // xyX
  await sleep(150)
  await axisRows.nth(2).locator('button.capture').click() // xyY
  await sleep(150)
  check('XY X 轴进入锁定', await axisRows.nth(1).locator('.lock-fields').count() === 1)
  check('XY Y 轴进入锁定', await axisRows.nth(2).locator('.lock-fields').count() === 1)

  // 改变 CH1 振幅与偏置，使点超出锁定刻度
  const ch1Card = page.locator('.channel-card').first()
  const setRange = async (idx, value) => {
    await ch1Card.locator('input[type=range]').nth(idx).evaluate((el, v) => {
      const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set
      setter.call(el, String(v))
      el.dispatchEvent(new Event('input', { bubbles: true }))
    }, value)
    await sleep(120)
  }
  await setRange(0, 2.6) // 振幅
  await setRange(2, 0.7) // 直流偏移
  await sleep(500)
  await shot('05-ref-lock-overflow', true)
  await page.locator('.charts-grid .chart-card').nth(1).screenshot({ path: `${SHOT_DIR}/pw-xy-locked.png` })
  await page.locator('.charts-grid .chart-card').nth(0).screenshot({ path: `${SHOT_DIR}/pw-time-locked.png` })
  t = await bodyText()
  check('锁定后超范围计数提示', t.includes('点超出'))
  check('参照对比出现中心移动结论', t.includes('中心移动'))
  check('参照对比出现形状变化结论', t.includes('形状变化'))
  check('参照虚线仍在（ref-item 仍可见）', await page.locator('.ref-item').count() === 1)

  // 下载 JSON 并校验内容
  const [dl] = await Promise.all([
    page.waitForEvent('download', { timeout: 10000 }),
    page.getByRole('button', { name: /下载采样 JSON/ }).click(),
  ])
  const jsonPath = `${SHOT_DIR}/pw-export.json`
  await dl.saveAs(jsonPath)
  const payload = JSON.parse(readFileSync(jsonPath, 'utf8'))
  check('导出 JSON 样点数=201（line 预设 dt0.01/T2）', payload.samples.length === 201, `n=${payload.samples.length}`)
  check('导出含 CH1 新振幅 2.6', payload.parameters.channel1.amplitudeVolts === 2.6)
  check('导出含 CH1 新偏置 0.7', payload.parameters.channel1.dcOffsetVolts === 0.7)
  check('导出含参数与相位读数', !!payload.parameters.channel2 && typeof payload.phaseReading.idealDeltaPhiDegrees === 'number')
  check('导出样例含理想值字段', 'ch1IdealVolts' in payload.samples[0])

  // 下载 CSV
  const [dlCsv] = await Promise.all([
    page.waitForEvent('download', { timeout: 10000 }),
    page.getByRole('button', { name: /下载 CSV/ }).click(),
  ])
  await dlCsv.saveAs(`${SHOT_DIR}/pw-export.csv`)
  const csv = readFileSync(`${SHOT_DIR}/pw-export.csv`, 'utf8')
  check('CSV 表头与行数', csv.split('\n').length === 202 && csv.startsWith('index,t_s,'), `lines=${csv.split('\n').length}`)

  await sleep(300)
  await shot('06-final', true)
} catch (e) {
  console.error('SCRIPT ERROR', e)
  errors.push(`script: ${e.message}`)
} finally {
  await browser.close()
}

console.log('\n==== 自查结果 ====')
const failed = checks.filter((c) => !c.ok)
console.log(`检查 ${checks.length} 项，失败 ${failed.length} 项`)
if (errors.length) {
  console.log('--- 浏览器错误 ---')
  for (const e of errors) console.log(e)
} else {
  console.log('浏览器控制台无 error / pageerror')
}
process.exit(failed.length || errors.length ? 1 : 0)
