import { expect, test, type BrowserContext, type Page } from '@playwright/test';

/**
 * 端到端验证 5 条需求：
 * 1. 翻看与发布分离，图例/答案按步设置；控制端预览不外发
 * 2. 新展示窗口接到已发布那步；关闭重开一致；控制端离线时停在最后画面
 * 3. 两个展示窗口分别可辨；延迟一端快速跳步后收敛到最新
 * 4. 两控制页只有一个能发；原窗口退出后可接管，接管依据与画面可核对
 * 5. 倒回与改图例两组演示；按编号隔离场次
 */

let showCounter = 0;

function nextShowId(): string {
  showCounter += 1;
  return `9${String(Date.now()).slice(-4)}${showCounter}`;
}

async function openControl(context: BrowserContext, showId: string, program?: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`/#/control/${showId}${program ? `?program=${program}` : ''}`);
  await page.waitForSelector('[data-testid="control-page"]');
  return page;
}

async function openDisplay(context: BrowserContext, showId: string): Promise<Page> {
  const page = await context.newPage();
  await page.goto(`/#/show/${showId}`);
  await page.waitForSelector('[data-testid="display-page"]');
  return page;
}

async function publish(page: Page, stepNumber: number): Promise<void> {
  await page.getByTestId(`step-item-${stepNumber - 1}`).click();
  await page.getByTestId('publish-button').click();
  await expect(page.getByTestId('control-notice')).toContainText('已推送');
}

