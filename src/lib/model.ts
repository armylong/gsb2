// 领域模型:虚构四弦乐器、音列(按拍)、按法
export interface StringSpec {
  open: number    // 空弦音(MIDI 音高)
  minFret: number // 有效品格下限(通常 0)
  maxFret: number // 有效品格上限
}

export interface Tuning {
  strings: StringSpec[] // 4 根弦, 索引 0 = 1弦(最低)
}

export interface NoteSpec {
  pitch: number    // MIDI 音高
  sustain: boolean // 是否延续到下一拍(该弦下一拍被占用)
}

export interface Beat {
  notes: NoteSpec[] // 一拍内同时响的 1~3 个音
}

export interface Position {
  string: number // 0-based
  fret: number   // 0 = 空弦
}

export interface Assignment extends Position {
  noteIndex: number
  pitch: number
}

export interface Fingering {
  assignments: Assignment[] // 按 noteIndex 顺序
}

export interface SavedPlan {
  name: string
  choices: (Fingering | null)[] // 每拍一个按法
  tuning: Tuning                // 保存时的调弦快照, 供对照
}

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B']

export function pitchName(midi: number): string {
  const n = NOTE_NAMES[((midi % 12) + 12) % 12]
  return `${n}${Math.floor(midi / 12) - 1}`
}

// 虚构四弦乐器默认调弦: 纯五度定弦 G3 D4 A4 E5, 有效品格 0-7
export const defaultTuning: Tuning = {
  strings: [
    { open: 55, minFret: 0, maxFret: 7 },
    { open: 62, minFret: 0, maxFret: 7 },
    { open: 69, minFret: 0, maxFret: 7 },
    { open: 76, minFret: 0, maxFret: 7 },
  ],
}

// 内置示例短音列:
// - 第2拍 F#5 延续到第3拍(延续音跨拍, 第3拍 4弦被占用)
// - A4(69) 可在 2弦7品 与 3弦空弦 两处按出; E5(76) 可在 3弦7品 与 4弦空弦 按出(同音两弦)
export const exampleBeats: Beat[] = [
  { notes: [{ pitch: 69, sustain: false }] }, // A4
  { notes: [{ pitch: 78, sustain: true }, { pitch: 69, sustain: false }] }, // F#5(延) + A4
  { notes: [{ pitch: 71, sustain: false }, { pitch: 67, sustain: false }] }, // B4 + G4 (F#5 仍在响)
  { notes: [{ pitch: 69, sustain: false }, { pitch: 76, sustain: false }] }, // A4 + E5
  {
    notes: [
      { pitch: 67, sustain: false },
      { pitch: 74, sustain: false },
      { pitch: 78, sustain: false },
    ],
  }, // G4 + D5 + F#5 三音同拍
  { notes: [{ pitch: 76, sustain: false }] }, // E5
]
