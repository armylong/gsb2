import type { AsyncTaskSpec, IssueDraft } from '../error-nav/FormErrorController'
import type { Issue } from '../error-nav/types'
import { mockCaptionProofread, mockCodeUniqueness } from '../mock/localChecks'

/**
 * 示例表单二：分两步的展板介绍表。
 * 包含：步骤切换、默认收起的折叠区域、可增减/排序的图注栏（稳定 uid）、
 * 选了版面才出现的条件必填项、需要同时看两项数值的分辨率(DPI)联合校验、
 * 以及两条延迟异步检查（编号查重 + 逐条图注校对）。
 */

export type LayoutValue = '' | 'portrait' | 'landscape' | 'banner'

export interface CaptionItem {
  /** 稳定身份：重排 / 交换都不变；摘要锚点绑它，而不是数组下标 */
  uid: string
  text: string
}

export interface WizardState {
  title: string
  boardCode: string
  layout: LayoutValue
  /** 展板宽度 / 高度（cm，用字符串承载输入，校验时解析） */
  boardWidthCm: string
  boardHeightCm: string
  imageName: string
  /** 图片像素宽 / 高（字符串） */
  imageWidthPx: string
  imageHeightPx: string
  captions: CaptionItem[]
  /** 仅 layout === 'banner'（长条通栏）时出现并必填 */
  bannerSlogan: string
}

export const WIZARD_KEYS = {
  title: 'wizard.title',
  boardCode: 'wizard.boardCode',
  layout: 'wizard.layout',
  boardWidth: 'wizard.boardWidthCm',
  boardHeight: 'wizard.boardHeightCm',
  imageName: 'wizard.imageName',
  imageWidth: 'wizard.imageWidthPx',
  imageHeight: 'wizard.imageHeightPx',
  bannerSlogan: 'wizard.bannerSlogan',
  captionText: (uid: string) => `wizard.caption.${uid}.text`,
} as const

export interface LayoutOption {
  value: Exclude<LayoutValue, ''>
  label: string
  desc: string
  widthCm: number
  heightCm: number
  /** 该版面的打印分辨率下限（DPI）：通栏观看距离远，门槛略低 */
  minDpi: number
  /** 是否需要通栏标语 */
  requiresSlogan: boolean
}

export const LAYOUT_OPTIONS: LayoutOption[] = [
  { value: 'portrait', label: '竖版展板', desc: '90 × 120 cm，适合门厅立架', widthCm: 90, heightCm: 120, minDpi: 150, requiresSlogan: false },
  { value: 'landscape', label: '横版展板', desc: '120 × 90 cm，适合墙面横挂', widthCm: 120, heightCm: 90, minDpi: 150, requiresSlogan: false },
  { value: 'banner', label: '长条通栏', desc: '240 × 80 cm，适合走廊通栏', widthCm: 240, heightCm: 80, minDpi: 120, requiresSlogan: true },
]

export function layoutOption(value: LayoutValue): LayoutOption | undefined {
  return LAYOUT_OPTIONS.find((l) => l.value === value)
}

export const WIZARD_CODE_RE = /^[A-Z]{2}-\d{4}$/
const CM_PER_INCH = 2.54
const CAPTION_MIN_LEN = 2

let captionSeq = 0
export function createCaptionUid(): string {
  captionSeq += 1
  return `cap_${Date.now().toString(36)}_${captionSeq}_${Math.random().toString(36).slice(2, 6)}`
}

/** 预填的问题草稿：错误分布在两个步骤与两个折叠区里 */
export function createWizardDemoState(): WizardState {
  return {
    title: '学院展板', // 仅 4 字，要求 ≥ 6
    boardCode: 'ZB-2026', // 格式合法，异步查重占用
    layout: 'banner', // 已选长条通栏 → 通栏标语字段存在但为空（藏在折叠区）
    boardWidthCm: '120',
    boardHeightCm: '80',
    imageName: '校园大门.jpg',
    imageWidthPx: '600', // 与 120cm 联算只有约 13 DPI
    imageHeightPx: '400',
    captions: [
      { uid: 'cap_demo_a', text: '校门正门全景' },
      { uid: 'cap_demo_b', text: '' }, // 图注 2 为空
      { uid: 'cap_demo_c', text: '图注待定：图书馆自习区' }, // 图注 3 含占位词（异步）
    ],
    bannerSlogan: '', // 条件必填，藏在「版面附加设置」折叠区
  }
}

