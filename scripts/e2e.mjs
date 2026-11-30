/* 端到端冒烟：覆盖五个演示场景的关键断言。运行：node scripts/e2e.mjs */
import { chromium } from 'playwright'

const BASE = 'http://localhost:5173'
const results = []
function check(name, cond, extra = '') {
  results.push({ name, ok: !!cond, extra })
  console.log(`${cond ? '✅' : '❌'} ${name}${extra ? ' — ' + extra : ''}`)
}

async function waitFor(fn, timeout = 8000, label = '') {
  const start = Date.now()
  let last
  while (Date.now() - start < timeout) {
    try {
      last = await fn()
      if (last) return last
    } catch (e) {
      last = e.message
    }
    await new Promise((r) => setTimeout(r, 200))
  }
  throw new Error(`waitFor 超时：${label}（最后值：${last}）`)
}

const browser = await chromium.launch()
const page = await browser.newPage()
const errors = []
page.on('console', (m) => m.type() === 'error' && errors.push(m.text()))
page.on('pageerror', (e) => errors.push(String(e)))

async function goto(hash = '') {
  await page.goto(BASE + '/#' + hash)
  await page.waitForTimeout(300)
}

const themeCard = (name) => page.locator('article.theme-card', { hasText: name })
const tabBtn = (card, v) => card.locator('.switch button', { hasText: `v${v}` })
// 每个版本各有一个保存面板，未激活的用 v-show 隐藏；只取可见的那个
const visiblePanel = (card) => card.locator('.save-panel:visible')
const saveBtn = (card) => visiblePanel(card).getByRole('button')
// 只看可见保存面板里的状态徽章，避免命中卡片头部的「当前发布」标记
const statusBadge = (card) => visiblePanel(card).locator('.badge').first()

// ---------- 场景 1：下载中断 + 断点续存 ----------
await goto('/demo')
await page.getByRole('button', { name: '应用场景' }).first().click()
await goto('/')
const aqua = themeCard('AquaPro')
await saveBtn(aqua).click()
await waitFor(async () => /不完整/.test(await statusBadge(aqua).textContent().catch(() => '')), 8000, '中断后不完整')
check('中断后出现不完整标记', true, (await statusBadge(aqua).textContent()))

// 重试：已收到的图本地命中，补齐后完整
await saveBtn(aqua).click()
await waitFor(async () => /离线就绪|已可离线/.test(await statusBadge(aqua).textContent().catch(() => '')), 10000, '重试后就绪')
check('重试后离线就绪', true, (await statusBadge(aqua).textContent()))

// 验证 IndexedDB 里确实有 blob
const dbInfo = await page.evaluate(async () => {
  const db = await new Promise((res, rej) => {
    const r = indexedDB.open('laundry-offline-db')
    r.onsuccess = () => res(r.result)
    r.onerror = () => rej(r.error)
  })
  const count = await new Promise((res) => {
    const req = db.transaction('blobs').objectStore('blobs').count()
    req.onsuccess = () => res(req.result)
  })
  return { blobCount: count }
})
check('IndexedDB 已创建且 blob 已落盘', dbInfo.blobCount >= 3, `blobCount=${dbInfo.blobCount}`)

// ---------- 场景 2：v2 缺依赖，旧版保留，修复后补齐 ----------
const turbo = themeCard('TurboDry')
// 先完整保存 v1（turbo-pump 不属于 v1）
await tabBtn(turbo, 1).click()
await saveBtn(turbo).click()
await waitFor(async () => /离线就绪|已可离线/.test(await statusBadge(turbo).textContent().catch(() => '')), 10000, 'turbo v1 就绪')
// v2 保存：turbo-pump 默认缺失
await tabBtn(turbo, 2).click()
await saveBtn(turbo).click()
await waitFor(async () => /不完整/.test(await statusBadge(turbo).textContent().catch(() => '')), 10000, 'turbo v2 不完整')
const missingBox = await visiblePanel(turbo).locator('.missing-box').textContent().catch(() => '')
check('v2 明确列出失败文件 turbo-pump', /turbo-pump/.test(missingBox))
// v1 仍就绪
await tabBtn(turbo, 1).click()
check('缺依赖不影响已完整的旧版记录', /离线就绪|已可离线/.test((await statusBadge(turbo).textContent()) ?? ''))

