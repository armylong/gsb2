import { describe, expect, it } from 'vitest'
import {
  buildWizardAsyncTasks,
  captionIndexOf,
  computeDpi,
  createWizardDemoState,
  createWizardEmptyState,
  validateWizard,
  WIZARD_KEYS,
} from './wizardForm'
import { createShortDemoState, validateShortForm } from './shortForm'

describe('短表单规则', () => {
  it('示例草稿产出 4 条同步问题，字段 key 稳定', () => {
    const issues = validateShortForm(createShortDemoState())
    const keys = issues.map((i) => i.fieldKey)
    expect(keys).toEqual([
      'short.title',
      'short.org',
      'short.phone',
      'short.email',
    ])
    expect(issues[0].message).toContain('4 个字符')
    // 预约码格式合法，同步层不报；异步查重单独负责
    expect(keys).not.toContain('short.bookingCode')
  })

  it('全部合法时无问题', () => {
    const s = createShortDemoState()
    Object.assign(s, {
      title: '智能学院成果展',
      org: '计算机学院',
      contactName: '李老师',
      phone: '13800138000',
      email: 'li@college.edu.cn',
      bookingCode: 'ZB-1024',
    })
    expect(validateShortForm(s)).toHaveLength(0)
  })
})

describe('两步表单规则（需求 2/3）', () => {
  it('示例草稿的同步问题覆盖：标题、条件标语、跨数值 DPI、空图注', () => {
    const issues = validateWizard(createWizardDemoState())
    const byKey = new Map(issues.map((i) => [i.fieldKey, i]))

    expect(byKey.get(WIZARD_KEYS.title)?.message).toContain('6 个字符')
    expect(byKey.get(WIZARD_KEYS.bannerSlogan)).toBeDefined()
    expect(byKey.get(WIZARD_KEYS.imageWidth)?.ruleId).toBe('cross-dpi')
    expect(byKey.get(WIZARD_KEYS.imageWidth)?.message).toContain('600px')
    expect(byKey.get(WIZARD_KEYS.imageWidth)?.message).toContain('120cm')
    // 空图注是 cap_demo_b，当前序号 2
    const emptyCaption = byKey.get(WIZARD_KEYS.captionText('cap_demo_b'))
    expect(emptyCaption).toBeDefined()
    expect(emptyCaption?.location).toContain('图注 2')
    // 含待定词的 c3 同步层通过（交给异步校对）
    expect(byKey.get(WIZARD_KEYS.captionText('cap_demo_c'))).toBeUndefined()
  })

  it('条件必填：非 banner 版面不要求通栏标语；切回 banner 又出现', () => {
    const s = createWizardDemoState()
    s.layout = 'portrait'
    expect(validateWizard(s).some((i) => i.fieldKey === WIZARD_KEYS.bannerSlogan)).toBe(false)

    s.layout = 'banner'
    expect(validateWizard(s).some((i) => i.fieldKey === WIZARD_KEYS.bannerSlogan)).toBe(true)

    s.bannerSlogan = '明德笃学'
    expect(validateWizard(s).some((i) => i.fieldKey === WIZARD_KEYS.bannerSlogan)).toBe(false)
  })

  it('双数值 DPI 联算随第 1 步板宽与版面门槛变化', () => {
    expect(computeDpi(600, 120) ?? 0).toBeCloseTo(12.7, 0)
    expect(computeDpi(8000, 120) ?? 0).toBeCloseTo(169.3, 0)
    expect(computeDpi('', 120) as unknown).toBeNull()
    expect(computeDpi(600, 0)).toBeNull()

    const s = createWizardDemoState()
    // 板宽加大 → 同样像素下 DPI 更低，错误文案中的数值随之更新
    s.boardWidthCm = '240'
    const issue = validateWizard(s).find((i) => i.ruleId === 'cross-dpi')
    expect(issue?.message).toContain('240cm')
    expect(issue?.message).toContain('≈ 6 DPI')

    // 像素加大到足够高、板宽回到 120cm → 联算通过（8000px ≈ 169 DPI ≥ 120）
    s.boardWidthCm = '120'
    s.imageWidthPx = '8000'
    expect(validateWizard(s).some((i) => i.ruleId === 'cross-dpi')).toBe(false)
  })

  it('图注交换顺序：fieldKey/id 绑 uid 不变，展示序号随当前顺序更新', () => {
    const s = createWizardDemoState()
    expect(captionIndexOf(s, 'cap_demo_b')).toBe(2)
    expect(captionIndexOf(s, 'cap_demo_c')).toBe(3)

    // 模拟把 c2 与 c3 交换
    const [b, c] = [s.captions[1], s.captions[2]]
    s.captions[1] = c
    s.captions[2] = b

    expect(captionIndexOf(s, 'cap_demo_c')).toBe(2)
    expect(captionIndexOf(s, 'cap_demo_b')).toBe(3)

    const issues = validateWizard(s)
    const bIssue = issues.find((i) => i.fieldKey === WIZARD_KEYS.captionText('cap_demo_b'))
    const cAsyncSpec = buildWizardAsyncTasks(s).find(
      (t) => t.issueId === `${WIZARD_KEYS.captionText('cap_demo_c')}:proof`,
    )
    expect(bIssue?.location).toContain('图注 3')
    expect(cAsyncSpec).toBeDefined()
    // 异步文案通过 toIssue 用最新状态派生 → 序号变成 2
    const draft = cAsyncSpec!.toIssue({ ok: false, hit: '待定', text: '图注待定：图书馆自习区' }, s)
    expect(draft?.message).toContain('图注 2')
    expect(draft?.message).toContain('cap_demo_c')
  })

  it('删除一条图注后，其同步问题与异步任务规格都消失，其余 uid 不受影响', () => {
    const s = createWizardDemoState()
    s.captions = s.captions.filter((c) => c.uid !== 'cap_demo_b')
    const captionSyncKeys = validateWizard(s)
      .map((i) => i.fieldKey)
      .filter((k) => k.startsWith('wizard.caption.'))
    // 被删的空图注是唯一有同步图注错误的条目；c1/c3 文字非空（c3 走异步校对）
    expect(captionSyncKeys).toEqual([])

    const taskIds = buildWizardAsyncTasks(s).map((t) => t.issueId)
    expect(taskIds).not.toContain(`${WIZARD_KEYS.captionText('cap_demo_b')}:proof`)
    expect(taskIds).toContain(`${WIZARD_KEYS.captionText('cap_demo_c')}:proof`)
    expect(taskIds).toContain(`${WIZARD_KEYS.captionText('cap_demo_a')}:proof`)
  })

  it('空状态表单在未选版面时不产生条件标语问题，但会要求选版面', () => {
    const s = createWizardEmptyState()
    const issues = validateWizard(s)
    expect(issues.some((i) => i.fieldKey === WIZARD_KEYS.layout)).toBe(true)
    expect(issues.some((i) => i.fieldKey === WIZARD_KEYS.bannerSlogan)).toBe(false)
  })
})
