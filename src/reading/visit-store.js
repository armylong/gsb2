/**
 * 访问归档（visit store）
 *
 * 一个“访问” = 一个 visitId，绑定一个文档实例（docId = performance.timeOrigin）。
 *
 * 归因规则：
 *  - 每条条目（资源 / LCP / 版面挪动 / Event Timing / 长任务）按它开始发生的时间，
 *    落进时间窗覆盖它的访问，而不是落进回调执行时的“当前访问”。
 *  - 键入帧探针在 keydown 时就记下当时的访问编号，帧回调再按这个时间去归档。
 *  - 软切页会结束当前访问并立刻开新访问，因此切页前发起的慢请求仍归旧访问，
 *    切页后才发生的键入归新访问。
 *  - 硬导航的旧文档由 pagehide 收尾；新文档只处理自己 docId 的条目。
 */
import {
  uuid,
  nowAbs,
  entryAbs,
  capPush,
  toPlain,
  storageGet,
  storageSet,
} from '../shared/util.js';
import { selectVisitForTime } from '../shared/attribution.js';

export const ARCHIVE_KEY = 'manual-ledger:v1:archive';
export const SESSION_KEY = 'manual-ledger:v1:session';
export const SEQ_KEY = 'manual-ledger:v1:seq';

const MAX_VISITS = 40;
export const CAP = {
  resources: 48,
  shifts: 60,
  keyboardEvents: 90,
  typingProbes: 90,
  interactions: 60,
};

const INTERACTION_EVENT_NAMES = new Set([
  'keydown',
  'keyup',
  'input',
  'pointerdown',
  'pointerup',
  'click',
]);

const KEYBOARD_EVENT_NAMES = new Set(['keydown', 'keyup', 'input']);

function newSessionId() {
  const existing = storageGet(SESSION_KEY);
  if (existing) return existing;
  const id = uuid();
  storageSet(SESSION_KEY, id);
  return id;
}

function nextSeq() {
  const raw = Number(storageGet(SEQ_KEY) || 0);
  const next = Number.isFinite(raw) ? raw + 1 : 1;
  storageSet(SEQ_KEY, String(next));
  return next;
}

function loadArchive(sessionId) {
  const raw = storageGet(ARCHIVE_KEY);
  if (!raw) return { sessionId, visits: [] };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || parsed.sessionId !== sessionId || !Array.isArray(parsed.visits)) {
      return { sessionId, visits: [] };
    }
    return parsed;
  } catch {
    return { sessionId, visits: [] };
  }
}

export const SESSION_ID = newSessionId();
export const DOC_ID = `doc-${Math.round(performance.timeOrigin)}`;
export const DOC_TIME_ORIGIN = performance.timeOrigin;

const loaded = loadArchive(SESSION_ID);

export const state = {
  sessionId: SESSION_ID,
  docId: DOC_ID,
  timeOrigin: DOC_TIME_ORIGIN,
  visits: loaded.visits,
  visitsById: new Map(),
  currentVisitId: null,
  listeners: new Set(),
  persistTimer: null,
  notifyTimer: null,
  resourceOwners: [],
};

/* ---------- 持久化与通知（节流；键入路径上不反复序列化整份归档） ---------- */

function persistNow() {
  storageSet(
    ARCHIVE_KEY,
    JSON.stringify({
      sessionId: state.sessionId,
      visits: state.visits.slice(-MAX_VISITS),
      savedAt: nowAbs(),
    }),
  );
}

export function schedulePersist(delay = 400) {
  if (state.persistTimer != null) return;
  state.persistTimer = setTimeout(() => {
    state.persistTimer = null;
    persistNow();
  }, delay);
}

export function flushNow() {
  if (state.persistTimer != null) {
    clearTimeout(state.persistTimer);
    state.persistTimer = null;
  }
  persistNow();
}

