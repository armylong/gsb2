import { Beat, Fingering, Position, Tuning, pitchName } from './model'

// ---------- 基本查询 ----------

/** 某个音高在当前调弦下的所有可按位置 */
export function positionsForPitch(tuning: Tuning, pitch: number): Position[] {
  const out: Position[] = []
  tuning.strings.forEach((s, i) => {
    const fret = pitch - s.open
    if (fret >= s.minFret && fret <= s.maxFret) out.push({ string: i, fret })
  })
  return out
}

function fretSum(f: Fingering): number {
  return f.assignments.reduce((s, a) => s + a.fret, 0)
}

/** 按指跨度: 只统计按品(非空弦)的位置, 空弦不占跨度 */
export function spanOf(f: Fingering): number {
  const frets = f.assignments.filter((a) => a.fret > 0).map((a) => a.fret)
  if (frets.length < 2) return 0
  return Math.max(...frets) - Math.min(...frets)
}

/** 手的位置: 最低按品; 全空弦则为 null */
export function handPos(f: Fingering): number | null {
  const frets = f.assignments.filter((a) => a.fret > 0).map((a) => a.fret)
  if (!frets.length) return null
  return Math.min(...frets)
}

export function fingeringKey(f: Fingering): string {
  return f.assignments.map((a) => `${a.noteIndex}:${a.string}:${a.fret}`).join('|')
}

/** 上一拍延续音占用的弦 */
export function reservedFrom(prevBeat: Beat, prevFingering: Fingering): Set<number> {
  const reserved = new Set<number>()
  for (const a of prevFingering.assignments) {
    if (prevBeat.notes[a.noteIndex]?.sustain) reserved.add(a.string)
  }
  return reserved
}

// ---------- 候选按法 ----------

/**
 * 枚举一拍的所有合法按法:
 * - 每个音各占一根不同的弦, 且不用被延续音占用的弦
 * - 按指跨度(不含空弦)不超过 maxSpan
 */
export function candidateFingerings(
  tuning: Tuning,
  beat: Beat,
  reserved: Set<number>,
  maxSpan: number,
): Fingering[] {
  const perNote = beat.notes.map((n) =>
    positionsForPitch(tuning, n.pitch).filter((p) => !reserved.has(p.string)),
  )
  if (perNote.some((list) => list.length === 0)) return []
  const results: Fingering[] = []
  const chosen: Fingering['assignments'] = []
  const usedStrings = new Set<number>()
  const bt = (i: number) => {
    if (i === perNote.length) {
      const f: Fingering = { assignments: chosen.map((c) => ({ ...c })) }
      if (spanOf(f) <= maxSpan) results.push(f)
      return
    }
    for (const p of perNote[i]) {
      if (usedStrings.has(p.string)) continue
      usedStrings.add(p.string)
      chosen.push({ ...p, noteIndex: i, pitch: beat.notes[i].pitch })
      bt(i + 1)
      chosen.pop()
      usedStrings.delete(p.string)
    }
  }
  bt(0)
  results.sort((a, b) => spanOf(a) - spanOf(b) || fretSum(a) - fretSum(b))
  return results
}

// ---------- 换把代价 ----------

export interface TransitionCost {
  move: number          // 移手距离(把位差, 品)
  stringChanges: number // 换弦多少(本拍用到的弦中有几根上一拍没用)
  total: number
}

export function transitionCost(prev: Fingering | null, next: Fingering): TransitionCost {
  const hp = prev ? handPos(prev) : null
  const hn = handPos(next)
  let move = 0
  if (hp != null && hn != null) move = Math.abs(hn - hp)
  else if (hn != null) move = hn // 从空弦把位移入
  const prevStrings = new Set((prev?.assignments ?? []).map((a) => a.string))
  let stringChanges = 0
  for (const a of next.assignments) if (!prevStrings.has(a.string)) stringChanges++
  return { move, stringChanges, total: move + stringChanges }
}

