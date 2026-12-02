import type { DiffResult, EdgeHit, MoveSegment } from '../braille/types';
import { describePos, visualizeSpaces } from '../braille/diff';
import type { SpecKey } from './SpecControls';

interface DiffPanelProps {
  diff: DiffResult;
  activeKey: SpecKey;
  edgeHits: EdgeHit[];
  showMoveMarks: boolean;
  onToggleMoveMarks: (v: boolean) => void;
  onSegmentSelect: (seg: MoveSegment) => void;
  onLocateIn: (seg: MoveSegment, key: SpecKey) => void;
  onEdgeSelect: (hit: EdgeHit) => void;
}

export function DiffPanel({
  diff,
  activeKey,
  edgeHits,
  showMoveMarks,
  onToggleMoveMarks,
  onSegmentSelect,
  onLocateIn,
  onEdgeSelect,
}: DiffPanelProps) {
  return (
    <section className="diff-panel" aria-label="宽窄版本对比">
      <header className="diff-head">
        <h2>宽窄对比 · 换行了哪些字符</h2>
        <label className="mark-toggle">
          <input type="checkbox" checked={showMoveMarks} onChange={(e) => onToggleMoveMarks(e.target.checked)} />
          在点格上标注变化
        </label>
      </header>

      <div className="diff-summary">
        <span className="diff-stat">
          <b>{diff.changedCharCount}</b> 个字符换行
        </span>
        <span className="diff-stat">
          <b>{diff.pageChangeCount}</b> 个字符换页
        </span>
        <span className="diff-stat">
          <b>{diff.segments.length}</b> 个移动片段
        </span>
        <span className="diff-hint">点击片段在原文中选中并定位点格；用「宽 / 窄」按钮跳到对应版本</span>
      </div>

      {edgeHits.length > 0 && (
        <div className="edge-banner">
          {edgeHits.map((h) => (
            <button
              type="button"
              key={`${h.runStart}-${h.lineIndex}`}
              className="edge-hit-btn"
              onClick={() => onEdgeSelect(h)}
              title="点击选中这串数字并定位"
            >
              🎯 连续数字「<code>{h.digits}</code>」末位正好顶到第 {h.pageIndex + 1} 页第 {h.lineInPage + 1} 行的行尾（第 {h.col + 1} 格）
            </button>
          ))}
        </div>
      )}

      {diff.segments.length === 0 ? (
        <p className="diff-empty">两种规格下这段文字的断行/分页完全一致，没有字符移动。</p>
      ) : (
        <ol className="diff-list">
          {diff.segments.map((seg) => {
            const pageChanged = seg.wide.page !== seg.narrow.page;
            return (
              <li className="diff-item" key={seg.id}>
                <button type="button" className="diff-main" onClick={() => onSegmentSelect(seg)} title="在原文中选中这段并定位当前版本点格">
                  <code className="diff-text">{visualizeSpaces(seg.text)}</code>
                  <span className="diff-transition">
                    <span className="diff-pos diff-pos--wide">
                      宽 {describePos(seg.wide)}
                    </span>
                    <span className="diff-arrow">→</span>
                    <span className="diff-pos diff-pos--narrow">窄 {describePos(seg.narrow)}</span>
                  </span>
                  <span className="diff-tags">
                    <span className="tag tag-line">换行</span>
                    {pageChanged && <span className="tag tag-page">换页</span>}
                    {seg.count > 1 && <span className="tag tag-count">{seg.count} 字符</span>}
                  </span>
                </button>
                <div className="diff-locate">
                  <button
                    type="button"
                    className={`locate-btn${activeKey === 'wide' ? ' is-current' : ''}`}
                    onClick={() => onLocateIn(seg, 'wide')}
                  >
                    宽版定位
                  </button>
                  <button
                    type="button"
                    className={`locate-btn${activeKey === 'narrow' ? ' is-current' : ''}`}
                    onClick={() => onLocateIn(seg, 'narrow')}
                  >
                    窄版定位
                  </button>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
