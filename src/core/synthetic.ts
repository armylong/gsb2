import type {
  Frame,
  JobData,
  PointDef,
  PointState,
  ToleranceSet,
  Unit
} from './types';

// 确定性伪随机（mulberry32）：同一 seed 永远生成同一工单，报告与性能结果可复查。
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let x = Math.imul(a ^ (a >>> 15), 1 | a);
    x = (x + Math.imul(x ^ (x >>> 7), 61 | x)) ^ x;
    return ((x ^ (x >>> 14)) >>> 0) / 4294967296;
  };
}

export const TOLERANCE_KEYS = [
  { key: 'corner-gap', name: '角部缝隙' },
  { key: 'diagonal', name: '对角线差' },
  { key: 'width', name: '框宽' },
  { key: 'height', name: '框高' },
  { key: 'edge-offset', name: '边部错位' }
] as const;

const MODELS = ['M70', 'M85A', 'M100B', 'M60S', 'M120'];
const POINTS_PER_FRAME = 250;
export const TOTAL_POINTS = 50_000;
export const FRAME_COUNT = TOTAL_POINTS / POINTS_PER_FRAME; // 200 个窗框

/** 旧版公差（v1，稍后会被作废）与现行公差（v2），限值单位均为整数微米。 */
export function buildToleranceSets(now: number): ToleranceSet[] {
  const v1: ToleranceSet = {
    id: 'tol-v1',
    version: 1,
    label: '2024 版公差（已作废）',
    createdAt: now - 86_400_000 * 30,
    active: false,
    voidedAt: now - 3_600_000,
    limits: {
      'corner-gap': { lowerUm: -150, upperUm: 150 },
      diagonal: { lowerUm: -200, upperUm: 200 },
      width: { lowerUm: -300, upperUm: 300 },
      height: { lowerUm: -300, upperUm: 300 },
      'edge-offset': { lowerUm: -100, upperUm: 100 }
    }
  };
  const v2: ToleranceSet = {
    id: 'tol-v2',
    version: 2,
    label: '2026 版公差（现行）',
    createdAt: now - 3_600_000,
    active: true,
    voidedAt: null,
    limits: {
      'corner-gap': { lowerUm: -100, upperUm: 100 },
      diagonal: { lowerUm: -150, upperUm: 150 },
      width: { lowerUm: -250, upperUm: 250 },
      height: { lowerUm: -250, upperUm: 250 },
      'edge-offset': { lowerUm: -80, upperUm: 80 }
    }
  };
  return [v1, v2];
}

export interface SyntheticJob {
  job: JobData;
  states: PointState[];
  tolerances: ToleranceSet[];
  /** 已经带「更正前后读数」的测点 id，供演示与核对 */
  correctedPointIds: string[];
  /** 显示舍入陷阱测点：2 位小数看着合格，整数微米判定为超差，反之亦然 */
  roundingTrapPointIds: string[];
  boundaryPointIds: string[];
}

