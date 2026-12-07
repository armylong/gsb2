/**
 * 端到端交互验证（不随构建运行: `node --experimental-strip-types tests/e2e.spec.ts`）。
 * 逐条对照需求 1-6 做真实浏览器断言。需 dev server 已启动。
 */
import { chromium, type Browser } from 'playwright'
import assert from 'node:assert/strict'

const URL = process.env.DIALOG_DEMO_URL ?? 'http://localhost:5174/'

let passed = 0
async function check(name: string, fn: () => void | Promise<void>) {
  await fn()
  passed += 1
  console.log(`  ✓ ${name}`)
}

async function main() {
  const browser: Browser = await chromium.launch()
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })

  /**
   * 通过 DOM click() 派发点击, 不触发 Playwright 的「滚入视图」。
   * 本测试要在页面滚到中部时打开对话框, 普通 .click() 会先把视口外的
   * 打开按钮滚回可视区, 污染阅读位置; 这里模拟真实「按钮本就在当前位置可点」的场景。
   */
  async function clickWithoutScroll(selector: string) {
    await page.$eval(selector, (el) => (el as HTMLElement).click())
  }

  await page.goto(URL)
  await page.waitForSelector('[data-app-root]')

  // ---------- 需求5 前置: 先把页面滚到一半 ----------
  await page.evaluate(() => window.scrollTo(0, 1400))
  const scrollBefore = await page.evaluate(() => window.scrollY)
  await check('页面可滚动且已滚到中部', () => assert.ok(scrollBefore > 1000))

  // ---------- 需求1: 页面打开主框 A ----------
  await clickWithoutScroll('[data-testid="open-order"]')
  await page.waitForSelector('[role="dialog"]')
  await check('主框 A 打开', async () =>
    assert.equal(await page.getByRole('dialog').count(), 1),
  )

  // ---------- 需求2: 页面主体 inert, 不能点也不能 Tab 进去 ----------
  await check('下层页面主体被 inert 隔离', async () => {
    assert.equal(await page.$eval('[data-app-root]', (el) => el.inert), true)
  })

  await check('打开后焦点进入主框首个输入栏', async () => {
    await page.waitForFunction(() => document.activeElement?.id === 'order-customer')
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'order-customer')
  })

  // ---------- 需求2: 主框录入文字 ----------
  await page.keyboard.type('测试客户张某某')
  await check('主框输入栏可录入文字', async () =>
    assert.equal(await page.inputValue('#order-customer'), '测试客户张某某'),
  )

  // ---------- 需求2: Tab 焦点圈 ----------
  let escaped = false
  for (let i = 0; i < 14; i++) {
    await page.keyboard.press('Tab')
    const inside = await page.evaluate(() => {
      const dlg = document.querySelector('[role="dialog"]')
      return !!dlg && dlg.contains(document.activeElement)
    })
    if (!inside) {
      escaped = true
      break
    }
  }
  await check('连续 Tab 焦点始终圈在主框内', () => assert.equal(escaped, false))

  for (let i = 0; i < 6; i++) await page.keyboard.press('Shift+Tab')
  await check('Shift+Tab 反向焦点圈同样有效', async () => {
    const inside = await page.evaluate(() => {
      const dlg = document.querySelector('[role="dialog"]')
      return !!dlg && dlg.contains(document.activeElement)
    })
    assert.equal(inside, true)
  })

  // ---------- 需求1: 主框打开子框 ----------
  await page.getByRole('button', { name: /打开模板选择器/ }).click()
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 2)
  await check('子框在主框之上打开（共两层）', async () =>
    assert.equal(await page.getByRole('dialog').count(), 2),
  )

  // ---------- 需求2: 只有最上层可交互, 主框被 inert ----------
  await check('子框打开后主框被 inert（点不进、Tab 不进）', async () => {
    await page.waitForFunction(() => {
      const panels = Array.from(document.querySelectorAll('[data-dialog-layer]'))
      return panels.length === 2 && panels[0].inert === true && panels[1].inert === false
    })
    const panels = await page.$$eval('[data-dialog-layer]', (els) =>
      els.map((el) => ({ id: (el as HTMLElement).dataset.dialogLayer, inert: (el as HTMLElement).inert })),
    )
    assert.equal(panels.length, 2)
    assert.equal(panels[0].inert, true)
    assert.equal(panels[1].inert, false)
  })

  await check('子框打开后焦点在子框搜索栏', async () => {
    await page.waitForFunction(() => document.activeElement?.id === 'tpl-search')
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'tpl-search')
  })

  await check('主框已录入文字未因子框开关丢失', async () =>
    assert.equal(await page.inputValue('#order-customer'), '测试客户张某某'),
  )

  // ---------- 需求4: 子框制造未保存改动 ----------
  await page.check('input[name="tpl"][value="gift"]')
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 3)
  await check('未保存改动时 Esc 弹出确认框（第三层）', async () =>
    assert.equal(await page.getByRole('dialog').count(), 3),
  )

  // ---------- 需求4: 连按 Esc 只处理当前这一次 ----------
  await page.keyboard.press('Escape')
  await page.keyboard.press('Escape')
  await page.waitForTimeout(200)
  await check('确认框打开期间连按 Esc 不穿透、不连关多层', async () => {
    const count = await page.getByRole('dialog').count()
    assert.ok(count >= 2, `期望至少还剩 2 层, 实际 ${count}`)
  })

  const keepBtn = page.getByRole('button', { name: '继续编辑' })
  if (await keepBtn.count()) await keepBtn.first().click()
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 2)
  await check('「继续编辑」回到子框且改动保留', async () =>
    assert.equal(
      await page.$eval('input[name="tpl"][value="gift"]', (el) => (el as HTMLInputElement).checked),
      true,
    ),
  )

  // ---------- 需求4: 放弃改动 ----------
  await page.keyboard.press('Escape')
  await page.waitForSelector('[role="dialog"]:has-text("有未保存的改动")')
  await page.getByRole('button', { name: '放弃改动并关闭' }).click()
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 1)
  await check('放弃后子框关闭', async () => {
    assert.equal(await page.getByRole('dialog').count(), 1)
  })

  // 子框 v-if 关闭后内容已卸载; 重开验证改动已回滚到打开时的快照
  await page.getByRole('button', { name: /打开模板选择器/ }).click()
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 2)
  await check('重开子框后之前的改动已回滚（gift 未选中）', async () => {
    assert.equal(
      await page.$eval('input[name="tpl"][value="gift"]', (el) => (el as HTMLInputElement).checked),
      false,
    )
  })
  await page.keyboard.press('Escape') // 无改动, 直接关
  try {
    await page.waitForFunction(
      () => document.querySelectorAll('[role="dialog"]').length === 1,
      { timeout: 3000 },
    )
  } catch {
    const diag = await page.evaluate(() => ({
      count: document.querySelectorAll('[role="dialog"]').length,
      titles: Array.from(document.querySelectorAll('[role="dialog"] h2')).map((h) => h.textContent),
      active: (document.activeElement as HTMLElement)?.id,
    }))
    console.log('诊断: Esc 未关闭, 当前状态 =', JSON.stringify(diag))
    throw new Error('重开后 Esc 未关闭子框')
  }

  // ---------- 需求3: 关闭子框焦点回到入口 ----------
  await check('关子框后焦点回到它的入口按钮', async () => {
    await page.waitForFunction(() =>
      /打开模板选择器/.test(document.activeElement?.textContent ?? ''),
    )
    const text = await page.evaluate(() => document.activeElement?.textContent?.trim())
    assert.match(text ?? '', /打开模板选择器/)
  })

  // ---------- 需求3: 入口随选项消失, 焦点落到表单内可操作位置 ----------
  await page.getByRole('button', { name: /打开模板选择器/ }).click()
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 2)
  await page.check('input[name="tpl"][value="none"]')
  await page.getByRole('button', { name: '应用模板' }).click()
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 1)
  await check('应用「不需要特殊要求」后入口被收掉', async () =>
    assert.equal(await page.getByRole('button', { name: /打开模板选择器/ }).count(), 0),
  )
  await check('入口消失后焦点落到备注栏（表单内仍可操作）', async () => {
    await page.waitForFunction(() => document.activeElement?.id === 'order-remark')
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'order-remark')
  })

  // ---------- 需求5: 两层开关后页面阅读位置保持 ----------
  // 浏览器在 overflow:hidden 锁定期间会把 window.scrollY 钳到 0, 这是浏览器行为;
  // 要保证的是滚动锁记录的阅读位置(状态栏同源数据)没丢, 以及全部关闭后能还原
  await check('两层开关期间滚动锁记录的阅读位置不变', async () => {
    const locked = await page.evaluate(() => {
      // 读状态栏展示的锁定 scrollY 文本
      const block = Array.from(document.querySelectorAll('.status-block h3')).find((h) =>
        h.textContent?.includes('页面阅读位置'),
      )
      const txt = block?.parentElement?.textContent ?? ''
      const m = txt.match(/(\d+)px/)
      return m ? Number(m[1]) : null
    })
    assert.equal(locked, scrollBefore)
  })

  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 0)
  await check('Esc 关闭最上层主框, 全部层清空', async () =>
    assert.equal(await page.getByRole('dialog').count(), 0),
  )
  await check('全部关闭后页面主体解除 inert', async () =>
    assert.equal(await page.$eval('[data-app-root]', (el) => el.inert), false),
  )
  await check('全部关闭后阅读位置仍保持', async () =>
    assert.equal(await page.evaluate(() => window.scrollY), scrollBefore),
  )

  // ---------- 需求3 另一条路径: 提示区强制开关复现入口消失 ----------
  await page.getByRole('checkbox').check()
  await clickWithoutScroll('[data-testid="open-order"]')
  await page.waitForSelector('[role="dialog"]')
  await page.getByRole('button', { name: /打开模板选择器/ }).click()
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 2)
  await page.getByRole('button', { name: '应用模板' }).click()
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 1)
  await check('提示区强制开关同样能收掉入口, 焦点落备注栏', async () => {
    assert.equal(await page.getByRole('button', { name: /打开模板选择器/ }).count(), 0)
    await page.waitForFunction(() => document.activeElement?.id === 'order-remark')
    assert.equal(await page.evaluate(() => document.activeElement?.id), 'order-remark')
  })
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 0)
  await page.getByRole('checkbox').uncheck()

  // ---------- 需求1: 同一页面另一个按钮打开结构不同的主框 B ----------
  await clickWithoutScroll('[data-testid="open-settings"]')
  await page.waitForSelector('[role="dialog"]:has-text("偏好设置")')
  await check('主框 B（长表单、结构不同）可独立打开', async () => {
    assert.equal(await page.getByRole('dialog').count(), 1)
    assert.ok(await page.getByText('这是结构完全不同的第二个主框').count())
  })

  // ---------- 需求5: 框体超高时内部可滚, 操作按钮始终可到达 ----------
  await check('主框 B 内容超高时框内 body 可滚动且 footer 在视口内', async () => {
    const state = await page.evaluate(() => {
      const body = document.querySelector('.dlg-body') as HTMLElement
      const footer = document.querySelector('.dlg-footer') as HTMLElement
      const fr = footer.getBoundingClientRect()
      return {
        bodyScrollable: body.scrollHeight > body.clientHeight,
        footerVisible: fr.top >= 0 && fr.bottom <= window.innerHeight,
      }
    })
    assert.equal(state.bodyScrollable, true)
    assert.equal(state.footerVisible, true)
  })

  await page.evaluate(() => {
    const body = document.querySelector('.dlg-body') as HTMLElement
    body.scrollTop = body.scrollHeight
  })
  await check('滚到框内底部后仍能点到操作按钮', async () => {
    await page.getByRole('button', { name: '保存设置' }).click({ timeout: 2000 })
    await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 0)
    assert.equal(await page.getByRole('dialog').count(), 0)
  })

  // ---------- 需求6: 提示区不抢焦点 ----------
  await check('演示提示区从不持有焦点（Tab 不会进入）', async () => {
    await clickWithoutScroll('[data-testid="open-order"]')
    await page.waitForSelector('[role="dialog"]')
    let hitPanel = false
    for (let i = 0; i < 10; i++) {
      await page.keyboard.press('Tab')
      if (await page.evaluate(() => !!document.activeElement?.closest('.status-panel'))) {
        hitPanel = true
        break
      }
    }
    assert.equal(hitPanel, false)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 0)
  })

  // ---------- 需求6: 提示区能看见打开了哪几层 ----------
  await check('提示区实时展示层栈与最上层标记', async () => {
    await clickWithoutScroll('[data-testid="open-order"]')
    await page.waitForSelector('[role="dialog"]')
    await page.getByRole('button', { name: /打开模板选择器/ }).click()
    await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 2)
    const items = await page.$$eval('.layer-list li', (els) =>
      els.map((el) => el.textContent?.replace(/\s+/g, ' ').trim()),
    )
    assert.equal(items.length, 2)
    assert.match(items[0] ?? '', /主框 A/)
    assert.match(items[1] ?? '', /子框/)
    assert.match(items[1] ?? '', /最上层/)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 1)
    await page.keyboard.press('Escape')
    await page.waitForFunction(() => document.querySelectorAll('[role="dialog"]').length === 0)
  })

  await browser.close()
  console.log(`\n全部 ${passed} 项断言通过`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
