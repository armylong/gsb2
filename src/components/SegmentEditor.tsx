import type { Align, Segment, SegmentKey, Variant } from '../types';
import { SEGMENT_LABEL } from '../types';
import { LAYOUTS, fitSegment, isSegmentEmpty } from '../layout';

interface SegmentEditorProps {
  segmentKey: SegmentKey;
  segment: Segment;
  variant: Variant;
  onChange: (text: string) => void;
  onAlignChange: (align: Align) => void;
}

const ALIGNS: { value: Align; label: string }[] = [
  { value: 'left', label: '左对齐' },
  { value: 'center', label: '居中' },
  { value: 'right', label: '右对齐' },
];

export function SegmentEditor({ segmentKey, segment, variant, onChange, onAlignChange }: SegmentEditorProps) {
  const layout = LAYOUTS[variant].segments[segmentKey];
  const fit = fitSegment(segment.text, segmentKey, variant);
  const label = SEGMENT_LABEL[segmentKey];
  const isRing = segmentKey === 'ring';
  const empty = isSegmentEmpty(segment.text);

  const counterClass = (bad: boolean) => `counter ${bad ? 'counter-bad' : ''}`;

  return (
    <section className={`segment-editor ${fit.fits ? '' : 'segment-bad'}`}>
      <header className="segment-head">
        <h3>{label}</h3>
        <div className="segment-meta">
          <span className={counterClass(fit.charsOverflow)}>
            字数 {fit.charCount}/{layout.maxChars}
          </span>
          <span className={counterClass(fit.linesOverflow)}>
            断行 {fit.lineCount}/{layout.maxLines}
          </span>
          <span className={counterClass(fit.lineWidthOverflow)}>
            单行 ≤{layout.maxLineChars}
          </span>
        </div>
      </header>

      <textarea
        value={segment.text}
        onChange={(e) => onChange(e.target.value)}
        rows={segmentKey === 'ring' ? 2 : 3}
        placeholder={`在此输入${label}文字，回车换行`}
        aria-label={`${label}文字`}
      />

      <div className="segment-foot">
        {!isRing ? (
          <div className="align-group" role="group" aria-label={`${label}对齐方式`}>
            {ALIGNS.map((a) => (
              <button
                key={a.value}
                type="button"
                className={`chip ${segment.align === a.value ? 'chip-on' : ''}`}
                onClick={() => onAlignChange(a.value)}
              >
                {a.label}
              </button>
            ))}
          </div>
        ) : (
          <span className="hint">外圈沿弧居中排布，不支持对齐与换行；换行将视为放不下</span>
        )}

        {empty && <span className="tag tag-missing">该段为空</span>}
        {!fit.fits && (
          <span className="tag tag-overflow">
            {fit.charsOverflow && '超字数 '}
            {fit.linesOverflow && '超断行 '}
            {fit.lineWidthOverflow && '单行过长 '}
            — {LAYOUTS[variant].label}放不下
          </span>
        )}
      </div>

      {/* 超宽行逐行点名 */}
      {fit.overflowLineIndexes.length > 0 && (
        <ul className="overflow-lines">
          {fit.overflowLineIndexes.map((i) => (
            <li key={i}>
              第 {i + 1} 行 {fit.lines[i].length} 字，超过单行 {layout.maxLineChars} 字上限
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
