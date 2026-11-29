import type {
  AutoBlock,
  AutoReason,
  ConflictBlock,
  ConflictKind,
  DiffEntry,
  Para,
  Resolution,
  ThreeWayDoc,
} from './types'

/** 段落文本是否一致 */
function sameText(a: Para[], b: Para[]): boolean {
  return a.length === b.length && a.every((p, i) => p.text === b[i]?.text)
}

/** 一侧相对共同版本的状态 */
type SideState = 'absent' | 'unchanged' | 'modified'

function sideStateOf(side: Para[], id: string, baseText: string): { state: SideState; para?: Para } {
  const para = side.find((p) => p.id === id)
  if (!para) return { state: 'absent' }
  if (para.text === baseText) return { state: 'unchanged', para }
  return { state: 'modified', para }
}

interface AnchorBucket {
  anchor: string
  ours: Para[]
  theirs: Para[]
}

/**
 * 把一侧文档里的新增段落按锚点归类：
 * 新增段落挂在“它前面一个 base 段落”之后；文档开头的新增挂在 START 上。
 * 这样两边在不同锚点的新增天然就是“相邻位置新增”，可以自动拼合。
 */
function collectInserts(side: Para[], baseIds: Set<string>, sideName: 'ours' | 'theirs'): Map<string, Para[]> {
  const buckets = new Map<string, Para[]>()
  let anchor = 'START'
  for (const p of side) {
    if (baseIds.has(p.id)) {
      anchor = p.id
    } else {
      const key = `${sideName}:${anchor}`
      const list = buckets.get(key)
      if (list) list.push(p)
      else buckets.set(key, [p])
    }
  }
  return buckets
}

/** 按 base 顺序把两侧的新增归并成锚点桶 */
function mergeInsertBuckets(doc: ThreeWayDoc): AnchorBucket[] {
  const baseIds = new Set(doc.base.map((p) => p.id))
  const o = collectInserts(doc.ours, baseIds, 'ours')
  const t = collectInserts(doc.theirs, baseIds, 'theirs')
  const anchors = new Set<string>([...o.keys(), ...t.keys()].map((k) => k.split(':').slice(1).join(':')))
  const ordered: AnchorBucket[] = []
  const baseOrder = ['START', ...doc.base.map((p) => p.id)]
  for (const anchor of baseOrder) {
    if (!anchors.has(anchor)) continue
    ordered.push({
      anchor,
      ours: o.get(`ours:${anchor}`) ?? [],
      theirs: t.get(`theirs:${anchor}`) ?? [],
    })
  }
  return ordered
}

/**
 * 段落级三方合并（教学版 diff3）。
 * 规则对应练习要求：
 *  - 只有一侧改动（改/删/增）→ 自动进结果
 *  - 两侧做了完全相同的修改/新增 → 去重保留一份
 *  - 两侧在不同锚点（相邻位置）新增 → 各自自动进结果，按原文顺序拼合
 *  - 两侧改同一段且不一致 → modify-modify 冲突
 *  - 一侧删、另一侧改 → delete-modify 冲突
 *  - 两侧在同一锚点新增不同内容 → insert-clash 冲突
 */
