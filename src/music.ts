/**
 * 乐理核心:调号、音名拼写、移调、小节内临时记号、音域。
 * 约定:所有音高用 MIDI 编号(C4 = 60),原谱数据一律是"实际听到的音高"(concert pitch)。
 */

export type Fifths = number; // 调号:-7..7,正为升号调,负为降号调

// 字母索引:C=0 D=1 E=2 F=3 G=4 A=5 B=6
export const LETTER_NAMES = ['C', 'D', 'E', 'F', 'G', 'A', 'B'] as const;
const NATURAL_PC = [0, 2, 4, 5, 7, 9, 11]; // 各字母自然音的 pitch class

// 升号顺序 F C G D A E B(字母索引),降号为其逆序
const SHARP_ORDER = [3, 0, 4, 1, 5, 2, 6];

/** 调号中某个字母的固有升降(-1/0/1) */
export function keyAccForLetter(fifths: Fifths, letter: number): number {
  if (fifths > 0) return SHARP_ORDER.slice(0, fifths).includes(letter) ? 1 : 0;
  if (fifths < 0) return SHARP_ORDER.slice(fifths).includes(letter) ? -1 : 0;
  return 0;
}

const KEY_NAMES_SHARP = ['C', 'G', 'D', 'A', 'E', 'B', 'F#', 'C#'];
const KEY_NAMES_FLAT = ['C', 'F', 'Bb', 'Eb', 'Ab', 'Db', 'Gb', 'Cb'];

export function keyName(fifths: Fifths): string {
  return (fifths >= 0 ? KEY_NAMES_SHARP[fifths] : KEY_NAMES_FLAT[-fifths]) + ' 大调';
}

/** 升降记号符号 */
export function accSymbol(acc: number): string {
  switch (acc) {
    case -2: return '𝄫';
    case -1: return '♭';
    case 0: return '♮';
    case 1: return '♯';
    case 2: return '𝄪';
    default: return '?';
  }
}

export interface Spelling {
  letter: number; // 0..6
  acc: number; // 总升降记号(-2..2),与调号无关的绝对值
  octave: number; // 八度(C4 的 octave 为 4)
}

/**
 * 把 MIDI 音高在给定调号下拼写成音名。
 * 优先落在调内音上;变化音取记号最少的拼法,并列时升号调偏升、降号调偏降。
 */
export function spell(midi: number, fifths: Fifths): Spelling {
  const pc = ((midi % 12) + 12) % 12;
  let best: Spelling | null = null;
  for (let letter = 0; letter < 7; letter++) {
    const nat = NATURAL_PC[letter];
    let acc = pc - nat;
    acc = ((acc % 12) + 12) % 12;
    if (acc > 6) acc -= 12;
    if (acc < -6) acc += 12;
    if (Math.abs(acc) > 2) continue;
    const octave = Math.floor((midi - nat - acc) / 12) - 1;
    const cand: Spelling = { letter, acc, octave };
    if (!best || isBetter(cand, best, fifths)) best = cand;
  }
  return best!;
}

function isBetter(a: Spelling, b: Spelling, fifths: Fifths): boolean {
  // 1. 调内音优先(记号与调号一致,无需临时记号)
  const diaA = a.acc === keyAccForLetter(fifths, a.letter) ? 0 : 1;
  const diaB = b.acc === keyAccForLetter(fifths, b.letter) ? 0 : 1;
  if (diaA !== diaB) return diaA < diaB;
  // 2. 记号绝对值小者优先
  if (Math.abs(a.acc) !== Math.abs(b.acc)) return Math.abs(a.acc) < Math.abs(b.acc);
  // 3. 升号调偏升、降号调偏降
  if (fifths > 0) return a.acc > b.acc;
  if (fifths < 0) return a.acc < b.acc;
  return a.acc >= b.acc;
}

export function spellingName(s: Spelling): string {
  return LETTER_NAMES[s.letter] + (s.acc === 0 ? '' : accSymbol(s.acc)) + s.octave;
}

/** 拼写反解为 MIDI,用于核对"两种写法实际音高相同" */
export function spellingToMidi(s: Spelling): number {
  return (s.octave + 1) * 12 + NATURAL_PC[s.letter] + s.acc;
}

/**
 * 计算一小节内每个音需要显示的临时记号。
 * 规则:小节起始状态为调号;临时记号对同小节内同字母同八度的后续音有效;
 * 下一小节重新按调号计算(调用方逐小节调用即可)。
 * 返回与输入等长的数组,null 表示无需记号。
 */
export function accidentalMarks(spellings: Spelling[], fifths: Fifths): (string | null)[] {
  const state = new Map<string, number>();
  return spellings.map((s) => {
    const key = s.letter + ':' + s.octave;
    const current = state.has(key) ? state.get(key)! : keyAccForLetter(fifths, s.letter);
    if (current === s.acc) return null;
    state.set(key, s.acc);
    return accSymbol(s.acc);
  });
}

/** 同音异名的另一种调号写法(|fifths| >= 6 时存在,如 F#=6 ↔ Gb=-6) */
export function enharmonicKey(fifths: Fifths): Fifths | null {
  if (fifths >= 6) return fifths - 12;
  if (fifths <= -6) return fifths + 12;
  return null;
}

export interface Instrument {
  id: string;
  name: string;
  /** 记谱音高 = 实际音高 + transpose(半音) */
  transpose: number;
  /** 分谱调号 = 原调号 + keyShift(五度数) */
  keyShift: number;
  /** 可用音域(记谱音高,MIDI) */
  rangeLow: number;
  rangeHigh: number;
  rangeLabel: string;
}

export const INSTRUMENTS: Instrument[] = [
  {
    id: 'c',
    name: 'C 调乐器(不移调)',
    transpose: 0,
    keyShift: 0,
    rangeLow: 60, // C4
    rangeHigh: 96, // C7
    rangeLabel: 'C4 – C7',
  },
  {
    id: 'bb-clarinet',
    name: '降B单簧管',
    transpose: 2, // 记谱比实际高大二度
    keyShift: 2,
    rangeLow: 52, // E3(记谱)
    rangeHigh: 91, // G6(记谱)
    rangeLabel: 'E3 – G6(记谱)',
  },
  {
    id: 'eb-sax',
    name: '降E萨克斯',
    transpose: 9, // 记谱比实际高大六度
    keyShift: 3,
    rangeLow: 58, // Bb3(记谱)
    rangeHigh: 89, // F6(记谱)
    rangeLabel: 'Bb3 – F6(记谱)',
  },
];

export function writtenFifths(concertFifths: Fifths, inst: Instrument): Fifths {
  return concertFifths + inst.keyShift;
}

export function isOutOfRange(writtenMidi: number, inst: Instrument): boolean {
  return writtenMidi < inst.rangeLow || writtenMidi > inst.rangeHigh;
}
