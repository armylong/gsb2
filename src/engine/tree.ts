import type {
  BlockedReason,
  DiffRow,
  DocState,
  DropTarget,
  TocNode,
} from '../types'
import { ROOT_ID } from '../types'

/* ---------------------------------- 基础克隆 ---------------------------------- */

// 目录数据全部是 JSON 安全的纯数据；用 JSON 克隆可以穿透 Vue 的 reactive Proxy
// （structuredClone 无法直接克隆响应式代理，会抛 DataCloneError）。
export function cloneTree(tree: TocNode[]): TocNode[] {
  return JSON.parse(JSON.stringify(tree)) as TocNode[]
}

export function cloneDoc(doc: DocState): DocState {
  return JSON.parse(JSON.stringify(doc)) as DocState
}

/** 用内置手册生成一份全新的工作区状态 */
export function createInitialDoc(
  tree: TocNode[],
  defaultExpanded: string[],
  activeChapterId: string | null = null,
): DocState {
  return {
    tree: cloneTree(tree),
    expanded: [...defaultExpanded],
    selection: [],
    activeChapterId,
    focusedId: null,
  }
}

/* ---------------------------------- 树查询 ---------------------------------- */

export interface FoundNode {
  node: TocNode
  parent: TocNode | null
  parentId: string
  siblings: TocNode[]
  index: number
}

/** 按 id 查找节点，同时返回它所在的兄弟数组与下标 */
export function findNode(tree: TocNode[], id: string): FoundNode | null {
  const search = (siblings: TocNode[], parent: TocNode | null): FoundNode | null => {
    for (let i = 0; i < siblings.length; i += 1) {
      const n = siblings[i]
      if (n.id === id) {
        return { node: n, parent, parentId: parent ? parent.id : ROOT_ID, siblings, index: i }
      }
      if (n.children && n.children.length > 0) {
        const hit = search(n.children, n)
        if (hit) return hit
      }
    }
    return null
  }
  return search(tree, null)
}

/** 返回从根到目标节点的节点路径（含目标自身） */
export function findPath(tree: TocNode[], id: string): TocNode[] | null {
  const search = (siblings: TocNode[], trail: TocNode[]): TocNode[] | null => {
    for (const n of siblings) {
      const next = [...trail, n]
      if (n.id === id) return next
      if (n.children) {
        const hit = search(n.children, next)
        if (hit) return hit
      }
    }
    return null
  }
  return search(tree, [])
}

/** 某个节点的所有祖先章 id（若节点自身是章，也包含它自己） */
export function ancestorChapterIds(tree: TocNode[], id: string): string[] {
  const path = findPath(tree, id)
  if (!path) return []
  return path.filter((n) => n.kind === 'chapter').map((n) => n.id)
}

export interface PageEntry {
  id: string
  title: string
  node: TocNode
  /** 全书发布顺序中的 0-based 序号 */
  index: number
  /** 直接父章 id；顶层页为 ROOT_ID */
  parentId: string
  indexInParent: number
  /** 所在章嵌套深度（顶层页为 0） */
  depth: number
  /** 从顶层章到直接父章的路径 */
  chapterPath: { id: string; title: string }[]
}

/** 按发布顺序 DFS 展平所有页面（章标题不计入页序号） */
export function flattenPages(tree: TocNode[]): PageEntry[] {
  const out: PageEntry[] = []
  const walk = (nodes: TocNode[], depth: number, path: { id: string; title: string }[]) => {
    nodes.forEach((n, i) => {
      if (n.kind === 'page') {
        out.push({
          id: n.id,
          title: n.title,
          node: n,
          index: out.length,
          parentId: path.length > 0 ? path[path.length - 1].id : ROOT_ID,
          indexInParent: i,
          depth,
          chapterPath: path.map((p) => ({ ...p })),
        })
      } else {
        walk(n.children ?? [], depth + 1, [...path, { id: n.id, title: n.title }])
      }
    })
  }
  walk(tree, 0, [])
  return out
}

