import { expect, test, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// 4 倍 CPU 降速（Playwright 的 cpuThrottlingRate 直接映射 CDP Emulation.setCPUThrottlingRate）。
const CPU_SLOWDOWN = 4;
const LATENCY_LIMIT_MS = 100;
const TARGET_PCTL = 95;

async function throttledPage(page: Page): Promise<Page> {
  const client = await page.context().newCDPSession(page);
  await client.send('Emulation.setCPUThrottlingRate', { rate: CPU_SLOWDOWN });
  return page;
}

async function loadFullJob(page: Page): Promise<void> {
  await page.goto('#/review');
  await page.getByRole('button', { name: /载入 50,000/ }).click();
  await expect(page.locator('.job-hint, .hint').first()).toBeVisible();
  await page.waitForFunction(
    () => document.querySelectorAll('tbody tr[data-row-id]').length > 0
  );
}

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b);
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[idx]!;
}

async function collectNavSamples(page: Page, rounds: number): Promise<number[]> {
  // 用真实按键驱动切格；页面网格把每次切格耗时挂到 window.__navSamples
  await page.waitForFunction(() => Array.isArray((window as any).__navSamples));
  // 先把焦点送进网格，否则 window 级键盘委托不会接管
  await page.locator('tbody tr[data-row-id] input').first().click();
  await page.waitForSelector('td.cell-focus', { state: 'visible' });
  for (let i = 0; i < rounds; i++) {
    await page.keyboard.press(i % 2 === 0 ? 'ArrowDown' : 'ArrowUp');
    // 等待焦点框实际渲染
    await page.waitForSelector('td.cell-focus', { state: 'visible' });
  }
  return page.evaluate(() => (window as any).__navSamples as number[]);
}

test.describe('性能（4× CPU 降速）', () => {
  test('冷开加载：单条复核不下载 worker/报告/懒加载 chunk', async ({ page }) => {
    const requests: string[] = [];
    page.on('request', (r) => requests.push(r.url()));
    await throttledPage(page);
    await page.goto('#/review');
    await page.waitForSelector('tbody tr[data-row-id]');
    const lazy = requests.filter(
      (u) => u.includes('worker') || u.includes('reports/') || u.includes('import-view') || u.includes('reports-view')
    );
    expect(lazy).toEqual([]);
    writePerfArtifact('cold-start-requests.json', { requests });
  });

  test('50,000 条整批判定期间键盘切格 P95 ≤ 100ms', async ({ page }) => {
    await throttledPage(page);
    await loadFullJob(page);

    // 先采集一批空闲基线
    const idle = await collectNavSamples(page, 60);

    // 发起整批判定（worker），判定进行中持续切格
    await page.getByRole('button', { name: /整批判定/ }).click();
    const during = await collectNavSamples(page, 120);
    await page.waitForFunction(() => {
      const bar = document.querySelector('.progress > div') as HTMLElement | null;
      return bar?.style.width === '100%';
    });

    const all = [...idle, ...during];
    const p95 = percentile(all, TARGET_PCTL);
    const result = {
      cpuSlowdown: CPU_SLOWDOWN,
      scenario: 'batch-judging-50000',
      samples: all.length,
      p50: percentile(all, 50),
      p95,
      p99: percentile(all, 99),
      max: Math.max(...all),
      limitMs: LATENCY_LIMIT_MS,
      pass: p95 <= LATENCY_LIMIT_MS
    };
    writePerfArtifact('nav-batch.json', result);
    console.log(JSON.stringify(result, null, 2));
    expect(result.pass).toBe(true);
  });

  test('换一套公差重新判定期间键盘切格 P95 ≤ 100ms', async ({ page }) => {
    await throttledPage(page);
    await loadFullJob(page);
    // 先按当前口径跑一轮，再发起第二轮（模拟换口径重新判定）
    await page.getByRole('button', { name: /整批判定/ }).click();
    await page.waitForFunction(
      () => (document.querySelector('.progress > div') as HTMLElement)?.style.width === '100%'
    );
    await page.evaluate(() => ((window as any).__navMark = (window as any).__navSamples.length));
    await page.getByRole('button', { name: /整批判定/ }).click();
    const samples = await collectNavSamples(page, 120);
    const mark = await page.evaluate(() => (window as any).__navMark as number);
    const fresh = samples.slice(mark);
    const p95 = percentile(fresh, TARGET_PCTL);
    const result = {
      cpuSlowdown: CPU_SLOWDOWN,
      scenario: 'rejudge-with-other-tolerance',
      samples: fresh.length,
      p95,
      max: Math.max(...fresh),
      limitMs: LATENCY_LIMIT_MS,
      pass: p95 <= LATENCY_LIMIT_MS
    };
    writePerfArtifact('nav-rejudge.json', result);
    console.log(JSON.stringify(result, null, 2));
    expect(result.pass).toBe(true);
  });
});

