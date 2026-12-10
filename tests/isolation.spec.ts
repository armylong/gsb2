import { test, expect } from '@playwright/test';

/**
 * Isolation-layer guarantees that do not depend on the sanitizer:
 * the preview iframe itself must be inert even if hostile markup is injected
 * by a compromised publisher or a future sanitizer regression.
 */

test('预览 iframe 即使收到恶意标记也不执行脚本且不发请求', async ({ page }) => {
  const requests: string[] = [];
  await page.addInitScript(() => {
    (window as unknown as { __executed: string[] }).__executed = [];
  });
  page.on('request', (request) => {
    const url = request.url();
    if (!url.startsWith('http://localhost:4173')) requests.push(url);
  });

  await page.goto('/');
  await page.waitForSelector('.svg-preview-frame');

  // Craft markup with every dangerous construct the sanitizer would normally
  // remove, then hand it straight to the preview channel.
  const hostile = `<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" viewBox="0 0 100 100">
    <script>window.parent.__executed.push('script')</script>
    <rect width="100" height="100" fill="red" onload="window.parent.__executed.push('onload')"/>
    <image href="https://evil.example/pixel.png" width="50" height="50"/>
    <foreignObject width="40" height="40"><body xmlns="http://www.w3.org/1999/xhtml"><script>window.parent.__executed.push('fo')</script></body></foreignObject>
    <a xlink:href="javascript:window.parent.__executed.push('link')"><rect width="30" height="30"/></a>
  </svg>`;

  const reply = await page.evaluate(async (markup) => {
    const frame = document.querySelector('.svg-preview-frame') as HTMLIFrameElement;
    const response = await new Promise<string>((resolve) => {
      const timer = setTimeout(() => resolve('timeout'), 3000);
      const listener = (event: MessageEvent) => {
        if (event.source !== frame.contentWindow) return;
        const data = event.data as { type?: string };
        if (data?.type === 'size' || data?.type === 'error') {
          clearTimeout(timer);
          window.removeEventListener('message', listener);
          resolve(data.type ?? 'unknown');
        }
      };
      window.addEventListener('message', listener);
      frame.contentWindow?.postMessage({ type: 'render', requestId: 'hostile-probe', mode: 'dom', svg: markup }, '*');
    });
    return response;
  }, hostile);

  expect(reply).toBe('size');
  await page.waitForTimeout(400);

  const state = await page.evaluate(() => {
    const frame = document.querySelector('.svg-preview-frame') as HTMLIFrameElement;
    const doc = frame.contentDocument;
    const executed = (window as unknown as { __executed?: string[] }).__executed ?? [];
    const innerExecuted = (frame.contentWindow as unknown as { __executed?: string[] } | null)?.__executed ?? [];
    const previewRoot = doc?.querySelector('#preview-root');
    return {
      executed,
      innerExecuted,
      scriptsInFrame: previewRoot?.querySelectorAll('script').length ?? -1,
      onloadAttrs: previewRoot ? Array.from(previewRoot.querySelectorAll('*')).filter((el) => el.hasAttribute('onload')).length : -1,
      imageHost: previewRoot?.querySelector('image')?.getAttribute('href') ?? '',
    };
  });

  expect(state.executed).toEqual([]);
  expect(state.innerExecuted).toEqual([]);
  expect(state.scriptsInFrame).toBe(0);
  expect(state.onloadAttrs).toBe(0);
  // The remote image reference is stripped by the preview layer itself.
  expect(state.imageHost).toBe('');
  // The image was never fetched because the frame CSP forbids connections.
  expect(requests.filter((url) => url.includes('evil.example'))).toEqual([]);
});

test('预览 iframe 的沙箱与 CSP 配置符合隔离要求', async ({ page }) => {
  await page.goto('/');
  await page.waitForSelector('.svg-preview-frame');

  const frame = page.frameLocator('.svg-preview-frame');
  await expect(frame.locator('#preview-root svg')).toHaveCount(1);

  const audit = await page.evaluate(() => {
    const el = document.querySelector('.svg-preview-frame') as HTMLIFrameElement;
    const doc = el.contentDocument;
    const meta = doc?.querySelector('meta[http-equiv="Content-Security-Policy"]')?.getAttribute('content') ?? '';
    return {
      sandbox: el.getAttribute('sandbox') ?? '',
      csp: meta,
      // Fonts may only come from data: so no remote font can be fetched.
      fontRule: /font-src\s+data:/i.test(meta),
      connectRule: /connect-src\s+'(?:none|self)'/i.test(meta),
      objectRule: /object-src\s+'none'/i.test(meta),
      baseRule: /base-uri\s+'none'/i.test(meta),
    };
  });

  // allow-scripts lets our own preview.js run; every document it renders is
  // additionally scrubbed and the CSP forbids external code or connections.
  expect(audit.sandbox).toContain('allow-scripts');
  expect(audit.fontRule).toBe(true);
  expect(audit.connectRule).toBe(true);
  expect(audit.objectRule).toBe(true);
  expect(audit.baseRule).toBe(true);
});
