import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CollectingSink, ReferenceIndex } from '../src/index.ts';
import type { EngineEvent, RefView, Snapshot } from '../src/index.ts';

const enc = new TextEncoder();

/** 在字节序列 haystack 中查找 needle 的起始下标，找不到返回 -1 */
function byteIndexOf(haystack: Uint8Array, needle: Uint8Array): number {
  outer: for (let i = 0; i + needle.length <= haystack.length; i++) {
    for (let j = 0; j < needle.length; j++) {
      if (haystack[i + j] !== needle[j]) continue outer;
    }
    return i;
  }
  return -1;
}

function run(input: string, chunkSize: number, streams: string[] = ['s1']): {
  index: ReferenceIndex;
  sink: CollectingSink;
  snapshot: Snapshot;
  events: EngineEvent[];
} {
  const sink = new CollectingSink();
  const engine = new ReferenceIndex((e) => sink.handle(e));
  sink.attach(engine);
  const bytes = enc.encode(input);
  if (streams.length === 1) {
    for (let i = 0; i < bytes.length; i += chunkSize) {
      engine.push(bytes.subarray(i, Math.min(i + chunkSize, bytes.length)), streams[0]);
    }
    engine.endStream(streams[0]);
  } else {
    // 多流：按给定流文本长度切分
    const bounds: number[] = [0];
    let acc = 0;
    for (const s of streams.slice(0, -1)) {
      acc += enc.encode(s).length;
      bounds.push(acc);
    }
    bounds.push(bytes.length);
    for (let si = 0; si < streams.length; si++) {
      const seg = bytes.subarray(bounds[si], bounds[si + 1]);
      for (let i = 0; i < seg.length; i += chunkSize) {
        engine.push(seg.subarray(i, Math.min(i + chunkSize, seg.length)), `stream-${si}`);
      }
      engine.endStream(`stream-${si}`);
    }
  }
  const snapshot = engine.end();
  return { index: engine, sink, snapshot, events: sink.events };
}

const HANDBOOK = `DOC d1
CHAPTER 安全总则
ENTRY 急救箱 SCOPE 新员工 复训
PAGE 急救箱 = 12
DOC d2
CHAPTER 安全总则
ENTRY 急救箱
REF 见急救箱 -> 急救箱
REF 跨讲义 -> d1#entry:急救箱
END
END
`;

test('需求1: 增量接收章节/别名/引用，给出原始位置与唯一目标', () => {
  const { snapshot, sink } = run(HANDBOOK, 7);
  assert.equal(snapshot.targetCount, 4);
  const refs = [...sink.refs.values()];
  const cross = refs.find((r) => r.rawName === '跨讲义')!;
  assert.equal(cross.targetKey, 'd1#entry:急救箱');
  assert.equal(cross.status, 'resolved');
  // 原始位置：跨讲义那一行
  assert.equal(cross.pos.stream, 's1');
  assert.ok(cross.pos.byteOffset >= 0);
  assert.ok(cross.pos.byteLength > 0);
  // 页号晚到也能补上
  const t = snapshot.targets.get('d1#entry:急救箱')!;
  assert.equal(t.page, 12);
  assert.deepEqual(t.scopes, ['新员工', '复训']);
});

test('需求2: 目标未收到时 pending；同名目标出现在别的讲义不改写已确认引用', () => {
  const input = `DOC d1
ENTRY X
REF r1 -> X
END
DOC d2
ENTRY X
END
`;
  const { sink, snapshot } = run(input, 5);
  const r1 = [...sink.refs.values()].find((r) => r.rawName === 'r1')!;
  assert.equal(r1.targetKey, 'd1#entry:X');
  assert.equal(r1.status, 'resolved');
  // d2 的同名 X 到达后，r1 绑定不变
  assert.equal(snapshot.targets.has('d2#entry:X'), true);
  assert.equal(r1.targetKey, 'd1#entry:X');

  // pending 场景：先引用、后到目标
  const pendingInput = `DOC d3
REF early -> LATE
END
DOC d3
ENTRY LATE
END
`;
  const r2 = run(pendingInput, 3);
  const ref = [...r2.sink.refs.values()].find((x) => x.rawName === 'early')!;
  assert.equal(ref.targetKey, 'd3#entry:LATE');
  assert.equal(ref.status, 'resolved');
  const emitted = r2.events.filter((e) => e.type === 'ref-emitted');
  const updated = r2.events.filter((e) => e.type === 'ref-updated');
  assert.ok(emitted.length >= 1 && updated.length >= 1);
});