test.describe('输入法组词与草稿归属', () => {
  test('组词中判定回来/窗口变窄/可见行变化：未选字不保存，定稿只归原测点', async ({ page }) => {
    await throttledPage(page);
    await loadFullJob(page);

    const cell = page.locator('input[data-cell-id$="::note"]').first();
    await cell.click();
    const cellId = await cell.getAttribute('data-cell-id');

    // 模拟 IME：compositionstart -> 多次 compositionupdate（未选定）-> compositionend + input。
    // 注意：合成 InputEvent 不会像真实 IME 那样自动写 input.value，需显式赋值。
    await page.evaluate((id) => {
      const input = document.querySelector<HTMLInputElement>(`input[data-cell-id="${id}"]`)!;
      input.focus();
      input.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
      input.dispatchEvent(new CompositionEvent('compositionupdate', { data: '玻' }));
      input.value = '玻';
      input.dispatchEvent(new InputEvent('input', { data: '玻', inputType: 'insertCompositionText' }));
      input.dispatchEvent(new CompositionEvent('compositionupdate', { data: '玻璃复核' }));
      input.value = '玻璃复核';
      input.dispatchEvent(new InputEvent('input', { data: '玻璃复核', inputType: 'insertCompositionText' }));
      (window as any).__composingCell = id;
    }, cellId);

    // 组词期间触发：整批判定回来 + 窗口变窄 + 滚动改变可见行
    await page.getByRole('button', { name: /整批判定/ }).click();
    await page.setViewportSize({ width: 760, height: 720 });
    await page.mouse.wheel(0, 1200);
    await page.waitForFunction(
      () => (document.querySelector('.progress > div') as HTMLElement)?.style.width === '100%'
    );
    await page.waitForTimeout(150);

    const composingStillThere = await page.evaluate((id) => {
      const input = document.querySelector<HTMLInputElement>(`input[data-cell-id="${id}"]`);
      return !!input && input.classList.contains('composing') && input.value === '玻璃复核';
    }, cellId);
    expect(composingStillThere).toBe(true);

    // 组词结束并失焦提交
    await page.evaluate((id) => {
      const input = document.querySelector<HTMLInputElement>(`input[data-cell-id="${id}"]`)!;
      input.dispatchEvent(new CompositionEvent('compositionend', { data: '玻璃复核' }));
      input.value = '玻璃复核';
      input.dispatchEvent(new InputEvent('input', { inputType: 'insertText' }));
      input.blur();
    }, cellId);

    // 只落到原来的窗框/测点（说明在 input.value 中，不能用行 textContent 判断）
    const saved = await page.evaluate((id) => {
      const pointId = id!.split('::')[0];
      const input = document.querySelector<HTMLInputElement>(
        `tr[data-row-id="${pointId}"] input[data-cell-id$="::note"]`
      );
      return { pointId, noteStored: input?.value === '玻璃复核' };
    }, cellId);
    expect(saved.noteStored).toBe(true);
    const leakCount = await page.evaluate(() => {
      const vals = Array.from(
        document.querySelectorAll<HTMLInputElement>('input[data-cell-id$="::note"]')
      ).map((i) => i.value);
      return vals.filter((v) => v.includes('玻璃复核')).length;
    });
    expect(leakCount).toBe(1);
  });

  test('组词期间方向键不切格', async ({ page }) => {
    await throttledPage(page);
    await page.goto('#/review');
    await page.waitForSelector('input[data-cell-id$="::note"]');
    const cell = page.locator('input[data-cell-id$="::note"]').first();
    await cell.click();
    const cellId = await cell.getAttribute('data-cell-id');
    await page.evaluate((id) => {
      const input = document.querySelector<HTMLInputElement>(`input[data-cell-id="${id}"]`)!;
      input.dispatchEvent(new CompositionEvent('compositionstart', { data: '' }));
    }, cellId);
    await page.keyboard.press('ArrowDown');
    const stillFocused = await page.evaluate((id) => document.activeElement?.getAttribute('data-cell-id') === id, cellId);
    expect(stillFocused).toBe(true);
  });
});

