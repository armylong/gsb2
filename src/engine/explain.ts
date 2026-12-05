import { buildHistoryIndex, edgeKeyOf } from './history'
import { ROLE_LABEL, type CandidatePlan, type RoundRecord, type RolePair, type Role, type SolveInput, type Student } from './types'

export const LEVEL_WORDS: Record<number, string> = {
  1: '刚起步',
  2: '不太熟',
  3: '中等',
  4: '比较熟',
  5: '很熟练',
}

export function levelText(level: number): string {
  return `熟悉度 ${level} 级 · ${LEVEL_WORDS[level] ?? ''}`
}

export function studentName(students: Student[], id: string): string {
  return students.find((s) => s.id === id)?.name ?? id
}

/** 某人在某位置的历史练习次数 */
export function roleExperience(
  records: RoundRecord[],
  studentId: string,
  role: Role,
): number {
  return buildHistoryIndex(records).roleCount.get(studentId)?.[role] ?? 0
}

/** 位置经历的短标签，如「从未起读」「起读 2 次」 */
export function roleBadge(records: RoundRecord[], studentId: string, role: Role): string {
  const n = roleExperience(records, studentId, role)
  const label = ROLE_LABEL[role]
  if (n === 0) return `未练过${label}`
  return `${label} ${n} 次`
}

/** 带学生名单的位置新机会说明 */
export function roleNoveltyText(
  students: Student[],
  records: RoundRecord[],
  studentId: string,
  role: Role,
): string | null {
  if (roleExperience(records, studentId, role) === 0) {
    const other: Role = role === 'lead' ? 'respond' : 'lead'
    const otherCount = roleExperience(records, studentId, other)
    const nm = studentName(students, studentId)
    if (otherCount > 0) {
      return `${nm} 此前只练过${ROLE_LABEL[other]}，本轮首次${ROLE_LABEL[role]}`
    }
    return `${nm} 本轮首次练${ROLE_LABEL[role]}`
  }
  return null
}

/** 解释单独一对：重复历史、位置机会、熟悉度搭配，返回可直接展示的句子 */
export function pairReasonLines(
  students: Student[],
  records: RoundRecord[],
  pair: RolePair,
): string[] {
  const lines: string[] = []
  const leadStu = students.find((s) => s.id === pair.lead)
  const respStu = students.find((s) => s.id === pair.respond)
  const leadName = leadStu?.name ?? pair.lead
  const respName = respStu?.name ?? pair.respond

  // 1) 历史重复
  const index = buildHistoryIndex(records)
  const occ = index.edgeMap.get(edgeKeyOf(pair))
  if (occ && occ.length > 0) {
    const titles = [...new Set(occ.map((o) => o.roundTitle))].join('、')
    const last = occ[occ.length - 1]
    const lastLead = studentName(students, last.lead)
    const lastRespond = studentName(students, last.respond)
    lines.push(
      `这对在${titles}已经同组过（当时${lastLead}起读、${lastRespond}接读）；本轮仍出现，属于无法完全避开或约定要求的重复。`,
    )
  } else {
    lines.push(`「${leadName} + ${respName}」没有在已确认的两轮记录里同组过，是新组合。`)
  }

  // 2) 位置机会
  const leadNovel = roleNoveltyText(students, records, pair.lead, 'lead')
  const respNovel = roleNoveltyText(students, records, pair.respond, 'respond')
  if (leadNovel) lines.push(`位置机会：${leadNovel}，安排在起读。`)
  if (respNovel) lines.push(`位置机会：${respNovel}，安排在接读。`)
  if (!leadNovel && !respNovel) {
    lines.push(
      `位置安排：${leadName} 起读（已起读 ${roleExperience(records, pair.lead, 'lead')} 次），${respName} 接读（已接读 ${roleExperience(records, pair.respond, 'respond')} 次）。`,
    )
  }

  // 3) 熟悉度搭配
  if (leadStu && respStu) {
    const gap = leadStu.level - respStu.level
    if (gap >= 2) {
      lines.push(`熟悉度搭配：${leadName}（${leadStu.level} 级）比 ${respName}（${respStu.level} 级）更熟练，由起读定节奏、带接读。`)
    } else if (gap <= -2) {
      lines.push(`熟悉度搭配：接读的 ${respName}（${respStu.level} 级）更熟练，起读的 ${leadName}（${leadStu.level} 级）先开口，节奏上互相托住。`)
    } else {
      lines.push(`熟悉度相近（${leadStu.level} 级 / ${respStu.level} 级），两人可以互相接稳。`)
    }
  }
  return lines
}