function scheduleNotify() {
  if (state.notifyTimer != null) return;
  state.notifyTimer = setTimeout(() => {
    state.notifyTimer = null;
    for (const listener of state.listeners) {
      try {
        listener();
      } catch {
        /* 订阅方异常不打断采集 */
      }
    }
  }, 300);
}

export function onChange(listener) {
  state.listeners.add(listener);
  return () => state.listeners.delete(listener);
}

/* ---------- 读取 ---------- */

function lastEntryTime(visit) {
  let max = visit.windowStart;
  const scan = (list, key = 'startTime') => {
    for (const item of list || []) {
      if (typeof item[key] === 'number' && item[key] > max) max = item[key];
    }
  };
  const buckets = visit.entries || {};
  scan(buckets.lcp);
  scan(buckets.layoutShift);
  scan(buckets.keyboard);
  scan(buckets.interactions);
  scan(buckets.resources);
  scan(visit.typingProbes, 'keydownAt');
  return max;
}

/* 旧文档没有 pagehide（崩溃 / 进程被杀）时，用最后一条数据时间收尾，
   避免它无限延伸、把新文档的条目也吞进旧访问 */
let reconciled = false;
for (const visit of state.visits) {
  state.visitsById.set(visit.visitId, visit);
  if (visit.docId !== DOC_ID && visit.endedAt == null) {
    visit.endedAt = lastEntryTime(visit);
    visit.endedAtPerf = visit.endedAt - visit.docTimeOrigin;
    visit.endedReason = 'inferred:document-ended-without-pagehide';
    visit.inferredEnd = true;
    reconciled = true;
  }
}
if (reconciled) persistNow();

export function getSessionId() {
  return state.sessionId;
}

export function getDocId() {
  return state.docId;
}

export function getCurrentVisitId() {
  return state.currentVisitId;
}

export function getVisit(visitId) {
  return state.visitsById.get(visitId) ?? null;
}

export function getCurrentVisit() {
  return getVisit(state.currentVisitId);
}

function mergeFromArchive() {
  const stored = loadArchive(state.sessionId);
  if (!stored.visits.length) return;
  const byId = new Map();
  for (const visit of stored.visits) byId.set(visit.visitId, visit);
  for (const visit of state.visits) byId.set(visit.visitId, visit);
  const merged = [...byId.values()].sort((a, b) => a.seq - b.seq);
  for (const visit of merged) {
    if (visit.docId === DOC_ID || visit.endedAt != null) continue;
    /* 其他文档没有正常收尾（崩溃/被杀进程）：用最后一条数据收尾，
       避免它的时间窗无限延伸，也避免面板显示一个永远在进行的访问 */
    visit.endedAt = lastEntryTime(visit);
    visit.endedAtPerf = visit.endedAt - visit.docTimeOrigin;
    visit.endedReason = 'inferred:document-ended-without-pagehide';
    visit.inferredEnd = true;
  }
  state.visits = merged.slice(-MAX_VISITS);
  state.visitsById = new Map(state.visits.map((v) => [v.visitId, v]));
}

/** 读到其他文档写入的访问（硬导航回来 / BFCache 恢复 / 打开面板时） */
export function syncArchive() {
  mergeFromArchive();
  return state.visits;
}

export function getVisits() {
  return state.visits;
}

/* ---------- 生命周期 ---------- */

export function createVisit(kind, extra = {}) {
  const seq = nextSeq();
  const startedAt = nowAbs();
  const visit = {
    visitId: `${state.sessionId.slice(0, 8)}-v${seq}`,
    seq,
    sessionId: state.sessionId,
    docId: state.docId,
    docTimeOrigin: state.timeOrigin,
    kind,
    url: location.href,
    path: extra.path ?? location.pathname,
    search: extra.search ?? location.search,
    title: extra.title ?? document.title,
    /* 条目归因时间窗的起点：文档级访问从文档开始算起，
       软切页访问从切页那一刻算起 */
    windowStart: extra.entryWindowStart ?? startedAt,
    startedAt,
    startedAtPerf: performance.now(),
    endedAt: null,
    endedAtPerf: null,
    endedReason: null,
    nav: null,
    entries: {
      lcp: [],
      layoutShift: [],
      keyboard: [],
      interactions: [],
      resources: [],
    },
    typingProbes: [],
  };
  state.visits.push(visit);
  state.visitsById.set(visit.visitId, visit);
  state.currentVisitId = visit.visitId;
  persistNow();
  scheduleNotify();
  return visit;
}

