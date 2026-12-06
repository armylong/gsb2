// 读谱顺序展开引擎（纯函数，可单测）。
//
// 思路：按当前小节数组顺序做一次递归扫描。扫描到一个记号的起点时，
// 把该记号作为一个整体渲染成若干“播放块”：
//   - simple repeat：[start,end] 整块渲染两遍，两遍之间插入 repeat-jump；
//   - volta：第一遍渲染 共同段 + 第一房，插入 volta-jump 回起点；
//            第二遍只渲染 共同段，然后插入 volta-skip 直接到第二房。
// 记号允许严格嵌套（内层反复放在外层的某一段内），递归扫描会自然处理
// 嵌套的遍/圈上下文。每个产出的 Step 都带当时的 frames 快照和进入边说明，
// 因此从展开条任意位置起步走步，都等于沿这条已展开序列继续。

import type {
  Expansion,
  FrameSnap,
  Mark,
  Measure,
  Step,
  Transition,
} from './types'

export interface ScoreIndex {
  indexOf: (id: string) => number
  labelOf: (id: string) => string
}

export function buildScoreIndex(measures: Measure[]): ScoreIndex {
  const order = new Map<string, number>()
  const labels = new Map<string, string>()
  measures.forEach((m, i) => {
    order.set(m.id, i)
    labels.set(m.id, m.label)
  })
  return {
    indexOf: (id) => order.get(id) ?? -1,
    labelOf: (id) => labels.get(id) ?? '?',
  }
}

/** 记号整体在当前顺序中覆盖的最右端下标（用于扫描后跳过整段）。 */
export function outerEndIndex(mark: Mark, idx: ScoreIndex): number {
  return mark.kind === 'repeat'
    ? idx.indexOf(mark.endId)
    : idx.indexOf(mark.secondEndId)
}

