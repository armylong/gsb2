/**
 * 违规审计存储：JSONL 事件溯源。
 *
 * 事件流：
 *  - report：浏览器 CSP report-uri 上报的一条违规（权威证据，原样保留 csp-report）；
 *  - probe ：页面演练侧在发起受控攻击前上报的场景探针（用于把冲突族与具体演练动作关联）；
 *  - status：审计台 / CLI 对记录的处置流转（open -> resolved -> open）。
 *
 * 所有事件 append 到 <dataDir>/events.jsonl，启动时回放重建内存视图；
 * 这样审计闭环的每一步都有迹可循，且无需任何外部数据库。
 */

import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import {
  classifyCspReport,
  classifyRawCspReport,
  pathnameOf,
  SCENARIO_CATEGORY,
  type LabScenario,
  type RawCspReport,
  type ViolationCategory,
} from '../../shared/csp-policy.js';

export type AuditStatus = 'open' | 'resolved';

export interface ProbeEvent {
  kind: 'probe';
  id: string;
  at: string;
  scenario: LabScenario;
  label: string;
  docPath: string;
  matchedReportId?: string;
}

export interface AuditRecord {
  id: string;
  at: string;
  category: ViolationCategory;
  status: AuditStatus;
  note?: string;
  docUri: string;
  docPath: string;
  directive: string;
  effectiveDirective: string;
  blockedUri: string;
  lineNumber?: number;
  columnNumber?: number;
  sourceFile?: string;
  scriptSample?: string;
  disposition?: string;
  originalPolicy?: string;
  scenario?: LabScenario;
  scenarioLabel?: string;
  correlation: 'csp-only' | 'probe-linked';
  report: RawCspReport;
}

type StoreEvent =
  | { kind: 'report'; id: string; at: string; record: AuditRecord }
  | ProbeEvent
  | { kind: 'status'; at: string; id: string; status: AuditStatus; note?: string };

export interface ReportQuery {
  docContains?: string;
  category?: ViolationCategory | string;
  status?: AuditStatus;
  scenario?: LabScenario;
  limit?: number;
}

export interface AuditSummary {
  total: number;
  open: number;
  resolved: number;
  byCategory: Record<string, number>;
  byDoc: Record<string, number>;
  byDirective: Record<string, number>;
  probeCount: number;
}

const CORRELATION_WINDOW_MS = 15_000;

export class ReportStore {
  private readonly eventsFile: string;
  private readonly records = new Map<string, AuditRecord>();
  private readonly probes = new Map<string, ProbeEvent>();
  private eventCount = 0;

  constructor(private readonly dataDir: string) {
    this.eventsFile = path.join(dataDir, 'events.jsonl');
    fs.mkdirSync(dataDir, { recursive: true });
    if (fs.existsSync(this.eventsFile)) {
      this.replay();
    }
  }

  private append(event: StoreEvent): void {
    fs.appendFileSync(this.eventsFile, JSON.stringify(event) + '\n', 'utf8');
    this.eventCount += 1;
  }

  private replay(): void {
    const lines = fs.readFileSync(this.eventsFile, 'utf8').split('\n').filter((l) => l.trim());
    for (const line of lines) {
      let event: StoreEvent;
      try {
        event = JSON.parse(line) as StoreEvent;
      } catch {
        continue;
      }
      this.applyEvent(event, { persist: false });
    }
  }

  private applyEvent(event: StoreEvent, opts: { persist: boolean }): void {
    if (event.kind === 'report') {
      this.records.set(event.id, event.record);
    } else if (event.kind === 'probe') {
      this.probes.set(event.id, event);
    } else if (event.kind === 'status') {
      const record = this.records.get(event.id);
      if (record) {
        record.status = event.status;
        if (event.note !== undefined) record.note = event.note;
      }
    }
    if (opts.persist) this.append(event);
  }