test.describe('科学演示控制端 / 展示端', () => {
  test('翻看不外发，推送才同步；图例与答案按步设置', async ({ context }) => {
    const showId = nextShowId();
    const control = await openControl(context, showId);
    const display = await openDisplay(context, showId);

    // 控制端翻到第 3 步但不推送
    await control.getByTestId('step-item-2').click();
    await expect(control.getByTestId('preview-card')).toContainText('水变成水蒸气');
    await expect(control.getByTestId('published-card')).toContainText('还没有发布过任何一步');
    await expect(display.getByTestId('display-waiting')).toBeVisible();

    // 仅预览不外发：展示端仍未收到任何画面
    await expect(display.getByTestId('display-stage')).toHaveCount(0);

    // 第 3 步默认：无图例、有答案
    await expect(control.getByTestId('legend-input')).toHaveCount(0);
    await control.getByTestId('toggle-legend').check();
    await control.getByTestId('legend-input').fill('液态 → 气态 · 水蒸气看不见（自定义）');

    await control.getByTestId('publish-button').click();
    await expect(control.getByTestId('control-notice')).toContainText('已推送');

    await expect(display.getByTestId('display-stage')).toBeVisible();
    await expect(display.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-3-boil');
    await expect(display.getByTestId('legend-text')).toHaveText('液态 → 气态 · 水蒸气看不见（自定义）');
    await expect(display.getByTestId('answer-panel')).toBeVisible();

    // 每一步的开关互相独立：回到第 1 步，图例应仍是它自己的默认值
    await control.getByTestId('step-item-0').click();
    await expect(control.getByTestId('legend-input')).toHaveValue('固态 · 水分子排得很紧');
    await expect(control.getByTestId('toggle-answer')).not.toBeChecked();
  });

  test('新展示窗口接到已发布画面；关闭重开一致；控制端离线保留最后画面', async ({ context }) => {
    const showId = nextShowId();
    const control = await openControl(context, showId);
    await publish(control, 2);

    const first = await openDisplay(context, showId);
    await expect(first.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-2-melt');
    await expect(first.getByTestId('display-stage')).toHaveAttribute('data-revision', '1');

    const second = await openDisplay(context, showId);
    await expect(second.getByTestId('display-stage')).toHaveAttribute('data-revision', '1');

    await second.close();
    const reopened = await openDisplay(context, showId);
    await expect(reopened.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-2-melt');

    // 关闭控制端 → 展示端仍显示最后画面，并标记控制端离线
    await control.close();
    await expect(reopened.getByTestId('display-badge')).toHaveAttribute('data-controller-online', 'false');
    await expect(reopened.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-2-melt');
    await expect(reopened.getByTestId('display-footnote')).toContainText('保留最后一次有效画面');
  });

  test('两个展示窗口可分别辨认；延迟一端快速跳两步后两边都停在最新', async ({ context }) => {
    const showId = nextShowId();
    const control = await openControl(context, showId);
    await publish(control, 1);

    const displayA = await openDisplay(context, showId);
    const displayB = await openDisplay(context, showId);
    await expect(displayA.getByTestId('display-stage')).toBeVisible();
    await expect(displayB.getByTestId('display-stage')).toBeVisible();

    // 控制端能分辨两个展示窗口，并且都同步在第 1 步
    await expect(control.getByTestId('display-ack-展示屏 A')).toContainText('第 1 步');
    await expect(control.getByTestId('display-ack-展示屏 B')).toContainText('第 1 步');

    // 让展示屏 A 慢 2.5 秒，然后连续快速跳两步（第 1 步 → 第 2 步 → 第 3 步）
    await control.getByTestId('delay-展示屏 A-2500').click();

    await publish(control, 2);
    await publish(control, 3);

    // 慢的一端还在旧画面，快的一端已经到最新——控制端能分别辨认它们停在哪一步
    await expect(displayB.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-3-boil');
    await expect(displayA.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-1-ice');
    await expect(control.getByTestId('display-sync-展示屏 A')).toHaveText('落后');
    await expect(control.getByTestId('display-sync-展示屏 B')).toHaveText('已同步');
    await expect(control.getByTestId('display-ack-展示屏 A')).toContainText('第 1 步');
    await expect(control.getByTestId('display-ack-展示屏 B')).toContainText('第 3 步');

    // 延迟结束后两端都收敛到最新发布（中间的第 2 步被跳过）
    await expect(control.getByTestId('display-ack-展示屏 A')).toContainText('第 3 步', { timeout: 15_000 });
    await expect(displayA.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-3-boil');
    await expect(displayA.getByTestId('display-stage')).toHaveAttribute('data-revision', '3');
    await expect(displayB.getByTestId('display-stage')).toHaveAttribute('data-revision', '3');

    // 控制端读到 A 已同步到最新版本
    await expect(control.getByTestId('published-revision')).toHaveText('v3');
    await expect(control.getByTestId('display-sync-展示屏 A')).toHaveText('已同步');
  });

  test('两个控制页只有一个能发；原窗口退出后接管，依据与画面可核对', async ({ context }) => {
    const showId = nextShowId();
    const controlA = await openControl(context, showId);
    await expect(controlA.getByTestId('publish-button')).toBeEnabled();
    await publish(controlA, 1);

    const controlB = await openControl(context, showId);
    await expect(controlB.getByTestId('publish-button')).toBeDisabled();
    await expect(controlB.getByTestId('control-message')).toContainText('只读');
    await expect(controlB.getByTestId('takeover-button')).toBeDisabled();

    // 原窗口退出 → B 可接管
    await controlA.close();
    await expect(controlB.getByTestId('takeover-button')).toBeEnabled();
    await controlB.getByTestId('takeover-button').click();
    await expect(controlB.getByTestId('publish-button')).toBeEnabled();
    await expect(controlB.getByTestId('takeover-basis')).toContainText('已释放');
    await expect(controlB.getByTestId('takeover-epoch')).toHaveText('2');
    await expect(controlB.getByTestId('takeover-screen')).toContainText('第 1 步');
    await expect(controlB.getByTestId('takeover-screen')).toContainText('v1');

    // 新控制窗口继续发布，展示端跟随
    const display = await openDisplay(context, showId);
    await publish(controlB, 2);
    await expect(display.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-2-melt');
    await expect(controlB.getByTestId('published-revision')).toHaveText('v2');
  });

  test('可倒回演示：往回发布能回去', async ({ context }) => {
    const showId = nextShowId();
    const control = await openControl(context, showId);
    const display = await openDisplay(context, showId);

    await publish(control, 3);
    await expect(display.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-3-boil');

    await publish(control, 1);
    await expect(display.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-1-ice');
    await expect(control.getByTestId('published-card')).toContainText('第 1 / 4 步');
  });

  test('发布后再改图例：同一画面修订升级', async ({ context }) => {
    const showId = nextShowId();
    const control = await openControl(context, showId, 'color-mix');
    const display = await openDisplay(context, showId);

    // 选颜色混合演示
    await expect(control.getByTestId('control-page')).toContainText('颜色的混合');
    await publish(control, 1);
    await expect(display.getByTestId('legend-text')).toHaveText('红 + 黄 → 橙');

    await control.getByTestId('legend-input').fill('红 + 黄 → 橙色（修订说明）');
    await control.getByTestId('publish-button').click();
    await expect(control.getByTestId('published-revision')).toHaveText('v2');
    await expect(display.getByTestId('legend-text')).toHaveText('红 + 黄 → 橙色（修订说明）');
    await expect(display.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'color-1-orange');
  });

  test('按演示编号隔离场次：关掉一场另一场继续', async ({ context }) => {
    const showA = nextShowId();
    const showB = nextShowId();

    const controlA = await openControl(context, showA);
    await publish(controlA, 2);
    const controlB = await openControl(context, showB);
    await publish(controlB, 4);

    const displayA = await openDisplay(context, showA);
    const displayB = await openDisplay(context, showB);
    await expect(displayA.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-2-melt');
    await expect(displayB.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-4-condense');

    // 关掉场次 A 的所有窗口，B 继续演示
    await controlA.close();
    await displayA.close();
    await publish(controlB, 1);
    await expect(displayB.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-1-ice');
  });

  test('首页可打开控制端与展示端', async ({ context }) => {
    const page = await context.newPage();
    await page.goto('/');
    await expect(page.getByTestId('home-page')).toBeVisible();

    const showId = nextShowId();
    await page.getByTestId('home-show-id').fill(showId);
    await page.getByTestId('home-program-color-mix').click();
    await page.getByTestId('home-open-control').click();
    await expect(page.getByTestId('control-page')).toBeVisible();
    await expect(page.getByTestId('control-page')).toContainText('颜色的混合');
    await expect(page).toHaveURL(new RegExp(`#/control/${showId}`));
  });
});

test.describe('离线与接管边界', () => {
  test('控制窗口卡住心跳超时后，另一窗口可以接管', async ({ context }) => {
    const showId = nextShowId();
    const controlA = await openControl(context, showId);
    await publish(controlA, 1);

    const controlB = await openControl(context, showId);
    await expect(controlB.getByTestId('takeover-button')).toBeDisabled();

    // 冻结 A 的脚本（相当于窗口卡住不再心跳），租约约 6 秒后过期
    const cdp = await context.newCDPSession(controlA);
    await cdp.send('Debugger.enable');
    await cdp.send('Debugger.pause');

    await expect(controlB.getByTestId('lease-health')).toHaveText('心跳超时', { timeout: 15_000 });
    await expect(controlB.getByTestId('takeover-button')).toBeEnabled();
    await controlB.getByTestId('takeover-button').click();
    await expect(controlB.getByTestId('takeover-basis')).toContainText('心跳');
    await expect(controlB.getByTestId('publish-button')).toBeEnabled();

    const display = await openDisplay(context, showId);
    await publish(controlB, 2);
    await expect(display.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-2-melt');
  });

  test('展示端刷新后仍停在同一发布版本', async ({ context }) => {
    const showId = nextShowId();
    const control = await openControl(context, showId);
    await publish(control, 2);
    await publish(control, 3);

    const display = await openDisplay(context, showId);
    await expect(display.getByTestId('display-stage')).toHaveAttribute('data-revision', '2');
    await display.reload();
    await display.waitForSelector('[data-testid="display-stage"]');
    await expect(display.getByTestId('display-stage')).toHaveAttribute('data-revision', '2');
    await expect(display.getByTestId('display-stage')).toHaveAttribute('data-step-id', 'water-3-boil');
  });
});

test.describe('后台标签页不误判', () => {
  test('原控制窗口切到后台、心跳被节流时，仍能回应存活探测，不被误接管', async ({ context }) => {
    const showId = nextShowId();
    const controlA = await openControl(context, showId);
    await publish(controlA, 1);

    const controlB = await openControl(context, showId);
    await expect(controlB.getByTestId('publish-button')).toBeDisabled();

    // 模拟“A 被切到后台、心跳定时器被节流”：让 A 的租约心跳写入被丢弃，
    // 但页面脚本和消息处理仍然活着（能回应存活探测）。
    await controlA.evaluate(() => {
      const proto = Storage.prototype;
      const nativeSetItem = proto.setItem;
      (window as unknown as { __restoreSetItem: () => void }).__restoreSetItem = () => {
        proto.setItem = nativeSetItem;
      };
      proto.setItem = function patchedSetItem(key: string, value: string) {
        if (typeof key === 'string' && key.includes(':lease:')) return;
        return nativeSetItem.call(this, key, value);
      };
    });

    // 心跳过期后，B 会探测 A；A 仍能回应 → 不应允许接管
    await expect(controlB.getByTestId('lease-health')).toHaveText('心跳超时', { timeout: 15_000 });
    await expect(controlB.getByTestId('holder-responsive')).toBeVisible({ timeout: 10_000 });
    await expect(controlB.getByTestId('takeover-button')).toBeDisabled();
    await expect(controlB.getByTestId('takeover-button')).toContainText('原控制窗口仍在线');

    // A 恢复心跳后继续持有控制权
    await controlA.evaluate(() => {
      (window as unknown as { __restoreSetItem: () => void }).__restoreSetItem();
    });
    await expect(controlB.getByTestId('lease-health')).toHaveText('在线', { timeout: 10_000 });
    await expect(controlB.getByTestId('takeover-button')).toBeDisabled();
  });
});
