// 内置虚构画框的样例案例。所有坐标单位均为练习单位 u，力为练习力单位 F。
// 样例坐标经过刻意选取，使预期张力 / 支点负担可以手算核对（见 selfcheck.ts）。
import type { CaseState, GhostPose } from './types';

const SQRT2 = Math.SQRT2;

/** 标准虚构画框：80 × 50，几何中心 (80,70)，接线点内缩 10 / 8。 */
function standardFrame(overrides: Partial<CaseState['frame']> = {}): CaseState['frame'] {
  return {
    width: 80,
    height: 50,
    center: { x: 80, y: 70 },
    angleDeg: 0,
    comOffset: { x: 0, y: 0 },
    anchorInsetX: 10,
    anchorInsetTop: 8,
    weight: 10,
    ...overrides,
  };
}

/** 两点模式的标准对称支点：对应 3-4-5 跨距（每段 30u：水平 18、竖直 24）。 */
const DOUBLE_PIVOTS = {
  left: { x: 32, y: 29 }, // 左接线点 (50,53) -> (32,29)：Δ=(-18,-24)，d=30
  right: { x: 128, y: 29 }, // 右接线点 (110,53) -> (128,29)：Δ=(18,-24)，d=30
  single: { x: 80, y: 23 },
};

export interface Preset {
  id: string;
  name: string;
  hint: string;
  build: () => CaseState;
  /** 载入时附带的「调整前」残影（用于演示对照）。 */
  ghost?: GhostPose | null;
}

function clone(c: CaseState): CaseState {
  return JSON.parse(JSON.stringify(c)) as CaseState;
}

/** 样例 1：单点挂法 · 左右对称（V 形线，45°，T=5√2，支点总竖向负担 W=10）。 */
export const presetSingleSym: Preset = {
  id: 'single-sym',
  name: '单点 · 左右对称',
  hint: '一根线两端系在 A/B，中段挂在 P=(80,23)。两段跨距都是 30√2，预期 T_L=T_R=5√2≈7.07。',
  build: () => ({
    format: 'hangframe-case',
    version: 1,
    mode: 'single',
    frame: standardFrame(),
    supports: { ...DOUBLE_PIVOTS, single: { x: 80, y: 23 } },
    // 每段恰好 30√2：总长 60√2，左头 30√2
    wire: { total: 60 * SQRT2, leftLen: 30 * SQRT2 },
  }),
  ghost: null,
};

/** 样例 2：两点挂法 · 左右对称（3-4-5 方向，T=6.25，P₁/P₂ 竖向各担 5）。
 *  每段跨距 d=30；线长设为 32（各留 2u 余量，不影响直线受力解），
 *  这样拖动重心后小角度找平仍有段保持绷上。 */
export const presetDoubleSym: Preset = {
  id: 'double-sym',
  name: '两点 · 左右对称',
  hint: '左右各一段线分别挂到 P₁=(32,29)、P₂=(128,29)，跨距各 30u、线长各 32（余量 2）。方向 0.6/0.8，预期 T_L=T_R=6.25，每支点竖向负担 5。',
  build: () => ({
    format: 'hangframe-case',
    version: 1,
    mode: 'double',
    frame: standardFrame(),
    supports: { ...DOUBLE_PIVOTS },
    wire: { total: 64, leftLen: 32 },
  }),
  ghost: null,
};

/**
 * 样例 3：两点 · 重心偏重（竖直挂线，整数核算）。
 * 支点正对接线点：P₁=(50,29)、P₂=(110,29)，跨距均 24；重心右偏 6 -> G=(86,70)。
 * 平行绳联立：T_L=(30-gx)/6·W ... 代入 gx=6、W=10 得 T_L=4、T_R=6；
 * 支点竖向负担分别为 4 / 6。
 */
