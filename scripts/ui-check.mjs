/* 浏览器端到端走查：CDP 驱动无头 Chrome，真实点击覆盖六条需求的交互，并截图/校验导出文件。
   运行：node scripts/ui-check.mjs（需要 dev server 在 127.0.0.1:5173）。 */
import { spawn } from 'node:child_process'
import { mkdirSync, readdirSync, readFileSync, existsSync } from 'node:fs'
import { writeFileSync } from 'node:fs'
import { setTimeout as sleep } from 'node:timers/promises'

const CHROME = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const PORT = 9333
const BROWSER_PORT = 9334
const PROFILE = '/tmp/dualclock-chrome-cdp'
const DL = '/tmp/dualclock-downloads'
const SHOTS = '/tmp/dualclock-shots'
mkdirSync(DL, { recursive: true })
mkdirSync(SHOTS, { recursive: true })

const chrome = spawn(
  CHROME,
  [
    '--headless=new',
    '--disable-gpu',
    `--remote-debugging-port=${PORT}`,
    `--user-data-dir=${PROFILE}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--hide-scrollbars',
    'about:blank',
  ],
  { stdio: 'ignore' },
)

const errors = []
const consoleErrors = []

async function cdpWsUrl(port, path = '/json/list') {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`http://127.0.0.1:${port}${path}`)
      const data = await r.json()
      const arr = Array.isArray(data) ? data : [data]
      const target = arr.find((t) => t.type === 'page') ?? arr[0]
      if (target?.webSocketDebuggerUrl) return target.webSocketDebuggerUrl
    } catch {
      /* retry */
    }
    await sleep(250)
  }
  throw new Error(`CDP endpoint on ${port} not ready`)
}

function connect(wsUrl) {
  const ws = new WebSocket(wsUrl)
  let nextId = 0
  const pending = new Map()
  const eventHandlers = []
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data)
    if (msg.id && pending.has(msg.id)) {
      const { resolve, reject } = pending.get(msg.id)
      pending.delete(msg.id)
      if (msg.error) reject(new Error(JSON.stringify(msg.error)))
      else resolve(msg.result)
    } else if (msg.method) {
      for (const h of eventHandlers) h(msg)
    }
  }
  return new Promise((resolve, reject) => {
    ws.onopen = () =>
      resolve({
        ws,
        send(method, params = {}) {
          const id = ++nextId
          return new Promise((res, rej) => {
            pending.set(id, { resolve: res, reject: rej })
            ws.send(JSON.stringify({ id, method, params }))
          })
        },
        onEvent(h) {
          eventHandlers.push(h)
        },
        close() {
          ws.close()
        },
      })
    ws.onerror = reject
  })
}