// ---------- 全曲求解(带锁定) ----------

export interface SolveOptions {
  tuning: Tuning
  beats: Beat[]
  maxSpan: number
  locks: (Fingering | null)[]
  topK?: number
}

export interface RankedPlan {
  choices: Fingering[]
  costs: TransitionCost[] // costs[i] = 第 i 拍到第 i+1 拍的过渡
  totalCost: number
}

export interface ConflictInfo {
  impossibleBeats: number[]    // 本身(或锁定按法)就无合法候选的拍(0-based)
  segments: [number, number][] // 相邻两个锁定拍之间找不到可行过渡
  lockedBeats: number[]        // 涉及牵制的锁定拍
}

export interface SolveOutput {
  plans: RankedPlan[]
  conflict: ConflictInfo | null
}

interface State {
  f: Fingering
  total: number
  path: Fingering[]
  costs: TransitionCost[]
}

function filterLock(cands: Fingering[], lock: Fingering | null): Fingering[] {
  if (!lock) return cands
  const key = fingeringKey(lock)
  return cands.filter((f) => fingeringKey(f) === key)
}

export function solve(opts: SolveOptions): SolveOutput {
  const { tuning, beats, maxSpan, locks } = opts
  const topK = opts.topK ?? 3
  if (beats.length === 0) return { plans: [], conflict: null }

  let prevStates: State[] = filterLock(
    candidateFingerings(tuning, beats[0], new Set(), maxSpan),
    locks[0] ?? null,
  ).map((f) => ({ f, total: 0, path: [f], costs: [] }))

  for (let i = 1; i < beats.length; i++) {
    const nextStates: State[] = []
    for (const st of prevStates) {
      const reserved = reservedFrom(beats[i - 1], st.f)
      const cands = filterLock(candidateFingerings(tuning, beats[i], reserved, maxSpan), locks[i] ?? null)
      for (const f of cands) {
        const c = transitionCost(st.f, f)
        nextStates.push({ f, total: st.total + c.total, path: [...st.path, f], costs: [...st.costs, c] })
      }
    }
    if (nextStates.length === 0) return { plans: [], conflict: diagnose(opts) }
    nextStates.sort((a, b) => a.total - b.total)
    // 每个终点按法只留最优路径, 并限制束宽
    const seen = new Set<string>()
    const pruned: State[] = []
    for (const st of nextStates) {
      const key = fingeringKey(st.f)
      if (seen.has(key)) continue
      seen.add(key)
      pruned.push(st)
      if (pruned.length >= 60) break
    }
    prevStates = pruned
  }

  const plans: RankedPlan[] = prevStates
    .slice(0, topK)
    .map((st) => ({ choices: st.path, costs: st.costs, totalCost: st.total }))
  return { plans, conflict: null }
}

/** 判断 beats[i..j] 在首尾按法固定(可为 null 表示自由)时是否可行 */
function feasible(
  tuning: Tuning,
  beats: Beat[],
  maxSpan: number,
  first: Fingering | null,
  last: Fingering | null,
): boolean {
  let prev: Fingering[] = first
    ? [first]
    : candidateFingerings(tuning, beats[0], new Set(), maxSpan)
  if (beats.length === 1) {
    if (!last) return prev.length > 0
    const key = fingeringKey(last)
    return prev.some((f) => fingeringKey(f) === key)
  }
  for (let i = 1; i < beats.length; i++) {
    const isLast = i === beats.length - 1
    const nextMap = new Map<string, Fingering>()
    for (const f of prev) {
      const reserved = reservedFrom(beats[i - 1], f)
      let cands = candidateFingerings(tuning, beats[i], reserved, maxSpan)
      if (isLast && last) {
        const key = fingeringKey(last)
        cands = cands.filter((c) => fingeringKey(c) === key)
      }
      for (const c of cands) nextMap.set(fingeringKey(c), c)
    }
    if (nextMap.size === 0) return false
    prev = [...nextMap.values()]
  }
  return true
}