/** 展平某个章子树里的页面（右侧「当前章顺序」用）；chapterId 为 null 时是整本手册 */
export function flattenScopePages(tree: TocNode[], chapterId: string | null): PageEntry[] {
  if (chapterId === null || chapterId === ROOT_ID) return flattenPages(tree)
  const found = findNode(tree, chapterId)
  if (!found || found.node.kind !== 'chapter') return []
  return flattenPages(found.node.children ?? [])
}

export function countPages(node: TocNode): number {
  if (node.kind === 'page') return 1
  return (node.children ?? []).reduce((sum, c) => sum + countPages(c), 0)
}

export interface RowEntry {
  key: string
  node: TocNode
  kind: TocNode['kind']
  depth: number
  parentId: string
  indexInParent: number
  expanded: boolean
  pageCount: number
}

/** 按当前展开状态展平左侧可见行（折叠章只出现章标题行） */
export function flattenRows(tree: TocNode[], expanded: ReadonlySet<string> | string[]): RowEntry[] {
  const open = expanded instanceof Set ? expanded : new Set(expanded)
  const rows: RowEntry[] = []
  const walk = (nodes: TocNode[], depth: number, parentId: string) => {
    nodes.forEach((n, i) => {
      if (n.kind === 'chapter') {
        const isOpen = open.has(n.id)
        rows.push({
          key: n.id,
          node: n,
          kind: 'chapter',
          depth,
          parentId,
          indexInParent: i,
          expanded: isOpen,
          pageCount: countPages(n),
        })
        if (isOpen) walk(n.children ?? [], depth + 1, n.id)
      } else {
        rows.push({
          key: n.id,
          node: n,
          kind: 'page',
          depth,
          parentId,
          indexInParent: i,
          expanded: false,
          pageCount: 0,
        })
      }
    })
  }
  walk(tree, 0, ROOT_ID)
  return rows
}

/** 判断选中的页面 id 是否构成全书顺序里的连续一组，返回这组页面（按顺序） */
export function contiguousBlock(pages: PageEntry[], ids: string[]): PageEntry[] | null {
  if (ids.length === 0) return null
  const byId = new Map(pages.map((p) => [p.id, p]))
  const entries: PageEntry[] = []
  for (const id of ids) {
    const p = byId.get(id)
    if (!p) return null
    entries.push(p)
  }
  const sorted = [...entries].sort((a, b) => a.index - b.index)
  const min = sorted[0].index
  const max = sorted[sorted.length - 1].index
  if (ids.length !== max - min + 1) return null
  for (let i = min; i <= max; i += 1) {
    if (!ids.includes(pages[i].id)) return null
  }
  return pages.slice(min, max + 1)
}

/* ---------------------------------- 落点描述 ---------------------------------- */

export function describeTarget(tree: TocNode[], target: DropTarget): string {
  if (target.type === 'into') {
    const ch = findNode(tree, target.chapterId)
    const name = ch?.node.title ?? target.chapterId
    return target.where === 'start' ? `放入「${name}」章首` : `放入「${name}」章尾`
  }
  const anchor = findNode(tree, target.anchorId)
  const name = anchor?.node.title ?? target.anchorId
  return target.where === 'before' ? `插到「${name}」之前` : `插到「${name}」之后`
}

/* ---------------------------------- 移动执行 ---------------------------------- */

function removeIds(nodes: TocNode[], ids: Set<string>): TocNode[] {
  return nodes
    .filter((n) => !ids.has(n.id))
    .map((n) => (n.children ? { ...n, children: removeIds(n.children, ids) } : n))
}

export interface AppliedMove {
  tree: TocNode[]
  /** 落点锚点本身就在被移动集合里，等同于无操作 */
  noop: boolean
}

