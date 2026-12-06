// ============================================================
// 核心逻辑：水位插值与通航检查、行程搜索（Dijkstra）、
// 已选行程复核（停航/推迟后从哪一班开始断）、文本导出。
// ============================================================

import {
  ROUTES, ROUTE_BY_ID, STOP_BY_ID, fmt,
  type Route, type WaterPoint,
} from './data';

export interface Leg {
  routeId: string;
  from: string;
  to: string;
  dep: number; // 开船（分钟）
  arr: number; // 靠岸（分钟，已含推迟）
}

export interface Itinerary {
  legs: Leg[];
  arrival: number;   // 最终靠岸时间
  transfers: number; // 换乘次数
}

export interface Query {
  origin: string;
  dest: string;
  earliest: number;
  mode: 'fastest' | 'fewest';
}

export interface Disruptions {
  cancelled: Record<string, boolean>; // sailingKey -> true
  delays: Record<string, number>;     // sailingKey -> 推迟靠岸分钟
}

export const EMPTY_DISRUPTIONS: Disruptions = { cancelled: {}, delays: {} };

export function sailingKey(routeId: string, dep: number): string {
  return `${routeId}#${dep}`;
}

// ---------------- 水位 ----------------

/** 分段线性插值，端点之外取端点值 */
export function levelAt(water: WaterPoint[], t: number): number {
  if (water.length === 0) return 0;
  const pts = [...water].sort((a, b) => a.t - b.t);
  if (t <= pts[0].t) return pts[0].level;
  if (t >= pts[pts.length - 1].t) return pts[pts.length - 1].level;
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i], b = pts[i + 1];
    if (t >= a.t && t <= b.t) {
      const k = (t - a.t) / (b.t - a.t);
      return a.level + (b.level - a.level) * k;
    }
  }
  return pts[pts.length - 1].level;
}

export type ViolationPhase = '开船前' | '途中' | '靠岸时';

export interface WaterCheck {
  ok: boolean;
  phase?: ViolationPhase; // 在哪里碰到限制
  time?: number;          // 碰到限制的时刻
  level?: number;         // 当时水位
  bound?: string;         // 触的是哪条限制，如 "低于 0.8 米"
}

/**
 * 检查一段航程 [dep, arr] 是否全程满足水位窗口。
 * 水位是分段的线性曲线，所以只需考察 dep、arr 和区间内控制点，
 * 越界时在线性段上反解出刚好碰到边界的时刻。
 */
export function checkWindow(water: WaterPoint[], route: Route, dep: number, arr: number): WaterCheck {
  const sampleTimes = [dep, ...water.map((p) => p.t).filter((t) => t > dep && t < arr), arr];
  let prevT = sampleTimes[0];
  let prevL = levelAt(water, prevT);
  const out = (l: number) => (l < route.waterMin ? 'min' : l > route.waterMax ? 'max' : null);

  for (let i = 0; i < sampleTimes.length; i++) {
    const t = sampleTimes[i];
    const l = i === 0 ? prevL : levelAt(water, t);
    const o = out(l);
    if (o) {
      // 找到越界时刻：若第一个采样就越界则为 dep，否则在 [prevT, t] 上线性反解
      let tv = t;
      let lv = l;
      if (i > 0) {
        const bound = o === 'min' ? route.waterMin : route.waterMax;
        const k = (bound - prevL) / (l - prevL);
        tv = prevT + k * (t - prevT);
        lv = bound;
      }
      const phase: ViolationPhase = tv <= dep + 0.5 ? '开船前' : tv >= arr - 0.5 ? '靠岸时' : '途中';
      const bound = o === 'min' ? `低于 ${route.waterMin} 米` : `高于 ${route.waterMax} 米`;
      return { ok: false, phase, time: tv, level: lv, bound };
    }
    prevT = t;
    prevL = l;
  }
  return { ok: true };
}

// ---------------- 班次展开 ----------------

interface Sailing {
  route: Route;
  dep: number;
  arr: number; // 含推迟
  key: string;
}

function allSailings(dis: Disruptions): Sailing[] {
  const out: Sailing[] = [];
  for (const r of ROUTES) {
    for (const dep of r.departures) {
      const key = sailingKey(r.id, dep);
      out.push({ route: r, dep, arr: dep + r.duration + (dis.delays[key] ?? 0), key });
    }
  }
  return out.sort((a, b) => a.dep - b.dep);
}

/** 班次是否可乘：未停航、不早于可用时间、全程水位合规 */
function boardable(s: Sailing, avail: number, water: WaterPoint[], dis: Disruptions): boolean {
  if (dis.cancelled[s.key]) return false;
  if (s.dep < avail) return false;
  return checkWindow(water, s.route, s.dep, s.arr).ok;
}

