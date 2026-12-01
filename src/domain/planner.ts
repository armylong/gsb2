/**
 * 批量试排求解器（纯函数）。
 *
 * 输入：已提交清单 + 选中的一批灯组 + 选项。
 * 输出：每个灯组一条提案（可排下 / 排不下带原因 / 已锁定）。
 *
 * 关键语义：
 *  - 锁定灯组（无论是否在选择集里）和未被选中的灯组都是「固定障碍」；
 *  - 被选中的非锁定灯组先整体腾空原位置，再按策略逐个找最早连续空位；
 *  - 本批已经排出的位置也会占用后续组的候选格（批次内一致）；
 *  - 求解结果只是提案，调用方在用户勾选后才写回正式表。
 */
import type {
  BatchProposal,
  BatchSession,
  FixtureSpec,
  LightGroup,
  PlacementReport,
  Zone,
} from '../types'
import { evaluatePlacement, freeRuns, specWidth, zoneCellKey } from './placement'

export interface PlanOptions {
  /** null = 保持各自原分区；否则把整批统一试到该分区 */
  targetZoneId: string | null
  order: 'width-desc' | 'start-asc'
}

export function planBatch(
  groups: readonly LightGroup[],
  zones: readonly Zone[],
  specs: readonly FixtureSpec[],
  selectedIds: readonly string[],
  options: PlanOptions,
): BatchSession {
  const zoneById = new Map(zones.map((z) => [z.id, z]))
  const groupById = new Map(groups.map((grp) => [grp.id, grp]))
  const proposals: Record<string, BatchProposal> = {}

  // 初始化每条提案
  for (const id of selectedIds) {
    const grp = groupById.get(id)
    if (!grp) continue
    const width = specWidth(specs, grp.specId)
    if (grp.locked) {
      proposals[id] = {
        groupId: id,
        zoneId: grp.zoneId,
        start: grp.start,
        width,
        fit: false,
        locked: true,
        reason: '该灯组在表中已锁定，保持原位，不参与批量移动',
        reasonKind: 'locked',
        apply: false,
      }
      continue
    }
    proposals[id] = {
      groupId: id,
      zoneId: options.targetZoneId ?? grp.zoneId,
      // 失败时输入框的兜底初值；算法成功会覆盖
      start: grp.start,
      width,
      fit: false,
      locked: false,
      apply: true,
    }
  }

  const movableIds = selectedIds.filter((id) => {
    const p = proposals[id]
    return p && !p.locked
  })

  // 排序：宽度优先（宽组先占连续空间，减少碎片失败）或按原起始号
  movableIds.sort((a, b) => {
    const pa = proposals[a]
    const pb = proposals[b]
    const ga = groupById.get(a)!
    const gb = groupById.get(b)!
    if (options.order === 'width-desc') {
      return pb.width - pa.width || ga.start - gb.start || a.localeCompare(b)
    }
    return ga.start - gb.start || a.localeCompare(b)
  })

  // 固定障碍：所有不参与本次移动的灯组（含锁定组、未选中组）
  const movableSet = new Set(movableIds)
  const fixedBlocked = new Set<string>()
  for (const grp of groups) {
    if (movableSet.has(grp.id)) continue
    const w = specWidth(specs, grp.specId)
    for (let n = grp.start; n < grp.start + w; n++) {
      fixedBlocked.add(zoneCellKey(grp.zoneId, n))
    }
  }

  // 本批已分配格
  const assignedBlocked = new Set<string>()

  for (const id of movableIds) {
    const p = proposals[id]
    const targetZone = zoneById.get(p.zoneId)
    if (!targetZone) {
      p.fit = false
      p.apply = false
      p.reason = '目标分区不存在或已被删除'
      p.reasonKind = 'collision'
      continue
    }

    const { min, max } = targetZone
    const span = max - min + 1
    const w = p.width

    // 整区容量都不够（与障碍无关）
    if (w > span) {
      p.start = min
      p.fit = false
      p.apply = false
      p.reason = `需要连续 ${w} 个号码，而${targetZone.name}允许范围 ${min}–${max} 仅 ${span} 格，整区都放不下`
      p.reasonKind = 'range'
      continue
    }

    // 找最早的、固定障碍与本批已分配都不占的连续段
    let foundStart: number | null = null
    for (let s = min; s + w - 1 <= max; s++) {
      let clear = true
      for (let n = s; n < s + w; n++) {
        const key = zoneCellKey(targetZone.id, n)
        if (fixedBlocked.has(key) || assignedBlocked.has(key)) {
          clear = false
          break
        }
      }
      if (clear) {
        foundStart = s
        break
      }
    }

    if (foundStart !== null) {
      p.start = foundStart
      p.fit = true
      p.apply = true
      for (let n = foundStart; n < foundStart + w; n++) {
        assignedBlocked.add(zoneCellKey(targetZone.id, n))
      }
      continue
    }

    // 排不下：给出可理解的原因（最长空位 + 隔断来源）
    const blockedNow = new Set<string>([...fixedBlocked, ...assignedBlocked])
    const runs = freeRuns(targetZone, blockedNow)
    const longest = runs[0]?.length ?? 0
    const blockers = new Map<string, number>()
    for (const key of fixedBlocked) {
      if (!key.startsWith(`${targetZone.id}#`)) continue
      const n = Number(key.split('#')[1])
      const owner = groups.find((x) => {
        const ww = specWidth(specs, x.specId)
        return x.zoneId === targetZone.id && n >= x.start && n < x.start + ww
      })
      if (owner) blockers.set(owner.name, (blockers.get(owner.name) ?? 0) + 1)
    }
    const blockerNames = [...blockers.entries()].sort((a, b) => b[1] - a[1]).map(([name]) => name)
    const assignedOwners = movableIds
      .filter((mid) => mid !== id && proposals[mid]?.fit && proposals[mid].zoneId === targetZone.id)
      .map((mid) => groupById.get(mid)?.name ?? mid)

    const sources = [...blockerNames, ...assignedOwners]
    const sourceText = sources.length > 0 ? `；隔断来自：${sources.slice(0, 3).join('、')}${sources.length > 3 ? ' 等' : ''}` : ''
    p.start = min
    p.fit = false
    p.apply = false
    p.reason = `需要连续 ${w} 个号码，但${targetZone.name}扣除锁定/未选灯组及本批已排位置后，最长连续空位只有 ${longest} 格${sourceText}`
    p.reasonKind = 'fragmented'
  }

  return {
    selectedIds: [...selectedIds],
    proposals,
    targetZoneId: options.targetZoneId,
    order: options.order,
    createdAt: Date.now(),
  }
}