export function endVisit(visitId, reason, endedPerf) {
  const visit = getVisit(visitId);
  if (!visit || visit.endedAt != null) return visit;
  const perfAt = endedPerf ?? performance.now();
  visit.endedAtPerf = perfAt;
  visit.endedAt = state.timeOrigin + perfAt;
  visit.endedReason = reason;
  schedulePersist(0);
  scheduleNotify();
  return visit;
}

export function endCurrentVisit(reason, endedPerf) {
  return endVisit(state.currentVisitId, reason, endedPerf);
}

/** 软切页 / 同文档前进后退 / BFCache 恢复：结束当前访问并立刻开新编号 */
export function beginVisit(kind, extra = {}) {
  if (state.currentVisitId) endCurrentVisit(extra.endReason ?? 'visit-switch');
  return createVisit(kind, extra);
}

/* ---------- 归因 ---------- */

export function findVisitAt(absTime, docId = null) {
  return selectVisitForTime(state.visits, absTime, docId);
}

/** 条目按“产生它的访问”归档：同一文档内的时间窗，而不是回调时的 current */
export function targetVisitFor(absTime) {
  return findVisitAt(absTime, state.docId) ?? getCurrentVisit();
}

/* 记录“哪个访问发起了哪个资源”，用于识别上一访问晚到的 LCP 候选。
   同一 URL 可能有多次请求，按时间找 startTime 不晚于 LCP 的最近一次。 */
export function rememberResourceOwner(url, startTime, visitId) {
  if (!url) return;
  capPush(state.resourceOwners, { url, startTime, visitId }, 200);
}

function ownerVisitForUrl(url, lcpAbsTime) {
  if (!url) return null;
  let owner = null;
  for (const item of state.resourceOwners) {
    if (item.url !== url) continue;
    if (item.startTime > lcpAbsTime) continue;
    if (!owner || item.startTime > owner.startTime) owner = item;
  }
  if (owner) {
    const visit = getVisit(owner.visitId);
    if (visit) return visit;
  }
  /* 同一文档被多次软切页时，资源条目也可能已经落盘/在归档里 */
  let fallback = null;
  for (const visit of state.visits) {
    for (const res of visit.entries.resources || []) {
      if (res.name !== url) continue;
      if (res.startTime > lcpAbsTime) continue;
      if (!fallback || res.startTime > fallback.startTime) {
        fallback = { startTime: res.startTime, visit };
      }
    }
  }
  return fallback?.visit ?? null;
}

/* ---------- 采集入口 ---------- */

function describeElement(el) {
  if (!el) return null;
  return {
    tag: el.tagName ? el.tagName.toLowerCase() : 'node',
    id: el.id || null,
    className: String(el.className || '').slice(0, 80),
    text: (el.textContent || '').trim().replace(/\s+/g, ' ').slice(0, 60),
  };
}

export function recordNavigation(nav) {
  const visit = getCurrentVisit();
  if (!visit) return;
  visit.nav = nav ? toPlain(nav) : null;
  schedulePersist(0);
  scheduleNotify();
}