// 修复后重试 v2，验证缓存命中
await goto('/demo')
await page.getByRole('button', { name: '全部恢复' }).click()
await goto('/')
const turbo2 = themeCard('TurboDry')
await tabBtn(turbo2, 2).click()
await saveBtn(turbo2).click()
await waitFor(async () => /离线就绪|已可离线/.test(await statusBadge(turbo2).textContent().catch(() => '')), 10000, '修复后 v2 就绪')
check('修复补齐后 v2 离线就绪', true, (await statusBadge(turbo2).textContent()))

// ---------- 场景 3：发布更新不换页，确认后换版并恢复位置（拆卡） ----------
const aqua2 = themeCard('AquaPro')
await tabBtn(aqua2, 2).click()
if (await saveBtn(aqua2).isVisible()) {
  await saveBtn(aqua2).click()
  await waitFor(async () => /离线就绪|已可离线/.test(await statusBadge(aqua2).textContent().catch(() => '')), 10000, 'aqua v2 就绪')
}
// 发布 v1（若已经是 v1 则按钮禁用，跳过）
const pubV1 = page.getByRole('button', { name: '发布 v1' }).first()
if (await pubV1.isEnabled().catch(() => false)) await pubV1.click()
await page.waitForTimeout(200)
await page.goto(BASE + '/#/read/aqua-pro')
await page.waitForTimeout(500)
await page.evaluate(() => {
  const el = document.querySelector('.scroll-area')
  const card = document.querySelectorAll('.guide-card')[1]
  el.scrollTop = card.offsetTop - el.offsetTop + 60
  el.dispatchEvent(new Event('scroll'))
})
await page.waitForTimeout(500)
const posBefore = await page.evaluate(() => localStorage.getItem('laundry-reader-presence'))
check('阅读心跳已写入', !!posBefore)

// 发布 v2，回到阅读页：应仍显示 v1 + 横幅
await goto('/')
await page.getByRole('button', { name: '发布 v2' }).first().click()
await page.waitForTimeout(200)
await page.goto(BASE + '/#/read/aqua-pro')
await page.waitForTimeout(500)
const banner = await page.locator('.update-banner').textContent().catch(() => '')
check('读到一半出现更新横幅且未自动换版', /同意切换到 v2/.test(banner))
const stillV1 = await page.locator('.reader-head .switch button.active').textContent()
check('当前仍钉在 v1', /v1/.test(stillV1), stillV1)

// 同意切换
await page.getByRole('button', { name: /同意切换/ }).click()
await waitFor(async () => /v2/.test((await page.locator('.reader-head .switch button.active').textContent()) ?? ''), 6000, '切到 v2')
check('确认后切到 v2', true)
const restore = await page.locator('.restore-note').textContent().catch(() => '')
check('换版后有位置恢复提示', /恢复|拆分|开头/.test(restore), restore)
const splitTag = await page.locator('.split-tag').count()
check('v2 中存在拆分卡标记', splitTag >= 1, `count=${splitTag}`)

