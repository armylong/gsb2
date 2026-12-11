import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CollectingSink, ReferenceIndex } from '../src/index.ts';
import type { Snapshot } from '../src/index.ts';

const enc = new TextEncoder();

/** 用给定的切分点序列把字节流喂给引擎，返回可比较的完整指纹 */
function fingerprint(input: string, cutPoints: number[]): string {
  const sink = new CollectingSink();
  const engine = new ReferenceIndex((e) => sink.handle(e));
  sink.attach(engine);
  const bytes = enc.encode(input);
  let prev = 0;
  for (const cut of [...cutPoints, bytes.length]) {
    if (cut <= prev) continue;
    engine.push(bytes.subarray(prev, cut), 's');
    prev = cut;
  }
  engine.endStream();
  const snap: Snapshot = engine.end();
  return JSON.stringify({
    targets: [...snap.targets.keys()].sort(),
    aliases: [...snap.publicAliases.entries()].sort(),
    redirects: [...snap.redirects.keys()].sort(),
    unresolved: snap.unresolved.map((r) => [r.rawName, r.status, r.reason ?? null]).sort(),
    refs: [...sink.refs.values()]
      .map((r) => [
        r.id,
        r.rawName,
        r.targetKey,
        r.status,
        r.pos.stream,
        r.pos.line,
        r.pos.byteOffset,
        r.pos.byteLength,
        r.chain.join('>'),
        r.cycle ? r.cycle.join('>') : null,
      ])
      .sort((a, b) => (a[0] as number) - (b[0] as number)),
  });
}

const SAMPLE = `DOC d1
CHAPTER 安全总则
ENTRY 急救箱 SCOPE 新员工 复训
ENTRY 疏散路线
REF r1 -> 急救箱
REF r2 -> d1#entry:疏散路线
REF r3 -> 晚到别名
ALIAS 本地号 -> 急救箱
REF r4 -> 本地号
END
PUBLIC ALIAS 晚到别名 -> d1#entry:急救箱
DOC d2
CHAPTER 安全总则
ENTRY 急救箱
REDIRECT d2#entry:急救箱 -> d1#entry:急救箱
REF 跨册 -> d1#entry:急救箱
REF 同名 -> 急救箱
PAGE d1#entry:急救箱 = 7
END
`;

test('模糊测试：200 组随机字节切分产生完全相同的指纹', () => {
  const total = enc.encode(SAMPLE).length;
  const baseline = fingerprint(SAMPLE, [total]);
  const seen = new Set<string>([baseline]);
  // 确定性伪随机，保证可复现
  let seed = 0x12345678;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff;
  };
  for (let trial = 0; trial < 200; trial++) {
    const cuts: number[] = [];
    let pos = 0;
    while (pos < total) {
      pos += 1 + Math.floor(rand() * 9); // 每段 1..9 字节
      if (pos < total) cuts.push(pos);
    }
    seen.add(fingerprint(SAMPLE, cuts));
  }
  assert.equal(seen.size, 1, '所有切分方式的引用图/未决/位置必须逐字节等价');
});

test('模糊测试：在每个可能的字节边界切一遍（含多字节字符内部）', () => {
  const total = enc.encode(SAMPLE).length;
  const baseline = fingerprint(SAMPLE, [total]);
  for (let cut = 1; cut < total; cut++) {
    assert.equal(fingerprint(SAMPLE, [cut]), baseline, `切分点 ${cut} 处结果不一致`);
  }
});

test('大输入：20 万条已决引用持续输出，引擎工作内存保持平稳', () => {
  const sink = new CollectingSink();
  const engine = new ReferenceIndex((e) => sink.handle(e));
  sink.attach(engine);
  engine.push(enc.encode('DOC big\nENTRY T\n'), 's');

  const BATCH = 10_000;
  const samples: number[] = [];
  for (let batch = 0; batch < 20; batch++) {
    let chunk = '';
    for (let i = 0; i < BATCH; i++) chunk += `REF r${batch * BATCH + i} -> T\n`;
    engine.push(enc.encode(chunk), 's');
    samples.push(engine.memoryStats().workingBytes);
  }
  const stats = engine.memoryStats();
  engine.end();

  assert.equal(sink.refs.size, 200_000);
  assert.equal(stats.pendingCount, 0);
  // 工作内存不应随已决引用数量增长（全部下发即弃）
  const first = samples[0]!;
  const last = samples[samples.length - 1]!;
  assert.ok(last <= first * 2 + 4096, `工作内存应平稳：首=${first} 末=${last}`);
  assert.ok(stats.workingBytes < 1 * 1024 * 1024, `工作内存远低于 32MiB：${stats.workingBytes}`);
});

test('大输入：少量未决引用的工作内存与数量线性、与总输入量无关', () => {
  const sink = new CollectingSink();
  const engine = new ReferenceIndex((e) => sink.handle(e));
  sink.attach(engine);
  engine.push(enc.encode('DOC big\nENTRY T\n'), 's');
  // 大量已决
  let chunk = '';
  for (let i = 0; i < 50_000; i++) chunk += `REF done${i} -> T\n`;
  engine.push(enc.encode(chunk), 's');
  const base = engine.memoryStats().workingBytes;
  // 少量未决（指向从不到达的公共别名）
  let pending = '';
  for (let i = 0; i < 100; i++) pending += `REF wait${i} -> NEVER\n`;
  engine.push(enc.encode(pending), 's');
  const withPending = engine.memoryStats();
  engine.end();

  assert.equal(withPending.pendingCount, 100);
  // 未决带来的增量应当有限（百条量级），而不是随 5 万条已决膨胀
  assert.ok(withPending.workingBytes - base < 256 * 1024);
});