test('需求2: 显式重定向保留原去向，只追加边', () => {
  const input = `DOC d1
ENTRY A
ENTRY B
REF ra -> A
REDIRECT A -> B
END
`;
  const { index, sink } = run(input, 4);
  const ra = [...sink.refs.values()].find((r) => r.rawName === 'ra')!;
  // 原去向始终是 A
  assert.equal(ra.targetKey, 'd1#entry:A');
  const walk = index.walkChain('d1#entry:A');
  assert.equal(walk.kind, 'terminal');
  if (walk.kind === 'terminal') assert.equal(walk.terminal, 'd1#entry:B');
  assert.deepEqual(ra.chain, ['d1#entry:A', 'd1#entry:B']);
  const edge = sink.events.find((e) => e.type === 'redirect-added');
  assert.ok(edge && edge.type === 'redirect-added' && edge.originalTargetPreserved === true);
});

test('需求3: 任意字节切分产生等价的引用图、未决条目与字符位置', () => {
  const sizes = [1, 2, 3, 7, 16, 64, 100000];
  const baselines = new Set<string>();
  for (const sz of sizes) {
    const { snapshot, sink } = run(HANDBOOK, sz);
    const fingerprint = JSON.stringify({
      targets: [...snapshot.targets.keys()].sort(),
      redirects: [...snapshot.redirects.keys()].sort(),
      unresolved: snapshot.unresolved.map((r) => [r.rawName, r.status, r.reason ?? null]),
      refs: [...sink.refs.values()]
        .map((r) => [r.id, r.targetKey, r.status, r.pos.byteOffset, r.pos.byteLength, r.pos.line, r.pos.stream])
        .sort((a, b) => (a[0] as number) - (b[0] as number)),
    });
    baselines.add(fingerprint);
  }
  assert.equal(baselines.size, 1, '不同切分尺寸结果必须完全一致');
});

test('需求3: 循环引用与目标确实缺失可区分', () => {
  const cycleInput = `DOC d1
ENTRY A
ENTRY B
ENTRY C
REDIRECT A -> B
REDIRECT B -> C
REDIRECT C -> A
REF rc -> A
REF missing -> d1#entry:GHOST
END
`;
  const { sink, snapshot } = run(cycleInput, 6);
  const rc = [...sink.refs.values()].find((r) => r.rawName === 'rc')!;
  assert.equal(rc.status, 'cycle');
  assert.ok(rc.cycle && rc.cycle.length >= 3);
  const ghost = [...sink.refs.values()].find((r) => r.rawName === 'missing')!;
  assert.equal(ghost.status, 'missing');
  assert.match(ghost.reason ?? '', /target-never-received/);
  assert.equal(snapshot.unresolved.some((r) => r.status === 'missing'), true);
  assert.equal(snapshot.unresolved.some((r) => r.status === 'cycle'), false);
});

test('需求4: 尾部半条引用只退回未完成部分，其后独立讲义仍有输出', () => {
  const first = enc.encode('DOC d1\nENTRY OK\nREF good -> OK\nEND\nDOC d2\nREF half ->');
  const sink = new CollectingSink();
  const engine = new ReferenceIndex((e) => sink.handle(e));
  sink.attach(engine);
  engine.push(first, 'part-1');
  const tail = engine.endStream('part-1')!;
  assert.ok(tail.bytes.length > 0);
  assert.match(tail.text, /REF half/);
  // 已完成的部分照常输出
  const good = [...sink.refs.values()].find((r) => r.rawName === 'good')!;
  assert.equal(good.status, 'resolved');

  // 残段属于损坏输入：丢弃后，独立讲义照常处理
  engine.discardTail();
  engine.push(enc.encode('ENTRY SOLO\nREF solo -> SOLO\nEND\n'), 'part-2');
  const snap = engine.end();
  const solo = [...sink.refs.values()].find((r) => r.rawName === 'solo')!;
  assert.equal(solo.targetKey, 'd2#entry:SOLO');
  assert.equal(snap.targets.has('d2#entry:SOLO'), true);
});

