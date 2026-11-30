import { memo } from 'react';
import {
  Instrument,
  Spelling,
  accidentalMarks,
  isOutOfRange,
  spell,
  spellingName,
} from '../music';
import { FlatMeasure } from '../pieces';

const LINE_GAP = 10;
const BOTTOM_LINE_Y = 100; // E4(第 30 步)所在线
const TOP_LINE_Y = BOTTOM_LINE_Y - 4 * LINE_GAP;
const SLOT = 46; // 每个音的横向槽宽
const LEFT_PAD = 8;
const RIGHT_PAD = 10;
const CLEF_W = 34;
const KEY_ACC_W = 12;
const SVG_H = 168;

/** 音步:八度*7 + 字母索引,E4 = 30(高音谱表下一线) */
function stepOf(s: Spelling): number {
  return s.octave * 7 + s.letter;
}
function yOfStep(step: number): number {
  return BOTTOM_LINE_Y - (step - 30) * (LINE_GAP / 2);
}

// 调号升降记号在五线谱上的位置(高音谱表,音步)
const SHARP_STEPS = [38, 35, 39, 36, 33, 30, 34]; // F5 C5 G5 D5 A4 E4 B4
const FLAT_STEPS = [34, 37, 33, 36, 32, 35, 31]; // B4 E5 A4 D5 G4 C5 F5

export type NoteMark = 'selected' | 'chain' | 'outOfRange' | null;

export interface MeasureProps {
  fm: FlatMeasure;
  fifths: number; // 本面(原谱或分谱)实际使用的调号
  transpose: number; // 半音移调(原谱为 0)
  showClefAndKey: boolean;
  showNames: boolean;
  inst: Instrument | null; // 非 null 时做音域检查(分谱侧)
  tieInFirst: boolean; // 首音有从前一小节来的连音
  markOf: (noteId: string) => NoteMark;
  onSelectNote: (measureIndex: number, noteIndex: number) => void;
  onMeasureClick: (measureIndex: number, shiftKey: boolean) => void;
  inSelection: boolean;
  registerRef: (noteId: string, el: SVGGElement | null) => void;
}

