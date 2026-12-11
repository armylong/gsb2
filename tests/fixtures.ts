import { expect, test } from '@playwright/test';
import type { Page, Route } from '@playwright/test';

// Shared fixtures for the browser suite: route interception that can hold,
// fail, or release API responses, so the specs can reproduce slow data
// deterministically instead of racing the network.

export interface HeldResponse {
  route: Route;
  release: () => Promise<void>;
  url: string;
}

/** Holds every history response until released, recording them in order. */
export async function holdHistory(
  page: Page,
): Promise<{ held: HeldResponse[]; releaseAll: () => Promise<void> }> {
  const held: HeldResponse[] = [];
  await page.route('**/api/stations/*/history', async (route) => {
    held.push({ route, url: route.request().url(), release: () => route.continue().catch(() => undefined) });
  });
  return {
    held,
    async releaseAll() {
      for (const entry of held) await entry.release();
    },
  };
}

export async function failHistory(page: Page, mode: 'abort' | '503' = '503'): Promise<void> {
  await page.route('**/api/stations/*/history', async (route) => {
    if (mode === 'abort') await route.abort('failed');
    else
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: '{"error":"history_unavailable"}',
      });
  });
}

export async function failNotesGet(page: Page): Promise<void> {
  await page.route('**/api/stations/*/notes', async (route) => {
    if (route.request().method() === 'GET') {
      await route.fulfill({
        status: 503,
        contentType: 'application/json',
        body: '{"error":"notes_unavailable"}',
      });
    } else {
      await route.fallback();
    }
  });
}

export async function failReading(page: Page): Promise<void> {
  await page.route('**/api/stations/*/reading', (route) =>
    route.fulfill({
      status: 503,
      contentType: 'application/json',
      body: '{"error":"reading_unavailable"}',
    }),
  );
}

export async function waitForApp(page: Page) {
  await page.locator('[data-test="app-ready"]').waitFor({ timeout: 30_000 });
}

/** Sorted station ids from the rail. */
export async function stationIds(page: Page): Promise<string[]> {
  return page.locator('[data-test="station-item"]').evaluateAll((nodes) =>
    nodes.map((node) => (node as HTMLElement).dataset.station ?? ''),
  );
}

export async function selectStation(page: Page, id: string) {
  await page.locator(`[data-test="station-item"][data-station="${id}"]`).click();
  await expect(page.locator('[data-test="main-column"]')).toHaveAttribute('data-station', id);
}

/** Throws if any history request happened within `windowMs`. */
export async function expectNoHistoryRequests(page: Page, windowMs = 500): Promise<void> {
  const seen: string[] = [];
  const listener = (request: { url: () => string }) => {
    if (request.url().includes('/history')) seen.push(request.url());
  };
  page.on('request', listener);
  await page.waitForTimeout(windowMs);
  page.off('request', listener);
  expect(seen, `unexpected history requests: ${seen.join(', ')}`).toEqual([]);
}