// ---------------- 行程搜索 ----------------

export interface WaterBlock {
  routeId: string;
  dep: number;
  check: WaterCheck;
}

export interface SearchResult {
  plans: Itinerary[];
  waterBlocked: WaterBlock[]; // 查询时间范围内被水位挡掉的班次（用于讲解）
}

const HORIZON = 2880; // 时间轴总长：两天

interface State {
  stop: string;
  transfers: number;
  time: number;
}

/**
 * 时间展开图上的 Dijkstra。
 * fastest：先到者优；fewest：换乘少者优（换乘数相同再比到达时间）。
 * 为了给出多个可行方案，按「第一班船」分组各跑一次，再去重排序。
 */
export function search(q: Query, water: WaterPoint[], dis: Disruptions): SearchResult {
  const sailings = allSailings(dis);
  const byFrom = new Map<string, Sailing[]>();
  for (const s of sailings) {
    if (!byFrom.has(s.route.from)) byFrom.set(s.route.from, []);
    byFrom.get(s.route.from)!.push(s);
  }

  const better = (a: [number, number], b: [number, number]): boolean =>
    q.mode === 'fastest'
      ? a[1] < b[1] || (a[1] === b[1] && a[0] < b[0])
      : a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]);

  // 从某个状态出发到终点的最优行程（返回 legs 与终点状态）
  function dijkstra(start: State, firstLegs: Leg[]): { it: Itinerary; cost: [number, number] } | null {
    const key = (s: State) => `${s.stop}|${s.transfers}`;
    const best = new Map<string, [number, number]>();
    const parent = new Map<string, { prevKey: string; leg: Leg }>();
    const stateOf = new Map<string, State>();
    const pq: State[] = [start];
    best.set(key(start), [start.transfers, start.time]);
    stateOf.set(key(start), start);
    let destKey: string | null = null;
    let destCost: [number, number] | null = null;

    while (pq.length) {
      // 数据量小，线性取最小即可
      let bi = 0;
      for (let i = 1; i < pq.length; i++) {
        if (better([pq[i].transfers, pq[i].time], [pq[bi].transfers, pq[bi].time])) bi = i;
      }
      const cur = pq.splice(bi, 1)[0];
      const ck = key(cur);
      const cb = best.get(ck)!;
      if (cur.transfers !== cb[0] || cur.time !== cb[1]) continue; // 过期堆元素
      if (cur.stop === q.dest) {
        const c: [number, number] = [cur.transfers, cur.time];
        if (!destCost || better(c, destCost)) { destCost = c; destKey = ck; }
        continue;
      }
      const avail = cur.time + STOP_BY_ID[cur.stop].minTransfer;
      for (const s of byFrom.get(cur.stop) ?? []) {
        if (s.dep > HORIZON) continue;
        if (!boardable(s, avail, water, dis)) continue;
        const ns: State = { stop: s.route.to, transfers: cur.transfers + 1, time: s.arr };
        const nk = key(ns);
        const nc: [number, number] = [ns.transfers, ns.time];
        const ob = best.get(nk);
        if (ob && !better(nc, ob)) continue;
        best.set(nk, nc);
        stateOf.set(nk, ns);
        parent.set(nk, { prevKey: ck, leg: { routeId: s.route.id, from: s.route.from, to: s.route.to, dep: s.dep, arr: s.arr } });
        pq.push(ns);
      }
    }
    if (!destKey || !destCost) return null;
    // 回溯
    const legs: Leg[] = [];
    let k: string | null = destKey;
    while (k && parent.has(k)) {
      const p: { prevKey: string; leg: Leg } = parent.get(k)!;
      legs.unshift(p.leg);
      k = p.prevKey;
    }
    const allLegs = [...firstLegs, ...legs];
    return {
      it: { legs: allLegs, arrival: allLegs[allLegs.length - 1].arr, transfers: allLegs.length - 1 },
      cost: destCost,
    };
  }

  // 按第一班船分组搜索，得到多个不同方案
  const firsts = (byFrom.get(q.origin) ?? []).filter(
    (s) => s.dep >= q.earliest && s.dep <= HORIZON && boardable(s, q.earliest, water, dis),
  );
  const plans: Itinerary[] = [];
  const seen = new Set<string>();
  for (const f of firsts) {
    const firstLeg: Leg = { routeId: f.route.id, from: f.route.from, to: f.route.to, dep: f.dep, arr: f.arr };
    const start: State = { stop: f.route.to, transfers: 0, time: f.arr };
    const r = f.route.to === q.dest
      ? { it: { legs: [firstLeg], arrival: f.arr, transfers: 0 }, cost: [0, f.arr] as [number, number] }
      : dijkstra(start, [firstLeg]);
    if (!r) continue;
    const sig = r.it.legs.map((l) => sailingKey(l.routeId, l.dep)).join('>');
    if (seen.has(sig)) continue;
    seen.add(sig);
    plans.push(r.it);
  }
  plans.sort((a, b) =>
    q.mode === 'fastest'
      ? a.arrival - b.arrival || a.transfers - b.transfers
      : a.transfers - b.transfers || a.arrival - b.arrival,
  );

  // 顺带列出查询范围内被水位挡掉的班次（讲解用）
  const waterBlocked: WaterBlock[] = [];
  for (const s of sailings) {
    if (s.dep < q.earliest || s.dep > HORIZON || dis.cancelled[s.key]) continue;
    const c = checkWindow(water, s.route, s.dep, s.arr);
    if (!c.ok) waterBlocked.push({ routeId: s.route.id, dep: s.dep, check: c });
  }

  return { plans: plans.slice(0, 5), waterBlocked: waterBlocked.slice(0, 8) };
}