export const Measure = memo(function Measure(p: MeasureProps) {
  const { fm, fifths, transpose } = p;
  const spellings = fm.measure.notes.map((nt) => spell(nt.midi + transpose, fifths));
  const marks = accidentalMarks(spellings, fifths);

  const keyAccCount = Math.abs(fifths);
  const headW =
    LEFT_PAD +
    (p.showClefAndKey ? CLEF_W + keyAccCount * KEY_ACC_W + 4 : 0);
  const width = headW + fm.measure.notes.length * SLOT + RIGHT_PAD;

  const keySteps = fifths >= 0 ? SHARP_STEPS : FLAT_STEPS;
  const keySymbol = fifths >= 0 ? '♯' : '♭';

  const noteX = (i: number) => headW + i * SLOT + SLOT / 2;

  const ledgerLines = (cx: number, step: number) => {
    const ys: number[] = [];
    for (let s = 28; s >= step; s -= 2) ys.push(yOfStep(s));
    for (let s = 40; s <= step; s += 2) ys.push(yOfStep(s));
    return ys.map((y, k) => (
      <line key={k} x1={cx - 9} x2={cx + 9} y1={y} y2={y} stroke="#444" strokeWidth={1} />
    ));
  };

  const tiePath = (x1: number, y1: number, x2: number, y2: number, below: boolean, key: string) => {
    const my = below ? Math.max(y1, y2) + 14 : Math.min(y1, y2) - 14;
    return (
      <path
        key={key}
        d={`M ${x1} ${y1} Q ${(x1 + x2) / 2} ${my} ${x2} ${y2}`}
        stroke="#333"
        strokeWidth={1.4}
        fill="none"
      />
    );
  };

  const ties: JSX.Element[] = [];
  fm.measure.notes.forEach((nt, i) => {
    const s = spellings[i];
    const below = stepOf(s) < 34;
    const y = yOfStep(stepOf(s)) + (below ? 8 : -8);
    const isLast = i === fm.measure.notes.length - 1;
    if (nt.tieToNext) {
      if (isLast) {
        ties.push(tiePath(noteX(i) + 7, y, width - 1, y, below, 't' + i));
      } else {
        const s2 = spellings[i + 1];
        const below2 = stepOf(s2) < 34;
        const y2 = yOfStep(stepOf(s2)) + (below2 ? 8 : -8);
        ties.push(tiePath(noteX(i) + 7, y, noteX(i + 1) - 7, y2, below, 't' + i));
      }
    }
    if (i === 0 && p.tieInFirst) {
      ties.push(tiePath(1, y, noteX(0) - 7, y, below, 'tin'));
    }
  });

  return (
    <svg
      width={width}
      height={SVG_H}
      viewBox={`0 0 ${width} ${SVG_H}`}
      style={{ display: 'block', flex: '0 0 auto' }}
    >
      {p.inSelection && (
        <rect x={0} y={18} width={width} height={SVG_H - 36} fill="#dbeafe" opacity={0.55} />
      )}
      {/* 小节号(点击选择,Shift 扩展选区) */}
      <text
        x={LEFT_PAD}
        y={14}
        fontSize={11}
        fill={p.inSelection ? '#1d4ed8' : '#666'}
        fontWeight={p.inSelection ? 700 : 400}
        style={{ cursor: 'pointer', userSelect: 'none' }}
        onClick={(e) => p.onMeasureClick(fm.globalIndex, e.shiftKey)}
      >
        {fm.globalIndex + 1}
      </text>
      {/* 五线 */}
      {[0, 1, 2, 3, 4].map((i) => (
        <line
          key={i}
          x1={0}
          x2={width}
          y1={TOP_LINE_Y + i * LINE_GAP}
          y2={TOP_LINE_Y + i * LINE_GAP}
          stroke="#444"
          strokeWidth={1}
        />
      ))}
      {/* 谱号与调号(段首) */}
      {p.showClefAndKey && (
        <text x={LEFT_PAD} y={BOTTOM_LINE_Y - 2} fontSize={46} fill="#222" fontFamily="serif">
          𝄞
        </text>
      )}
      {p.showClefAndKey &&
        Array.from({ length: keyAccCount }, (_, i) => (
          <text
            key={i}
            x={LEFT_PAD + CLEF_W + i * KEY_ACC_W}
            y={yOfStep(keySteps[i]) + 5}
            fontSize={17}
            fill="#222"
          >
            {keySymbol}
          </text>
        ))}
      {/* 换段提示竖线 */}
      {p.showClefAndKey && fm.globalIndex > 0 && (
        <line x1={1} x2={1} y1={TOP_LINE_Y} y2={BOTTOM_LINE_Y} stroke="#888" strokeWidth={2} />
      )}
      {/* 音符 */}
      {fm.measure.notes.map((nt, i) => {
        const s = spellings[i];
        const step = stepOf(s);
        const y = yOfStep(step);
        const cx = noteX(i);
        const stemUp = step < 34;
        const mark = p.markOf(nt.id);
        const oor = p.inst ? isOutOfRange(nt.midi + transpose, p.inst) : false;
        const fill =
          mark === 'selected' ? '#2563eb' : mark === 'chain' ? '#f59e0b' : oor ? '#dc2626' : '#222';
        return (
          <g
            key={nt.id}
            ref={(el) => p.registerRef(nt.id, el)}
            onClick={() => p.onSelectNote(fm.globalIndex, i)}
            style={{ cursor: 'pointer' }}
          >
            <rect x={cx - SLOT / 2} y={0} width={SLOT} height={SVG_H} fill="transparent" />
            {ledgerLines(cx, step)}
            {marks[i] && (
              <text x={cx - 17} y={y + 5} fontSize={16} fill={fill}>
                {marks[i]}
              </text>
            )}
            <ellipse cx={cx} cy={y} rx={5.6} ry={4.2} fill={fill} />
            {stemUp ? (
              <line x1={cx + 5.2} x2={cx + 5.2} y1={y - 2} y2={y - 34} stroke={fill} strokeWidth={1.4} />
            ) : (
              <line x1={cx - 5.2} x2={cx - 5.2} y1={y + 2} y2={y + 34} stroke={fill} strokeWidth={1.4} />
            )}
            {oor && (
              <text x={cx + 8} y={y - 8} fontSize={12} fill="#dc2626">
                ⚠
              </text>
            )}
            {p.showNames && (
              <text x={cx} y={156} fontSize={9.5} textAnchor="middle" fill={oor ? '#dc2626' : '#555'}>
                {spellingName(s)}
              </text>
            )}
          </g>
        );
      })}
      {ties}
      {/* 小节线 */}
      <line x1={width - 1} x2={width - 1} y1={TOP_LINE_Y} y2={BOTTOM_LINE_Y} stroke="#444" strokeWidth={1} />
    </svg>
  );
});
