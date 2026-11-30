import { expect, test } from '@playwright/test';

/** 基础冒烟：页面无运行时报错，首屏与展示端静态渲染正常。 */
test('首页与展示端无控制台错误', async ({ page }) => {
  const errors: string[] = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error') errors.push(message.text());
  });

  await page.goto('/');
  await expect(page.getByTestId('home-page')).toBeVisible();
  await expect(page.getByRole('heading', { level: 1 })).toContainText('控制端讲解');

  await page.goto('/#/show/never-configured');
  await expect(page.getByTestId('display-unconfigured')).toBeVisible();

  expect(errors, errors.join('\n')).toEqual([]);
});
