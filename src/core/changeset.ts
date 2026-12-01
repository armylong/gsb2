import type { ChronicleEvent, ChronicleState, Dating, EventCitation, Source } from './types';
import { analyzeRelations } from './graph';
import { intrinsicBounds } from './dates';

/**
 * 资料编辑影响分析。
 * 一份资料可以同时提到多个事件；保存编辑前把该资料给出的全部新纪年
 * 一次性代入关系图（这样才能发现多个改动叠加后的连锁冲突），再逐个
 * 输出「原始有效范围 -> 新有效范围」，并分成三类：
 *   apply    —— 可直接套用的新纪年
 *   locked   —— 事件已手工确认，不直接覆盖，只提示差异
 *   conflict —— 新纪年与现有关系不相容（环、上下界颠倒、落在约束窗口外），单独处理
 */

export interface AffectedChange {
  eventId: string;
  citation: EventCitation | undefined;
  oldDating: Dating;
  newDating: Dating | undefined;
  oldLow: number | null;
  oldHigh: number | null;
  newLow: number | null;
  newHigh: number | null;
  /** 有效范围是否真的发生了变化 */
  rangeChanged: boolean;
  confirmed: boolean;
  conflict: boolean;
  conflictReason?: string;
}

export interface SourceEditPreview {
  changes: AffectedChange[];
  apply: AffectedChange[];
  locked: AffectedChange[];
  conflict: AffectedChange[];
}

function cloneEvents(events: ChronicleEvent[]): ChronicleEvent[] {
  return events.map((e) => ({ ...e, dating: structuredClone(e.dating) }));
}

/** 在不提交的前提下，把多组新纪年一起套用到事件上，重新分析关系图 */
function analyzeWith(
  state: ChronicleState,
  overrides: Map<string, Dating>
): ReturnType<typeof analyzeRelations> {
  const events = cloneEvents(state.events).map((e) =>
    overrides.has(e.id) ? { ...e, dating: overrides.get(e.id)! } : e
  );
  return analyzeRelations(events, state.relations);
}