/** 无解时定位牵制来源: 本身无候选的拍 + 相邻锁定拍之间走不通的区间 */
function diagnose(opts: SolveOptions): ConflictInfo {
  const { tuning, beats, maxSpan, locks } = opts
  const impossibleBeats: number[] = []
  const segments: [number, number][] = []
  const lockedSet = new Set<number>()

  beats.forEach((b, i) => {
    const lock = locks[i] ?? null
    if (lock) {
      // 锁定的按法本身是否还合法(不考虑上一拍占用)
      const ok = candidateFingerings(tuning, b, new Set(), maxSpan).some(
        (f) => fingeringKey(f) === fingeringKey(lock),
      )
      if (!ok) {
        impossibleBeats.push(i)
        lockedSet.add(i)
      }
    } else if (candidateFingerings(tuning, b, new Set(), maxSpan).length === 0) {
      impossibleBeats.push(i)
    }
  })

  const lockedIdx = locks.map((l, i) => (l ? i : -1)).filter((i) => i >= 0)
  for (let k = 0; k + 1 < lockedIdx.length; k++) {
    const i = lockedIdx[k]
    const j = lockedIdx[k + 1]
    if (impossibleBeats.includes(i) || impossibleBeats.includes(j)) continue
    const slice = beats.slice(i, j + 1)
    if (!feasible(tuning, slice, maxSpan, locks[i], locks[j])) {
      segments.push([i, j])
      lockedSet.add(i)
      lockedSet.add(j)
    }
  }
  return { impossibleBeats, segments, lockedBeats: [...lockedSet].sort((a, b) => a - b) }
}

// ---------- 方案校验(改调弦后复验) ----------

export interface BeatValidation {
  ok: boolean
  reasons: string[]
}

export function validateChoices(
  tuning: Tuning,
  beats: Beat[],
  maxSpan: number,
  choices: (Fingering | null)[],
): BeatValidation[] {
  return choices.map((f, i) => {
    if (!f) return { ok: false, reasons: ['未选择按法'] }
    const reasons: string[] = []
    const beat = beats[i]
    if (!beat) return { ok: false, reasons: ['拍不存在'] }
    if (f.assignments.length !== beat.notes.length) reasons.push('音列已改, 按法音数与拍不符')
    const usedStrings = new Set<number>()
    for (const a of f.assignments) {
      const spec = tuning.strings[a.string]
      if (!spec) {
        reasons.push(`${a.string + 1}弦不存在`)
        continue
      }
      const note = beat.notes[a.noteIndex]
      if (!note || note.pitch !== a.pitch) {
        reasons.push(`音列已改, ${pitchName(a.pitch)} 不在本拍`)
        continue
      }
      const need = a.pitch - spec.open
      if (need !== a.fret) {
        reasons.push(`${pitchName(a.pitch)} 在${a.string + 1}弦现为${need}品(原按${a.fret}品)`)
      } else if (a.fret < spec.minFret || a.fret > spec.maxFret) {
        reasons.push(`${pitchName(a.pitch)} 的${a.fret}品超出${a.string + 1}弦有效范围`)
      }
      if (usedStrings.has(a.string)) reasons.push(`${a.string + 1}弦被同拍重复使用`)
      usedStrings.add(a.string)
    }
    if (spanOf(f) > maxSpan) reasons.push(`跨度${spanOf(f)}品超过上限${maxSpan}`)
    if (i > 0) {
      const prevF = choices[i - 1]
      if (prevF && beats[i - 1]) {
        const reserved = reservedFrom(beats[i - 1], prevF)
        for (const a of f.assignments) {
          if (reserved.has(a.string)) reasons.push(`${a.string + 1}弦被上一拍延续音占用`)
        }
      }
    }
    return { ok: reasons.length === 0, reasons }
  })
}
