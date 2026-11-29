import type { DiffOp } from '../lib/diff';

export function DiffView({ ops }: { ops: DiffOp[] }) {
  if (ops.length === 0) {
    return <p className="diff-empty">（空文本）</p>;
  }
  return (
    <p className="diff">
      {ops.map((op, i) => {
        if (op.type === 'same') {
          return <span key={i}>{op.value}</span>;
        }
        if (op.type === 'add') {
          return (
            <ins key={i} className="diff-add">
              {op.value}
            </ins>
          );
        }
        return (
          <del key={i} className="diff-del">
            {op.value}
          </del>
        );
      })}
    </p>
  );
}
