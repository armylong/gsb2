import { isBreak, type HandoutDoc } from '../model';
import { gapBeforeBlock, type Geometry } from './geometry';

/** 某个换行片段上的脚注引用实例（同一个 noteId 可出现多次）。 */
export interface CiteRef {
  noteId: string;
  /** 全局唯一的引用实例 key，用于点击定位到具体上标。 */
  instanceKey: string;
}

/** 一行的实测几何（坐标相对于块根元素的边框盒顶部）。 */
export interface LineInfo {
  top: number;
  bottom: number;
  height: number;
  cites: CiteRef[];
}

/** 一个块在当前纸张/字号下的真实测量结果。 */
export interface BlockMetric {
  id: string;
  type: 'h1' | 'h2' | 'p' | 'example';
  /** 块根元素的完整外高（含例题边框/内边距）。 */
  rootH: number;
  lines: LineInfo[];
}

export interface Metrics {
  blocks: Record<string, BlockMetric>;
  /** 每条脚注定义在脚注字号/内容宽度下的实测高度。 */
  noteH: Record<string, number>;
}

/** 页面上的一个块片段：整块或跨页切片（行区间 [start, end]）。 */
export interface Seg {
  blockId: string;
  start: number;
  end: number;
  /** 片段前的显式间距（页首片段为 0）。 */
  gapBefore: number;
  /** 切片上方是否有“接上页”提示。 */
  contBefore: boolean;
  /** 切片下方是否有“下页继续”提示。 */
  contAfter: boolean;
  /** 整块保留的短例题（原子放置）。 */
  atomicWhole: boolean;
}

export interface PageFootnote {
  noteId: string;
  /** 全局文档编号（按首次引用顺序）。 */
  number: number;
  height: number;
  /** 本页第一次引用该注释的实例，用于脚注条目点击回跳。 */
  instanceKey: string;
  blockId: string;
}

export interface PageLayout {
  index: number;
  segs: Seg[];
  footnotes: PageFootnote[];
  /** 正文片段实际占用高度（含间距与续读提示）。 */
  bodyH: number;
  /** 脚注区自身高度（分隔线 + 条目 + 间距）。 */
  footChromeH: number;
  /** 正文与脚注之间保留的最小间距（有脚注时）。 */
  fnTopGap: number;
  /** 打包核算的总高度。 */
  totalH: number;
  /** 若本页由手动分页标记结束，记录标记 id。 */
  breakId?: string;
  firstBlockId?: string;
  lastBlockId?: string;
}

export interface Layout {
  pages: PageLayout[];
  noteOrder: string[];
  noteNumber: Record<string, number>;
  geometry: Geometry;
}

interface Cursor {
  itemIdx: number;
  lineIdx: number;
}

type PageSolve =
  | { kind: 'page'; page: PageLayout; next: Cursor }
  | { kind: 'break-only'; nextItem: number }
  | { kind: 'end' };

/** 纯切片窗口高度（不含前后续读提示），与渲染端 clip-window 完全对应。 */
export function clipWindowH(m: BlockMetric, s: Seg): number {
  const L = m.lines;
  const last = L.length - 1;
  if (s.start === 0 && s.end === last) return m.rootH;
  if (s.start === 0) return L[s.end].bottom; // 含块顶部边框/内边距
  if (s.end === last) return m.rootH - L[s.start].top; // 含块底部边框/内边距
  return L[s.end].bottom - L[s.start].top;
}

/** 一个片段在页面流中占用的总高度（前间距 + 切片 + 续读提示）。 */
export function segCost(m: BlockMetric, s: Seg, g: Geometry): number {
  return (
    s.gapBefore +
    clipWindowH(m, s) +
    (s.contBefore ? g.hintH : 0) +
    (s.contAfter ? g.hintH : 0)
  );
}

interface EvalResult {
  bodyH: number;
  footChromeH: number;
  fnTopGap: number;
  total: number;
  footnotes: PageFootnote[];
}

