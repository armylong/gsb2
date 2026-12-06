/**
 * 标签领域的纯逻辑：标识、粘贴切分、同义名归并、去重与导入明细。
 * 不依赖 React，方便单测与复用。
 */

import { normalizeKey, type CatalogIndex } from '../data/teachingAids'

/** 一枚标签的运行时数据 */
export interface TagItem {
  /** 实例唯一 id（同一规范项的不同标签实例也靠它区分） */
  id: string
  /** 标签上显示的文字（可被编辑） */
  label: string
  /** 命中的内置规范项 id；存在时按它做跨文字去重 */
  canonicalId?: string
  /** 命中的规范名，用于解释「为什么没多一枚」 */
  canonicalName?: string
  /** 是否来自内置词库匹配 */
  linked?: boolean
  /** 固定标签：不可移除（演示用） */
  locked?: boolean
  /** 来源，仅用于展示/调试 */
  origin?: 'seed' | 'typed' | 'suggestion' | 'paste'
}

export type IssueReason = 'empty' | 'duplicate'

export interface ImportIssue {
  id: string
  /** 粘贴片段原文；空项时为空字符串 */
  raw: string
  reason: IssueReason
  /** duplicate 时的去重口径 */
  duplicateKind?: 'same-item' | 'same-text'
  /** 给用户看的解释 */
  message: string
  /** 可定位的已有标签 id */
  existingTagId?: string
  existingLabel?: string
  /** 是否与本次粘贴中刚加入的标签重复 */
  batch?: boolean
}

export interface ImportPlan {
  total: number
  added: TagItem[]
  issues: ImportIssue[]
}

/** 一次粘贴在界面上留存的明细（含已加入词的展示信息） */
export interface ImportReport {
  id: string
  createdAt: number
  sourceLabel: string
  total: number
  addedLabels: string[]
  addedIds: string[]
  issues: ImportIssue[]
}

let idCounter = 0

/** 生成实例 id；优先用平台随机 UUID，兜底用计数器 + 随机串 */
export function uid(prefix = 'tag'): string {
  idCounter += 1
  const rand =
    typeof crypto !== 'undefined' && 'randomUUID' in crypto
      ? crypto.randomUUID().slice(0, 8)
      : Math.random().toString(36).slice(2, 10)
  return `${prefix}_${Date.now().toString(36)}_${idCounter}_${rand}`
}

/** 分隔符：换行、中英文逗号、顿号、分号、竖线、制表符 */
const SEPARATOR_CHAR = /[\n,，、;；|｜\t]/

/**
 * 把一段粘贴文本切成候选词。
 * 支持换行、中英文逗号、顿号、分号、竖线、制表符作为分隔。
 * 先归一化 CRLF；切分后只去掉首尾各一个由复制边界分隔符产生的空段
 * （例如复制多行时末尾的换行），而连续分隔符产生的内部空段（如 `a；；b`
 * 中间的空段、`a,,b` 里的空单元格）保留下来，作为明细里的「空项」。
 */
export function parsePasteText(raw: string): string[] {
  const normalized = raw.replace(/\r\n?/g, '\n')
  const parts = normalized.split(SEPARATOR_CHAR)
  if (parts.length > 1 && parts[0].trim() === '' && SEPARATOR_CHAR.test(normalized[0] ?? '')) {
    parts.shift()
  }
  const lastIndex = parts.length - 1
  if (
    parts.length > 1 &&
    parts[lastIndex].trim() === '' &&
    SEPARATOR_CHAR.test(normalized[normalized.length - 1] ?? '')
  ) {
    parts.pop()
  }
  return parts
}

export type ResolveResult =
  | { status: 'add'; label: string; canonicalId?: string; canonicalName?: string; linked: boolean }
  | {
      status: 'duplicate'
      duplicateKind: 'same-item' | 'same-text'
      existing: TagItem
      message: string
    }
  | { status: 'empty' }

/**
 * 把一个词解析成「可加入的标签」或「重复 / 空」。
 * 去重优先级：
 * 1. 命中内置规范项 -> 与已有同 canonicalId 的标签判重（哪怕字面是同义名）；
 * 2. 否则按归一化文字判重（覆盖自造短名与纯文字重复）。
 */
export function resolveWord(rawWord: string, existingTags: TagItem[], index: CatalogIndex): ResolveResult {
  const text = rawWord.trim()
  if (!text) return { status: 'empty' }

  const key = normalizeKey(text)
  const catalogItem = index.byKey.get(key)

  if (catalogItem) {
    const sameItem = existingTags.find((t) => t.canonicalId === catalogItem.id)
    if (sameItem) {
      const isSynonym = normalizeKey(catalogItem.name) !== key
      const who = sameItem.locked ? '固定标签' : '标签'
      const wordDesc = isSynonym
        ? `「${text}」是教具「${catalogItem.name}」的同义名`
        : `「${text}」就是教具「${catalogItem.name}」的规范名`
      return {
        status: 'duplicate',
        duplicateKind: 'same-item',
        existing: sameItem,
        message: `${wordDesc}，这一项已经有${who}「${sameItem.label}」，所以没有再添一枚；可以定位到那枚标签核对或编辑它。`,
      }
    }
  }

  const sameText = existingTags.find((t) => normalizeKey(t.label) === key)
  if (sameText) {
    return {
      status: 'duplicate',
      duplicateKind: 'same-text',
      existing: sameText,
      message: `「${text}」和已有标签「${sameText.label}」文字相同，没有重复加入。`,
    }
  }

  if (catalogItem) {
    return {
      status: 'add',
      label: text,
      canonicalId: catalogItem.id,
      canonicalName: catalogItem.name,
      linked: true,
    }
  }

  return { status: 'add', label: text, linked: false }
}

/**
 * 规划一次批量粘贴：按顺序解析，批量内后出现的词能看到先加入的词，
 * 因此同一次粘贴里的重复也会进明细。
 */
export function planImport(tokens: string[], currentTags: TagItem[], index: CatalogIndex): ImportPlan {
  const working: TagItem[] = [...currentTags]
  const added: TagItem[] = []
  const issues: ImportIssue[] = []

  tokens.forEach((token) => {
    const result = resolveWord(token, working, index)
    if (result.status === 'empty') {
      issues.push({
        id: uid('iss'),
        raw: token,
        reason: 'empty',
        message: '这一段是空的（连续分隔符或只有空格），已跳过，没有生成标签。',
      })
      return
    }
    if (result.status === 'duplicate') {
      const batch = added.some((t) => t.id === result.existing.id)
      issues.push({
        id: uid('iss'),
        raw: token,
        reason: 'duplicate',
        duplicateKind: result.duplicateKind,
        message: batch ? `${result.message}（该标签是本次粘贴刚加入的）` : result.message,
        existingTagId: result.existing.id,
        existingLabel: result.existing.label,
        batch,
      })
      return
    }
    const tag: TagItem = {
      id: uid('tag'),
      label: result.label,
      canonicalId: result.canonicalId,
      canonicalName: result.canonicalName,
      linked: result.linked,
      origin: 'paste',
    }
    working.push(tag)
    added.push(tag)
  })

  return { total: tokens.length, added, issues }
}

/** 把若干标签插入到指定位置；at 为 null / 越界时追加到末尾 */
export function insertAtPosition(tags: TagItem[], incoming: TagItem[], at: number | null): TagItem[] {
  if (incoming.length === 0) return tags
  const next = [...tags]
  const position = at === null ? next.length : Math.max(0, Math.min(at, next.length))
  next.splice(position, 0, ...incoming)
  return next
}
