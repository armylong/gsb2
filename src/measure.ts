import type {
  BlockMetric,
  ColumnMetrics,
  LineMetric,
  TypoSettings,
  ColumnId,
  AuditIssue,
} from './types';

/**
 * 基线测量引擎。
 *
 * 思路（已在 Chrome 中用探针实验验证）：
 *  - 对块内每个字符取单字符 Range 的 getBoundingClientRect；字符矩形是
 *    「按该字符所用字体度量的文本框」，同一视觉行内基线一致。
 *  - 在校准宿主里用零尺寸 inline-block 探针（空 inline-block 的基线即其底边，
 *    且插在文本节点 0 偏移——块首，不存在换行边界归属歧义）测出每种字体的
 *    ascent/descent。于是每个基线对齐字符的行基线估计 =
 *    rect.top + ascent（并与 rect.bottom - descent 取平均）。
 *  - 用「字符自身字体」的基线估计聚类成视觉行：行内的主字体、行内小字
 *    （font-size 不同但 baseline 对齐）会得到同一条基线，整行小字也不会丢行；
 *    上标 / 剑号等 vertical-align 偏移的字符不作为聚类种子，只按距离归入最近行，
 *    其墨迹外沿用于覆盖审计。
 * 全程只读真实 DOM；「变动前」与试排方案在一次性克隆体上测量，克隆用完即弃。
 */

const PROBE_STYLE =
  'display:inline-block;width:0;height:0;padding:0;margin:0;border:0;font-size:0;line-height:0;overflow:visible;';

let calibHost: HTMLDivElement | null = null;
let measureHost: HTMLDivElement | null = null;
const calibCache = new Map<string, { ascent: number; descent: number }>();

function ensureCalibHost(): HTMLDivElement {
  if (calibHost && document.body.contains(calibHost)) return calibHost;
  calibHost = document.createElement('div');
  calibHost.setAttribute('aria-hidden', 'true');
  calibHost.dataset.bmHost = 'calib';
  calibHost.style.cssText =
    'position:fixed;left:-10000px;top:0;width:240px;height:0;overflow:visible;visibility:hidden;pointer-events:none;';
  document.body.appendChild(calibHost);
  return calibHost;
}

function ensureMeasureHost(): HTMLDivElement {
  if (measureHost && document.body.contains(measureHost)) return measureHost;
  measureHost = document.createElement('div');
  measureHost.setAttribute('aria-hidden', 'true');
  measureHost.dataset.bmHost = 'measure';
  measureHost.style.cssText =
    'position:fixed;left:-10000px;top:0;overflow:visible;visibility:hidden;pointer-events:none;';
  document.body.appendChild(measureHost);
  return measureHost;
}

/** 校准某种字体（weight/size/family 签名）下文本框到基线的上下距离 */
function calibrate(fontKey: string, weight: string, size: string, family: string): { ascent: number; descent: number } {
  const cached = calibCache.get(fontKey);
  if (cached) return cached;
  const host = ensureCalibHost();
  const d = document.createElement('div');
  d.style.cssText = 'margin:0;padding:0;border:0;white-space:pre;';
  d.style.fontWeight = weight;
  d.style.fontSize = size;
  d.style.fontFamily = family;
  d.textContent = 'Hg国Ag';
  host.appendChild(d);
  try {
    const tn = d.firstChild as Text;
    const rr = document.createRange();
    rr.selectNodeContents(tn);
    const rect = rr.getClientRects()[0] ?? rr.getBoundingClientRect();

    const probe = document.createElement('i');
    probe.style.cssText = PROBE_STYLE;
    const pr = document.createRange();
    pr.setStart(tn, 0);
    pr.collapse(true);
    pr.insertNode(probe);
    const pb = probe.getBoundingClientRect();
    const baseline = pb.bottom; // 零高 inline-block 的底边 == 其基线
    const ascent = baseline - rect.top;
    const descent = rect.bottom - baseline;
    const result = { ascent: Math.max(0, ascent), descent: Math.max(0, descent) };
    calibCache.set(fontKey, result);
    return result;
  } finally {
    d.remove();
  }
}

