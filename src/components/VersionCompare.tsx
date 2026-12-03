import type { NamedVersion, ProofData, SegmentKey, Variant } from '../types';
import { SEGMENT_KEYS, SEGMENT_LABEL } from '../types';
import { MedalSvg } from './MedalSvg';
import { diffProofs, type CharDiffPart } from '../diff';
import { isSegmentEmpty } from '../layout';

/** 两处比较共用同一渲染尺寸，保证尺幅一致 */
const COMPARE_SIZE = 300;

const ALIGN_LABEL: Record<string, string> = {
  left: '左对齐',
  center: '居中',
  right: '右对齐',
};

function DiffText({ parts }: { parts: CharDiffPart[] }) {
  return (
    <span className="diff-text">
      {parts.map((p, i) => {
        if (p.text === '\n') {
          return (
            <span key={i} className={`diff-op diff-${p.op}`}>
              ↵
              <br />
            </span>
          );
        }
        return (
          <span key={i} className={`diff-op diff-${p.op}`}>
            {p.text}
          </span>
        );
      })}
    </span>
  );
}

interface VersionCompareProps {
  left: { name: string; proof: ProofData };
  right: { name: string; proof: ProofData };
  variant: Variant;
  /** 点击某段时高亮该段 */
  highlight: SegmentKey | null;
  onHighlight: (key: SegmentKey | null) => void;
}

export function VersionCompare({ left, right, variant, highlight, onHighlight }: VersionCompareProps) {
  const diff = diffProofs(left.proof, right.proof);

  return (
    <div className="compare-wrap">
      <div className="compare-medals">
        <figure className="compare-card">
          <figcaption>{left.name}</figcaption>
          <MedalSvg proof={left.proof} variant={variant} size={COMPARE_SIZE} highlight={highlight} />
        </figure>
        <div className="compare-arrow" aria-hidden>→</div>
        <figure className="compare-card">
          <figcaption>{right.name}</figcaption>
          <MedalSvg proof={right.proof} variant={variant} size={COMPARE_SIZE} highlight={highlight} />
        </figure>
      </div>

      <table className="diff-table">
        <thead>
          <tr>
            <th>位置</th>
            <th>变化明细（左：{left.name} → 右：{right.name}）</th>
            <th>断行</th>
            <th>对齐</th>
          </tr>
        </thead>
        <tbody>
          {SEGMENT_KEYS.map((key) => {
            const d = diff.segments[key];
            const changed = d.textChanged || d.alignChanged;
            return (
              <tr
                key={key}
                className={changed ? 'row-changed' : 'row-same'}
                onMouseEnter={() => onHighlight(key)}
                onMouseLeave={() => onHighlight(null)}
              >
                <td className="cell-seg">
                  {SEGMENT_LABEL[key]}
                  {d.missingInOld && <span className="tag tag-missing">左侧缺此段</span>}
                  {d.emptyInCurrent && !d.missingInOld && <span className="tag tag-missing">右侧缺此段</span>}
                </td>
                <td>
                  {isSegmentEmpty(left.proof[key].text) && isSegmentEmpty(right.proof[key].text) ? (
                    <span className="muted">两侧均为空</span>
                  ) : (
                    <DiffText parts={d.parts} />
                  )}
                </td>
                <td>
                  {d.lineCountChanged ? (
                    <span className="change-badge">
                      {d.oldLineCount} → {d.newLineCount} 行
                    </span>
                  ) : (
                    <span className="muted">{d.newLineCount} 行（未变）</span>
                  )}
                </td>
                <td>
                  {d.alignChanged ? (
                    <span className="change-badge">
                      {ALIGN_LABEL[d.oldAlign]} → {ALIGN_LABEL[d.newAlign]}
                    </span>
                  ) : (
                    <span className="muted">{ALIGN_LABEL[d.newAlign]}（未变）</span>
                  )}
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>

      {!diff.hasChanges && <p className="muted center">两份校样内容完全一致。</p>}
    </div>
  );
}

export function versionDisplayName(v: NamedVersion): string {
  return v.name;
}
