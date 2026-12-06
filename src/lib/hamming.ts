// 汉明码核心逻辑（纯函数，无 React 依赖，方便测试与打印页共用）
//
// 位置约定（从 1 开始编号，这是汉明码的关键：校验位坐在 2 的幂次位置上）
//   位置:  1   2   3   4   5   6   7   [8]
//   角色: P1  P2  D1  P4  D2  D3  D4   P0(总校验, 仅 SECDED)
//
// 两套固定方案:
//   hamming74 —— 汉明 (7,4)，偶校验，三个校验位 P1/P2/P4，保证纠正一位错
//   secded84 —— 汉明 (8,4)，在 (7,4) 之外再加一个覆盖全部 7 位的总校验位 P0，
//               实现 SECDED：纠正一位错 (Single Error Correction)、
//               发现两位错 (Double Error Detection)

export type Bit = 0 | 1;
export type SchemeId = 'hamming74' | 'secded84';
export type Role = 'data' | 'parity' | 'overall';
export type VerdictKind = 'clean' | 'correctable' | 'detectable' | 'beyond';

export interface PosInfo {
  /** 位置编号，从 1 开始；总校验位固定为 8 */
  pos: number;
  role: Role;
  /** 数据位标签 D1..D4 / 校验位标签 P1/P2/P4/P0 */
  label: string;
  /** 数据位对应的输入下标（0..3），校验位为 null */
  dataIndex: number | null;
}

/** 当前方案实际使用的位置（按位置升序） */
export function layout(scheme: SchemeId): PosInfo[] {
  const base: PosInfo[] = [
    { pos: 1, role: 'parity', label: 'P1', dataIndex: null },
    { pos: 2, role: 'parity', label: 'P2', dataIndex: null },
    { pos: 3, role: 'data', label: 'D1', dataIndex: 0 },
    { pos: 4, role: 'parity', label: 'P4', dataIndex: null },
    { pos: 5, role: 'data', label: 'D2', dataIndex: 1 },
    { pos: 6, role: 'data', label: 'D3', dataIndex: 2 },
    { pos: 7, role: 'data', label: 'D4', dataIndex: 3 },
  ];
  if (scheme === 'secded84') {
    return [...base, { pos: 8, role: 'overall', label: 'P0', dataIndex: null }];
  }
  return base;
}

export function schemeLength(scheme: SchemeId): number {
  return scheme === 'secded84' ? 8 : 7;
}

export function schemeName(scheme: SchemeId): string {
  return scheme === 'secded84' ? '汉明 (8,4)：三位分组校验 + 一位总校验（SECDED）' : '汉明 (7,4)：三位分组偶校验';
}

/** 每个分组校验位覆盖的位置（含自身）。P_k 覆盖编号二进制中第 k 位为 1 的所有位置 */
export const PARITY_GROUPS: Record<number, number[]> = {
  1: [1, 3, 5, 7],
  2: [2, 3, 6, 7],
  4: [4, 5, 6, 7],
};

function xor(bits: Bit[]): Bit {
  return bits.reduce<Bit>((acc, b) => (acc ^ b) as Bit, 0);
}

/** 把 4 位输入数据排成带校验位的完整码字；未使用的 0 号位填 0 占位 */
export function encode(scheme: SchemeId, data: Bit[]): Bit[] {
  const word: Bit[] = new Array(9).fill(0);
  for (const info of layout('hamming74')) {
    if (info.dataIndex !== null) word[info.pos] = data[info.dataIndex];
  }
  for (const [parityPos, group] of Object.entries(PARITY_GROUPS)) {
    const p = Number(parityPos);
    // 偶校验：组内（不含自身，自身此时为 0）异或为 0，故校验位 = 其余位的异或
    word[p] = xor(group.filter((q) => q !== p).map((q) => word[q] as Bit));
  }
  if (scheme === 'secded84') {
    // 总校验位覆盖位置 1..7 的全部位
    word[8] = xor([1, 2, 3, 4, 5, 6, 7].map((q) => word[q] as Bit));
  }
  return word;
}

