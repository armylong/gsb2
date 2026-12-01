/**
 * 排练版 / 演出版对照 diff（纯函数）。
 *
 * 配对主键是稳定灯组 id —— 灯组改了名字也能找到原项。
 * 输出每条配对的变化维度：改名 / 改号（含换分区）/ 换型号（规格宽度变化），
 * 并组合成易读的分类，供对照视图筛选与着色。
 */
import type {
  ChangeCategory,
  DiffReport,
  FixtureSpec,
  GroupDiff,
  PatchVersion,
} from '../types'
import { rangeText, specWidth } from './placement'

function categoryOf(flags: {
  renamed: boolean
  moved: boolean
  respeced: boolean
  inBoth: boolean
}): ChangeCategory {
  if (!flags.inBoth) return 'added'
  const n = Number(flags.renamed) + Number(flags.moved) + Number(flags.respeced)
  if (n === 0) return 'unchanged'
  if (n === 1) {
    if (flags.renamed) return 'renamed-only'
    if (flags.moved) return 'number-changed'
    return 'spec-changed'
  }
  if (n === 2) {
    if (flags.renamed && flags.moved) return 'renamed-and-moved'
    if (flags.renamed && flags.respeced) return 'renamed-and-spec'
    return 'moved-and-spec'
  }
  return 'all-changed'
}

export function diffVersions(
  rehearsal: PatchVersion,
  show: PatchVersion,
  specs: readonly FixtureSpec[],
): DiffReport {
  const rehById = new Map(rehearsal.groups.map((g) => [g.id, g]))
  const showById = new Map(show.groups.map((g) => [g.id, g]))
  const allIds = [...new Set([...rehById.keys(), ...showById.keys()])]

  const pairs: GroupDiff[] = []
  const added: GroupDiff[] = []
  const removed: GroupDiff[] = []

  let renamed = 0
  let moved = 0
  let respeced = 0
  let changed = 0

  for (const id of allIds) {
    const r = rehById.get(id)
    const s = showById.get(id)
    const base: GroupDiff = {
      id,
      rehearsal: r,
      show: s,
      category: 'unchanged',
      renamed: false,
      moved: false,
      zoneChanged: false,
      respeced: false,
    }

    if (r && !s) {
      const d: GroupDiff = { ...base, category: 'removed' }
      removed.push(d)
      pairs.push(d)
      continue
    }
    if (!r && s) {
      const d: GroupDiff = { ...base, category: 'added' }
      added.push(d)
      pairs.push(d)
      continue
    }
    if (!r || !s) continue

    const renamedFlag = r.name !== s.name
    const zoneChanged = r.zoneId !== s.zoneId
    const startChanged = r.start !== s.start
    const movedFlag = zoneChanged || startChanged
    const respecedFlag = r.specId !== s.specId
    const rw = specWidth(specs, r.specId)
    const sw = specWidth(specs, s.specId)

    const category = categoryOf({
      renamed: renamedFlag,
      moved: movedFlag,
      respeced: respecedFlag,
      inBoth: true,
    })

    const d: GroupDiff = {
      ...base,
      category,
      renamed: renamedFlag,
      moved: movedFlag,
      zoneChanged,
      respeced: respecedFlag,
      rangeBefore: rangeText(r.start, rw),
      rangeAfter: rangeText(s.start, sw),
      specBefore: specs.find((x) => x.id === r.specId)?.name ?? r.specId,
      specAfter: specs.find((x) => x.id === s.specId)?.name ?? s.specId,
    }
    pairs.push(d)

    if (renamedFlag) renamed++
    if (movedFlag) moved++
    if (respecedFlag) respeced++
    if (category !== 'unchanged') changed++
  }

  // 变更在前，未变在后；同类按 id 稳定排序
  const rank = (d: GroupDiff) => (d.category === 'unchanged' ? 1 : 0)
  pairs.sort((a, b) => rank(a) - rank(b) || a.id.localeCompare(b.id))

  return {
    pairs,
    added,
    removed,
    counts: { total: allIds.length, renamed, moved, respeced, changed, unchanged: pairs.length - changed - added.length - removed.length },
  }
}

/** 分类的中文标签与说明 */
export const CATEGORY_META: Record<ChangeCategory, { label: string; tone: 'neutral' | 'info' | 'blue' | 'purple' | 'warn' | 'danger' | 'success'; hint: string }> = {
  unchanged: { label: '未变', tone: 'neutral', hint: '名称、号码、规格均一致' },
  'renamed-only': { label: '只改名', tone: 'info', hint: '同一灯组，仅名称变化，配对关系不变' },
  'number-changed': { label: '只改号码', tone: 'blue', hint: '名称与规格不变，起始号码/分区变化' },
  'spec-changed': { label: '只换型号', tone: 'purple', hint: '规格变化导致占号宽度可能改变' },
  'renamed-and-moved': { label: '改名+改号', tone: 'warn', hint: '既改了名字又移动了位置，仍按稳定 ID 配对' },
  'renamed-and-spec': { label: '改名+换型号', tone: 'warn', hint: '名称与规格都变了' },
  'moved-and-spec': { label: '改号+换型号', tone: 'warn', hint: '位置与规格都变了' },
  'all-changed': { label: '三项都变', tone: 'danger', hint: '名称、号码、规格全部变化' },
  added: { label: '演出版新增', tone: 'success', hint: '排练版中没有对应灯组' },
  removed: { label: '演出版删除', tone: 'danger', hint: '排练版中有、演出版已移除' },
}