export function createWizardEmptyState(): WizardState {
  return {
    title: '',
    boardCode: '',
    layout: '',
    boardWidthCm: '',
    boardHeightCm: '',
    imageName: '',
    imageWidthPx: '',
    imageHeightPx: '',
    captions: [
      { uid: 'cap_demo_a', text: '' },
      { uid: 'cap_demo_b', text: '' },
    ],
    bannerSlogan: '',
  }
}

/** 由图片像素宽与展板宽(cm)计算 DPI —— 两个数值缺一不可 */
export function computeDpi(imageWidthPx: number, boardWidthCm: number): number | null {
  if (!Number.isFinite(imageWidthPx) || !Number.isFinite(boardWidthCm) || imageWidthPx <= 0 || boardWidthCm <= 0) {
    return null
  }
  return imageWidthPx / (boardWidthCm / CM_PER_INCH)
}

/** 图注在当前列表中的 1-based 序号（展示用；定位永远走 uid key） */
export function captionIndexOf(state: WizardState, uid: string): number {
  return state.captions.findIndex((c) => c.uid === uid) + 1
}

/**
 * 同步校验。顺序即摘要顺序（order 显式指定，按步骤与视觉位置）。
 * 每次编辑 / 结构变化后全量重算，因此条件项与联算结果始终随当前状态更新。
 */