/** 按方案实际长度取出码字（去掉 0 号占位） */
export function orderedBits(word: Bit[], scheme: SchemeId): Bit[] {
  return layout(scheme).map((p) => word[p.pos] as Bit);
}

/** 在指定位置翻转若干位 */
export function flipWord(word: Bit[], positions: number[]): Bit[] {
  const out = word.slice();
  for (const p of positions) out[p] = ((out[p] ^ 1) as Bit);
  return out;
}

export interface CheckResult {
  /** 校验位所在位置（1/2/4，SECDED 还包含 8） */
  parityPos: number;
  label: string;
  isOverall: boolean;
  /** 这一步参与计算的所有位置（含校验位自身） */
  covered: number[];
  /** 组内异或结果：0 = 偶校验通过，1 = 没过 */
  syndrome: Bit;
  pass: boolean;
}

/** 对收到的码字逐项重算奇偶校验 */
export function checkWord(received: Bit[], scheme: SchemeId): CheckResult[] {
  const results: CheckResult[] = Object.entries(PARITY_GROUPS).map(([parityPos, group]) => {
    const p = Number(parityPos);
    const syndrome = xor(group.map((q) => received[q] as Bit));
    return {
      parityPos: p,
      label: `P${p}`,
      isOverall: false,
      covered: group,
      syndrome,
      pass: syndrome === 0,
    };
  });
  if (scheme === 'secded84') {
    const covered = [1, 2, 3, 4, 5, 6, 7, 8];
    const syndrome = xor(covered.map((q) => received[q] as Bit));
    results.push({
      parityPos: 8,
      label: 'P0',
      isOverall: true,
      covered,
      syndrome,
      pass: syndrome === 0,
    });
  }
  return results;
}

/** 三个分组校验组成的症候，二进制拼成出错位置编号（P4 P2 P1） */
export function syndromePosition(checks: CheckResult[]): number {
  let s = 0;
  for (const c of checks) {
    if (!c.isOverall && c.syndrome === 1) s += c.parityPos;
  }
  return s;
}

export interface Analysis {
  kind: VerdictKind;
  /** 翻转的位置（按升序） */
  flipped: number[];
  checks: CheckResult[];
  /** 分组症候指向的位置（0 表示全部通过） */
  syndromePos: number;
  /** 总校验（P0）是否通过；hamming74 为 null */
  overallPass: boolean | null;
  /** 可以确信并执行修正时，给出要翻转的位置；否则为 null */
  correctAt: number | null;
  /** 修正后的完整码字；无法修正时为 null */
  corrected: Bit[] | null;
  /** 最终读出的 4 位数据；无法读出时为 null */
  readData: Bit[] | null;
  /** 一句话结论，供界面直接展示 */
  verdict: string;
  /** 结论背后的推导要点，供逐步讲解 */
  reasoning: string[];
}

