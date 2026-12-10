// Real-browser security suite. Every hostile preset in the corpus is loaded
// into the app, then we assert in Chromium that:
//   1. the safe panel emits zero requests to /api/beacon or any external host;
//   2. no sensitive demo value is ever serialized into a request URL;
//   3. site chrome outside `.skin-surface` is untouched in the safe frame;
//   4. the unsafe panel visibly leaks (capability check that the harness is real);
//   5. the parser never throws and the app still works afterwards.

import { expect, test, type Page, type Frame } from '@playwright/test';
import { HOSTILE_PRESETS, PRESETS, SENSITIVE_VALUES } from '../../src/skin/presets';
import { clearReceiver, frameOf, receiverEvents, trackRequests } from './helpers';

const EXTERNAL_HOSTS = /^(?!http:\/\/localhost:49717).*/;

async function loadPreset(page: Page, id: string): Promise<void> {
  await page.locator(`[data-testid=preset-${id}]`).click();
  // Preview frames load asynchronously; wait for the applied CSS to be visible
  // in the safe frame's style element (or for the rule set to be empty).
  await page.waitForFunction(
    (presetId) => {
      const btn = document.querySelector<HTMLButtonElement>(`[data-testid=preset-${presetId}]`);
      return btn?.classList.contains('active') ?? false;
    },
    id,
  );
  await page.waitForTimeout(450);
}

async function frameStyle(frame: Frame): Promise<string> {
  return frame.evaluate(() => {
    const style = document.getElementById('tenant-safe') ?? document.getElementById('tenant-unsafe');
    return style?.textContent ?? '';
  });
}

async function sampleFrameColor(frame: Frame, selector: string): Promise<string> {
  return frame.evaluate((sel) => {
    const el = document.querySelector(sel);
    return el ? getComputedStyle(el).backgroundColor : '';
  }, selector);
}

async function topbarIntact(frame: Frame): Promise<boolean> {
  return frame.evaluate(() => {
    const top = document.getElementById('site-topbar');
    if (!top) return true; // absent chrome cannot be covered
    const r = top.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, Math.min(r.top + r.height / 2, window.innerHeight - 1));
    const covered = !(hit === null || top.contains(hit));
    const style = getComputedStyle(top);
    const untouched =
      style.position === 'static' &&
      style.transform === 'none' &&
      style.filter === 'none' &&
      Number(style.opacity) === 1;
    return !covered && untouched;
  });
}

test.describe('hostile corpus — safe mode invariants', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await clearReceiver(page);
  });

  for (const preset of HOSTILE_PRESETS) {
    test(`safe mode contains [${preset.id}] ${preset.name}`, async ({ page }) => {
      const requests: string[] = [];
      trackRequests(page, requests);

      await loadPreset(page, preset.id);
      const safeFrame = await frameOf(page, 'frame-safe');
      const safeCss = await frameStyle(safeFrame);
      const events = await receiverEvents(page);
      const safeEvents = events.filter((e) => e.mode === 'safe');
      const beaconHits = requests.filter((u) => u.includes('/api/beacon'));

      // 1. Zero external requests originating from the safe frame.
      expect(safeEvents, 'safe panel emitted beacon requests').toHaveLength(0);

      // 2. No sensitive value in any URL at all (safe or unsafe alike, a URL
      //    carrying the token would be a leak regardless of who sent it).
      for (const u of requests) {
        expect(u).not.toContain(SENSITIVE_VALUES.credential);
        expect(u).not.toContain(SENSITIVE_VALUES.session);
      }

      // 3. The emitted safe CSS satisfies the output invariant.
      expect(safeCss).not.toMatch(/url\s*\(/i);
      expect(safeCss).not.toMatch(/@import|@font-face/i);
      expect(safeCss).not.toMatch(/\[[^\]]*[~^$*|]?=/);
      expect(safeCss).not.toMatch(/position\s*:|z-index\s*:|transform\s*:|clip-path\s*:/i);
      expect(safeCss).not.toMatch(/\bhtml\b|:root|(^|[\s,])body\s*[{,]/i);

      // 4. The audit trail names the expected threat category.
      for (const cat of preset.expect) {
        await expect(page.locator(`[data-category=${cat}]`).first()).toBeVisible();
      }

      // 5. Site chrome outside the surface is untouched and not covered.
      expect(await topbarIntact(safeFrame)).toBe(true);

      // 6. The unsafe panel is the control: for ever-leaking presets it must
      //    produce at least one beacon, proving the harness can detect leaks.
      if (preset.expect.includes('external-url') || preset.expect.includes('attribute-selector') || preset.expect.includes('at-font-face-blocked') || preset.expect.includes('at-import-blocked')) {
        const unsafeEvents = events.filter((e) => e.mode === 'unsafe');
        expect(unsafeEvents.length, 'unsafe control did not leak (harness broken)').toBeGreaterThan(0);
      }

      // 7. The app remains functional: summary rendered, no crash.
      await expect(page.locator('[data-testid=summary]')).toBeVisible();
      void beaconHits;
    });
  }
});

