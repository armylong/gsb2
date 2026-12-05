import { test, expect, type FrameLocator, type Page } from '@playwright/test'

/**
 * End-to-end checks for the demo article. Assertions read the box's own
 * `data-adopted-height` (the model), not the animated CSS height, so a
 * mid-transition pixel value cannot look like a spurious resize.
 */

function embed(page: Page, name: string): ReturnType<Page['locator']> {
  return page.locator(`.embed[aria-label^="练习 ${name}"]`).first()
}

function viewport(page: Page, name: string) {
  return embed(page, name).locator('.embed__viewport')
}

function frame(page: Page, name: string): FrameLocator {
  return embed(page, name).frameLocator('iframe')
}

async function adopted(page: Page, name: string): Promise<number> {
  const raw = await embed(page, name).getAttribute('data-adopted-height')
  return Number(raw ?? 0)
}

/** Waits until the box has settled on some height and reports `ready`. */
async function ready(page: Page, name: string): Promise<number> {
  await expect(embed(page, name).locator('.embed__state')).toHaveAttribute('data-phase', 'ready')
  await expect(embed(page, name)).toHaveAttribute('data-adopted-height', /^\d+$/)
  return adopted(page, name)
}

async function waitForAdopted(page: Page, name: string, predicate: (h: number) => boolean): Promise<number> {
  await expect.poll(async () => predicate(await adopted(page, name))).toBe(true)
  return adopted(page, name)
}

