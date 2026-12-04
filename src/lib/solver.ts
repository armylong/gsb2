import {
  allGaps,
  findSnap,
  fitsInGap,
  gapCapacity,
  Gap,
  Placement,
  SegmentType,
  Strip,
  uid,
} from './geometry';

export interface UnfilledItem {
  typeId: string;
  qty: number;
}

/** 「总长够但被缺口切碎、单段放不下」的演示数据 */
export interface FragmentationDemo {
  stripId: string;
  typeId: string;
  totalCapacity: number;
  segmentLength: number;
  maxGapCapacity: number;
  gapCount: number;
}

export interface AutoPlanResult {
  additions: Placement[];
  unfilled: UnfilledItem[];
  demos: FragmentationDemo[];
}

/**
 * 试排：保留全部已有摆放（钉住的位置自然不会动），只往空档里补段。
 * 策略：每次取剩余需求里最长的段，选能放下且剩余容量最小的空档（最佳适应）。
 * 每放一段立即分裂该空档，后续段只在真正还空着的区间里找位置。
 */
export function autoPlan(
  strips: Strip[],
  types: SegmentType[],
  existing: Placement[],
  kerf: number,
): AutoPlanResult {
  const additions: Placement[] = [];
  const placedCount: Record<string, number> = {};
  for (const p of existing) placedCount[p.typeId] = (placedCount[p.typeId] ?? 0) + 1;

  const remaining: Record<string, number> = {};
  for (const t of types) {
    const need = Math.max(0, t.qty - (placedCount[t.id] ?? 0));
    if (need > 0) remaining[t.id] = need;
  }

  // 每放一段都基于真实摆放重算空档，避免手工分裂产生与几何不一致的坐标
  for (;;) {
    const gaps = allGaps(strips, [...existing, ...additions]);
    const candidate = types
      .filter((t) => (remaining[t.id] ?? 0) > 0)
      .sort((a, b) => b.length - a.length)
      .map((t) => ({ t, gap: pickBestGap(gaps, t.length, kerf) }))
      .find((x) => x.gap !== null);

    if (!candidate) break;
    const { t, gap } = candidate;
    // 指针给空档左端：两个方向都行时优先贴左，贴左越界时自动选贴右
    const choice = findSnap(gap!, t.length, kerf, gap!.start);
    if (!choice) continue;
    additions.push({
      id: uid('pl'),
      stripId: gap!.stripId,
      typeId: t.id,
      start: choice.snap.start,
      length: t.length,
      pinned: false,
    });
    remaining[t.id] -= 1;
  }

  const unfilled: UnfilledItem[] = types
    .map((t) => ({ typeId: t.id, qty: remaining[t.id] ?? 0 }))
    .filter((u) => u.qty > 0);

  return {
    additions,
    unfilled,
    demos: detectFragmentation(strips, types, [...existing, ...additions], kerf, unfilled),
  };
}

function pickBestGap(gaps: Gap[], segLen: number, kerf: number): Gap | null {
  let best: Gap | null = null;
  let bestSlack = Infinity;
  for (const g of gaps) {
    if (!fitsInGap(g, segLen, kerf)) continue;
    const slack = gapCapacity(g, kerf) - segLen;
    if (slack < bestSlack - 1e-9) {
      best = g;
      bestSlack = slack;
    }
  }
  return best;
}

/**
 * 凑不齐时的碎片化演示：某根条子所有空档容量之和够放这种段，
 * 但没有任何一个单独空档放得下 —— 总量看着够，实际被缺口/已摆段切碎。
 */
export function detectFragmentation(
  strips: Strip[],
  types: SegmentType[],
  placements: Placement[],
  kerf: number,
  unfilled: UnfilledItem[],
): FragmentationDemo[] {
  const demos: FragmentationDemo[] = [];
  for (const item of unfilled) {
    const t = types.find((x) => x.id === item.typeId);
    if (!t) continue;
    for (const strip of strips) {
      const gaps = allGaps([strip], placements);
      if (gaps.length === 0) continue;
      const caps = gaps.map((g) => gapCapacity(g, kerf));
      const total = caps.reduce((a, b) => a + b, 0);
      const maxCap = Math.max(...caps);
      const anyFits = gaps.some((g) => fitsInGap(g, t.length, kerf));
      if (!anyFits && total + 1e-6 >= t.length) {
        demos.push({
          stripId: strip.id,
          typeId: t.id,
          totalCapacity: total,
          segmentLength: t.length,
          maxGapCapacity: maxCap,
          gapCount: gaps.length,
        });
      }
    }
  }
  return demos;
}
