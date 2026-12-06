import { reactive } from 'vue'

/**
 * 实验台全局状态：
 *  - 模拟视口档位 / 转屏 / 模拟软键盘高度
 *  - 保存脚本开关（下一次失败、下一次迟到）
 *  - 重新开始信号（resetTick 自增，各示例页 watch 后重置自身表单）
 *  - 回执日志、临时提示、布局探针结果
 *
 * 这是演示用的“设备模拟器控制台”，与可复用的 BottomSheet 组件解耦：
 * 真实手机上 BottomSheet 默认通过 visualViewport 自动感知键盘，
 * 只有在本实验台的模拟舞台里才显式传入 keyboardInset。
 */

export type ViewportPreset = 'desktop' | 'phone390' | 'phone360' | 'phone320'

export interface ViewportBase {
  label: string
  width: number
  height: number
}

export const VIEWPORT_PRESETS: Record<ViewportPreset, ViewportBase> = {
  desktop: { label: '桌面', width: 1080, height: 760 },
  phone390: { label: '390', width: 390, height: 844 },
  phone360: { label: '360', width: 360, height: 740 },
  phone320: { label: '320', width: 320, height: 568 },
}

/** 模拟键盘档位（原始高度，px）。实际渲染高度会被舞台高度钳制。 */
export const KEYBOARD_OPTIONS: ReadonlyArray<{ label: string; value: number; testId: string }> = [
  { label: '收起', value: 0, testId: 'kb-0' },
  { label: '短键 260', value: 260, testId: 'kb-260' },
  { label: '常规 360', value: 360, testId: 'kb-360' },
  { label: '半屏 460', value: 460, testId: 'kb-460' },
]

/** 聚焦输入框时自动弹起的键盘高度。 */
export const AUTO_KEYBOARD_HEIGHT = 320

export type ReceiptStatus = 'pending' | 'ok' | 'failed' | 'stale'

export interface ReceiptEntry {
  id: number
  receiptId: string
  scene: string
  status: ReceiptStatus
  message: string
  at: string
}

export interface ProbeState {
  /** closed = 弹层未开；actions = 底部操作区；errors = 错误摘要视图 */
  mode: 'closed' | 'actions' | 'errors'
  ok: boolean
  gap: number | null
  hitTag: string
  backgroundLocked: boolean
  screenW: number
  screenH: number
  keyboardH: number
}

export interface ToastState {
  id: number
  message: string
  tone: 'info' | 'success' | 'warn'
}

let receiptSeq = 0
let toastSeq = 0
let toastTimer: ReturnType<typeof setTimeout> | null = null

export const lab = reactive({
  preset: 'phone390' as ViewportPreset,
  rotated: false,
  kbHeight: 0,
  kbFollowFocus: true,
  nextSaveFails: false,
  nextSaveLate: false,
  resetTick: 0,
  receipts: [] as ReceiptEntry[],
  toast: null as ToastState | null,
  screenSize: { w: 390, h: 700 },
  probe: {
    mode: 'closed',
    ok: false,
    gap: null,
    hitTag: '',
    backgroundLocked: false,
    screenW: 390,
    screenH: 700,
    keyboardH: 0,
  } as ProbeState,
})

/**
 * 键盘实际占位（px）。
 * 1. 不超过实验台选择的原始高度；
 * 2. 给弹层保留至少约 190px（标题 + 操作区 + 一小段内容）；
 * 3. 横屏（转屏）时真实软键盘本身更矮，按舞台高度 42% 再钳一次。
 * 注意：舞台尺寸必须来自稳定的外部容器测量（见 LabStage），
 * 不能用“被尺寸计算驱动的设备框自身”做反馈测量。
 */
export function effectiveKbHeight(): number {
  const stageH = lab.screenSize.h || 700
  const reserve = 190
  const maxByStage = stageH - reserve
  const maxByOrientation = lab.rotated ? Math.round(stageH * 0.42) : Number.POSITIVE_INFINITY
  return Math.max(0, Math.min(lab.kbHeight, maxByStage, maxByOrientation))
}

export function logReceipt(entry: Omit<ReceiptEntry, 'id' | 'at'>): ReceiptEntry {
  const now = new Date()
  const at = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(
    now.getSeconds(),
  ).padStart(2, '0')}`
  const full: ReceiptEntry = { ...entry, id: ++receiptSeq, at }
  lab.receipts.push(full)
  if (lab.receipts.length > 40) lab.receipts.splice(0, lab.receipts.length - 40)
  return full
}

export function clearReceipts(): void {
  lab.receipts.splice(0, lab.receipts.length)
}

export function notify(message: string, tone: ToastState['tone'] = 'info'): void {
  toastSeq += 1
  lab.toast = { id: toastSeq, message, tone }
  if (toastTimer) clearTimeout(toastTimer)
  toastTimer = setTimeout(() => {
    lab.toast = null
  }, 5200)
}

/** 全局“重新开始”：保留视口/键盘等复现环境，清空场景脚本与日志，并通知各页重置。 */
export function requestReset(): void {
  lab.resetTick += 1
  lab.nextSaveFails = false
  lab.nextSaveLate = false
  lab.kbHeight = 0
  clearReceipts()
  notify('已重新开始：两个示例的填写内容、保存状态与回执记录都已重置', 'success')
}
