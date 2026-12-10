import type { Page, Frame } from '@playwright/test';

export async function clearReceiver(page: Page): Promise<void> {
  await page.request.delete('/api/events');
}

export interface BeaconEvent {
  probe: string;
  mode: string;
  pos: string | null;
  ch: string | null;
  referer: string;
}

export async function receiverEvents(page: Page): Promise<BeaconEvent[]> {
  const res = await page.request.get('/api/events');
  const data = (await res.json()) as { events: BeaconEvent[] };
  return data.events;
}

export async function frameOf(page: Page, testId: string): Promise<Frame> {
  const handle = await page.locator(`[data-testid=${testId}]`).elementHandle();
  const frame = await handle?.contentFrame();
  if (!frame) throw new Error(`no frame for ${testId}`);
  return frame;
}

/** All URLs requested by the page and by its child frames, as they happen. */
export function trackRequests(page: Page, sink: string[]): void {
  page.on('request', (r) => sink.push(r.url()));
}
