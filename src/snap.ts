import type { ColState, GridConfig, SnapPlan, SnapRow, BlockKind } from './types';
import { measureColumn, cloneSheetForMeasure } from './measure';
import { chooseSnapPitch, columnGridOrigin } from './grid';

const SNAP_KINDS = new Set<BlockKind>(['kicker', 'title', 'note', 'body', 'caption']);

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function baselinePitches(lines: { baselineY: number }[]): number[] {
  const out: number[] = [];
  for (let i = 1; i < lines.length; i += 1) out.push(lines[i].baselineY - lines[i - 1].baselineY);
  return out;
}

/**
 * 在一次性克隆体上求解试排方案：
 *  - 多行行块：把行高提升到「不小于自然行距的最小网格倍数」，若某行因小字 /
 *    突起符号把真实行距撑大，则继续升到下一个网格倍数（只增不压，杜绝覆盖）；
 *  - 首基线：已在容差内则不动；否则用 padding-top 把首基线推到不小于它的
 *    下一条网格线（只向下补白，空间全部留在正常流里）。
 * 全部调整都是普通流内的 line-height / padding，不绝对定位任何行。
 */
export function computeSnapPlan(
  sheet: HTMLElement,
  col: ColState,
  grid: GridConfig,
  scope: 'block' | 'column',
  blockId?: string,
): SnapPlan {
  const clone = cloneSheetForMeasure(sheet, undefined, true);
  try {
    const initial = measureColumn(clone);
    const heightBefore = initial.blocks.reduce((m, b) => Math.max(m, b.bottom), 0);
    const origin = columnGridOrigin(grid, col.originShift);

    const targetEls = Array.from(clone.querySelectorAll<HTMLElement>('[data-block-id]')).filter((el) => {
      const kind = el.dataset.blockKind as BlockKind | undefined;
      if (!kind || !SNAP_KINDS.has(kind)) return false;
      return scope === 'column' ? true : el.dataset.blockId === blockId;
    });

    const overrides: SnapPlan['overrides'] = {};
    const rows: SnapRow[] = [];

    for (const el of targetEls) {
      const id = el.dataset.blockId as string;
      const kind = (el.dataset.blockKind as BlockKind) ?? 'body';

      const initialBlock = initial.blocks.find((b) => b.id === id);
      if (!initialBlock || initialBlock.lines.length === 0) continue;

      const lineCount = initialBlock.lines.length;
      const computedLH = parseFloat(getComputedStyle(el).lineHeight) || 0;
      const naturalPitches = baselinePitches(initialBlock.lines);
      const naturalPitch = naturalPitches.length ? median(naturalPitches) : computedLH;
      // 自然布局里最大的相邻基线 gap：若某行被小字 / 突起符号撑高，以它为约束
      const maxNaturalGap = naturalPitches.length ? Math.max(...naturalPitches) : naturalPitch;

      let pitchTo: number | null = null;
      let pitchRatio: number | null = null;
      if (lineCount > 1) {
        pitchTo = chooseSnapPitch(Math.max(naturalPitch, maxNaturalGap), grid.pitch);
        // 关键：用无单位倍率下发（pitchPx / 块字号）。px 行高会被行内小字 / 上标
        // 继承为固定长度，使突起符号所在行被撑高（实测 +4px）；倍率则按各片段
        // 自身字号计算行框，网格行距稳定，突起符号只吃多余 leading。
        const blockFontSize = parseFloat(getComputedStyle(el).fontSize) || 15;
        pitchRatio = Math.round((pitchTo / blockFontSize) * 10000) / 10000;
        el.style.setProperty('--snap-lh', String(pitchRatio));
        // 应用后校验真实行距；只有仍被撑大时才逐级提升（最多两级，防止级联）
        for (let iter = 0; iter < 3; iter += 1) {
          const m2 = measureColumn(clone);
          const b2 = m2.blocks.find((b) => b.id === id);
          if (!b2) break;
          const diffs = baselinePitches(b2.lines);
          const maxDiff = diffs.length ? Math.max(...diffs) : pitchTo;
          if (maxDiff > pitchTo + 0.6) {
            const next = chooseSnapPitch(maxDiff, grid.pitch);
            if (next <= pitchTo) break;
            pitchTo = next;
            pitchRatio = Math.round((pitchTo / blockFontSize) * 10000) / 10000;
            el.style.setProperty('--snap-lh', String(pitchRatio));
          } else {
            break;
          }
        }
      }

      // 首基线对齐：容差内保持；否则向下补到下一条网格线
      const mNow = measureColumn(clone);
      const bm = mNow.blocks.find((b) => b.id === id);
      if (!bm) continue;
      const b1 = bm.lines[0].baselineY;
      const nearestK = Math.round((b1 - origin) / grid.pitch);
      const nearestY = origin + nearestK * grid.pitch;
      let pad = 0;
      if (Math.abs(b1 - nearestY) > grid.tol) {
        const k = Math.ceil((b1 - origin) / grid.pitch - 1e-9);
        const targetY = origin + k * grid.pitch;
        pad = Math.max(0, Math.round((targetY - b1) * 100) / 100);
      }
      el.style.setProperty('--snap-pad', `${pad}px`);

      overrides[id] = { pitchPx: pitchTo ?? undefined, pitchRatio: pitchRatio ?? undefined, padBeforePx: pad };
      const leadingAddedPx =
        pitchTo && lineCount > 1 ? Math.round(Math.max(0, pitchTo - naturalPitch) * lineCount * 100) / 100 : 0;
      rows.push({
        blockId: id,
        kind,
        lines: lineCount,
        pitchFrom: Math.round(naturalPitch * 100) / 100,
        pitchTo,
        leadingAddedPx,
        padAddedPx: pad,
      });
    }

    const finalM = measureColumn(clone);
    const heightAfter = finalM.blocks.reduce((m2, b) => Math.max(m2, b.bottom), 0);

    let verifiedMaxOffset = 0;
    for (const id of Object.keys(overrides)) {
      const b = finalM.blocks.find((x) => x.id === id);
      if (!b) continue;
      for (const l of b.lines) {
        const k = Math.round((l.baselineY - origin) / grid.pitch);
        const gy = origin + k * grid.pitch;
        verifiedMaxOffset = Math.max(verifiedMaxOffset, Math.abs(l.baselineY - gy));
      }
    }

    const totalAddedPx = Math.round((heightAfter - heightBefore) * 10) / 10;
    return {
      scope,
      blockId: scope === 'block' ? blockId : undefined,
      overrides,
      rows,
      totalAddedPx,
      totalGridUnits: Math.round((totalAddedPx / grid.pitch) * 100) / 100,
      verifiedMaxOffset: Math.round(verifiedMaxOffset * 100) / 100,
      at: Date.now(),
    };
  } finally {
    clone.remove();
  }
}