export function threeWayMerge(doc: ThreeWayDoc): MergeBlock[] {
  const blocks: MergeBlock[] = []
  const insertBuckets = mergeInsertBuckets(doc)
  const bucketByAnchor = new Map(insertBuckets.map((b) => [b.anchor, b]))

  const emitInserts = (anchor: string): void => {
    const bucket = bucketByAnchor.get(anchor)
    if (!bucket) return
    const blockId = `I:${anchor}`
    const { ours, theirs } = bucket
    if (ours.length && !theirs.length) {
      blocks.push({ kind: 'auto', blockId, reason: 'ours-inserted', paras: ours, sourceIds: ours.map((p) => p.id) })
    } else if (!ours.length && theirs.length) {
      blocks.push({ kind: 'auto', blockId, reason: 'theirs-inserted', paras: theirs, sourceIds: theirs.map((p) => p.id) })
    } else if (sameText(ours, theirs)) {
      blocks.push({ kind: 'auto', blockId, reason: 'insert-same-both', paras: ours, sourceIds: ours.map((p) => p.id) })
    } else {
      blocks.push({
        kind: 'conflict',
        blockId,
        conflict: 'insert-clash',
        baseParas: [],
        oursParas: ours,
        theirsParas: theirs,
        oursDeleted: false,
        theirsDeleted: false,
      })
    }
  }

  // 文档开头的新增
  emitInserts('START')

  for (const basePara of doc.base) {
    const o = sideStateOf(doc.ours, basePara.id, basePara.text)
    const t = sideStateOf(doc.theirs, basePara.id, basePara.text)
    const blockId = `B:${basePara.id}`

    if (o.state === 'unchanged' && t.state === 'unchanged') {
      blocks.push(auto(blockId, 'unchanged', [basePara], [basePara.id]))
    } else if (o.state === 'modified' && t.state === 'unchanged') {
      blocks.push(auto(blockId, 'ours-modified', [o.para!], [basePara.id]))
    } else if (o.state === 'unchanged' && t.state === 'modified') {
      blocks.push(auto(blockId, 'theirs-modified', [t.para!], [basePara.id]))
    } else if (o.state === 'absent' && t.state === 'unchanged') {
      blocks.push(auto(blockId, 'ours-deleted', [], [basePara.id]))
    } else if (o.state === 'unchanged' && t.state === 'absent') {
      blocks.push(auto(blockId, 'theirs-deleted', [], [basePara.id]))
    } else if (o.state === 'absent' && t.state === 'absent') {
      blocks.push(auto(blockId, 'delete-clean', [], [basePara.id]))
    } else if (o.state === 'modified' && t.state === 'modified') {
      if (o.para!.text === t.para!.text) {
        blocks.push(auto(blockId, 'same-change-both', [o.para!], [basePara.id]))
      } else {
        blocks.push(conflict(blockId, 'modify-modify', [basePara], [o.para!], [t.para!], false, false))
      }
    } else if (o.state === 'absent' && t.state === 'modified') {
      blocks.push(conflict(blockId, 'delete-modify', [basePara], [], [t.para!], true, false))
    } else if (o.state === 'modified' && t.state === 'absent') {
      blocks.push(conflict(blockId, 'delete-modify', [basePara], [o.para!], [], false, true))
    }
    // 挂在该 base 段落之后的新增（即出现在它和下一段之间的新增）
    emitInserts(basePara.id)
  }

  return blocks
}

function auto(blockId: string, reason: AutoReason, paras: Para[], sourceIds: string[]): AutoBlock {
  return { kind: 'auto', blockId, reason, paras, sourceIds }
}

function conflict(
  blockId: string,
  kind: ConflictKind,
  baseParas: Para[],
  oursParas: Para[],
  theirsParas: Para[],
  oursDeleted: boolean,
  theirsDeleted: boolean,
): ConflictBlock {
  return { kind: 'conflict', blockId, conflict: kind, baseParas, oursParas, theirsParas, oursDeleted, theirsDeleted }
}

/** 取冲突块当前的三方文本快照（用于决定的过期判断） */
export function conflictSnapshot(block: ConflictBlock): Resolution['snapshot'] {
  return {
    base: block.baseParas.map((p) => p.text),
    ours: block.oursParas.map((p) => p.text),
    theirs: block.theirsParas.map((p) => p.text),
  }
}

function snapshotEqual(a: Resolution['snapshot'], b: Resolution['snapshot']): boolean {
  const eq = (x: string[], y: string[]): boolean => x.length === y.length && x.every((s, i) => s === y[i])
  return eq(a.base, b.base) && eq(a.ours, b.ours) && eq(a.theirs, b.theirs)
}

