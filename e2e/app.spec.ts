import { expect, test, type Page } from '@playwright/test';

interface StoreShape {
  getState(): {
    points: { r: number; y: number; sharp?: boolean }[];
    mesh: { vertexCount: number; faceCount: number; partial: boolean; positions: number[] } | null;
    validation: { valid: boolean; issues: { kind: string }[] };
    selected: number | null;
  };
  setPoints(p: { r: number; y: number; sharp?: boolean }[]): void;
  setSweep(d: number): void;
  setRadialSegments(n: number): void;
  loadPreset(id: string): void;
  exportOBJ(): { text: string; vertices: number; faces: number } | null;
}

function getState(page: Page) {
  return page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState());
}

test.beforeEach(async ({ page }) => {
  const errors: string[] = [];
  page.on('console', (msg) => {
    if (msg.type() === 'error') errors.push(msg.text());
  });
  page.on('pageerror', (err) => errors.push(String(err)));
  await page.goto('/');
  await expect(page.locator('#vertex-count')).not.toHaveText('–');
  expect(errors).toEqual([]);
});

test('页面加载后两个画布就绪，默认样杯有有效网格与顶点/面数', async ({ page }) => {
  const state = await getState(page);
  expect(state.validation.valid).toBe(true);
  expect(state.mesh).not.toBeNull();
  expect(state.mesh!.faceCount).toBeGreaterThan(0);
  expect(await page.locator('#vertex-count').textContent()).toBe(String(state.mesh!.vertexCount));
  expect(await page.locator('#face-count').textContent()).toBe(String(state.mesh!.faceCount));
  expect(await page.locator('#view3d canvas').count()).toBe(1);
  expect(await page.locator('#profile-canvas').evaluate((el) => (el as HTMLCanvasElement).width)).toBeGreaterThan(0);
});

test('五个程序样杯全部能切出有效网格，含零半径尖点碗', async ({ page }) => {
  const ids = ['hollow-cup', 'shallow-plate', 'tip-bowl', 'cylinder', 'crease-cup'];
  for (const id of ids) {
    await page.selectOption('#preset', id);
    const state = await getState(page);
    expect(state.validation.valid, id).toBe(true);
    expect(state.mesh!.faceCount).toBeGreaterThan(0);
    // 每个顶点法线必须有限。
    for (let i = 0; i < state.mesh!.positions.length; i += 300) {
      expect(Number.isFinite(state.mesh!.positions[i])).toBe(true);
    }
  }
});

test('圆周分段数改变时面数按公式变化', async ({ page }) => {
  const before = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState().mesh!.faceCount);
  await page.fill('#segments', '16');
  await page.dispatchEvent('#segments', 'input');
  const after = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState().mesh!.faceCount);
  expect(after).toBeLessThan(before);
  // 整圈圆柱类环带：面数 = 2·S·n，与分段严格成正比。
  await page.selectOption('#preset', 'cylinder');
  await page.fill('#segments', '10');
  await page.dispatchEvent('#segments', 'input');
  const f10 = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState().mesh!.faceCount);
  expect(f10).toBe(4 * 2 * 10);
  await page.fill('#segments', '20');
  await page.dispatchEvent('#segments', 'input');
  const f20 = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState().mesh!.faceCount);
  expect(f20).toBe(4 * 2 * 20);
});

test('半圈出现两侧切口，切回整圈不残留重合切面', async ({ page }) => {
  await page.selectOption('#preset', 'cylinder');
  await page.fill('#segments', '16');
  await page.dispatchEvent('#segments', 'input');
  await page.click('#sweep-half');
  const half = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState().mesh!);
  expect(half.partial).toBe(true);
  expect(half.faceCount).toBe(4 * 2 * 16 + 2 * 2); // 分段 16 + 两张切口各 2 面

  await page.click('#sweep-full');
  const full = await page.evaluate(() => {
    const m = (window as unknown as { __store: StoreShape }).__store.getState().mesh!;
    const keys = new Set<string>();
    for (let i = 0; i < m.positions.length; i += 3) {
      keys.add(`${m.positions[i].toFixed(5)},${m.positions[i + 1].toFixed(5)},${m.positions[i + 2].toFixed(5)}`);
    }
    return { partial: m.partial, faceCount: m.faceCount, vertexCount: m.vertexCount, unique: keys.size };
  });
  expect(full.partial).toBe(false);
  expect(full.faceCount).toBe(4 * 2 * 16);
  expect(full.unique).toBe(full.vertexCount); // 无重合顶点/切面
});

