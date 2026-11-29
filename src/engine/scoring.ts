import type {
  ComponentResult,
  Correction,
  Match,
  MatchResult,
  RuleSet,
  Scenario,
  ScoreEntry,
  TeamResult,
  TieTrialResult,
  TieTrialStep,
} from '../types'

export const round2 = (n: number): number => Math.round(n * 100) / 100

export function fmtScore(n: number | null): string {
  if (n === null) return '—'
  return Number.isInteger(n) ? String(n) : n.toFixed(2)
}

/** 合并共用规则与当场特例 */
export function effectiveRules(rules: RuleSet, match: Match): RuleSet {
  if (!match.override) return rules
  const { reason: _reason, ...over } = match.override
  void _reason
  return { ...rules, ...over }
}

/**
 * 应用“已确认”的更正，得到当前用于计算的分数。
 * 未确认的更正不参与计算；原分始终保留在 team.scores 里。
 */
export function effectiveScores(
  scenario: Scenario,
  match: Match,
  appliedCorrections: Correction[],
): Record<string, Record<string, Record<string, number | null>>> {
  const mine = appliedCorrections.filter((c) => c.matchId === match.id)
  const result: Record<string, Record<string, Record<string, number | null>>> = {}
  for (const team of scenario.teams) {
    if (!match.teamIds.includes(team.id)) continue
    const byComponent: Record<string, Record<string, number | null>> = {}
    for (const comp of scenario.components) {
      const byJudge: Record<string, number | null> = {}
      for (const judge of scenario.judges) {
        byJudge[judge.id] = team.scores[comp.id]?.[judge.id] ?? null
      }
      byComponent[comp.id] = byJudge
    }
    result[team.id] = byComponent
  }
  for (const c of mine) {
    const compMap = result[c.teamId]?.[c.componentId]
    if (compMap) compMap[c.judgeId] = c.corrected
  }
  return result
}

function calcComponent(
  scenario: Scenario,
  teamId: string,
  componentId: string,
  rules: RuleSet,
  scores: Record<string, Record<string, Record<string, number | null>>>,
  absentJudgeIds: Set<string>,
): ComponentResult {
  const entries: ScoreEntry[] = scenario.judges.map((judge) => {
    const raw = scores[teamId]?.[componentId]?.[judge.id] ?? null
    const judgeAbsent = absentJudgeIds.has(judge.id)
    const missing = !judgeAbsent && raw === null
    return {
      judgeId: judge.id,
      raw,
      judgeAbsent,
      missing,
      excluded: judgeAbsent || missing,
      reason: judgeAbsent ? 'judge-absent' : missing ? 'score-missing' : null,
      retained: false,
    }
  })

  const valid = entries.filter((e) => !e.excluded && typeof e.raw === 'number')

  if (valid.length < rules.minValidJudges) {
    return {
      componentId,
      entries,
      retainedValues: [],
      value: null,
      status: 'pending',
      pendingReason: `有效评委分仅 ${valid.length} 份，不足规则要求的 ${rules.minValidJudges} 份，该分项待定（缺填不计 0）`,
    }
  }

  // 去最高：按分数降序，同分时按评委 id 保证结果稳定
  const desc = [...valid].sort((a, b) => b.raw! - a.raw! || a.judgeId.localeCompare(b.judgeId))
  let highLeft = rules.dropHigh
  for (const e of desc) {
    if (highLeft <= 0) break
    e.excluded = true
    e.reason = 'trim-high'
    highLeft -= 1
  }
  // 去最低：升序，必须跳过已被去高剔除的项
  const asc = [...valid].sort((a, b) => a.raw! - b.raw! || a.judgeId.localeCompare(b.judgeId))
  let lowLeft = rules.dropLow
  for (const e of asc) {
    if (lowLeft <= 0) break
    if (e.excluded) continue
    e.excluded = true
    e.reason = 'trim-low'
    lowLeft -= 1
  }
  const retained = entries.filter((e) => !e.excluded)
  retained.forEach((e) => (e.retained = true))
  const retainedValues = retained.map((e) => e.raw!)

  if (retainedValues.length < rules.minRetained) {
    return {
      componentId,
      entries,
      retainedValues,
      value: null,
      status: 'pending',
      pendingReason: `去掉最高/最低后仅剩 ${retainedValues.length} 份，不足最少保留 ${rules.minRetained} 份，该分项待定`,
    }
  }

  return {
    componentId,
    entries,
    retainedValues,
    value: round2(retainedValues.reduce((s, v) => s + v, 0) / retainedValues.length),
    status: 'ok',
    pendingReason: null,
  }
}

