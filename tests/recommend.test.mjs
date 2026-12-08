import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  recommend,
  normalizeInput,
  evaluateDistance,
  CATALOG,
  recommendWithAlignment,
} from '../src/recommend.js';

test('默认 170cm/160cm/全身 给出 70×170 Standard', () => {
  const r = recommend({ heightCm: 170, distanceCm: 160, purpose: 'full' });
  assert.equal(r.sku.id, 'mf-std-70170');
  assert.equal(r.sku.widthCm, 70);
  assert.equal(r.sku.heightCm, 170);
  assert.match(r.headline, /70×170/);
  assert.ok(r.reasons.length >= 3);
  assert.ok(r.placement.note.includes('安装'));
});

test('手动路径与姿势路径共用引擎，对齐结果不改变基础款型', () => {
  const manual = recommend({ heightCm: 170, distanceCm: 160, purpose: 'full' });
  const pose = recommendWithAlignment(
    { heightCm: 170, distanceCm: 160, purpose: 'full' },
    { status: 'aligned', statusText: '对齐良好', score: 91, coverage: 0.8, cx: 0.5, top: 0.1 },
  );
  assert.equal(pose.path, 'pose');
  assert.equal(pose.sku.id, manual.sku.id);
  assert.equal(pose.alignment.score, 91);
  assert.ok(pose.alignmentHints.some((h) => h.includes('对齐')));
});

test('高个子+近距离会升级到更大款型', () => {
  const r = recommend({ heightCm: 220, distanceCm: 50, purpose: 'full' });
  assert.ok(r.sku.heightCm >= 180, `expected tall sku, got ${r.sku.name}`);
  assert.ok(r.distance.level === 'too-near');
  assert.ok(r.reasons.some((x) => x.includes('偏近')));
});

test('半身用途走半身系列', () => {
  const r1 = recommend({ heightCm: 170, distanceCm: 100, purpose: 'half' });
  assert.equal(r1.sku.purpose, 'half');
  assert.ok(r1.sku.heightCm <= 100);
  const r2 = recommend({ heightCm: 195, distanceCm: 120, purpose: 'half' });
  assert.ok(r2.sku.widthCm >= 60);
});

test('非法/越界输入被归一化而不是抛错', () => {
  assert.deepEqual(normalizeInput({}), { heightCm: 170, distanceCm: 160, purpose: 'full' });
  const r = recommend({ heightCm: '', distanceCm: 'abc', purpose: 'weird' });
  assert.equal(r.input.heightCm, 170);
  assert.equal(r.input.distanceCm, 160);
  assert.equal(r.input.purpose, 'full');
  const clamped = recommend({ heightCm: 9999, distanceCm: -50 });
  assert.equal(clamped.input.heightCm, 220);
  assert.equal(clamped.input.distanceCm, 40);
});

test('距离分档口径正确', () => {
  assert.equal(evaluateDistance(80, 'full').level, 'too-near');
  assert.equal(evaluateDistance(160, 'full').level, 'ideal');
  assert.equal(evaluateDistance(300, 'full').level, 'far');
  assert.equal(evaluateDistance(400, 'full').level, 'too-far');
  assert.equal(evaluateDistance(100, 'half').level, 'ideal');
});

test('对齐判读为太近/太远时给出建议距离修正', () => {
  const far = recommendWithAlignment(
    { heightCm: 170, distanceCm: 160 },
    { status: 'too-far', score: 30, coverage: 0.4, cx: 0.5 },
  );
  assert.ok(far.alignment.suggestedDistanceCm < 160);
  const near = recommendWithAlignment(
    { heightCm: 170, distanceCm: 160 },
    { status: 'too-near', score: 40, coverage: 0.96, cx: 0.5 },
  );
  assert.ok(near.alignment.suggestedDistanceCm > 160);
});

test('目录款型尺寸字段完整且唯一', () => {
  const ids = new Set(CATALOG.map((s) => s.id));
  assert.equal(ids.size, CATALOG.length);
  for (const sku of CATALOG) {
    assert.ok(sku.widthCm > 0 && sku.heightCm > 0);
    assert.ok(['full', 'half'].includes(sku.purpose));
  }
});
