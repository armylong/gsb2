import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useWorkspace } from '../workspace';
import { cx } from './ui';
import type { SourceId } from '../lib/model';

/** 把一行物理文本切成 token，给分隔符与引号上色；可选把空格/制表符显形。 */
function renderLineTokens(line: string, delimiter: string, showSymbols: boolean): ReactNode[] {
  const nodes: ReactNode[] = [];
  let key = 0;
  let buf = '';
  const flushText = () => {
    if (!buf) return;
    if (showSymbols) {
      const parts = buf.split(/([ \t])/);
      for (const part of parts) {
        if (part === ' ') nodes.push(<span key={key++} className="tok-space">·</span>);
        else if (part === '\t') nodes.push(<span key={key++} className="tok-space">⇥</span>);
        else if (part) nodes.push(<span key={key++}>{part}</span>);
      }
    } else {
      nodes.push(<span key={key++}>{buf}</span>);
    }
    buf = '';
  };

  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]!;
    if (line.startsWith(delimiter, i)) {
      flushText();
      const shown = delimiter === '\t' ? '⇥' : delimiter === ' ' ? '␣' : delimiter;
      nodes.push(
        <mark key={key++} className="tok-delim" title={delimiter === '\t' ? '制表符分隔' : `分隔符：${delimiter}`}>
          {shown}
        </mark>,
      );
      i += delimiter.length - 1;
      continue;
    }
    if (ch === '"') {
      flushText();
      nodes.push(
        <mark key={key++} className="tok-quote" title="引号（引号内的分隔符与换行不会拆记录）">
          "
        </mark>,
      );
      continue;
    }
    buf += ch;
  }
  flushText();
  return nodes;
}

