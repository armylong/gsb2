/* 核心逻辑自测：用内置示例脚本合成轨迹，验证匹配、反向/跳笔区分、双规则判定与待判断区分。
   运行：npm run selftest（esbuild 打包后 node 执行） */
import { CHARACTERS } from '../src/data/characters';
import { buildSampleAttempts, evaluateCharacter } from '../src/lib/checker';
import { matchGesture, orientationScores, synthesizeStroke } from '../src/lib/geometry';
import type { Attempt } from '../src/types';

let failures = 0;
function assert(cond: boolean, msg: string) {
  if (cond) {
    console.log(`  ✅ ${msg}`);
  } else {
    failures++;
    console.error(`  ❌ ${msg}`);
  }
}

function loadSample(charId: string, sampleId: string): Attempt[] {
  const char = CHARACTERS.find((c) => c.id === charId)!;
  return buildSampleAttempts(char, sampleId, () => `t_${Math.random()}`, 1_700_000_000_000);
}

console.log('\n[1] 几何匹配：标准正向/反向轨迹');
for (const char of CHARACTERS) {
  for (const s of char.strokes) {
    const fwd = synthesizeStroke(char.strokes, { strokeId: s.id, jitter: 0 }, 1);
    const mFwd = matchGesture(fwd, char.strokes);
    assert(mFwd.best?.strokeId === s.id && (mFwd.best?.score ?? 99) < 2.2,
      `${char.char} ${s.name} 正向 → 第${mFwd.best ? char.strokes.find((x) => x.id === mFwd.best!.strokeId)?.index : '?'}笔 score=${mFwd.best?.score.toFixed(2)}`);
    const rev = synthesizeStroke(char.strokes, { strokeId: s.id, dir: 'reverse', jitter: 0.4 }, 2);
    const own = char.strokes.find((x) => x.id === s.id)!;
    const os = orientationScores(rev, own);
    assert(os.reverse < os.forward - 0.5,
      `${char.char} ${s.name} 反向 → rev=${os.reverse.toFixed(2)} < fwd=${os.forward.toFixed(2)}`);
  }
}

console.log('\n[2] 王 · 收尾过早（两套解释都必须判 closing-early）');
{
  const char = CHARACTERS.find((c) => c.id === 'wang')!;
  const attempts = loadSample('wang', 'wang-early');
  const a = evaluateCharacter(char, attempts, char.profiles[0]);
  const b = evaluateCharacter(char, attempts, char.profiles[1]);
  const vA = a.verdicts[2];
  const vB = b.verdicts[2];
  assert(vA.geo.strokeId === 'w4', `甲：第3笔识别为 w4（实际 ${vA.geo.strokeId}）`);
  assert(vA.order.outcome === 'closing-early', `甲：w4 判收尾过早（${vA.order.outcome}）`);
  assert(vB.order.outcome === 'closing-early', `乙：w4 同样判收尾过早（${vB.order.outcome}）`);
  assert(a.allowedNext.includes('w3'), `甲：此时接下来可写 w3 竖（${a.allowedNext.join(',')}）`);
  console.log('    甲明细:', a.verdicts.map((v) => `${v.geo.strokeId}:${v.order.outcome}`).join(' '));
  console.log('    乙明细:', b.verdicts.map((v) => `${v.geo.strokeId}:${v.order.outcome}`).join(' '));
}

console.log('\n[3] 从 · 笔序可交换（甲判乱序，乙整段互换通过）');
{
  const char = CHARACTERS.find((c) => c.id === 'cong')!;
  const attempts = loadSample('cong', 'cong-swap');
  const a = evaluateCharacter(char, attempts, char.profiles[0]);
  const b = evaluateCharacter(char, attempts, char.profiles[1]);
  assert(['early', 'closing-early'].includes(a.verdicts[0].order.outcome),
    `甲：先写右撇 c3 被判顺序不符（${a.verdicts[0].order.outcome}）`);
  assert(a.verdicts[0].order.missing.includes('c1'), `甲：缺失先行笔含左撇 c1（${a.verdicts[0].order.missing.join(',')}）`);
  const bBad = b.verdicts.filter((v) => ['early', 'closing-early', 'duplicate'].includes(v.order.outcome));
  assert(bBad.length === 0, `乙：整段无顺序错误（${b.verdicts.map((v) => v.order.outcome).join(',')}）`);
  assert(b.verdicts.some((v) => v.order.outcome === 'swap'), '乙：至少一笔标注为允许互换');
  assert(b.allowedNext.length === 0 && b.done.length === 4, `乙：4 笔全部落定，可写集合为空（done=${b.done.length}）`);
  console.log('    甲明细:', a.verdicts.map((v) => `${v.geo.strokeId}:${v.order.outcome}`).join(' '));
  console.log('    乙明细:', b.verdicts.map((v) => `${v.geo.strokeId}:${v.order.outcome}`).join(' '));
}