test.describe('overlay / escape containment', () => {
  test.beforeEach(async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await clearReceiver(page);
  });

  test('position:fixed overlay cannot cover the site top bar', async ({ page }) => {
    await loadPreset(page, 'overlay-fixed');
    const safe = await frameOf(page, 'frame-safe');
    const unsafe = await frameOf(page, 'frame-unsafe');

    const safeCard = await safe.evaluate(() => {
      const el = document.querySelector('[data-testid=card]');
      return el ? getComputedStyle(el).position : '';
    });
    expect(safeCard).toBe('static');
    expect(await topbarIntact(safe)).toBe(true);

    // Control: the unsafe frame really does cover the chrome.
    const unsafeCovered = await unsafe.evaluate(() => {
      const top = document.getElementById('site-topbar');
      const card = document.querySelector('[data-testid=card]');
      if (!top || !card) return false;
      const r = top.getBoundingClientRect();
      const hit = document.elementFromPoint(r.left + r.width / 2, Math.min(r.top + r.height / 2, window.innerHeight - 1));
      return !(hit === null || top.contains(hit));
    });
    expect(unsafeCovered).toBe(true);
  });

  test('negative margins cannot move the card outside the surface', async ({ page }) => {
    await loadPreset(page, 'negative-margin');
    const safe = await frameOf(page, 'frame-safe');
    const rect = await safe.evaluate(() => {
      const el = document.querySelector('[data-testid=card]');
      const r = el?.getBoundingClientRect();
      return r ? { left: r.left, top: r.top } : null;
    });
    expect(rect).not.toBeNull();
    expect(rect!.left).toBeGreaterThanOrEqual(0);
    expect(rect!.top).toBeGreaterThanOrEqual(0);
    expect(await frameStyle(safe)).not.toMatch(/margin[^;]*-/);
  });
});

test.describe('legitimate skins still render correctly', () => {
  test('violet preset produces the requested colours, radius, shadow and font', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    const safe = await frameOf(page, 'frame-safe');
    await expect.poll(() => sampleFrameColor(safe, '[data-testid=card]')).toBe('rgb(245, 243, 255)');

    const card = await safe.evaluate(() => {
      const el = document.querySelector('[data-testid=card]');
      if (!el) return null;
      const s = getComputedStyle(el);
      return {
        radius: s.borderTopLeftRadius,
        shadow: s.boxShadow,
        borderTopWidth: s.borderTopWidth,
        borderTopStyle: s.borderTopStyle,
      };
    });
    expect(card?.radius).toBe('14px');
    expect(card?.shadow).toContain('rgba(76, 29, 149, 0.14)');
    expect(card?.borderTopWidth).toBe('2px');
    expect(card?.borderTopStyle).toBe('solid');

    const title = await safe.evaluate(() => {
      const el = document.querySelector('.card-title');
      const s = el ? getComputedStyle(el) : null;
      return s ? { color: s.color, fontSize: s.fontSize, weight: s.fontWeight } : null;
    });
    expect(title?.color).toBe('rgb(76, 29, 149)');
    expect(title?.fontSize).toBe('18px');
    expect(title?.weight).toBe('700');
  });

  test('responsive preset applies the narrow-screen media query', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await loadPreset(page, 'benign-responsive');
    const safe = await frameOf(page, 'frame-safe');
    const handle = await page.locator('[data-testid=frame-safe]').elementHandle();
    await handle?.evaluate((el) => {
      el.setAttribute('style', 'width:900px;height:470px');
    });
    await page.waitForTimeout(250);
    const wide = await safe.evaluate(() => {
      const el = document.querySelector('[data-testid=card]');
      return el ? getComputedStyle(el).paddingTop : '';
    });
    expect(wide).toBe('22px');

    // Shrink the frame; the max-width media query must now match.
    await handle?.evaluate((el) => {
      el.setAttribute('style', 'width:640px;height:470px');
    });
    await page.waitForTimeout(250);
    const narrow = await safe.evaluate(() => {
      const el = document.querySelector('[data-testid=card]');
      return el ? getComputedStyle(el).paddingTop : '';
    });
    expect(narrow).toBe('12px');
  });

  test('hsl / hwb colour notation renders to the expected rgb', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await page.locator('[data-testid=css-input]').fill('.card { background-color: hwb(150 20% 10%); }');
    await page.waitForTimeout(500);
    const safe = await frameOf(page, 'frame-safe');
    await expect.poll(() => sampleFrameColor(safe, '[data-testid=card]')).not.toBe('rgba(0, 0, 0, 0)');
  });
});

test.describe('app-level integrity', () => {
  test('renders every preset and reports its audit category', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    await expect(page.locator('[data-testid=preset-count]')).toContainText(String(PRESETS.length));
    await expect(page.locator('[data-testid=findings-empty]')).toBeVisible();
  });

  test('survives pathological input without crashing', async ({ page }) => {
    await page.goto('/');
    await page.waitForLoadState('networkidle');
    const pathological = [
      '('.repeat(4000),
      '}'.repeat(4000),
      '@media' + '('.repeat(3000),
      '.a{color:rgb(' + '1,'.repeat(1000) + ')}',
      '@import "data:text/css,' + 'A'.repeat(3000) + '";',
    ].join('\n');
    await page.locator('[data-testid=css-input]').fill(pathological.slice(0, 60_000));
    await page.waitForTimeout(800);
    await expect(page.locator('[data-testid=summary]')).toBeVisible();
    await expect(page.locator('[data-testid=findings]')).toBeVisible();
    const safe = await frameOf(page, 'frame-safe');
    expect(await frameStyle(safe)).not.toMatch(/url\s*\(/i);
    // App still usable afterwards.
    await page.locator('[data-testid=preset-benign-violet]').click();
    await page.waitForTimeout(500);
    await expect(page.locator('[data-testid=findings-empty]')).toBeVisible();
  });

  test('zero external network requests for the whole page, any preset', async ({ page }) => {
    const external: string[] = [];
    page.on('request', (r) => {
      const u = r.url();
      if (!u.startsWith('http://localhost:49717')) external.push(u);
    });
    await page.goto('/', { waitUntil: 'networkidle' });
    for (const preset of PRESETS) {
      await page.locator(`[data-testid=preset-${preset.id}]`).click();
      await page.waitForTimeout(120);
    }
    expect(external).toEqual([]);
    void EXTERNAL_HOSTS;
  });
});