export function validateWizard(s: WizardState): Issue[] {
  const issues: Issue[] = []
  const add = (issue: Omit<Issue, 'order'> & { order: number }): void => {
    issues.push(issue)
  }

  // —— 第 1 步：展板与版面 ——
  const title = s.title.trim()
  if (!title) {
    add({
      id: `${WIZARD_KEYS.title}:required`,
      fieldKey: WIZARD_KEYS.title,
      ruleId: 'required',
      step: 1,
      order: 10,
      location: '第 1 步 · 展板与版面',
      message: '展板标题不能为空。',
    })
  } else if (title.length < 6) {
    add({
      id: `${WIZARD_KEYS.title}:too-short`,
      fieldKey: WIZARD_KEYS.title,
      ruleId: 'min-length',
      step: 1,
      order: 10,
      location: '第 1 步 · 展板与版面',
      message: `展板标题至少 6 个字符，当前只有 ${title.length} 个（「${title}」）。`,
    })
  }

  const code = s.boardCode.trim().toUpperCase()
  if (!code) {
    add({
      id: `${WIZARD_KEYS.boardCode}:required`,
      fieldKey: WIZARD_KEYS.boardCode,
      ruleId: 'required',
      step: 1,
      order: 20,
      location: '第 1 步 · 展板与版面',
      message: '展板编号不能为空，格式为 ZB-2026 这样的两位字母-四位数字。',
    })
  } else if (!WIZARD_CODE_RE.test(code)) {
    add({
      id: `${WIZARD_KEYS.boardCode}:format`,
      fieldKey: WIZARD_KEYS.boardCode,
      ruleId: 'code-format',
      step: 1,
      order: 20,
      location: '第 1 步 · 展板与版面',
      message: `展板编号「${s.boardCode.trim()}」格式不正确，应为 ZB-1024 形式。`,
    })
  }

  if (!s.layout) {
    add({
      id: `${WIZARD_KEYS.layout}:required`,
      fieldKey: WIZARD_KEYS.layout,
      ruleId: 'required',
      step: 1,
      order: 30,
      location: '第 1 步 · 展板与版面',
      message: '请选择一种版面（竖版 / 横版 / 长条通栏）。',
    })
  }

  const widthCm = Number(s.boardWidthCm)
  if (s.boardWidthCm.trim() === '' || !Number.isFinite(widthCm)) {
    add({
      id: `${WIZARD_KEYS.boardWidth}:required`,
      fieldKey: WIZARD_KEYS.boardWidth,
      ruleId: 'number-required',
      step: 1,
      order: 40,
      location: '第 1 步 · 展板与版面',
      message: '请填写展板宽度（厘米）。',
    })
  } else if (widthCm < 20 || widthCm > 400) {
    add({
      id: `${WIZARD_KEYS.boardWidth}:range`,
      fieldKey: WIZARD_KEYS.boardWidth,
      ruleId: 'number-range',
      step: 1,
      order: 40,
      location: '第 1 步 · 展板与版面',
      message: `展板宽度 ${widthCm}cm 超出允许范围（20–400cm）。`,
    })
  }

  const heightCm = Number(s.boardHeightCm)
  if (s.boardHeightCm.trim() === '' || !Number.isFinite(heightCm)) {
    add({
      id: `${WIZARD_KEYS.boardHeight}:required`,
      fieldKey: WIZARD_KEYS.boardHeight,
      ruleId: 'number-required',
      step: 1,
      order: 50,
      location: '第 1 步 · 展板与版面',
      message: '请填写展板高度（厘米）。',
    })
  } else if (heightCm < 20 || heightCm > 400) {
    add({
      id: `${WIZARD_KEYS.boardHeight}:range`,
      fieldKey: WIZARD_KEYS.boardHeight,
      ruleId: 'number-range',
      step: 1,
      order: 50,
      location: '第 1 步 · 展板与版面',
      message: `展板高度 ${heightCm}cm 超出允许范围（20–400cm）。`,
    })
  }

  // —— 第 2 步：内容与素材 ——
  const layout = layoutOption(s.layout)

  // 条件必填：只有选了「长条通栏」才出现并要求填写通栏标语
  if (layout?.requiresSlogan && !s.bannerSlogan.trim()) {
    add({
      id: `${WIZARD_KEYS.bannerSlogan}:required`,
      fieldKey: WIZARD_KEYS.bannerSlogan,
      ruleId: 'conditional-required',
      step: 2,
      order: 60,
      location: '第 2 步 · 版面附加设置（折叠）',
      message: '已选择「长条通栏」版面，通栏主标语为必填项（在「版面附加设置」折叠区中）。',
    })
  }

  if (!s.imageName.trim()) {
    add({
      id: `${WIZARD_KEYS.imageName}:required`,
      fieldKey: WIZARD_KEYS.imageName,
      ruleId: 'required',
      step: 2,
      order: 70,
      location: '第 2 步 · 图片素材与图注（折叠）',
      message: '请填写主图文件名，便于印刷厂核对素材。',
    })
  }

  // 双数值联合校验：图片像素宽 + 第 1 步的展板宽度 → DPI，并随版面门槛变化
  const imgW = Number(s.imageWidthPx)
  const imgWidthRaw = s.imageWidthPx.trim()
  if (imgWidthRaw === '' || !Number.isFinite(imgW)) {
    add({
      id: `${WIZARD_KEYS.imageWidth}:required`,
      fieldKey: WIZARD_KEYS.imageWidth,
      ruleId: 'number-required',
      step: 2,
      order: 80,
      location: '第 2 步 · 图片素材与图注（折叠）',
      message: '请填写主图的像素宽度（px）。',
    })
  } else if (imgW <= 0) {
    add({
      id: `${WIZARD_KEYS.imageWidth}:range`,
      fieldKey: WIZARD_KEYS.imageWidth,
      ruleId: 'number-range',
      step: 2,
      order: 80,
      location: '第 2 步 · 图片素材与图注（折叠）',
      message: '主图像素宽度必须大于 0。',
    })
  } else if (widthCm > 0 && layout) {
    const dpi = computeDpi(imgW, widthCm)
    const minDpi = layout.minDpi
    if (dpi !== null && dpi < minDpi) {
      add({
        id: `${WIZARD_KEYS.imageWidth}:dpi`,
        fieldKey: WIZARD_KEYS.imageWidth,
        ruleId: 'cross-dpi',
        step: 2,
        order: 80,
        location: '第 2 步 · 图片素材与图注（折叠）',
        message:
          `分辨率不足：主图宽 ${imgW}px ÷ 展板宽 ${widthCm}cm（合 ${(widthCm / CM_PER_INCH).toFixed(1)} 英寸）` +
          `≈ ${Math.round(dpi)} DPI，低于「${layout.label}」要求的 ${minDpi} DPI。` +
          `可加大图片像素宽度，或回到第 1 步减小展板宽度。`,
      })
    }
  }

  const imgH = Number(s.imageHeightPx)
  const imgHeightRaw = s.imageHeightPx.trim()
  if (imgHeightRaw === '' || !Number.isFinite(imgH)) {
    add({
      id: `${WIZARD_KEYS.imageHeight}:required`,
      fieldKey: WIZARD_KEYS.imageHeight,
      ruleId: 'number-required',
      step: 2,
      order: 90,
      location: '第 2 步 · 图片素材与图注（折叠）',
      message: '请填写主图的像素高度（px）。',
    })
  } else if (imgH <= 0) {
    add({
      id: `${WIZARD_KEYS.imageHeight}:range`,
      fieldKey: WIZARD_KEYS.imageHeight,
      ruleId: 'number-range',
      step: 2,
      order: 90,
      location: '第 2 步 · 图片素材与图注（折叠）',
      message: '主图像素高度必须大于 0。',
    })
  }

  // —— 图注栏：序号只用于展示，锚点永远用 uid ——
  s.captions.forEach((cap, index) => {
    const key = WIZARD_KEYS.captionText(cap.uid)
    const ordinal = index + 1
    const text = cap.text.trim()
    if (!text) {
      add({
        id: `${key}:required`,
        fieldKey: key,
        ruleId: 'required',
        step: 2,
        order: 100 + index * 10,
        location: `第 2 步 · 图片素材与图注（折叠） · 图注 ${ordinal}`,
        message: `图注 ${ordinal} 的文字内容不能为空（这一条的稳定编号是 ${cap.uid}，排序变化不影响定位）。`,
      })
    } else if (text.length < CAPTION_MIN_LEN) {
      add({
        id: `${key}:too-short`,
        fieldKey: key,
        ruleId: 'min-length',
        step: 2,
        order: 100 + index * 10,
        location: `第 2 步 · 图片素材与图注（折叠） · 图注 ${ordinal}`,
        message: `图注 ${ordinal} 至少 ${CAPTION_MIN_LEN} 个字符，当前为「${text}」。`,
      })
    }
  })

  return issues
}

