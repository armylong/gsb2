import type { HistoryIndex, RepeatOccurrence, RoundRecord, RolePair } from './types'

/** 一对同学的规范键（与谁起读无关，只表示「这两人配过」） */
export function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`
}

export function parsePairKey(key: string): [string, string] {
  const [a, b] = key.split('|')
  return [a, b]
}

/** 一对位置安排对应的无向边键 */
export function edgeKeyOf(pair: RolePair): string {
  return pairKey(pair.lead, pair.respond)
}

/** 汇总已确认轮次：哪些配对重复过、每个人各位置练过几次 */
export function buildHistoryIndex(records: RoundRecord[]): HistoryIndex {
  const edgeMap = new Map<string, RepeatOccurrence[]>()
  const roleCount = new Map<string, { lead: number; respond: number }>()

  const bumpRole = (id: string, role: 'lead' | 'respond') => {
    const cur = roleCount.get(id) ?? { lead: 0, respond: 0 }
    cur[role] += 1
    roleCount.set(id, cur)
  }

  for (const round of records) {
    for (const pair of round.pairs) {
      const key = edgeKeyOf(pair)
      const list = edgeMap.get(key) ?? []
      list.push({
        roundId: round.id,
        roundTitle: round.title,
        lead: pair.lead,
        respond: pair.respond,
      })
      edgeMap.set(key, list)
      bumpRole(pair.lead, 'lead')
      bumpRole(pair.respond, 'respond')
    }
  }

  return { edgeMap, roleCount, roundCount: records.length }
}

/** 某同学在某位置是否「还没练过」（0 次即新机会） */
export function hasNoRoleExperience(
  index: HistoryIndex,
  studentId: string,
  role: 'lead' | 'respond',
): boolean {
  const counts = index.roleCount.get(studentId)
  return !counts || counts[role] === 0
}

/** 取一条历史边的重复轮次标题（去重，按记录顺序） */
export function repeatedRoundTitles(occurrences: { roundTitle: string }[]): string[] {
  return [...new Set(occurrences.map((o) => o.roundTitle))]
}
