import { describe, it, expect } from 'vitest';
import {
  analyze,
  checkWord,
  encode,
  extractData,
  flipWord,
  orderedBits,
  syndromePosition,
  type Bit,
} from './hamming';

const ALL_DATA: Bit[][] = Array.from({ length: 16 }, (_, i) =>
  [3, 2, 1, 0].map((k) => ((i >> k) & 1) as Bit),
);

describe('encode：偶校验码字', () => {
  it('每个分组在编码后异或都为 0', () => {
    for (const data of ALL_DATA) {
      const w7 = encode('hamming74', data);
      for (const group of Object.values([
        [1, 3, 5, 7],
        [2, 3, 6, 7],
        [4, 5, 6, 7],
      ])) {
        expect(group.reduce((a, p) => a ^ w7[p], 0)).toBe(0);
      }
      const w8 = encode('secded84', data);
      // 总校验：全部 8 位异或为 0
      expect([1, 2, 3, 4, 5, 6, 7, 8].reduce((a, p) => a ^ w8[p], 0)).toBe(0);
      // SECDED 的前 7 位与 (7,4) 完全相同
      expect(orderedBits(w8, 'hamming74')).toEqual(orderedBits(w7, 'hamming74'));
    }
  });

  it('教材示例 1011 → 码字 P1P2D1P4D2D3D4 = 0110011', () => {
    const w = encode('hamming74', [1, 0, 1, 1]);
    expect(orderedBits(w, 'hamming74')).toEqual([0, 1, 1, 0, 0, 1, 1]);
  });
});

describe('一位错：两套方案都能定位并修正', () => {
  for (const scheme of ['hamming74', 'secded84'] as const) {
    const len = scheme === 'secded84' ? 8 : 7;
    it(`${scheme}：任意数据、任意单翻都能还原`, () => {
      for (const data of ALL_DATA) {
        for (let pos = 1; pos <= len; pos++) {
          const r = analyze(scheme, data, [pos]);
          expect(r.kind).toBe('correctable');
          expect(r.correctAt).toBe(pos);
          expect(r.readData).toEqual(data);
          expect(r.corrected).toEqual(encode(scheme, data));
        }
      }
    });
  }

  it('总校验位 P0 自身翻转也算一位错：分组症候为 0，结合总校验定位到位置 8', () => {
    const r = analyze('secded84', [1, 0, 1, 1], [8]);
    expect(r.kind).toBe('correctable');
    expect(r.syndromePos).toBe(0);
    expect(r.correctAt).toBe(8);
    expect(r.overallPass).toBe(false);
    expect(r.readData).toEqual([1, 0, 1, 1]);
  });
});

describe('两位错', () => {
  it('SECDED：任意两位翻转都判为 detectable，且不产出修正结果', () => {
    const data: Bit[] = [1, 0, 1, 1];
    for (let a = 1; a <= 8; a++) {
      for (let b = a + 1; b <= 8; b++) {
        const r = analyze('secded84', data, [a, b]);
        expect(r.kind).toBe('detectable');
        expect(r.correctAt).toBeNull();
        expect(r.readData).toBeNull();
        expect(r.overallPass).toBe(true); // 两位错总校验必过
      }
    }
  });

  it('(7,4)：两位错误指向第三个位置，且“修正”后数据是错的', () => {
    const data: Bit[] = [1, 0, 1, 1];
    const r = analyze('hamming74', data, [3, 5]);
    expect(r.kind).toBe('beyond');
    expect(r.syndromePos).toBe(6); // 3 XOR 5 = 6
    expect(r.flipped).toEqual([3, 5]);
    expect(r.readData).not.toEqual(data);
  });

  it('(7,4)：翻两个数据位，按症候修正后得到的码字其实有三个错', () => {
    const data: Bit[] = [0, 1, 1, 0];
    const encoded = encode('hamming74', data);
    const received = flipWord(encoded, [5, 7]);
    const checks = checkWord(received, 'hamming74');
    const s = syndromePosition(checks);
    expect(s).toBe(2); // 5 XOR 7 = 2
    const corrected = flipWord(received, [s]);
    expect(extractData(corrected)).not.toEqual(data);
  });

  it('(7,4) 翻两位也可能让分组检查看似全过吗？不会——7 位内两位置异或必非 0', () => {
    const data: Bit[] = [1, 1, 0, 0];
    const r = analyze('hamming74', data, [1, 2]);
    expect(r.syndromePos).toBe(3);
    expect(r.kind).toBe('beyond');
  });
});

describe('无错', () => {
  it('两套方案零翻转均为 clean', () => {
    for (const scheme of ['hamming74', 'secded84'] as const) {
      const r = analyze(scheme, [1, 0, 0, 1], []);
      expect(r.kind).toBe('clean');
      expect(r.readData).toEqual([1, 0, 0, 1]);
    }
  });
});