/** 纯函数：把 movedIds 这一组页移动到 target，返回新树（不修改入参） */
export function applyMoveTree(tree: TocNode[], movedIds: string[], target: DropTarget): AppliedMove {
  const next = cloneTree(tree)
  const movedSet = new Set(movedIds)
  const movedNodes = movedIds
    .map((id) => findNode(next, id)?.node)
    .filter((n): n is TocNode => Boolean(n))
  const removed = removeIds(next, movedSet)

  if (target.type === 'gap') {
    const anchor = findNode(removed, target.anchorId)
    if (!anchor) return { tree: removed, noop: true }
    const pos = target.where === 'before' ? anchor.index : anchor.index + 1
    anchor.siblings.splice(pos, 0, ...movedNodes)
    return { tree: removed, noop: false }
  }

  const chapter = findNode(removed, target.chapterId)
  if (!chapter || chapter.node.kind !== 'chapter') return { tree: removed, noop: true }
  const children = (chapter.node.children ??= [])
  const pos = target.where === 'start' ? 0 : children.length
  children.splice(pos, 0, ...movedNodes)
  return { tree: removed, noop: false }
}

export type MoveEvaluation =
  | { ok: true; noop: boolean; tree: TocNode[]; expanded: string[] }
  | { ok: false; reason: BlockedReason }

/**
 * 移动前的统一校验：
 * 1. 选区必须是相邻一组；
 * 2. 被移动的不能是固定页本身；
 * 3. 模拟移动后，每张固定屏障页两侧的页面归属不能翻转（即不能跨越固定页）。
 * 返回新树与建议展开的章（保证落点在长目录里可见）。
 */
export function evaluateMove(
  doc: DocState,
  movedIds: string[],
  target: DropTarget,
): MoveEvaluation {
  const pages = flattenPages(doc.tree)
  const block = contiguousBlock(pages, movedIds)
  if (!block) {
    return {
      ok: false,
      reason: {
        code: 'not-contiguous',
        rule: null,
        barrierNodeId: null,
        barrierTitle: null,
        message:
          '选中的页面不是相邻的一组，不能整体移动。请用 Shift+点击 连选相邻页，或只拖动单张页。',
      },
    }
  }

  for (const id of movedIds) {
    const found = findNode(doc.tree, id)
    if (found?.node.fixed) {
      const rule = found.node.fixed
      return {
        ok: false,
        reason: {
          code: 'fixed-self',
          rule,
          barrierNodeId: id,
          barrierTitle: found.node.title,
          message: `${rule.name}：《${found.node.title}》是固定页，位置不可移动。${rule.description}`,
        },
      }
    }
  }

  const applied = applyMoveTree(doc.tree, movedIds, target)
  if (applied.noop) {
    return { ok: true, noop: true, tree: doc.tree, expanded: [...doc.expanded] }
  }

  const oldPos = new Map(pages.map((p) => [p.id, p.index]))
  const newPages = flattenPages(applied.tree)
  const newPos = new Map(newPages.map((p) => [p.id, p.index]))

  // 关键规则：对每一张固定页（开篇 / 紧急联络 / 分隔页），
  // 每个被移动页面相对它的左右归属在移动前后必须一致。
  for (const barrier of newPages) {
    if (!barrier.node.fixed) continue
    const rule = barrier.node.fixed
    for (const mid of movedIds) {
      if (mid === barrier.id) continue
      const oldSide = (oldPos.get(mid) ?? 0) < (oldPos.get(barrier.id) ?? 0)
      const newSide = (newPos.get(mid) ?? 0) < (newPos.get(barrier.id) ?? 0)
      if (oldSide !== newSide) {
        return {
          ok: false,
          reason: {
            code: 'cross-barrier',
            rule,
            barrierNodeId: barrier.id,
            barrierTitle: barrier.title,
            message: `${rule.name}挡住了这次移动。${rule.description}`,
          },
        }
      }
    }
  }

  const expanded = suggestExpanded(doc.expanded, applied.tree, target)
  return { ok: true, noop: false, tree: applied.tree, expanded }
}

/** 保证落点所在的章链全部展开，移动后的页面在目录里可见 */
export function suggestExpanded(
  current: string[],
  tree: TocNode[],
  target: DropTarget,
): string[] {
  const set = new Set(current)
  const anchorId = target.type === 'into' ? target.chapterId : target.parentId
  if (anchorId && anchorId !== ROOT_ID) {
    for (const id of ancestorChapterIds(tree, anchorId)) set.add(id)
  }
  if (target.type === 'into') set.add(target.chapterId)
  return [...set]
}