interface CharInfo {
  g: number;
  top: number;
  bottom: number;
  left: number;
  right: number;
  center: number;
  /** 用自身字体校准得到的基线估计（相对栏纸原点）；非基线对齐字符为 null */
  baseEst: number | null;
  seed: boolean;
}

interface LineCluster {
  y: number;
  seeds: CharInfo[];
}

function median(values: number[]): number {
  const sorted = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function measureColumn(sheet: HTMLElement): ColumnMetrics {
  const sheetRect = sheet.getBoundingClientRect();
  const originY = sheetRect.top + sheet.clientTop;
  const originX = sheetRect.left + sheet.clientLeft;
  const measuredAt = performance.now();

  const blockEls = Array.from(sheet.querySelectorAll<HTMLElement>('[data-block-id]'));
  const blocks: BlockMetric[] = [];
  const lines: LineMetric[] = [];

  for (const el of blockEls) {
    const id = el.dataset.blockId as string;
    const kind = (el.dataset.blockKind as BlockMetric['kind']) ?? 'body';
    const br = el.getBoundingClientRect();
    const blockTop = br.top - originY;
    const blockBottom = br.bottom - originY;

    if (kind === 'image') {
      blocks.push({ id, kind, top: blockTop, bottom: blockBottom, height: br.height, textLength: 0, lines: [] });
      continue;
    }

    // 1) 逐字符取真实矩形，并用该字符自身字体校准基线估计
    const chars: CharInfo[] = [];
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
    let walkerNode: Node | null;
    let g = 0;
    while ((walkerNode = walker.nextNode())) {
      const node = walkerNode as Text;
      const txt = node.textContent ?? '';
      const parentEl = node.parentElement ?? el;
      const pcs = getComputedStyle(parentEl);
      const fontKey = `${pcs.fontWeight}|${pcs.fontSize}|${pcs.fontFamily}`;
      const calib = calibrate(fontKey, pcs.fontWeight, pcs.fontSize, pcs.fontFamily);
      const va = pcs.verticalAlign;
      const seed = va === 'baseline' || va === '' || va === 'normal';
      for (let i = 0; i < txt.length; i += 1) {
        const range = document.createRange();
        range.setStart(node, i);
        range.setEnd(node, i + 1);
        const rc = range.getBoundingClientRect();
        const top = rc.top - originY;
        const bottom = rc.bottom - originY;
        let baseEst: number | null = null;
        if (seed && rc.width > 0 && rc.height > 0) {
          const bTop = top + calib.ascent;
          const bBottom = bottom - calib.descent;
          baseEst = (bTop + bBottom) / 2;
        }
        chars.push({
          g: g++,
          top,
          bottom,
          left: rc.left - originX,
          right: rc.right - originX,
          center: (rc.top + rc.bottom) / 2 - originY,
          baseEst,
          seed,
        });
      }
    }

    const textLength = el.textContent?.length ?? 0;

    // 2) 基线对齐字符按基线估计聚类成视觉行（行内小字同基线，整行小字也成线）
    const clusters: LineCluster[] = [];
    for (const c of chars) {
      if (!c.seed || c.baseEst == null) continue;
      let cl = clusters.find((x) => Math.abs(x.y - (c.baseEst as number)) <= 2.2);
      if (!cl) {
        cl = { y: c.baseEst, seeds: [] };
        clusters.push(cl);
      }
      cl.seeds.push(c);
      cl.y = median(cl.seeds.map((s) => s.baseEst as number));
    }
    clusters.sort((a, b) => a.y - b.y);

    // 3) 所有字符（含上标 / 突起符号）按到行基线的距离唯一归入最近行
    const assignment = new Map<number, number>(); // char.g -> cluster index
    chars.forEach((c) => {
      let bestIdx = 0;
      let bestD = Infinity;
      clusters.forEach((cl, idx) => {
        const d = c.seed && c.baseEst != null ? Math.abs(c.baseEst - cl.y) : Math.abs(c.center - cl.y);
        if (d < bestD) {
          bestD = d;
          bestIdx = idx;
        }
      });
      assignment.set(c.g, bestIdx);
    });

    // 4) 组装行指标
    const lineMetrics: LineMetric[] = clusters.map((cl, lineIndex) => {
      const owned = chars.filter((c) => assignment.get(c.g) === lineIndex);
      const seedOwned = owned.filter((c) => c.seed && c.baseEst != null);
      const baselineY = seedOwned.length
        ? median(seedOwned.map((c) => c.baseEst as number))
        : cl.y;

      const textChars = seedOwned.length ? seedOwned : owned;
      const textTop = Math.min(...textChars.map((c) => c.top));
      const textBottom = Math.max(...textChars.map((c) => c.bottom));
      const inkTop = Math.min(...owned.map((c) => c.top));
      const inkBottom = Math.max(...owned.map((c) => c.bottom));

      const gStart = Math.min(...owned.map((c) => c.g));
      const gEnd = Math.max(...owned.map((c) => c.g)) + 1;
      const text = (el.textContent ?? '').slice(gStart, gEnd).replace(/\s+/g, ' ').trim();

      return {
        key: `${id}#${lineIndex}`,
        blockId: id,
        lineIndex,
        charStart: gStart,
        charEnd: gEnd,
        text,
        baselineY: Math.round(baselineY * 1000) / 1000,
        textTop: Math.round(textTop * 1000) / 1000,
        textBottom: Math.round(textBottom * 1000) / 1000,
        inkTop: Math.round(inkTop * 1000) / 1000,
        inkBottom: Math.round(inkBottom * 1000) / 1000,
        left: Math.min(...owned.map((c) => c.left)),
        right: Math.max(...owned.map((c) => c.right)),
        pitch: null,
      };
    });

    lineMetrics.forEach((l, i) => {
      if (i > 0) l.pitch = Math.round((l.baselineY - lineMetrics[i - 1].baselineY) * 100) / 100;
    });

    const bm: BlockMetric = {
      id,
      kind,
      top: Math.round(blockTop * 1000) / 1000,
      bottom: Math.round(blockBottom * 1000) / 1000,
      height: Math.round(br.height * 100) / 100,
      textLength,
      lines: lineMetrics,
    };
    blocks.push(bm);
    lines.push(...lineMetrics);
  }

  return {
    blocks,
    lines,
    width: Math.round(sheetRect.width * 100) / 100,
    height: Math.round(sheetRect.height * 100) / 100,
    measuredAt,
  };
}

/** 克隆栏纸到离屏测量宿主；可覆盖排版变量、剥离试排变量 */
export function cloneSheetForMeasure(
  sheet: HTMLElement,
  overrides?: Partial<TypoSettings>,
  stripSnap = false,
): HTMLElement {
  const clone = sheet.cloneNode(true) as HTMLElement;
  clone.style.margin = '0';
  clone.style.transform = 'none';
  if (overrides) {
    if (overrides.bodySize != null) clone.style.setProperty('--body-size', `${overrides.bodySize}px`);
    if (overrides.lineHeight != null) clone.style.setProperty('--lh', String(overrides.lineHeight));
    if (overrides.paraGap != null) clone.style.setProperty('--para-gap', `${overrides.paraGap}px`);
    if (overrides.titleSize != null) clone.style.setProperty('--title-size', `${overrides.titleSize}px`);
    if (overrides.noteSize != null) clone.style.setProperty('--note-size', `${overrides.noteSize}px`);
  }
  if (stripSnap) {
    clone.querySelectorAll<HTMLElement>('[data-block-id]').forEach((b) => {
      b.style.removeProperty('--snap-lh');
      b.style.removeProperty('--snap-pad');
    });
  }
  ensureMeasureHost().appendChild(clone);
  return clone;
}

/** 测量「变动前」：用基准排版参数渲染同结构克隆 */
export function measureReference(sheet: HTMLElement, typo: TypoSettings): ColumnMetrics {
  const clone = cloneSheetForMeasure(sheet, typo, true);
  try {
    return measureColumn(clone);
  } finally {
    clone.remove();
  }
}

/** 点击坐标 → 块文本字符全局偏移（用于选择锚点） */
export function charOffsetAtPoint(block: HTMLElement, clientX: number, clientY: number): number | null {
  const doc = document as Document & {
    caretRangeFromPoint?: (x: number, y: number) => Range | null;
    caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
  };
  let range: Range | null = null;
  if (typeof doc.caretRangeFromPoint === 'function') {
    range = doc.caretRangeFromPoint(clientX, clientY);
  } else if (typeof doc.caretPositionFromPoint === 'function') {
    const pos = doc.caretPositionFromPoint(clientX, clientY);
    if (pos) {
      range = document.createRange();
      range.setStart(pos.offsetNode, pos.offset);
      range.collapse(true);
    }
  }
  if (!range) return null;
  const container = range.startContainer;
  if (container.nodeType !== Node.TEXT_NODE || !block.contains(container)) return null;
  const target = container as Text;
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT);
  let walkerNode: Node | null;
  let acc = 0;
  while ((walkerNode = walker.nextNode())) {
    const n = walkerNode as Text;
    if (n === target) return acc + range.startOffset;
    acc += n.textContent?.length ?? 0;
  }
  return null;
}

