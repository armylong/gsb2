import { test } from 'node:test';
import assert from 'node:assert/strict';
import { resolveSpeech, sourceBadge } from '../src/lib/resolve.ts';
import { validateRouteSequence } from '../src/lib/validate.ts';
import { diffChars } from '../src/lib/diff.ts';
import type { Route, Stop } from '../src/types.ts';

const stops: Stop[] = [
  {
    id: 's1',
    code: 'S01',
    title: '序厅',
    speech: {
      normal: { text: '普通讲词', updatedAt: 1 },
      child: { text: '儿童讲词', updatedAt: 1 },
    },
  },
  {
    id: 's2',
    code: 'S02',
    title: '陶瓷厅',
    speech: { normal: { text: '只有普通版', updatedAt: 1 } },
  },
];

const route: Route = {
  id: 'r1',
  name: '测试线',
  description: '',
  stopCodes: ['S01', 'S02'],
  overrides: [
    {
      stopId: 's1',
      speech: { normal: { text: '线路独有普通版', updatedAt: 2 } },
    },
  ],
};

test('线路独有版本优先于公共讲词', () => {
  const r = resolveSpeech(stops[0], route, 'normal', { childFallback: 'normal' });
  assert.equal(r.source, 'route');
  assert.equal(r.text, '线路独有普通版');
  assert.equal(r.fellBack, false);
});

test('无独有版本时回落到公共讲词', () => {
  const r = resolveSpeech(stops[0], route, 'child', { childFallback: 'normal' });
  assert.equal(r.source, 'public');
  assert.equal(r.text, '儿童讲词');
});

test('儿童版缺失时按设定回退普通版并标记', () => {
  const r = resolveSpeech(stops[1], route, 'child', { childFallback: 'normal' });
  assert.equal(r.fellBack, true);
  assert.equal(r.audience, 'normal');
  assert.equal(r.text, '只有普通版');
  assert.match(sourceBadge(r).label, /已回退普通版/);
});

test('儿童版缺失且策略为标记缺失时不回退', () => {
  const r = resolveSpeech(stops[1], route, 'child', { childFallback: 'mark-missing' });
  assert.equal(r.source, 'missing');
  assert.equal(r.text, '');
  assert.equal(r.fellBack, true);
});

test('线路独有儿童版优先于公共儿童版，且回退时先走线路层普通版', () => {
  const r2: Route = {
    ...route,
    overrides: [
      {
        stopId: 's2',
        speech: { normal: { text: '线路普通版', updatedAt: 2 } },
      },
    ],
  };
  const r = resolveSpeech(stops[1], r2, 'child', { childFallback: 'normal' });
  assert.equal(r.source, 'route');
  assert.equal(r.text, '线路普通版');
  assert.equal(r.fellBack, true);
});

test('顺序校验：断链与重复都能识别', () => {
  const bad: Route = { ...route, stopCodes: ['S01', 'S99', 'S01'] };
  const issues = validateRouteSequence(bad, stops);
  assert.equal(issues.length, 2);
  assert.equal(issues[0].type, 'dangling');
  assert.equal(issues[0].code, 'S99');
  assert.equal(issues[1].type, 'duplicate');
});

test('LCS 差异：增删字符正确标注', () => {
  const ops = diffChars('青铜鼎', '青铜大鼎');
  const joined = ops
    .filter((o) => o.type !== 'same')
    .map((o) => `${o.type}:${o.value}`)
    .join('|');
  assert.equal(joined, 'add:大');
});
