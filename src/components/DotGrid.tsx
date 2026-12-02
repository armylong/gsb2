import type { DotNumber } from '../braille/types';

/**
 * 纯展示的 6 点格：2 列 × 3 行，点号布局
 *   1 4
 *   2 5
 *   3 6
 * 未抬起的位置画淡色导点，方便校样时核对点号；尺寸由父级 CSS 变量控制。
 */
export function DotGrid({ dots, tone = 'ink' }: { dots: readonly DotNumber[]; tone?: 'ink' | 'amber' | 'muted' }) {
  const raised = new Set<number>(dots);
  return (
    <span className={`dot-grid dot-grid--${tone}`} aria-hidden="true">
      {([1, 2, 3, 4, 5, 6] as DotNumber[]).map((d) => (
        <span
          key={d}
          className={`dot-pos${raised.has(d) ? ' is-raised' : ''}`}
          style={{ gridColumn: d <= 3 ? 1 : 2, gridRow: ((d - 1) % 3) + 1 }}
        />
      ))}
    </span>
  );
}
