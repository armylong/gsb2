import type {
  AnnEdit,
  AnchorsState,
  CardMetrics,
  ClockDef,
  LayoutResult,
  LayoutWarning,
  LaidCard,
  Pt,
  Side,
} from './types';
import { gidOf } from './types';
import { wrapText, fontString } from './text';
import { partAnchor } from './clockData';

// --- visual constants shared by renderer and SVG exporter -------------------
export const CARD_GAP = 14; // minimum vertical gap between cards
export const EDGE_PAD = 24; // top/bottom canvas padding
export const OUTER_MARGIN = 26; // left/right canvas margin (large sizes)
export const LANE = 30; // horizontal stub from card inner edge to elbow line
export const ZONE_PAD = 12; // gap between elbow line and clock zone

const TITLE_FONT = fontString(14, 600);
const BODY_FONT = fontString(12.5, 400);
const TITLE_LH = 19;
const BODY_LH = 18;

export function cardWidthFor(W: number): number {
  const margin = W < 960 ? 20 : OUTER_MARGIN;
  void margin;
  return Math.round(Math.min(252, Math.max(196, W * 0.235)));
}

export function outerMarginFor(W: number): number {
  return W < 960 ? 20 : OUTER_MARGIN;
}

/** Text wrapping + card height. Identical for screen and export. */
export function cardMetrics(title: string, body: string, cardW: number): CardMetrics {
  // Title starts at x+40 and may sit beside the top-right “固定” chip, so the
  // wrap width always reserves that zone (keeps heights stable on pinning).
  const titleLines = wrapText(title.trim() || '未命名注释', cardW - 92, TITLE_FONT);
  const bodyLines = wrapText(body, cardW - 24, BODY_FONT);
  const titleBase0 = 27;
  const bodyBase0 = titleBase0 + (titleLines.length - 1) * TITLE_LH + 26;
  const h = Math.ceil(bodyBase0 + (bodyLines.length - 1) * BODY_LH + 13);
  return { titleLines, bodyLines, h: Math.max(h, 64) };
}

/** Relative text/badge positions inside a card of the given metrics. */
export function cardInner(metrics: CardMetrics) {
  const titleBase0 = 27;
  const bodyBase0 = titleBase0 + (metrics.titleLines.length - 1) * TITLE_LH + 26;
  return {
    badgeCx: 23,
    badgeCy: 23,
    titleX: 40,
    titleBase: (i: number) => titleBase0 + i * TITLE_LH,
    bodyX: 12,
    bodyBase: (i: number) => bodyBase0 + i * BODY_LH,
  };
}

interface Item {
  gid: string;
  clockId: string;
  annId: string;
  partId: string;
  number: number;
  side: Side;
  title: string;
  m: CardMetrics;
  anchorLocal: Pt;
  anchor: Pt;
  fixedY: number | null;
}

export interface ComputeLayoutInput {
  W: number;
  H: number;
  clock: ClockDef;
  edits: Record<string, AnnEdit>;
  anchors: AnchorsState;
  /** manual top-y positions for the CURRENT size key */
  manualForSize: Record<string, number>;
  numberFor: (clockId: string, annId: string) => number;
}

function segmentsIntersect(p1: Pt, p2: Pt, p3: Pt, p4: Pt): boolean {
  const d = (p2.x - p1.x) * (p4.y - p3.y) - (p2.y - p1.y) * (p4.x - p3.x);
  if (Math.abs(d) < 1e-9) return false;
  const t = ((p3.x - p1.x) * (p4.y - p3.y) - (p3.y - p1.y) * (p4.x - p3.x)) / d;
  const u = ((p3.x - p1.x) * (p2.y - p1.y) - (p3.y - p1.y) * (p2.x - p1.x)) / d;
  return t >= 0 && t <= 1 && u >= 0 && u <= 1;
}

function numLabel(n: number): string {
  return `#${n}`;
}

