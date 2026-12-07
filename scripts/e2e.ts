/**
 * 用本机 Chrome（puppeteer-core，不下载 Chromium）跑端到端验证。
 * 先 npm run build && npm run preview，再 node --experimental-strip-types scripts/e2e.ts
 */
import { setTimeout as delay } from 'node:timers/promises';
import puppeteer, { type Browser, type Page } from 'puppeteer-core';

const BASE_URL = 'http://localhost:4173';
const CHROME_PATH =
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';

let passed = 0;
let failed = 0;

function check(name: string, condition: boolean, detail = '') {
  if (condition) {
    passed += 1;
    console.log(`  ✓ ${name}`);
  } else {
    failed += 1;
    console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`);
  }
}

async function main() {
  const browser: Browser = await puppeteer.launch({
    executablePath: CHROME_PATH,
    headless: true,
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
  });
  const page: Page = await browser.newPage();
  await page.goto(BASE_URL, { waitUntil: 'networkidle0' });

  const radio = (form: string, value: string) =>
    `#${form} input[type=radio][name="collectionMethod"][value="${value}"]:not([data-proxy])`;
  // page.evaluate 内无法引用外层常量，浏览器侧统一用这两个字面量
  const VISIBLE_IN_A =
    '#form-a input[type=radio][name="collectionMethod"]:not([data-proxy])';
  const VISIBLE_IN_B =
    '#form-b input[type=radio][name="collectionMethod"]:not([data-proxy])';

  console.log('\n[1] 初始渲染：两个表单同名字段、各自起始值互不干扰');
  const initial = await page.evaluate((selA: string, selB: string) => {
    const fdA = new FormData(document.querySelector('#form-a')!);
    const fdB = new FormData(document.querySelector('#form-b')!);
    return {
      a: fdA.get('collectionMethod'),
      b: fdB.get('collectionMethod'),
      countA: document.querySelectorAll(selA).length,
      countB: document.querySelectorAll(selB).length,
      proxyA: document.querySelectorAll('#form-a input[data-proxy]').length,
      proxyB: document.querySelectorAll('#form-b input[data-proxy]').length,
    };
  }, VISIBLE_IN_A, VISIBLE_IN_B);
  check('表单 A 共 4 个可见段，起始值 api，且因必填有 1 个校验代理', initial.countA === 4 && initial.a === 'api' && initial.proxyA === 1, JSON.stringify(initial));
  check('表单 B 共 3 个可见段，起始值 upload，且因非必填没有代理', initial.countB === 3 && initial.b === 'upload' && initial.proxyB === 0, JSON.stringify(initial));

  console.log('\n[2] 原生提交：通过校验后展示 FormData 字段及值');
  await page.click('#form-a button[type=submit]');
  await page.waitForSelector('#form-a [data-testid=result]');
  const submitA = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#form-a [data-testid=result] tbody tr')].map(
      (tr) => [...tr.querySelectorAll('td')].map((td) => td.textContent?.trim()),
    );
    return rows;
  });
  check(
    '表单 A 提交结果含 pageName 与 collectionMethod=api',
    JSON.stringify(submitA).includes('collectionMethod') &&
      JSON.stringify(submitA).includes('api'),
    JSON.stringify(submitA),
  );

  console.log('\n[3] 单段禁用：已选中的段变不可用，提交始终按当前可用状态处理');
  await page.click('#form-a .toggles label:nth-of-type(1) input[type=checkbox]');
  const disabledState = await page.evaluate(() => {
    const api = document.querySelector<HTMLInputElement>('#form-a input[value=api]')!;
    const proxy = document.querySelector<HTMLInputElement>('#form-a input[data-proxy]')!;
    const fd = new FormData(document.querySelector('#form-a')!);
    const label = api.closest('label')!;
    return {
      inputDisabled: api.disabled,
      // 浏览器会取消“被禁用的已选 radio”的 checked；失效视觉由 React 依据 value 维持
      checked: api.checked,
      // 无有效选择：代理未勾选且保持启用，准备触发 valueMissing
      proxyChecked: proxy.checked,
      proxyEnabled: !proxy.disabled,
      proxyType: proxy.type,
      fieldPresent: fd.has('collectionMethod'),
      staleBadge: label.querySelector('.seg__stale-badge')?.textContent ?? null,
      note: document.querySelector('#form-a .seg__stale-note')?.textContent ?? null,
    };
  });
  check('api 段被 React 置为 disabled（其 checked 保留，区别于浏览器原生 fieldset 路径）', disabledState.inputDisabled && disabledState.checked, JSON.stringify(disabledState));
  check('失效视觉仍保留（“已失效”徽标由 React 依据当前 value 维持）', disabledState.staleBadge === '已失效' && Boolean(disabledState.note), JSON.stringify(disabledState));
  check('代理为启用且未勾选的 checkbox（不进 FormData，待触发 required）', disabledState.proxyType === 'checkbox' && disabledState.proxyEnabled && !disabledState.proxyChecked, JSON.stringify(disabledState));
  check('FormData 完全不含该字段（无有效选择）', !disabledState.fieldPresent, JSON.stringify(disabledState));

  console.log('\n[4] 无有效选择 + 必填：浏览器原生校验拦截、气泡可定位到控件');
  const invalidState = await page.evaluate(() => {
    const form = document.querySelector<HTMLFormElement>('#form-a')!;
    const proxy = document.querySelector<HTMLInputElement>('#form-a input[data-proxy]')!;
    return {
      formValid: form.checkValidity(),
      proxyValueMissing: proxy.validity.valueMissing,
      proxyWillValidate: proxy.willValidate,
    };
  });
  check('form.checkValidity() 为 false', !invalidState.formValid, JSON.stringify(invalidState));
  check('启用的代理处于 valueMissing 且参与约束校验', invalidState.proxyValueMissing && invalidState.proxyWillValidate, JSON.stringify(invalidState));
  await page.click('#form-a button[type=submit]');
  await delay(150);
  const bubble = await page.evaluate(() => {
    const proxy = document.querySelector<HTMLInputElement>('#form-a input[data-proxy]')!;
    const firstEnabled = document.querySelector<HTMLInputElement>(
      '#form-a input[type=radio][name=collectionMethod]:not(:disabled)',
    )!;
    return {
      // 代理收到校验焦点后转交第一个可见可用段
      activeIsVisibleRadio: document.activeElement === firstEnabled,
      proxyMessage: proxy.validationMessage,
      hasBubble: proxy.validationMessage.length > 0,
    };
  });
  check('提交后焦点定位到组内第一个可见可用段', bubble.activeIsVisibleRadio, JSON.stringify(bubble));
  check('存在浏览器原生校验提示，且文案为贴合分段控件的自定义提示', bubble.hasBubble && bubble.proxyMessage.includes('采集方式'), JSON.stringify(bubble));

  console.log('\n[5] 重新选择可用段后可正常提交');
  await page.click(radio('form-a', 'manual'));
  await page.click('#form-a button[type=submit]');
  await delay(100);
  const submitManual = await page.evaluate(
    () => new FormData(document.querySelector('#form-a')!).get('collectionMethod'),
  );
  check('改选 manual 后提交值为 manual', submitManual === 'manual', String(submitManual));

  console.log('\n[6] 重置：radio 与派生状态回到起始值');
  // 恢复 api 段可用，改选别的值后 reset，应回到起始值 api
  await page.click('#form-a .toggles label:nth-of-type(1) input[type=checkbox]');
  await page.click(radio('form-a', 'manual'));
  await page.click('#form-a button[type=reset]');
  await delay(100);
  const afterReset = await page.evaluate(() => {
    const api = document.querySelector<HTMLInputElement>('#form-a input[value=api]')!;
    const fd = new FormData(document.querySelector('#form-a')!);
    return { checked: api.checked, value: fd.get('collectionMethod') };
  });
  check('重置后回到起始值 api', afterReset.checked && afterReset.value === 'api', JSON.stringify(afterReset));

  console.log('\n[7] 键盘：Tab 进出整组、方向键浏览跳过禁用段、回车/空格确定');
  await page.click('#form-a .toggles label:nth-of-type(1) input[type=checkbox]'); // 再禁用 api
  // Tab 进入：从组内第一个可用段的前一个可聚焦元素开始，按一次 Tab 应落到组内
  await page.focus('#form-a input[name=pageName]');
  await page.keyboard.press('Tab');
  const entered = await page.evaluate(() => {
    const el = document.activeElement as HTMLInputElement;
    return (
      el.type === 'radio' &&
      el.name === 'collectionMethod' &&
      el.form?.id === 'form-a' &&
      !el.hasAttribute('data-proxy')
    );
  });
  check('Tab 能进入整组，且焦点落在可见 radio 上（代理不占 tab 位）', entered);
  // 从第一个可用段 auto 开始，按右方向键应跳过禁用的 api，落到 manual 并选中
  await page.focus(radio('form-a', 'auto'));
  await page.keyboard.press('ArrowRight');
  const afterArrow = await page.evaluate(() => {
    const el = document.activeElement as HTMLInputElement;
    return { value: el.value, checked: el.checked };
  });
  check('方向键移动并选中下一个可用段（跳过禁用的 api）', afterArrow.checked && afterArrow.value === 'manual', JSON.stringify(afterArrow));
  // 再按一次 Tab 应直接离开整组（组内只有一个 Tab 停留位）
  await page.keyboard.press('Tab');
  const leftGroup = await page.evaluate(() => {
    const el = document.activeElement as HTMLElement;
    return !(el instanceof HTMLInputElement && el.type === 'radio' && el.name === 'collectionMethod');
  });
  check('再按 Tab 离开整组', leftGroup);
  // 空格确定：纯键盘把焦点移到 offline 后按空格
  await page.focus(radio('form-a', 'offline'));
  await page.keyboard.press('Space');
  const afterSpace = await page.evaluate(
    () => new FormData(document.querySelector('#form-a')!).get('collectionMethod'),
  );
  check('空格选中 offline', afterSpace === 'offline', String(afterSpace));
  // 回车确定：先用方向键把焦点移到未选中的 auto（此时选中 manual），再按回车
  await page.focus(radio('form-a', 'manual'));
  await page.keyboard.press('ArrowLeft'); // auto 在 manual 左侧且可用
  await page.keyboard.press('Enter');
  const afterEnter = await page.evaluate(
    () => new FormData(document.querySelector('#form-a')!).get('collectionMethod'),
  );
  check('回车把焦点所在的未选中段 auto 选中', afterEnter === 'auto', String(afterEnter));
  // Home/End 便利键
  await page.focus(radio('form-a', 'manual'));
  await page.keyboard.press('Home');
  const afterHome = await page.evaluate(() => {
    const el = document.activeElement as HTMLInputElement;
    return { value: el.value, checked: el.checked };
  });
  check('Home 跳到首个可用段 auto 并选中', afterHome.value === 'auto' && afterHome.checked, JSON.stringify(afterHome));

  console.log('\n[8] 移走控件再放回：绑定正确，提交与必填按挂载状态工作');
  // 先选一个值，再移走
  await page.click(radio('form-a', 'manual'));
  await page.click('#form-a .toggles label:nth-of-type(2) input[type=checkbox]');
  await page.waitForSelector('#form-a [data-testid=seg-a-removed]');
  const removedState = await page.evaluate(() => {
    // 控件（含校验代理）整体卸载：表单里不再有任何同名字段
    const named = document.querySelectorAll('#form-a input[name=collectionMethod]').length;
    const fd = new FormData(document.querySelector('#form-a')!);
    const form = document.querySelector<HTMLFormElement>('#form-a')!;
    return { named, hasField: fd.has('collectionMethod'), valid: form.checkValidity() };
  });
  check('移走后无任何同名字段、FormData 无此字段、表单无约束冲突', removedState.named === 0 && !removedState.hasField && removedState.valid, JSON.stringify(removedState));
  // 放回：先恢复 api 段可用（否则起始值 api 仍处于禁用态，required 会正确拦截），
  // 再重新挂载，验证按起始值恢复并重新绑定到 form-a
  await page.click('#form-a .toggles label:nth-of-type(1) input[type=checkbox]');
  await page.click('#form-a .toggles label:nth-of-type(2) input[type=checkbox]');
  await page.waitForSelector('#form-a .seg__group');
  const restoredState = await page.evaluate((selA: string) => {
    const fd = new FormData(document.querySelector('#form-a')!);
    const visible = document.querySelectorAll(selA).length;
    const form = document.querySelector<HTMLFormElement>('#form-a')!;
    const boundToA = [...document.querySelectorAll(selA)].every(
      (i) => (i as HTMLInputElement).form?.id === 'form-a',
    );
    return { visible, value: fd.get('collectionMethod'), valid: form.checkValidity(), boundToA };
  }, VISIBLE_IN_A);
  check('放回后 4 段重新绑定到 form-a、按新挂载的起始值 api 选中、校验通过', restoredState.visible === 4 && restoredState.value === 'api' && restoredState.valid && restoredState.boundToA, JSON.stringify(restoredState));
  // 代理此时应勾选并禁用（有效选择 api 存在），且不污染 FormData
  const proxyAfterRestore = await page.evaluate(() => {
    const proxy = document.querySelector<HTMLInputElement>('#form-a input[data-proxy]')!;
    return proxy.checked && proxy.disabled;
  });
  check('放回后有效选择存在，校验代理已勾选并禁用（满足 required 且不进 FormData）', proxyAfterRestore);

  console.log('\n[9a] 表单 B：可清空（非必填，空值也能提交并在结果区标明）');
  const clearBefore = await page.evaluate(
    () => new FormData(document.querySelector('#form-b')!).get('collectionMethod'),
  );
  check('表单 B 起始值 upload', clearBefore === 'upload', String(clearBefore));
  await page.click('#form-b .seg__clear');
  const afterClear = await page.evaluate((selB: string) => {
    const fd = new FormData(document.querySelector('#form-b')!);
    const anyChecked = [...document.querySelectorAll(selB)].some(
      (i) => (i as HTMLInputElement).checked,
    );
    return {
      value: fd.get('collectionMethod'),
      anyChecked,
      valid: document.querySelector<HTMLFormElement>('#form-b')!.checkValidity(),
    };
  }, VISIBLE_IN_B);
  check('清空后无可见选中、FormData 无字段、非必填所以表单仍有效', afterClear.value === null && !afterClear.anyChecked && afterClear.valid, JSON.stringify(afterClear));
  await page.click('#form-b button[type=submit]');
  await page.waitForSelector('#form-b [data-testid=result]');
  const submitEmpty = await page.evaluate(() => {
    const rows = [...document.querySelectorAll('#form-b [data-testid=result] tbody tr')].map((tr) => tr.textContent);
    return JSON.stringify(rows);
  });
  check('空值提交结果区明确显示该字段无有效值', submitEmpty.includes('无有效值'), submitEmpty);
  // 重新选回 upload，供后续 fieldset 场景使用
  await page.click(radio('form-b', 'upload'));

  console.log('\n[9b] 表单 B：fieldset 整区禁用，整组级联、按当前可用状态提交');
  await page.click('#form-b .toggles input[type=checkbox]');
  await delay(50); // 等 MutationObserver 回调把组内控件置为 disabled
  const fieldsetState = await page.evaluate((selB: string) => {
    // 组件感知 fieldset.disabled 后，主动把可见段、清除按钮置为 disabled
    const visible = [...document.querySelectorAll<HTMLInputElement>(selB)];
    const proxy = document.querySelector<HTMLInputElement>('#form-b input[data-proxy]');
    const clearBtn = document.querySelector<HTMLButtonElement>('#form-b .seg__clear')!;
    const fieldset = document.querySelector<HTMLFieldSetElement>('#form-b fieldset')!;
    const group = document.querySelector('#form-b [role=radiogroup]')!;
    const upload = document.querySelector<HTMLInputElement>('#form-b input[value=upload]')!;
    const fd = new FormData(document.querySelector('#form-b')!);
    return {
      fieldsetDisabled: fieldset.disabled,
      visibleDisabled: visible.every((i) => i.disabled),
      clearDisabled: clearBtn.disabled,
      ariaDisabled: group.getAttribute('aria-disabled'),
      noProxy: proxy === null,
      // React 主动给起始选中段加 disabled：与浏览器原生 fieldset 路径不同，
      // 这里 checked 保留，配合“已失效”徽标提示该选择已不可用
      uploadChecked: upload.checked,
      staleBadge: upload.closest('label')?.querySelector('.seg__stale-badge')?.textContent ?? null,
      fieldAbsent: !fd.has('collectionMethod') || fd.get('collectionMethod') === '',
    };
  }, VISIBLE_IN_B);
  check('fieldset 禁用后所有可见段与清除按钮被组件主动禁用', fieldsetState.fieldsetDisabled && fieldsetState.visibleDisabled && fieldsetState.clearDisabled, JSON.stringify(fieldsetState));
  check('radiogroup 带 aria-disabled，且非必填不渲染代理', fieldsetState.ariaDisabled === 'true' && fieldsetState.noProxy, JSON.stringify(fieldsetState));
  check('起始选中段保留 checked 与“已失效”视觉，但因 disabled 不进 FormData', fieldsetState.uploadChecked && fieldsetState.staleBadge === '已失效' && fieldsetState.fieldAbsent, JSON.stringify(fieldsetState));
  // 解除禁用后值恢复可提交
  await page.click('#form-b .toggles input[type=checkbox]');
  const reEnabled = await page.evaluate(
    () => new FormData(document.querySelector('#form-b')!).get('collectionMethod'),
  );
  check('解除 fieldset 禁用后起始值 upload 恢复并可提交', reEnabled === 'upload', String(reEnabled));

  console.log('\n[10] 无障碍名称：外部标签与辅助说明不改控件内部即可读出');
  const a11y = await page.evaluate(() => {
    const groupB = document.querySelector('#form-b [role=radiogroup]')!;
    const groupA = document.querySelector('#form-a [role=radiogroup]')!;
    const firstRadioB = document.querySelector<HTMLInputElement>('#form-b input[value=crawler]')!;
    return {
      groupBLabel: groupB.getAttribute('aria-labelledby'),
      groupBDesc: groupB.getAttribute('aria-describedby'),
      groupALabel: groupA.getAttribute('aria-labelledby'),
      radioName: firstRadioB.labels?.[0]?.textContent?.trim(),
      labelText: document.querySelector('#siteb-label')?.textContent,
      hintText: document.querySelector('#siteb-hint')?.textContent?.slice(0, 6),
    };
  });
  check('radiogroup 通过 aria-labelledby 关联外部标签', a11y.groupBLabel === 'siteb-label' && Boolean(a11y.labelText?.includes('外部标签')), JSON.stringify(a11y));
  check('radiogroup 通过 aria-describedby 关联外部辅助说明', a11y.groupBDesc === 'siteb-hint' && Boolean(a11y.hintText), JSON.stringify(a11y));
  check('每个 radio 经 label 元素拥有可朗读名称', a11y.radioName === '站内爬虫', JSON.stringify(a11y));
  check('表单 A 同样使用外部标签 id 关联', a11y.groupALabel === 'sitea-label', JSON.stringify(a11y));

  console.log('\n[11] 两个表单同名提交互不串扰');
  await page.click(radio('form-a', 'auto'));
  await page.click(radio('form-b', 'webhook'));
  const both = await page.evaluate(() => ({
    a: new FormData(document.querySelector('#form-a')!).get('collectionMethod'),
    b: new FormData(document.querySelector('#form-b')!).get('collectionMethod'),
  }));
  check('form-a=auto 且 form-b=webhook，各自独立', both.a === 'auto' && both.b === 'webhook', JSON.stringify(both));

  await browser.close();
  console.log(`\n结果：${passed} 通过 / ${failed} 失败`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
