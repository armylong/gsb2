// 千分尺模型：所有长度用 0.01mm 的整数（记作 H）表示，避免浮点误差。
// 固定尺：整毫米刻线 + 半毫米刻线（每 50H 一条）。
// 转筒：一圈 divisions 格，一整圈行程 pitchH（H），分度值 = pitchH / divisions。

export interface MicSpec {
  id: string;
  name: string;
  pitchH: number;    // 转一整圈的行程（0.01mm）
  divisions: number; // 转筒一圈的格数
}

// 两把虚构尺：行程都是 0.5mm，格数不同 → 分度值不同
export const MICS: MicSpec[] = [
  { id: 'A', name: '甲尺', pitchH: 50, divisions: 50 }, // 分度值 0.01mm
  { id: 'B', name: '乙尺', pitchH: 50, divisions: 25 }, // 分度值 0.02mm
];

export const micById = (id: string): MicSpec => MICS.find((m) => m.id === id) ?? MICS[0];

export const HALF_H = 50;   // 半毫米 = 50H
export const MAXH = 1000;   // 量程 10mm

export const divH = (m: MicSpec) => m.pitchH / m.divisions;
export const mod = (n: number, m: number) => ((n % m) + m) % m;
export const fmtH = (h: number) => (h / 100).toFixed(2);
export const fmtSignedH = (h: number) => (h >= 0 ? '+' : '−') + fmtH(Math.abs(h));

/** 样品真实尺寸 → 主轴实际停的位置（按该尺分度值四舍五入到最近一格） */
export const quantize = (m: MicSpec, trueH: number) => Math.round(trueH / divH(m)) * divH(m);

/** 固定尺读数：转筒边缘之前最后露出的一条刻线（精确到半毫米） */
export const sleeveOf = (posH: number) => Math.floor(posH / HALF_H + 1e-9) * HALF_H;

/** 与读数基线对齐的转筒刻线格数。zr 为合拢时的零点读数（格） */
export const alignedDiv = (m: MicSpec, posH: number, zr: number) =>
  mod(Math.round(posH / divH(m)) + zr, m.divisions);

/** 零点读数（格）→ 带符号零偏（格）：正偏 = 零线过基线，负偏 = 零线未到基线 */
export const signedZeroDiv = (m: MicSpec, zr: number) =>
  zr <= m.divisions / 2 ? zr : zr - m.divisions;

/** 零偏（H）：原始读数 = 真实 + 零偏 */
export const zeroErrorH = (m: MicSpec, zr: number) => signedZeroDiv(m, zr) * divH(m);

/** 原始读数（H）= 固定尺 + 转筒对齐格 × 分度值 */
export const rawOf = (m: MicSpec, posH: number, zr: number) =>
  sleeveOf(posH) + alignedDiv(m, posH, zr) * divH(m);

/** 修正后读数（H）= 原始读数 − 零偏 */
export const finalOf = (m: MicSpec, posH: number, zr: number) =>
  rawOf(m, posH, zr) - zeroErrorH(m, zr);

export const specLine = (m: MicSpec) =>
  `${m.name}：转筒一圈 ${m.divisions} 格，一整圈行程 ${fmtH(m.pitchH)} mm，分度值 ${fmtH(divH(m))} mm`;

/** 一次校零记录。重新校零会产生新记录，历史测量仍引用旧记录 */
export interface ZeroSession {
  id: string;
  micId: string;
  zr: number; // 合拢时与基线对齐的转筒刻线（格，0..N-1）
  ts: number;
  source: string;
}

export interface Question {
  id: string;
  label: string;
  trueH: number; // 样品真实尺寸（H）
  micId: string;
  zr: number;    // 该题设定的零点读数（格）
  tag: string;
}

export const QUESTIONS: Question[] = [
  { id: 'q1', label: '刚好半格（甲尺）', trueH: 750, micId: 'A', zr: 0, tag: '刚好半格' },
  { id: 'q2', label: '转过零·半格未露（甲尺）', trueH: 748, micId: 'A', zr: 0, tag: '转过零' },
  { id: 'q3', label: '转过零·半格已露（甲尺）', trueH: 752, micId: 'A', zr: 0, tag: '转过零' },
  { id: 'q4', label: '合拢后负偏（甲尺）', trueH: 632, micId: 'A', zr: 48, tag: '负偏' },
  { id: 'q5', label: '正偏+接近整圈（甲尺）', trueH: 845, micId: 'A', zr: 3, tag: '正偏' },
  { id: 'q6', label: '乙尺细分取舍', trueH: 731, micId: 'B', zr: 0, tag: '细分' },
  { id: 'q7', label: '乙尺负偏', trueH: 860, micId: 'B', zr: 23, tag: '负偏' },
];

/** 一次已提交的测量记录：当时的尺、零点、学生答案、正确值都快照保存 */
export interface Attempt {
  id: string;
  ts: number;
  micId: string;
  zeroSessionId: string;
  zr: number;
  sampleLabel: string;
  trueH: number;
  posH: number;
  sSleeveH: number;
  sThimble: number;
  sFinalH: number;
  cSleeveH: number;
  cThimble: number;
  cFinalH: number;
  included: boolean; // 是否收入练习小结
}

export const uid = () => Math.random().toString(36).slice(2, 9);

/** 随机一题：保证零偏不会把读数推过半毫米界线（否则按图读数与修正公式不一致） */
export function randomQuestion(): { trueH: number; micId: string; zr: number } {
  for (;;) {
    const mic = MICS[Math.floor(Math.random() * MICS.length)];
    const trueH = 300 + Math.floor(Math.random() * 651); // 3.00 ~ 9.50 mm
    const posH = quantize(mic, trueH);
    const ez = [0, 0, 1, -1, 2, -2, 3, -3, 4, -4][Math.floor(Math.random() * 10)];
    const zr = mod(ez, mic.divisions);
    const shifted = posH + zeroErrorH(mic, zr);
    if (shifted >= 0 && Math.floor(shifted / HALF_H) === Math.floor(posH / HALF_H)) {
      return { trueH, micId: mic.id, zr };
    }
  }
}

export const randomZeroDiv = (m: MicSpec) =>
  mod([0, 0, 1, -1, 2, -2, 3, -3, 4, -4][Math.floor(Math.random() * 10)], m.divisions);
