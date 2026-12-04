/**
 * 浏览器 E2E（playwright-core + 本机 Google Chrome）：
 * 驱动真实页面走完 载入 → 对应 → 读法 → 定位 → 冲突裁决 → 下载，
 * 并把下载的两份 CSV 用应用同款解析器回对 samples 原稿。
 * 前置：npm run build 且预览服务已在 4173 端口运行（npm run preview）。
 */
import { chromium } from 'playwright-core';
import { mkdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { parseCSV, guessDelimiter } from '../src/lib/csv';

const BASE = process.env.BASE_URL ?? 'http://127.0.0.1:4173/';
const outDir = path.resolve('tmp/e2e-downloads');
const shotDir = path.resolve('tmp/e2e-shots');
mkdirSync(outDir, { recursive: true });
mkdirSync(shotDir, { recursive: true });

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ✓ ${name}`);
  else {
    failures += 1;
    console.error(`  ✗ ${name}${detail ? ` —— ${detail}` : ''}`);
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true });
const context = await browser.newContext({ acceptDownloads: true, viewport: { width: 1440, height: 950 } });
const page = await context.newPage();
const consoleErrors: string[] = [];
page.on('console', (msg) => {
  if (msg.type() === 'error') consoleErrors.push(msg.text());
});
page.on('pageerror', (err) => consoleErrors.push(`PAGEERROR: ${err.message}`));

try {
  console.log('\n[E2E 1] 打开页面并一键载入两份样稿');
  await page.goto(BASE, { waitUntil: 'networkidle' });
  await page.locator('.brand h1').waitFor({ timeout: 8000 });
  check('顶部品牌标题可见', await page.locator('.brand h1').isVisible());

  await page.getByRole('button', { name: /一键载入两份样稿/ }).click();
  await page.waitForTimeout(500);
  check('两张稿卡都显示「已载入」', (await page.locator('.source-card .badge-green', { hasText: '已载入' }).count()) === 2);
  check('甲稿第 13 行空白行标记可见', await page.locator('#source-card-A .raw-line[data-line="13"] .line-tag.tag-blank').isVisible());
  check('甲稿引号续行标记可见', (await page.locator('#source-card-A .line-tag.tag-quote-line', { hasText: '引号续行' }).count()) >= 1);
  check('甲稿分隔符高亮节点存在', (await page.locator('#source-card-A .tok-delim').count()) > 20);
  check('甲稿引号高亮节点存在', (await page.locator('#source-card-A .tok-quote').count()) >= 5);
  check('乙稿分隔符下拉处于「自动猜测」且当前为分号',
    (await page.locator('#delim-B').inputValue()) === '__auto__' &&
    (await page.locator('#delim-B option:checked').textContent())?.includes('分号') === true,
    await page.locator('#delim-B option:checked').textContent() ?? '');
  check('甲稿分隔符下拉处于「自动猜测」且当前为逗号',
    (await page.locator('#delim-A').inputValue()) === '__auto__' &&
    (await page.locator('#delim-A option:checked').textContent())?.includes('逗号') === true,
    await page.locator('#delim-A option:checked').textContent() ?? '');
  await page.screenshot({ path: path.join(shotDir, '01-load.png'), fullPage: true });

  console.log('\n[E2E 2] 手动改分隔符再恢复，原稿不动');
  await page.locator('#delim-A').selectOption(';');
  await page.waitForTimeout(200);
  check('手动覆盖后出现「分隔符手动」徽章', await page.locator('#source-card-A .source-title .badge-amber', { hasText: '分隔符手动' }).isVisible());
  check('改分号后列数统计塌缩为 1（解析已重算）',
    (await page.locator('#source-card-A .stat-chips .chip-teal b').first().textContent())?.trim() === '1',
    await page.locator('#source-card-A .stat-chips .chip-teal b').first().textContent() ?? '');
  await page.locator('#delim-A').selectOption('__auto__');
  await page.waitForTimeout(200);
  check('恢复自动后手动徽章消失', (await page.locator('#source-card-A .source-title .badge-amber', { hasText: '分隔符手动' }).count()) === 0);
  check('恢复自动后列数回到 5',
    (await page.locator('#source-card-A .stat-chips .chip-teal b').first().textContent())?.trim() === '5');
  await page.waitForTimeout(3400);
  check('Toast 在约 3.2 秒后自动消失', (await page.locator('.toast-host .toast').count()) === 0);

  console.log('\n[E2E 3] 列对应与切换沿用提醒');
  await page.locator('.step-item').nth(1).click();
  await page.locator('.carry-card').waitFor({ timeout: 5000 });
  check('切换提醒卡片出现', await page.locator('.carry-card', { hasText: '切换样稿提醒' }).isVisible());
  check('提醒指出 B 的日期列位在 A 上错位（本稿该列是样品号）',
    await page.locator('.carry-card', { hasText: '列位还在，但本稿该列是「样品号」' }).isVisible());
  check('提供按同名列套用（第 1 列）按钮', await page.getByRole('button', { name: /按同名列套用（第 1 列）/ }).first().isVisible());
  const readingSelect = page.getByLabel('读数列对应');
  await readingSelect.selectOption('3'); // 第 4 列：第二个「读数」
  await page.waitForTimeout(150);
  check('读数改选第 4 列后状态徽章显示第 4 列', await page.locator('.mapping-role-row').nth(2).locator('.badge-green', { hasText: '第 4 列' }).isVisible());
  await page.screenshot({ path: path.join(shotDir, '02-mapping.png'), fullPage: true });
  await readingSelect.selectOption('2'); // 回到第一个「读数」（默认故事线）
  await page.waitForTimeout(100);

  console.log('\n[E2E 4] 读法切换实时重算 + 定位回原行');
  await page.locator('.step-item').nth(2).click();
  await page.locator('.issue-table').waitFor({ timeout: 5000 });
  const readingModeSelect = page.locator('.mode-block').nth(1).locator('select');
  await readingModeSelect.selectOption('integer');
  await page.waitForTimeout(300);
  check('切到仅整数后出现「N 个条目判定变化」提示',
    /读法已调整：\d+ 个条目的判定发生变化/.test(await page.locator('.notice-info').first().textContent() ?? ''));
  await page.screenshot({ path: path.join(shotDir, '03-review-mode.png'), fullPage: true });
  await readingModeSelect.selectOption('auto');
  await page.waitForTimeout(200);
  await page.getByRole('button', { name: /定位原行/ }).first().click();
  await page.locator('#source-card-A .raw-line.locate-hit').first().waitFor({ timeout: 6000 });
  check('定位后跳回第 1 步并高亮原稿物理行', (await page.locator('#source-card-A .raw-line.locate-hit').count()) >= 1);
  await page.screenshot({ path: path.join(shotDir, '03b-locate.png') });

  console.log('\n[E2E 5] 合并冲突逐组裁决与撤销');
  await page.locator('.step-item').nth(3).click();
  await page.locator('.conflict-card').first().waitFor({ timeout: 6000 });
  check('冲突组标题为 3 组', await page.locator('.card-title', { hasText: '冲突裁决 · 3 组' }).isVisible());
  check('初始待决定统计为 3', (await page.locator('.stat').filter({ hasText: '待决定' }).locator('.stat-value').textContent())?.trim() === '3');
  await page.screenshot({ path: path.join(shotDir, '04-merge.png'), fullPage: true });

  await page.getByRole('button', { name: '全部保留稿 A' }).click();
  await page.waitForTimeout(250);
  check('一键全保 A 后 3 张冲突卡均为已解决样式', (await page.locator('.conflict-card.resolved').count()) === 3);
  check('待决定归零', (await page.locator('.stat').filter({ hasText: '待决定' }).locator('.stat-value').textContent())?.trim() === '0');

  await page.locator('.conflict-card').first().getByRole('button', { name: /撤销本组选择/ }).click();
  await page.waitForTimeout(250);
  check('单组撤销后该卡回到待决定', (await page.locator('.conflict-card:not(.resolved)').count()) === 1);
  check('待决定回到 1', (await page.locator('.stat').filter({ hasText: '待决定' }).locator('.stat-value').textContent())?.trim() === '1');
  await page.locator('.conflict-card:not(.resolved) .entry-card').first().click();
  await page.waitForTimeout(200);
  check('重新点选一侧后冲突全部解决', (await page.locator('.conflict-card.resolved').count()) === 3);
  check('最终将收入 10 行', (await page.locator('.stat').filter({ hasText: '最终将收入' }).locator('.stat-value').textContent())?.trim() === '10');

  console.log('\n[E2E 6] 导出下载并回对原稿');
  await page.locator('.step-item').nth(4).click();
  await page.locator('.check-panel.ok').waitFor({ timeout: 6000 });
  const checkText = await page.locator('.check-panel').textContent();
  check('页面内回对自检通过（10 条）', /通过（10 条有效行全部对得回原稿）/.test(checkText ?? ''), checkText?.slice(0, 120));
  await page.screenshot({ path: path.join(shotDir, '05-export.png'), fullPage: true });

  const [acceptedDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.getByRole('button', { name: /下载有效行 CSV/ }).click(),
  ]);
  const acceptedPath = path.join(outDir, 'accepted.csv');
  await acceptedDownload.saveAs(acceptedPath);
  check('有效行 CSV 已下载', (await import('node:fs')).existsSync(acceptedPath));

  const [excludedDownload] = await Promise.all([
    page.waitForEvent('download', { timeout: 15000 }),
    page.getByRole('button', { name: /下载未收入清单 CSV/ }).click(),
  ]);
  const excludedPath = path.join(outDir, 'excluded.csv');
  await excludedDownload.saveAs(excludedPath);
  check('未收入清单 CSV 已下载', (await import('node:fs')).existsSync(excludedPath));

  // 用应用同款解析器校验下载物
  const acceptedText = readFileSync(acceptedPath, 'utf8').replace(/^﻿/, '');
  const acceptedParsed = parseCSV(acceptedText, ',');
  const accRows = acceptedParsed.records.slice(1).filter((r) => !r.isBlankLine);
  check('下载的有效行 CSV 解析出 10 条数据行', accRows.length === 10, `got ${accRows.length}`);
  const accHeader = acceptedParsed.records[0]!.fields;
  const col = (row: { fields: string[] }, name: string) => row.fields[accHeader.indexOf(name)] ?? '';

  const sampleAText = readFileSync(path.resolve('samples/measured-a.csv'), 'utf8');
  const pa = parseCSV(sampleAText, guessDelimiter(sampleAText).delimiter);
  const originS005 = pa.records[5]!; // 甲稿 S-005，多行引号记录
  const originS007 = pa.records.find((r) => r.fields[1] === 'S-007')!;
  const exportedS005 = accRows.find((r) => col(r, '样品号') === 'S-005' && col(r, '来源稿').startsWith('稿 A'));
  check('下载条目的原始记录文本与甲稿 S-005 多行原文逐字符一致',
    exportedS005 ? col(exportedS005, '原始记录文本') === originS005.raw : false);
  check('下载条目回溯锚点指向甲稿第 6–9 行', exportedS005 ? col(exportedS005, '回溯锚点') === '稿 A（样稿甲）！第 6–9 行' : false,
    exportedS005 ? col(exportedS005, '回溯锚点') : 'missing');
  const exportedS007 = accRows.find((r) => col(r, '样品号') === 'S-007' && col(r, '来源稿').startsWith('稿 A'));
  check('S-007 的逗号/双引号原文在下载物中逐字符保留',
    exportedS007 ? col(exportedS007, '原始记录文本') === originS007.raw : false,
    exportedS007 ? col(exportedS007, '原始记录文本').slice(0, 80) : 'missing');
  check('有效行包含真零 S-004（读数 0）', accRows.some((r) => col(r, '样品号') === 'S-004' && col(r, '读数') === '0'));

  const excludedText = readFileSync(excludedPath, 'utf8').replace(/^﻿/, '');
  const exParsed = parseCSV(excludedText, ',');
  const exRows = exParsed.records.slice(1).filter((r) => !r.isBlankLine);
  check('下载的未收入清单解析出 11 条', exRows.length === 11, `got ${exRows.length}`);
  check('未收入清单含空白行原因', excludedText.includes('空白行'));
  check('未收入清单含冲突落败原因', excludedText.includes('冲突未保留'));

  console.log('\n[E2E 7] 粘贴内容与文件上传两种加载路径（独立上下文）');
  const context2 = await browser.newContext({ viewport: { width: 1440, height: 950 } });
  const page2 = await context2.newPage();
  const errors2: string[] = [];
  page2.on('pageerror', (e) => errors2.push(e.message));
  await page2.goto(BASE, { waitUntil: 'networkidle' });

  // 粘贴一段含多行引号、空白行的小表到稿 A
  await page2.locator('#source-card-A').getByRole('button', { name: '粘贴内容' }).click();
  await page2.locator('.modal .paste-textarea').fill(
    '日期,样品号,读数\n2026-01-01,P-1,1.5\n,P-2,"line1\nline2"\n\n2026-01-02,P-3,坏数据\n',
  );
  await page2.getByRole('button', { name: '载入粘贴内容' }).click();
  await page2.locator('.modal-overlay').waitFor({ state: 'hidden', timeout: 5000 });
  await page2.waitForTimeout(300);
  const chipsA2 = await page2.locator('#source-card-A .stat-chips').textContent();
  check('粘贴后物理行=6（含引号内换行与空白行）', /物理行\s*6/.test(chipsA2 ?? ''), chipsA2 ?? '');
  check('粘贴后识别空白行 1 处', /空白行\s*1/.test(chipsA2 ?? ''));
  check('粘贴后识别多行引号记录 1 条', /多行引号\s*1/.test(chipsA2 ?? ''));
  check('粘贴稿来源标记为粘贴内容', (await page2.locator('#source-card-A .source-file').textContent())?.includes('粘贴内容') === true);
  check('粘贴内容的引号续行在原文视图可见', (await page2.locator('#source-card-A .line-tag.tag-quote-line', { hasText: '引号续行' }).count()) >= 1);

  // 文件上传稿 B（真实 samples 文件）
  await page2.locator('#source-card-B input[type=file]').setInputFiles(path.resolve('samples/measured-b.csv'));
  await page2.waitForTimeout(500);
  check('文件上传后显示文件名 measured-b.csv', (await page2.locator('#source-card-B .source-file').textContent())?.includes('measured-b.csv') === true);
  check('上传的分号文件自动识别分号', (await page2.locator('#delim-B option:checked').textContent())?.includes('分号') === true);
  check('上传后乙稿物理行 13', /物理行\s*13/.test(await page2.locator('#source-card-B .stat-chips').textContent() ?? ''));
  check('第二上下文无页面异常', errors2.length === 0, errors2.join(' | '));
  await context2.close();

  check('浏览器控制台无错误', consoleErrors.length === 0, consoleErrors.slice(0, 5).join(' || '));
} catch (err) {
  failures += 1;
  console.error('E2E 异常:', err);
  try {
    await page.screenshot({ path: path.join(shotDir, 'error.png'), fullPage: true });
  } catch {
    /* ignore */
  }
} finally {
  await browser.close();
}

console.log(`\n========================================`);
console.log(`E2E 完成，失败 ${failures} 项；截图在 tmp/e2e-shots，下载在 tmp/e2e-downloads`);
if (failures > 0) process.exit(1);
console.log('E2E OK');