// ---------------- 已选行程复核 ----------------

export interface RecheckBreak {
  legIndex: number; // 从第几班（0 起）开始走不通
  reason: string;
}

export interface RecheckResult {
  ok: boolean;
  completedLegs: number;
  break?: RecheckBreak;
  stuckAt?: { stop: string; time: number };          // 断点时人所在位置
  reachable?: { stop: string; time: number }[];      // 从断点还能到哪
  destReachable?: boolean;
  furthest?: string;                                  // 离终点最近还能到的渡口
}

/** 从某状态出发，算每个渡口最早到达时间（用于“最后能到哪”） */
export function reachableFrom(stop: string, time: number, water: WaterPoint[], dis: Disruptions): Map<string, number> {
  const sailings = allSailings(dis);
  const best = new Map<string, number>();
  best.set(stop, time);
  const pq: { stop: string; time: number }[] = [{ stop, time }];
  while (pq.length) {
    let bi = 0;
    for (let i = 1; i < pq.length; i++) if (pq[i].time < pq[bi].time) bi = i;
    const cur = pq.splice(bi, 1)[0];
    if (cur.time !== best.get(cur.stop)) continue;
    const avail = cur.time + STOP_BY_ID[cur.stop].minTransfer;
    for (const s of sailings) {
      if (s.route.from !== cur.stop || s.dep > HORIZON) continue;
      if (!boardable(s, avail, water, dis)) continue;
      if (best.has(s.route.to) && best.get(s.route.to)! <= s.arr) continue;
      best.set(s.route.to, s.arr);
      pq.push({ stop: s.route.to, time: s.arr });
    }
  }
  return best;
}

/** 静态图上到终点的最少航段数（用于挑“离终点最近”的渡口） */
function hopsToDest(dest: string): Map<string, number> {
  const dist = new Map<string, number>();
  dist.set(dest, 0);
  const queue = [dest];
  while (queue.length) {
    const cur = queue.shift()!;
    for (const r of ROUTES) {
      if (r.to === cur && !dist.has(r.from)) {
        dist.set(r.from, dist.get(cur)! + 1);
        queue.push(r.from);
      }
    }
  }
  return dist;
}

/** 用当前水位与停航/推迟设置，逐班复核已选行程 */
export function recheck(it: Itinerary, q: Query, water: WaterPoint[], dis: Disruptions): RecheckResult {
  let time = q.earliest;
  let stop = q.origin;
  for (let i = 0; i < it.legs.length; i++) {
    const leg = it.legs[i];
    const route = ROUTE_BY_ID[leg.routeId];
    const key = sailingKey(leg.routeId, leg.dep);
    if (dis.cancelled[key]) {
      return broken(i, `第 ${i + 1} 班 ${route.id}（${STOP_BY_ID[leg.from].name} ${fmt(leg.dep)} 开）已被临时停航`, stop, time, q, water, dis);
    }
    const arrEff = leg.arr + (dis.delays[key] ?? 0);
    const wc = checkWindow(water, route, leg.dep, arrEff);
    if (!wc.ok) {
      return broken(i, `第 ${i + 1} 班 ${route.id} 在${wc.phase}（${fmt(wc.time!)}）水位 ${wc.level!.toFixed(2)} 米，${wc.bound}，不能通航`, stop, time, q, water, dis);
    }
    if (i > 0) {
      const need = time + STOP_BY_ID[stop].minTransfer;
      if (leg.dep < need) {
        return broken(i, `在${STOP_BY_ID[stop].name}接不上第 ${i + 1} 班：前班 ${fmt(time)} 才靠岸，最少转船 ${STOP_BY_ID[stop].minTransfer} 分钟，要 ${fmt(need)} 之后才能上船，船 ${fmt(leg.dep)} 已开`, stop, time, q, water, dis);
      }
    }
    time = arrEff;
    stop = leg.to;
  }
  return { ok: true, completedLegs: it.legs.length };
}

