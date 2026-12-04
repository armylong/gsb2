import { useMemo } from 'react';
import { useWorkspace } from '../workspace';
import { downloadTextFile, parseCSV, timestampSlug } from '../lib/csv';
import { CATEGORY_LABEL } from '../lib/model';
import { Badge, Button, Card, cx } from './ui';

export function ExportStep() {
  const { merge, acceptedCsv, excludedCsv, selfCheck } = useWorkspace();

  const acceptedPreview = useMemo(() => parseCSV(acceptedCsv, ','), [acceptedCsv]);
  const excludedPreview = useMemo(() => parseCSV(excludedCsv, ','), [excludedCsv]);
  const acceptedBytes = useMemo(() => new Blob([acceptedCsv]).size, [acceptedCsv]);
  const excludedBytes = useMemo(() => new Blob([excludedCsv]).size, [excludedCsv]);

  const excludedBreakdown = useMemo(() => {
    const map = new Map<string, number>();
    for (const x of merge.excluded) {
      const label = x.category === 'conflict' ? '冲突取舍/待决' : CATEGORY_LABEL[x.category];
      map.set(label, (map.get(label) ?? 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => b[1] - a[1]);
  }, [merge.excluded]);

  const downloadAccepted = () => {
    downloadTextFile(`测量结果_有效行_${timestampSlug()}.csv`, `﻿${acceptedCsv}`);
  };
  const downloadExcluded = () => {
    downloadTextFile(`未收入清单_${timestampSlug()}.csv`, `﻿${excludedCsv}`);
  };
  const downloadBoth = () => {
    downloadAccepted();
    window.setTimeout(downloadExcluded, 400);
  };

  return (
    <div>
      <Card>
        <div className={cx('check-panel', selfCheck.ok ? 'ok' : 'fail')}>
          <span style={{ fontSize: 20, lineHeight: 1 }}>{selfCheck.ok ? '✓' : '✕'}</span>
          <div>
            <strong>
              导出回对自检：{selfCheck.ok ? `通过（${selfCheck.checked} 条有效行全部对得回原稿）` : `发现 ${selfCheck.problems.length} 个问题`}
            </strong>
            <div style={{ marginTop: 4 }}>
              程序把即将下载的有效行 CSV 重新解析，逐条用「来源稿 + 原始起始/结束行 + 原始记录文本」回到两份原稿核对；
              带多行引号、重复列名的条目也会逐字符比对。
              {selfCheck.ok && ' 导出文件中的换行、逗号、双引号均按 RFC 4180 转义，再次打开不会错行。'}
            </div>
            {!selfCheck.ok && (
              <ul className="check-list">
                {selfCheck.problems.slice(0, 12).map((p, i) => (
                  <li key={i}>{p}</li>
                ))}
              </ul>
            )}
          </div>
        </div>
      </Card>

      <div className="export-grid">
        <div className="export-card primary-export">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div className="export-icon icon-valid"><IconDownload /></div>
            <div>
              <div className="export-title">收到的有效行</div>
              <div className="export-meta">测量结果_有效行_时间戳.csv · {merge.accepted.length} 行 · {(acceptedBytes / 1024).toFixed(1)} KB</div>
            </div>
          </div>
          <p className="hint-text">
            含日期、样品号、读数、读数/日期原值、来源稿、来源文件、记录序号、原始起止行、回溯锚点与<strong>原始记录文本</strong>。
            真零行包含在内；冲突只包含你裁决保留的那一侧。
          </p>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap' }}>
            <Button variant="primary" size="lg" onClick={downloadAccepted} disabled={merge.accepted.length === 0}>
              <IconDownload /> 下载有效行 CSV
            </Button>
            <Button size="lg" onClick={downloadBoth}>两份一起下载</Button>
          </div>
        </div>

        <div className="export-card">
          <div style={{ display: 'flex', alignItems: 'center', gap: 12 }}>
            <div className="export-icon icon-excluded"><IconList /></div>
            <div>
              <div className="export-title">没有收入的清单</div>
              <div className="export-meta">未收入清单_时间戳.csv · {merge.excluded.length} 条 · {(excludedBytes / 1024).toFixed(1)} KB</div>
            </div>
          </div>
          <p className="hint-text">
            每条都带未收入原因与原稿位置：空值、看不懂的文字、日期异常、空白行、列未对应，以及冲突中被放弃 / 尚未裁决的行。
          </p>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {excludedBreakdown.map(([label, count]) => (
              <Badge key={label} tone={label === '冲突取舍/待决' ? 'purple' : 'amber'}>{label} × {count}</Badge>
            ))}
            {merge.excluded.length === 0 && <Badge tone="green">全部行均已收入</Badge>}
          </div>
          <div>
            <Button variant="dark" size="lg" onClick={downloadExcluded} disabled={merge.excluded.length === 0}>
              <IconDownload /> 下载未收入清单 CSV
            </Button>
          </div>
        </div>
      </div>

      <Card title="有效行导出预览（前 8 条）" bodyClassName="tight" className="preview-pane">
        <CsvPreview parsed={acceptedPreview} maxRows={8} />
      </Card>

      <Card title="未收入清单预览（前 8 条）" bodyClassName="tight" className="preview-pane">
        <CsvPreview parsed={excludedPreview} maxRows={8} />
      </Card>

      <Card title="给汇总同事的一句话说明">
        <div className="notice notice-info">
          <span className="notice-icon">📋</span>
          <div>
            打开「有效行」CSV 后，每行的「回溯锚点」形如 <span className="mono">稿 A！第 12–15 行</span>，
            对应原稿里的物理行（引号内换行也算行）；「原始记录文本」列保留了该行的完整原文。
            如果总数仍对不上，先看「未收入清单」里的原因分布，再用第 1 步的逐行视图核对分隔符与空白行——
            所有判定都能在浏览器里复现，不需要依赖任何后端。文件带 UTF-8 BOM，Excel 直接双击打开中文不乱码。
          </div>
        </div>
      </Card>
    </div>
  );
}

function CsvPreview({ parsed, maxRows }: { parsed: ReturnType<typeof parseCSV>; maxRows: number }) {
  const header = parsed.records[0];
  const rows = parsed.records.slice(1).filter((r) => !r.isBlankLine).slice(0, maxRows);
  if (!header) return <div className="empty-state" style={{ padding: 24 }}>暂无内容</div>;
  return (
    <div className="table-scroll" style={{ maxHeight: 420 }}>
      <table className="data-table">
        <thead>
          <tr>
            {header.fields.map((h, i) => (
              <th key={i} style={{ whiteSpace: 'nowrap' }}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.index}>
              {header.fields.map((_, j) => {
                const v = r.fields[j] ?? '';
                return (
                  <td key={j} style={{ maxWidth: 260 }}>
                    {v.includes('\n') ? <span className="cell-multiline">{v}</span> : <span className="mono" style={{ fontSize: 12 }}>{v || <span className="cell-empty-mark">空</span>}</span>}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
      {parsed.records.length - 1 > maxRows && (
        <div style={{ padding: '8px 18px', fontSize: 12, color: 'var(--ink-3)', borderTop: '1px solid var(--line)' }}>
          仅预览前 {maxRows} 条，下载文件包含全部 {parsed.records.length - 1} 条。
        </div>
      )}
    </div>
  );
}

function IconDownload() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M8 2v8m0 0L4.8 7M8 10l3.2-3" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M2.5 10.5v2A1.5 1.5 0 004 14h8a1.5 1.5 0 001.5-1.5v-2" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  );
}

function IconList() {
  return (
    <svg width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden>
      <path d="M5 4h8M5 8h8M5 12h8" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="2.6" cy="4" r="1" fill="currentColor" />
      <circle cx="2.6" cy="8" r="1" fill="currentColor" />
      <circle cx="2.6" cy="12" r="1" fill="currentColor" />
    </svg>
  );
}