export function analyze(scheme: SchemeId, data: Bit[], flippedPositions: number[]): Analysis {
  const flipped = [...new Set(flippedPositions)].sort((a, b) => a - b);
  const encoded = encode(scheme, data);
  const received = flipWord(encoded, flipped);
  const checks = checkWord(received, scheme);
  const syndromePos = syndromePosition(checks);
  const overall = checks.find((c) => c.isOverall) ?? null;
  const overallPass = overall ? overall.pass : null;

  const reasoning: string[] = [];
  let kind: VerdictKind;
  let correctAt: number | null = null;
  let corrected: Bit[] | null = null;
  let readData: Bit[] | null = null;
  let verdict: string;

  const failed = checks.filter((c) => !c.pass).map((c) => c.label);
  const groupFailText = failed.length
    ? `没通过的检查：${failed.join('、')}`
    : '三个分组检查全部通过';

  if (flipped.length === 0) {
    kind = 'clean';
    verdict = '没有出错：全部检查通过，直接读出 4 位数据。';
    reasoning.push(groupFailText + '，症候 = 0。');
    corrected = received.slice();
    readData = data.slice();
  } else if (flipped.length === 1) {
    kind = 'correctable';
    // SECDED 特判：分组症候为 0 但总校验失败，说明错的是总校验位 P0 自己（位置 8）
    if (scheme === 'secded84' && syndromePos === 0 && overallPass === false) {
      correctAt = 8;
    } else {
      correctAt = syndromePos;
    }
    corrected = flipWord(received, [correctAt]);
    readData = extractData(corrected);
    verdict = `一位错，可确认修正：没过的检查共同指向位置 ${correctAt}，把它翻回去即可。`;
    reasoning.push(groupFailText + '。');
    if (correctAt === 8) {
      reasoning.push('三个分组检查全部通过（症候 = 0），只有总校验 P0 没过：出错的正是 P0 自己，位置 8。');
    } else {
      reasoning.push(
        `把没过的检查编号相加：${checks
          .filter((c) => !c.isOverall && !c.pass)
          .map((c) => c.parityPos)
          .join(' + ') || '0'} = ${syndromePos}，这正是出错位置。`
      );
    }
    if (scheme === 'secded84') {
      reasoning.push(`总校验 P0 ${overallPass ? '通过' : '没过'}：一位错会让整组奇偶改变，所以 P0 也没过，与“一位错”的判断一致。`);
    }
    reasoning.push(`翻转位置 ${correctAt} 后重新检查，全部恢复偶校验，读出的数据与原始输入一致。`);
  } else {
    // 两位错
    if (scheme === 'secded84') {
      kind = 'detectable';
      verdict = '两位错：能发现有错，但无法定位，不能自动修正。';
      reasoning.push(groupFailText + `，分组症候指向位置 ${syndromePos || '0（分组检查看似全过）'}。`);
      reasoning.push(`总校验 P0 ${overallPass ? '通过' : '没过'}：翻转两位后整组奇偶不变，所以 P0 仍然通过。`);
      reasoning.push('“分组检查报警、总校验却通过”正是两位错的签名；若按症候去翻位置 ' + (syndromePos || '—') + '，只会把第三位也改错，因此这一档只报告“有错”，不做修正。');
    } else {
      kind = 'beyond';
      corrected = flipWord(received, [syndromePos]);
      readData = extractData(corrected);
      verdict = `两位错超出 (7,4) 的保证：检查会共同指向位置 ${syndromePos}，但那是一个无辜的位置，照它修正只会错上加错。`;
      reasoning.push(groupFailText + `，症候指向位置 ${syndromePos}。`);
      reasoning.push(`实际翻转的是位置 ${flipped.join(' 和 ')}，两位错的症候恰好等于两个位置编号的异或（${flipped[0]} XOR ${flipped[1]} = ${syndromePos}），指向了第三个位置。`);
      reasoning.push('没有总校验位帮忙，(7,4) 无法区分“一位错”和这种情况——这正是加一档总校验位的理由。');
    }
  }

  return {
    kind,
    flipped,
    checks,
    syndromePos,
    overallPass,
    correctAt,
    corrected,
    readData,
    verdict,
    reasoning,
  };
}

/** 从任意（已修正的）码字中取出 4 位数据 */
export function extractData(word: Bit[]): Bit[] {
  return layout('hamming74')
    .filter((p) => p.dataIndex !== null)
    .map((p) => word[p.pos] as Bit);
}

export const VERDICT_META: Record<VerdictKind, { title: string; tone: 'green' | 'blue' | 'amber' | 'red' }> = {
  clean: { title: '无错，直接读取', tone: 'blue' },
  correctable: { title: '一位错：可确认修正', tone: 'green' },
  detectable: { title: '两位错：能发现，无法定位', tone: 'amber' },
  beyond: { title: '超出本方案保证', tone: 'red' },
};
