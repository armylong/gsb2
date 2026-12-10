import { test, expect } from '@playwright/test';
import { loadDemoSamples } from './fixtures';

/**
 * Visual fidelity: the sanitized document must render essentially the same
 * picture as the original safe file. We rasterize both through the same
 * browser pipeline and compare pixel histograms, which is robust against
 * anti-aliasing differences between an inline SVG and an <img>.
 */

const demo = loadDemoSamples();

async function rasterize(page: import('@playwright/test').Page, svg: string): Promise<{
  ink: number;
  colors: number;
  opaqueRatio: number;
  signature: string;
}> {
  return page.evaluate(async (markup) => {
    const image = new Image();
    image.decoding = 'sync';
    const url = URL.createObjectURL(new Blob([markup], { type: 'image/svg+xml' }));
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve();
      image.onerror = () => reject(new Error('decode failed'));
      image.src = url;
    });
    URL.revokeObjectURL(url);
    const width = 320;
    const height = 320;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('no 2d context');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);
    ctx.drawImage(image, 0, 0, width, height);
    const data = ctx.getImageData(0, 0, width, height).data;
    const buckets = new Map<string, number>();
    let ink = 0;
    let opaque = 0;
    for (let i = 0; i < data.length; i += 4) {
      const [r, g, b, a] = [data[i], data[i + 1], data[i + 2], data[i + 3]];
      if (a > 8) opaque++;
      // Treat near-white as background "paper".
      if (!(r > 246 && g > 246 && b > 246)) ink++;
      const bucket = `${Math.round(r / 24)}-${Math.round(g / 24)}-${Math.round(b / 24)}`;
      buckets.set(bucket, (buckets.get(bucket) ?? 0) + 1);
    }
    const top = [...buckets.entries()].sort((a, b) => b[1] - a[1]).slice(0, 8).map(([k]) => k).join('|');
    return {
      ink,
      colors: buckets.size,
      opaqueRatio: opaque / (width * height),
      signature: top,
    };
  }, svg);
}

for (const sample of demo) {
  test(`fidelity/${sample.name} 净化前后画面一致`, async ({ page }) => {
    await page.goto('/');
    const { sanitizeSvg } = await import('../src/sanitizer/sanitize');
    const sanitized = sanitizeSvg(sample.source, { uid: sample.name });
    expect(sanitized.ok).toBe(true);

    const original = await rasterize(page, sample.source);
    const result = await rasterize(page, sanitized.svg);
    // Ink coverage should be within 6% of the original: gradient/filter
    // rounding may shift a few edge pixels but the artwork must remain.
    const delta = Math.abs(original.ink - result.ink) / Math.max(1, original.ink);
    expect(delta).toBeLessThan(0.06);
    // The dominant colour mix must match closely (same palette and fills).
    const originalBuckets = original.signature.split('|');
    const resultBuckets = result.signature.split('|');
    const overlap = originalBuckets.filter((bucket) => resultBuckets.includes(bucket)).length;
    expect(overlap / Math.max(1, originalBuckets.length)).toBeGreaterThan(0.5);
    expect(result.colors).toBeGreaterThan(1);
  });
}

test('合规样本包含中文文字且净化后保留', async ({ page }) => {
  await page.goto('/');
  const sign = demo.find((sample) => sample.name === 'safe-sign');
  expect(sign).toBeTruthy();
  const { sanitizeSvg } = await import('../src/sanitizer/sanitize');
  const result = sanitizeSvg(sign!.source, { uid: 'fidelity-sign' });
  expect(result.svg).toContain('当心机械伤人');
  expect(result.svg).toMatch(/class="c_label__fidelity-sign(?: [^"]*)?"/);
  const original = await rasterize(page, sign!.source);
  const sanitized = await rasterize(page, result.svg);
  expect(Math.abs(original.ink - sanitized.ink) / original.ink).toBeLessThan(0.05);
});
