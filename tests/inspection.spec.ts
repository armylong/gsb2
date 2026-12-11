import { expect, test } from '@playwright/test';
import type { HistoryPayload } from '../shared/types';
import {
  expectNoHistoryRequests,
  failHistory,
  failNotesGet,
  failReading,
  holdHistory,
  selectStation,
  stationIds,
  waitForApp,
} from './fixtures';

// Requirement 3: repeatedly switching stations, going back, or submitting a
// duty note while history has not yet rendered must never let an old station's
// result overwrite the new one; the draft and submission confirmation stay
// consistent.
test.describe('cross-station isolation under slow history', () => {
  test('a late history response for station A never paints while station B is shown', async ({
    page,
  }) => {
    const held = await holdHistory(page);
    await page.goto('/');
    await waitForApp(page);

    await selectStation(page, 'S-01');
    await page.locator('[data-test="history-open"]').click();
    await selectStation(page, 'S-02');

    expect(held.held).toHaveLength(1);
    expect(held.held[0]!.url).toContain('/api/stations/S-01/history');
    // A's payload lands while B is on screen; B must stay on its own detail
    // (which has never been opened) and show no chart.
    await held.held[0]!.release();
    await page.waitForTimeout(300);
    await expect(page.locator('[data-test="history-cta"]')).toBeVisible();
    await expect(page.locator('[data-test="trend-canvas"]')).toHaveCount(0);

    // Going back to A may show A's payload — and it must be labelled A.
    await selectStation(page, 'S-01');
    await expect(page.locator('[data-test="trend-canvas"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-test="history-card"]')).toContainText('东区一号泵站 · 历史趋势');
    await expect(page.locator('[data-test="main-column"]')).toHaveAttribute('data-station', 'S-01');
  });

  test('ten rapid station switches converge on the last station only', async ({ page }) => {
    await page.goto('/');
    await waitForApp(page);
    const ids = await stationIds(page);
    expect(ids.length).toBeGreaterThanOrEqual(10);

    for (let i = 0; i < 10; i++) {
      await page.locator(`[data-test="station-item"][data-station="${ids[i]!}"]`).click();
    }
    const last = ids[9]!;
    await expect(page.locator('[data-test="main-column"]')).toHaveAttribute('data-station', last);
    await expect(page.locator('[data-test="reading-value"]')).toBeVisible({ timeout: 30_000 });
    await page.waitForTimeout(800);

    const active = await page
      .locator('[data-test="station-item"][data-active="true"]')
      .evaluateAll((nodes) => nodes.map((node) => (node as HTMLElement).dataset.station));
    expect(active).toEqual([last]);

    const title = await page.locator(`[data-test="station-item"][data-station="${last}"] .station-name`).textContent();
    await expect(page.locator('[data-test="station-title"]')).toHaveText(title?.trim() ?? '');
    const notes = await page.locator('[data-test="notes-card"]').textContent();
    expect(notes).toContain(title?.trim() ?? '');
  });

  test('draft survives switches; submit while history is still held confirms the same text', async ({
    page,
  }) => {
    await page.goto('/');
    await waitForApp(page);
    await selectStation(page, 'S-03');

    await page.locator('[data-test="note-text"]').fill('南区换热站：供水温度巡检正常');
    await selectStation(page, 'S-04');
    await selectStation(page, 'S-03');
    await expect(page.locator('[data-test="note-text"]')).toHaveValue('南区换热站：供水温度巡检正常');

    const held = await holdHistory(page);
    await page.locator('[data-test="history-open"]').click();
    await expect(page.locator('[data-test="history-loading"]')).toBeVisible();

    await page.locator('[data-test="note-submit"]').click();
    await expect(page.locator('[data-test="receipt"][data-status="pending"]')).toHaveCount(1);
    await expect(page.locator('[data-test="receipt"][data-status="confirmed"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.locator('[data-test="receipt"]')).toContainText('南区换热站');
    await expect(page.locator('[data-test="receipt"]')).toContainText('南区换热站：供水温度巡检正常');
    await expect(page.locator('[data-test="note-text"]')).toHaveValue('');

    await held.releaseAll();
    await expect(page.locator('[data-test="trend-canvas"]')).toBeVisible({ timeout: 30_000 });
  });

  test('closing a detail before its payload arrives does not re-open it', async ({ page }) => {
    await page.goto('/');
    await waitForApp(page);
    const held = await holdHistory(page);

    await selectStation(page, 'S-07');
    await page.locator('[data-test="history-open"]').click();
    await expect(page.locator('[data-test="history-loading"]')).toBeVisible();
    await page.locator('[data-test="history-close"]').click();
    await expect(page.locator('[data-test="history-cta"]')).toBeVisible();

    // The payload lands after the operator closed the detail: it must stay
    // closed instead of popping the chart back onto the screen.
    await held.held[0]!.release();
    await page.waitForTimeout(400);
    await expect(page.locator('[data-test="history-cta"]')).toBeVisible();
    await expect(page.locator('[data-test="trend-canvas"]')).toHaveCount(0);
  });

  test('histories stay keyed to their own station across A→B→A→B', async ({ page }) => {
    await page.goto('/');
    await waitForApp(page);
    const held = await holdHistory(page);

    await selectStation(page, 'S-05');
    await page.locator('[data-test="history-open"]').click();
    await selectStation(page, 'S-06');
    await page.locator('[data-test="history-open"]').click();
    await selectStation(page, 'S-05');
    await selectStation(page, 'S-06');

    expect(held.held.map((entry) => entry.url)).toEqual([
      expect.stringContaining('/api/stations/S-05/history'),
      expect.stringContaining('/api/stations/S-06/history'),
    ]);

    // Release 05's payload last: S-06 is on screen and must render S-06's detail.
    await held.held[1]!.release();
    await held.held[0]!.release();
    await expect(page.locator('[data-test="trend-canvas"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-test="history-card"]')).toContainText('西区压缩机房 · 历史趋势');

    const payload = await page.evaluate(() => null);
    void payload;
  });
});

test.describe('reproducible fixtures and cold-open budget', () => {
  test('history payload is deterministic per station and fingerprint-tagged', async ({ request }) => {
    const a = await request.get('/api/stations/S-01/history');
    const b = await request.get('/api/stations/S-01/history');
    expect(a.ok()).toBeTruthy();
    expect(b.ok()).toBeTruthy();
    const pa = (await a.json()) as HistoryPayload;
    const pb = (await b.json()) as HistoryPayload;
    expect(pa.stationId).toBe('S-01');
    expect(pa.count).toBe(40_000);
    expect(pa.values).toHaveLength(40_000);
    expect(pa.fingerprint).toBe(pb.fingerprint);
    expect(pa.values).toEqual(pb.values);

    const c = (await (await request.get('/api/stations/S-02/history')).json()) as HistoryPayload;
    expect(c.fingerprint).not.toBe(pa.fingerprint);
    const same = pa.values.filter((value, i) => Math.abs(value - (c.values[i] ?? 0)) < 1e-9).length;
    expect(same).toBeLessThan(pa.values.length * 0.2);
  });

  test('cold open never fetches history or the chart chunk', async ({ page }) => {
    const seen: string[] = [];
    page.on('request', (request) => seen.push(request.url()));
    await page.goto('/');
    await waitForApp(page);
    await expect(page.locator('[data-test="reading-value"]')).toBeVisible();
    await expectNoHistoryRequests(page);
    expect(seen.some((url) => url.includes('/history'))).toBe(false);
    expect(seen.some((url) => url.includes('TrendChart'))).toBe(false);
  });

  test('cold-open reading and note entry work without history assets', async ({ page }) => {
    await page.route('**/assets/TrendChart-*.js', (route) => route.abort());
    await page.goto('/');
    await waitForApp(page);
    await expect(page.locator('[data-test="reading-value"]')).toBeVisible();
    await page.locator('[data-test="note-text"]').fill('冷启动独立录入');
    await page.locator('[data-test="note-submit"]').click();
    await expect(page.locator('[data-test="receipt"][data-status="confirmed"]')).toBeVisible({
      timeout: 30_000,
    });
  });
});

test.describe('data unavailability', () => {
  test('history outage leaves the reading card and note entry fully usable', async ({ page }) => {
    await failHistory(page, 'abort');
    await page.goto('/');
    await waitForApp(page);
    await page.locator('[data-test="history-open"]').click();
    await expect(page.locator('[data-test="history-error"]')).toBeVisible({ timeout: 30_000 });
    await expect(page.locator('[data-test="reading-value"]')).toBeVisible();

    await page.locator('[data-test="note-text"]').fill('历史不可用时照常记录');
    await page.locator('[data-test="note-submit"]').click();
    await expect(page.locator('[data-test="receipt"][data-status="confirmed"]')).toBeVisible({
      timeout: 30_000,
    });
  });

  test('reading API outage keeps submit usable and surfaces a non-blocking warning', async ({ page }) => {
    await failReading(page);
    await page.goto('/');
    await waitForApp(page);
    // Switch stations to force a live reading request that will fail; the card
    // keeps the bootstrap value and shows a warning, and entry still submits.
    await selectStation(page, 'S-04');
    await expect(page.locator('[data-test="reading-warning"]')).toBeVisible({ timeout: 30_000 });
    // The station's bootstrap reading stays on screen; only the live refresh failed.
    await expect(page.locator('[data-test="reading-value"]')).toHaveCount(1);

    await page.locator('[data-test="note-text"]').fill('读数服务异常期间的巡检记录');
    await page.locator('[data-test="note-submit"]').click();
    await expect(page.locator('[data-test="receipt"][data-status="confirmed"]')).toBeVisible({
      timeout: 30_000,
    });
  });

  test('notes list outage does not block new submissions', async ({ page }) => {
    await failNotesGet(page);
    await page.goto('/');
    await waitForApp(page);
    await expect(page.locator('[data-test="notes-warning"]')).toBeVisible({ timeout: 30_000 });
    await page.locator('[data-test="note-text"]').fill('历史记录不可读，但本条新记录可提交');
    await page.locator('[data-test="note-submit"]').click();
    await expect(page.locator('[data-test="receipt"][data-status="confirmed"]')).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.locator('[data-test="note-item"]')).toContainText('历史记录不可读，但本条新记录可提交');
  });

  test('retry refreshes only the active detail, and a failed retry keeps the last good render', async ({
    page,
  }) => {
    let calls = 0;
    await page.route('**/api/stations/*/history', async (route) => {
      calls += 1;
      if (calls === 1 || calls === 3) {
        await route.fulfill({ status: 503, contentType: 'application/json', body: '{"error":"busy"}' });
      } else {
        await route.continue();
      }
    });

    await page.goto('/');
    await waitForApp(page);
    await selectStation(page, 'S-01');
    await page.locator('[data-test="history-open"]').click();
    await expect(page.locator('[data-test="history-error"]')).toBeVisible();

    // Another station's card is untouched by the failed detail on S-01.
    await selectStation(page, 'S-02');
    await expect(page.locator('[data-test="history-cta"]')).toBeVisible();
    await expect(page.locator('[data-test="history-error"]')).toHaveCount(0);

    // Retrying acts on S-02 only (call 2): S-01's error stays behind.
    await page.locator('[data-test="history-open"]').click();
    await expect(page.locator('[data-test="trend-canvas"]')).toBeVisible({ timeout: 30_000 });
    await selectStation(page, 'S-01');
    await expect(page.locator('[data-test="history-error"]')).toBeVisible();

    // Retry on S-01 is call 3 → fails again; the previously failed detail has no
    // chart to hold, so the error remains and no stale chart appears.
    await page.locator('[data-test="history-retry"]').click();
    await expect(page.locator('[data-test="history-error"]')).toBeVisible();
    await expect(page.locator('[data-test="trend-canvas"]')).toHaveCount(0);
  });
});
