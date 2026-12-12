import { test, expect, type Page } from '@playwright/test';
import { writeFileSync, mkdirSync } from 'node:fs';

// 注意：page.evaluate 的返回值会被结构化序列化，函数无法跨边界传递。
// 因此这里不“取回” window.app，而是返回一个在 Node 侧持有 page 的代理，
// 每次方法调用都在浏览器内执行，保证读到的是页面真实状态而非界面回显。
export class AppApi {
  constructor(private page: Page) {}

  selectAt(index: number, source = 'api'): Promise<void> {
    return this.page.evaluate(
      ([i, src]) => (window as any).app.selectAt(i, src),
      [index, source],
    );
  }
  getAudit(): Promise<any[]> {
    return this.page.evaluate(() => (window as any).app.getAudit());
  }
  clearAudit(): Promise<void> {
    return this.page.evaluate(() => (window as any).app.clearAudit());
  }
  getSelection(): Promise<{ line: number; voyage: number; index: number }> {
    return this.page.evaluate(() => (window as any).app.getSelection());
  }
  getMode(): Promise<'live' | 'pinned'> {
    return this.page.evaluate(() => (window as any).app.getMode());
  }
  getNotices(): Promise<any[]> {
    return this.page.evaluate(() => (window as any).app.getNotices());
  }
  getHash(): Promise<string> {
    return this.page.evaluate(() => (window as any).app.getHash());
  }
  getStore(): Promise<{
    staleDropped: number;
    chunksLoaded: number;
    bytesLoaded: number;
    noticesApplied: number;
    noticeTotal: number;
  }> {
    return this.page.evaluate(() => (window as any).app.getStore());
  }
  pin(): Promise<string> {
    return this.page.evaluate(() => (window as any).app.pin());
  }
  unpin(): Promise<void> {
    return this.page.evaluate(() => (window as any).app.unpin());
  }
  switchLine(l: number): Promise<void> {
    return this.page.evaluate((v) => (window as any).app.switchLine(v), l);
  }
  switchVoyage(v: number): Promise<void> {
    return this.page.evaluate((val) => (window as any).app.switchVoyage(val), v);
  }
  dataLayerAt(
    line: number,
    voyage: number,
    index: number,
  ): Promise<{ version: number; offset: number; pointId: number }> {
    return this.page.evaluate(
      ([l, v, i]) => (window as any).app.dataLayerAt(l, v, i),
      [line, voyage, index],
    );
  }
  screenOfWorld(x: number, y: number): Promise<{ x: number; y: number }> {
    return this.page.evaluate(
      ([wx, wy]) => (window as any).app.screenOfWorld(wx, wy),
      [x, y],
    );
  }
}

export async function app(page: Page): Promise<AppApi> {
  await page.waitForFunction(
    () => (window as any).app !== undefined && typeof (window as any).app.selectAt === 'function',
    null,
    { timeout: 20000 },
  );
  return new AppApi(page);
}

export async function waitForAuditCount(page: Page, n: number): Promise<void> {
  await page.waitForFunction(
    (target) => (window as any).app.getAudit().length >= target,
    n,
    { timeout: 20000 },
  );
}

export function saveArtifact(name: string, data: unknown): void {
  mkdirSync('test-results/artifacts', { recursive: true });
  writeFileSync(`test-results/artifacts/${name}`, JSON.stringify(data, null, 2));
}

export { test, expect };
