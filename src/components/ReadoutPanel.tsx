import type { DiagramPath } from './MatrixDiagram.tsx';
import type { KeyView } from '../state/state.ts';

interface Props {
  selectedKey: string | null;
  selectedView: KeyView | undefined;
  path: DiagramPath | null;
  activeRow: number | null;
  activeCol: number | null;
  summary: { normal: string[]; ghost: string[]; missed: string[] };
  scanSeq: number;
}

/** 读数面板：当前扫描行/列、选中键的定性与 ghost 连通路径追踪 */
export function ReadoutPanel({ selectedKey, selectedView, path, activeRow, activeCol, summary, scanSeq }: Props) {
  return (
    <div className="panel">
      <div className="panel-title">
        扫描读数
        <span className="hint">第 {scanSeq + 1} 遍扫描{activeRow !== null ? `｜驱动 R${activeRow}` : '｜汇总视图'}{activeCol !== null ? `｜读 C${activeCol}` : ''}</span>
      </div>

      <div className="verdict-cards">
        <div className="vcard vcard-normal"><b>{summary.normal.length}</b>正常</div>
        <div className={`vcard vcard-ghost ${summary.ghost.length ? 'vcard-hot' : ''}`}><b>{summary.ghost.length}</b>多读</div>
        <div className={`vcard vcard-missed ${summary.missed.length ? 'vcard-hot' : ''}`}><b>{summary.missed.length}</b>漏读</div>
      </div>

      {selectedView && (
        <div className={`trace-box trace-${selectedView.verdict}`}>
          <div className="trace-head">
            选中 {selectedKey}（{selectedView.label}）
            <span className={`tag tag-${selectedView.verdict}`}>
              {selectedView.verdict === 'normal' && '按了，也读到了'}
              {selectedView.verdict === 'ghost' && '没按，却读到了 → ghost'}
              {selectedView.verdict === 'missed' && '按了，却读不到 → 漏读'}
              {selectedView.verdict === 'idle' && '没按也没读到'}
            </span>
          </div>

          {selectedView.verdict === 'ghost' && path?.nodes && (
            <div className="trace-path">
              <p>它被读出来的连通路径（电流从被驱动行反向绕回该列）：</p>
              <code>
                {path.nodes.join(' → ')}
              </code>
              <p className="hint">
                跨过的键：{path.crossedKeys.join('、')}（都处于按下闭合状态）。
                图中蓝色箭头与高亮走线即该路径；给这些键装上方向正确的二极管即可切断。
              </p>
            </div>
          )}
          {selectedView.verdict === 'ghost' && !path?.nodes && (
            <p className="hint">当前配置下不存在连通路径（可能被二极管切断）。</p>
          )}
          {selectedView.verdict === 'missed' && (
            <p className="hint">
              该键的元件方向与扫描方向相反：驱动 R{selectedView.r} 时电流无法经它流向 C{selectedView.c}，
              把二极管翻成 行→列 即可恢复。
            </p>
          )}
        </div>
      )}
    </div>
  );
}
