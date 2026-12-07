import type { CardData, CardRect, MasonryLayout } from '../types';

export const GAP = 16;

/**
 * 瀑布流（masonry）布局：每张卡放进当前最矮的一列，同列高度有差异。
 * 卡片绝对定位，内容区总高度由最高列决定，外层只渲染视口附近的卡。
 */
export function buildLayout(cards: CardData[], columnCount: number, containerWidth: number): MasonryLayout {
  const cols = Math.max(1, columnCount);
  const cardWidth = Math.max(0, (containerWidth - GAP * (cols + 1)) / cols);
  const columns: CardRect[][] = Array.from({ length: cols }, () => []);
  const colHeights = new Array<number>(cols).fill(GAP);
  const byId = new Map<number, CardRect>();

  for (const card of cards) {
    // 选最矮列；并列时取序号最小的列，保证结果稳定
    let target = 0;
    for (let c = 1; c < cols; c++) {
      if (colHeights[c] < colHeights[target]) target = c;
    }
    const rect: CardRect = {
      id: card.id,
      col: target,
      x: GAP + target * (cardWidth + GAP),
      y: colHeights[target],
      w: cardWidth,
      // 高度 = 色块内容 + 标题区，标题长短不同再带来 0~2 行差异
      h: card.innerHeight + 52,
    };
    columns[target].push(rect);
    byId.set(card.id, rect);
    colHeights[target] += rect.h + GAP;
  }

  const totalHeight = Math.max(...colHeights, GAP);
  return { columnCount: cols, totalHeight, cardWidth, gap: GAP, columns, byId };
}

/** 二分：列中第一个 y + h >= top 的卡片下标 */
function lowerBound(rects: CardRect[], top: number): number {
  let lo = 0;
  let hi = rects.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rects[mid].y + rects[mid].h < top) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 二分：列中第一个 y > bottom 的卡片下标 */
function upperBound(rects: CardRect[], bottom: number): number {
  let lo = 0;
  let hi = rects.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (rects[mid].y <= bottom) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

/** 取视口附近（含 overscan）需要渲染的卡片，未命中的列整列跳过 */
export function visibleRange(layout: MasonryLayout, scrollTop: number, viewportHeight: number, overscan: number) {
  const top = scrollTop - overscan;
  const bottom = scrollTop + viewportHeight + overscan;
  const rects: CardRect[] = [];
  for (const col of layout.columns) {
    if (col.length === 0) continue;
    const start = lowerBound(col, top);
    const end = upperBound(col, bottom);
    for (let i = start; i < end; i++) rects.push(col[i]);
  }
  return rects;
}

export function computeColumnCount(containerWidth: number): number {
  if (containerWidth < 480) return 2;
  if (containerWidth < 720) return 3;
  if (containerWidth < 1040) return 4;
  if (containerWidth < 1400) return 5;
  if (containerWidth < 1800) return 6;
  return 7;
}
