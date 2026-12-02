import { memo } from 'react';
import type { PlacedCell } from '../braille/types';
import { DotGrid } from './DotGrid';

export interface BrailleCellState {
  matched: boolean;
  inspected: boolean;
  moved: boolean;
  flash: boolean;
}

interface BrailleCellProps {
  placed: PlacedCell;
  state: BrailleCellState;
  onClick: (placed: PlacedCell) => void;
}

function BrailleCellInner({ placed, state, onClick }: BrailleCellProps) {
  const { cell } = placed;
  const tone = cell.kind === 'indicator' ? 'amber' : cell.kind === 'unsupported' ? 'muted' : 'ink';
  const classes = [
    'bcell',
    `bcell--${cell.kind}`,
    state.matched ? 'is-match' : '',
    state.inspected ? 'is-inspect' : '',
    state.moved ? 'is-moved' : '',
    state.flash ? 'is-flash' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <button
      type="button"
      className={classes}
      data-cell-id={cell.id}
      data-kind={cell.kind}
      aria-label={`${cell.label}；第 ${placed.pageIndex + 1} 页第 ${placed.lineInPage + 1} 行第 ${placed.col + 1} 格`}
      title={`${cell.label}\n坐标：第 ${placed.pageIndex + 1} 页 · 页内第 ${placed.lineInPage + 1} 行 · 第 ${placed.col + 1} 格`}
      onClick={() => onClick(placed)}
    >
      <DotGrid dots={cell.dots} tone={tone} />
      {cell.kind === 'unsupported' && <span className="bcell-bad" aria-hidden="true">!</span>}
      {cell.added && <span className="bcell-added-tag" aria-hidden="true">提</span>}
    </button>
  );
}

export const BrailleCell = memo(BrailleCellInner);
