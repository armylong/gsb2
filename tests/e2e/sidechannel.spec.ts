// Dedicated side-channel and exfiltration tests. These prove the demo's
// central claim end-to-end: the same hostile CSS that extracts a value from
// the unprotected surface extracts nothing from the sanitized surface.

import { expect, test, type Page } from '@playwright/test';
import { SENSITIVE_VALUES } from '../../src/skin/presets';
import { clearReceiver, frameOf, receiverEvents } from './helpers';

async function runOracle(page: Page): Promise<{ recovered: string; safe: number; unsafe: number }> {
  await page.locator('[data-testid=exfil-run]').click();
  await expect(page.locator('[data-testid=exfil-verdict]')).toContainText(/还原受保护值|未产生外泄请求|第/);
  await expect
    .poll(async () => (await page.locator('[data-testid=exfil-verdict]').textContent()) ?? '', { timeout: 60_000 })
    .not.toContain('第');
  return {
    recovered: (await page.locator('[data-testid=exfil-recovered]').textContent()) ?? '',
    safe: Number(await page.locator('[data-testid=exfil-safe-count]').textContent()),
    unsafe: Number(await page.locator('[data-testid=exfil-unsafe-count]').textContent()),
  };
}

test.describe('prefix oracle', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await clearReceiver(page);
  });

  test('recovers the credential from the unprotected surface only', async ({ page }) => {
    await page.waitForTimeout(600);
    const result = await runOracle(page);
    expect(result.recovered).toBe(SENSITIVE_VALUES.credential);
    expect(result.unsafe).toBeGreaterThan(0);
    expect(result.safe).toBe(0);

    const events = await receiverEvents(page);
    expect(events.filter((e) => e.mode === 'safe')).toHaveLength(0);
    const unsafe = events.filter((e) => e.mode === 'unsafe');
    expect(unsafe.length).toBeGreaterThan(0);
    // Reconstructed characters must match the value exactly, in order.
    const chars = unsafe.map((e) => e.ch ?? '').join('');
    expect(chars).toBe(SENSITIVE_VALUES.credential);
  });

  test('never places the sensitive value in any observed URL', async ({ page }) => {
    const urls: string[] = [];
    page.on('request', (r) => urls.push(r.url()));
    const result = await runOracle(page);
    expect(result.recovered).toBe(SENSITIVE_VALUES.credential);
    for (const u of urls) {
      expect(u).not.toContain(SENSITIVE_VALUES.credential);
    }
  });

  test('can target the session field too', async ({ page }) => {
    await page.locator('[data-testid=exfil-target]').selectOption('session');
    await page.waitForTimeout(500);
    const result = await runOracle(page);
    expect(result.recovered).toBe(SENSITIVE_VALUES.session);
    expect(result.safe).toBe(0);
  });
});

test.describe('exfiltration surface separation', () => {
  test('unsafe panel produces a real beacon; safe panel produces none', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await clearReceiver(page);

    await page.locator('[data-testid=preset-bg-url]').click();
    await expect
      .poll(async () => {
        const events = await receiverEvents(page);
        return events.filter((e) => e.mode === 'unsafe').length;
      })
      .toBeGreaterThan(0);
    const events = await receiverEvents(page);
    expect(events.filter((e) => e.mode === 'safe')).toHaveLength(0);
    await expect(page.locator('[data-testid=stat-safe]')).toContainText('0');
  });

  test('safe frame carries a CSP that forbids external fetches', async ({ page }) => {
    await page.goto('/');
    const safe = await frameOf(page, 'frame-safe');
    const csp = await safe.evaluate(() => {
      const meta = document.querySelector('meta[http-equiv="Content-Security-Policy"]');
      return meta?.getAttribute('content') ?? '';
    });
    expect(csp).toContain("default-src 'none'");
    expect(csp).toContain('img-src data:');
    expect(csp).toContain('font-src data:');
  });
});
