/**
 * error-nav —— 与具体业务无关的「错误摘要 + 稳定锚点定位」内核。
 *
 * 设计要点：
 * 1. 每条问题(Issue)有稳定 id 与 fieldKey。列表顺序、文案序号(图注 2)
 *    可以随数据变化，但 fieldKey 绑定的是业务身份(如图注 uid)而不是下标，
 *    所以交换顺序 / 删除条目后摘要依然能找到眼下的字段。
 * 2. 导航只依赖 hub 中注册的 FieldAnchor：切换步骤、展开折叠区、聚焦控件
 *    都是可插拔的 reveal / stepNavigator 钩子。
 * 3. 异步校验用「会话 + 代次(generation)」丢弃过期结果，见 FormErrorController。
 */
import type { Ref } from 'vue'

/** 问题来源：同步规则 / 延迟的本地模拟或远端检查 */
export type IssueSource = 'sync' | 'async'

export interface Issue {
  /**
   * 稳定身份。同一字段的同一条规则在多轮提交间保持不变，
   * 例如 `wizard.caption.cap_3.text:required`。
   * 不要用数组下标拼 id —— 重排后身份就断了。
   */
  id: string
  /** 锚点字段的稳定 key，对应控件上的 data-field-key 与注册的 FieldAnchor */
  fieldKey: string
  /** 规则标识，如 required / dpi / occupied-code */
  ruleId: string
  /** 给用户看的完整描述（可随当前顺序/条件重新生成，例如「图注 2」） */
  message: string
  /** 位置标签，如「第 2 步 · 图片与图注 · 图注 2」 */
  location?: string
  /** 所在步骤（1-based）；单页表单可省略 */
  step?: number
  source?: IssueSource
  /** 摘要排序权重，越小越靠前；默认按发布顺序 */
  order?: number
}

/** 字段锚点：把一个稳定 fieldKey 连接到「怎么找到并聚焦它」 */
export interface FieldAnchor {
  key: string
  /** 所在步骤；hub 的 stepNavigator 会先切到该步骤 */
  step?: number
  /** 展开藏起来的部分（折叠面板等）；可等待 DOM 更新 */
  reveal?: () => void | Promise<void>
  /**
   * 自定义聚焦逻辑；返回被聚焦的元素（可选，用于高亮）。
   * 不提供时 hub 在表单根内查找 `[data-field-key="key"]`。
   */
  focus?: () => HTMLElement | null | void
}

export interface LocateResult {
  ok: boolean
  element?: HTMLElement | null
  reason?: 'not-found' | 'no-anchor' | 'focus-failed'
}

export type StepNavigator = (issue: Issue) => void | Promise<void>

/** 供组件 inject 的 key */
export const ERROR_HUB_KEY: symbol = Symbol('error-hub')

/** 模板里绑定 aria 属性时用的安全 id 片段 */
export function fieldDomId(fieldKey: string): string {
  return `field-error-${fieldKey.replace(/[^a-zA-Z0-9_-]/g, '_')}`
}

export type { Ref }