/** 按 y 坐标（相对栏纸原点）找最近的行 */
export function lineIndexAtY(metrics: ColumnMetrics, yRel: number): { blockId: string; lineIndex: number } | null {
  let best: { blockId: string; lineIndex: number; d: number } | null = null;
  for (const b of metrics.blocks) {
    for (const l of b.lines) {
      const bandCenter = (l.textTop + l.textBottom) / 2;
      const d = Math.abs(yRel - bandCenter);
      if (!best || d < best.d) best = { blockId: b.id, lineIndex: l.lineIndex, d };
    }
  }
  return best ? { blockId: best.blockId, lineIndex: best.lineIndex } : null;
}

/** 选择锚点（blockId + 字符偏移）在当前测量结果中解析到真实行 */
export function resolveLine(
  metrics: ColumnMetrics,
  blockId: string,
  charOffset: number,
): LineMetric | null {
  const block = metrics.blocks.find((b) => b.id === blockId);
  if (!block || block.lines.length === 0) return null;
  for (const l of block.lines) {
    if (charOffset >= l.charStart && charOffset < l.charEnd) return l;
  }
  let nearest: LineMetric | null = null;
  for (const l of block.lines) {
    if (charOffset >= l.charStart) nearest = l;
  }
  return nearest ?? block.lines[0];
}

