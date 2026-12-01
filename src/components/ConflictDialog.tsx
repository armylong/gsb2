import type { RangeConflict } from '../model/rangeMove';
import type { Project } from '../model/types';

interface ConflictDialogProps {
  project: Project;
  conflicts: RangeConflict[];
  onCancel: () => void;
  onOverwrite: () => void;
}

/** 双轨移动目标位置被占时的冲突确认：取消 或 明确用新段覆盖 */
export function ConflictDialog({ project, conflicts, onCancel, onOverwrite }: ConflictDialogProps) {
  const frames = Array.from(new Set(conflicts.map((c) => c.frame))).sort((a, b) => a - b);
  return (
    <div className="modal-backdrop" onClick={onCancel}>
      <div className="modal" onClick={(e) => e.stopPropagation()}>
        <h3>目标位置已被占用</h3>
        <p className="hint">
          移动后会在 {frames.length} 个帧位置与现有内容冲突。可以取消，也可以用新段覆盖掉旧内容。
        </p>
        <div className="conflict-table-wrap">
          <table className="conflict-table">
            <thead>
              <tr>
                <th>帧</th>
                <th>轨</th>
                <th>将被覆盖的内容</th>
              </tr>
            </thead>
            <tbody>
              {conflicts.slice(0, 30).map((c, i) => (
                <tr key={`${c.trackId}-${c.frame}-${i}`}>
                  <td>第 {c.frame + 1} 帧</td>
                  <td>{project.tracks.find((t) => t.id === c.trackId)?.name ?? c.trackId}</td>
                  <td>{c.drawingName}</td>
                </tr>
              ))}
            </tbody>
          </table>
          {conflicts.length > 30 && <p className="hint">…另有 {conflicts.length - 30} 处冲突</p>}
        </div>
        <div className="modal-actions">
          <button className="btn" onClick={onCancel}>取消移动</button>
          <button className="btn btn-danger" onClick={onOverwrite}>
            用新段覆盖（{conflicts.length} 处）
          </button>
        </div>
      </div>
    </div>
  );
}