/** 统计片段覆盖行内的脚注（同页同注释只保留一份，按首次引用排序）并核算高度。 */
function evaluate(
  segs: Seg[],
  metrics: Metrics,
  g: Geometry,
  noteNumber: Record<string, number>,
): EvalResult {
  let bodyH = 0;
  const seen = new Set<string>();
  const footnotes: PageFootnote[] = [];
  for (const s of segs) {
    const m = metrics.blocks[s.blockId];
    if (!m) continue;
    bodyH += segCost(m, s, g);
    for (let li = s.start; li <= s.end && li < m.lines.length; li++) {
      for (const c of m.lines[li].cites) {
        if (seen.has(c.noteId)) continue;
        seen.add(c.noteId);
        footnotes.push({
          noteId: c.noteId,
          number: noteNumber[c.noteId] ?? 0,
          height: metrics.noteH[c.noteId] ?? 0,
          instanceKey: c.instanceKey,
          blockId: s.blockId,
        });
      }
    }
  }
  let footChromeH = 0;
  footnotes.forEach((f, i) => {
    footChromeH += f.height;
    if (i < footnotes.length - 1) footChromeH += g.fnEntryGap;
  });
  if (footnotes.length > 0) footChromeH += 1 + g.fnRuleGap; // 分隔线 + 线后间隙
  const fnTopGap = footnotes.length > 0 ? g.fnTopGap : 0;
  return { bodyH, footChromeH, fnTopGap, total: bodyH + fnTopGap + footChromeH, footnotes };
}

/**
 * 排一页：增量地把块/行加入当前页，每加入一个单位都用
 * “正文高度 + 本页已出现脚注的真实高度”核算，代价随前缀单调，
 * 第一个放不下的单位即作为下一页起点 —— 脚注被挤走时其预留空间同步消失，
 * 不会留下旧编号空位。
 */
