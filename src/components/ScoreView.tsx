import { Instrument } from '../music';
import { FlatMeasure, flatNotes, PieceData } from '../pieces';
import { Measure, NoteMark } from './Measure';

export interface ScoreViewProps {
  title: string;
  piece: PieceData;
  flat: FlatMeasure[];
  fifthsOf: (fm: FlatMeasure) => number; // 每个小节实际显示的调号
  transpose: number;
  inst: Instrument | null;
  showNames: boolean;
  selectedId: string | null;
  chainIds: Set<string>;
  selection: { start: number; end: number } | null;
  onSelectNote: (measureIndex: number, noteIndex: number) => void;
  onMeasureClick: (measureIndex: number, shiftKey: boolean) => void;
  registerRef: (noteId: string, el: SVGGElement | null) => void;
}

export function ScoreView(p: ScoreViewProps) {
  // 首音是否带前一小节来的连音
  const tieIn = new Set<string>();
  const notes = flatNotes(p.piece);
  for (let i = 1; i < notes.length; i++) {
    if (notes[i - 1].note.tieToNext) tieIn.add(notes[i].note.id);
  }

  const markOf = (noteId: string): NoteMark => {
    if (noteId === p.selectedId) return 'selected';
    if (p.chainIds.has(noteId)) return 'chain';
    return null;
  };

  return (
    <div className="score-view">
      <div className="score-title">{p.title}</div>
      <div className="score-measures">
        {p.flat.map((fm) => (
          <Measure
            key={fm.measure.id}
            fm={fm}
            fifths={p.fifthsOf(fm)}
            transpose={p.transpose}
            showClefAndKey={fm.isSectionStart}
            showNames={p.showNames}
            inst={p.inst}
            tieInFirst={tieIn.has(fm.measure.notes[0]?.id)}
            markOf={markOf}
            onSelectNote={p.onSelectNote}
            onMeasureClick={p.onMeasureClick}
            inSelection={
              p.selection != null &&
              fm.globalIndex >= p.selection.start &&
              fm.globalIndex <= p.selection.end
            }
            registerRef={p.registerRef}
          />
        ))}
      </div>
    </div>
  );
}