export function expandScore(measures: Measure[], marks: Mark[]): Expansion {
  const idx = buildScoreIndex(measures)
  const steps: Step[] = []
  // 下一个 emit 的小节要携带的“进入边”（跳转边界上设置）。
  let pendingEntry: Transition | null = null

  function makeEntry(measureId: string): Transition {
    if (pendingEntry) {
      const entry = pendingEntry
      pendingEntry = null
      entry.toPos = steps.length + 1
      return entry
    }
    const prev = steps[steps.length - 1]
    if (!prev) {
      return {
        kind: 'start',
        text: `演奏从第 ${idx.labelOf(measureId)} 小节开始`,
        toPos: 1,
      }
    }
    return {
      kind: 'linear',
      text: `顺读：第 ${idx.labelOf(prev.measureId)} 小节之后是第 ${idx.labelOf(measureId)} 小节`,
      fromMeasureId: prev.measureId,
      toMeasureId: measureId,
      fromPos: prev.pos,
      toPos: prev.pos + 1,
    }
  }

  function emit(measure: Measure, frames: FrameSnap[]): void {
    const step: Step = {
      pos: steps.length + 1,
      measureId: measure.id,
      label: measure.label,
      frames: frames.map((f) => ({ ...f })),
      entry: makeEntry(measure.id),
    }
    steps.push(step)
  }

  /** 在两个播放块之间放一条跳转边，下一个 emit 消费它。 */
  function setJump(entry: Transition): void {
    entry.fromPos = steps.length // 上一个已产出位置的 pos
    pendingEntry = entry
  }

  /**
   * 线性扫描 [lo, hi]（下标，含端点）。
   * containerMarkId 表示这段区间本身属于哪个记号——该记号起点处的
   * 那次匹配要被跳过（区间端点小节仍作为普通小节产出）。
   */
  function scan(lo: number, hi: number, frames: FrameSnap[], containerMarkId?: string): void {
    let i = lo
    while (i <= hi) {
      const measure = measures[i]
      const mark = marks.find(
        (k) => k.startId === measure.id && k.id !== containerMarkId,
      )
      if (mark) {
        renderMark(mark, frames)
        i = outerEndIndex(mark, idx) + 1
      } else {
        emit(measure, frames)
        i += 1
      }
    }
  }

  function renderMark(mark: Mark, parentFrames: FrameSnap[]): void {
    if (mark.kind === 'repeat') {
      const start = idx.indexOf(mark.startId)
      const end = idx.indexOf(mark.endId)
      const base: FrameSnap = {
        markId: mark.id,
        kind: 'repeat',
        name: mark.name,
        pass: 1,
        total: 2,
      }

      // 第一圈：整段顺走（内部若还有记号，递归展开）。
      scan(start, end, [...parentFrames, { ...base, pass: 1 }], mark.id)

      setJump({
        kind: 'repeat-jump',
        markId: mark.id,
        fromMeasureId: mark.endId,
        toMeasureId: mark.startId,
        text: `反复记号「${mark.name}」：走到第 ${idx.labelOf(mark.endId)} 小节（反复终点），跳回第 ${idx.labelOf(mark.startId)} 小节（反复起点），整段再走一遍`,
      })

      // 第二圈。
      scan(start, end, [...parentFrames, { ...base, pass: 2 }], mark.id)
      return
    }

    // volta：两遍换结尾
    const start = idx.indexOf(mark.startId)
    const firstStart = idx.indexOf(mark.firstStartId)
    const firstEnd = idx.indexOf(mark.firstEndId)
    const secondStart = idx.indexOf(mark.secondStartId)
    const secondEnd = idx.indexOf(mark.secondEndId)

    const v1Body: FrameSnap = {
      markId: mark.id,
      kind: 'volta',
      name: mark.name,
      pass: 1,
      total: 2,
      phase: 'body',
    }
    const v1First: FrameSnap = { ...v1Body, phase: 'first' }

    // —— 第一遍：共同段 + 第一房 ——
    scan(start, firstStart - 1, [...parentFrames, v1Body], mark.id)
    scan(firstStart, firstEnd, [...parentFrames, v1First], mark.id)

    setJump({
      kind: 'volta-jump',
      markId: mark.id,
      fromMeasureId: mark.firstEndId,
      toMeasureId: mark.startId,
      text: `「${mark.name}」第一房到第 ${idx.labelOf(mark.firstEndId)} 小节结束，反复点触发：跳回起点第 ${idx.labelOf(mark.startId)} 小节，开始第二遍`,
    })

    // —— 第二遍：共同段再来一次 ——
    const v2Body: FrameSnap = { ...v1Body, pass: 2, phase: 'body' }
    scan(start, firstStart - 1, [...parentFrames, v2Body], mark.id)

    // 第二遍在第一房之前分流：跳过第一房，直接进第二房。
    const bodyLastIndex = firstStart - 1
    const bodyLastId =
      bodyLastIndex >= start && bodyLastIndex >= 0
        ? measures[bodyLastIndex].id
        : mark.startId
    setJump({
      kind: 'volta-skip',
      markId: mark.id,
      fromMeasureId: bodyLastId,
      toMeasureId: mark.secondStartId,
      text: `第二遍跳过第一房（第 ${idx.labelOf(mark.firstStartId)}–${idx.labelOf(mark.firstEndId)} 小节）：从第 ${idx.labelOf(bodyLastId)} 小节后直接进入第二房第 ${idx.labelOf(mark.secondStartId)} 小节`,
    })

    const v2Second: FrameSnap = { ...v1Body, pass: 2, phase: 'second' }
    scan(secondStart, secondEnd, [...parentFrames, v2Second], mark.id)
  }

  scan(0, measures.length - 1, [])

  const positionsByMeasure: Record<string, number[]> = {}
  for (const step of steps) {
    const list = positionsByMeasure[step.measureId]
    if (list) list.push(step.pos)
    else positionsByMeasure[step.measureId] = [step.pos]
  }

  const jumpEntries: Expansion['jumpEntries'] = steps
    .filter((s) => s.entry.kind !== 'start' && s.entry.kind !== 'linear')
    .map((s) => ({ pos: s.pos, entry: s.entry }))

  return { steps, positionsByMeasure, jumpEntries }
}
