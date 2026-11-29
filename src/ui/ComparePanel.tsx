import { cardInclusion } from '../core/selection';
import type { CompareRow } from '../core/selection';
import { sourcePath, reasonLabel } from '../core/format';
import type { CardSourceView } from '../core/types';
import { Badge, CardTile, EmptyState } from './components';
import { CompareIcon, LinkIcon, XIcon } from './icons';

interface ComparePanelProps {
  rows: CompareRow[];
  aName: string;
  bName: string;
  aCount: number;
  bCount: number;
  onOpenCard: (row: CompareRow) => void;
  onClose: () => void;
}

function sourcesText(sources: CardSourceView[]): string {
  if (sources.length === 0) return '无';
  return sources.map((s) => `${s.occurrence.courseShort} ${s.occurrence.sectionTitle}`).join('、');
}

export function ComparePanel({ rows, aName, bName, aCount, bCount, onOpenCard, onClose }: ComparePanelProps) {
  const differing = rows.filter((row) => row.onlyIn || row.sourceChanged);
  return (
    <div className="drawer-layer" role="dialog" aria-modal="true" aria-label="对比两份草稿">
      <button type="button" className="drawer-scrim" aria-label="关闭" onClick={onClose} />
      <aside className="drawer drawer-wide">
        <header className="drawer-head">
          <span className="compare-mark">
            <CompareIcon />
          </span>
          <div className="drawer-title">
            <h3>按实际会发的图对比</h3>
            <p>
              差异 {differing.length} 条 · A 发 {aCount} 张 / B 发 {bCount} 张
            </p>
          </div>
          <button type="button" className="drawer-close" aria-label="关闭" onClick={onClose}>
            <XIcon />
          </button>
        </header>

        <div className="compare-legend">
          <span>
            <Badge tone="info">A</Badge> {aName}
          </span>
          <span>
            <Badge tone="accent">B</Badge> {bName}
          </span>
          <small>同一张图来源变了也能展开查看；点整行看两边的每一处引用。</small>
        </div>

        {rows.length === 0 ? (
          <EmptyState title="两份草稿都还没有选中的图" hint="先在 A / B 里各勾一些章节再回来对比" />
        ) : (
          <ul className="compare-list">
            {rows.map((row) => {
              const inclusion = cardInclusion(row);
              return (
                <li key={row.card.id} className={`compare-row compare-${inclusion}`}>
                  <button type="button" className="compare-main" onClick={() => onOpenCard(row)}>
                    <CardTile card={row.card} size={38} muted={!row.inA && !row.inB} />
                    <span className="compare-body">
                      <span className="compare-title-line">
                        <span className="compare-title">{row.card.title}</span>
                        {row.sourceChanged && row.inA && row.inB && <Badge tone="warn">来源变了</Badge>}
                        {inclusion === 'only-a' && <Badge tone="info">只在 A 发</Badge>}
                        {inclusion === 'only-b' && <Badge tone="accent">只在 B 发</Badge>}
                        {(row.card.fromVersion ?? 1) > 1 && <Badge tone="good">新版新增</Badge>}
                      </span>
                      <span className="compare-sources">
                        <span className={`compare-side ${row.inA ? 'on' : 'off'}`}>
                          <b>A</b>
                          {row.inA ? sourcesText(row.sourcesA) : '不发'}
                        </span>
                        <span className={`compare-side ${row.inB ? 'on' : 'off'}`}>
                          <b>B</b>
                          {row.inB ? sourcesText(row.sourcesB) : '不发'}
                        </span>
                      </span>
                      {row.inA && row.inB && row.sourceChanged && (
                        <span className="compare-note">两边都发，但采用的位置不同，点开可看每条来源的取舍理由</span>
                      )}
                      {row.inA && row.inB && !row.sourceChanged && (
                        <span className="compare-note same">
                          完全一致：{sourcePath(row.sourcesA[0].occurrence)} 等 {row.sourcesA.length || 0} 处
                        </span>
                      )}
                    </span>
                    <span className="compare-open">
                      <LinkIcon />
                      查看来源
                    </span>
                  </button>
                  {row.onlyIn && (
                    <div className="compare-reason">
                      只在草稿 {row.onlyIn === 'A' ? 'A' : 'B'} 的清单里出现：同一条引用位置在另一份草稿里
                      {row.onlyIn === 'A'
                        ? row.sourcesA.length > 0
                          ? `被 ${reasonLabel(row.sourcesA[0].reason)}`
                          : '未被选中'
                        : row.sourcesB.length > 0
                          ? `被 ${reasonLabel(row.sourcesB[0].reason)}`
                          : '未被选中'}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
      </aside>
    </div>
  );
}