export function previewSourceEdit(state: ChronicleState, editedSource: Source): SourceEditPreview {
  const baseline = analyzeRelations(state.events, state.relations);

  // 受影响事件 = 旧资料引用过的 ∪ 新资料引用到的（新建资料时旧集合为空）
  const oldSource = state.sources.find((s) => s.id === editedSource.id);
  const affectedIds = new Set<string>([
    ...(oldSource?.citations.map((c) => c.eventId) ?? []),
    ...editedSource.citations.map((c) => c.eventId),
  ]);
  if (affectedIds.size === 0) {
    return { changes: [], apply: [], locked: [], conflict: [] };
  }

  // 该资料给出的全部日期说法一次性代入，保证连锁冲突可见
  const overrides = new Map<string, Dating>();
  for (const c of editedSource.citations) {
    if (c.dating) overrides.set(c.eventId, structuredClone(c.dating));
  }
  const trial = analyzeWith(state, overrides);
  const changes: AffectedChange[] = [];

  // 连锁冲突可能落在本资料没有直接引用的节点上：
  // 只报告本次编辑"新引入"的不可行/环节点（基线里已存在的矛盾不算这次编辑的账）
  const globalConflictIds = new Set(
    state.events
      .map((e) => e.id)
      .filter((id) => {
        const before = baseline.byId[id];
        const after = trial.byId[id];
        if (!after) return false;
        const becameInfeasible = after.infeasible && !before.infeasible;
        const becameCyclic = after.inCycle && !before.inCycle;
        return becameInfeasible || becameCyclic;
      })
  );

  for (const eventId of affectedIds) {
    const event = state.events.find((e) => e.id === eventId);
    if (!event) continue;
    const citation = editedSource.citations.find((c) => c.eventId === eventId);
    const oldAnalysis = baseline.byId[eventId];
    const newDating = citation?.dating;
    const node = trial.byId[eventId];
    const chainConflict = globalConflictIds.has(eventId);

    // 资料只提到先后、没给日期：不改变事件纪年，但保留连锁冲突标记
    if (!newDating) {
      changes.push({
        eventId,
        citation,
        oldDating: structuredClone(event.dating),
        newDating: undefined,
        oldLow: oldAnalysis.derivedLow,
        oldHigh: oldAnalysis.derivedHigh,
        newLow: node.derivedLow,
        newHigh: node.derivedHigh,
        rangeChanged:
          oldAnalysis.derivedLow !== node.derivedLow ||
          oldAnalysis.derivedHigh !== node.derivedHigh,
        confirmed: event.confirmed,
        conflict: chainConflict,
        conflictReason: chainConflict
          ? node.inCycle
            ? '本资料的改动经关系链传导后形成循环'
            : '本资料的改动经关系链传导后，该事件允许范围上下界颠倒'
          : undefined,
      });
      continue;
    }

    const ownBounds = intrinsicBounds(newDating);
    const outsideWindow =
      (ownBounds.low !== null &&
        node.derivedHigh !== null &&
        ownBounds.low > node.derivedHigh) ||
      (ownBounds.high !== null &&
        node.derivedLow !== null &&
        ownBounds.high < node.derivedLow);
    const conflict = node.inCycle || node.infeasible || outsideWindow || chainConflict;

    changes.push({
      eventId,
      citation,
      oldDating: structuredClone(event.dating),
      newDating: structuredClone(newDating),
      oldLow: oldAnalysis.derivedLow,
      oldHigh: oldAnalysis.derivedHigh,
      newLow: node.derivedLow,
      newHigh: node.derivedHigh,
      rangeChanged:
        oldAnalysis.derivedLow !== node.derivedLow ||
        oldAnalysis.derivedHigh !== node.derivedHigh,
      confirmed: event.confirmed,
      conflict,
      conflictReason: node.inCycle
        ? '与现有先后关系形成循环'
        : node.infeasible || chainConflict
          ? '新日期（或本资料的多处改动叠加）使该事件允许范围上下界颠倒'
          : outsideWindow
            ? '新日期落在关系约束允许的范围之外'
            : undefined,
    });
  }

  // 追加：受连锁影响、且本资料完全没有引用到的事件
  for (const eventId of globalConflictIds) {
    if (affectedIds.has(eventId)) continue;
    const event = state.events.find((e) => e.id === eventId);
    if (!event) continue;
    const oldAnalysis = baseline.byId[eventId];
    const node = trial.byId[eventId];
    changes.push({
      eventId,
      citation: undefined,
      oldDating: structuredClone(event.dating),
      newDating: undefined,
      oldLow: oldAnalysis.derivedLow,
      oldHigh: oldAnalysis.derivedHigh,
      newLow: node.derivedLow,
      newHigh: node.derivedHigh,
      rangeChanged:
        oldAnalysis.derivedLow !== node.derivedLow ||
        oldAnalysis.derivedHigh !== node.derivedHigh,
      confirmed: event.confirmed,
      conflict: true,
      conflictReason: node.inCycle
        ? '本资料的改动经关系链传导后形成循环'
        : '本资料的改动经关系链传导后，该事件允许范围上下界颠倒',
    });
  }

  return {
    changes,
    apply: changes.filter((c) => !c.confirmed && !c.conflict && c.newDating),
    locked: changes.filter((c) => c.confirmed && !c.conflict && c.newDating),
    conflict: changes.filter((c) => c.conflict),
  };
}

/** 按用户在预览面板里的勾选结果提交资料编辑（支持新建资料） */
export function applySourceEdit(
  state: ChronicleState,
  editedSource: Source,
  acceptedEventIds: Set<string>
): ChronicleState {
  const exists = state.sources.some((s) => s.id === editedSource.id);
  const sources = exists
    ? state.sources.map((s) => (s.id === editedSource.id ? structuredClone(editedSource) : s))
    : [...state.sources, structuredClone(editedSource)];
  const events = state.events.map((e) => {
    const citation = editedSource.citations.find((c) => c.eventId === e.id);
    if (citation?.dating && acceptedEventIds.has(e.id) && !e.confirmed) {
      const nextSourceIds = e.sourceIds.includes(editedSource.id)
        ? e.sourceIds
        : [...e.sourceIds, editedSource.id];
      return { ...e, dating: structuredClone(citation.dating), sourceIds: nextSourceIds };
    }
    return e;
  });
  return { ...state, sources, events };
}
