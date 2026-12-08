/**
 * 归因与快照单测（node --test，无外部依赖）
 *
 * 验证：
 *  - 条目按时间落点归入覆盖它的访问，而不是最新访问
 *  - 跨文档不串
 *  - 显示/导出读同一份快照
 *  - 缺失状态清楚（not-applicable / empty / unsupported / not-found）
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  selectVisitForTime,
  entriesWithinVisit,
  describeAttribution,
} from '../src/shared/attribution.js';
import { buildVisitSnapshot } from '../src/shared/snapshot.js';

const ALL_CAPS = {
  lcp: true,
  layoutShift: true,
  eventTiming: true,
  resource: true,
  longTask: true,
};

const NO_CAPS = {
  lcp: false,
  layoutShift: false,
  eventTiming: false,
  resource: false,
  longTask: false,
};

function visit(overrides = {}) {
  return {
    visitId: 'v1',
    seq: 1,
    sessionId: 's',
    docId: 'doc-A',
    docTimeOrigin: 1000,
    kind: 'initial',
    url: 'http://x/',
    path: '/',
    title: 't',
    windowStart: 1000,
    startedAt: 1100,
    endedAt: null,
    endedReason: null,
    nav: {
      type: 'navigate',
      responseStart: 120,
      domInteractive: 400,
      domContentLoadedEventEnd: 450,
      loadEventEnd: 600,
      transferSize: 1024,
      encodedBodySize: 900,
      nextHopProtocol: 'h2',
    },
    entries: {
      lcp: [],
      layoutShift: [],
      keyboard: [],
      interactions: [],
      resources: [],
    },
    typingProbes: [],
    ...overrides,
  };
}

const snap = (v, caps = ALL_CAPS) => buildVisitSnapshot(v, { capabilities: caps });

test('条目按时间落点归入覆盖它的访问，而不是最新访问', () => {
  const oldVisit = visit({ visitId: 'v1', windowStart: 1000, startedAt: 1100, endedAt: 2000 });
  const newVisit = visit({ visitId: 'v2', windowStart: 2100, startedAt: 2100, endedAt: 3000 });
  const visits = [oldVisit, newVisit];

  assert.equal(selectVisitForTime(visits, 1500, 'doc-A').visitId, 'v1');
  assert.equal(selectVisitForTime(visits, 2500, 'doc-A').visitId, 'v2');
  /* 旧访问结束之后的条目不会回填到旧访问 */
  assert.equal(selectVisitForTime(visits, 2001, 'doc-A'), null);
});

test('跨文档不归因', () => {
  const docA = visit({ visitId: 'v1', docId: 'doc-A', windowStart: 1000, endedAt: 2000 });
  const docB = visit({ visitId: 'v3', docId: 'doc-B', windowStart: 1000, startedAt: 1100, endedAt: 2500 });
  const visits = [docA, docB];

  assert.equal(selectVisitForTime(visits, 1400, 'doc-B').visitId, 'v3');
  assert.equal(describeAttribution(visits, 1400, 'doc-B').visitId, 'v3');
  assert.equal(describeAttribution(visits, 5000, 'doc-B').visitId, null);
});

test('时间窗过滤器排除窗外条目', () => {
  const v = visit({ windowStart: 1000, endedAt: 2000 });
  const list = [{ startTime: 900 }, { startTime: 1200 }, { startTime: 2100 }];
  assert.deepEqual(entriesWithinVisit(v, list), [{ startTime: 1200 }]);
});

test('未结束访问的窗口上界为无穷，但只包含起始之后的条目', () => {
  const v = visit({ windowStart: 3000, endedAt: null });
  assert.equal(entriesWithinVisit(v, [{ startTime: 2500 }, { startTime: 3500 }]).length, 1);
});

test('软切页访问的到达指标是明确的“不适用”', () => {
  const soft = visit({ kind: 'soft:navigate', nav: null });
  const s = snap(soft);
  assert.equal(s.metrics.arrival.status, 'not-applicable');
  assert.match(s.metrics.arrival.reason, /没有新的文档导航计时/);
  assert.ok(s.missing.some((m) => m.metric === 'arrival'));
});

test('BFCache 恢复同样明确标出不适用', () => {
  const bf = visit({ kind: 'bfcache', nav: null });
  const s = snap(bf);
  assert.equal(s.metrics.arrival.status, 'not-applicable');
  assert.match(s.metrics.arrival.reason, /BFCache/);
});

test('没有键入的访问给出 empty 与原因', () => {
  const s = snap(visit());
  assert.equal(s.metrics.typing.status, 'empty');
  assert.match(s.metrics.typing.reason, /没有键入/);
});

test('什么能力都没有的浏览器全部标 unsupported，而不是 0', () => {
  const s = snap(visit(), NO_CAPS);
  for (const key of ['lcp', 'cls', 'input', 'longTasks', 'resources']) {
    assert.equal(s.metrics[key].status, 'unsupported', key);
    assert.equal(s.metrics[key].value, null, key);
  }
  assert.equal(s.missing.length >= 5, true);
});

test('找不到访问时快照是 not-found 并带缺失说明', () => {
  const s = snap(null);
  assert.equal(s.status, 'not-found');
  assert.equal(s.missing[0].metric, 'visit');
});

test('LCP 与 CLS 从条目聚合到快照', () => {
  const v = visit({
    docTimeOrigin: 1000,
    windowStart: 1000,
    endedAt: 2000,
    entries: {
      ...visit().entries,
      lcp: [{ startTime: 1400, loadTime: 800, renderTime: 400, size: 100, url: '/a.png', element: null }],
      layoutShift: [
        { startTime: 1200, value: 0.1, sources: [] },
        { startTime: 1600, value: 0.05, sources: [] },
      ],
    },
  });
  const s = snap(v);
  assert.equal(s.metrics.lcp.status, 'ok');
  assert.equal(s.metrics.lcp.value.startTime, 400);
  assert.equal(s.metrics.lcp.value.loadTime, 800);
  assert.equal(s.metrics.cls.value.cls, 0.15);
  assert.equal(s.metrics.cls.value.count, 2);
  assert.equal(s.metrics.arrival.status, 'ok');
  assert.equal(s.metrics.arrival.value.responseStart, 120);
});
