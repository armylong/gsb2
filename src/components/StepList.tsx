import {
  type EditImpact,
  type Lacing,
  type PendingEdit,
  buildSegments,
  describeAnchor,
  describePass,
  dirText,
  holeKey,
  segmentWarnings,
} from '../model/lacing';
interface Props {
  lacing: Lacing;
  cursor: number;
  selectedStep: number | null;
  pending: PendingEdit | null;
  impact: EditImpact | null;
  onSelect: (index: number) => void;
  onInsertAt: (index: number) => void;
  onRemoveAt: (index: number) => void;
  onFlipAt: (index: number) => void;
}

export function StepList({
  lacing,
  cursor,
  selectedStep,
  pending,
  impact,
  onSelect,
  onInsertAt,
  onRemoveAt,
  onFlipAt,
}: Props) {
  const warnings = segmentWarnings(lacing);
  const segments = buildSegments(lacing);
  const insertedIndex = pending?.kind === 'insert' ? pending.index : -1;
  const editedIndex =
    pending?.kind === 'remove' || pending?.kind === 'flip' ? pending.index : -1;

  return (
    <ol className="step-list">
      <li
        className={`step-row start ${selectedStep === -1 ? 'selected' : ''}`}
        onClick={() => onSelect(-1)}
      >
        <span className="step-no">起点</span>
        <div className="step-body">
          <p className="step-title">{lacing.anchors.map(describeAnchor).join('；')}</p>
          <p className="step-sub">两根线端从同一排开始，{dirText(lacing.anchorDir)}</p>
        </div>
      </li>

      {lacing.passes.map((pass, i) => {
        const seg = segments.find((s) => s.refId === pass.id);
        const ahead = i + 1 > cursor;
        const isInserted = insertedIndex === i;
        const isEdited = editedIndex === i;
        const previewRemoved = pending?.kind === 'remove' && pending.index === i;
        const cls = [
          'step-row',
          selectedStep === i ? 'selected' : '',
          ahead ? 'ahead' : '',
          isInserted ? 'inserted' : '',
          isEdited ? 'edited' : '',
          previewRemoved ? 'removing' : '',
        ]
          .filter(Boolean)
          .join(' ');
        const warn = warnings.get(pass.id);
        return (
          <li key={pass.id}>
            {isInserted && (
              <div className="insert-marker">↑ 预览中的新增步骤（从第 {i + 1} 段插入）</div>
            )}
            <div className={cls} onClick={() => onSelect(i)}>
              <span className="step-no">{i + 1}</span>
              <div className="step-body">
                <p className="step-title">
                  <span className={`end-badge end-${pass.endId}`}>{pass.endId} 端</span>
                  {describePass(pass)}
                </p>
                <p className="step-sub">
                  {holeKey(pass.from)} → 第 {pass.to.row + 1} 排 {pass.to.col} 列孔 ·{' '}
                  {seg?.side === 'top' ? '鞋面上方' : '鞋舌下'}
                  {warn && <span className="warn-chip">绕向可疑：{warn}</span>}
                </p>
                <div className="step-actions" onClick={(e) => e.stopPropagation()}>
                  <button onClick={() => onFlipAt(i)} title="把这一孔的进出方向反过来（上穿↔下穿）">
                    翻转上下方向
                  </button>
                  <button onClick={() => onInsertAt(i)} title="在这一步之前插入一处穿孔">
                    在此前插入
                  </button>
                  <button className="danger" onClick={() => onRemoveAt(i)} title="移除这一处穿孔并预览影响">
                    移除
                  </button>
                </div>
              </div>
            </div>
          </li>
        );
      })}

      <li className="step-insert-tail">
        <button onClick={() => onInsertAt(lacing.passes.length)}>
          在末尾追加一处穿孔
        </button>
        {pending && (
          <span className="pending-hint">
            正在预览改动，影响分析见右侧（或下方）面板
          </span>
        )}
        {impact && impact.errors.length > 0 && (
          <span className="error-hint">存在无法执行的问题，提交前需修正</span>
        )}
      </li>
    </ol>
  );
}
