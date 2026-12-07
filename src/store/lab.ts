import { reactive } from 'vue'
import {
  BOX_PRESETS,
  CAPACITY_ML,
  computeScene,
  normalizeTheta,
  type CornerId,
  type Mode,
  type Scene,
} from '../physics/geometry'
import type { HandExample } from '../physics/examples'

export interface Frame {
  theta: number
  V: number
  lost: number
  /** 该帧液面是否正贴着开口低沿（溢流中） */
  spill: boolean
  spillCorner: CornerId | null
}

export interface FrozenPose {
  id: 'A' | 'B'
  presetId: string
  mode: Mode
  theta: number
  V: number
  lost: number
  pourMl: number
}

interface LabState {
  presetId: string
  mode: Mode
  /** 用户指定的倒入量 mL */
  pourMl: number
  /** 当前盒内实际水量 mL */
  V: number
  /** 沿当前时间线累计流失 mL */
  lost: number
  theta: number
  selectedHitId: string | null
  zoom: number

  frames: Frame[]
  cursor: number
  playing: boolean
  dir: 1 | -1
  stepDeg: number
  maxDeg: number

  freezes: { A: FrozenPose | null; B: FrozenPose | null }
}

let timer: ReturnType<typeof setInterval> | null = null
const TICK_MS = 240

function snapshot(): Frame {
  const sc: Scene = lab.scene
  return {
    theta: lab.theta,
    V: lab.V,
    lost: lab.lost,
    spill: sc.spillActive,
    spillCorner: sc.spillCorner,
  }
}

export const lab = reactive<LabState>({
  presetId: 'tall',
  mode: 'open',
  pourMl: 180,
  V: 180,
  lost: 0,
  theta: 0,
  selectedHitId: null,
  zoom: 1,

  frames: [],
  cursor: -1,
  playing: false,
  dir: 1,
  stepDeg: 3,
  maxDeg: 90,

  freezes: { A: null, B: null },
}) as LabState & {
  readonly preset: (typeof BOX_PRESETS)[number]
  readonly scene: Scene
}

// 以 getter 形式挂在同一个 reactive 单例上：模板里 lab.scene 直接可用
Object.defineProperty(lab, 'preset', {
  enumerable: true,
  get(): (typeof BOX_PRESETS)[number] {
    return BOX_PRESETS.find((p) => p.id === lab.presetId) ?? BOX_PRESETS[0]
  },
})
Object.defineProperty(lab, 'scene', {
  enumerable: true,
  get(): Scene {
    return computeScene(lab.preset, lab.theta, lab.V, lab.mode)
  },
})

function stopTimer(): void {
  if (timer !== null) {
    clearInterval(timer)
    timer = null
  }
}

/** 开口盒在当前姿态下的流失结算：只减不增，流失量计入时间线 */
function reconcileOpen(): void {
  if (lab.mode !== 'open') return
  const eq = computeScene(lab.preset, lab.theta, lab.V, 'open')
  const vmax = eq.VmaxOpen
  if (lab.V > vmax + 1e-9) {
    lab.lost += lab.V - vmax
    lab.V = vmax
  }
}

/**
 * 所有角度变化的唯一入口：更新姿态与水量，并把姿态记入演示时间线。
 * 若时间线游标停在历史中间，新角度会截断其后的旧分支——
 * “从选中的那一刻继续算”。
 */
function applyAngle(rawTheta: number): void {
  lab.theta = normalizeTheta(rawTheta)
  reconcileOpen()

  if (lab.frames.length > 0) {
    if (lab.cursor >= 0 && lab.cursor < lab.frames.length - 1) {
      lab.frames.splice(lab.cursor + 1)
    }
    lab.frames.push(snapshot())
    lab.cursor = lab.frames.length - 1
  }
}