/**
 * 用户在结果表里手动修改某条提案起始号后，
 * 以「其他提案当前位置 + 正式表」为语境实时复核。
 * 返回该提案的试算报告（不含自身正式位置）。
 */
export function revalidateProposal(
  session: BatchSession,
  pid: string,
  groups: readonly LightGroup[],
  zones: readonly Zone[],
  specs: readonly FixtureSpec[],
): PlacementReport | null {
  const p = session.proposals[pid]
  if (!p) return null
  const zone = zones.find((z) => z.id === p.zoneId)
  if (!zone) return null

  // 语境：正式表上，把其他提案覆盖到它们的提案位置（锁定提案本来就在原位）
  const context: LightGroup[] = groups.map((grp) => {
    const q = session.proposals[grp.id]
    if (!q || grp.id === pid) return grp
    return { ...grp, zoneId: q.zoneId, start: q.start }
  })

  return evaluatePlacement({
    zone,
    start: p.start,
    width: p.width,
    specs,
    groups: context,
    excludeGroupId: pid,
  })
}

/** 一条提案当前是否可被勾选应用 */
export function proposalApplicable(p: BatchProposal | undefined): boolean {
  if (!p || p.locked) return false
  if (p.manualIssues) return p.manualIssues.valid
  return p.fit
}
