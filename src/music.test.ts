import { describe, expect, it } from 'vitest';
import {
  INSTRUMENTS,
  accidentalMarks,
  enharmonicKey,
  isOutOfRange,
  keyAccForLetter,
  spell,
  spellingName,
  spellingToMidi,
  writtenFifths,
} from './music';

const bb = INSTRUMENTS.find((i) => i.id === 'bb-clarinet')!;
const eb = INSTRUMENTS.find((i) => i.id === 'eb-sax')!;

describe('拼写:任意调号下往返一致', () => {
  it('spell → spellingToMidi 往返等于原 MIDI', () => {
    for (let fifths = -7; fifths <= 7; fifths++) {
      for (let midi = 36; midi <= 96; midi++) {
        expect(spellingToMidi(spell(midi, fifths))).toBe(midi);
      }
    }
  });
});

describe('拼写:调内音与变化音', () => {
  it('C 大调', () => {
    expect(spellingName(spell(60, 0))).toBe('C4');
    expect(spellingName(spell(61, 0))).toBe('C♯4'); // 同音异名取升号
    expect(spellingName(spell(59, 0))).toBe('B3'); // 跨八度边界
  });
  it('D 大调:C# 是调内音,C 自然音需还原记号', () => {
    const cSharp = spell(61, 2);
    expect(cSharp.letter).toBe(0);
    expect(cSharp.acc).toBe(1);
    expect(keyAccForLetter(2, 0)).toBe(1); // 调号已含 C#
    const cNat = spell(60, 2);
    expect(cNat.letter).toBe(0);
    expect(cNat.acc).toBe(0);
    // 在 D 大调小节里,C 自然音应显示还原记号
    expect(accidentalMarks([cNat], 2)).toEqual(['♮']);
  });
  it('F 大调:Bb 是调内音', () => {
    expect(spellingName(spell(70, -1))).toBe('B♭4');
  });
  it('C# 大调:B# / E# 拼写正确', () => {
    expect(spellingName(spell(60, 7))).toBe('B♯3'); // 实际音高 C4
    expect(spellingName(spell(65, 7))).toBe('E♯4'); // 实际音高 F4
  });
  it('Gb 大调:Cb 拼写正确', () => {
    expect(spellingName(spell(59, -6))).toBe('C♭4'); // 实际音高 B3
  });
});

describe('临时记号:小节内有效,跨小节重置', () => {
  it('同小节后续同音不再标记,还原要标记', () => {
    const notes = [spell(61, 0), spell(61, 0), spell(60, 0)]; // C# C# C
    expect(accidentalMarks(notes, 0)).toEqual(['♯', null, '♮']);
  });
  it('下一小节重新按调号计算', () => {
    const next = [spell(61, 0)];
    expect(accidentalMarks(next, 0)).toEqual(['♯']);
  });
  it('不同八度互不影响', () => {
    const notes = [spell(61, 0), spell(73, 0)]; // C#4 C#5
    expect(accidentalMarks(notes, 0)).toEqual(['♯', '♯']);
  });
  it('调号覆盖的音不标记', () => {
    const notes = [spell(61, 2)]; // D 大调的 C#
    expect(accidentalMarks(notes, 2)).toEqual([null]);
  });
});

describe('移调', () => {
  it('降B单簧管:记谱比实际高大二度,调号 +2', () => {
    expect(bb.transpose).toBe(2);
    expect(writtenFifths(0, bb)).toBe(2); // C → D
    expect(spellingName(spell(60 + bb.transpose, 2))).toBe('D4');
  });
  it('降E萨克斯:记谱比实际高大六度,调号 +3', () => {
    expect(eb.transpose).toBe(9);
    expect(writtenFifths(0, eb)).toBe(3); // C → A
    expect(spellingName(spell(60 + eb.transpose, 3))).toBe('A4');
  });
});

describe('同音异名调号:两种写法实际音高相同', () => {
  it('E 大调在降B单簧管上为 F#(6)↔ Gb(-6)', () => {
    const base = writtenFifths(4, bb);
    expect(base).toBe(6);
    expect(enharmonicKey(base)).toBe(-6);
  });
  it('F# 与 Gb 两种拼写对应同一实际音高', () => {
    for (let midi = 50; midi <= 90; midi++) {
      const a = spell(midi, 6);
      const b = spell(midi, -6);
      expect(spellingToMidi(a)).toBe(spellingToMidi(b));
    }
  });
});

describe('音域检查', () => {
  it('降E萨克斯:实际 A5 记谱 F#6 越界,A4 不越界', () => {
    expect(isOutOfRange(81 + eb.transpose, eb)).toBe(true); // F#6 > F6
    expect(isOutOfRange(69 + eb.transpose, eb)).toBe(false);
  });
  it('改回范围内即不越界', () => {
    expect(isOutOfRange(76 + eb.transpose, eb)).toBe(false); // E5 → C#6
  });
});