export const actions = {
  // ---------- 盒子 / 倒水 ----------
  selectPreset(id: string): void {
    actions.demoPause()
    lab.presetId = id
    const p = lab.preset
    lab.pourMl = p.suggestedPour
    lab.V = p.suggestedPour
    lab.lost = 0
    lab.theta = 0
    lab.selectedHitId = null
    lab.frames = []
    lab.cursor = -1
  },

  setPourDraft(ml: number): void {
    const cap = CAPACITY_ML(lab.preset)
    lab.pourMl = Math.min(Math.max(Math.round(ml), 0), cap)
  },

  /** 按下“倒入”：以指定体积开始一次全新实验 */
  pour(): void {
    actions.demoPause()
    lab.V = lab.pourMl
    lab.lost = 0
    lab.theta = 0
    lab.selectedHitId = null
    lab.frames = []
    lab.cursor = -1
  },

  quickPour(frac: number): void {
    const cap = CAPACITY_ML(lab.preset)
    lab.pourMl = Math.round(cap * frac)
    actions.pour()
  },

  setMode(mode: Mode): void {
    lab.mode = mode
    // 切到开口时，若当前姿态已超过开口极限，立即开始流失
    reconcileOpen()
  },

  selectHit(id: string | null): void {
    lab.selectedHitId = id
  },

  setZoom(z: number): void {
    lab.zoom = Math.min(2.4, Math.max(0.6, z))
  },
  zoomBy(factor: number): void {
    actions.setZoom(lab.zoom * factor)
  },

  // ---------- 旋转 ----------
  rotateBy(deltaDeg: number): void {
    applyAngle(lab.theta + deltaDeg)
  },

  setTheta(theta: number): void {
    applyAngle(theta)
  },

  // ---------- 逐步演示时间线 ----------
  /** 重置演示：回到竖直、使用当前倒入量与模式，建立第 0 帧 */
  demoReset(): void {
    actions.demoPause()
    lab.theta = 0
    lab.V = lab.pourMl
    lab.lost = 0
    lab.selectedHitId = null
    lab.frames = [snapshot()]
    lab.cursor = 0
  },

  /** 拖时间轴回看：恢复该帧的姿态与水量（不截断，等下次推进时再分支） */
  demoSeek(i: number): void {
    actions.demoPause()
    const idx = Math.min(Math.max(i, 0), lab.frames.length - 1)
    const f = lab.frames[idx]
    if (!f) return
    lab.cursor = idx
    lab.theta = f.theta
    lab.V = f.V
    lab.lost = f.lost
  },

  /** 单步推进一帧（从游标处继续；若回看过去则在此分支） */
  demoStep(): void {
    if (lab.frames.length === 0) actions.demoReset()
    const next = lab.theta + lab.dir * lab.stepDeg
    const limit = lab.dir * lab.maxDeg
    if ((lab.dir > 0 && next >= lab.maxDeg) || (lab.dir < 0 && next <= -lab.maxDeg)) {
      applyAngle(limit)
      actions.demoPause()
      return
    }
    applyAngle(next)
    if (Math.abs(lab.theta) >= 180) actions.demoPause()
  },

  demoPlay(): void {
    if (lab.playing) return
    if (lab.frames.length === 0) actions.demoReset()
    // 若已在时间线末尾且到达目标角，重播前先回到第 0 帧
    if (lab.cursor === lab.frames.length - 1 && Math.abs(lab.theta) >= lab.maxDeg - 1e-9) {
      actions.demoSeek(0)
    }
    lab.playing = true
    stopTimer()
    timer = setInterval(() => actions.demoStep(), TICK_MS)
  },

  demoPause(): void {
    lab.playing = false
    stopTimer()
  },

  togglePlay(): void {
    if (lab.playing) actions.demoPause()
    else actions.demoPlay()
  },

  setDir(d: 1 | -1): void {
    lab.dir = d
  },

  setStep(deg: number): void {
    lab.stepDeg = deg
  },

  setMaxDeg(deg: number): void {
    lab.maxDeg = deg
  },

  /** 跳到首次溢流的前一帧（“溢出前一刻”）；没有溢流则跳到末帧 */
  jumpPreSpill(): void {
    const first = lab.frames.findIndex((f) => f.spill)
    if (first > 0) actions.demoSeek(first - 1)
    else if (first === 0) actions.demoSeek(0)
    else actions.demoSeek(lab.frames.length - 1)
  },

  /** 首次溢流帧下标，-1 表示当前记录中尚无溢流 */
  firstSpillIndex(): number {
    return lab.frames.findIndex((f) => f.spill)
  },

  // ---------- 冻结姿态对比 ----------
  freezeSlot(id: 'A' | 'B'): void {
    lab.freezes[id] = {
      id,
      presetId: lab.presetId,
      mode: lab.mode,
      theta: lab.theta,
      V: lab.V,
      lost: lab.lost,
      pourMl: lab.pourMl,
    }
  },

  clearFreeze(id: 'A' | 'B'): void {
    lab.freezes[id] = null
  },

  restoreFreeze(id: 'A' | 'B'): void {
    const f = lab.freezes[id]
    if (!f) return
    actions.demoPause()
    lab.presetId = f.presetId
    lab.mode = f.mode
    lab.pourMl = f.pourMl
    lab.theta = f.theta
    lab.V = f.V
    lab.lost = f.lost
    lab.selectedHitId = null
    lab.frames = []
    lab.cursor = -1
  },

  // ---------- 例题载入 ----------
  loadExample(ex: HandExample): void {
    actions.demoPause()
    lab.presetId = ex.presetId
    lab.mode = ex.mode
    lab.pourMl = ex.pourMl
    lab.V = ex.pourMl
    lab.lost = 0
    lab.theta = 0
    lab.selectedHitId = null
    lab.frames = []
    lab.cursor = -1
    applyAngle(ex.thetaDeg)
  },
}

// 初始即准备好一条竖直第 0 帧，演示时间轴开箱可用
actions.demoReset()

export type Lab = typeof lab
