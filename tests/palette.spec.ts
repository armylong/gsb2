import { test, expect, type Page } from '@playwright/test';

async function openPalette(page: Page): Promise<void> {
  // 等应用真正挂载（dev 首次编译 / 依赖预构建可能稍慢），再按快捷键
  await page.waitForSelector('[data-palette-trigger]', { state: 'visible' });
  await page.keyboard.press('Control+k');
  await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeVisible();
  await expect(page.locator('.palette-input')).toBeVisible();
}

async function closePalette(page: Page): Promise<void> {
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeHidden();
}

test.describe('命令面板 E2E', () => {
  test('两个示例页都能用快捷键和入口按钮打开，Esc 后焦点回到触发按钮', async ({ page }) => {
    await page.goto('/');
    const trigger = page.locator('[data-palette-trigger]').first();
    await expect(trigger).toBeVisible();

    // 鼠标点击入口打开，输入框获焦；Esc 关闭后焦点回到入口按钮
    await trigger.click();
    await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeVisible();
    await expect(page.locator('.palette-input')).toBeFocused();
    await page.keyboard.press('Escape'); // 输入为空 → 直接关闭
    await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeHidden();
    await expect(trigger).toBeFocused();

    // 快捷键在首页可用
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeVisible();
    await closePalette(page);

    // 进到第二个示例页「设备管理」，入口与快捷键同样可用
    await page.locator('.sidebar .nav-link', { hasText: '设备管理' }).click();
    await expect(page.locator('h1', { hasText: '设备管理' })).toBeVisible();
    await page.keyboard.press('Control+k');
    await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeVisible();
    await page.screenshot({ path: 'test-results/shots/equipment-palette.png' });
    await closePalette(page);

    // 顶栏入口在设备页也可点开
    await page.locator('[data-palette-trigger]').first().click();
    await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeVisible();
    await closePalette(page);
  });

  test('搜索显示命中位置与出处；同名「导出手册」动作不同；执行后进入最近', async ({ page, context }) => {
    await context.addInitScript(() => {
      (window as unknown as { __printCalls: number }).__printCalls = 0;
      window.print = () => {
        (window as unknown as { __printCalls: number }).__printCalls += 1;
      };
    });

    await page.goto('/');
    await openPalette(page);
    await page.locator('.palette-input').fill('导出手册');

    // 两条同名命令都出现
    const titleRows = page.locator('.cmd-title', { hasText: '导出手册' });
    await expect(titleRows).toHaveCount(2, { timeout: 8000 });

    // 出处徽标明确区分
    const siteRow = page.locator('.cmd-row').filter({
      has: page.locator('.badge-common', { hasText: '本站常用' }),
    }).filter({ hasText: '导出手册' });
    const dirRow = page.locator('.cmd-row').filter({
      has: page.locator('.badge-dir', { hasText: '匠造社区目录' }),
    }).filter({ hasText: '导出手册' });
    await expect(siteRow).toBeVisible();
    await expect(dirRow).toBeVisible();

    // 标题里有高亮 <mark>，副行有命中字段 chips
    await expect(page.locator('.cmd-title mark').first()).toContainText('导出');
    await expect(page.locator('.match-chip').first()).toContainText('命中');
    await page.screenshot({ path: 'test-results/shots/export-collision.png' });

    // 执行本站同名命令 → 真实调用 window.print（被 init 脚本桩住）
    await siteRow.click();
    await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeHidden();
    await expect
      .poll(() => page.evaluate(() => (window as unknown as { __printCalls: number }).__printCalls))
      .toBe(1);
    await expect(page.locator('.toast-title').first()).toContainText('导出手册');

    // 重开（输入已重置）→ 最近区出现本站命令
    await openPalette(page);
    await expect(page.locator('[data-row-key="recent:common-export-handbook"]')).toBeVisible();

    // 再搜并执行目录同名命令 → 目录任务回执 DIR-2048
    await page.locator('.palette-input').fill('导出手册');
    await expect(dirRow).toBeVisible({ timeout: 8000 });
    await dirRow.click();
    await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeHidden();
    await expect(page.locator('.toast-detail', { hasText: 'DIR-2048' }).first()).toBeVisible();

    // 最近区两条同名记录都在，目录那条置顶
    await openPalette(page);
    await expect(page.locator('[data-row-key="recent:dir-export-handbook"]')).toBeVisible();
    await expect(page.locator('[data-row-key="recent:common-export-handbook"]')).toBeVisible();
    const recentKeys = await page.locator('.cmd-group').first().locator('.cmd-row').evaluateAll((els) =>
      els.map((e) => e.getAttribute('data-row-key')),
    );
    expect(recentKeys[0]).toBe('recent:dir-export-handbook');
  });

  test('键盘上下移动 + 回车执行跳转，高亮落在相关命令上', async ({ page }) => {
    await page.goto('/');
    await openPalette(page);
    await page.locator('.palette-input').fill('安全');

    const active = page.locator('.cmd-row.is-active');
    await expect(active).toBeVisible();
    await expect(active).toContainText('前往：安全规范');

    // 向下移动一次再回到第一条（循环）
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('.cmd-row.is-active')).not.toContainText('前往：安全规范');
    await page.keyboard.press('ArrowUp');
    await expect(page.locator('.cmd-row.is-active')).toContainText('前往：安全规范');

    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeHidden();
    await expect(page).toHaveURL(/#\/safety/);
    await expect(page.locator('h1', { hasText: '安全规范' })).toBeVisible();
  });

  test('跨页失效：最近记录与搜索命中的他页命令都被拦截并当场提示', async ({ page }) => {
    await page.goto('/');
    await openPalette(page);
    await page.locator('.palette-input').fill('值班');

    // 首页（当前页）的值班命令可执行
    const dutyRow = page.locator('[data-row-key="page:page-home-copy-duty"]');
    await expect(dutyRow).toBeVisible();
    await dutyRow.click();
    await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeHidden();

    // 换到设备管理页
    await page.locator('.sidebar .nav-link', { hasText: '设备管理' }).click();
    await expect(page.locator('h1', { hasText: '设备管理' })).toBeVisible();

    // 清空状态下打开 → 最近区里的首页命令标记不可用，回车只提示不执行
    await openPalette(page);
    const recentDuty = page.locator('[data-row-key="recent:page-home-copy-duty"]');
    await expect(recentDuty).toBeVisible();
    await expect(recentDuty).toHaveClass(/is-disabled/);
    await expect(recentDuty).toContainText('当前页不可用');
    await page.keyboard.press('Enter');
    await expect(page.locator('.palette-notice')).toContainText('已失效');
    await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeVisible();
    await expect(page).toHaveURL(/#\/equipment/);
    await page.screenshot({ path: 'test-results/shots/recent-cross-page-blocked.png' });

    // 搜索「值班」→ 他页命令出现在警示分组，仍是禁用态，回车被拦
    await page.locator('.palette-input').fill('值班');
    const otherDuty = page.locator('[data-row-key="other:page-home-copy-duty"]');
    await expect(otherDuty).toBeVisible();
    await expect(otherDuty).toHaveClass(/is-disabled/);
    await page.keyboard.press('Enter');
    await expect(page.locator('.palette-notice')).toContainText('仅在《工坊总览》页可用');
    await expect(page).toHaveURL(/#\/equipment/);
  });

  test('竞态演示：2.6s 慢结果晚于新搜索返回，被轮次守卫丢弃', async ({ page }) => {
    await page.goto('/');
    // 首页验收台的演示按钮直接驱动整套脚本
    await page.locator('.demo-btn-primary').click();
    await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeVisible();
    await expect(page.locator('.trace-log')).toBeVisible();
    await page.screenshot({ path: 'test-results/shots/race-demo-running.png' });

    // 慢响应在 ~2.6s 后到达，时序日志出现丢弃与结论
    await expect(page.locator('.trace-line.trace-stale', { hasText: '丢弃' })).toBeVisible({ timeout: 9000 });
    await expect(page.locator('.trace-line', { hasText: 'demo:conclusion' })).toBeVisible({ timeout: 9000 });

    // 当前轮输入是快查询「设备」，结果是设备相关目录条目；慢归档条目没有进入结果
    await expect(page.locator('.palette-input')).toHaveValue('设备');
    await expect(page.locator('[data-row-key="dir:dir-equipment-manual"]')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('[data-row-key="dir:dir-slow-archive"]')).toHaveCount(0);
    await expect(page.locator('.toast', { hasText: '慢响应已被拦截' })).toBeVisible({ timeout: 9000 });
    await page.screenshot({ path: 'test-results/shots/race-demo-done.png' });
  });

  test('目录失败样例与故障开关：错误态可重试，本站命令与操作不受影响', async ({ page }) => {
    await page.goto('/');
    await openPalette(page);

    // 内置失败样例
    await page.locator('.palette-input').fill('失败');
    await expect(page.locator('.dir-error')).toBeVisible({ timeout: 8000 });
    await expect(page.locator('.dir-error')).toContainText('内置失败样例');
    await page.screenshot({ path: 'test-results/shots/directory-fail.png' });

    // 只重试目录：同一失败查询仍返回错误，但重试按钮可用
    await page.locator('.dir-error button', { hasText: '重试目录' }).click();
    await expect(page.locator('.dir-error')).toBeVisible({ timeout: 8000 });

    // 本站命令照常执行：搜「深色」回车切主题，面板关闭、html[data-theme=dark]
    await page.locator('.palette-input').fill('深色');
    await expect(page.locator('[data-row-key="common:common-toggle-theme"]')).toBeVisible();
    await page.keyboard.press('Enter');
    await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeHidden();
    await expect(page.locator('html')).toHaveAttribute('data-theme', 'dark');

    // 打开全局目录故障开关（面板内命令，keepOpen）→ 目录组进入故障错误
    await openPalette(page);
    await page.locator('.palette-input').fill('目录故障');
    await page.locator('[data-row-key="common:common-directory-fault"]').click();
    await expect(page.getByRole('dialog', { name: '快捷命令面板' })).toBeVisible();
    await expect(page.locator('.dir-error')).toContainText('故障开关', { timeout: 8000 });
    // 本站分组仍有可执行行
    await expect(page.locator('.cmd-group', { hasText: '本站常用' }).locator('.cmd-row')).not.toHaveCount(0);
    await page.screenshot({ path: 'test-results/shots/directory-fault-on.png' });

    // 再执行一次同一开关恢复 → 目录错误态消失
    await page.locator('[data-row-key="common:common-directory-fault"]').click();
    await expect(page.locator('.dir-error')).toHaveCount(0, { timeout: 8000 });
  });
});