  /** 接收一条浏览器 CSP 上报；与时间窗内同文档、冲突族兼容的演练探针关联后入库。 */
  addCspReport(raw: RawCspReport): AuditRecord {
    const id = `rpt_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const at = new Date().toISOString();
    const docUri = raw['document-uri'] ?? '';
    const docPath = pathnameOf(docUri) || '(unknown)';

    const rawCategory = classifyRawCspReport(raw);
    const now = Date.now();
    const withinWindow = (probe: ProbeEvent): boolean => {
      const age = now - new Date(probe.at).getTime();
      return age >= -2000 && age <= CORRELATION_WINDOW_MS;
    };
    const categoryCompatible = (probe: ProbeEvent): boolean => {
      const probeCategory = SCENARIO_CATEGORY[probe.scenario];
      if (probeCategory === rawCategory) return true;
      // 旧浏览器缺少 *-attr 粒度指令时，原始分类可能把事件处理器归为 inline-script。
      if (rawCategory === 'inline-script' && probeCategory === 'inline-event-handler') return true;
      return false;
    };

    // 仅关联「同文档 + 时间窗 + 冲突族兼容」的未匹配探针（FIFO），避免不同动作的报告/探针串味。
    let linkedProbe: ProbeEvent | undefined;
    for (const probe of this.probes.values()) {
      if (probe.matchedReportId) continue;
      if (probe.docPath !== docPath) continue;
      if (!withinWindow(probe)) continue;
      if (categoryCompatible(probe)) {
        linkedProbe = probe;
        break;
      }
    }

    const category = classifyCspReport(raw, linkedProbe ? { scenario: linkedProbe.scenario } : null);
    const record: AuditRecord = {
      id,
      at,
      category,
      status: 'open',
      docUri,
      docPath,
      directive: raw['violated-directive'] ?? '',
      effectiveDirective: raw['effective-directive'] ?? raw['violated-directive'] ?? '',
      blockedUri: raw['blocked-uri'] ?? '',
      lineNumber: raw['line-number'],
      columnNumber: raw['column-number'],
      sourceFile: raw['source-file'],
      scriptSample: raw['script-sample'],
      disposition: raw.disposition,
      originalPolicy: raw['original-policy'],
      scenario: linkedProbe?.scenario,
      scenarioLabel: linkedProbe?.label,
      correlation: linkedProbe ? 'probe-linked' : 'csp-only',
      report: raw,
    };

    this.applyEvent({ kind: 'report', id, at, record }, { persist: true });
    if (linkedProbe) {
      linkedProbe.matchedReportId = id;
      // 关联关系回写一条探针事件（追加 matched 字段的新事件，回放时以最后状态为准由内存对象承载）。
      this.append({ ...linkedProbe, matchedReportId: id });
    }
    return record;
  }

  /** 页面演练探针。 */
  addProbe(input: { scenario: LabScenario; label?: string; docUri?: string }): ProbeEvent {
    const id = `prb_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const probe: ProbeEvent = {
      kind: 'probe',
      id,
      at: new Date().toISOString(),
      scenario: input.scenario,
      label: input.label ?? input.scenario,
      docPath: pathnameOf(input.docUri) || '(unknown)',
    };
    this.applyEvent(probe, { persist: true });
    return probe;
  }
  list(query: ReportQuery = {}): AuditRecord[] {
    let items = [...this.records.values()];
    if (query.docContains) {
      const needle = query.docContains.toLowerCase();
      items = items.filter((r) => r.docPath.toLowerCase().includes(needle) || r.docUri.toLowerCase().includes(needle));
    }
    if (query.category) items = items.filter((r) => r.category === query.category);
    if (query.status) items = items.filter((r) => r.status === query.status);
    if (query.scenario) items = items.filter((r) => r.scenario === query.scenario);
    items.sort((a, b) => (a.at < b.at ? 1 : a.at > b.at ? -1 : 0));
    const limit = query.limit ?? 500;
    return items.slice(0, limit);
  }

  get(id: string): AuditRecord | undefined {
    return this.records.get(id);
  }

  setStatus(id: string, status: AuditStatus, note?: string): AuditRecord | undefined {
    const record = this.records.get(id);
    if (!record) return undefined;
    const event: StoreEvent = { kind: 'status', at: new Date().toISOString(), id, status, note };
    this.applyEvent(event, { persist: true });
    return record;
  }

  summary(): AuditSummary {
    const byCategory: Record<string, number> = {};
    const byDoc: Record<string, number> = {};
    const byDirective: Record<string, number> = {};
    let open = 0;
    let resolved = 0;
    for (const r of this.records.values()) {
      byCategory[r.category] = (byCategory[r.category] ?? 0) + 1;
      byDoc[r.docPath] = (byDoc[r.docPath] ?? 0) + 1;
      const dir = (r.effectiveDirective || r.directive || 'unknown').split(' ')[0] || 'unknown';
      byDirective[dir] = (byDirective[dir] ?? 0) + 1;
      if (r.status === 'resolved') resolved += 1;
      else open += 1;
    }
    return { total: this.records.size, open, resolved, byCategory, byDoc, byDirective, probeCount: this.probes.size };
  }

  /** 导出 Markdown 审计报告（CLI 与审计台下载共用）。 */
  exportMarkdown(query: ReportQuery = {}): string {
    const items = this.list({ ...query, limit: 10000 });
    const s = this.summary();
    const lines: string[] = [];
    lines.push('# CSP 违规审计报告');
    lines.push('');
    lines.push(`- 生成时间：${new Date().toISOString()}`);
    lines.push(`- 违规记录总数：${s.total}（待处置 ${s.open} / 已处置 ${s.resolved}）`);
    lines.push(`- 演练探针：${s.probeCount}`);
    lines.push('');
    lines.push('## 冲突族分布');
    lines.push('');
    lines.push('| 冲突族 | 数量 |');
    lines.push('| --- | ---: |');
    for (const [cat, n] of Object.entries(s.byCategory)) lines.push(`| ${cat} | ${n} |`);
    lines.push('');
    lines.push('## 明细');
    lines.push('');
    lines.push('| 时间 | 文档 | 冲突族 | 指令 | blocked-uri | 位置 | 状态 | 关联场景 |');
    lines.push('| --- | --- | --- | --- | --- | --- | --- | --- |');
    for (const r of items) {
      const loc = r.lineNumber ? `${r.lineNumber}:${r.columnNumber ?? ''}` : '-';
      lines.push(
        `| ${r.at} | ${r.docPath} | ${r.category} | ${r.effectiveDirective || r.directive} | ${r.blockedUri || '-'} | ${loc} | ${r.status} | ${r.scenarioLabel ?? '-'} |`,
      );
    }
    lines.push('');
    return lines.join('\n');
  }
}
