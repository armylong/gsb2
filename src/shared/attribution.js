/**
 * 归因算术（纯函数，便于单测）
 *
 * 访问按 [windowStart, endedAt] 的时间窗归档；同一文档内，条目落进覆盖它
 * 开始时间的那次访问。跨文档（docId 不同）一律不归。
 */

export function entryWindow(visit) {
  return {
    start: visit.windowStart ?? visit.startedAt,
    end: visit.endedAt ?? Infinity,
  };
}

export function containsTime(visit, absTime) {
  const { start, end } = entryWindow(visit);
  return absTime >= start && absTime <= end;
}

/** 选覆盖 absTime 的访问；同文档内取最晚开始的那个 */
export function selectVisitForTime(visits, absTime, docId = null) {
  let best = null;
  for (const visit of visits) {
    if (docId && visit.docId !== docId) continue;
    if (!containsTime(visit, absTime)) continue;
    if (!best || (visit.windowStart ?? visit.startedAt) > (best.windowStart ?? best.startedAt)) {
      best = visit;
    }
  }
  return best;
}

/** 访问时间窗内的条目（按 startTime 过滤），用于展示与导出 */
export function entriesWithinVisit(visit, list, key = 'startTime') {
  const { start, end } = entryWindow(visit);
  return (list || []).filter((item) => {
    const t = item[key];
    return typeof t === 'number' && t >= start && t <= end;
  });
}

/** 跨文档检查：条目的绝对时间属于哪个文档？用于核验“没串页” */
export function describeAttribution(visits, absTime, docId = null) {
  const match = selectVisitForTime(visits, absTime, docId);
  return {
    visitId: match?.visitId ?? null,
    docId: match?.docId ?? null,
    matched: Boolean(match),
  };
}
