import type { ChronicleEvent, EventAnalysis, Relation, RelationAnalysis } from './types';
import { civilToOrdinal, daysInMonth, intrinsicBounds, ordinalToCivil, precisionOf, type Precision } from './dates';

/**
 * 关系图引擎。
 * 约束语义：relation "a 早于 b" 为严格早于。步长由较早事件自身的精度决定，
 * 避免把"1928 年 9 月"悄悄当成 9 月 1 日一个点：
 *   - a 只有年精度：b 最早只能是次年 1 月 1 日
 *   - a 只有月精度：b 最早只能是次月 1 日
 *   - a 有日精度：  b 最早只能是次日
 * 下界沿出边传播、上界沿入边反向传播，直到不动点；
 * 每条被收紧的边界记录是哪些关系收紧的，供界面展示"允许范围如何被收紧"。
 */

interface Adj {
  /** 出边：本事件 before -> after */
  out: { to: string; relId: string }[];
  /** 入边：other --relId--> 本事件 */
  in: { from: string; relId: string }[];
}

function buildAdjacency(events: ChronicleEvent[], relations: Relation[]): Map<string, Adj> {
  const adj = new Map<string, Adj>();
  for (const e of events) adj.set(e.id, { out: [], in: [] });
  for (const r of relations) {
    if (!adj.has(r.before) || !adj.has(r.after)) continue; // 指向已删除事件的关系忽略
    adj.get(r.before)!.out.push({ to: r.after, relId: r.id });
    adj.get(r.after)!.in.push({ from: r.before, relId: r.id });
  }
  return adj;
}

/** Tarjan 强连通分量：规模 >1 的 SCC（或自环）即有向环 */
export function findCycles(events: ChronicleEvent[], relations: Relation[]): string[][] {
  const adj = buildAdjacency(events, relations);
  let index = 0;
  const stack: string[] = [];
  const onStack = new Set<string>();
  const idx = new Map<string, number>();
  const low = new Map<string, number>();
  const cycles: string[][] = [];

  const strongConnect = (v: string): void => {
    idx.set(v, index);
    low.set(v, index);
    index++;
    stack.push(v);
    onStack.add(v);

    for (const { to } of adj.get(v)!.out) {
      if (!idx.has(to)) {
        strongConnect(to);
        low.set(v, Math.min(low.get(v)!, low.get(to)!));
      } else if (onStack.has(to)) {
        low.set(v, Math.min(low.get(v)!, idx.get(to)!));
      }
    }

    if (low.get(v) === idx.get(v)) {
      const component: string[] = [];
      let w: string;
      do {
        w = stack.pop()!;
        onStack.delete(w);
        component.push(w);
      } while (w !== v);
      const selfLoop = adj.get(v)!.out.some((e) => e.to === v);
      if (component.length > 1 || selfLoop) cycles.push(component.reverse());
    }
  };

  for (const e of events) if (!idx.has(e.id)) strongConnect(e.id);
  return cycles;
}

/** 试加一条关系后是否会产生环（用于新增关系的相容性预检） */
export function wouldCreateCycle(
  events: ChronicleEvent[],
  relations: Relation[],
  before: string,
  after: string
): boolean {
  if (before === after) return true;
  const probe: Relation = { id: '__probe__', before, after };
  const cycles = findCycles(events, [...relations, probe]);
  // 新边成环的充要条件：它的两个端点落在同一个 SCC（含自环）
  return cycles.some((c) => c.includes(before) && c.includes(after));
}

/** 找到包含某条待加入边的具体环（用于展示"相关事件链"） */
export function cycleIntroducedBy(
  events: ChronicleEvent[],
  relations: Relation[],
  before: string,
  after: string
): string[] | null {
  const probe: Relation = { id: '__probe__', before, after };
  const cycles = findCycles(events, [...relations, probe]);
  return cycles.find((c) => c.includes(before) && c.includes(after)) ?? null;
}