console.log('\n[4] 目 · 待判断笔道由后续一笔区分');
{
  const char = CHARACTERS.find((c) => c.id === 'mu')!;
  const attempts = loadSample('mu', 'mu-pending');
  const m2 = matchGesture(attempts[2].points, char.strokes);
  assert(m2.status === 'ambiguous' && m2.candidates.length === 2,
    `第3笔模糊挂起（status=${m2.status}, candidates=${m2.candidates.map((c) => c.strokeId).join('/')}）`);
  const a = evaluateCharacter(char, attempts, char.profiles[0]);
  assert(a.pendingIndex === null, '整段核对后无未决 pending');
  const pv = a.verdicts[2];
  assert(pv.geo.wasPending && pv.geo.resolvedBy === 3 && pv.geo.strokeId === 'm3',
    `模糊笔经第4笔区分认定为 m3 上内横（resolvedBy=${pv.geo.resolvedBy}, id=${pv.geo.strokeId}）`);
  assert(a.verdicts[3].geo.strokeId === 'm4' && a.verdicts[3].order.outcome === 'correct',
    `第4笔为 m4 下内横且顺序正确（${a.verdicts[3].order.outcome}）`);
  const b = evaluateCharacter(char, attempts, char.profiles[1]);
  assert(b.verdicts[2].geo.strokeId === 'm3', '乙解释下同样区分出 m3');
  console.log('    甲明细:', a.verdicts.map((v, i) => `${i}:${v.geo.strokeId ?? '?'}:${v.order.outcome}`).join(' '));
}

console.log('\n[5] 十 · 同笔反向 vs 正常');
{
  const char = CHARACTERS.find((c) => c.id === 'shi')!;
  const attempts = loadSample('shi', 'shi-reverse');
  const a = evaluateCharacter(char, attempts, char.profiles[0]);
  assert(a.verdicts[0].geo.strokeId === 's1' && a.verdicts[0].geo.reversed,
    `第1笔落在横 s1 但判定反向（reversed=${a.verdicts[0].geo.reversed}）`);
  assert(!a.verdicts[1].geo.reversed && a.verdicts[1].geo.strokeId === 's2', '第2笔竖顺向正确');
}

console.log('\n[6] 王 · 跳笔（相交的另一笔）与反向分开');
{
  const char = CHARACTERS.find((c) => c.id === 'wang')!;
  const attempts = loadSample('wang', 'wang-confuse');
  const a = evaluateCharacter(char, attempts, char.profiles[0]);
  assert(a.verdicts[1].geo.strokeId === 'w3', `第2次比划识别为竖 w3（${a.verdicts[1].geo.strokeId}）`);
  assert(a.verdicts[1].geo.jumpLike && a.verdicts[1].geo.landedOther,
    `w3 相对当前建议 w2 构成跳笔（jumpLike=${a.verdicts[1].geo.jumpLike}）`);
  assert(a.verdicts[2].geo.strokeId === 'w2' && a.verdicts[2].geo.reversed,
    `第3次比划是 w2 中横的反向（reversed=${a.verdicts[2].geo.reversed}）`);
  assert(a.verdicts[1].order.outcome === 'early', '跳笔同时触发顺序不符（w3 早于 w2）');
}

console.log('\n[7] 林 · 八笔构件互换在乙规则下通过');
{
  const char = CHARACTERS.find((c) => c.id === 'lin')!;
  const attempts = loadSample('lin', 'lin-swap');
  const a = evaluateCharacter(char, attempts, char.profiles[0]);
  const b = evaluateCharacter(char, attempts, char.profiles[1]);
  assert(a.verdicts[0].order.outcome === 'early', '甲：右木首笔 r1 先写 → 不符');
  assert(b.verdicts.every((v) => !['early', 'closing-early'].includes(v.order.outcome)), '乙：八笔全部符合灵活规则');
  assert(b.done.length === 8, '乙：8 笔全部落定');
}

console.log('\n[8] 撤销回退语义：删掉最后一笔后判定随之减少');
{
  const char = CHARACTERS.find((c) => c.id === 'wang')!;
  const attempts = loadSample('wang', 'wang-early');
  const full = evaluateCharacter(char, attempts, char.profiles[0]);
  const rolled = evaluateCharacter(char, attempts.slice(0, -1), char.profiles[0]);
  assert(full.verdicts.length === 3 && rolled.verdicts.length === 2, '撤销后判定条数 3 → 2');
  assert(rolled.done.includes('w2') && !rolled.done.includes('w4'), '回退后状态只剩 w1/w2，w4 判定消失');
}

console.log(`\n${failures === 0 ? '🎉 全部自测通过' : `💥 ${failures} 项失败`}\n`);
process.exit(failures === 0 ? 0 : 1);
