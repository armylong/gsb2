import { useEffect, useMemo, useRef, useState } from 'react';
import { useWorkspace } from '../workspace';
import {
  CATEGORY_LABEL,
  DATE_MODES,
  READING_MODES,
  summarize,
  type RowAssessment,
  type RowCategory,
} from '../lib/model';
import { Badge, Button, Card, EmptyState, Select, Stat, cx } from './ui';

type Filter = 'all' | 'incomeable' | 'issue' | RowCategory;

const FILTER_TABS: Array<{ key: Filter; label: string }> = [
  { key: 'all', label: '全部记录' },
  { key: 'incomeable', label: '可收入' },
  { key: 'issue', label: '问题项' },
  { key: 'zero', label: '真零' },
  { key: 'empty-reading', label: '读数为空' },
  { key: 'bad-reading', label: '读数看不懂' },
  { key: 'bad-date', label: '日期异常' },
  { key: 'empty-sample', label: '样品号空' },
  { key: 'blank-line', label: '空白行' },
  { key: 'not-mapped', label: '列未对应' },
];

export function ReviewStep() {
  const { sources, assessments, activeSource, setDateMode, setReadingMode, locateRecord, goStep } = useWorkspace();
  const id = activeSource;
  const source = sources[id];
  const list = assessments[id];
  const [filter, setFilter] = useState<Filter>('issue');
  const prevCats = useRef<Map<string, RowCategory> | null>(null);
  const [changedCount, setChangedCount] = useState(0);

  // 读法切换后，对比每个条目的分类变化（组件在 App 中按 source 加 key，切稿会重置）
  useEffect(() => {
    const cur = new Map(list.map((a) => [a.key, a.category]));
    if (prevCats.current) {
      let changed = 0;
      for (const [key, cat] of cur) {
        if (prevCats.current.get(key) !== cat) changed += 1;
      }
      setChangedCount(changed);
    }
    prevCats.current = cur;
  }, [list]);

  const summary = useMemo(() => summarize(list), [list]);

  if (!source.rawText) {
    return (
      <Card>
        <EmptyState
          title={`稿 ${id} 还没有原稿`}
          desc="先载入原稿并完成列对应，才能指定日期与读数的读法、拆分空值 / 真零 / 看不懂的文字。"
          action={<Button variant="primary" onClick={() => goStep(0)}>去第 1 步载入</Button>}
        />
      </Card>
    );
  }

  const dateOption = DATE_MODES.find((m) => m.value === source.dateMode) ?? DATE_MODES[0]!;
  const readingOption = READING_MODES.find((m) => m.value === source.readingMode) ?? READING_MODES[0]!;

  const matchFilter = (a: RowAssessment): boolean => {
    switch (filter) {
      case 'all':
        return true;
      case 'incomeable':
        return a.incomeable;
      case 'issue':
        return !a.incomeable;
      default:
        return a.category === filter;
    }
  };

  const filtered = list.filter(matchFilter);
  const shown = filtered.slice(0, 500);

  const countFor = (key: Filter): number => {
    if (key === 'all') return summary.dataRecords;
    if (key === 'incomeable') return summary.incomeable;
    if (key === 'issue') return list.filter((a) => !a.incomeable).length;
    return summary.byCategory[key as RowCategory] ?? 0;
  };

  return (
    <div>
      <Card title={`读法指定 · 稿 ${id}`}>
        <div className="mode-grid">
          <div className="mode-block">
            <h3><span className="role-icon role-date" style={{ width: 24, height: 24, borderRadius: 7, fontSize: 12 }}>日</span>日期读法</h3>
            <Select value={source.dateMode} onChange={(e) => setDateMode(id, e.target.value as typeof source.dateMode)}>
              {DATE_MODES.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </Select>
            <div className="mode-desc">{dateOption.desc}</div>
            <div className="mode-example">例：{dateOption.example}</div>
          </div>
          <div className="mode-block">
            <h3><span className="role-icon role-reading" style={{ width: 24, height: 24, borderRadius: 7, fontSize: 12 }}>读</span>读数读法</h3>
            <Select value={source.readingMode} onChange={(e) => setReadingMode(id, e.target.value as typeof source.readingMode)}>
              {READING_MODES.map((m) => (
                <option key={m.value} value={m.value}>{m.label}</option>
              ))}
            </Select>
            <div className="mode-desc">{readingOption.desc}</div>
            <div className="mode-example">例：{readingOption.example}</div>
          </div>
        </div>
        {changedCount > 0 && (
          <div className="notice notice-info" style={{ marginTop: 14 }}>
            <span className="notice-icon">↻</span>
            <div><strong>读法已调整：{changedCount} 个条目的判定发生变化。</strong>下方统计、筛选和问题表已按新读法即时重算；点「定位原行」可回到原稿对应物理行。</div>
          </div>
        )}
        <div className="notice" style={{ marginTop: 10 }}>
          <span className="notice-icon">ℹ</span>
          <div>
            三类必须分开：<strong>空值</strong>（格子是空的，不算有效行）、<strong>真的零</strong>（解析出数值 0，是有效读数，合计时贡献 0，不能因为是 0 就丢行）、
            <strong>看不懂的文字</strong>（如「未测」「abc」「空?」，进入未收入清单并附原因）。
          </div>
        </div>
      </Card>

      <Card title={`分类统计 · 稿 ${id}`}>
        <div className="summary-grid">
          <Stat label="数据记录（不含表头）" value={summary.dataRecords} tone="blue" onClick={() => setFilter('all')} active={filter === 'all'} />
          <Stat label="可收入有效行" value={summary.incomeable} tone="green" onClick={() => setFilter('incomeable')} active={filter === 'incomeable'} hint="含真零" />
          <Stat label="其中：真的零" value={summary.zero} tone="green" onClick={() => setFilter('zero')} active={filter === 'zero'} />
          <Stat label="读数为空" value={summary.emptyReading} tone="amber" onClick={() => setFilter('empty-reading')} active={filter === 'empty-reading'} />
          <Stat label="读数看不懂" value={summary.badReading} tone="red" onClick={() => setFilter('bad-reading')} active={filter === 'bad-reading'} />
          <Stat label="日期异常/为空" value={summary.badDate} tone="red" onClick={() => setFilter('bad-date')} active={filter === 'bad-date'} />
          <Stat label="样品号为空" value={summary.emptySample} tone="amber" onClick={() => setFilter('empty-sample')} active={filter === 'empty-sample'} />
          <Stat label="空白行" value={summary.blankLines} tone="amber" onClick={() => setFilter('blank-line')} active={filter === 'blank-line'} />
          {summary.notMapped > 0 && <Stat label="列未对应/错位" value={summary.notMapped} tone="purple" onClick={() => setFilter('not-mapped')} active={filter === 'not-mapped'} />}
        </div>
      </Card>

      <Card
        title={`逐行核对 · 稿 ${id}`}
        actions={<Badge tone="neutral">{filtered.length} 条</Badge>}
        bodyClassName="tight"
      >
        <div style={{ padding: '14px 18px 0' }}>
          <div className="filter-tabs">
            {FILTER_TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                className={cx('filter-tab', filter === t.key && 'active')}
                onClick={() => setFilter(t.key)}
              >
                {t.label}
                <span className="count">{countFor(t.key)}</span>
              </button>
            ))}
          </div>
        </div>
        <div className="table-scroll" style={{ maxHeight: 560 }}>
          <table className="data-table issue-table">
            <thead>
              <tr>
                <th style={{ width: 110 }}>原始行</th>
                <th style={{ width: 170 }}>日期</th>
                <th style={{ width: 110 }}>样品号</th>
                <th style={{ width: 170 }}>读数</th>
                <th>判定与原因</th>
                <th style={{ width: 104 }}>操作</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((a) => (
                <tr key={a.key} className={cx(`cat-row-${a.category}`)}>
                  <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                    #{a.record.index + 1}
                    <div style={{ color: 'var(--ink-3)', fontSize: 11.5 }}>
                      L{a.record.startLine}{a.record.endLine !== a.record.startLine ? `–${a.record.endLine}` : ''}
                      {a.record.spansMultipleLines && ' · 多行'}
                    </div>
                  </td>
                  <td>
                    <div className={cx('value-raw', a.date.status === 'bad' && 'is-bad', a.date.status === 'empty' && 'is-empty')}>
                      {a.dateRaw.trim() === '' ? '（空）' : a.dateRaw}
                    </div>
                    <div style={{ marginTop: 4 }}>
                      {a.date.status === 'ok' && <Badge tone="green">→ {a.date.key}</Badge>}
                      {a.date.status === 'empty' && <Badge tone="amber">日期空</Badge>}
                      {a.date.status === 'bad' && <Badge tone="red">日期看不懂</Badge>}
                    </div>
                  </td>
                  <td>
                    <span className={cx('value-raw', a.sampleValue === '' && 'is-empty')}>{a.sampleValue === '' ? '（空）' : a.sampleValue}</span>
                  </td>
                  <td>
                    <div className={cx('value-raw', a.reading.status === 'bad' && 'is-bad', a.reading.status === 'empty' && 'is-empty', a.reading.status === 'zero' && 'is-zero')}>
                      {a.readingRaw.trim() === '' ? '（空）' : a.readingRaw}
                    </div>
                    <div style={{ marginTop: 4 }}>
                      {a.reading.status === 'ok' && <Badge tone="green">数值 {a.reading.value}</Badge>}
                      {a.reading.status === 'zero' && <Badge tone="green">真零 0</Badge>}
                      {a.reading.status === 'empty' && <Badge tone="amber">空值</Badge>}
                      {a.reading.status === 'bad' && <Badge tone="red">无法取数</Badge>}
                    </div>
                  </td>
                  <td>
                    <Badge tone={categoryTone(a.category)}>{CATEGORY_LABEL[a.category]}</Badge>
                    <div className="reason-cell">{a.reasons.join('；') || '通过全部检查'}</div>
                  </td>
                  <td>
                    <Button size="sm" onClick={() => locateRecord(id, a.record.index)}>
                      <IconLocate /> 定位原行
                    </Button>
                  </td>
                </tr>
              ))}
              {shown.length === 0 && (
                <tr>
                  <td colSpan={6}>
                    <div className="empty-state" style={{ padding: '30px 20px' }}>
                      <div className="empty-title">当前筛选下没有条目</div>
                      <div className="empty-desc">换一个分类，或调整读法后再看。</div>
                      <Button size="sm" onClick={() => setFilter('all')}>查看全部</Button>
                    </div>
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        {filtered.length > shown.length && (
          <div style={{ padding: '10px 18px', fontSize: 12.5, color: 'var(--ink-3)', borderTop: '1px solid var(--line)' }}>
            仅展示前 500 条，共 {filtered.length} 条；完整清单以导出的未收入 CSV 为准。
          </div>
        )}
      </Card>
      <div className="flow-hint">
        <span className="kbd">提示</span>
        点「定位原行」会跳回第 1 步并高亮该记录的物理行范围（含引号跨行）；回来后筛选与读法保持不变。
      </div>
    </div>
  );
}

function categoryTone(category: RowCategory): 'green' | 'amber' | 'red' | 'purple' | 'blue' | 'neutral' {
  switch (category) {
    case 'valid':
      return 'green';
    case 'zero':
      return 'green';
    case 'empty-reading':
    case 'empty-sample':
    case 'blank-line':
      return 'amber';
    case 'bad-reading':
    case 'bad-date':
      return 'red';
    case 'not-mapped':
      return 'purple';
    default:
      return 'neutral';
  }
}

function IconLocate() {
  return (
    <svg width="13" height="13" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M8 14s5-4.4 5-8A5 5 0 103 6c0 3.6 5 8 5 8z" stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round" />
      <circle cx="8" cy="6" r="1.8" stroke="currentColor" strokeWidth="1.4" />
    </svg>
  );
}
