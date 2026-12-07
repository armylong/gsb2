import type {
  ColorKey,
  Frame,
  PatternDef,
  RegionFrameState,
  RegionTrace,
  ReorderAnomaly,
  ReorderResult,
  RuleId,
  Step,
  TraceEvent,
} from '../types'
import { RULES } from './colors'

let idCounter = 0
export function makeStepId(): string {
  idCounter += 1
  return `s-${Date.now().toString(36)}-${idCounter}`
}

export function initialFrame(pattern: PatternDef): Frame {
  return {
    stepIndex: -1,
    regions: pattern.regions.map((r) => ({
      regionId: r.id,
      color: pattern.baseColor,
      waxed: false,
    })),
  }
}

function cloneFrame(frame: Frame, stepIndex: number): Frame {
  return {
    stepIndex,
    regions: frame.regions.map((r) => ({ ...r })),
  }
}

/**
 * 从初始布底开始，按工序顺序逐帧模拟。
 * 浸染只改变“露着”（未盖蜡）的区域；盖蜡/去蜡不改已留下的颜色。
 */
export function simulate(pattern: PatternDef, ruleId: RuleId, steps: Step[]): Frame[] {
  const rule = RULES[ruleId]
  const frames: Frame[] = [initialFrame(pattern)]
  let prev = frames[0]

  steps.forEach((step, i) => {
    const frame = cloneFrame(prev, i)
    const targets = new Set(step.regionIds)

    if (step.type === 'wax') {
      for (const st of frame.regions) {
        if (targets.has(st.regionId)) st.waxed = true
      }
    } else if (step.type === 'unwax') {
      for (const st of frame.regions) {
        if (targets.has(st.regionId)) st.waxed = false
      }
    } else if (step.type === 'dye' && step.dye) {
      for (const st of frame.regions) {
        if (!st.waxed) {
          st.color = rule.mix(st.color, step.dye)
        }
      }
    }

    frames.push(frame)
    prev = frame
  })

  return frames
}

/** 全部去蜡后的成品帧：颜色不变，只去掉蜡层标记 */
export function finishedFrame(frames: Frame[]): Frame {
  const last = frames[frames.length - 1]
  return {
    stepIndex: last.stepIndex,
    regions: last.regions.map((r) => ({ ...r, waxed: false })),
  }
}

export function frameAt(frames: Frame[], stepIndex: number): Frame {
  return frames[stepIndex + 1] ?? frames[frames.length - 1]
}

/**
 * 点成品上任一区域：沿工序溯源——哪一步上色、哪一步被保护、哪一步又露出。
 */
export function traceRegion(
  pattern: PatternDef,
  ruleId: RuleId,
  steps: Step[],
  frames: Frame[],
  regionId: string,
): RegionTrace {
  const rule = RULES[ruleId]
  const events: TraceEvent[] = []
  const baseColor = pattern.baseColor

  events.push({
    kind: 'start',
    stepIndex: -1,
    stepType: null,
    detail: `初始布底：${baseColor}布，未盖蜡`,
    colorAfter: baseColor,
  })

  let prevState: RegionFrameState = { regionId, color: baseColor, waxed: false }

  steps.forEach((step, i) => {
    const cur = frameAt(frames, i).regions.find((r) => r.regionId === regionId)!
    const isTarget = step.regionIds.includes(regionId)

    if (step.type === 'wax' && isTarget && !prevState.waxed) {
      events.push({
        kind: 'protected',
        stepIndex: i,
        stepType: 'wax',
        detail: `第${i + 1}步盖蜡：封护当前的「${prevState.color}」，之后浸染不再改变本区`,
        colorBefore: prevState.color,
        colorAfter: cur.color,
      })
    } else if (step.type === 'unwax' && isTarget && prevState.waxed) {
      events.push({
        kind: 'exposed',
        stepIndex: i,
        stepType: 'unwax',
        detail: `第${i + 1}步去蜡：重新露出，布面上留下的仍是封护时的「${prevState.color}」`,
        colorBefore: prevState.color,
        colorAfter: cur.color,
      })
    } else if (step.type === 'dye' && step.dye) {
      if (prevState.waxed) {
        events.push({
          kind: 'skipped',
          stepIndex: i,
          stepType: 'dye',
          dye: step.dye,
          detail: `第${i + 1}步入「${step.dye}」缸：本区有蜡保护，保持「${prevState.color}」不变`,
          colorBefore: prevState.color,
          colorAfter: cur.color,
        })
      } else {
        const result = rule.mix(prevState.color, step.dye)
        events.push({
          kind: 'colored',
          stepIndex: i,
          stepType: 'dye',
          dye: step.dye,
          detail:
            prevState.color === result
              ? `第${i + 1}步入「${step.dye}」缸：露色，按映射仍为「${result}」`
              : `第${i + 1}步入「${step.dye}」缸：露色，${prevState.color} + ${step.dye} → ${result}`,
          colorBefore: prevState.color,
          colorAfter: cur.color,
        })
      }
    }
    prevState = cur
  })

  const final = frames[frames.length - 1].regions.find((r) => r.regionId === regionId)!
  const finished = finishedFrame(frames).regions.find((r) => r.regionId === regionId)!
  return {
    regionId,
    events,
    finalColor: final.color,
    finalWaxed: final.waxed,
    finishedColor: finished.color,
  }
}