/**
 * 键盘「移动一格」的落点：把整组向前后越过紧邻的一张页。
 * 上移 = 插到前一张页之前；下移 = 插到后一张页之后。
 * 这与拖放落点完全同构，因此复用同一套校验。
 */
export function computeStepTarget(
  tree: TocNode[],
  block: PageEntry[],
  dir: -1 | 1,
): DropTarget | null {
  const pages = flattenPages(tree)
  const firstIndex = pages.findIndex((p) => p.id === block[0].id)
  const lastIndex = pages.findIndex((p) => p.id === block[block.length - 1].id)
  if (firstIndex < 0 || lastIndex < 0) return null

  if (dir === -1) {
    const neighbor = pages[firstIndex - 1]
    if (!neighbor) return null
    return { type: 'gap', parentId: neighbor.parentId, anchorId: neighbor.id, where: 'before' }
  }
  const neighbor = pages[lastIndex + 1]
  if (!neighbor) return null
  return { type: 'gap', parentId: neighbor.parentId, anchorId: neighbor.id, where: 'after' }
}

/* ---------------------------------- 前后对比 ---------------------------------- */

/** 最长公共子序列对齐，返回在新旧序列中都保持相对顺序的 id 集合 */
function lcsAligned(a: string[], b: string[]): Set<string> {
  const m = a.length
  const n = b.length
  const dp: number[][] = Array.from({ length: m + 1 }, () => new Array<number>(n + 1).fill(0))
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      dp[i][j] = a[i] === b[j] ? dp[i + 1][j + 1] + 1 : Math.max(dp[i + 1][j], dp[i][j + 1])
    }
  }
  const aligned = new Set<string>()
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (a[i] === b[j]) {
      aligned.add(a[i])
      i += 1
      j += 1
    } else if (dp[i + 1][j] >= dp[i][j + 1]) {
      i += 1
    } else {
      j += 1
    }
  }
  return aligned
}

function pathText(path: { id: string; title: string }[]): string {
  return path.length > 0 ? path.map((p) => p.title).join(' / ') : '手册顶层'
}

/**
 * 比较两棵树的发布顺序。
 * - 若提供 knownMovedIds（一次调整组的精确移动集合），则只有这些页标记为「真正移动」，
 *   其余仅序号变化的页标记为「仅改号」并保留在列表中；
 * - 否则用 LCS + 层级变化做结构性推断（用于「当前 vs 上次保存基线」）。
 */
