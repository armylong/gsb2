/**
 * 纯逻辑自检：不依赖浏览器，直接验证任务里最关键的几条不变量。
 * 运行：npm run selftest（tsx 执行）
 */
import assert from 'node:assert/strict';
import { matchQuery } from '../src/search/match';
import { RoundGuard } from '../src/search/round';
import { ALL_COMMANDS, COMMON_COMMANDS, COMMAND_REGISTRY, getPageCommands } from '../src/data/commands';
import {
  DIRECTORY_ENTRIES,
  DirectoryError,
  FAST_QUERY,
  SLOW_QUERY,
  searchDirectory,
} from '../src/data/directory';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => void | Promise<void>): Promise<void> {
  try {
    await fn();
    passed += 1;
    console.log(`  ✓ ${name}`);
  } catch (err) {
    failed += 1;
    console.error(`  ✗ ${name}`);
    console.error(err instanceof Error ? `    ${err.message}` : err);
  }
}

const delay = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

async function main(): Promise<void> {
  console.log('\n[1] 搜索匹配与命中位置');

  await test('别称命中：dark 能找到主题命令，且命中字段包含 alias', () => {
    const cmd = COMMON_COMMANDS.find((c) => c.id === 'common-toggle-theme')!;
    const m = matchQuery('dark', cmd);
    assert.ok(m, 'dark 应匹配主题命令');
    assert.ok(m!.hits.some((h) => h.field === 'alias'), '应在别称字段命中');
  });

  await test('中文片段：「安全」能找到「前往：安全规范」', () => {
    const cmd = COMMON_COMMANDS.find((c) => c.id === 'common-goto-safety')!;
    const m = matchQuery('安全', cmd);
    assert.ok(m, '安全 应匹配安全规范跳转命令');
    const titleHit = m!.hits.find((h) => h.field === 'title');
    assert.ok(titleHit?.ranges.some(([s, e]) => cmd.title.slice(s, e) === '安全'), '标题区间应覆盖「安全」');
  });

  await test('多词 AND：「设备 巡检」命中设备巡检命令', () => {
    const cmd = getPageCommands('equipment').find((c) => c.id === 'page-equip-inspect')!;
    const m = matchQuery('设备 巡检', cmd);
    assert.ok(m, '两个词都应命中');
    assert.equal(m!.tokens.length, 2);
  });

  await test('多词中任一词完全找不到则整体不匹配', () => {
    const cmd = COMMON_COMMANDS.find((c) => c.id === 'common-toggle-theme')!;
    assert.equal(matchQuery('dark 不存在的词xyz', cmd), null);
  });

  await test('命中区间可切出原文高亮片段', () => {
    const cmd = COMMON_COMMANDS.find((c) => c.id === 'common-export-handbook')!;
    const m = matchQuery('导出', cmd)!;
    const titleRanges = m.hits.find((h) => h.field === 'title')!.ranges;
    const sliced = titleRanges.map(([s, e]) => cmd.title.slice(s, e)).join('|');
    assert.equal(sliced, '导出');
  });

  console.log('\n[2] 同名命令对与出处');

  await test('本站与目录各有一条同名「导出手册」，动作不同', () => {
    const sitePair = COMMON_COMMANDS.filter((c) => c.title === '导出手册');
    const dirPair = DIRECTORY_ENTRIES.filter((e) => e.name === '导出手册');
    assert.equal(sitePair.length, 1, '本站应有且仅有一条「导出手册」');
    assert.equal(dirPair.length, 1, '目录应有且仅有一条「导出手册」');
    assert.equal(sitePair[0].action.type, 'print-page', '本站同名命令动作为打印/PDF');
    assert.equal(dirPair[0].id, 'dir-export-handbook');
    assert.equal(sitePair[0].source.kind, 'common');
  });

  await test('全部命令 id 唯一且注册表可解析', () => {
    const ids = ALL_COMMANDS.map((c) => c.id);
    assert.equal(new Set(ids).size, ids.length, '命令 id 不能重复');
    for (const id of ids) assert.ok(COMMAND_REGISTRY.has(id), `注册表缺少 ${id}`);
  });

  await test('两个示例页都有专属命令与章节跳转命令', () => {
    const home = getPageCommands('home');
    const equipment = getPageCommands('equipment');
    assert.ok(home.some((c) => c.id === 'page-home-copy-duty'));
    assert.ok(home.some((c) => c.id.startsWith('page-home-section-')));
    assert.ok(equipment.some((c) => c.id === 'page-equip-inspect'));
    assert.ok(equipment.some((c) => c.id.startsWith('page-equipment-section-')));
    // 页面级命令都带 pageId
    for (const c of [...home, ...equipment]) {
      if (c.id.startsWith('page-home-') || c.id.startsWith('page-equip-') || c.id.includes('-section-')) {
        assert.ok(c.pageId, `${c.id} 应标记 pageId`);
      }
    }
  });

  await test('跨页失效判定：首页值班命令在设备页不可用', () => {
    const duty = COMMAND_REGISTRY.get('page-home-copy-duty')!;
    const currentRoute = 'equipment';
    const unavailable = Boolean(duty.pageId && duty.pageId !== currentRoute);
    assert.equal(unavailable, true);
    const inspect = COMMAND_REGISTRY.get('page-equip-inspect')!;
    assert.equal(Boolean(inspect.pageId && inspect.pageId !== currentRoute), false);
  });

  console.log('\n[3] 轮次守卫：慢结果迟到不能覆盖新一轮');

  await test('模拟 slow(40ms) 先发、fast(8ms) 后发：先应用 fast，slow 被丢弃', async () => {
    const events: string[] = [];
    const guard = new RoundGuard();
    const roundSlow = guard.next(); // R1
    const slowTask = delay(40).then(() => {
      if (guard.isCurrent(roundSlow)) events.push('apply-slow');
      else events.push('discard-slow');
    });
    const roundFast = guard.next(); // R2
    const fastTask = delay(8).then(() => {
      if (guard.isCurrent(roundFast)) events.push('apply-fast');
      else events.push('discard-fast');
    });
    await Promise.all([slowTask, fastTask]);
    assert.deepEqual(events, ['apply-fast', 'discard-slow']);
  });

  await test('连续三轮只提交最后一轮', async () => {
    const guard = new RoundGuard();
    const rounds = [guard.next(), guard.next(), guard.next()];
    const committed: number[] = [];
    for (const r of rounds) {
      await delay(1);
      if (guard.isCurrent(r)) committed.push(r);
    }
    assert.deepEqual(committed, [3]);
  });

  console.log('\n[4] 模拟目录的延迟与失败样例');

  await test('普通查询「设备」返回目录条目且均带目录出处', async () => {
    const res = await searchDirectory(FAST_QUERY);
    assert.ok(res.items.length >= 1);
    assert.ok(res.items.some((c) => c.id === 'dir-equipment-manual'));
    assert.ok(res.items.every((c) => c.source.kind === 'directory'));
  });

  await test('失败样例：查询含「失败」抛 DirectoryError(SAMPLE_FAIL)', async () => {
    await assert.rejects(() => searchDirectory('失败'), (err: unknown) => {
      assert.ok(err instanceof DirectoryError);
      assert.equal((err as DirectoryError).code, 'SAMPLE_FAIL');
      return true;
    });
  });

  await test('故障开关：fault=true 时任意查询抛 DIRECTORY_DOWN', async () => {
    await assert.rejects(() => searchDirectory('设备', { fault: true }), (err: unknown) => {
      assert.ok(err instanceof DirectoryError);
      assert.equal((err as DirectoryError).code, 'DIRECTORY_DOWN');
      return true;
    });
  });

  await test(`慢样例 ${SLOW_QUERY} 延迟约 2.6s 且命中慢归档条目`, async () => {
    const start = Date.now();
    const res = await searchDirectory(SLOW_QUERY);
    const elapsed = Date.now() - start;
    assert.ok(elapsed >= 2500, `慢查询应至少 2500ms，实际 ${elapsed}ms`);
    assert.equal(res.profile, 'slow');
    assert.ok(res.items.some((c) => c.id === 'dir-slow-archive'), '慢查询应返回慢归档条目');
  });

  console.log(`\n结果：${passed} 通过，${failed} 失败\n`);
  if (failed > 0) process.exit(1);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
