// 三个真人在 Chrome 里会做的动作：冷开、填一条、打开导入并检查。
// 另加一个「直接进入二级页」的场景，用来证明拆分版延后的代码依然有用。

export const PHASES = {
  cold: { id: 'cold', label: '冷开录入页' },
  record: { id: 'record', label: '填一条记录' },
  import: { id: 'import', label: '打开导入并检查' },
  secondary: { id: 'secondary', label: '直接进入二级页' },
};

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

async function waitFor(page, selector, timeout = 5000) {
  await page.waitForSelector(selector, { timeout });
}

// 用元素自身的 DOM click() 触发真实事件链。
// 说明：CDP 的 takePreciseCoverage 会清零计数，之后再走「坐标命中检查」的鼠标点击，
// puppeteer 可能判定按钮不可点。这里不依赖几何坐标，但仍走浏览器真实的事件分发。
async function clickEl(page, selector) {
  await page.waitForSelector(selector, { timeout: 5000 });
  await page.evaluate((sel) => {
    const el = document.querySelector(sel);
    if (!el) throw new Error('missing ' + sel);
    el.click();
  }, selector);
}

// 真实键盘输入：聚焦输入框 → 退格清空 → 逐字敲 → 按 Tab 触发失焦（改值发生在 blur）。
async function typeAndBlur(page, selector, text) {
  await page.click(selector);
  const length = await page.$eval(selector, (el) => el.value.length);
  for (let i = 0; i < length; i += 1) await page.keyboard.press('Backspace');
  await page.type(selector, text, { delay: 15 });
  await page.keyboard.press('Tab');
}

const cold = {
  ...PHASES.cold,
  async act({ page, url }) {
    await page.goto(url, { waitUntil: 'load' });
    await waitFor(page, '#entry-form');
  },
  async snapshot(page) {
    return page.evaluate(() => ({
      hasEntry: !!document.querySelector('#entry-form'),
      hasImported: !!window.__importState,
      entryState: window.__entryState,
    }));
  },
};

const record = {
  ...PHASES.record,
  async act({ page, samples }) {
    // 「载入样例」按钮走与真实输入相同的处理路径；再手敲一个多余小数位触发改值。
    await clickEl(page, '#entry-sample-kind');
    await page.select('#entry-sample-kind', 'valid');
    await clickEl(page, '#entry-sample');
    await waitFor(page, '#field-value[data-field="value"]');
    await typeAndBlur(page, '#field-value', '6.3456');
    await clickEl(page, '#entry-submit');
  },
  async snapshot(page) {
    return page.evaluate(() => ({ ...window.__entryState, sample: window.__sampleMeta ?? null }));
  },
};

const importPhase = {
  ...PHASES.import,
  async act(ctx) {
    const { page } = ctx;
    const s = async (label, fn) => { importPhase.lastStep = label; await fn(); };
    // 一级页按钮 → 第二入口。拆分版此时才下载二级页模块。
    await s('open-secondary', () => clickEl(page, '#entry-open-secondary'));
    await s('wait-import-input', () => waitFor(page, '#import-input'));
    await s('import-sample', () => clickEl(page, '#import-sample'));
    await s('import-check', () => clickEl(page, '#import-check'));
    await s('wait-import-table', () => waitFor(page, '#import-table'));
    // 复核标签页：载入样例、逐条确认/退回、批量提交。
    await s('tab-review', () => clickEl(page, '#tab-review'));
    await s('review-sample', () => clickEl(page, '#review-sample'));
    await s('wait-review-table', () => waitFor(page, '#review-table'));
    for (const id of ['R-1', 'R-2', 'R-3', 'R-4']) {
      await s(`approve-${id}`, () => clickEl(page, `[data-approve="${id}"]`));
    }
    await s('review-submit', () => clickEl(page, '#review-submit'));
  },
  async snapshot(page) {
    const secondary = typeof window.__secondaryState === 'function' ? window.__secondaryState() : null;
    return page.evaluate(
      () => ({
        import: window.__importState,
        review: window.__reviewState,
        status: document.querySelector('#review-status')?.textContent ?? '',
      }),
    );
  },
};

const directSecondary = {
  ...PHASES.secondary,
  async act({ page, baseUrl }) {
    // 直接进入二级页：先打开导入标签页并检查样例，再切到复核面板操作。
    await page.goto(`${baseUrl}/?goto=secondary&pane=import&sample=import`, { waitUntil: 'load' });
    await waitFor(page, '#import-input');
    await clickEl(page, '#import-check');
    await waitFor(page, '#import-table');
    await clickEl(page, '#tab-review');
    await clickEl(page, '#review-sample');
    await waitFor(page, '#review-table');
    for (const id of ['R-1', 'R-2', 'R-3', 'R-4']) await clickEl(page, `[data-reject="${id}"]`);
    await clickEl(page, '#review-submit');
    await clickEl(page, '#tab-import');
    await clickEl(page, '#import-sample');
    await clickEl(page, '#import-check');
    await waitFor(page, '#import-table');
  },
  async snapshot(page) {
    return page.evaluate(() => ({
      import: window.__importState,
      review: window.__reviewState,
      status: document.querySelector('#review-status')?.textContent ?? '',
    }));
  },
};

export const normalScenario = {
  id: 'normal',
  title: '普通录入路径：冷开 → 填一条 → 打开导入并检查',
  phases: [cold, record, importPhase],
};

export const directSecondaryScenario = {
  id: 'direct-secondary',
  title: '直接进入二级页（验证延后代码依然有用）',
  phases: [directSecondary],
};