let cdp
let browserCdp
try {
  const pageWs = await cdpWsUrl(PORT)
  cdp = await connect(pageWs)
  cdp.onEvent((msg) => {
    if (msg.method === 'Runtime.exceptionThrown') {
      errors.push('exception: ' + JSON.stringify(msg.params.exceptionDetails?.exception?.description ?? msg.params.exceptionDetails?.text))
    }
    if (msg.method === 'Runtime.consoleAPICalled' && msg.params.type === 'error') {
      consoleErrors.push(msg.params.args.map((a) => a.value ?? a.description ?? '').join(' '))
    }
  })
  await cdp.send('Page.enable')
  await cdp.send('Runtime.enable')
  await cdp.send('Emulation.setDeviceMetricsOverride', { width: 1600, height: 1000, deviceScaleFactor: 1, mobile: false })

  // 浏览器级连接用于指定下载目录
  try {
    const ver = await (await fetch(`http://127.0.0.1:${PORT}/json/version`)).json()
    browserCdp = await connect(ver.webSocketDebuggerUrl)
    await browserCdp.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: DL, eventsEnabled: true })
  } catch (e) {
    console.log('(download behavior setup skipped:', e.message, ')')
  }

  await cdp.send('Page.navigate', { url: 'http://127.0.0.1:5173/' })
  const ready = await cdp
    .send('Runtime.evaluate', {
      expression: `new Promise((resolve)=>{ const t=setInterval(()=>{ if(window.__dualClock){clearInterval(t);resolve(true)} },100); setTimeout(()=>{clearInterval(t);resolve(false)},15000) })`,
      awaitPromise: true,
      returnByValue: true,
    })
    .then((r) => r.result.value)
  if (!ready) throw new Error('app hook not ready')
  await sleep(800)

  async function evalJs(expression, awaitPromise = false) {
    const r = await cdp.send('Runtime.evaluate', { expression, awaitPromise, returnByValue: true })
    if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description ?? r.exceptionDetails.text)
    return r.result.value
  }

  async function clickButton(text) {
    return evalJs(`(() => { const b=[...document.querySelectorAll('button')].find(x=>x.textContent.includes(${JSON.stringify(text)})); if(!b) return 'NOT_FOUND'; b.click(); return 'CLICKED' })()`)
  }

  async function shot(name, full = false) {
    const { data } = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: full })
    writeFileSync(`${SHOTS}/${name}.png`, Buffer.from(data, 'base64'))
    console.log('shot:', name)
  }

  const results = {}

  // 初始状态
  results.initial = await evalJs(`(() => { const {state,gapMap}=window.__dualClock; return {
    events: state.events.length, pairs: state.pairs.length, versions: state.versions.length,
    issues: document.querySelectorAll('.banner-crit').length,
    flagged: [...gapMap.value.values()].filter(g=>!g.withinTol).length,
    extrap: state.events.filter(e=>window.__dualClock.bundle.value.byEvent.get(e.id)?.kind==='extrap').length
  } })()`)
  console.log('initial:', JSON.stringify(results.initial))
  await evalJs('window.scrollTo(0,0)')
  await shot('ui-01-initial-top')

  // 需求 4a：先固定当前时间线
  results.pinClick = await clickButton('固定当前时间线')
  await sleep(500)
  results.afterPin = await evalJs(`(() => { const {state}=window.__dualClock; const s=state.snapshots[0];
    const lateA = state.events.find(e=>e.clock==='A' && e.reading>43000);
    return { snaps: state.snapshots.length, snapPairs: s?.pairs.length, posCount: Object.keys(s?.positions??{}).length,
      lateEventId: lateA?.id, pinnedLatePos: s?.positions[lateA?.id] } })()`)
  console.log('after pin:', JSON.stringify(results.afterPin))

  // 需求 4b：调整一处校准（钟A 12:00 +30s）
  results.shiftClick = await clickButton('钟 A 末次对时 +30s')
  await sleep(900)
  results.afterShift = await evalJs(`(() => { const {state,bundle,gapMap}=window.__dualClock; const s=state.snapshots[0];
    const lateA = state.events.find(e=>e.clock==='A' && e.reading>43000);
    const nowPos = bundle.value.byEvent.get(lateA.id).ref;
    return { versions: state.versions.length, activeSeq: state.versions.find(v=>v.id===state.activeVersionId)?.seq,
      flagged: [...gapMap.value.values()].filter(g=>!g.withinTol).length,
      manualKept: state.pairs.filter(p=>p.source==='manual').length,
      pinnedLatePos: s.positions[lateA.id], currentLatePos: nowPos,
      moved: Math.round((nowPos - s.positions[lateA.id])*10)/10,
      snapCards: document.querySelectorAll('.snap-card').length,
      overlayChecks: document.querySelectorAll('.overlay-row input[type=checkbox]').length } })()`)
  console.log('after shift:', JSON.stringify(results.afterShift))
  await evalJs('window.scrollTo(0,0)')
  await shot('ui-02-after-shift-full', true)

  // 需求 5：录入倒挂校准，弹窗应打开且标出冲突
  results.inversionClick = await clickButton('录入一组倒挂校准')
  await sleep(900)
  results.afterInversion = await evalJs(`(() => { const {state}=window.__dualClock;
    return { versions: state.versions.length, latestConsistent: state.versions.at(-1).consistent,
      inversionBanners: [...document.querySelectorAll('.banner-crit p')].map(p=>p.textContent.slice(0,60)),
      conflictCells: document.querySelectorAll('.conflict-cell').length,
      modalOpen: !!document.querySelector('.modal-backdrop'),
      versionRows: document.querySelectorAll('.version-item').length,
      compareRows: document.querySelectorAll('.modal tbody tr').length } })()`)
  console.log('after inversion:', JSON.stringify(results.afterInversion))
  await shot('ui-03-inversion-modal')
  // 弹窗里切换到上一版并截图
  await evalJs(`(() => { const sel=document.querySelector('.modal select'); sel.value=[...sel.options].find(o=>o.textContent.includes('v1'))?.value ?? sel.value; sel.dispatchEvent(new Event('change',{bubbles:true})); return true })()`)
  await sleep(500)
  await shot('ui-04-previous-version-compare')
  results.closeModal = await clickButton('完成')
  await sleep(400)

  // 需求 3：人工选择重复报多余信号的候选，验证挤掉提示
  results.pickDup = await evalJs(`(() => { const {state,actions}=window.__dualClock;
    const dup = state.events.find(e=>e.clock==='A' && e.sampleTag==='duplicate' && !state.pairs.some(p=>p.aId===e.id||p.bId===e.id));
    if(!dup) return null; actions.selectEvent(dup.id); return dup.id })()`)
  await sleep(500)
  results.candidateCount = await evalJs(`document.querySelectorAll('.candidate-item').length`)
  results.firstCandidate = await evalJs(`(() => { const b=document.querySelector('.candidate-item'); return b?.textContent.replace(/\\s+/g,' ').slice(0,160) })()`)
  await evalJs(`document.querySelector('.candidate-item').click()`)
  await sleep(600)
  results.afterManual = await evalJs(`(() => { const {state}=window.__dualClock;
    return { displacement: state.displacement?.message?.slice(0,120) ?? null,
      freed: state.displacement?.freedEventIds ?? [],
      manualPairs: state.pairs.filter(p=>p.source==='manual').length,
      candidateChosen: document.querySelectorAll('.candidate-item.chosen').length,
      displacementBanner: !!document.querySelector('.banner-crit') } })()`)
  console.log('after manual:', JSON.stringify(results.afterManual))
  await evalJs(`document.querySelector('section[aria-label="容差配对与人工核对"]').scrollIntoView({block:'start'})`)
  await sleep(400)
  await shot('ui-05-displacement-pairing')

  // 深色主题 + 主图
  await clickButton('深色')
  await sleep(500)
  await evalJs('window.scrollTo(0,0)')
  await sleep(300)
  await shot('ui-06-dark-chart')
  await clickButton('浅色')
  await sleep(300)

  // 需求 6：真实点击导出，检查下载文件
  const before = new Set(readdirSync(DL))
  results.exportEvents = await clickButton('导出事件 CSV')
  await sleep(1800)
  results.exportPairs = await clickButton('导出配对 CSV')
  await sleep(1500)
  const files = readdirSync(DL).filter((f) => !before.has(f) && !f.endsWith('.crdownload'))
  results.downloads = files
  const csvFile = files.find((f) => f.endsWith('.csv') && f.includes('事件'))
  if (csvFile && existsSync(`${DL}/${csvFile}`)) {
    const csv = readFileSync(`${DL}/${csvFile}`, 'utf8')
    results.csvChecks = {
      hasBom: csv.charCodeAt(0) === 0xfeff,
      dataLines: csv.split('\r\n').length - 1,
      hasUnpaired: csv.includes('未配对'),
      hasExtrap: csv.includes('范围外推'),
      hasVerifiedHeader: csv.includes('核对后事件时间'),
    }
  }
  console.log('downloads:', JSON.stringify(results.downloads))
  console.log('csvChecks:', JSON.stringify(results.csvChecks))

  // 固定线卡片截图
  await evalJs(`document.querySelector('.snap-grid')?.scrollIntoView({block:'center'})`)
  await sleep(500)
  await shot('ui-07-snapshot-cards')

  // 汇总断言
  const checks = [
    ['初始 43 事件', results.initial?.events === 43],
    ['初始 19 配对', results.initial?.pairs === 19],
    ['初始无冲突横幅', results.initial?.issues === 0],
    ['固定快照 1 条', results.afterPin?.snaps === 1],
    ['快照存档 43 位置', results.afterPin?.posCount === 43],
    ['+30s 后版本=2', results.afterShift?.versions === 2],
    ['+30s 后出现超容差配对', (results.afterShift?.flagged ?? 0) >= 5],
    ['老人工配对保留（初始为0，此步前无人工）', results.afterShift?.manualKept === 0],
    ['快照位置不随重绘改变', Math.abs(results.afterShift?.moved ?? 0) > 20],
    ['倒挂后版本=3 且最新版冲突', results.afterInversion?.versions === 3 && results.afterInversion?.latestConsistent === false],
    ['倒挂标出冲突单元格', (results.afterInversion?.conflictCells ?? 0) >= 2],
    ['版本对照弹窗打开且有 43 行对比', results.afterInversion?.modalOpen && results.afterInversion?.compareRows === 43],
    ['候选列表非空', (results.candidateCount ?? 0) >= 1],
    ['人工改配产生挤掉提示', !!results.afterManual?.displacement],
    ['人工配对数=1', results.afterManual?.manualPairs === 1],
    ['导出了 CSV 文件', (results.downloads ?? []).some((f) => f.includes('事件'))],
    ['事件 CSV 含未配对/外推/BOM', results.csvChecks?.hasBom && results.csvChecks?.hasUnpaired && results.csvChecks?.hasExtrap],
    ['事件 CSV 43 数据行', results.csvChecks?.dataLines === 43],
  ]
  let failed = 0
  console.log('\n===== UI CHECK =====')
  for (const [name, ok] of checks) {
    console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}`)
    if (!ok) failed++
  }
  if (errors.length) console.log('PAGE EXCEPTIONS:', errors)
  if (consoleErrors.length) console.log('CONSOLE ERRORS:', [...new Set(consoleErrors)].slice(0, 5))
  console.log(failed === 0 && errors.length === 0 ? '\nUI CHECK ALL PASSED' : `\n${failed} CHECKS FAILED; ${errors.length} exceptions`)
  cdp.close()
  browserCdp?.close()
  chrome.kill()
  process.exit(failed === 0 && errors.length === 0 ? 0 : 1)
} catch (e) {
  console.error('UI check crashed:', e)
  chrome.kill()
  process.exit(2)
}
