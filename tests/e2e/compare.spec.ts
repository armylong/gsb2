import { expect, test, type Page } from '@playwright/test';

/** 一组 v1 可通过、v2 被拦的输入 */
async function fillV1PassingSet(page: Page) {
  await page.fill('[data-testid="shared-age-input"]', '20');
  await page.check('[data-testid="shared-travelType-opt-flight"]');
  await page.check('[data-testid="shared-travelType-opt-hotel"]');
  await page.fill('[data-testid="shared-startDate-input"]', '2026-03-01');
  await page.fill('[data-testid="shared-endDate-input"]', '2026-03-02');
  await page.fill('[data-testid="shared-amount-input"]', '4000');
  await page.fill('[data-testid="shared-budget-input"]', '5000');
  await page.check('[data-testid="shared-companion-input"]');
  await page.check('[data-testid="shared-invoiceChannels-opt-email"]');
  await page.check('[data-testid="shared-invoiceChannels-opt-sms"]');
  await page.check('[data-testid="shared-invoiceChannels-opt-paper"]');
  await page.check('[data-testid="shared-agreeTerms-input"]');
}

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await page.evaluate(() => localStorage.clear());
  await page.reload();
});

test.describe('两版结果冲突与定位', () => {
  test('同一组输入：v1 可进下一段，v2 被拦并回指规则', async ({ page }) => {
    await fillV1PassingSet(page);

    // 第一段门槛
    await expect(page.locator('[data-testid="gate-v1"]')).toContainText('本段可进入下一段');
    await expect(page.locator('[data-testid="gate-v2"]')).toContainText('被拦');

    // 进第二段再看（amount/invoiceChannels 在第二段，行需要先导航才挂载）
    await page.click('[data-testid="nav-v2-sec2"]');
    await expect(page.locator('[data-testid="gate-v2"]')).toContainText('被拦');
    await expect(page.locator('[data-testid="violations-v2-amount"]')).toContainText('超过上限 3000');
    await expect(page.locator('[data-testid="violations-v2-invoiceChannels"]')).toContainText('最多勾选 2 项');
    await page.click('[data-testid="nav-v1-sec2"]');
    await expect(page.locator('[data-testid="gate-v1"]')).toContainText('本段可进入下一段');
    await expect(page.locator('[data-testid="violations-v1-amount"]')).toHaveCount(0);

    // 冲突面板列出单边通过字段
    await expect(page.locator('[data-testid="conflict-age"]')).toBeVisible();
    await expect(page.locator('[data-testid="conflict-amount"]')).toBeVisible();
    await expect(page.locator('[data-testid="conflict-endDate"]')).toBeVisible();
    await expect(page.locator('[data-testid="conflict-invoiceChannels"]')).toBeVisible();

    // age 冲突回指：v1 无拦截，v2 提示下限，且能看到规则差异
    const ageCard = page.locator('[data-testid="conflict-age"]');
    await expect(ageCard).toContainText('v1 通过');
    await expect(ageCard).toContainText('v2 拦截');
    await expect(ageCard).toContainText('小于下限 21');
    await expect(page.locator('[data-testid="conflict-ref-age"]')).toContainText('规则变更');

    // 字段行上的就地拦截原因与规则来源
    await page.click('[data-testid="nav-v2-sec1"]');
    await expect(page.locator('[data-testid="violations-v2-age"]')).toContainText('规则：min = 21');
    await expect(page.locator('[data-testid="violations-v2-endDate"]')).toContainText('至少需 3 天');
  });

  test('改名不影响对齐：age/amount 在定义表里仍是同一 id 行', async ({ page }) => {
    await page.locator('[data-testid="rule-diff-panel"] .collapsible-head').click();
    const ageRow = page.locator('[data-testid="diff-row-age"]');
    await expect(ageRow).toContainText('年龄');
    await expect(ageRow).toContainText('申请人年龄');
    await expect(ageRow).toContainText('改名');
    await expect(ageRow).toContainText('规则变更');

    const amountRow = page.locator('[data-testid="diff-row-amount"]');
    await expect(amountRow).toContainText('金额');
    await expect(amountRow).toContainText('申请金额(元)');
  });
});