test('需求4: 输入结束在多字节字符中间，残段可与下一 chunk 无缝拼接', () => {
  const full = 'DOC d1\nENTRY 条目甲\nREF r -> 条目甲\nEND\n';
  const bytes = enc.encode(full);
  // 在一个 3 字节汉字的中间切开（"条目甲" 均为 3 字节）
  const cutAt = bytes.indexOf(0xe6); // 找到某个汉字首字节
  const cut = cutAt + 1; // 只切走该汉字的第 1 个字节，留下 2 个字节在前段
  const engine = (() => {
    const sink = new CollectingSink();
    const e = new ReferenceIndex((ev) => sink.handle(ev));
    sink.attach(e);
    return { sink, e };
  })();
  const sink = engine.sink;
  const idx = engine.e;
  idx.push(bytes.subarray(0, cut), 'a');
  idx.endStream('a');
  idx.push(bytes.subarray(cut), 'b');
  const snap = idx.end();
  const ref = [...sink.refs.values()].find((r) => r.rawName === 'r')!;
  assert.equal(ref.status, 'resolved');
  assert.equal(ref.targetKey, 'd1#entry:条目甲');
  assert.equal(snap.targets.has('d1#entry:条目甲'), true);
});

test('需求5: 晚到的公共别名只影响未决引用，不影响已确认引用', () => {
  const input = `DOC d1
ENTRY LOCAL
REF bound -> LOCAL
REF waiting -> COMMON
END
PUBLIC ALIAS COMMON -> d1#entry:LOCAL
`;
  const { sink } = run(input, 9);
  const refs = [...sink.refs.values()];
  const bound = refs.find((r) => r.rawName === 'bound')!;
  const waiting = refs.find((r) => r.rawName === 'waiting')!;
  assert.equal(bound.targetKey, 'd1#entry:LOCAL');
  assert.equal(waiting.targetKey, 'd1#entry:LOCAL');
  assert.equal(waiting.status, 'resolved');
  // 两个引用的身份与位置都保留
  assert.notEqual(bound.id, waiting.id);
});

test('位置记录的是 UTF-8 字节偏移而非字符偏移', () => {
  const input = 'DOC 讲义\nENTRY 甲\n';
  const bytes = enc.encode(input);
  const { snapshot } = run(input, 2);
  const t = snapshot.targets.get('讲义#entry:甲')!;
  // 手工核算：'DOC 讲义\n' = 3+1+6+1 = 11 字节，ENTRY 起始于 11
  assert.equal(t.definedAt.byteOffset, byteIndexOf(bytes, enc.encode('ENTRY')));
});

test('解析错误不中断流，重复定义/别名以首次为准', () => {
  const input = `DOC d1
ENTRY X
ENTRY X
PUBLIC ALIAS P -> d1#entry:X
PUBLIC ALIAS P -> d1#entry:X
REF r -> X
END
`;
  const { sink, snapshot } = run(input, 4);
  const errors = sink.events.filter((e) => e.type === 'parse-error');
  assert.ok(errors.length >= 2);
  assert.equal(snapshot.targetCount, 1);
  assert.equal(snapshot.publicAliases.get('P'), 'd1#entry:X');
  const r = [...sink.refs.values()].find((x) => x.rawName === 'r')!;
  assert.equal(r.status, 'resolved');
});

test('失效范围（SCOPE）可见性判断', () => {
  const { snapshot, index } = run(
    'DOC d1\nENTRY 内部 SCOPE 专班\nENTRY 公开\nEND\n',
    3,
  );
  assert.equal(index.targetInScope('d1#entry:内部', '专班'), true);
  assert.equal(index.targetInScope('d1#entry:内部', '外人'), false);
  assert.equal(index.targetInScope('d1#entry:公开', '任何人'), true);
  void snapshot;
});

test('引用 id 与输出顺序在切分下保持确定', () => {
  const input = `DOC d1
ENTRY A
ENTRY B
REF r1 -> A
REF r2 -> B
REF r3 -> A
END
`;
  const r1 = run(input, 1);
  const r2 = run(input, 50);
  const ids1 = [...r1.sink.refs.values()].map((x: RefView) => x.id);
  const ids2 = [...r2.sink.refs.values()].map((x: RefView) => x.id);
  assert.deepEqual(ids1, [1, 2, 3]);
  assert.deepEqual(ids1, ids2);
});