/** 事件自身纪年的精度；order-only 无自身精度，传播时借用对端精度 */
function intrinsicPrecision(event: ChronicleEvent): Precision | null {
  const d = event.dating;
  if (d.kind === 'exact') return precisionOf(d.date);
  if (d.kind === 'range') {
    // 范围事件的步长取较粗的一端，保证"最晚可能"的说法不被偷偷细化
    const ps: Precision[] = [precisionOf(d.start), precisionOf(d.end)];
    return ps.includes('year') ? 'year' : ps.includes('month') ? 'month' : 'day';
  }
  return null;
}

/** 序数日按给定精度向后跨一个最小粒度单位 */
function stepAfter(ord: number, precision: Precision): number {
  const c = ordinalToCivil(ord);
  if (precision === 'day') return ord + 1;
  if (precision === 'month') {
    const m = c.month === 12 ? 1 : c.month + 1;
    const y = c.month === 12 ? c.year + 1 : c.year;
    return civilToOrdinal(y, m, 1);
  }
  return civilToOrdinal(c.year + 1, 1, 1);
}

/** 序数日按给定精度向前跨一个最小粒度单位，落在该单位的最后一天 */
function stepBefore(ord: number, precision: Precision): number {
  const c = ordinalToCivil(ord);
  if (precision === 'day') return ord - 1;
  if (precision === 'month') {
    const m = c.month === 1 ? 12 : c.month - 1;
    const y = c.month === 1 ? c.year - 1 : c.year;
    return civilToOrdinal(y, m, daysInMonth(y, m));
  }
  return civilToOrdinal(c.year - 1, 12, 31);
}