function buildPage(
  doc: HandoutDoc,
  metrics: Metrics,
  g: Geometry,
  noteNumber: Record<string, number>,
  start: Cursor,
): PageSolve {
  const H = g.contentH + 0.5;
  const items = doc.items;
  const segs: Seg[] = [];
  let itemIdx = start.itemIdx;
  let lineIdx = start.lineIdx;

  const finish = (next: Cursor, breakId?: string): PageSolve => {
    if (segs.length === 0) {
      // 空页撞上标记：消费标记即可，绝不产出整张白页。
      if (breakId) return { kind: 'break-only', nextItem: next.itemIdx };
      return { kind: 'end' };
    }
    const ev = evaluate(segs, metrics, g, noteNumber);
    const lastSeg = segs[segs.length - 1];
    const page: PageLayout = {
      index: 0,
      segs,
      footnotes: ev.footnotes,
      bodyH: ev.bodyH,
      footChromeH: ev.footChromeH,
      fnTopGap: ev.fnTopGap,
      totalH: ev.total,
      breakId,
      firstBlockId: segs[0].blockId,
      lastBlockId: lastSeg.blockId,
    };
    return { kind: 'page', page, next };
  };

  while (itemIdx < items.length) {
    const item = items[itemIdx];

    if (isBreak(item)) {
      if (segs.length === 0) {
        // 文档开头 / 连续标记 / 自然换页后的标记：直接消费，不产生空白页。
        return { kind: 'break-only', nextItem: itemIdx + 1 };
      }
      return finish({ itemIdx: itemIdx + 1, lineIdx: 0 }, item.id);
    }

    const b = item;
    const m = metrics.blocks[b.id];
    if (!m || m.lines.length === 0) {
      itemIdx += 1;
      lineIdx = 0;
      continue;
    }

    const atBlockStart = lineIdx === 0;
    const pageEmpty = segs.length === 0;

    // 约束 1：标题至少和后面一小段正文（2 行；短段整段）同页。
    if (atBlockStart && (b.type === 'h1' || b.type === 'h2')) {
      const trial: Seg[] = [
        ...segs,
        {
          blockId: b.id,
          start: 0,
          end: m.lines.length - 1,
          gapBefore: pageEmpty ? 0 : gapBeforeBlock(b.type, g),
          contBefore: false,
          contAfter: false,
          atomicWhole: false,
        },
      ];
      const nextItem = items[itemIdx + 1];
      if (nextItem && !isBreak(nextItem) && nextItem.type === 'p') {
        const nm = metrics.blocks[nextItem.id];
        if (nm && nm.lines.length > 0) {
          const k = Math.min(2, nm.lines.length);
          trial.push({
            blockId: nextItem.id,
            start: 0,
            end: k - 1,
            gapBefore: gapBeforeBlock('p', g),
            contBefore: false,
            contAfter: k - 1 < nm.lines.length - 1,
            atomicWhole: false,
          });
        }
      }
      if (evaluate(trial, metrics, g, noteNumber).total > H) {
        // 标题+最小跟随放不下：本页止于当前前缀，标题整体移到下页。
        return finish({ itemIdx, lineIdx: 0 });
      }
    }

    // 约束 2：需要整块保留的短例题，空间不够时整块挪走；
    // 若整块高度超过整页内容区（或连同脚注在空页都放不下），退化为逐行拆分。
    if (
      atBlockStart &&
      b.type === 'example' &&
      b.example?.keepTogether &&
      m.rootH <= g.contentH
    ) {
      const whole: Seg = {
        blockId: b.id,
        start: 0,
        end: m.lines.length - 1,
        gapBefore: pageEmpty ? 0 : gapBeforeBlock('example', g),
        contBefore: false,
        contAfter: false,
        atomicWhole: true,
      };
      if (evaluate([...segs, whole], metrics, g, noteNumber).total <= H) {
        segs.push(whole);
        itemIdx += 1;
        lineIdx = 0;
        continue;
      }
      if (!pageEmpty) {
        return finish({ itemIdx, lineIdx: 0 });
      }
      // 空页仍放不下：落入逐行拆分。
    }

    // 行级放置：普通段落、标题、可拆例题，或从上页续来的切片。
    let seg = segs[segs.length - 1];
    if (!seg || seg.blockId !== b.id) {
      seg = {
        blockId: b.id,
        start: lineIdx,
        end: lineIdx,
        gapBefore: pageEmpty ? 0 : gapBeforeBlock(b.type, g),
        contBefore: lineIdx > 0,
        contAfter: false,
        atomicWhole: false,
      };
      segs.push(seg);
    }

    let j = lineIdx;
    while (j < m.lines.length) {
      seg.end = j;
      seg.contAfter = j < m.lines.length - 1;
      if (evaluate(segs, metrics, g, noteNumber).total > H) {
        // 第 j 行（连同其新引入的脚注）放不下：回退，j 留待下一页。
        seg.end = j - 1;
        if (seg.end < seg.start) {
          segs.pop();
          if (segs.length === 0) {
            // 理论上不会发生（单行+脚注远小于一页）；兜底强制接受以保证推进。
            seg.end = j;
            seg.contAfter = j < m.lines.length - 1;
            segs.push(seg);
            return finish({ itemIdx, lineIdx: j + 1 });
          }
        } else {
          seg.contAfter = seg.end < m.lines.length - 1;
        }
        return finish({ itemIdx, lineIdx: j });
      }
      j += 1;
    }

    seg.end = m.lines.length - 1;
    seg.contAfter = false;
    itemIdx += 1;
    lineIdx = 0;
  }

  return finish({ itemIdx, lineIdx: 0 });
}

export function paginate(
  doc: HandoutDoc,
  metrics: Metrics,
  g: Geometry,
  noteOrder: string[],
): Layout {
  const noteNumber: Record<string, number> = {};
  noteOrder.forEach((id, i) => {
    noteNumber[id] = i + 1;
  });

  const pages: PageLayout[] = [];
  let cursor: Cursor = { itemIdx: 0, lineIdx: 0 };
  let guard = 0;

  while (cursor.itemIdx < doc.items.length && guard < 10000) {
    guard += 1;
    const solved = buildPage(doc, metrics, g, noteNumber, cursor);
    if (solved.kind === 'end') break;
    if (solved.kind === 'break-only') {
      cursor = { itemIdx: solved.nextItem, lineIdx: 0 };
      continue;
    }
    solved.page.index = pages.length;
    pages.push(solved.page);
    cursor = solved.next;
  }

  return { pages, noteOrder, noteNumber, geometry: g };
}