export function recordEntry(entry) {
  switch (entry.entryType) {
    case 'largest-contentful-paint': {
      const at = entryAbs(entry);
      const timeVisit = targetVisitFor(at);
      const owner = ownerVisitForUrl(entry.url, at);
      /* 上一访问发起、本访问才绘制的图片：LCP 归发起它的访问，
         不让“晚到的首图”记到新访问头上。之后若该访问已结束，
         也不再回填，由快照按窗口过滤。 */
      const visit = owner && owner.docId === state.docId ? owner : timeVisit;
      if (!visit) return;
      if (owner) visit.lcpOwnerUrl = entry.url || visit.lcpOwnerUrl;
      capPush(
        visit.entries.lcp,
        {
          startTime: at,
          loadTime: entry.loadTime ?? null,
          renderTime: entry.renderTime || entry.startTime || null,
          size: entry.size ?? null,
          url: entry.url || null,
          element: entry.element ? describeElement(entry.element) : null,
          deferredFromOtherVisit: Boolean(owner && owner !== timeVisit),
          ownerVisitId: owner?.visitId ?? null,
        },
        CAP.resources,
      );
      break;
    }
    case 'layout-shift': {
      if (entry.hadRecentInput) return;
      const visit = targetVisitFor(entryAbs(entry));
      if (!visit) return;
      capPush(
        visit.entries.layoutShift,
        {
          startTime: entryAbs(entry),
          value: entry.value,
          sources: (entry.sources || []).slice(0, 5).map((s) => ({
            node: s.node ? describeElement(s.node) : null,
            previousRect: s.previousRect ? toPlain(s.previousRect) : null,
            currentRect: s.currentRect ? toPlain(s.currentRect) : null,
          })),
        },
        CAP.shifts,
      );
      break;
    }
    case 'event': {
      if (!INTERACTION_EVENT_NAMES.has(entry.name)) return;
      const visit = targetVisitFor(entryAbs(entry));
      if (!visit) return;
      capPush(
        visit.entries.interactions,
        {
          startTime: entryAbs(entry),
          name: entry.name,
          duration: entry.duration,
          interactionId: entry.interactionId || 0,
          processingStart: entry.processingStart ?? null,
          delay:
            entry.processingStart != null
              ? entry.processingStart - entry.startTime
              : null,
          keyboard: KEYBOARD_EVENT_NAMES.has(entry.name),
          longTask: false,
        },
        CAP.interactions,
      );
      break;
    }
    case 'longtask': {
      const visit = targetVisitFor(entryAbs(entry));
      if (!visit) return;
      capPush(
        visit.entries.interactions,
        {
          startTime: entryAbs(entry),
          name: entry.name || 'longtask',
          duration: entry.duration,
          interactionId: 0,
          keyboard: false,
          longTask: true,
        },
        CAP.interactions,
      );
      break;
    }
    case 'resource': {
      /* 按发起时间归旧访问：上一访问发起、本访问才完成的请求不算到本访问 */
      const at = entryAbs(entry);
      const visit = targetVisitFor(at);
      if (!visit) return;
      rememberResourceOwner(entry.name, at, visit.visitId);
      capPush(
        visit.entries.resources,
        {
          startTime: entryAbs(entry),
          name: entry.name,
          initiatorType: entry.initiatorType,
          duration: entry.duration,
          transferSize: entry.transferSize,
          encodedBodySize: entry.encodedBodySize,
          decodedBodySize: entry.decodedBodySize,
          responseStart: entry.responseStart,
        },
        CAP.resources,
      );
      break;
    }
    default:
      return;
  }
  schedulePersist();
  scheduleNotify();
}

export function noteKeyDown(absTime) {
  const visit = getCurrentVisit();
  if (!visit) return null;
  capPush(
    visit.entries.keyboard,
    { startTime: absTime, kind: 'keydown' },
    CAP.keyboardEvents,
  );
  schedulePersist();
  scheduleNotify();
  return visit.visitId;
}

export function noteKeyUp(absTime) {
  const visit = getCurrentVisit();
  if (!visit) return;
  capPush(
    visit.entries.keyboard,
    { startTime: absTime, kind: 'keyup' },
    CAP.keyboardEvents,
  );
  schedulePersist();
  scheduleNotify();
}

export function recordTypingProbe(probe) {
  const visit = targetVisitFor(probe.keydownAt);
  if (!visit) return;
  capPush(visit.typingProbes, toPlain(probe), CAP.typingProbes);
  schedulePersist();
  scheduleNotify();
}