export function analyzeRelations(events: ChronicleEvent[], relations: Relation[]): RelationAnalysis {
  const adj = buildAdjacency(events, relations);
  const cycles = findCycles(events, relations);
  const inCycle = new Set<string>();
  for (const c of cycles) for (const id of c) inCycle.add(id);

  const byId: Record<string, EventAnalysis> = {};
  const low = new Map<string, number | null>();
  const high = new Map<string, number | null>();
  const lowFrom = new Map<string, Set<string>>();
  const highFrom = new Map<string, Set<string>>();

  for (const e of events) {
    const b = intrinsicBounds(e.dating);
    low.set(e.id, b.low);
    high.set(e.id, b.high);
    lowFrom.set(e.id, new Set());
    highFrom.set(e.id, new Set());
    byId[e.id] = {
      id: e.id,
      intrinsicLow: b.low,
      intrinsicHigh: b.high,
      derivedLow: b.low,
      derivedHigh: b.high,
      lowFromRelations: [],
      highFromRelations: [],
      inCycle: inCycle.has(e.id),
      infeasible: false,
    };
  }

  // 环上的事件不参与传播：先后约束自相矛盾时，任何"收紧"都不可信
  const active = (id: string): boolean => !inCycle.has(id);
  const eventMap = new Map(events.map((e) => [e.id, e]));

  const rank: Record<Precision, number> = { year: 0, month: 1, day: 2 };
  const finest = (a: Precision | null, b: Precision | null): Precision | null => {
    if (!a) return b;
    if (!b) return a;
    return rank[b] > rank[a] ? b : a;
  };

  /**
   * 两条精度解析规则（order-only 节点无自身精度，沿链条借用相邻锚点的精度）：
   *  - forward：沿入边找较早锚点 —— 推下界时"跨粒度"由较早事件决定；
   *    多条入边并存时取最细粒度（最细的说法才决定最小合法跨步）。
   *  - backward：沿出边找较晚锚点 —— 压上界时同理取最细。
   */
  const precisionForward = (id: string, seen: Set<string>): Precision | null => {
    const own = intrinsicPrecision(eventMap.get(id)!);
    if (own) return own;
    if (seen.has(id)) return null;
    seen.add(id);
    let acc: Precision | null = null;
    for (const { from } of adj.get(id)?.in ?? []) {
      acc = finest(acc, precisionForward(from, seen));
    }
    return acc;
  };
  const precisionBackward = (id: string, seen: Set<string>): Precision | null => {
    const own = intrinsicPrecision(eventMap.get(id)!);
    if (own) return own;
    if (seen.has(id)) return null;
    seen.add(id);
    let acc: Precision | null = null;
    for (const { to } of adj.get(id)?.out ?? []) {
      acc = finest(acc, precisionBackward(to, seen));
    }
    return acc;
  };

  let changed = true;
  let guard = 0;
  const maxIterations = events.length * relations.length + 4;

  while (changed && guard++ < maxIterations) {
    changed = false;
    for (const r of relations) {
      if (!active(r.before) || !active(r.after)) continue;

      // low(b) >= 精度感知的(a.low 之后)
      const aLow = low.get(r.before) ?? null;
      if (aLow !== null) {
        const precision = precisionForward(r.before, new Set()) ?? 'day';
        const candidate = stepAfter(aLow, precision);
        const cur = low.get(r.after) ?? null;
        if (cur === null || candidate > cur) {
          low.set(r.after, candidate);
          const set = lowFrom.get(r.after)!;
          for (const rid of lowFrom.get(r.before)!) set.add(rid);
          set.add(r.id);
          changed = true;
        }
      }
      // high(a) <= 精度感知的(b.high 之前)，步长由较晚事件 b 的精度决定
      const bHigh = high.get(r.after) ?? null;
      if (bHigh !== null) {
        const precision = precisionBackward(r.after, new Set()) ?? 'day';
        const candidate = stepBefore(bHigh, precision);
        const cur = high.get(r.before) ?? null;
        if (cur === null || candidate < cur) {
          high.set(r.before, candidate);
          const set = highFrom.get(r.before)!;
          for (const rid of highFrom.get(r.after)!) set.add(rid);
          set.add(r.id);
          changed = true;
        }
      }
    }
  }

  for (const e of events) {
    const a = byId[e.id];
    const rawLow = low.get(e.id)!;
    const rawHigh = high.get(e.id)!;
    a.lowFromRelations = [...lowFrom.get(e.id)!];
    a.highFromRelations = [...highFrom.get(e.id)!];

    // 先按未夹紧的传播结果判定不相容：约束要求的窗口与资料固有说法对不上
    a.infeasible =
      !a.inCycle && rawLow !== null && rawHigh !== null && rawLow > rawHigh;

    // 展示用的有效范围：夹紧到事件自身固有边界内。
    // 这样确知日不会被更粗粒度的链条"推走"，但 infeasible 标记保留了矛盾信号。
    a.derivedLow = rawLow;
    a.derivedHigh = rawHigh;
    if (!a.inCycle) {
      if (a.intrinsicLow !== null) a.derivedLow = Math.max(rawLow ?? Number.NEGATIVE_INFINITY, a.intrinsicLow);
      if (a.intrinsicHigh !== null) a.derivedHigh = Math.min(rawHigh ?? Number.POSITIVE_INFINITY, a.intrinsicHigh);
    }
  }

  return { byId, cycles };
}

/** 试加一条关系后，各事件有效范围会怎样收紧（用于新增关系的预览） */
export function previewTightening(
  events: ChronicleEvent[],
  relations: Relation[],
  before: string,
  after: string
): { id: string; fromLow: number | null; fromHigh: number | null; toLow: number | null; toHigh: number | null }[] {
  const before2 = analyzeRelations(events, relations);
  const probe: Relation = { id: '__probe__', before, after };
  const after2 = analyzeRelations(events, [...relations, probe]);
  const out: { id: string; fromLow: number | null; fromHigh: number | null; toLow: number | null; toHigh: number | null }[] = [];
  for (const e of events) {
    const x = before2.byId[e.id];
    const y = after2.byId[e.id];
    if (x.derivedLow !== y.derivedLow || x.derivedHigh !== y.derivedHigh) {
      out.push({
        id: e.id,
        fromLow: x.derivedLow,
        fromHigh: x.derivedHigh,
        toLow: y.derivedLow,
        toHigh: y.derivedHigh,
      });
    }
  }
  return out;
}