export function generateJob(seed = 20261212, now = Date.now()): SyntheticJob {
  const rand = mulberry32(seed);
  const points: PointDef[] = [];
  const frames: Frame[] = [];
  const states: PointState[] = [];
  const correctedPointIds: string[] = [];
  const roundingTrapPointIds: string[] = [];
  const boundaryPointIds: string[] = [];

  const nominalByKey: Record<string, number> = {
    'corner-gap': 0,
    diagonal: 0,
    width: 1_200_000, // 1200 mm 量级
    height: 900_000,
    'edge-offset': 0
  };

  for (let f = 0; f < FRAME_COUNT; f++) {
    const frameId = `WF-${String(f + 1).padStart(3, '0')}`;
    // 允许重复型号、不同编号：型号只按 5 个循环
    const model = MODELS[f % MODELS.length]!;
    const framePointIds: string[] = [];

    for (let p = 0; p < POINTS_PER_FRAME; p++) {
      const idx = f * POINTS_PER_FRAME + p;
      const pointId = `P${String(idx).padStart(5, '0')}`;
      const tk = TOLERANCE_KEYS[p % TOLERANCE_KEYS.length]!;
      const unit: Unit = (f + p) % 5 === 0 ? 'in' : 'mm';
      const nominal = nominalByKey[tk.key]!;
      const def: PointDef = {
        pointId,
        frameId,
        model,
        name: tk.name,
        unit,
        nominalUm: nominal,
        toleranceKey: tk.key
      };
      points.push(def);
      framePointIds.push(pointId);

      const roll = rand();
      let reading: number | null;
      let previous: number | null = null;
      let correctedAt: number | null = null;

      // v1 限值（与 buildToleranceSets 保持一致），用于安排边界/陷阱数据
      const v1Limit = v1Limits[tk.key]!;

      if (roll < 0.08) {
        reading = null; // 缺测
      } else if (roll < 0.18) {
        // 正好贴上下限（含端点必须判正常）
        const atLower = rand() < 0.5;
        reading = nominal + (atLower ? v1Limit.lowerUm : v1Limit.upperUm);
        boundaryPointIds.push(pointId);
      } else if (roll < 0.24) {
        // 显示舍入陷阱：mm 下 2 位小数显示与整数微米判定不一致
        // 例：上限 +100µm，读数 +104µm => 显示 +0.10 看似贴线，实际超差
        const over = rand() < 0.5;
        const delta = over ? v1Limit.upperUm + 4 : v1Limit.lowerUm - 4;
        reading = nominal + delta;
        roundingTrapPointIds.push(pointId);
      } else if (roll < 0.32) {
        // 更正前后两版读数：旧值超差，更正后合格
        previous = nominal + v1Limit.upperUm + 60;
        reading = nominal + Math.floor(rand() * 40);
        correctedAt = now - 1_800_000;
        correctedPointIds.push(pointId);
      } else if (roll < 0.4) {
        // 旧版合格、新版（更严）超差：复现「整批通过但依据已作废公差」
        reading = nominal + v1Limit.upperUm - 10;
      } else {
        const span = v1Limit.upperUm - 20;
        reading = nominal + Math.floor(rand() * span * 2) - span;
      }

      states.push({
        pointId,
        readingUm: reading,
        unit,
        note: '',
        previousReadingUm: previous,
        correctedAt,
        verdictToleranceId: null,
        verdict: 'missing',
        batchRunId: null,
        verdictReadingSnapshot: null
      });
    }
    frames.push({ frameId, model, points: framePointIds });
  }

  return {
    job: { jobId: 'WO-2026-1212', points, frames },
    states,
    tolerances: buildToleranceSets(now),
    correctedPointIds,
    roundingTrapPointIds,
    boundaryPointIds
  };
}

const v1Limits: Record<string, { lowerUm: number; upperUm: number }> = {
  'corner-gap': { lowerUm: -150, upperUm: 150 },
  diagonal: { lowerUm: -200, upperUm: 200 },
  width: { lowerUm: -300, upperUm: 300 },
  height: { lowerUm: -300, upperUm: 300 },
  'edge-offset': { lowerUm: -100, upperUm: 100 }
};

/** 冷开即用的微型样例（内嵌主 chunk，不触发任何懒加载资源）。 */
export function generateSeedSample(now = Date.now()): SyntheticJob {
  const full = generateJob(42, now);
  const keepDefs = full.job.points.slice(0, 24);
  const keepIds = new Set(keepDefs.map((d) => d.pointId));
  const frames: Frame[] = [];
  for (const frame of full.job.frames) {
    const pts = frame.points.filter((id) => keepIds.has(id));
    if (pts.length) frames.push({ ...frame, points: pts });
    if (frames.length === 2) break;
  }
  return {
    ...full,
    job: { jobId: 'WO-SEED', points: keepDefs, frames },
    states: full.states.filter((s) => keepIds.has(s.pointId)),
    correctedPointIds: full.correctedPointIds.filter((id) => keepIds.has(id)),
    roundingTrapPointIds: full.roundingTrapPointIds.filter((id) => keepIds.has(id)),
    boundaryPointIds: full.boundaryPointIds.filter((id) => keepIds.has(id))
  };
}