export function computeLayout(input: ComputeLayoutInput): LayoutResult {
  const { W, H, clock, edits, anchors, manualForSize, numberFor } = input;

  const cardW = cardWidthFor(W);
  const margin = outerMarginFor(W);
  const leftCardX = margin;
  const rightCardX = W - margin - cardW;
  const elbowL = leftCardX + cardW + LANE;
  const elbowR = rightCardX - LANE;
  const zoneL = elbowL + ZONE_PAD;
  const zoneR = elbowR - ZONE_PAD;
  const availW = zoneR - zoneL;
  const availH = H - 56;

  const scale = Math.min(availW / clock.cw, availH / clock.ch);
  const clockW = clock.cw * scale;
  const clockH = clock.ch * scale;
  const ox = zoneL + (availW - clockW) / 2;
  const oy = (H - clockH) / 2 + 4;
  const clockT = { ox, oy, scale };

  // --- build items ----------------------------------------------------------
  const items: Item[] = clock.annotations.map((seed) => {
    const gid = gidOf(clock.id, seed.id);
    const edit = edits[gid] ?? { title: seed.title, body: seed.body, side: seed.side };
    const local = anchors[clock.id]?.[seed.id] ?? partAnchor(clock, seed.partId);
    return {
      gid,
      clockId: clock.id,
      annId: seed.id,
      partId: seed.partId,
      number: numberFor(clock.id, seed.id),
      side: edit.side,
      title: edit.title.trim() || seed.title,
      m: cardMetrics(edit.title, edit.body, cardW),
      anchorLocal: local,
      anchor: { x: ox + local.x * scale, y: oy + local.y * scale },
      fixedY: typeof manualForSize[gid] === 'number' && Number.isFinite(manualForSize[gid]) ? manualForSize[gid] : null,
    };
  });

  const cards: Record<string, LaidCard> = {};
  const warnings: LayoutWarning[] = [];
  const sideOrder: Record<Side, string[]> = { left: [], right: [] };
  const warningIds = new Set<string>();
  const addWarning = (w: LayoutWarning) => {
    warnings.push(w);
    w.ids.forEach((id) => warningIds.add(id));
  };

  const TOP = EDGE_PAD;
  const BOT = H - EDGE_PAD;

  for (const side of ['left', 'right'] as Side[]) {
    const sideItems = items.filter((it) => it.side === side);
    sideItems.sort((a, b) => a.anchor.y - b.anchor.y || a.anchor.x - b.anchor.x);
    sideOrder[side] = sideItems.map((it) => it.gid);
    const cardX = side === 'left' ? leftCardX : rightCardX;
    const elbowX = side === 'left' ? elbowL : elbowR;

    const yOf: Record<string, number> = {};

    // Fixed cards keep their stored top-y; validate bounds.
    const fixed = sideItems.filter((it) => it.fixedY !== null);
    for (const it of fixed) {
      const y = it.fixedY as number;
      yOf[it.gid] = y;
      if (y < TOP - 1 || y + it.m.h > BOT + 1) {
        addWarning({
          kind: 'space',
          ids: [it.gid],
          text: `${numLabel(it.number)}「${it.title || '未命名'}」的固定位置超出画幅边界`,
        });
      }
    }
    // Fixed-vs-fixed overlap (including required minimum gap).
    for (let i = 0; i < fixed.length; i++) {
      for (let j = i + 1; j < fixed.length; j++) {
        const a = fixed[i];
        const b = fixed[j];
        const ay = a.fixedY as number;
        const by = b.fixedY as number;
        if (ay < by + b.m.h + CARD_GAP && by < ay + a.m.h + CARD_GAP) {
          addWarning({
            kind: 'space',
            ids: [a.gid, b.gid],
            text: `固定注释 ${numLabel(a.number)} 与 ${numLabel(b.number)} 间距不足或重叠`,
          });
        }
      }
    }

    // Pack runs of free cards into the gaps between fixed barriers.
    let lo = TOP;
    let run: Item[] = [];

    const flush = (runItems: Item[], gapHi: number, barrierIds: string[]) => {
      if (runItems.length === 0) return;
      const totalH = runItems.reduce((s, it) => s + it.m.h, 0) + (runItems.length - 1) * CARD_GAP;
      const gapLen = gapHi - lo;
      let start: number;
      if (totalH <= gapLen) {
        start = lo + (gapLen - totalH) / 2;
      } else {
        start = lo;
        const labels = runItems.map((it) => numLabel(it.number)).join('、');
        const barrierLabels = barrierIds
          .map((gid) => items.find((it) => it.gid === gid))
          .filter((it): it is Item => !!it)
          .map((it) => numLabel(it.number))
          .join('、');
        addWarning({
          kind: 'space',
          ids: [...runItems.map((it) => it.gid), ...barrierIds],
          text: barrierLabels
            ? `该侧空间不足：自动排列的 ${labels} 与固定项 ${barrierLabels} 无法保持最小间隔`
            : `该侧空间不足：${labels} 排列后超出画幅，无法保持最小间隔`,
        });
      }

      const tops = runItems.map((_, k) => {
        let y = start;
        for (let i = 0; i < k; i++) y += runItems[i].m.h + CARD_GAP;
        return y;
      });

      // When there is slack, slide the block so card centres sit close to
      // their anchor heights (fewer leader crossings), clamped to the gap.
      if (totalH <= gapLen) {
        const devs = runItems.map((it, k) => it.anchor.y - (tops[k] + it.m.h / 2));
        const avg = devs.reduce((a, b) => a + b, 0) / devs.length;
        const dMin = lo - start;
        const dMax = gapHi - totalH - start;
        const d = Math.max(dMin, Math.min(dMax, avg));
        if (Math.abs(d) > 0.5) for (let k = 0; k < tops.length; k++) tops[k] += d;
      }
      runItems.forEach((it, k) => {
        yOf[it.gid] = tops[k];
      });
    };

    for (const it of sideItems) {
      if (it.fixedY !== null) {
        flush(run, (it.fixedY as number) - CARD_GAP, [it.gid]);
        run = [];
        lo = (it.fixedY as number) + it.m.h + CARD_GAP;
      } else {
        run.push(it);
      }
    }
    flush(run, BOT, []);

    // --- materialise cards --------------------------------------------------
    for (const it of sideItems) {
      const y = yOf[it.gid] ?? TOP;
      cards[it.gid] = {
        gid: it.gid,
        clockId: it.clockId,
        annId: it.annId,
        partId: it.partId,
        number: it.number,
        side: it.side,
        x: cardX,
        y,
        w: cardW,
        h: it.m.h,
        cy: y + it.m.h / 2,
        fixed: it.fixedY !== null,
        metrics: it.m,
        anchor: it.anchor,
        anchorLocal: it.anchorLocal,
      };
    }

    // --- leader crossing detection (elbow -> anchor segments) ---------------
    const segPts = sideItems.map((it) => {
      const c = cards[it.gid];
      return {
        gid: it.gid,
        elbow: { x: elbowX, y: c.cy } as Pt,
        anchor: c.anchor,
      };
    });
    const crossPairs: [string, string][] = [];
    for (let i = 0; i < segPts.length; i++) {
      for (let j = i + 1; j < segPts.length; j++) {
        const a = segPts[i];
        const b = segPts[j];
        if (segmentsIntersect(a.elbow, a.anchor, b.elbow, b.anchor)) {
          crossPairs.push([a.gid, b.gid]);
        }
      }
    }
    if (crossPairs.length > 0) {
      const ids = Array.from(new Set(crossPairs.flat()));
      const pairText = crossPairs
        .map(([g1, g2]) => {
          const c1 = cards[g1];
          const c2 = cards[g2];
          return `${numLabel(c1.number)} 与 ${numLabel(c2.number)}`;
        })
        .join('；');
      addWarning({
        kind: 'cross',
        ids,
        text: `引线在图内交叉，涉及 ${pairText}，可拖动卡片或锚点避开`,
      });
    }
  }

  return {
    W,
    H,
    cardW,
    leftCardX,
    rightCardX,
    elbowL,
    elbowR,
    clock: clockT,
    cards,
    sideOrder,
    warnings,
    warningIds,
  };
}

/** One concise banner line per warning, numbered with badge indices. */
export function bannerLines(layout: LayoutResult): string[] {
  return layout.warnings.map((w) => w.text);
}