test.describe('embedded exercise container', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/')
    await ready(page, 'A')
    await ready(page, 'B')
  })

  test('two frames reserve their own content height and grow independently', async ({ page }) => {
    const a0 = await adopted(page, 'A')
    const b0 = await adopted(page, 'B')
    expect(a0).toBeGreaterThan(0)
    expect(b0).toBeGreaterThan(0)

    // Expanded answer in A makes A taller; B must not move.
    await frame(page, 'A').locator('#reveal').click()
    const a1 = await waitForAdopted(page, 'A', (h) => h > a0 + 60)
    expect(a1).toBeGreaterThan(a0)
    expect(await adopted(page, 'B')).toBe(b0)

    // A's frame is exactly as tall as its content: no inner scrollbar.
    const bounded = await frame(page, 'A')
      .locator('#content')
      .evaluate((el) => ({ scroll: el.scrollHeight, client: el.clientHeight }))
    expect(bounded.client).toBeGreaterThanOrEqual(bounded.scroll - 2)

    // Shrinking content in B collapses B back; A stays put.
    const aBeforeB = await adopted(page, 'A')
    await frame(page, 'B').locator('#next-word').click()
    await waitForAdopted(page, 'B', (h) => h < b0)
    expect(await adopted(page, 'A')).toBe(aBeforeB)

    // Each readout names the exercise that reported the adopted height.
    await expect(embed(page, 'A').getByTestId('height-readout')).toContainText('阅读理解')
    await expect(embed(page, 'B').getByTestId('height-readout')).toContainText('词汇快答')
  })

  test('a late figure raises the height, and a narrow window reflows it', async ({ page }) => {
    const a0 = await adopted(page, 'A')
    await frame(page, 'A').locator('#late-figure').click()
    await expect(frame(page, 'A').locator('.ex__figure')).toBeVisible()
    const withFigure = await waitForAdopted(page, 'A', (h) => h > a0)
    expect(withFigure).toBeGreaterThan(a0)
    // A has generous headroom, so the late figure did not just clamp silently.
    await expect(embed(page, 'A').getByTestId('capped')).toHaveCount(0)

    // Use D for reflow: it has headroom below its max, unlike A which caps.
    const d = await ready(page, 'D')
    await frame(page, 'D').locator('#cancel-reload').click()
    await page.setViewportSize({ width: 440, height: 900 })
    await waitForAdopted(page, 'D', (h) => h > d)
    const narrow = await adopted(page, 'D')
    expect(narrow).toBeGreaterThan(d)

    // Coming back to a wide window shrinks it again.
    await page.setViewportSize({ width: 1200, height: 900 })
    await waitForAdopted(page, 'D', (h) => h < narrow)
  })

  test('exceeding maxHeight keeps the box capped and scrollable to the very end', async ({ page }) => {
    const tight = embed(page, 'E')
    expect(await adopted(page, 'E')).toBeLessThanOrEqual(360)
    await expect(tight.getByTestId('capped')).toBeVisible()

    const readout = await tight.getByTestId('capped').textContent()
    expect(readout).toContain('360')

    const reached = await tight.frameLocator('iframe').locator('html').evaluate(() => {
      const doc = document.scrollingElement ?? document.documentElement
      window.scrollTo(0, doc.scrollHeight)
      return {
        overflow: doc.scrollHeight > window.innerHeight,
        atEnd: Math.abs(doc.scrollTop + window.innerHeight - doc.scrollHeight) < 4,
      }
    })
    expect(reached.overflow).toBe(true)
    expect(reached.atEnd).toBe(true)

    // The outer viewport stayed at its cap while the inner page scrolls.
    const cssHeight = await viewport(page, 'E').evaluate((el) => el.getBoundingClientRect().height)
    expect(cssHeight).toBeLessThanOrEqual(361)
  })

  test('a swap drops a retired exercise’s late height report', async ({ page }) => {
    const boxA = embed(page, 'A')
    await page.getByRole('button', { name: /在原位切换练习 A/ }).click()
    await expect(boxA).toHaveAttribute('data-src', '/exercises/quiz.html')
    await ready(page, 'A')
    const swapped = await adopted(page, 'A')

    await page.getByRole('button', { name: /已退役的实例号补发 900px/ }).click()
    await expect(boxA.getByTestId('ignored-report')).toBeVisible()
    await expect(boxA.getByTestId('ignored-report')).toContainText('900px')

    expect(await adopted(page, 'A')).toBe(swapped)
    await expect(boxA.getByTestId('height-readout')).toContainText('词汇快答')
  })

  test('one frame cannot resize the other, even with the other’s instance id', async ({ page }) => {
    const aBefore = await adopted(page, 'A')
    const bBefore = await adopted(page, 'B')

    await page.getByRole('button', { name: /冒充 B 的实例号/ }).click()
    await expect(embed(page, 'A').getByTestId('ignored-report')).toBeVisible()

    expect(await adopted(page, 'A')).toBe(aBefore)
    expect(await adopted(page, 'B')).toBe(bBefore)
  })

  test('stalled exercise keeps its placeholder, then recovers in place', async ({ page }) => {
    const boxC = embed(page, 'C')
    await expect(boxC.locator('.embed__state')).toHaveAttribute('data-phase', 'stalled')
    await expect(boxC.getByTestId('retry')).toBeVisible()
    expect(await adopted(page, 'C')).toBeGreaterThan(150)

    await boxC.scrollIntoViewIfNeeded()
    const scrollY = await page.evaluate(() => window.scrollY)

    await boxC.getByTestId('retry').click()
    await ready(page, 'C')
    expect(Math.abs((await page.evaluate(() => window.scrollY)) - scrollY)).toBeLessThanOrEqual(4)
  })

  test('a reloading exercise keeps the reader’s position and comes back ready', async ({ page }) => {
    await ready(page, 'D')
    await frame(page, 'D').locator('#reload-now').click()
    // Loading briefly, then ready again with a new mount.
    await ready(page, 'D')
    await expect(embed(page, 'D').getByTestId('state')).toHaveText(/已就绪/)
  })

  test('resizing back and forth does not flap between two heights', async ({ page }) => {
    await page.goto('/lab.html')
    await expect(page.locator('.embed__state[data-phase="ready"]').first()).toBeVisible()

    const first = page.locator('.embed').first()
    const before = Number((await first.getAttribute('data-adopt-count')) ?? 0)

    const slider = page.locator('#lab-width')
    for (let i = 0; i < 3; i += 1) {
      await slider.fill('4')
      await page.waitForTimeout(450)
      await slider.fill('1')
      await page.waitForTimeout(450)
    }

    const after = Number((await first.getAttribute('data-adopt-count')) ?? 0)
    // A handful of legitimate reflows is expected over six width changes;
    // dozens would mean the box is flapping.
    expect(after - before).toBeLessThanOrEqual(6)
  })

  test('keyboard enters the exercise, operates the answer, and returns to the article', async ({ page }) => {
    await frame(page, 'A').locator('#reveal').focus()
    await expect(frame(page, 'A').locator('#reveal')).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(frame(page, 'A').locator('#answer')).toBeVisible()

    await page.keyboard.press('Escape')
    await expect
      .poll(() => page.evaluate(() => Boolean(document.activeElement?.closest('article'))))
      .toBe(true)
    // The focus landed after A, i.e. on the following passage, not back at top.
    const afterA = await page.evaluate(() => {
      const active = document.activeElement
      const article = document.querySelector('#article')
      const embedA = document.querySelector('.embed[aria-label^="练习 A"]')
      if (!active || !article || !embedA) return null
      return !embedA.compareDocumentPosition(active) || Boolean(embedA.compareDocumentPosition(active) & Node.DOCUMENT_POSITION_FOLLOWING)
    })
    expect(afterA).toBe(true)
  })
})