/** 覆盖审计：块框不相交 + 相邻行墨迹框不显著重叠 */
export function auditColumn(col: ColumnId, m: ColumnMetrics): AuditIssue[] {
  const issues: AuditIssue[] = [];
  for (let i = 1; i < m.blocks.length; i += 1) {
    const a = m.blocks[i - 1];
    const b = m.blocks[i];
    if (a.kind === 'image' || b.kind === 'image') continue;
    const overlap = a.bottom - b.top;
    if (overlap > 0.6) {
      issues.push({
        col,
        severity: 'bad',
        message: `${a.id} 与 ${b.id} 块框重叠 ${overlap.toFixed(1)}px`,
      });
    }
  }
  for (const b of m.blocks) {
    for (let i = 1; i < b.lines.length; i += 1) {
      const prev = b.lines[i - 1];
      const cur = b.lines[i];
      const overlap = Math.min(prev.inkBottom, cur.inkBottom) - Math.max(prev.inkTop, cur.inkTop);
      if (overlap > 2) {
        issues.push({
          col,
          severity: 'warn',
          blockId: b.id,
          lineKey: cur.key,
          message: `${b.id} 第 ${i + 1} 行墨迹外沿与上一行重叠 ${overlap.toFixed(1)}px（小字 / 突起符号需更大行距）`,
        });
      }
    }
  }
  return issues;
}