export function calcMatch(
  scenario: Scenario,
  match: Match,
  rules: RuleSet,
  appliedCorrections: Correction[],
): MatchResult {
  const eff = effectiveRules(rules, match)
  const scores = effectiveScores(scenario, match, appliedCorrections)
  const absentJudgeIds = new Set(match.absentJudgeIds)

  const teamResults: TeamResult[] = match.teamIds.map((teamId) => {
    const components = scenario.components.map((c) =>
      calcComponent(scenario, teamId, c.id, eff, scores, absentJudgeIds),
    )
    const anyPending = components.some((c) => c.status === 'pending')
    const total = anyPending ? null : round2(components.reduce((s, c) => s + (c.value ?? 0), 0))
    return {
      teamId,
      components,
      total,
      status: anyPending ? 'pending' : 'final',
      rank: null,
    }
  })

  // 标准并列排名（1,1,3）：只对已定总分的队伍排名，待定队不参与
  const finals = teamResults.filter((t) => t.status === 'final')
  const sorted = [...finals].sort((a, b) => b.total! - a.total!)
  let lastTotal: number | null = null
  let lastRank = 0
  sorted.forEach((t, idx) => {
    if (lastTotal !== null && t.total === lastTotal) {
      t.rank = lastRank
    } else {
      t.rank = idx + 1
      lastRank = idx + 1
      lastTotal = t.total
    }
  })

  const tieGroups: string[][] = []
  for (const t of sorted) {
    const lastGroup = tieGroups[tieGroups.length - 1]
    if (lastGroup && teamResults.find((x) => x.teamId === lastGroup[0])!.total === t.total) {
      lastGroup.push(t.teamId)
    } else {
      tieGroups.push([t.teamId])
    }
  }

  return {
    matchId: match.id,
    teams: teamResults,
    tieGroups: tieGroups.filter((g) => g.length > 1),
    provisional: teamResults.some((t) => t.status === 'pending'),
  }
}

/**
 * 并列队按指定次序逐项试算加赛分。
 * 某队该加赛项没填 → 无法判断，整组继续并列（绝不当 0）。
 */
export function trialTie(
  scenario: Scenario,
  groupTeamIds: string[],
  rules: RuleSet,
  seeds: Record<string, Record<string, number | null>>,
): TieTrialResult {
  const items = rules.tieBreakOrder
    .map((id) => scenario.tieBreakItems.find((t) => t.id === id))
    .filter((t): t is NonNullable<typeof t> => Boolean(t))

  const teamName = (id: string) => scenario.teams.find((t) => t.id === id)?.name ?? id
  // 还未分出先后的并列组；每经过一个加赛项，组可能被拆成若干有序子组
  let groups: string[][] = [[...groupTeamIds]]
  const steps: TieTrialStep[] = []
  let decidedBy: string | null = null

  for (const item of items) {
    const values: Record<string, number | null> = {}
    for (const tid of groupTeamIds) values[tid] = seeds[tid]?.[item.id] ?? null

    const nextGroups: string[][] = []
    const notes: string[] = []
    let splitHere = false

    for (const group of groups) {
      if (group.length === 1) {
        nextGroups.push(group)
        continue
      }
      const missing = group.filter((tid) => values[tid] === null)
      if (missing.length > 0) {
        nextGroups.push(group)
        notes.push(`${group.map(teamName).join('、')}：${missing.map(teamName).join('、')} 未填本项加赛分，无法判断，继续并列`)
        continue
      }
      const ordered = [...group].sort(
        (a, b) => values[b]! - values[a]! || a.localeCompare(b),
      )
      const distinct = new Set(ordered.map((tid) => values[tid]))
      if (distinct.size === 1) {
        nextGroups.push(group)
        notes.push(`${group.map(teamName).join('、')}：本项同为 ${fmtScore(values[group[0]])} 分，继续并列`)
        continue
      }
      // 按分值拆成有序子组
      splitHere = true
      for (const tid of ordered) {
        const last = nextGroups[nextGroups.length - 1]
        if (last && values[last[0]] === values[tid]) last.push(tid)
        else nextGroups.push([tid])
      }
      notes.push(
        `${group.map(teamName).join('、')} 本项试算：${ordered
          .map((tid) => `${teamName(tid)} ${fmtScore(values[tid])}`)
          .join(' > ')}`,
      )
    }

    groups = nextGroups
    if (splitHere && !decidedBy) decidedBy = item.id
    const stillTied = groups.filter((g) => g.length > 1).flat()
    if (!splitHere && notes.length === 0) {
      notes.push('已在前一项分出先后，本项不再试算')
    }
    steps.push({
      itemId: item.id,
      values,
      tiedTeamIds: stillTied,
      decidedBy: splitHere ? item.id : null,
      note: notes.join('；'),
    })
  }

  const finalOrder = groups.flat()
  const allSingles = groups.every((g) => g.length === 1)

  return {
    groupTeamIds,
    steps,
    order: finalOrder,
    decided: allSingles,
  }
}