test('跨流残段拼接后，字节位置与单流完全一致', () => {
  const input = 'DOC d1\nENTRY 条目\nREF r -> 条目\nEND\n';
  const bytes = enc.encode(input);

  // 单流基准
  const base = run(input, bytes.length + 1);
  const baseRef = [...base.sink.refs.values()][0]!;

  // 在多字节字符内部切成两个流
  const cut = bytes.indexOf(0xe6) + 1;
  const sink = new CollectingSink();
  const engine = new ReferenceIndex((e) => sink.handle(e));
  sink.attach(engine);
  engine.push(bytes.subarray(0, cut), 'stream-a');
  engine.endStream('stream-a');
  engine.push(bytes.subarray(cut), 'stream-b');
  engine.end();
  const stitched = [...sink.refs.values()][0]!;

  assert.equal(stitched.targetKey, baseRef.targetKey);
  assert.equal(stitched.status, 'resolved');
  // 引用本身是完整行，位于 stream-b；全局字节偏移与基准逐字节相等
  assert.equal(stitched.pos.byteOffset, baseRef.pos.byteOffset);
  assert.equal(stitched.pos.byteLength, baseRef.pos.byteLength);
  assert.equal(stitched.pos.stream, 'stream-b');

  // 被跨流拼接的 ENTRY 行归属源流 stream-a，且位置连续
  const defined = sink.events.find((e) => e.type === 'target-defined');
  assert.ok(defined && defined.type === 'target-defined');
  if (defined && defined.type === 'target-defined') {
    assert.equal(defined.target.definedAt.stream, 'stream-a');
    assert.equal(defined.target.definedAt.byteOffset, 7);
  }
});

test('悬空重定向：链末端目标缺失判 missing，与循环区分', () => {
  const input = `DOC d1
ENTRY A
REF r -> A
REDIRECT A -> d1#entry:GONE
END
`;
  const { sink } = run(input, 5);
  const r = [...sink.refs.values()][0]!;
  assert.equal(r.status, 'missing');
  assert.match(r.reason ?? '', /redirect-target-missing/);
  assert.deepEqual(r.chain, ['d1#entry:A', 'd1#entry:GONE']);
});

test('本地别名跨讲义指向，晚到目标经别名桶唤醒', () => {
  const input = `DOC d1
ENTRY REAL
END
DOC d2
ALIAS 外号 -> d1#entry:REAL
REF r -> 外号
END
`;
  const { sink } = run(input, 4);
  const r = [...sink.refs.values()][0]!;
  assert.equal(r.targetKey, 'd1#entry:REAL');
  assert.equal(r.status, 'resolved');
});

test('别名指向的目标晚到时，挂在别名桶上的引用被唤醒', () => {
  const input = `PUBLIC ALIAS LATE -> d9#entry:X
DOC d9
REF r -> LATE
ENTRY X
END
`;
  const { sink } = run(input, 3);
  const r = [...sink.refs.values()][0]!;
  assert.equal(r.targetKey, 'd9#entry:X');
  assert.equal(r.status, 'resolved');
});

test('内存统计：工作内存只计未决条目与行缓冲，不含结果图', () => {
  const sink = new CollectingSink();
  // 极小工作内存上限：几条未决引用就会超出
  const engine = new ReferenceIndex((e) => sink.handle(e), { workingMemoryLimit: 200 });
  sink.attach(engine);
  // 未决引用挂在尚不存在的公共别名桶上
  let feed = '';
  for (let i = 0; i < 50; i++) feed += `REF ref${i} -> COMMON\n`;
  assert.throws(() => engine.push(enc.encode(feed)), /工作内存超过软上限/);
  assert.ok(engine.memoryStats().pendingCount > 0);
});

test('已确认引用下发后不占引擎工作内存（大量已决引用场景）', () => {
  const sink = new CollectingSink();
  const engine = new ReferenceIndex((e) => sink.handle(e));
  sink.attach(engine);
  engine.push(enc.encode('DOC big\nENTRY T\n'), 's');
  let before = 0;
  for (let i = 0; i < 5000; i++) {
    engine.push(enc.encode(`REF r${i} -> T\n`), 's');
  }
  before = engine.memoryStats().workingBytes;
  // 所有引用都已 resolved，引擎未决桶为空；工作内存只剩极少量行缓冲
  assert.equal(engine.memoryStats().pendingCount, 0);
  assert.ok(before < 64 * 1024, `工作内存应很小，实际 ${before}`);
  assert.equal(sink.refs.size, 5000);
  engine.end();
});

test('注释与引号字符串、转义', () => {
  const input = `DOC d1
# 这是一整行注释
ENTRY "带 空格"
REF r -> "带 空格"   # 行尾注释，# 在 token 后不是注释起点
END
`;
  const { sink } = run(input, 6);
  const r = [...sink.refs.values()].find((x) => x.rawName === 'r')!;
  assert.equal(r.targetKey, 'd1#entry:带 空格');
  assert.equal(r.status, 'resolved');
});
