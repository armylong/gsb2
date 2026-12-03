import type { AsyncTaskSpec, IssueDraft } from '../error-nav/FormErrorController'
import type { Issue } from '../error-nav/types'
import { mockCodeUniqueness } from '../mock/localChecks'

/**
 * 示例表单一：短表单（单页）。
 * 字段少，但同样走 error-nav 内核，用来证明方案不依赖多步/折叠。
 */

export interface ShortFormState {
  title: string
  org: string
  contactName: string
  phone: string
  email: string
  bookingCode: string
}

/** 稳定字段 key —— 模板 data-field-key、锚点、异步 deps 都用它 */
export const SHORT_KEYS = {
  title: 'short.title',
  org: 'short.org',
  contactName: 'short.contactName',
  phone: 'short.phone',
  email: 'short.email',
  bookingCode: 'short.bookingCode',
} as const

export const SHORT_EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/
export const SHORT_PHONE_RE = /^(1[3-9]\d{9}|0\d{2,3}-?\d{7,8})$/
export const SHORT_CODE_RE = /^[A-Z]{2}-\d{4}$/

/** 预填的「有问题的草稿」：提交后能一次性看到各类典型错误 */
export function createShortDemoState(): ShortFormState {
  return {
    title: '院展', // 不足 4 字
    org: '   ', // 空白
    contactName: '李老师',
    phone: '13800', // 手机号格式错误
    email: 'zhang@example', // 缺少域名后缀
    bookingCode: 'ZB-2026', // 格式合法，但模拟查重显示已占用
  }
}

export function createShortEmptyState(): ShortFormState {
  return { title: '', org: '', contactName: '', phone: '', email: '', bookingCode: '' }
}

/** 同步规则：返回的 Issue 带稳定 id 与排序权重 */
export function validateShortForm(s: ShortFormState): Issue[] {
  const issues: Issue[] = []
  let order = 0
  const add = (issue: Omit<Issue, 'order'>): void => {
    issues.push({ ...issue, order: order++ })
  }

  const title = s.title.trim()
  if (!title) {
    add({
      id: `${SHORT_KEYS.title}:required`,
      fieldKey: SHORT_KEYS.title,
      ruleId: 'required',
      location: '展板信息',
      message: '展板标题不能为空。',
    })
  } else if (title.length < 4) {
    add({
      id: `${SHORT_KEYS.title}:too-short`,
      fieldKey: SHORT_KEYS.title,
      ruleId: 'min-length',
      location: '展板信息',
      message: `展板标题至少 4 个字符，当前只有 ${title.length} 个字符（「${title}」）。`,
    })
  }

  if (!s.org.trim()) {
    add({
      id: `${SHORT_KEYS.org}:required`,
      fieldKey: SHORT_KEYS.org,
      ruleId: 'required',
      location: '展板信息',
      message: '主办单位不能为空，请填写学院或部门全称。',
    })
  }

  if (!s.contactName.trim()) {
    add({
      id: `${SHORT_KEYS.contactName}:required`,
      fieldKey: SHORT_KEYS.contactName,
      ruleId: 'required',
      location: '联系方式',
      message: '联系人姓名不能为空。',
    })
  }

  const phone = s.phone.trim()
  if (!phone) {
    add({
      id: `${SHORT_KEYS.phone}:required`,
      fieldKey: SHORT_KEYS.phone,
      ruleId: 'required',
      location: '联系方式',
      message: '联系电话不能为空。',
    })
  } else if (!SHORT_PHONE_RE.test(phone)) {
    add({
      id: `${SHORT_KEYS.phone}:format`,
      fieldKey: SHORT_KEYS.phone,
      ruleId: 'phone-format',
      location: '联系方式',
      message: `电话「${phone}」格式不正确，请填 11 位手机号或区号-座机号（如 010-88886666）。`,
    })
  }

  const email = s.email.trim()
  if (!email) {
    add({
      id: `${SHORT_KEYS.email}:required`,
      fieldKey: SHORT_KEYS.email,
      ruleId: 'required',
      location: '联系方式',
      message: '联系邮箱不能为空。',
    })
  } else if (!SHORT_EMAIL_RE.test(email)) {
    add({
      id: `${SHORT_KEYS.email}:format`,
      fieldKey: SHORT_KEYS.email,
      ruleId: 'email-format',
      location: '联系方式',
      message: `邮箱「${email}」格式不正确，应类似 name@college.edu.cn。`,
    })
  }

  const code = s.bookingCode.trim().toUpperCase()
  if (!code) {
    add({
      id: `${SHORT_KEYS.bookingCode}:required`,
      fieldKey: SHORT_KEYS.bookingCode,
      ruleId: 'required',
      location: '预约编号',
      message: '预约码不能为空，格式为两位字母-四位数字，如 ZB-1024。',
    })
  } else if (!SHORT_CODE_RE.test(code)) {
    add({
      id: `${SHORT_KEYS.bookingCode}:format`,
      fieldKey: SHORT_KEYS.bookingCode,
      ruleId: 'code-format',
      location: '预约编号',
      message: `预约码「${s.bookingCode.trim()}」格式不正确，应为 ZB-1024 这样的形式。`,
    })
  }

  return issues
}

/** 异步任务：预约码查重（带 ~900ms 本地延迟） */
export function buildShortAsyncTasks(s: ShortFormState): AsyncTaskSpec<ShortFormState>[] {
  const code = s.bookingCode.trim().toUpperCase()
  if (!SHORT_CODE_RE.test(code)) return []
  return [
    {
      issueId: `${SHORT_KEYS.bookingCode}:occupied`,
      deps: [SHORT_KEYS.bookingCode],
      run: () => mockCodeUniqueness(code, 900),
      toIssue: (raw) => {
        const result = raw as Awaited<ReturnType<typeof mockCodeUniqueness>>
        if (!result.occupied) return null
        return {
          fieldKey: SHORT_KEYS.bookingCode,
          ruleId: 'occupied-code',
          location: '预约编号',
          order: 40,
          message: `预约码 ${result.code} 已被另一块展板占用（本地模拟服务返回 409）。换一个未使用的码，例如 ZB-1024。`,
        } satisfies IssueDraft
      },
    },
  ]
}