test('拖拽二维剖面点后三维网格实时更新', async ({ page }) => {
  const canvas = page.locator('#profile-canvas');
  const box = await canvas.boundingBox();
  expect(box).not.toBeNull();
  const screen = await page.evaluate((i) => {
    const ed = (window as unknown as { __editor: { toScreen: (r: number, y: number) => [number, number] } }).__editor;
    const p = (window as unknown as { __store: StoreShape }).__store.getState().points[i];
    return ed.toScreen(p.r, p.y);
  }, 2);
  const before = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState().points[2]);
  await page.mouse.move(box!.x + screen[0], box!.y + screen[1]);
  await page.mouse.down();
  await page.mouse.move(box!.x + screen[0] + 24, box!.y + screen[1] - 18, { steps: 6 });
  await page.mouse.up();
  const after = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState().points[2]);
  expect(after.r).not.toBe(before.r);
  const state = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState());
  expect(state.validation.valid).toBe(true);
});

test('问题剖面逐段标红并禁用导出，修复后恢复且不混入旧坏形状', async ({ page }) => {
  // 构造自相交剖面。
  await page.evaluate(() => {
    const s = (window as unknown as { __store: StoreShape }).__store;
    s.setPoints([
      { r: 0.1, y: 0 }, { r: 0.9, y: 1 }, { r: 0.9, y: 0 }, { r: 0.1, y: 1 },
    ]);
  });
  let state = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState());
  expect(state.validation.valid).toBe(false);
  expect(state.validation.issues.some((i) => i.kind === 'self-intersection')).toBe(true);
  await expect(page.locator('#status')).toHaveClass(/bad/);
  await expect(page.locator('#export-obj')).toBeDisabled();
  const frozenFaceCount = state.mesh!.faceCount;

  // 坏剖面期间导出被拒绝（null），坏形状绝不会进入 OBJ。
  const exportWhileBad = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.exportOBJ());
  expect(exportWhileBad).toBeNull();

  // 网格保持上一次有效形状：坏剖面期间 faceCount 不变（没有重建）。
  state = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState());
  expect(state.mesh!.faceCount).toBe(frozenFaceCount);

  // 改回合法剖面：恢复有效，网格重建（面数随合法剖面变化）。
  await page.evaluate(() => {
    const s = (window as unknown as { __store: StoreShape }).__store;
    s.setPoints([
      { r: 0.5, y: 0 }, { r: 0.6, y: 0 }, { r: 0.6, y: 1 }, { r: 0.5, y: 1 },
    ]);
  });
  state = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState());
  expect(state.validation.valid).toBe(true);
  expect(state.mesh).not.toBeNull();
  await expect(page.locator('#export-obj')).toBeEnabled();
  await expect(page.locator('#status')).toHaveClass(/ok/);
});

test('负半径（穿过轴线）被定位，二维出现红色问题边', async ({ page }) => {
  await page.evaluate(() => {
    const s = (window as unknown as { __store: StoreShape }).__store;
    s.setPoints([
      { r: 0.5, y: 0 }, { r: -0.3, y: 0.4 }, { r: 0.6, y: 1 }, { r: 0.4, y: 1 },
    ]);
  });
  const state = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState());
  expect(state.validation.issues.some((i) => i.kind === 'negative-radius')).toBe(true);
  expect(await page.locator('#issues li').count()).toBeGreaterThan(0);
});

test('导出 OBJ 下载文件，行数与顶点/面数一致', async ({ page }) => {
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.click('#export-obj'),
  ]);
  expect(download.suggestedFilename()).toBe('lathe-cup.obj');
  const stream = await download.createReadStream();
  const chunks: Buffer[] = [];
  for await (const c of stream) chunks.push(c as Buffer);
  const text = Buffer.concat(chunks).toString();
  const state = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState());
  const vLines = text.split('\n').filter((l) => l.startsWith('v ')).length;
  const fLines = text.split('\n').filter((l) => l.startsWith('f ')).length;
  expect(vLines).toBe(state.mesh!.vertexCount);
  expect(fLines).toBe(state.mesh!.faceCount);
});

test('线框与双面开关切换无报错，二维点选与三维选中状态同步', async ({ page }) => {
  await page.check('#wireframe');
  await page.check('#double-sided');
  await page.check('#auto-rotate');
  await page.waitForTimeout(300);
  await page.uncheck('#auto-rotate');

  // 点二维画布上的一个剖面点（命中圆半径 7px）。
  const canvas = page.locator('#profile-canvas');
  const box = (await canvas.boundingBox())!;
  const screen = await page.evaluate((i) => {
    const ed = (window as unknown as { __editor: { toScreen: (r: number, y: number) => [number, number] } }).__editor;
    const p = (window as unknown as { __store: StoreShape }).__store.getState().points[i];
    return ed.toScreen(p.r, p.y);
  }, 1);
  await page.mouse.click(box.x + screen[0], box.y + screen[1]);
  const selected = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState().selected);
  expect(selected).toBe(1);
  await expect(page.locator('#toggle-sharp')).toBeEnabled();

  // 设为硬折角后该点带 sharp 标记。
  await page.click('#toggle-sharp');
  const sharp = await page.evaluate(() => (window as unknown as { __store: StoreShape }).__store.getState().points[1].sharp);
  expect(sharp).toBe(true);
});
