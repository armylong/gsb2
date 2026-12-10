import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildStrictCspHeader,
  assertNoCspRelaxations,
  classifyCspReport,
  unwrapCspReport,
  CATEGORY_LABELS,
  type RawCspReport,
} from '../shared/csp-policy.js';
import { queryVouchers, VOUCHERS, DEFAULT_QUERY } from '../shared/vouchers.js';

test('严格 CSP 头包含全部锁定指令且不含任何放宽项', () => {
  const header = buildStrictCspHeader();
  assert.match(header, /default-src 'none'/);
  assert.match(header, /script-src 'self'/);
  assert.match(header, /style-src 'self'/);
  assert.match(header, /connect-src 'self'/);
  assert.match(header, /base-uri 'none'/);
  assert.match(header, /object-src 'none'/);
  assert.match(header, /frame-ancestors 'none'/);
  assert.match(header, /report-uri \/csp\/report/);
  assert.doesNotMatch(header, /unsafe-inline/);
  assert.doesNotMatch(header, /unsafe-eval/);
  assert.doesNotMatch(header, /\*/);
  assert.doesNotThrow(() => assertNoCspRelaxations(header));
});

test('classifyCspReport: eval 拦截归为 unsafe-eval', () => {
  const report: RawCspReport = {
    'effective-directive': 'script-src',
    'violated-directive': "script-src 'self'",
    'blocked-uri': 'eval',
    'document-uri': 'http://127.0.0.1:8080/app/',
  };
  assert.equal(classifyCspReport(report), 'unsafe-eval');
});

test('classifyCspReport: 内联脚本 blocked-uri=inline 归为 inline-script', () => {
  const report: RawCspReport = {
    'effective-directive': 'script-src',
    'violated-directive': "script-src 'self'",
    'blocked-uri': 'inline',
    'source-file': 'http://127.0.0.1:8080/legacy/',
    'line-number': 40,
  };
  assert.equal(classifyCspReport(report), 'inline-script');
});

test('classifyCspReport: 探针关联仅在冲突族兼容时采用', () => {
  // CSP3 粒度指令：script-src-attr + inline 直接判定为内联事件处理器。
  assert.equal(
    classifyCspReport({ 'effective-directive': 'script-src-attr', 'blocked-uri': 'inline' }),
    'inline-event-handler',
  );
  // 旧浏览器只给 script-src + inline 时，兼容探针可把内联脚本细化为内联事件。
  const genericInline: RawCspReport = {
    'effective-directive': 'script-src',
    'violated-directive': "script-src 'self'",
    'blocked-uri': 'inline',
  };
  assert.equal(classifyCspReport(genericInline, { scenario: 'inline-handler' }), 'inline-event-handler');
  // 不兼容的探针（eval 场景）不得覆盖原始的 inline 证据。
  assert.equal(classifyCspReport(genericInline, { scenario: 'eval' }), 'inline-script');
  // eval 原始报告与 function-ctor 探针同族（都归 unsafe-eval）。
  const evalReport: RawCspReport = { 'effective-directive': 'script-src', 'blocked-uri': 'eval' };
  assert.equal(classifyCspReport(evalReport, { scenario: 'function-ctor' }), 'unsafe-eval');
});

test('classifyCspReport: 跨源脚本 URL 归为 unauthorized-script', () => {
  const report: RawCspReport = {
    'effective-directive': 'script-src',
    'violated-directive': "script-src 'self'",
    'blocked-uri': 'https://legacy-cdn.example.test/legacy-widget.js',
  };
  assert.equal(classifyCspReport(report), 'unauthorized-script');
});

test('classifyCspReport: style-src inline 归为 inline-style；connect/img 归为违规外联', () => {
  assert.equal(
    classifyCspReport({ 'effective-directive': 'style-src', 'blocked-uri': 'inline' }),
    'inline-style',
  );
  assert.equal(
    classifyCspReport({ 'effective-directive': 'connect-src', 'blocked-uri': 'https://exfil.test/x' }),
    'unauthorized-connection',
  );
  assert.equal(
    classifyCspReport({ 'effective-directive': 'img-src', 'blocked-uri': 'https://tracker.test/p.png' }),
    'unauthorized-connection',
  );
});

test('unwrapCspReport 兼容包裹与裸报告', () => {
  const wrapped = { 'csp-report': { 'blocked-uri': 'eval', 'effective-directive': 'script-src' } };
  const unwrapped = unwrapCspReport(wrapped);
  assert.ok(unwrapped);
  assert.equal(unwrapped?.['blocked-uri'], 'eval');
  const bare = { 'violated-directive': "script-src 'self'" };
  assert.ok(unwrapCspReport(bare));
  assert.equal(unwrapCspReport({ hello: 1 }), null);
  assert.equal(CATEGORY_LABELS['inline-event-handler'], '内联事件处理器');
});

test('queryVouchers: 关键词 / 状态过滤 / 排序行为正确', () => {
  const byShen = queryVouchers(VOUCHERS, { ...DEFAULT_QUERY, keyword: '沈砚秋' });
  assert.equal(byShen.length, 1);
  assert.equal(byShen[0]?.voucherNo, 'JY-2026-0101');

  const overdue = queryVouchers(VOUCHERS, { ...DEFAULT_QUERY, status: 'overdue' });
  assert.equal(overdue.length, 4);
  assert.ok(overdue.every((r) => r.status === 'overdue'));

  const asc = queryVouchers(VOUCHERS, { ...DEFAULT_QUERY, sortKey: 'borrowDate', sortDirection: 'asc' });
  assert.equal(asc[0]?.borrowDate, '2026-08-05');
  const desc = queryVouchers(VOUCHERS, { ...DEFAULT_QUERY, sortKey: 'borrowDate', sortDirection: 'desc' });
  assert.equal(desc[0]?.borrowDate, '2026-10-22');

  // 空关键词 + 全状态 = 全量
  assert.equal(queryVouchers(VOUCHERS, DEFAULT_QUERY).length, VOUCHERS.length);
});