export const presetOffsetHeavy: Preset = {
  id: 'offset-heavy',
  name: '两点 · 重心偏重',
  hint: '重心向右偏移 6u，两段线竖直。力矩分配给出左线 T=4、右线 T=6，右支点多担 2。可再拖重心后点「重新找平」看倾斜与残影。',
  build: () => ({
    format: 'hangframe-case',
    version: 1,
    mode: 'double',
    frame: standardFrame({ comOffset: { x: 6, y: 0 } }),
    supports: { single: { x: 80, y: 23 }, left: { x: 50, y: 29 }, right: { x: 110, y: 29 } },
    wire: { total: 48, leftLen: 24 },
  }),
  ghost: null,
};

/**
 * 样例 4：线长不足。两点标准对称几何（每段跨距 30），
 * 总长 48、左头 30（恰好绷上左段），右头只剩 18 < 30，缺口 12u，右段未绷上。
 */
export const presetShortWire: Preset = {
  id: 'short-wire',
  name: '线长不足 · 一段未绷',
  hint: '左段 ℓ=30 刚好够到 P₁；右头只有 18，而跨距 d=30，差 12u——图中红色虚线缺口即「还没绷上」的右段。',
  build: () => ({
    format: 'hangframe-case',
    version: 1,
    mode: 'double',
    frame: standardFrame(),
    supports: { ...DOUBLE_PIVOTS },
    wire: { total: 48, leftLen: 30 },
  }),
  ghost: null,
};

/**
 * 样例 5：偏重后重新找平（带调整前残影）。
 * 在两点对称几何上把重心右移 10u、线长留余量（40/40），平衡角 θ*≈+5.51°
 * （求解器根 5.5094°）。载入即呈现「倾斜平衡框 + 水平调整前残影」的对照；
 * 残影快照为找平前姿态：θ=0、comOffset=(10,0)。
 */
export const presetOffsetRelevel: Preset = {
  id: 'offset-relevel',
  name: '偏重找平 · 前后对照',
  hint: '重心右移 10u 后框向右下沉，自动找平到约 +5.5°（T_L≈5.42、T_R≈7.08）。灰色虚线框是找平前的水平位置；点「清除调整前对照」后可自己拖重心再找平。',
  build: () => ({
    format: 'hangframe-case',
    version: 1,
    mode: 'double',
    frame: standardFrame({ comOffset: { x: 10, y: 0 }, angleDeg: 5.51 }),
    supports: { ...DOUBLE_PIVOTS },
    wire: { total: 80, leftLen: 40 },
  }),
  ghost: {
    center: { x: 80, y: 70 },
    angleDeg: 0,
    comOffset: { x: 10, y: 0 },
    label: '调整前：重心右偏 10u、框仍水平',
  },
};

/** 样例 6：左右挂线交叉（支点左右互换），配置无效、读数作废。 */
export const presetCrossed: Preset = {
  id: 'crossed',
  name: '挂线交叉 · 读数失效',
  hint: '左接线点连到了右侧支点、右接线点连到左侧支点，两线在 (80, 43.8) 相交。即使数值解存在，交叉配置下平衡读数也不得继续使用。',
  build: () => ({
    format: 'hangframe-case',
    version: 1,
    mode: 'double',
    frame: standardFrame(),
    supports: { single: { x: 80, y: 23 }, left: { x: 128, y: 29 }, right: { x: 32, y: 29 } },
    wire: { total: 200, leftLen: 100 },
  }),
  ghost: null,
};

export const PRESETS: Preset[] = [
  presetSingleSym,
  presetDoubleSym,
  presetOffsetHeavy,
  presetOffsetRelevel,
  presetShortWire,
  presetCrossed,
];

export function defaultCase(): CaseState {
  return clone(presetSingleSym.build());
}

/** 载入样例时可选的演示残影：偏重样例的「重心居中、框水平」调整前姿态。 */
export function offsetGhost(): GhostPose {
  return {
    center: { x: 80, y: 70 },
    angleDeg: 0,
    comOffset: { x: 0, y: 0 },
    label: '调整前（重心居中）',
  };
}