/** 为一整条轮次记录生成「当时为什么这样排」的说明（内置轮次与确认轮共用） */
export function buildRecordReasons(
  students: Student[],
  pairs: RolePair[],
  priorRecords: RoundRecord[],
  options: { seed: number; observerId?: string; ruleLines?: string[] },
): string[] {
  const reasons: string[] = []
  reasons.push(`起始抽签号 ${options.seed}；同分排法按这个号码派生的稳定顺序取靠前方案，同名单、同规则、同号码可复现同一顺序。`)
  if (options.ruleLines) reasons.push(...options.ruleLines)

  const index = buildHistoryIndex(priorRecords)
  const repeatEdges = pairs.filter((p) => index.edgeMap.has(edgeKeyOf(p)))
  const gainCount = pairs.reduce((n, p) => {
    return (
      n +
      (index.roleCount.get(p.lead)?.lead === 0 ? 1 : 0) +
      (index.roleCount.get(p.respond)?.respond === 0 ? 1 : 0)
    )
  }, 0)
  reasons.push(
    `整体口径：先满足参与名单、必同组、错开组、锁定等硬约定；再依次比较「少重复历史配对 → 多给没练过的位置机会 → 起读位熟悉度 → 抽签稳定序」。本方案重复历史配对 ${repeatEdges.length} 对，带来 ${gainCount} 人次新位置机会。`,
  )

  if (options.observerId) {
    const obs = students.find((s) => s.id === options.observerId)
    reasons.push(`名单为单数，${obs?.name ?? options.observerId} 本轮先旁听，不占任何一组；旁听安排同样参与评分（优先让起读、接读都练过的同学旁听）。`)
  }

  pairs.forEach((p, i) => {
    reasons.push(`第 ${i + 1} 组：`)
    reasons.push(...pairReasonLines(students, priorRecords, p).map((l) => `　· ${l}`))
  })
  return reasons
}

/** 把用户在界面上确认的候选方案固化成一条历史记录 */
export function createConfirmedRecord(
  plan: CandidatePlan,
  input: SolveInput,
  title: string,
  dateLabel: string,
): RoundRecord {
  const ruleLines: string[] = []
  if (input.mustPairs.length > 0) {
    const names = input.mustPairs
      .map((m) => `${studentName(input.students, m.a)}×${studentName(input.students, m.b)}`)
      .join('、')
    ruleLines.push(`硬约定：${names} 要求今天同组。`)
  }
  if (input.sepGroups.length > 0) {
    const groups = input.sepGroups.map((g) => g.memberIds.map((id) => studentName(input.students, id)).join('、')).join('；')
    ruleLines.push(`错开组：${groups}，组内任意两人不同组。`)
  }
  if (input.locks.length > 0) {
    const names = input.locks.map((m) => `${studentName(input.students, m.a)}×${studentName(input.students, m.b)}`).join('、')
    ruleLines.push(`已锁定说定的对：${names}，重排时保持不动。`)
  }
  if (input.removedIds.length > 0) {
    const names = input.removedIds.map((id) => studentName(input.students, id)).join('、')
    ruleLines.push(`临时移出：${names} 本轮不参与。`)
  }
  if (input.preserve) {
    ruleLines.push(`本次是移出某人后的重排，已尽量保住上一版能保留的其他组（本方案保住 ${plan.metrics.preservedCount} 组）。`)
  }

  const reasons = buildRecordReasons(input.students, plan.pairs, input.records, {
    seed: input.seed,
    observerId: plan.observerId,
    ruleLines,
  })

  const repeatNames = plan.repeatDetails.map((d) => {
    const a = studentName(input.students, d.a)
    const b = studentName(input.students, d.b)
    return `${a}×${b}`
  })
  const summaryParts: string[] = [`共 ${plan.pairs.length} 组`]
  if (plan.observerId) summaryParts.push(`${studentName(input.students, plan.observerId)} 旁听`)
  summaryParts.push(`重复历史配对 ${plan.metrics.repeatCount} 对`)
  summaryParts.push(`新位置机会 ${plan.metrics.positionGain} 人次`)
  if (repeatNames.length > 0) summaryParts.push(`重复的是 ${repeatNames.join('、')}`)

  return {
    id: `confirmed_${Date.now().toString(36)}_${Math.floor(Math.random() * 1e6).toString(36)}`,
    title,
    dateLabel,
    seeded: false,
    seed: input.seed,
    participantIds: input.participantIds.slice(),
    observerId: plan.observerId,
    pairs: plan.pairs.map((p) => ({ ...p })),
    summary: summaryParts.join('；') + '。',
    reasons,
    createdAt: Date.now(),
  }
}

/** 供界面复用：把候选方案的重复明细转成一句话 */
export function repeatSummary(plan: CandidatePlan, students: Student[]): string {
  if (plan.repeatDetails.length === 0) return '无历史重复'
  return plan.repeatDetails
    .map((d) => `${studentName(students, d.a)}×${studentName(students, d.b)}（${d.occurrences.map((o) => o.roundTitle).join('、')}）`)
    .join('；')
}
