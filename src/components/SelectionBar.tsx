import type { PlacedCell } from '../braille/types';
import { visualizeSpaces } from '../braille/diff';

interface SelectionBarProps {
  selStart: number;
  selEnd: number;
  sourceLength: number;
  snippet: string;
  matches: PlacedCell[];
  matchCursor: number;
  onPrev: () => void;
  onNext: () => void;
  onClear: () => void;
}

/** 原文选区 -> 右侧点格的联动状态条 + 跨页/跨行匹配导航 */
export function SelectionBar({
  selStart,
  selEnd,
  sourceLength,
  snippet,
  matches,
  matchCursor,
  onPrev,
  onNext,
  onClear,
}: SelectionBarProps) {
  const collapsed = selStart === selEnd;
  return (
    <div className="selection-bar" role="status">
      <div className="selection-info">
        {collapsed ? (
          <span>
            光标位于第 <b>{Math.min(selStart + 1, Math.max(sourceLength, 1))}</b> 个字符附近
            {selStart >= sourceLength && sourceLength > 0 ? '（文末）' : ''}
            {sourceLength === 0 && '（原文为空）'}
          </span>
        ) : (
          <span className="selection-range">
            已选 <b>{selEnd - selStart}</b> 个字符：
            <code className="selection-snippet" title={snippet}>
              {visualizeSpaces(snippet).slice(0, 40)}
              {snippet.length > 40 ? '…' : ''}
            </code>
          </span>
        )}
        {matches.length > 0 && (
          <span className="selection-matches">
            → 对应 <b>{matches.length}</b> 个点格
            {(() => {
              const pages = new Set(matches.map((m) => m.pageIndex));
              const lines = new Set(matches.map((m) => m.lineIndex));
              return `，分布在 ${pages.size} 页 / ${lines.size} 行`;
            })()}
          </span>
        )}
      </div>
      {matches.length > 1 && (
        <div className="match-nav">
          <button type="button" className="nav-btn" onClick={onPrev} aria-label="上一个对应点格">
            ‹ 上一处
          </button>
          <span className="match-count">
            {matchCursor + 1} / {matches.length}
          </span>
          <button type="button" className="nav-btn" onClick={onNext} aria-label="下一个对应点格">
            下一处 ›
          </button>
        </div>
      )}
      {!collapsed && (
        <button type="button" className="ghost-btn tiny" onClick={onClear}>
          清除选择
        </button>
      )}
    </div>
  );
}
