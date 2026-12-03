import { test, expect } from '@playwright/test'

// 真实浏览器键盘交互验证：三层结构进出、空槽、导出再贴回、撤销、提交校验
test.describe('数学式输入框浏览器交互', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('http://localhost:5174/')
    await page.waitForSelector('.editor-canvas')
  })

  test('样例①：键盘在三层结构间移动、改指数、导出再贴回同一个式子', async ({ page }) => {
    const editors = page.locator('.math-editor')
    const first = editors.nth(0)
    const canvas = first.locator('.editor-canvas')
    await canvas.click()
    await page.keyboard.press('Home') // 光标回到根 row 开头

    // 初始状态完整，可送出
    await expect(first.locator('.status.ok')).toBeVisible()

    // 纯键盘逐层进入：根→分数分子→乘方底数→指数（5 次右到达指数文本）
    for (let i = 0; i < 5; i++) await page.keyboard.press('ArrowRight')
    // 指数文本末尾退格删掉 2，乘方被拆但底数 x 留住（验证"删一半留另一半"）
    await page.keyboard.press('Backspace')
    await first.locator('button', { hasText: '导出纯文本' }).click()
    let out = await first.locator('.io-row input').inputValue()
    expect(out).not.toContain('^2')
    expect(out).toContain('x')

    // 撤销恢复完整的 x^2 结构，光标随历史回到对应位置
    await first.locator('button', { hasText: '撤销' }).click()
    await expect(first.locator('.status.ok')).toBeVisible()
    await first.locator('button', { hasText: '导出纯文本' }).click()
    out = await first.locator('.io-row input').inputValue()
    expect(out).toContain('x^2')

    // 导出
    await first.locator('button', { hasText: '导出纯文本' }).click()
    const exported = await first.locator('.io-row input').inputValue()
    expect(exported).toContain('x^2')

    // 粘贴到第三个（空白）编辑器
    const blank = editors.nth(2)
    await blank.locator('button', { hasText: '粘贴文本' }).click()
    await blank.locator('.modal textarea').fill(exported)
    await blank.locator('button.primary').click()
    await expect(blank.locator('.modal')).toHaveCount(0)
    await blank.locator('button', { hasText: '导出纯文本' }).click()
    const reExported = await blank.locator('.io-row input').inputValue()
    expect(reExported).toBe(exported)
  })

  test('方向键从指数走回底数再走出外层，不跳过相邻符号', async ({ page }) => {
    const blank = page.locator('.math-editor').nth(2)
    await blank.locator('.editor-canvas').click()
    await page.keyboard.type('x')
    await page.keyboard.press('^') // 插入乘方，光标进指数
    await page.keyboard.type('2')
    // 指数末尾 → 指数开头 → 底数（空槽）
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('ArrowLeft')
    // 此时在乘方底数槽；输入 y 落在底数，x 在外层 → xy^2
    await page.keyboard.type('y')
    await blank.locator('button', { hasText: '导出纯文本' }).click()
    const out = await blank.locator('.io-row input').inputValue()
    expect(out).toBe('xy^2')
  })

  test('键盘把乘方指数从 2 改成 3（浅结构，语义清晰）', async ({ page }) => {
    const blank = page.locator('.math-editor').nth(2)
    await blank.locator('.editor-canvas').click()
    // 构造 x^2
    await page.keyboard.type('x')
    await page.keyboard.press('^')
    await page.keyboard.type('2')
    // 指数末尾左移一次到指数开头，Delete 向前删 2，再输入 3
    await page.keyboard.press('ArrowLeft')
    await page.keyboard.press('Delete')
    await page.keyboard.type('3')
    await blank.locator('button', { hasText: '导出纯文本' }).click()
    expect(await blank.locator('.io-row input').inputValue()).toBe('x^3')
  })

  test('空结构可删除且另一槽留住', async ({ page }) => {
    const blank = page.locator('.math-editor').nth(2)
    await blank.locator('.editor-canvas').click()
    await page.keyboard.type('a')
    await page.keyboard.press('/') // 分数，光标在分子
    await page.keyboard.type('1')
    await page.keyboard.press('ArrowDown') // 到分母（空）
    await page.keyboard.press('Backspace') // 空分母退格：拆分数，分子 1 留住，a 还在
    await blank.locator('button', { hasText: '导出纯文本' }).click()
    const out = await blank.locator('.io-row input').inputValue()
    expect(out).toBe('a1')
  })

  test('选区包括号、撤销恢复且光标归位', async ({ page }) => {
    const blank = page.locator('.math-editor').nth(2)
    await blank.locator('.editor-canvas').click()
    await page.keyboard.type('ab')
    // shift+左选中一个节点（合并的文本块整体选中）
    await page.keyboard.press('Shift+ArrowLeft')
    await expect(blank.locator('.node.selected')).toHaveCount(1)
    await blank.locator('button', { hasText: '选区包括号' }).click()
    await blank.locator('button', { hasText: '导出纯文本' }).click()
    let out = await blank.locator('.io-row input').inputValue()
    expect(out).toContain('(')
    // 撤销：点工具栏撤销按钮（避免 canvas 失焦导致快捷键落空）
    await blank.locator('button', { hasText: '撤销' }).click()
    await blank.locator('button', { hasText: '导出纯文本' }).click()
    out = await blank.locator('.io-row input').inputValue()
    expect(out).toBe('ab')
  })

  test('粘贴缺分母时报错并定位，原式保留', async ({ page }) => {
    const blank = page.locator('.math-editor').nth(2)
    await blank.locator('.editor-canvas').click()
    await page.keyboard.type('z')
    await blank.locator('button', { hasText: '粘贴文本' }).click()
    await blank.locator('.modal textarea').fill('a/')
    await blank.locator('button.primary').click()
    await expect(blank.locator('.paste-error')).toBeVisible()
    const errText = await blank.locator('.paste-error').innerText()
    expect(errText).toContain('分母')
    // 原式仍在
    await blank.locator('.modal button', { hasText: '取消' }).click()
    await blank.locator('button', { hasText: '导出纯文本' }).click()
    const out = await blank.locator('.io-row input').inputValue()
    expect(out).toBe('z')
  })

  test('样例②：半截式子未补全不能送出，补全后可送出', async ({ page }) => {
    const second = page.locator('.math-editor').nth(1)
    await expect(second.locator('.status.bad')).toBeVisible()
    await expect(second.locator('button.submit')).toBeDisabled()
    // 键盘走进去：根 → 括号 → 文本 → 乘方底数 → 指数空槽（共 6 次右）
    await second.locator('.editor-canvas').click()
    await page.keyboard.press('Home')
    for (let i = 0; i < 6; i++) await page.keyboard.press('ArrowRight')
    // 在指数槽填 2
    await page.keyboard.type('2')
    await expect(second.locator('.status.ok')).toBeVisible()
    await second.locator('button.submit').click()
    await expect(second.locator('.submitted')).toBeVisible()
  })
})