// ---------- 场景 4：断网重开，已存可开、未存明说 ----------
await goto('/')
await page.getByRole('button', { name: '关掉网络' }).click()
await page.waitForTimeout(300)
await page.reload()
await page.waitForTimeout(600)
// 钉选停在 v2，但先验证已保存的 v1 在断网重开后可直接打开
await page.goto(BASE + '/#/read/aqua-pro')
await page.waitForTimeout(500)
await page.locator('.reader-head .switch button', { hasText: 'v1' }).click()
await page.waitForTimeout(500)
const offlineBadge = await page.locator('.badge.ok', { hasText: '本机离线资料' }).count()
check('断网重开后已保存版本可阅读', offlineBadge >= 1)
const imgCount = await page.locator('.guide-card img').count()
check('离线配图由 IndexedDB Blob 渲染', imgCount >= 2, `imgs=${imgCount}`)
// 构造一个未保存版本：通过存储层删掉 aqua v2 的正文记录（blob 保留，模拟该版本从没存过）
await page.evaluate(async () => {
  const mod = await import('/src/offline/store.ts')
  await mod.deleteRecordOnly('aqua-pro', 2)
})
// 在阅读页手动切到已删记录的 v2：应给出明确缺什么的错误卡，而不是白屏
await page.locator('.reader-head .switch button', { hasText: 'v2' }).click()
await page.waitForTimeout(500)
const unsavedErr = await page.locator('.error-card').textContent().catch(() => '')
const unsavedCards = await page.locator('.guide-card').count()
check(
  '断网打开未保存版本时明确提示缺什么',
  /从未保存|无法获取/.test(unsavedErr),
  `err="${unsavedErr.slice(0, 60)}" cards=${unsavedCards}`,
)
// 切回已保存的 v1 应立刻恢复可读
await page.locator('.reader-head .switch button', { hasText: 'v1' }).click()
await page.waitForTimeout(500)
check('切回已保存版本后恢复阅读', (await page.locator('.guide-card').count()) >= 1)

// ---------- 场景 5：清理预览、共用图保留、阅读保护 ----------
await page.getByRole('button', { name: '恢复网络' }).first().click()
await page.waitForTimeout(200)
await page.goto(BASE + '/#/storage')
await page.waitForTimeout(500)
const aquaGroup = page.locator('article.group-card', { hasText: 'AquaPro' }).first()
const previewText = await aquaGroup.locator('details summary').textContent()
check('清理预览显示释放量与保留数', /保留 \d+ 张共用图/.test(previewText), previewText)
await aquaGroup.locator('details').first().evaluate((d) => (d.open = true))
await page.waitForTimeout(200)
const retained = await aquaGroup.locator('.keep-title + ul').textContent().catch(() => '')
check('shared-safety 出现在保留列表', /shared-safety/.test(retained), retained)

// 阅读保护：打开一个实际存在的阅读页（aqua v1），再回存储页
await page.goto(BASE + '/#/read/aqua-pro')
await page.waitForTimeout(400)
await page.locator('.reader-head .switch button', { hasText: 'v1' }).click()
await page.waitForTimeout(400)
await page.goto(BASE + '/#/storage')
await waitFor(async () => (await page.locator('.badge.bad', { hasText: '正在阅读' }).count()) >= 1, 6000, '阅读标记')
check('正在阅读的分组有明确红点标记', true)

// 清理 Aqua v1，确认 shared-safety blob 仍在
await page.locator('article.group-card', { hasText: 'AquaPro' }).first().getByRole('button', { name: '清理这一组' }).click()
await page.waitForTimeout(300)
const forceBox = page.locator('.force-check input')
if (await forceBox.isVisible().catch(() => false)) await forceBox.check()
await page.getByRole('button', { name: /确认清理/ }).click()
await page.waitForTimeout(500)
const sharedStillThere = await page.evaluate(async () => {
  const db = await new Promise((res) => {
    const r = indexedDB.open('laundry-offline-db')
    r.onsuccess = () => res(r.result)
  })
  return new Promise((resolve) => {
    const req = db.transaction('blobs').objectStore('blobs').get('shared-safety')
    req.onsuccess = () => resolve(!!req.result)
  })
})
check('清理一组后共用配图 shared-safety 仍保留', sharedStillThere)

check('运行期间无未处理控制台错误', errors.length === 0, errors.join(' | '))

await browser.close()
const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} 通过`)
process.exit(failed.length ? 1 : 0)