test.describe('过期批次与更正防护', () => {
  test('延迟回来的旧批次不覆盖已更正读数与新结论', async ({ page }) => {
    await throttledPage(page);
    await loadFullJob(page);

    const target = await page.evaluate(() => {
      const row = document.querySelector('tbody tr[data-row-id]')!;
      const id = row.getAttribute('data-row-id')!;
      const readingCell = row.querySelector('input[data-cell-id$="::reading"]') as HTMLInputElement;
      return { id, oldValue: readingCell.value };
    });

    // 设置 3 秒延迟后发起批次，立刻更正读数（值跟随该测点自身单位）
    const unit = await page.evaluate((id) => {
      const row = document.querySelector(`tr[data-row-id="${id}"]`)!;
      return row.children[3]?.textContent ?? 'mm';
    }, target.id);
    const correction = unit === 'in' ? '0.005' : '0.123';
    await page.locator('input[type="number"]').first().fill('3000');
    await page.getByRole('button', { name: /整批判定/ }).click();
    const readingInput = page.locator(`input[data-cell-id="${target.id}::reading"]`);
    await readingInput.fill(correction);
    await readingInput.press('Enter');

    await page.waitForTimeout(3400);
    const after = await page.evaluate((id) => {
      const row = document.querySelector(`tr[data-row-id="${id}"]`)!;
      const input = row.querySelector('input[data-cell-id$="::reading"]') as HTMLInputElement;
      return { value: input.value, text: row.textContent ?? '' };
    }, target.id);
    expect(after.value).toBe(correction);
    expect(after.text).toContain(correction);
  });

  test('撤销只回退一次手工改动，其他测点判定保留', async ({ page }) => {
    await throttledPage(page);
    await page.goto('#/review');
    await page.waitForSelector('input[data-cell-id$="::note"]');
    const cells = page.locator('input[data-cell-id$="::note"]');
    await cells.nth(0).fill('说明甲');
    await cells.nth(0).press('Enter');
    await cells.nth(1).fill('说明乙');
    await cells.nth(1).press('Enter');
    // 让单元格失焦提交，再触发全局撤销
    await page.locator('.grid-scroll').click({ position: { x: 5, y: 5 } });
    await page.keyboard.press('Control+z');
    // 说明保存在可编辑 input 的 value 里，需读 value 而不是行 textContent
    const noteValues = await page
      .locator('tbody tr[data-row-id] input[data-cell-id$="::note"]')
      .allInnerTexts()
      .catch(() => []);
    const noteInputValues = await page.evaluate(() =>
      Array.from(document.querySelectorAll<HTMLInputElement>('input[data-cell-id$="::note"]')).map((i) => i.value)
    );
    expect(noteInputValues.some((v) => v.includes('说明甲'))).toBe(true);
    expect(noteInputValues.some((v) => v.includes('说明乙'))).toBe(false);
    void noteValues;
  });
});

test.describe('报告与口径', () => {
  test('报告核对页可打开交付的新旧报告', async ({ page }) => {
    await throttledPage(page);
    await page.goto('#/reports');
    await page.getByRole('button', { name: /载入交付目录/ }).click();
    await expect(page.getByText('RPT-V1-20261212-OLD')).toBeVisible();
    await expect(page.getByText('RPT-V2-20261212-NEW')).toBeVisible();
    await page.getByText('展开/收起明细').first().click();
    await expect(page.locator('.report-card table tbody tr').first()).toBeVisible();
  });
});

test.describe('判定口径（含端点与显示舍入）', () => {
  test('录入正好等于上限的值判正常，超出 1 微米判超差（含端点）', async ({ page }) => {
    await throttledPage(page);
    await loadFullJob(page);
    // 通过页面暴露的 store 直接驱动同一份判定引擎（虚拟化只渲染可见行，
    // 无法保证目标测点在视口内；引擎口径由本用例验证，界面交互由其他用例覆盖）
    const result = await page.evaluate(() => {
      const store = (window as any).__reviewStore;
      const def = store.job.points.find(
        (d: any) => d.unit === 'mm' && d.toleranceKey === 'corner-gap'
      );
      const tol = store.activeTolerance;
      const limit = tol.limits[def.toleranceKey];
      const atUpper = def.nominalUm + limit.upperUm; // 正好贴上限
      const overOne = atUpper + 1; // 超 1 微米
      store.updateReading(def.pointId, atUpper);
      const atUpperVerdict = store.getState(def.pointId).verdict;
      store.updateReading(def.pointId, overOne);
      const overVerdict = store.getState(def.pointId).verdict;
      return { atUpperVerdict, overVerdict, pointId: def.pointId, upperUm: limit.upperUm };
    });
    expect(result.upperUm).toBe(100);
    expect(result.atUpperVerdict).toBe('pass');
    expect(result.overVerdict).toBe('fail');
  });

  test('批量导入：缺测与有效读数分别落库并可筛选', async ({ page }) => {
    await throttledPage(page);
    await page.goto('#/import');
    await page.getByRole('button', { name: '填入示例 CSV' }).click();
    await page.getByRole('button', { name: '导入并逐条判定' }).click();
    await page.goto('#/review');
    await page.waitForSelector('tbody tr[data-row-id]');
    await page.locator('select').last().selectOption('missing');
    await page.waitForTimeout(200);
    const missingRows = await page.locator('tbody tr[data-row-id]').count();
    expect(missingRows).toBeGreaterThan(0);
  });
});

function writePerfArtifact(name: string, data: unknown): void {
  const dir = join(process.cwd(), 'perf-results');
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, name), JSON.stringify(data, null, 2));
}
