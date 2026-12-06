import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportConfig, importConfig } from './serialize.ts';
import type { KeyEvent, MatrixConfig } from './types.ts';
import { keyId } from './types.ts';
import { PRESETS } from './presets.ts';

const config: MatrixConfig = {
  dims: { rows: 4, cols: 4 },
  labels: ['1', '2', '3', 'A', '4', '5', '6', 'B', '7', '8', '9', 'C', '*', '0', '#', 'D'],
  components: { global: 'diode-r2c', overrides: { [keyId(1, 1)]: 'diode-c2r' } },
};
const events: KeyEvent[] = [
  { seq: 0, keyId: keyId(0, 0), type: 'down' },
  { seq: 1, keyId: keyId(1, 1), type: 'up' },
];

test('导出再导入：数据完整还原', () => {
  const text = exportConfig(config, events);
  const result = importConfig(text);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, []);
  assert.deepEqual(result.config!.dims, config.dims);
  assert.deepEqual(result.config!.components, config.components);
  assert.deepEqual(result.config!.labels, config.labels);
  assert.deepEqual(result.events, events);
});

test('导入不存在的键位：明确报错且不产出该数据，原内容不受影响', () => {
  const bad = JSON.parse(exportConfig(config, events)) as Record<string, unknown>;
  bad.events = [
    { keyId: 'r9c9', type: 'down' },
    { keyId: keyId(0, 0), type: 'down' },
  ];
  (bad.overrides as Record<string, unknown>).r7c2 = 'diode-r2c';
  const result = importConfig(JSON.stringify(bad));
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((e) => e.includes('r9c9')));
  assert.ok(result.errors.some((e) => e.includes('r7c2')));
  // 合法部分仍然可用
  assert.deepEqual(result.events!.map((e) => e.keyId), [keyId(0, 0)]);
  assert.equal(result.config!.components.overrides['r7c2'], undefined);
  // 调用方保留原样例：再次导入合法文件依然成功
  const again = importConfig(exportConfig(config, events));
  assert.equal(again.ok, true);
});

test('导入坏 JSON / 错误尺寸：返回错误而非抛异常', () => {
  assert.equal(importConfig('{not json').ok, false);
  const wrong = importConfig(JSON.stringify({ app: 'keyboard-matrix-sim', dims: { rows: 1, cols: 1 } }));
  assert.equal(wrong.ok, false);
  assert.ok(wrong.errors.some((e) => e.includes('矩阵尺寸')));
});

test('内置摆法自洽：事件只引用存在的键位且可被导入校验接受', () => {
  for (const preset of PRESETS) {
    const result = importConfig(exportConfig(preset.config, preset.events));
    assert.equal(result.ok, true, preset.id);
    for (const ev of preset.events) {
      assert.match(ev.keyId, /^r\d+c\d+$/);
    }
  }
});