export function compareTrees(
  beforeTree: TocNode[],
  afterTree: TocNode[],
  knownMovedIds?: string[],
): DiffRow[] {
  const oldPages = flattenPages(beforeTree)
  const newPages = flattenPages(afterTree)
  const oldMap = new Map(oldPages.map((p) => [p.id, { entry: p, no: p.index + 1 }]))
  const known = knownMovedIds ? new Set(knownMovedIds) : null
  const aligned = known ? null : lcsAligned(oldPages.map((p) => p.id), newPages.map((p) => p.id))

  const rows: DiffRow[] = []

  for (const np of newPages) {
    const newNo = np.index + 1
    const old = oldMap.get(np.id)
    if (!old) {
      rows.push({
        id: np.id,
        title: np.title,
        oldNo: null,
        newNo,
        oldPath: [],
        newPath: np.chapterPath.map((p) => p.title),
        status: 'added',
        note: '新加入目录的页面',
      })
      continue
    }
    const oldNo = old.no
    const pathChanged =
      old.entry.chapterPath.length !== np.chapterPath.length ||
      old.entry.chapterPath.some((p, i) => p.id !== np.chapterPath[i]?.id)

    if (known) {
      if (known.has(np.id)) {
        rows.push({
          id: np.id,
          title: np.title,
          oldNo,
          newNo,
          oldPath: old.entry.chapterPath.map((p) => p.title),
          newPath: np.chapterPath.map((p) => p.title),
          status: 'moved',
          note: pathChanged
            ? `层级移动：${pathText(old.entry.chapterPath)} → ${pathText(np.chapterPath)}；全书序号 ${oldNo} → ${newNo}`
            : `顺序移动：全书序号 ${oldNo} → ${newNo}`,
        })
      } else if (oldNo !== newNo) {
        rows.push({
          id: np.id,
          title: np.title,
          oldNo,
          newNo,
          oldPath: old.entry.chapterPath.map((p) => p.title),
          newPath: np.chapterPath.map((p) => p.title),
          status: 'renumbered',
          note: `页面本身未移动，只因前面插入 / 移除内容而改号：${oldNo} → ${newNo}`,
        })
      } else {
        rows.push({
          id: np.id,
          title: np.title,
          oldNo,
          newNo,
          oldPath: old.entry.chapterPath.map((p) => p.title),
          newPath: np.chapterPath.map((p) => p.title),
          status: 'same',
          note: '位置与序号均未变化',
        })
      }
      continue
    }

    if (pathChanged) {
      rows.push({
        id: np.id,
        title: np.title,
        oldNo,
        newNo,
        oldPath: old.entry.chapterPath.map((p) => p.title),
        newPath: np.chapterPath.map((p) => p.title),
        status: 'moved',
        note: `层级变化：${pathText(old.entry.chapterPath)} → ${pathText(np.chapterPath)}；序号 ${oldNo} → ${newNo}`,
      })
    } else if (aligned && !aligned.has(np.id)) {
      rows.push({
        id: np.id,
        title: np.title,
        oldNo,
        newNo,
        oldPath: old.entry.chapterPath.map((p) => p.title),
        newPath: np.chapterPath.map((p) => p.title),
        status: 'moved',
        note: `相对顺序发生变化：全书序号 ${oldNo} → ${newNo}`,
      })
    } else if (oldNo !== newNo) {
      rows.push({
        id: np.id,
        title: np.title,
        oldNo,
        newNo,
        oldPath: old.entry.chapterPath.map((p) => p.title),
        newPath: np.chapterPath.map((p) => p.title),
        status: 'renumbered',
        note: `页面本身未移动，只因前面插入 / 移除内容而改号：${oldNo} → ${newNo}`,
      })
    } else {
      rows.push({
        id: np.id,
        title: np.title,
        oldNo,
        newNo,
        oldPath: old.entry.chapterPath.map((p) => p.title),
        newPath: np.chapterPath.map((p) => p.title),
        status: 'same',
        note: '位置与序号均未变化',
      })
    }
  }

  for (const op of oldPages) {
    if (newMapHas(newPages, op.id)) continue
    rows.push({
      id: op.id,
      title: op.title,
      oldNo: op.index + 1,
      newNo: null,
      oldPath: op.chapterPath.map((p) => p.title),
      newPath: [],
      status: 'removed',
      note: '已从目录中移除的页面',
    })
  }

  return rows
}

function newMapHas(pages: PageEntry[], id: string): boolean {
  return pages.some((p) => p.id === id)
}

export interface ExpandedChange {
  id: string
  title: string
  wasOpen: boolean
  isOpen: boolean
}

/** 对比两组状态里展开状态的差异（撤销一组时连同展开状态一起核对） */
export function expandedChanges(before: DocState, after: DocState): ExpandedChange[] {
  const b = new Set(before.expanded)
  const a = new Set(after.expanded)
  const ids = new Set<string>([...before.expanded, ...after.expanded])
  const titleOf = new Map<string, string>()
  for (const tree of [before.tree, after.tree]) {
    const rows = flattenRows(tree, new Set([...b, ...a]))
    for (const r of rows) if (r.kind === 'chapter') titleOf.set(r.node.id, r.node.title)
  }
  const changes: ExpandedChange[] = []
  for (const id of ids) {
    if (b.has(id) === a.has(id)) continue
    changes.push({ id, title: titleOf.get(id) ?? id, wasOpen: b.has(id), isOpen: a.has(id) })
  }
  return changes
}

/** 粗略判断两棵树内容是否一致（用于「未保存」标记） */
export function sameTree(a: TocNode[], b: TocNode[]): boolean {
  return JSON.stringify(a) === JSON.stringify(b)
}
