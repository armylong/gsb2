import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { ReportStore } from '../src/server/report-store.js';

function tmpDataDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'csp-audit-store-'));
}

function sampleReport(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    'document-uri': 'http://127.0.0.1:8080/app/',
    'violated-directive': "script-src 'self'",
    'effective-directive': 'script-src',
    'blocked-uri': 'eval',
    'line-number': 12,
    ...overrides,
  };
}

test('ReportStore: 接收 CSP 报告并分类、汇总、筛选', () => {
  const store = new ReportStore(tmpDataDir());
  const r1 = store.addCspReport(sampleReport());
  const r2 = store.addCspReport(
    sampleReport({
      'document-uri': 'http://127.0.0.1:8080/legacy/',
      'effective-directive': 'connect-src',
      'violated-directive': "connect-src 'self'",
      'blocked-uri': 'https://telemetry.example.test/collect',
    }),
  );

  assert.equal(r1.category, 'unsafe-eval');
  assert.equal(r2.category, 'unauthorized-connection');
  assert.equal(r1.status, 'open');

  const summary = store.summary();
  assert.equal(summary.total, 2);
  assert.equal(summary.open, 2);
  assert.equal(summary.byCategory['unsafe-eval'], 1);
  assert.equal(summary.byCategory['unauthorized-connection'], 1);
  assert.ok(summary.byDoc['/app/'] === 1);
  assert.ok(summary.byDoc['/legacy/'] === 1);

  assert.equal(store.list({ category: 'unsafe-eval' }).length, 1);
  assert.equal(store.list({ docContains: '/legacy/' }).length, 1);
});

test('ReportStore: 探针与同文档时间窗内报告关联并细化分类', () => {
  const store = new ReportStore(tmpDataDir());
  store.addProbe({ scenario: 'inline-handler', label: '点击演练按钮', docUri: 'http://127.0.0.1:8080/app/' });
  const record = store.addCspReport(
    sampleReport({ 'blocked-uri': 'inline', 'line-number': 88 }),
  );
  assert.equal(record.category, 'inline-event-handler');
  assert.equal(record.correlation, 'probe-linked');
  assert.equal(record.scenario, 'inline-handler');
  assert.equal(store.summary().probeCount, 1);
});

test('ReportStore: 处置状态流转持久化，重放事件流后仍在', () => {
  const dir = tmpDataDir();
  const store1 = new ReportStore(dir);
  const record = store1.addCspReport(sampleReport());
  const updated = store1.setStatus(record.id, 'resolved', '测试处置');
  assert.equal(updated?.status, 'resolved');
  assert.equal(updated?.note, '测试处置');
  assert.equal(store1.summary().resolved, 1);

  // 模拟服务重启：从 JSONL 回放。
  const store2 = new ReportStore(dir);
  const reloaded = store2.get(record.id);
  assert.ok(reloaded);
  assert.equal(reloaded?.status, 'resolved');
  assert.equal(reloaded?.note, '测试处置');
  assert.equal(store2.summary().total, 1);

  store2.setStatus(record.id, 'open');
  assert.equal(store2.get(record.id)?.status, 'open');
});

test('ReportStore: Markdown 导出包含记录与冲突族', () => {
  const store = new ReportStore(tmpDataDir());
  store.addCspReport(sampleReport());
  const md = store.exportMarkdown();
  assert.match(md, /# CSP 违规审计报告/);
  assert.match(md, /unsafe-eval/);
  assert.match(md, /\/app\//);
});