/** 异步任务：展板编号查重 1 条 + 每条图注的延迟校对 */
export function buildWizardAsyncTasks(s: WizardState): AsyncTaskSpec<WizardState>[] {
  const tasks: AsyncTaskSpec<WizardState>[] = []

  const code = s.boardCode.trim().toUpperCase()
  if (WIZARD_CODE_RE.test(code)) {
    tasks.push({
      issueId: `${WIZARD_KEYS.boardCode}:occupied`,
      deps: [WIZARD_KEYS.boardCode],
      run: () => mockCodeUniqueness(code, 950),
      toIssue: (raw) => {
        const result = raw as Awaited<ReturnType<typeof mockCodeUniqueness>>
        if (!result.occupied) return null
        return {
          fieldKey: WIZARD_KEYS.boardCode,
          ruleId: 'occupied-code',
          step: 1,
          order: 21,
          location: '第 1 步 · 展板与版面',
          message: `展板编号 ${result.code} 已被占用（本地模拟服务 409），请更换，例如 ZB-1024。`,
        } satisfies IssueDraft
      },
    })
  }

  for (const cap of s.captions) {
    const key = WIZARD_KEYS.captionText(cap.uid)
    const text = cap.text
    // 空文本交给同步必填规则，不重复跑校对
    if (!text.trim()) continue
    tasks.push({
      issueId: `${key}:proof`,
      lane: `caption-proof:${cap.uid}`,
      deps: [key],
      run: () => mockCaptionProofread(text, 800 + (cap.uid.length % 5) * 120),
      toIssue: (raw, state) => {
        const result = raw as Awaited<ReturnType<typeof mockCaptionProofread>>
        if (result.ok) return null
        const ordinal = captionIndexOf(state, cap.uid)
        return {
          fieldKey: key,
          ruleId: 'caption-proof',
          step: 2,
          order: 100 + (ordinal - 1) * 10 + 1,
          location: `第 2 步 · 图片素材与图注（折叠） · 图注 ${ordinal}`,
          message:
            `图注 ${ordinal} 含占位/待定字样「${result.hit}」，延迟校对未通过；` +
            `请改成完整说明（该条身份 ${cap.uid}，交换顺序后仍定位到这一条）。`,
        } satisfies IssueDraft
      },
    })
  }

  return tasks
}