export function RawInspect({ sourceId }: { sourceId: SourceId }) {
  const { parsed, locateReq } = useWorkspace();
  const [view, setView] = useState<'lines' | 'records'>('lines');
  const [showSymbols, setShowSymbols] = useState(false);
  const [hitRange, setHitRange] = useState<{ start: number; end: number; recordIndex: number; nonce: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const result = parsed[sourceId];

  const multiStartLines = useMemo(() => {
    const set = new Set<number>();
    result?.records.forEach((r) => {
      if (r.spansMultipleLines) set.add(r.startLine);
    });
    return set;
  }, [result]);

  // 接收「定位原行」请求：切到原文视图并滚动 / 闪烁对应物理行范围
  useEffect(() => {
    if (!locateReq || locateReq.sourceId !== sourceId || !result) return;
    const rec = result.records.find((r) => r.index === locateReq.recordIndex);
    if (!rec) return;
    setView('lines');
    setHitRange({ start: rec.startLine, end: rec.endLine, recordIndex: rec.index, nonce: locateReq.nonce });
    const timer = window.setTimeout(() => {
      const container = scrollRef.current;
      const el = container?.querySelector<HTMLElement>(`[data-line="${rec.startLine}"]`);
      el?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 60);
    return () => window.clearTimeout(timer);
  }, [locateReq, sourceId, result]);

  if (!result) {
    return (
      <div className="raw-inspect">
        <div className="raw-empty">还没有原稿。点「载入内置样稿」、选择 CSV 文件，或粘贴内容后，这里会逐行展示分隔符、引号换行和空白行。</div>
      </div>
    );
  }

  const header = result.records.find((r) => !r.isBlankLine) ?? result.records[0];
  const headerNames = header?.fields ?? [];
  const colCount = Math.max(1, ...result.records.map((r) => r.fields.length));
  const blankCount = result.blankLineNumbers.length;
  const multiCount = result.multilineRecordIndexes.length;

  return (
    <div className="raw-inspect">
      <div className="raw-toolbar">
        <div className="view-toggle" role="tablist" aria-label="原文视图切换">
          <button type="button" className={view === 'lines' ? 'active' : ''} onClick={() => setView('lines')}>
            原文逐行
          </button>
          <button type="button" className={view === 'records' ? 'active' : ''} onClick={() => setView('records')}>
            解析记录（{result.records.length}）
          </button>
        </div>
        <ButtonLikeToggle active={showSymbols} onClick={() => setShowSymbols((v) => !v)}>
          {showSymbols ? '✓ 空白符号显形' : '显示空格/制表符'}
        </ButtonLikeToggle>
        <div className="raw-legend">
          <span className="legend-item"><span className="legend-swatch" style={{ background: '#fde68a', border: '1px solid #f59e0b' }} />分隔符</span>
          <span className="legend-item"><span className="legend-swatch" style={{ background: '#f1ebfe', border: '1px solid #cdb8f5' }} />引号 / 引号内换行</span>
          <span className="legend-item"><span className="legend-swatch" style={{ background: '#fdf2df', border: '1px solid #f0d29a' }} />空白行</span>
        </div>
      </div>

      {view === 'lines' ? (
        <div className="raw-scroll" ref={scrollRef}>
          <div className="raw-view" role="grid" aria-label="原稿物理行">
            {result.physicalLines.map((ln) => {
              const inHit = hitRange !== null && ln.lineNo >= hitRange.start && ln.lineNo <= hitRange.end;
              const classes = cx(
                'raw-line',
                ln.isBlank && 'is-blank-line',
                ln.insideQuotedRecord && 'is-quote-continuation',
                inHit && 'locate-hit',
              );
              return (
                <div key={ln.lineNo} className={classes} data-line={ln.lineNo} data-record={ln.recordIndex ?? ''}>
                  <span className="ln-no">{ln.lineNo}</span>
                  <span className="ln-text">{renderLineTokens(ln.text, result.delimiter, showSymbols)}</span>
                  <span className="ln-tags">
                    {ln.isBlank && ln.insideQuotedRecord && <span className="line-tag tag-quote-line">引号内空行</span>}
                    {ln.isBlank && !ln.insideQuotedRecord && <span className="line-tag tag-blank">空白行</span>}
                    {!ln.isBlank && ln.insideQuotedRecord && <span className="line-tag tag-quote-line">引号续行 ↵</span>}
                    {multiStartLines.has(ln.lineNo) && <span className="line-tag tag-quote">多行引号开始</span>}
                    {!ln.isBlank && !ln.insideQuotedRecord && !multiStartLines.has(ln.lineNo) && ln.text.includes('"') && (
                      <span className="line-tag tag-quote">含引号</span>
                    )}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      ) : (
        <div className="table-scroll" ref={scrollRef}>
          <table className="data-table">
            <thead>
              <tr>
                <th className="mono">#</th>
                <th>原始行</th>
                {Array.from({ length: colCount }, (_, j) => {
                  const name = headerNames[j];
                  const dupCount = headerNames.filter((h) => h === name && name !== '').length;
                  return (
                    <th key={j}>
                      <div>第 {j + 1} 列</div>
                      <div style={{ fontWeight: 500, color: 'var(--ink-3)', fontFamily: 'var(--mono)', fontSize: 11.5 }}>
                        {name === undefined || name === '' ? '（空列名）' : `「${name}」`}
                        {dupCount > 1 && <span className="badge badge-purple" style={{ marginLeft: 6 }}>重名</span>}
                      </div>
                    </th>
                  );
                })}
              </tr>
            </thead>
            <tbody>
              {result.records.map((r) => {
                const isHeader = header && r.index === header.index;
                const inHit = hitRange?.recordIndex === r.index;
                return (
                  <tr
                    key={r.index}
                    id={`raw-rec-${sourceId}-${r.index}`}
                    className={cx(r.isBlankLine && 'row-blank', inHit && 'row-locate-hit')}
                  >
                    <td className="mono">{r.index + 1}{isHeader && <span className="badge badge-blue" style={{ marginLeft: 6 }}>表头</span>}</td>
                    <td className="mono" style={{ whiteSpace: 'nowrap' }}>
                      L{r.startLine}{r.endLine !== r.startLine ? `–${r.endLine}` : ''}
                      {r.isBlankLine && <div><span className="line-tag tag-blank">空白行</span></div>}
                      {r.spansMultipleLines && <div><span className="line-tag tag-quote-line">跨 {r.endLine - r.startLine + 1} 行</span></div>}
                    </td>
                    {Array.from({ length: colCount }, (_, j) => {
                      const v = r.fields[j] ?? '';
                      return (
                        <td key={j}>
                          {v === '' ? (
                            <span className="cell-empty-mark">空</span>
                          ) : v.includes('\n') ? (
                            <span className="cell-multiline">{v}</span>
                          ) : (
                            <span className="value-raw">{v}</span>
                          )}
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}

      <div className="raw-legend" style={{ padding: '8px 18px', borderTop: '1px solid var(--line)', margin: 0, justifyContent: 'flex-start' }}>
        <span>物理行 {result.physicalLines.length} 行</span>
        <span>逻辑记录 {result.records.length} 条（含 {blankCount} 条空白行）</span>
        <span>多行引号记录 {multiCount} 条</span>
        <span>当前分隔符：{result.delimiter === '\t' ? 'Tab' : `「${result.delimiter}」`}</span>
        {result.hadBom && <span>已去除 UTF-8 BOM</span>}
      </div>
    </div>
  );
}

function ButtonLikeToggle({ active, onClick, children }: { active: boolean; onClick: () => void; children: ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={cx('btn btn-sm', active ? 'btn-primary' : 'btn-secondary')}
      aria-pressed={active}
    >
      {children}
    </button>
  );
}