function broken(legIndex: number, reason: string, stop: string, time: number, q: Query, water: WaterPoint[], dis: Disruptions): RecheckResult {
  const reach = reachableFrom(stop, time, water, dis);
  const hops = hopsToDest(q.dest);
  const reachable = [...reach.entries()]
    .filter(([s]) => s !== stop)
    .map(([s, t]) => ({ stop: s, time: t }))
    .sort((a, b) => a.time - b.time);
  const destReachable = reach.has(q.dest);
  let furthest: string | undefined;
  if (!destReachable) {
    let bestHops = Infinity;
    let bestTime = Infinity;
    for (const r of reachable) {
      const h = hops.get(r.stop) ?? Infinity;
      if (h < bestHops || (h === bestHops && r.time < bestTime)) {
        bestHops = h;
        bestTime = r.time;
        furthest = r.stop;
      }
    }
  }
  return {
    ok: false,
    completedLegs: legIndex,
    break: { legIndex, reason },
    stuckAt: { stop, time },
    reachable,
    destReachable,
    furthest,
  };
}

// ---------------- 文本导出 ----------------

export function planText(title: string, q: Query, it: Itinerary, water: WaterPoint[]): string {
  const lines: string[] = [];
  lines.push(`【${title}】（航线、钟点、水位全部为课堂虚构）`);
  lines.push(`查询：${STOP_BY_ID[q.origin].name} → ${STOP_BY_ID[q.dest].name}，最早 ${fmt(q.earliest)} 出发，目标：${q.mode === 'fastest' ? '最快到达' : '少换船'}`);
  lines.push(`到达：${fmt(it.arrival)}，换乘 ${it.transfers} 次`);
  it.legs.forEach((leg, i) => {
    const r = ROUTE_BY_ID[leg.routeId];
    const wc = checkWindow(water, r, leg.dep, leg.arr);
    lines.push(
      `${i + 1}. ${fmt(leg.dep)} ${STOP_BY_ID[leg.from].name} 开船（${r.id}）→ ${fmt(leg.arr)} ${STOP_BY_ID[leg.to].name} 靠岸｜水位${wc.ok ? '正常' : `超限（${wc.phase}）`}`,
    );
    const next = it.legs[i + 1];
    if (next) {
      const wait = next.dep - leg.arr;
      lines.push(`   在${STOP_BY_ID[leg.to].name}等船 ${wait} 分钟（此处最少转船 ${STOP_BY_ID[leg.to].minTransfer} 分钟）`);
    }
  });
  return lines.join('\n');
}

export function recheckText(title: string, q: Query, it: Itinerary, rc: RecheckResult): string {
  const lines: string[] = [];
  lines.push(`【${title}】（航线、钟点、水位全部为课堂虚构）`);
  lines.push(`复核：${STOP_BY_ID[q.origin].name} → ${STOP_BY_ID[q.dest].name} 的已选行程`);
  if (rc.ok) {
    lines.push(`结论：${it.legs.length} 班船全部仍能走通，${fmt(it.arrival)} 到达。`);
  } else {
    lines.push(`结论：走不通。${rc.break!.reason}`);
    lines.push(`断点时人在${STOP_BY_ID[rc.stuckAt!.stop].name}（${fmt(rc.stuckAt!.time)}）。`);
    if (rc.destReachable) {
      lines.push(`从断点改道仍能到${STOP_BY_ID[q.dest].name}，最早 ${fmt(rc.reachable!.find((r) => r.stop === q.dest)!.time)}。`);
    } else {
      lines.push(`${STOP_BY_ID[q.dest].name}已不可达。最后能到：${rc.furthest ? STOP_BY_ID[rc.furthest].name : '原地'}。`);
    }
    if (rc.reachable && rc.reachable.length) {
      lines.push(`从断点还能到：${rc.reachable.map((r) => `${STOP_BY_ID[r.stop].name}（${fmt(r.time)}）`).join('、')}`);
    }
  }
  return lines.join('\n');
}

export function download(filename: string, text: string): void {
  const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
