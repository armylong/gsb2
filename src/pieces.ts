/**
 * 谱面数据模型与内置样例。
 * 所有 midi 均为实际听到的音高(concert pitch);分谱由乐器移调推导,不另存。
 */

export interface NoteData {
  id: string;
  midi: number;
  /** 与下一音相连(跨小节时即下一小节首音) */
  tieToNext?: boolean;
}

export interface MeasureData {
  id: string;
  notes: NoteData[];
}

export interface SectionData {
  /** 本段调号(五度数,原谱/实际音高的调) */
  keyFifths: number;
  measures: MeasureData[];
}

export interface PieceData {
  id: string;
  title: string;
  description: string;
  sections: SectionData[];
}

/** 展开后的小节,带全局序号与所属段信息 */
export interface FlatMeasure {
  measure: MeasureData;
  globalIndex: number; // 0 起
  keyFifths: number;
  sectionIndex: number;
  isSectionStart: boolean;
}

export function flatten(piece: PieceData): FlatMeasure[] {
  const out: FlatMeasure[] = [];
  piece.sections.forEach((sec, si) => {
    sec.measures.forEach((m, mi) => {
      out.push({
        measure: m,
        globalIndex: out.length,
        keyFifths: sec.keyFifths,
        sectionIndex: si,
        isSectionStart: mi === 0,
      });
    });
  });
  return out;
}

/** 全局音序(跨小节),用于连音链 */
export interface FlatNote {
  note: NoteData;
  measureIndex: number;
  noteIndex: number;
}

export function flatNotes(piece: PieceData): FlatNote[] {
  const out: FlatNote[] = [];
  let mi = 0;
  for (const sec of piece.sections) {
    for (const m of sec.measures) {
      m.notes.forEach((n, ni) => out.push({ note: n, measureIndex: mi, noteIndex: ni }));
      mi++;
    }
  }
  return out;
}

/**
 * 连音链:把 tieToNext 串起来的连续音分为一组。
 * 返回 noteId -> 同链所有 noteId(含自身,仅当链长 > 1)。
 */
export function tieChains(piece: PieceData): Map<string, string[]> {
  const notes = flatNotes(piece);
  const chains = new Map<string, string[]>();
  let current: string[] = [];
  for (const fn of notes) {
    current.push(fn.note.id);
    if (!fn.note.tieToNext) {
      if (current.length > 1) for (const id of current) chains.set(id, current);
      current = [];
    }
  }
  return chains;
}

let seq = 0;
function n(midi: number, tieToNext = false): NoteData {
  return { id: 'n' + seq++, midi, tieToNext: tieToNext || undefined };
}
function m(...notes: NoteData[]): MeasureData {
  return { id: 'm' + seq++, notes };
}

function buildPieces(): PieceData[] {
  seq = 0;
  return [
    {
      id: 'quick-check',
      title: '快速检查(换乐器 / 换调 / 越界)',
      description:
        'C 大调 4 小节后转 E 大调。第 2→3、6→7 小节有跨小节连音;' +
        '第 4 小节含变化音与跨八度;末小节高音 A5 对降E萨克斯越界(记谱 F#6)。' +
        'E 大调段在降B单簧管上为 F# 大调,可切换同音异名的 Gb 大调。',
      sections: [
        {
          keyFifths: 0, // C 大调
          measures: [
            m(n(60), n(62), n(64), n(65)), // C4 D4 E4 F4
            m(n(67), n(69), n(71), n(72, true)), // G4 A4 B4 C5~
            m(n(72), n(71), n(69), n(67)), // ~C5 B4 A4 G4
            m(n(59), n(61), n(66), n(72)), // B3 C#4 F#4 C5(变化音+跨八度)
          ],
        },
        {
          keyFifths: 4, // E 大调
          measures: [
            m(n(64), n(66), n(68), n(69)), // E4 F#4 G#4 A4
            m(n(71), n(73), n(74), n(76, true)), // B4 C#5 D5 E5~
            m(n(76), n(74), n(73), n(71)), // ~E5 D5 C#5 B4
            m(n(69), n(72), n(76), n(81)), // A4 C5 E5 A5(末音对降E萨克斯越界)
          ],
        },
      ],
    },
    {
      id: 'etude',
      title: '练习曲(G 大调 → F 大调)',
      description:
        'G 大调 4 小节后转 F 大调,含小节内连音与降号调临时记号,' +
        '适合核对降号调下分谱的拼写(降B单簧管在 F 大调段记谱为 G 大调)。',
      sections: [
        {
          keyFifths: 1, // G 大调
          measures: [
            m(n(67), n(69), n(71), n(74)), // G4 A4 B4 D5
            m(n(74, true), n(74), n(71), n(69)), // 小节内连音 D5~D5
            m(n(67), n(66), n(67), n(69)), // G4 F#4(调内) G4 A4
            m(n(71), n(72), n(74), n(76)), // B4 C5 D5 E5
          ],
        },
        {
          keyFifths: -1, // F 大调
          measures: [
            m(n(65), n(67), n(69), n(70)), // F4 G4 A4 Bb4(调内)
            m(n(72), n(70), n(69), n(67)), // C5 Bb4 A4 G4
            m(n(65, true), n(65), n(67), n(69)), // F5? 否:F4~F4 G4 A4
            m(n(70), n(69), n(67), n(65)), // Bb4 A4 G4 F4
          ],
        },
      ],
    },
  ];
}

export const PIECES: PieceData[] = buildPieces();