export interface MergedState {
  blocks: MergeBlock[]
  /** blockId -> 仍有效的已保存决定 */
  resolutions: Map<string, Resolution>
  /** blockId -> 已过期、需要重审的旧决定（内容仍保留，方便参考） */
  stale: Map<string, Resolution>
  /** 重新合并后已经消失的冲突块 id（目标分支的新改动让冲突不存在了） */
  vanished: string[]
}

/**
 * 用新一轮合并结果对照旧决定：
 *  - 冲突块仍存在且三方快照一致 → 决定续上
 *  - 冲突块仍存在但快照变了 → 标记过期，要求重审（旧文本保留在 stale 里）
 *  - 冲突块消失了 → 旧决定不再适用，记入 vanished
 */
export function reapplyResolutions(blocks: MergeBlock[], saved: Resolution[]): MergedState {
  const conflictMap = new Map(
    blocks.filter((b): b is ConflictBlock => b.kind === 'conflict').map((b) => [b.blockId, b]),
  )
  const resolutions = new Map<string, Resolution>()
  const stale = new Map<string, Resolution>()
  const vanished: string[] = []

  for (const old of saved) {
    const block = conflictMap.get(old.blockId)
    if (!block) {
      vanished.push(old.blockId)
      continue
    }
    if (snapshotEqual(old.snapshot, conflictSnapshot(block))) {
      resolutions.set(old.blockId, { ...old, stale: false })
    } else {
      stale.set(old.blockId, { ...old, stale: true })
    }
  }
  return { blocks, resolutions, stale, vanished }
}

/** 未解决的冲突块（含过期待重审的） */
export function unresolvedBlocks(state: MergedState): ConflictBlock[] {
  return state.blocks.filter(
    (b): b is ConflictBlock => b.kind === 'conflict' && !state.resolutions.has(b.blockId),
  )
}

export interface MergedOutput {
  /** 最终合并稿段落；未解决冲突处放占位段 */
  paragraphs: Para[]
  /** 占位段 id -> 冲突块 id */
  placeholderByPara: Map<string, string>
  resolved: boolean
}

/** 根据块和决定拼出最终全文 */
export function buildMergedOutput(state: MergedState): MergedOutput {
  const paragraphs: Para[] = []
  const placeholderByPara = new Map<string, string>()
  let seq = 0
  let resolved = true

  for (const block of state.blocks) {
    if (block.kind === 'auto') {
      paragraphs.push(...block.paras)
      continue
    }
    const r = state.resolutions.get(block.blockId)
    if (r) {
      for (const text of r.texts) {
        paragraphs.push({ id: `R:${block.blockId}:${seq++}`, text })
      }
    } else {
      resolved = false
      const placeholderId = `P:${block.blockId}`
      placeholderByPara.set(placeholderId, block.blockId)
      paragraphs.push({ id: placeholderId, text: `【未解决冲突 ${block.blockId}】` })
    }
  }
  return { paragraphs, placeholderByPara, resolved }
}

/** 单个分支相对共同版本的逐段 diff，用于“看分支改动”页（按分支文档顺序输出） */
export function diffBranch(base: Para[], side: Para[]): DiffEntry[] {
  const baseById = new Map(base.map((p) => [p.id, p]))
  const entries: DiffEntry[] = []

  for (const p of side) {
    const b = baseById.get(p.id)
    if (!b) {
      entries.push({ paraId: p.id, type: 'added', base: null, side: p })
    } else if (p.text === b.text) {
      entries.push({ paraId: p.id, type: 'unchanged', base: b, side: p })
    } else {
      entries.push({ paraId: p.id, type: 'modified', base: b, side: p })
    }
  }
  // 分支里已删除的 base 段落，在末尾集中标出
  for (const b of base) {
    if (!side.some((p) => p.id === b.id)) {
      entries.push({ paraId: b.id, type: 'deleted', base: b, side: null })
    }
  }
  return entries
}