/** 某顺序下，区域 regionId 在第 dyeIndex 个浸染步骤之前是否处于蜡封状态 */
function isProtectedBefore(steps: Step[], dyeIndex: number, regionId: string): boolean {
  let waxed = false
  for (let j = 0; j < dyeIndex; j++) {
    const s = steps[j]
    if (!s.regionIds.includes(regionId)) continue
    if (s.type === 'wax') waxed = true
    if (s.type === 'unwax') waxed = false
  }
  return waxed
}

function colorMap(frame: Frame): Record<string, ColorKey> {
  const out: Record<string, ColorKey> = {}
  for (const r of frame.regions) out[r.regionId] = r.color
  return out
}

/**
 * 把第 from 步挪到第 to 步（同为 0 基位置），重新模拟并给出：
 * - 校验异常：原顺序中某缸前本被蜡封的区域，重排后在该缸之前从没盖上蜡
 * - 修改前后最终成品逐区色差
 */
export function moveStep(
  pattern: PatternDef,
  ruleId: RuleId,
  steps: Step[],
  from: number,
  to: number,
): ReorderResult {
  if (from === to || from < 0 || to < 0 || from >= steps.length || to >= steps.length) {
    throw new Error('无效的挪动位置')
  }

  const beforeFrames = simulate(pattern, ruleId, steps)
  const before = colorMap(finishedFrame(beforeFrames))

  // 原顺序中的保护意图：(区域, 浸染步骤 id) —— 该浸染在原顺序里封着本区
  const intendedProtection = new Set<string>()
  steps.forEach((step, i) => {
    if (step.type !== 'dye') return
    for (const region of pattern.regions) {
      if (isProtectedBefore(steps, i, region.id)) {
        intendedProtection.add(`${region.id}@${step.id}`)
      }
    }
  })

  const reordered = steps.map((s) => ({ ...s, regionIds: [...s.regionIds] }))
  const [moved] = reordered.splice(from, 1)
  reordered.splice(to, 0, moved)
  reordered.forEach((s, i) => (s.index = i))

  const frames = simulate(pattern, ruleId, reordered)
  const after = colorMap(finishedFrame(frames))

  const anomalies: ReorderAnomaly[] = []
  const noByRegion = new Map(pattern.regions.map((r) => [r.id, r.no]))
  reordered.forEach((step, i) => {
    if (step.type !== 'dye') return
    for (const region of pattern.regions) {
      const waxedNow = isProtectedBefore(reordered, i, region.id)
      if (!waxedNow && intendedProtection.has(`${region.id}@${step.id}`)) {
        anomalies.push({
          regionId: region.id,
          regionNo: noByRegion.get(region.id)!,
          stepIndex: i,
          detail: `第${i + 1}步入「${step.dye}」缸前，${noByRegion.get(region.id)}号区本该被蜡封住，但重排后在这一缸之前从没盖上蜡`,
        })
      }
    }
  })

  const changed: ReorderResult['changed'] = []
  for (const region of pattern.regions) {
    if (before[region.id] !== after[region.id]) {
      changed.push({
        regionId: region.id,
        regionNo: region.no,
        from: before[region.id],
        to: after[region.id],
      })
    }
  }

  return {
    steps: reordered,
    frames,
    anomalies,
    before,
    after,
    changed,
    movedStepId: moved.id,
    fromIndex: from,
    toIndex: to,
  }
}