test.describe('分段往返与联动隐藏值', () => {
  test('隐藏 budget：v1 保留、v2 清空，流水与存储值可检查', async ({ page }) => {
    // 先选飞机让 budget 出现并填值（budget 在第二段，先导航过去）
    await page.check('[data-testid="shared-travelType-opt-flight"]');
    await page.click('[data-testid="nav-v1-sec2"]');
    await page.click('[data-testid="nav-v2-sec2"]');
    await page.fill('[data-testid="shared-budget-input"]', '5000');
    await expect(page.locator('[data-testid="row-v1-budget"]')).toHaveAttribute('data-visible', 'true');
    await expect(page.locator('[data-testid="row-v2-budget"]')).toHaveAttribute('data-visible', 'true');

    // 模拟第一段 -> 第二段 -> 返回第一段（两版各自走一遍往返）
    await page.click('[data-testid="nav-v1-sec1"]');
    await page.click('[data-testid="nav-v1-sec2"]');
    await page.click('[data-testid="nav-v2-sec1"]');
    await page.click('[data-testid="nav-v2-sec2"]');

    // 返回后重新编辑联动：取消飞机、改选火车（共享编辑器在左侧，分段无关）
    await page.uncheck('[data-testid="shared-travelType-opt-flight"]');
    await page.check('[data-testid="shared-travelType-opt-train"]');

    await expect(page.locator('[data-testid="row-v1-budget"]')).toHaveAttribute('data-visible', 'false');
    await expect(page.locator('[data-testid="row-v2-budget"]')).toHaveAttribute('data-visible', 'false');

    // v1 keep：存储值仍是 5000，流水记 kept
    await expect(page.locator('[data-testid="stored-v1-budget"]')).toContainText('5000');
    await expect(page.locator('[data-testid="events-v1"]')).toContainText('已保留');
    await expect(page.locator('[data-testid="events-v1"]')).toContainText('策略 keep');

    // v2 clear：存储值回到空，流水记 cleared
    await expect(page.locator('[data-testid="stored-v2-budget"]')).toContainText('（空）');
    await expect(page.locator('[data-testid="events-v2"]')).toContainText('已清空');
    await expect(page.locator('[data-testid="events-v2"]')).toContainText('策略 clear');

    // 再次勾选飞机：v1 旧值还在，v2 已回到默认空值
    await page.check('[data-testid="shared-travelType-opt-flight"]');
    await expect(page.locator('[data-testid="row-v1-budget"]')).toHaveAttribute('data-visible', 'true');
    await expect(page.locator('[data-testid="rt-v1-budget-input"]')).toHaveValue('5000');
    await expect(page.locator('[data-testid="rt-v2-budget-input"]')).toHaveValue('');
  });

  test('companion 显隐条件两版不同，隐藏原因可回指条件', async ({ page }) => {
    // 只选住宿不选飞机：v1 companion 可见，v2 隐藏（companion 在第二段）
    await page.check('[data-testid="shared-travelType-opt-hotel"]');
    await page.click('[data-testid="nav-v1-sec2"]');
    await page.click('[data-testid="nav-v2-sec2"]');
    await expect(page.locator('[data-testid="row-v1-companion"]')).toHaveAttribute('data-visible', 'true');
    await expect(page.locator('[data-testid="row-v2-companion"]')).toHaveAttribute('data-visible', 'false');
    await expect(page.locator('[data-testid="row-v2-companion"]')).toContainText(
      '「出差方式（复选）」勾选了 [flight]',
    );
  });
});

test.describe('多方案与关页续比', () => {
  test('方案间来回切换互不串值，刷新后接着比', async ({ page }) => {
    await page.fill('[data-testid="shared-age-input"]', '33');
    await page.click('[data-testid="add-scenario"]');
    await page.fill('[data-testid="shared-age-input"]', '44');

    const tabs = page.locator('[data-testid^="scenario-tab-"]');
    expect(await tabs.count()).toBe(2);

    // 切回第一个方案：值保留
    await page.click('[data-testid^="scenario-name-"] >> nth=0');
    await expect(page.locator('[data-testid="shared-age-input"]')).toHaveValue('33');
    // 再切第二个
    await page.click('[data-testid^="scenario-name-"] >> nth=1');
    await expect(page.locator('[data-testid="shared-age-input"]')).toHaveValue('44');

    // 关页再开：localStorage 恢复，活动方案与值都在
    await page.reload();
    await expect(page.locator('[data-testid="shared-age-input"]')).toHaveValue('44');
    expect(await page.locator('[data-testid^="scenario-tab-"]').count()).toBe(2);
    await page.click('[data-testid^="scenario-name-"] >> nth=0');
    await expect(page.locator('[data-testid="shared-age-input"]')).toHaveValue('33');
  });
});

test.describe('日期边界与互斥复选（浏览器内操作）', () => {
  test('超出日期窗口与互斥勾选给出拦截', async ({ page }) => {
    await page.fill('[data-testid="shared-startDate-input"]', '2025-12-31');
    await page.check('[data-testid="shared-travelType-opt-none"]');
    await page.check('[data-testid="shared-travelType-opt-flight"]');

    await expect(page.locator('[data-testid="violations-v1-startDate"]')).toContainText(
      '早于最早允许日期 2026-01-01',
    );
    await expect(page.locator('[data-testid="violations-v1-travelType"]')).toContainText('互斥项被同时勾选');
    await expect(page.locator('[data-testid="gate-v1"]')).toContainText('被拦');

    // 改回合法值后拦截消失
    await page.fill('[data-testid="shared-startDate-input"]', '2026-01-01');
    await page.uncheck('[data-testid="shared-travelType-opt-none"]');
    await expect(page.locator('[data-testid="violations-v1-startDate"]')).toHaveCount(0);
    await expect(page.locator('[data-testid="violations-v1-travelType"]')).toHaveCount(0);
  });
});
